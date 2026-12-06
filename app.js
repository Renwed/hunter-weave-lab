const $ = id => document.getElementById(id);
const seek = $('seek');
const start = Number(seek.min);

// Range boundaries used by the sim export (centre-to-centre yards).
const MELEE_RANGE = 5;
const SHOOT_RANGE = 11.67;

const explanations = {
  move: 'Your hunter moves between shooting range and melee range.',
  melee: 'Your melee weapon swings at the target.',
  ranged: 'Your ranged weapon fires automatically.',
  cast: 'An ability fires from your action priority list.',
  cooldown: 'Your setup uses an offensive cooldown or consumable.',
};

/* ---------- Formatting helpers ---------- */

function timeText(seconds) {
  const hundredths = Math.round(Math.abs(seconds) * 100);
  const minutes = Math.floor(hundredths / 6000);
  const remainder = ((hundredths % 6000) / 100).toFixed(2).padStart(5, '0');
  return `${seconds < 0 && hundredths > 0 ? '−' : ''}${minutes}:${remainder}`;
}

/** Parses WoWSims duration strings such as "-20s", "-1700ms" or "400ms" into seconds. */
function durationSeconds(value) {
  const number = Number.parseFloat(value);
  return String(value).trim().endsWith('ms') ? number / 1000 : number;
}

function secondsLabel(seconds) {
  return `${seconds < 0 ? '−' : ''}${Math.abs(seconds).toFixed(2)} s`;
}

/** Binary search: index of the last record at or before `time` (ties broken by log order). */
function lastAt(records, time, order = [], line = Infinity) {
  let low = 0;
  let high = records.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const at = records[mid][0];
    if (at < time || (at === time && (order[mid] ?? 0) <= line)) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}

function plainWords(key) {
  return key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase());
}

/** Reads a colour token from the stylesheet so the canvases follow light/dark mode. */
function token(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888';
}

/* ---------- APL list ---------- */

function actionName(action, catalog) {
  const [kind, value] = Object.entries(action).find(([key]) => key !== 'condition') ?? ['', {}];
  const id = value.spellId;
  if (id) {
    const name = catalog[`s${id.spellId}`]?.[0] ?? catalog[`i${id.itemId}`]?.[0] ?? catalog[`o${id.otherId}`]?.[0] ??
      (id.otherId === 'OtherActionResourcePotion' ? 'Resource potion' : 'Spell ' + (id.spellId ?? id.itemId));
    if (id.tag === 1 && id.spellId === 14266) return 'Queue ' + name;
    if (kind === 'multidot') return `${name} (up to ${value.maxDots} targets)`;
    return name;
  }
  if (kind === 'autocastOtherCooldowns') return 'Use other cooldowns';
  if (kind === 'groupReference') return `Run ${value.groupName} group`;
  if (kind === 'move' && value.rangeFromTarget?.const) return `Move to ${value.rangeFromTarget.const.val} yd`;
  if (kind === 'move' && value.rangeFromTarget?.variableRef) return `Move to ${value.rangeFromTarget.variableRef.name}`;
  if (kind === 'move') return 'Move to calculated range';
  if (kind === 'wait' && value.duration?.const) return `Wait ${secondsLabel(durationSeconds(value.duration.const.val))}`;
  if (kind === 'wait' && value.duration?.gcdTimeToReady) return 'Wait for the global cooldown';
  if (kind === 'wait') return 'Wait (calculated)';
  return plainWords(kind);
}

function prepullTime(item) {
  return durationSeconds(item.doAtValue.const.val);
}

