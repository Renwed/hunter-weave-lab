#!/usr/bin/env node
// Builds trace.json for the Hunter Weave Lab from a WoWSims "Export Log" text file.
//
// Usage:
//   node tools/build-trace.mjs --log <combat-log.txt> --db <wowsims>/assets/database/db.json
//        [--settings <wowsims-settings.json>] [--start -7] [--out trace.json] [--icons icons]
//
// trace.json layout (read by app.js):
//   events   [time, kind, name, icon, detail, simTime?]   kind: move | melee | ranged | cast | cooldown
//            detail is the log's APL tag ("priority 7", "prepull 1 > group 2.3") or the walk
//            ("11.67 to 4.50 yd · 0.69s"). simTime is only set when an early pre-pull event was
//            moved forward to the replay start.
//   moves    [time, fromYards, toYards, seconds]   every "Walking from" line, including re-paths
//   mana     [time, current, maximum]
//   damage   [time, abilityName, amount]           player damage to targets, when it lands
//   duration fight length in seconds
//   catalog  {"s<spellId>" | "i<itemId>" | "o<otherId>": [name, icon]} for every spell/item in the APL and log
//   logOrder {events, moves, mana, damage}: the log line of each record, to break timestamp ties
//
// Anything logged before --start (default -7 s) is shown at --start, keeping log order.
// Icons are only referenced when icons/<name>.jpg exists; missing ones are listed at the end.

import {readFileSync, writeFileSync, existsSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, value, index, list) => {
  if (value.startsWith('--')) pairs.push([value.slice(2), list[index + 1]]);
  return pairs;
}, []));
if (!args.log || !args.db) {
  console.error('Usage: node tools/build-trace.mjs --log <log.txt> --db <db.json> [--settings <json>] [--start -7] [--out trace.json]');
  process.exit(1);
}
const start = Number(args.start ?? -7);
const outFile = resolve(args.out ?? join(root, 'trace.json'));
const iconDir = resolve(args.icons ?? join(root, 'icons'));

/* ---------- Names and icons ---------- */

const db = JSON.parse(readFileSync(args.db, 'utf8'));
const spellInfo = new Map(db.spellIcons.map(s => [s.id, s]));
const itemInfo = new Map([...db.items, ...db.itemIcons].map(i => [i.id, i]));

// Names the database gets wrong or that need a rank to tell two APL lines apart.
const nameOverrides = {
  s1259686: ['Elemental Blessing', spellInfo.get(1259688)?.icon], // Skyborne racial; db.json calls the cast "Skysight"
  s2974: ['Wing Clip (Rank 1)'],
  s2643: ['Multi-Shot (Rank 1)'],
  s17407: ['Wound'],
  s27655: ['Flame Lash'],
  s15851: ['Dragonbreath Chili'],
};
// Icons that differ from the database's on purpose (kept from the original lab).
const AIMED_START_ICON = 'ability_hunter_aimedshot';
const AUTO_SHOT_ICON = 'ability_marksmanship';
const FALLBACK_SWING_ICON = 'inv_axe_09';

const missingIcons = new Set();
function iconIfPresent(icon) {
  if (!icon) return '';
  if (existsSync(join(iconDir, `${icon}.jpg`))) return icon;
  missingIcons.add(icon);
  return '';
}

const catalog = {};
function lookup(key) {
  if (catalog[key]) return catalog[key];
  const id = Number(key.slice(1));
  const info = key[0] === 's' ? spellInfo.get(id) : itemInfo.get(id);
  const [name, icon] = nameOverrides[key] ?? [];
  catalog[key] = [name ?? info?.name ?? `${key[0] === 's' ? 'Spell' : 'Item'} ${id}`, iconIfPresent(icon ?? info?.icon)];
  return catalog[key];
}

let swingIcon = FALLBACK_SWING_ICON;
if (args.settings) {
  const settings = JSON.parse(readFileSync(args.settings, 'utf8'));
  const mainHand = settings.player?.equipment?.items?.[14]?.id;
  const icon = itemInfo.get(mainHand)?.icon;
  if (icon && existsSync(join(iconDir, `${icon}.jpg`))) swingIcon = icon;
  else if (icon) missingIcons.add(icon);
  // Put every spell and item the rotation can use in the catalog, so the APL list has names.
  (function walk(node) {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    if (node.spellId && typeof node.spellId === 'object') {
      if (node.spellId.spellId) lookup(`s${node.spellId.spellId}`);
      if (node.spellId.itemId) lookup(`i${node.spellId.itemId}`);
    }
    Object.values(node).forEach(walk);
  })(settings.player?.rotation);
  // The APL's "resource potion" action uses whichever mana potion the settings pick.
  const potion = itemInfo.get(settings.player?.consumables?.resourcePotId);
  if (potion) catalog.oOtherActionResourcePotion = [potion.name, iconIfPresent(potion.icon)];
}