// Plain-English "when to use it" lines from the rotation guide, keyed by APL row id.
const trackNote = 'Cast the one that matches the boss’s creature type.';
const aplGuide = {
  'apl-prepull-1': 'Track the boss’s creature type. With Improved Tracking 5/5 this adds damage against it: about +55 DPS.',
  'apl-prepull-2': 'Hunter’s Mark is up before the first shot.',
  'apl-prepull-3': 'To get to your spot. The sim never casts Aspect of the Hawk.',
  'apl-prepull-4': 'Walk to about 11.7 yards from the boss: your shooting spot.',
  'apl-prepull-5': 'Single target. It lands right as the pull starts.',
  'apl-prepull-6': 'Single target, fight 15 s or longer. The potion buff covers the opener.',
  'apl-prepull-7': 'Skyborne racial. Its buff is up for the pull.',
  'apl-priority-1': 'Last 2.25 seconds of the fight, standing in melee (5 yards).',
  'apl-priority-2': 'Last 0.25 seconds, within 10 yards (last-chance use).',
  'apl-priority-3': 'Mana at 83% or lower and more than 13 seconds left.',
  'apl-priority-4': 'Mana at 80% or lower.',
  'apl-priority-5': 'Single target, more than 20 s left, and either mana at 75%+ or 100 s or less left in the fight.',
  'apl-priority-6': 'Hunter’s Mark is not on the target.',
  'apl-priority-7': 'Whenever it’s ready. Top damage priority.',
  'apl-priority-8': 'Only with 2+ targets or the last 12 seconds, and you’re in melee.',
  'apl-priority-9': 'Trinkets, Rapid Fire and so on, on cooldown. The sim fires them automatically.',
  'apl-priority-10': 'Single target, more than 2 s left, ready in 0.5 s or less.',
  'apl-priority-11': 'In melee (5 yards) and more than 12 s left.',
  'apl-priority-12': 'Max rank. Melee filler when you’re not low on mana.',
  'apl-priority-13': 'Same filler, used instead of the max rank when mana is under 15% and more than 30 s are left.',
  'apl-priority-14': 'Keep it up on every target (more than 2 s left). Don’t overlap it.',
  'apl-priority-15': 'On cooldown, unless mana is under 8% with more than 60 s left.',
  'apl-priority-16': 'Rank 1, on cooldown. The sim uses Rank 1 to save mana.',
  'apl-priority-17': 'Queue it so it lands on your next melee swing.',
  'apl-priority-18': 'Walk in and out for a melee swing when it fits. See the Weave group.',
  'apl-group-1-1': 'If the GCD has 0.45 s or less left, wait for it instead of starting something new.',
  'apl-group-1-2': 'Wait about 0.55 s at melee range so the swing actually goes off.',
  'apl-group-1-3': 'Walk in only if the trip fits: the next Auto Shot must be more than 0.8 s away (0.5 s with 2+ targets), and you must get in, swing and get back before it’s due.',
  'apl-group-1-4': 'Walk straight back to 11.7 yards and keep shooting.',
  'apl-group-1-5': 'Time your walk-in so you arrive just as your melee swing is ready (about 0.2 s early).',
  'apl-group-2-1': trackNote, 'apl-group-2-2': trackNote, 'apl-group-2-3': trackNote, 'apl-group-2-4': trackNote,
  'apl-group-2-5': trackNote, 'apl-group-2-6': trackNote, 'apl-group-2-7': trackNote,
};

/** rows: [{item, label, id}] */
function addApl(rows, title, catalog, expanded = false) {
  const section = document.createElement('details');
  section.open = expanded;
  const heading = document.createElement('summary');
  heading.textContent = `${title} · ${rows.length}`;
  const list = document.createElement('ol');
  list.className = 'apl-list';
  for (const {item, label, id} of rows) {
    const row = document.createElement('li');
    row.className = 'apl-row' + (item.hide ? ' is-disabled' : '');
    if (id) row.id = id;
    const order = document.createElement('span');
    order.textContent = label;
    const name = document.createElement('span');
    name.textContent = actionName(item.action, catalog) + (item.hide ? ' (disabled)' : '');
    if (aplGuide[id]) {
      const when = document.createElement('small');
      when.textContent = aplGuide[id];
      name.append(when);
    }
    const details = document.createElement('details');
    const caption = document.createElement('summary');
    caption.textContent = item.action.condition ? 'Conditions and settings' : 'Action settings';
    const raw = document.createElement('pre');
    raw.textContent = JSON.stringify(item.action, null, 2);
    details.append(caption);
    if (item.notes) {
      const notes = document.createElement('p');
      notes.textContent = item.notes;
      details.append(notes);
    }
    details.append(raw);
    row.append(order, name, details);
    list.append(row);
  }
  section.append(heading, list);
  $('apl').append(section);
}

/** Opens any collapsed <details> around an APL row, then scrolls it into view. */
function revealAplRow(id) {
  const row = $(id);
  if (!row) return;
  for (let node = row.parentElement; node; node = node.parentElement) {
    if (node.tagName === 'DETAILS') node.open = true;
  }
  document.querySelectorAll('.apl-row.is-current').forEach(el => el.classList.remove('is-current'));
  row.classList.add('is-current');
  row.scrollIntoView({block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'});
}

/* ---------- Canvases ---------- */

/** Sizes a canvas backing store to its CSS box at the device pixel ratio. */
function prepareCanvas(canvas) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const ratio = window.devicePixelRatio || 1;
  const width = canvas.clientWidth || canvas.width;
  const height = canvas.clientHeight || canvas.height;
  const pixelWidth = Math.round(width * ratio);
  const pixelHeight = Math.round(height * ratio);
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  return {ctx, width, height};
}

function drawArena(distance, zone) {
  const prepared = prepareCanvas($('arena-map'));
  if (!prepared) return;
  const {ctx, width, height} = prepared;
  const colors = {
    melee: token('--melee'), ranged: token('--ranged'), dead: token('--dead'),
    text: token('--text'), muted: token('--muted'), panel: token('--panel'), cd: token('--cd'),
  };
  // Fit 0–13 yd to the right of the target and keep the rings inside the canvas height.
  const scale = Math.min((height / 2 - 8) / SHOOT_RANGE, (width * 0.6) / 13.5);
  const x = Math.min(width / 2, width - 13.5 * scale - 10);
  const y = height / 2;
  const ring = (radius, fill, alpha, stroke, dashed = false) => {
    ctx.beginPath();
    ctx.arc(x, y, radius * scale, 0, Math.PI * 2);
    if (fill) {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    ctx.setLineDash(dashed ? [4, 5] : []);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = stroke;
    ctx.stroke();
    ctx.setLineDash([]);
  };
  // Ranged zone (everything beyond the shoot spot), dead zone, then melee.
  ctx.globalAlpha = 0.08;
  ctx.fillStyle = colors.ranged;
  ctx.fillRect(0, 0, width, height);
  ctx.globalAlpha = 1;
  ring(SHOOT_RANGE, colors.panel, 1, colors.ranged);
  ring(SHOOT_RANGE, colors.dead, 0.12, colors.ranged);
  ring(MELEE_RANGE, colors.melee, 0.22, colors.melee);

  // Yard ruler along the line to the hunter.
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + 13.5 * scale, y);
  ctx.setLineDash([3, 5]);
  ctx.strokeStyle = colors.muted;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.font = '500 11px "IBM Plex Mono", ui-monospace, monospace';
  ctx.textAlign = 'center';
  ctx.fillStyle = colors.muted;
  for (const [yards, label] of [[MELEE_RANGE, '5'], [SHOOT_RANGE, '11.67']]) {
    const tickX = x + yards * scale;
    ctx.fillRect(tickX - 0.5, y - 5, 1, 10);
    ctx.fillText(label, tickX, y + 20);
  }

  // Target.
  ctx.beginPath();
  ctx.arc(x, y, Math.max(9, 1.3 * scale), 0, Math.PI * 2);
  ctx.fillStyle = colors.melee;
  ctx.fill();
  ctx.font = '700 13px "DM Sans", system-ui, sans-serif';
  ctx.fillStyle = colors.panel;
  ctx.fillText('B', x, y + 4.5);
  ctx.fillStyle = colors.muted;
  ctx.font = '500 11px "DM Sans", system-ui, sans-serif';
  ctx.fillText('Target', x, y - Math.max(9, 1.3 * scale) - 6);

  // Hunter.
  const playerX = x + distance * scale;
  const zoneColor = zone === 'Melee' ? colors.melee : zone === 'Ranged' ? colors.ranged : colors.dead;
  ctx.beginPath();
  ctx.arc(playerX, y, 11, 0, Math.PI * 2);
  ctx.fillStyle = colors.ranged;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = colors.panel;
  ctx.stroke();
  ctx.font = '700 12px "DM Sans", system-ui, sans-serif';
  ctx.fillStyle = colors.panel;
  ctx.fillText('H', playerX, y + 4.5);
  ctx.font = '600 12px "DM Sans", system-ui, sans-serif';
  ctx.fillStyle = zoneColor;
  ctx.fillText(zone, playerX, y - 19);
}

function positionAt(move, time) {
  if (!move) return 12;
  if (!(move[3] > 0)) return move[2];
  return move[1] + (move[2] - move[1]) * Math.min(1, Math.max(0, (time - move[0]) / move[3]));
}

function drawDistance(moves, from, to) {
  const prepared = prepareCanvas($('distance-chart'));
  if (!prepared) return;
  const {ctx, width, height} = prepared;
  const y = distance => height - 6 - distance / 13 * (height - 12);
  // Dead zone band and boundary lines.
  ctx.globalAlpha = 0.12;
  ctx.fillStyle = token('--dead');
  ctx.fillRect(0, y(SHOOT_RANGE), width, y(MELEE_RANGE) - y(SHOOT_RANGE));
  ctx.globalAlpha = 1;
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 4]);
  for (const [yards, color] of [[MELEE_RANGE, token('--melee')], [SHOOT_RANGE, token('--ranged')]]) {
    ctx.beginPath();
    ctx.moveTo(0, Math.round(y(yards)) + 0.5);
    ctx.lineTo(width, Math.round(y(yards)) + 0.5);
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.55;
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  ctx.setLineDash([]);
  ctx.beginPath();
  for (let x = 0; x <= width; x++) {
    const sample = from + x / width * (to - from);
    const sampleY = y(positionAt(moves[lastAt(moves, sample)], sample));
    if (x === 0) ctx.moveTo(x, sampleY);
    else ctx.lineTo(x, sampleY);
  }
  ctx.strokeStyle = token('--move');
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.stroke();
}

/* ---------- Guided tours ---------- */
// [event index, title, copy, optional stop time]. Indices point into trace.json events.