/* ---------- Log parsing ---------- */

const PLAYER = '[Player (#1)] ';
const parseId = text => {
  const match = /^(SpellID|ItemID|OtherID): (\d+)(?:, Tag: (-?\d+))?$/.exec(text);
  return match && {type: match[1], id: Number(match[2]), tag: match[3] === undefined ? 0 : Number(match[3])};
};
const keyOf = ({type, id}) => (type === 'ItemID' ? 'i' : 's') + id;
const round = (value, places = 3) => Number(value.toFixed(places));

const lines = readFileSync(args.log, 'utf8').split(/\r?\n/);
const events = [];
const moves = [];
const mana = [];
const damage = [];
let duration = 0;
let moveStartedAt = null; // timestamp of the last "Casting {OtherID: 20}" (start of an APL move)
const castsInProgress = []; // cast-time spells (Aimed Shot) waiting for the line that ends the cast

const damageName = id => {
  if (id.type === 'OtherID' && id.id === 4) return 'Auto Shot';
  if (id.type === 'OtherID' && id.id === 3) return 'Melee swing';
  return lookup(keyOf(id))[0];
};

lines.forEach((text, index) => {
  const line = index + 1;
  const match = /^(-?)(\d+):(\d+):(\d+);(.+)$/.exec(text);
  if (!match) return;
  const [, sign, minutes, seconds, millis, message] = match;
  const time = (sign ? -1 : 1) * (Number(minutes) * 60 + Number(seconds) + Number(millis) / 1000);
  duration = Math.max(duration, time);
  if (!message.startsWith(PLAYER)) return;
  const body = message.slice(PLAYER.length);
  let m;

  if ((m = /^Casting \{([^}]*)\} \(Cost = ([\d.]+), Cast Time = ([\d.]+)(ms|s)[^)]*\)(?: APL: (.+))?$/.exec(body))) {
    const id = parseId(m[1]);
    const cost = Number(m[2]);
    const castTime = Number(m[3]) / (m[4] === 'ms' ? 1000 : 1);
    const apl = m[5] ?? '';
    if (id.type === 'OtherID') {
      if (id.id === 20) moveStartedAt = time;
      else if (id.id === 4) events.push([time, 'ranged', 'Auto Shot', iconIfPresent(AUTO_SHOT_ICON), '', line]);
      else if (id.id === 3) events.push([time, 'melee', 'Melee swing', iconIfPresent(swingIcon), '', line]);
      return;
    }
    if (!apl) return; // procs, heals and trap ticks: damage only
    const [name, icon] = lookup(keyOf(id));
    if (id.type === 'SpellID' && id.id === 14266) {
      // Tag 1 queues Raptor Strike on the next swing; the untagged cast is the strike landing.
      events.push(id.tag === 1
        ? [time, 'cast', `Queue ${name}`, icon, apl, line]
        : [time, 'melee', name, icon, apl, line]);
      return;
    }
    if (castTime > 0 && cost > 0) {
      // Only Aimed Shot in this rotation: show the start now and the shot when the cast ends.
      castsInProgress.push({key: keyOf(id), apl});
      events.push([time, 'cast', `Start ${name}`, iconIfPresent(AIMED_START_ICON), apl, line]);
      return;
    }
    const cooldown = id.type === 'ItemID' || id.id === 3045 || id.id === 1259686;
    events.push([time, cooldown ? 'cooldown' : 'cast', name, icon, apl, line]);
    return;
  }

  if ((m = /^Walking from ([\d.]+) to ([\d.]+) yards over ([\d.]+)(ms|s)$/.exec(body))) {
    const from = Number(m[1]);
    const to = Number(m[2]);
    const seconds = Number(m[3]) / (m[4] === 'ms' ? 1000 : 1);
    moves.push([time, from, to, round(seconds), line]);
    if (moveStartedAt === time) {
      events.push([time, 'move', to < from ? 'Move in' : 'Move out', '',
        `${from.toFixed(2)} to ${to.toFixed(2)} yd · ${seconds.toFixed(2)}s`, line]);
      moveStartedAt = null;
    }
    return;
  }

  if ((m = /^(?:Gained|Spent) [\d.]+ mana from .* \(([\d.]+) --> ([\d.]+)\) of (\d+) total\.?$/.exec(body))) {
    mana.push([time, Math.round(Number(m[2])), Number(m[3]), line]);
    if (/^Spent .* from \{SpellID: (\d+)\}/.test(body) && castsInProgress.length) {
      const spent = 's' + /\{SpellID: (\d+)\}/.exec(body)[1];
      const pending = castsInProgress.findIndex(cast => cast.key === spent);
      if (pending >= 0) {
        // Cast-time spells pay their mana when the cast finishes.
        const [{key, apl}] = castsInProgress.splice(pending, 1);
        const [name, icon] = lookup(key);
        events.push([time, 'cast', name, icon, apl, line]);
      }
    }
    return;
  }

  if ((m = /^\[Target \d+\] \{([^}]*)\} (?:tick )?(?:Hit|Crit|Glance|Block|Crush)\b.*? for ([\d.]+) damage/.exec(body))) {
    const amount = Number(m[2]);
    if (amount > 0) damage.push([time, damageName(parseId(m[1])), round(amount), line]);
  }
});