const openerTour = [
  [0, 'Set up before the pull', 'Your sim tracks the boss’s creature type at −24 s (Track Dragonkin here; with Improved Tracking 5/5 it is worth about 55 DPS), puts on Aspect of the Cheetah at −20 s and walks to 11.67 yd at −19 s. The replay starts at −7 s to skip the wait, so all three show at −7 s. Aspect of the Hawk is never cast.'],
  [3, 'Elemental Blessing', 'At −6 s you use Elemental Blessing, the Skyborne racial, so its buff is up for the pull. In this run its extra speed lasts until 9.49 s, so the first weaves walk a little faster: 0.69 s per crossing instead of 0.79 s.'],
  [4, 'Hunter’s Mark and Frenzy Potion', 'Hunter’s Mark goes on at −4.50 s, so it is up before the first shot. Major Frenzy Potion follows at −2.50 s, so its buff covers the opener.'],
  [6, 'Pre-cast Aimed Shot', 'Aimed Shot starts casting at −1.90 s and finishes at −0.19 s. Its damage lands at 0.10 s, right as the pull starts.'],
  [8, 'Open at range', 'At 0.00 s the first Auto Shot fires, Rapid Fire goes up, Serpent Sting goes on and Raptor Strike is queued for your next swing, all at the same displayed timestamp. You are still at 11.67 yd.'],
  [12, 'Walk in after the Auto Shot', 'At 0.50 s the walk from 11.67 yd to 4.50 yd begins. With Elemental Blessing on top of Aspect of the Cheetah it takes 0.69 s. Queueing Raptor Strike is separate from the swing that delivers it.'],
  [13, 'Raptor Strike, then Immolation Trap', 'At 1.14 s the queued Raptor Strike lands as your swing. Immolation Trap follows at 1.47 s: you are in melee and more than 12 s are left.'],
  [15, 'Walk back to shooting range', 'At 1.69 s you head back out from 4.50 yd. Wait until you are back at 11.67 yd before using a ranged attack.'],
  [16, 'Shoot, then weave again', 'Auto Shot fires at 2.84 s and Arcane Shot at 2.94 s. That drops mana to about 82%, so Razorlash Root (83% or lower) goes in at the same moment. The next weave at 3.20 s gets a normal swing at 3.94 s, then Mongoose Bite, your top damage priority, at 4.44 s.'],
];

const clipStart = 13.33;
const clipEnd = 25.82;
const combatTour = [
  [38, 'Begin at shooting range', 'At 13.33 s you are at 11.67 yd and start casting Aimed Shot. The two timer bars follow the next recorded Auto Shot and melee swing.'],
  [39, 'Auto Shot during the cast', 'Auto Shot fires at 13.48 s while Aimed Shot is still casting. Aimed Shot finishes at 14.55 s and hits at 14.84 s. Stay at range until the cast is done.'],
  [41, 'Queue Raptor Strike', 'At 14.83 s Raptor Strike is queued to replace your next melee swing. Serpent Sting fell off at 15.29 s and goes straight back on at 15.33 s, then Auto Shot fires at 15.37 s.'],
  [44, 'Cross the dead zone', 'Right after that Auto Shot, at 15.83 s, the walk starts at 11.67 yd and heads to 4.50 yd. With Aspect of the Cheetah it takes 0.79 s.'],
  [45, 'Raptor Strike and Mongoose Bite', 'At 16.56 s Raptor Strike lands as your swing, and Windfury procs on it. Mongoose Bite, your top damage priority, follows at 16.83 s.'],
  [47, 'Head back out', 'At 17.11 s you turn around. The walk back to 11.67 yd takes 0.79 s, and Arcane Shot fires at 18.33 s.'],
  [50, 'A swing with Immolation Trap', 'The second weave starts at 19.83 s. It gets a normal swing at 20.56 s and Immolation Trap on the same moment, because you are in melee and more than 12 s are left.'],
  [61, 'Aimed Shot, then a Raptor Strike weave', 'Aimed Shot casts from 22.03 s to 23.74 s; Raptor Strike is queued and the walk starts the moment it ends. Raptor Strike lands at 24.48 s with Wing Clip as filler. You are back at range at about 25.82 s, where the loop restarts.', 25.82],
];

/* ---------- Spell bar ---------- */

function buildSpellBar(events, catalog) {
  const tiles = new Map();
  const eventIcons = new Map(events.map(([, , name, icon]) => [name, icon]));
  const groups = [
    ['Before the pull', [['Track Dragonkin', 'Track', 's19879'], ['Aspect of the Cheetah', 'Cheetah', 's5118'],
      ['Elemental Blessing', 'Blessing', 's1259686'], ["Hunter's Mark", 'Mark', 's14325']]],
    ['At range', [['Auto Shot'], ['Aimed Shot'], ['Serpent Sting', 'Sting', 's13555'], ['Arcane Shot'], ['Multi-Shot', 'Multi R1', 's2643']]],
    ['In melee', [['Melee swing', 'Swing'], ['Raptor Strike'], ['Mongoose Bite', 'Bite'], ['Immolation Trap', 'Trap'], ['Wing Clip', null, 's14268']]],
    ['Movement', [['Move in', 'Walk in'], ['Move out', 'Walk out']]],
  ];
  for (const [heading, spells] of groups) {
    const section = document.createElement('section');
    const title = document.createElement('h3');
    title.textContent = heading;
    const row = document.createElement('ul');
    for (const [name, label, id] of spells) {
      const tile = document.createElement('li');
      tile.title = name;
      const icon = eventIcons.get(name) || catalog[id]?.[1];
      const picture = icon ? document.createElement('img') : document.createElement('span');
      if (icon) {
        picture.src = `icons/${icon}.jpg`;
        picture.alt = '';
        picture.width = picture.height = 42;
      } else if (name === 'Move in' || name === 'Move out') {
        picture.className = 'move-symbol';
        picture.textContent = name === 'Move in' ? '↘' : '↖';
        picture.setAttribute('aria-hidden', 'true');
      } else {
        // No icon file for this spell yet: show its initials instead.
        picture.className = 'move-symbol icon-fallback';
        picture.textContent = name.split(/\s+/).filter(word => /^[A-Z]/.test(word)).map(word => word[0]).join('').slice(0, 2);
        picture.setAttribute('aria-hidden', 'true');
      }
      const caption = document.createElement('small');
      caption.textContent = label || name;
      tile.append(picture, caption);
      row.append(tile);
      tiles.set(name, tile);
    }
    section.append(title, row);
    $('spell-bar').append(section);
  }
  return tiles;
}

/* ---------- Replay ---------- */