/* ---------- Clamp the long pre-pull wait to the replay start ---------- */

// Records keep their log line last until here; it moves into logOrder.
// Early pre-pull events also keep their real sim time as a sixth field.
const clampRows = (records, keepSimTime = false) => records
  .map(record => {
    const line = record.at(-1);
    const row = record.slice(0, -1);
    if (row[0] < start) {
      if (keepSimTime) row.push(round(row[0]));
      row[0] = start;
    }
    return {row, line};
  })
  .sort((a, b) => a.row[0] - b.row[0] || a.line - b.line);

const startEvents = clampRows(events, true);

// Mana before the start collapses to its last value at the start.
const manaRows = clampRows(mana);
const firstLive = manaRows.findIndex(({row}) => row[0] > start);
const manaKept = [...manaRows.slice(0, firstLive < 0 ? manaRows.length : firstLive).slice(-1),
  ...(firstLive < 0 ? [] : manaRows.slice(firstLive))];

const moveRows = clampRows(moves);
const damageRows = clampRows(damage);

const trace = {
  events: startEvents.map(e => e.row.map(v => (typeof v === 'number' ? round(v) : v))),
  moves: moveRows.map(e => e.row.map(value => round(value))),
  mana: manaKept.map(e => [round(e.row[0]), e.row[1], e.row[2]]),
  duration: round(duration),
  catalog,
  damage: damageRows.map(e => [round(e.row[0]), e.row[1], e.row[2]]),
  logOrder: {
    events: startEvents.map(e => e.line),
    moves: moveRows.map(e => e.line),
    mana: manaKept.map(e => e.line),
    damage: damageRows.map(e => e.line),
  },
};
writeFileSync(outFile, JSON.stringify(trace) + '\n');

/* ---------- Summary (for the page copy) ---------- */

const total = trace.damage.reduce((sum, [, , amount]) => sum + amount, 0);
const byName = new Map();
for (const [, name, amount] of trace.damage) byName.set(name, (byName.get(name) ?? 0) + amount);
const meleeNames = ['Melee swing', 'Raptor Strike', 'Mongoose Bite', 'Wing Clip', 'Windfury Totem'];
const melee = meleeNames.reduce((sum, name) => sum + (byName.get(name) ?? 0), 0);
const walks = trace.events.filter(e => e[1] === 'move' && e[0] >= 0);
// A re-path (speed change mid-walk) cuts the previous walk short, so count each walk only until the next.
const walkTime = trace.moves.reduce((sum, [at, from, to, seconds], index) => {
  if (at < 0 || Math.abs(from - to) < 0.01) return sum;
  const next = trace.moves[index + 1];
  return sum + Math.min(seconds, next ? next[0] - at : seconds);
}, 0);
const counts = new Map();
for (const [, kind, name] of trace.events) counts.set(`${kind} ${name}`, (counts.get(`${kind} ${name}`) ?? 0) + 1);

console.log(`Wrote ${outFile}`);
console.log(`Fight ${trace.duration} s · damage ${total.toFixed(0)} · DPS ${(total / trace.duration).toFixed(1)}`);
console.log(`Events ${trace.events.length} · moves ${trace.moves.length} · mana ${trace.mana.length} · damage ${trace.damage.length}`);
console.log(`Walks after the pull: ${walks.length} (in ${walks.filter(e => e[2] === 'Move in').length}, out ${walks.filter(e => e[2] === 'Move out').length}) · walking time ≈ ${walkTime.toFixed(1)} s (${(100 * walkTime / trace.duration).toFixed(0)}%)`);
console.log(`Melee share (${meleeNames.join(', ')}): ${(100 * melee / total).toFixed(1)}%`);
console.log('Damage by ability:', [...byName].sort((a, b) => b[1] - a[1]).map(([n, v]) => `${n} ${(100 * v / total).toFixed(1)}%`).join(' · '));
console.log('Event counts:', [...counts].map(([k, v]) => `${k} ×${v}`).join(' · '));
if (missingIcons.size) console.log(`Icons not in ${iconDir} (shown without a picture): ${[...missingIcons].join(', ')}`);