function startReplay({events, moves, mana, duration, catalog, damage, logOrder}, apl, source) {
  const simUrl = source.trim();
  if (/^https:\/\//.test(simUrl)) $('sim-link').href = simUrl;
  else $('sim-link').hidden = true;

  const spellTiles = buildSpellBar(events, catalog);
  const phases = Array.from(document.querySelectorAll('.weave-phases li'));
  let tourIndex = 0;

  // Event details say "prepull N" / "priority N" (1-based positions in the export).
  const prepullRows = apl.prepullActions
    .map((item, index) => ({item, id: `apl-prepull-${index + 1}`, label: secondsLabel(prepullTime(item))}))
    .sort((a, b) => prepullTime(a.item) - prepullTime(b.item));
  addApl(prepullRows, 'Before the pull', catalog);
  addApl(apl.priorityList.map((item, index) => ({item, id: `apl-priority-${index + 1}`, label: String(index + 1).padStart(2, '0')})),
    'Combat priority', catalog, true);
  for (const [groupIndex, group] of apl.groups.entries()) {
    addApl(group.actions.map((item, index) => ({
      item, id: `apl-group-${groupIndex + 1}-${index + 1}`, label: String(index + 1).padStart(2, '0'),
    })), `${group.name} group`, catalog);
  }

  const attackTrack = kind => {
    const records = [];
    const order = [];
    for (const [index, event] of events.entries()) {
      if (event[1] !== kind) continue;
      records.push(event);
      order.push(logOrder.events[index]);
    }
    return {records, order};
  };
  const autos = attackTrack('ranged');
  const swings = attackTrack('melee');
  let from = clipStart;
  let to = clipEnd;
  let first = 0; // first and last event in the current scope; set by setScope()
  let last = 0;
  let time = from;
  let eventLine = Infinity;
  let eventIndex = first;
  let pendingStop = null;
  let tourSteps = combatTour;
  let renderedIndex = -1;
  let frame = null;
  let previousTime = null;

  let damageStart = 0;
  let damageCursor = -1;
  let totalDamage = 0;
  const damageFormat = new Intl.NumberFormat(undefined, {maximumFractionDigits: 0});
  const dpsFormat = new Intl.NumberFormat(undefined, {maximumFractionDigits: 1});

  function updateDamage() {
    // Damage immediately following a selected cast belongs to that step, up to
    // the next visible action at the same logged timestamp.
    const next = events[eventIndex + 1];
    const damageLine = eventLine !== Infinity && next?.[0] === time
      ? logOrder.events[eventIndex + 1] - 1
      : Infinity;
    const cursor = lastAt(damage, time, logOrder.damage, damageLine);
    if (cursor !== damageCursor) {
      damageCursor = cursor;
      const byAbility = new Map();
      totalDamage = 0;
      for (let index = damageStart; index <= cursor; index++) {
        const [, name, amount] = damage[index];
        byAbility.set(name, (byAbility.get(name) ?? 0) + amount);
        totalDamage += amount;
      }
      const rows = [...byAbility].sort((a, b) => b[1] - a[1]).map(([name, amount]) => {
        const row = document.createElement('li');
        const share = amount / totalDamage;
        row.style.setProperty('--share', `${share * 100}%`);
        const label = document.createElement('span');
        label.textContent = name;
        const value = document.createElement('span');
        value.textContent = `${damageFormat.format(amount)} · ${Math.round(share * 100)}%`;
        row.append(label, value);
        return row;
      });
      $('damage-breakdown').replaceChildren(...rows);
      $('no-damage').hidden = rows.length > 0;
      $('damage-total').textContent = damageFormat.format(totalDamage);
    }
    const elapsed = time - Math.max(0, from);
    $('damage-dps').textContent = elapsed >= 1 ? dpsFormat.format(totalDamage / elapsed) : '—';
  }

  function setScope() {
    const full = $('scope').value === 'full';
    from = full ? start : clipStart;
    to = full ? duration : clipEnd;
    first = lastAt(events, from, logOrder.events, -1) + 1;
    last = lastAt(events, to);
    tourSteps = full ? openerTour : combatTour;
    damageStart = lastAt(damage, Math.max(0, from), logOrder.damage, -1) + 1;
    damageCursor = null;
    $('damage-scope').textContent = full ? 'Since the pull' : 'This loop';
    seek.min = from;
    seek.max = to.toFixed(2);
    $('clip-summary').textContent = full
      ? 'Follow your recorded opener, or explore the whole sim run.'
      : `Three recorded weaves from your APL. The clip loops from ${clipStart.toFixed(2)} s to ${clipEnd.toFixed(2)} s.`;
    $('window-label').textContent = full ? `Full fight · ${timeText(from)} to ${timeText(to)}` : `Weave loop · ${timeText(from)} to ${timeText(to)}`;
    $('markers').replaceChildren();
    for (let i = first; i <= last; i++) {
      const [at, kind] = events[i];
      const marker = document.createElement('span');
      marker.className = 'marker';
      marker.dataset.kind = kind;
      marker.style.left = `${100 * (at - from) / (to - from)}%`;
      $('markers').append(marker);
    }
    $('axis').replaceChildren();
    for (let i = 0; i <= 4; i++) {
      const label = document.createElement('span');
      label.textContent = timeText(from + i / 4 * (to - from));
      label.style.left = `${i * 25}%`;
      $('axis').append(label);
    }
    drawDistance(moves, from, to);
    jump(first);
  }

  function countdown({records, order}, bar) {
    const index = lastAt(records, time, order, eventLine);
    const next = records[index + 1];
    const previous = records[index];
    $(bar).value = previous && next ? (time - previous[0]) / (next[0] - previous[0]) : 0;
    return next ? `${(next[0] - time).toFixed(2)} s` : '—';
  }

  function aplLink(id, text) {
    const link = document.createElement('a');
    link.href = `#${id}`;
    link.textContent = text;
    link.addEventListener('click', event => {
      event.preventDefault();
      revealAplRow(id);
    });
    return link;
  }

  function describeEvent(kind, detail, simTime) {
    const box = $('event-description');
    box.replaceChildren(explanations[kind] ?? '');
    if (simTime !== undefined) {
      box.append(` The sim does this at ${secondsLabel(simTime)}; the replay starts at ${secondsLabel(start)} to skip the wait.`);
    }
    if (!detail) return;
    // "priority 7", or "prepull 1 > group 2.3" when the line runs a group (group 2, action 3).
    const source = /^(prepull|priority) (\d+)(?: > group (\d+)\.(\d+))?$/.exec(detail);
    if (source) {
      const [, list, number, group, action] = source;
      box.append(' From ', aplLink(`apl-${list}-${number}`,
        list === 'priority' ? `APL priority #${number}` : `pre-pull action #${number}`));
      const groupName = group && apl.groups[group - 1]?.name;
      if (groupName) box.append(', ', aplLink(`apl-group-${group}-${action}`, `${groupName} group #${action}`));
      box.append('.');
      return;
    }
    const move = /^([\d.]+) to ([\d.]+) yd · ([\d.]+)s$/.exec(detail);
    if (move) {
      box.append(` ${move[1]} → ${move[2]} yd over ${move[3]} s.`);
      return;
    }
    box.append(` ${detail}`);
  }

  function renderEvent() {
    const [, kind, name, icon, detail, simTime] = events[eventIndex];
    const baseName = name.replace(/^(Start|Queue) /, '');
    for (const [spell, tile] of spellTiles) tile.classList.toggle('active', spell === baseName);
    $('event-name').textContent = name;
    describeEvent(kind, detail, simTime);
    const nextEvent = eventIndex < last ? events[eventIndex + 1] : null;
    $('next-event').textContent = nextEvent
      ? `Up next: ${nextEvent[2]} at ${timeText(nextEvent[0])}`
      : $('scope').value === 'clip'
        ? `Loop restarts at ${timeText(from)}`
        : 'Last event in this run';
    const iconBox = $('event-icon');
    iconBox.replaceChildren();
    if (icon) {
      const img = document.createElement('img');
      img.alt = '';
      img.width = img.height = 38;
      img.src = `icons/${icon}.jpg`;
      img.addEventListener('error', () => img.remove());
      iconBox.append(img);
    }

    const log = $('event-log');
    const feedStart = Math.max(first, eventIndex - 4);
    const rows = events.slice(feedStart, eventIndex + 1).reverse().map(([at, type, title, , note], offset) => {
      const index = eventIndex - offset;
      const li = document.createElement('li');
      const button = document.createElement('button');
      const timestamp = document.createElement('time');
      timestamp.textContent = timeText(at);
      button.type = 'button';
      if (index === eventIndex) button.setAttribute('aria-current', 'true');
      li.dataset.kind = type;
      const moveNote = type === 'move' ? /^([\d.]+) to ([\d.]+) yd/.exec(note ?? '') : null;
      button.append(timestamp, document.createTextNode(moveNote ? `${title} · ${moveNote[1]} → ${moveNote[2]} yd` : title));
      button.addEventListener('click', () => {
        jump(index);
        log.querySelector('[aria-current]')?.focus();
      });
      li.append(button);
      return li;
    });
    log.replaceChildren(...rows);
    renderedIndex = eventIndex;
  }

  function render() {
    const move = moves[lastAt(moves, time, logOrder.moves, eventLine)];
    let distance = positionAt(move, time);
    // Log timestamps are rounded to 0.01 s, so interpolating a walk-in to the
    // moment of a swing can land a few hundredths of a yard short of melee
    // range (e.g. 5.02 yd). A logged swing proves the hunter was in range, so
    // snap to the boundary when the gap is within that rounding error.
    if (distance > MELEE_RANGE && distance - MELEE_RANGE < 0.1) {
      const swing = lastAt(swings.records, time, swings.order, eventLine);
      if (swings.records[swing]?.[0] === time) distance = MELEE_RANGE;
    }
    const walking = time >= 0 && move && time < move[0] + move[3] && Math.abs(move[1] - move[2]) > 0.5;
    const inMelee = distance <= MELEE_RANGE + 0.0001;
    const phase = walking && move[2] > move[1] ? 3 : inMelee ? 2 : walking ? 1 : 0;
    phases.forEach((card, index) => {
      if (index === phase) card.setAttribute('aria-current', 'step');
      else card.removeAttribute('aria-current');
    });
    const [, amount, maximum] = mana[Math.max(0, lastAt(mana, time, logOrder.mana, eventLine))];
    updateDamage();
    $('clock').textContent = timeText(time);
    seek.value = Math.min(time, Number(seek.max));
    seek.setAttribute('aria-valuetext', timeText(time));
    drawArena(distance, inMelee ? 'Melee' : distance < SHOOT_RANGE - 0.0001 ? 'Dead zone' : 'Ranged');
    $('distance').textContent = `${distance.toFixed(2)} yd`;
    $('auto').textContent = countdown(autos, 'auto-bar');
    $('swing').textContent = countdown(swings, 'swing-bar');
    $('mana').textContent = `${amount.toLocaleString()} / ${maximum.toLocaleString()}`;
    $('mana-bar').max = maximum;
    $('mana-bar').value = amount;
    $('prev').disabled = eventIndex === first;
    $('next').disabled = eventIndex === last;
    $('chart-cursor').style.left = `${100 * (time - from) / (to - from)}%`;
    if (eventIndex !== renderedIndex) renderEvent();
  }

  function pause() {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    previousTime = null;
    $('toggle').textContent = '▶ Play';
  }

  function jump(index, fromTour = false, at = events[index][0]) {
    if (!fromTour) closeTour();
    pause();
    eventIndex = index;
    time = at;
    eventLine = time === events[index][0] ? logOrder.events[index] : Infinity;
    render();
  }

  function play() {
    $('toggle').textContent = '❚❚ Pause';
    frame = requestAnimationFrame(tick);
  }

  function tick(now) {
    // Clamp the frame gap so a backgrounded tab does not leap ahead on return.
    if (previousTime !== null) time += Math.min(0.25, (now - previousTime) / 1000) * Number($('speed').value);
    eventLine = Infinity;
    previousTime = now;
    if (pendingStop !== null && time >= pendingStop) {
      pendingStop = null;
      showTourStep();
      return;
    }
    if (time >= to) {
      if ($('scope').value === 'clip') time = from + (time - from) % (to - from);
      else {
        time = to;
        pause();
        eventIndex = last;
        render();
        return;
      }
    }
    eventIndex = Math.max(first, lastAt(events, time));
    render();
    frame = requestAnimationFrame(tick);
  }

  function showTourStep() {
    const [index, title, copy, at = events[index][0]] = tourSteps[tourIndex];
    jump(index, true, at);
    $('tour-count').textContent = `Step ${tourIndex + 1} of ${tourSteps.length} · ${timeText(time)}`;
    $('tour-title').textContent = title;
    $('tour-copy').textContent = copy;
    $('tour-back').disabled = tourIndex === 0;
    $('tour-next').textContent = tourIndex === tourSteps.length - 1 ? 'Play replay' : 'Continue';
    $('tour-next').disabled = false;
    render();
    $('tour-title').focus({preventScroll: true});
  }

  function closeTour() {
    pendingStop = null;
    $('tour').hidden = true;
    pause();
  }

  $('tour-start').onclick = () => {
    pendingStop = null;
    tourIndex = 0;
    $('tour').hidden = false;
    showTourStep();
  };
  $('tour-back').onclick = () => {
    pendingStop = null;
    tourIndex--;
    showTourStep();
  };
  $('tour-next').onclick = () => {
    if (tourIndex === tourSteps.length - 1) {
      closeTour();
      $('toggle').focus();
      play();
      return;
    }
    tourIndex++;
    const [index, , , at = events[index][0]] = tourSteps[tourIndex];
    if (at <= time) return showTourStep();
    pendingStop = at;
    $('tour-next').disabled = true;
    play();
  };
  $('tour-close').onclick = () => {
    closeTour();
    $('tour-start').focus();
  };

  $('toggle').onclick = () => {
    if (frame !== null) {
      pause();
      if (pendingStop !== null) {
        pendingStop = null;
        showTourStep();
      }
      return;
    }
    closeTour();
    if (time >= to) jump(first);
    play();
  };
  $('scope').onchange = setScope;
  $('next').onclick = () => jump(Math.min(last, eventIndex + 1));
  $('prev').onclick = () => jump(Math.max(first, eventIndex - 1));
  $('reset').onclick = () => jump(first);
  function scrub(value) {
    closeTour();
    time = Math.max(from, Math.min(to, value));
    eventLine = Infinity;
    eventIndex = Math.max(first, lastAt(events, time));
    render();
  }
  seek.oninput = () => scrub(seek.value === seek.max ? to : Number(seek.value));
  const chart = $('distance-chart');
  function scrubChart(event) {
    const rect = chart.getBoundingClientRect();
    scrub(from + (event.clientX - rect.left) / rect.width * (to - from));
  }
  chart.addEventListener('pointerdown', event => {
    chart.setPointerCapture(event.pointerId);
    scrubChart(event);
  });
  chart.addEventListener('pointermove', event => {
    if (chart.hasPointerCapture(event.pointerId)) scrubChart(event);
  });
  document.addEventListener('keydown', event => {
    if (event.repeat || event.altKey || event.ctrlKey || event.metaKey ||
      event.target.closest?.('input, select, button, a, summary, textarea')) return;
    const controls = {Space: 'toggle', ArrowRight: 'next', ArrowLeft: 'prev'};
    if (Object.hasOwn(controls, event.code)) {
      event.preventDefault();
      $(controls[event.code]).click();
    }
  });

  // Redraw the canvases when their size or the colour scheme changes.
  const redraw = () => {
    drawDistance(moves, from, to);
    render();
  };
  let resizeFrame = null;
  const scheduleRedraw = () => {
    if (resizeFrame !== null) return;
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = null;
      redraw();
    });
  };
  if ('ResizeObserver' in window) {
    const observer = new ResizeObserver(scheduleRedraw);
    observer.observe($('arena-map'));
    observer.observe(chart);
  } else {
    window.addEventListener('resize', scheduleRedraw);
  }
  matchMedia('(prefers-color-scheme: light)').addEventListener?.('change', scheduleRedraw);
  document.fonts?.ready.then(scheduleRedraw);

  setScope();
}

// Links that point at the dead-zone explainer open it before scrolling there.
document.addEventListener("click", event => {
  const link = event.target.closest?.("a[data-open]");
  if (!link) return;
  const panel = document.getElementById(link.dataset.open);
  if (panel?.tagName === "DETAILS") panel.open = true;
});
const openFromHash = () => {
  if (location.hash === "#deadzone") document.getElementById("deadzone").open = true;
};
openFromHash();
window.addEventListener("hashchange", openFromHash);

Promise.all([
  fetch('trace.json').then(response => response.json()),
  fetch('apl.json').then(response => response.json()),
  fetch('source.txt').then(response => response.text()),
]).then(data => startReplay(...data)).catch(error => {
  $('event-name').textContent = 'Replay unavailable';
  $('event-description').textContent = 'The replay data could not be loaded. Refresh the page to try again.';
  console.error(error);
});
