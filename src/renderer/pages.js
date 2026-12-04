// The Key binds and Stats pages (the Main page is ui.js).
const tb = window.toolbox;
const VR = new URLSearchParams(location.search).has('vr');
let settings = await tb.getSettings();
let state = (await tb.getState()).state;
tb.onSettings(s => { settings = s; renderBinds(); });
tb.onState(s => { state = s; renderBinds(); renderHook(); });

/* ---- tabs ---- */
let tab = 'main';
// 'My Toolbox' opens a list of the pages
const menu = document.getElementById('menu'), menuBtn = document.getElementById('menu-btn');
const setMenu = open => { menu.hidden = !open; menuBtn.classList.toggle('open', open); };
menuBtn.onclick = e => { e.stopPropagation(); setMenu(menu.hidden); };
document.addEventListener('click', e => { if (!menu.hidden && !menu.contains(e.target)) setMenu(false); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') setMenu(false); });
document.querySelectorAll('.tabs button').forEach(b => {
  b.onclick = async () => {
    setMenu(false);
    tab = b.dataset.tab;
    document.querySelectorAll('.tabs button').forEach(x => x.classList.toggle('sel', x === b));
    document.querySelectorAll('body > main').forEach(m => { m.hidden = m.id !== 'tab-' + tab; });
    const hist = await tb.watchStats(tab === 'stats'); // stats are only collected while you look at them (or reports are on)
    if (tab === 'stats') { history = hist || []; renderStats(); }
  };
});

/* ---- key binds ---- */
// the switchable ones open (click the row) to show three binds: toggle, turn on, turn off
const ACTIONS = [
  ['mic', 'Mic', true],
  ['listen', 'Listening', true],
  ['captions', 'Subtitles / captions', true],
  ['clear', 'Clear the captions'],
  ['window', 'Show / hide this window'],
];
const MODES = [['', 'Toggle (on ⇄ off)'], [':on', 'Turn on'], [':off', 'Turn off']];
const BIND_IDS = ACTIONS.flatMap(([id, , sw]) => (sw ? MODES.map(([m]) => id + m) : [id]));
const openBinds = new Set();
const KEYNAME = { Space: 'Space', Enter: 'Enter', Tab: 'Tab', Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']',
  Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left',
  ArrowRight: 'Right', Insert: 'Insert', Delete: 'Delete', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
  NumpadAdd: 'numadd', NumpadSubtract: 'numsub', NumpadMultiply: 'nummult', NumpadDivide: 'numdiv', NumpadDecimal: 'numdec', Pause: 'Pause', ScrollLock: 'Scrolllock' };
function accelerator(e) {
  let key = null;
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
  else if (/^Numpad\d$/.test(e.code)) key = 'num' + e.code.slice(6);
  else if (/^F\d{1,2}$/.test(e.code)) key = e.code;
  else key = KEYNAME[e.code] || null;
  if (!key) return null; // a modifier on its own
  return [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super', key].filter(Boolean).join('+');
}
let listening = null;
const bindsEl = document.getElementById('binds');
function bindRow(id, label, sub) {
    const row = document.createElement('div'); row.className = 'bind' + (sub ? ' sub' : '');
    const name = document.createElement('span'); name.textContent = label;
    const cap = document.createElement('span'), acc = settings.keybinds?.[id];
    const failed = state.keybindFailed?.[id];
    cap.className = 'cap' + (listening === id ? ' listening' : failed ? ' failed' : '');
    cap.textContent = listening === id ? 'Press the keys…' : acc ? acc + (failed ? ' · taken by another app' : '') : 'Not set';
    const set = document.createElement('button'); set.textContent = 'Set'; set.hidden = VR;
    set.onclick = () => { listening = id; renderBinds(); };
    const clr = document.createElement('button'); clr.textContent = 'Clear'; clr.hidden = VR; clr.style.visibility = acc ? '' : 'hidden';
    clr.onclick = () => tb.setSettings({ keybinds: { [id]: '' } });
    row.append(name, cap, set, clr);
    return row;
}
function renderBinds() {
  bindsEl.replaceChildren(...ACTIONS.flatMap(([id, label, switchable]) => {
    if (!switchable) return [bindRow(id, label)];
    // a header you click to open or close (▶ closed, ▼ open), with the keys already set shown on it
    const open = openBinds.has(id) || listening?.startsWith(id);
    const head = document.createElement('div'); head.className = 'bind head';
    const name = document.createElement('button'); name.className = 'bind-toggle';
    name.textContent = (open ? '▼ ' : '▶ ') + label;
    name.onclick = () => { open ? openBinds.delete(id) : openBinds.add(id); renderBinds(); };
    const set = MODES.map(([m, l]) => settings.keybinds?.[id + m] ? `${l.split(' (')[0]}: ${settings.keybinds[id + m]}` : null).filter(Boolean);
    const sum = document.createElement('span'); sum.className = 'summary'; sum.textContent = set.length ? set.join(' · ') : 'Not set';
    sum.onclick = name.onclick;
    head.append(name, sum, document.createElement('span'), document.createElement('span'));
    return open ? [head, ...MODES.map(([m, l]) => bindRow(id + m, l, true))] : [head];
  }));
}
window.addEventListener('keydown', e => {
  if (!listening) return;
  e.preventDefault(); e.stopPropagation();
  const id = listening;
  if (e.code === 'Escape') { listening = null; return renderBinds(); }
  if (e.code === 'Backspace' && !e.ctrlKey && !e.altKey && !e.shiftKey) { listening = null; return tb.setSettings({ keybinds: { [id]: '' } }); }
  const acc = accelerator(e);
  if (!acc) return; // wait for a non-modifier key
  listening = null;
  // one action per key combination
  const patch = { [id]: acc };
  for (const other of BIND_IDS) if (other !== id && settings.keybinds?.[other] === acc) patch[other] = '';
  tb.setSettings({ keybinds: patch });
}, true);
renderBinds();

/* ---- stats ---- */
let history = [];
const pct = v => (v == null ? '–' : Math.round(v) + '%');
const gbs = v => (v == null ? '–' : (v / 1e9).toFixed(1) + ' GB');
const mbs = v => (v == null ? '–' : Math.round(v / 1048576) + ' MB');
const msf = v => (v == null ? '–' : v >= 1000 ? (v / 1000).toFixed(1) + ' s' : Math.round(v) + ' ms');
// [label, value from a sample, text, warn level (0 ok, 1 warn, 2 bad), max of the graph]
const SECTIONS = {
  game: [
    ['GPU', s => s.game?.gpu, pct, v => (v > 95 ? 1 : 0), () => 100],
    ['Video memory', s => s.game?.vram, gbs, () => 0, s => s.pc.vramTotal],
    ['CPU (whole CPU)', s => s.game?.cpu, pct, () => 0, () => 100],
    ['RAM', s => s.game?.ram, gbs, () => 0, s => s.pc.ramTotal],
  ],
  vr: [
    ['Frames a second', s => s.vr?.fps, (v, s) => (v == null ? '–' : Math.round(v) + (s.vr?.hz ? ` / ${Math.round(s.vr.hz)}` : '')), (v, s) => (s.vr?.hz && v < s.vr.hz * 0.9 ? 1 : 0), s => s.vr?.hz || 120],
    ['Reprojected frames', s => s.vr?.reprojectedPct, pct, v => (v > 25 ? 2 : v > 10 ? 1 : 0), () => 100],
    ['Dropped frames a second', s => s.vr?.droppedPerSec, v => (v == null ? '–' : v.toFixed(1)), v => (v > 1 ? 1 : 0), () => 10],
    ['Game GPU time per frame', s => s.vr?.gameGpuMs, v => (v == null ? '–' : v.toFixed(1) + ' ms'), (v, s) => (s.vr?.hz && v > 1000 / s.vr.hz ? 1 : 0), s => (s.vr?.hz ? 2000 / s.vr.hz : 22)],
    ['SteamVR GPU time per frame', s => s.vr?.compositorGpuMs, v => (v == null ? '–' : v.toFixed(1) + ' ms'), () => 0, () => 5],
  ],
  pc: [
    ['GPU', s => s.pc.gpu, pct, v => (v > 95 ? 1 : 0), () => 100],
    ['Video memory', s => s.pc.vramUsed, (v, s) => gbs(v) + (s.pc.vramTotal ? ' / ' + gbs(s.pc.vramTotal) : ''), (v, s) => (s.pc.vramTotal && v / s.pc.vramTotal > 0.92 ? 2 : 0), s => s.pc.vramTotal],
    ['GPU temperature', s => s.pc.temp, v => (v == null ? '–' : v + ' °C'), v => (v > 83 ? 1 : 0), () => 100],
    ['GPU clock', s => s.pc.clock, v => (v == null ? '–' : v + ' MHz'), () => 0, () => 2200],
    ['GPU power', s => s.pc.power, (v, s) => (v == null ? '–' : Math.round(v) + ' W' + (s.pc.powerLimit ? ' / ' + Math.round(s.pc.powerLimit) : '')), () => 0, s => s.pc.powerLimit || 300],
    ['CPU', s => s.pc.cpu, pct, v => (v > 90 ? 1 : 0), () => 100],
    ['RAM', s => s.pc.ramUsed, (v, s) => gbs(v) + ' / ' + gbs(s.pc.ramTotal), (v, s) => (v / s.pc.ramTotal > 0.9 ? 2 : 0), s => s.pc.ramTotal],
  ],
  app: [
    ['CPU (whole CPU)', s => s.app.cpu, pct, () => 0, () => 100],
    ['RAM', s => s.app.ram, mbs, () => 0, s => s.pc.ramTotal / 4],
    ['GPU', s => s.app.gpu, pct, v => (v > 15 ? 1 : 0), () => 100],
    ['Video memory', s => s.app.vram, mbs, v => (v > 2.5e9 ? 1 : 0), s => s.pc.vramTotal],
    ['Speech recognition per sentence', s => s.app.speechMs, msf, v => (v > 3500 ? 1 : 0), () => 5000],
    ['Translation per line', s => s.app.translateMs, msf, v => (v > 2000 ? 1 : 0), () => 3000],
  ],
};
function spark(canvas, values, max, level) {
  const dpr = devicePixelRatio || 1, w = 120, h = 24;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const c = canvas.getContext('2d'); c.scale(dpr, dpr);
  const pts = values.slice(-60);
  if (!max || pts.every(v => v == null)) return;
  c.strokeStyle = level === 2 ? '#ff6b6b' : level === 1 ? '#f0b54a' : '#4fb3ff'; c.lineWidth = 1.5;
  c.beginPath(); let started = false;
  pts.forEach((v, i) => {
    if (v == null) { started = false; return; }
    const x = (i / 59) * w, y = h - 1 - Math.min(1, v / max) * (h - 2);
    if (started) c.lineTo(x, y); else { c.moveTo(x, y); started = true; }
  });
  c.stroke();
}
function renderSection(id, rows, s) {
  const el = document.getElementById('st-' + id);
  el.replaceChildren(...rows.map(([label, get, fmt, warn, maxOf]) => {
    const row = document.createElement('div'); row.className = 'stat';
    const v = get(s), lvl = v == null ? 0 : warn(v, s);
    const n = document.createElement('span'); n.textContent = label;
    const b = document.createElement('b'); b.textContent = fmt(v, s); b.className = lvl === 2 ? 'bad' : lvl === 1 ? 'warn' : '';
    const cv = document.createElement('canvas');
    row.append(n, b, cv);
    spark(cv, history.map(h => { try { return get(h); } catch { return null; } }), maxOf(s), lvl);
    return row;
  }));
}
function renderStats() {
  const s = history[history.length - 1];
  if (!s) return; // nothing measured yet
  document.getElementById('st-game-title').textContent = s.game ? `Game: ${s.game.name}` : 'Game';
  if (s.game) renderSection('game', SECTIONS.game, s);
  else document.getElementById('st-game').innerHTML = '<div class="nodata">No game found. Start one and it shows up here (the busiest program on the GPU).</div>';
  document.getElementById('st-vr-card').hidden = !s.vr;
  if (s.vr) renderSection('vr', SECTIONS.vr, s);
  document.getElementById('st-pc-title').textContent = s.pc.gpuName ? `This PC · ${s.pc.gpuName}` : 'This PC';
  renderSection('pc', SECTIONS.pc.filter(r => r[1](s) != null || r[0] === 'GPU' || r[0] === 'CPU'), s);
  renderSection('app', SECTIONS.app, s);
}
tb.onStats(s => { history.push(s); if (history.length > 150) history.shift(); if (tab === 'stats') renderStats(); });

/* ---- performance reports ---- */
// reports go to the built-in report channel; people only see the community button
function renderHook() {
  document.getElementById('discord-link').hidden = !state.discordInvite;
  document.getElementById('hook-hint').textContent = state.reportSent ? 'Last report sent at ' + new Date(state.reportSent).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + '.' : '';
}
const repHint = document.getElementById('rep-hint');
document.getElementById('discord-link').onclick = () => tb.openDiscord();
document.getElementById('licenses').onclick = () => tb.openLicenses();
document.getElementById('rep-send').onclick = async () => {
  repHint.textContent = 'Sending…';
  const r = await tb.sendReport();
  repHint.textContent = r.ok ? 'Sent.' : r.error;
};
document.getElementById('rep-save').onclick = async () => { const r = await tb.saveReport(); if (r.ok) repHint.textContent = 'Saved to ' + r.path; };
document.getElementById('rep-preview').onclick = async () => {
  const pre = document.getElementById('rep-json');
  if (!pre.hidden) { pre.hidden = true; return; }
  pre.textContent = JSON.stringify(await tb.statsReport(), null, 2); pre.hidden = false;
};
renderHook();

/* ---- Key binds: Keyboard / VR controllers ---- */
document.querySelectorAll('.subtabs button').forEach(b => {
  b.onclick = () => {
    document.querySelectorAll('.subtabs button').forEach(x => x.classList.toggle('sel', x === b));
    document.getElementById('sub-keys').hidden = b.dataset.sub !== 'keys';
    document.getElementById('sub-vr').hidden = b.dataset.sub !== 'vr';
  };
});
// a small in-page picker (native dropdowns don't show inside VR overlays)
function pickFrom(title, opts, cur, done) {
  const sheet = document.getElementById('sheet');
  sheet.querySelector('.sheet-title').textContent = title;
  sheet.querySelector('.sheet-list').replaceChildren(...opts.map(o => {
    const b = document.createElement('button'); b.textContent = o.l; b.className = o.v === cur ? 'sel' : '';
    b.onclick = () => { sheet.hidden = true; done(o.v); };
    return b;
  }));
  sheet.hidden = false;
}
const vrInfo = await tb.vrbindsInfo();
const vrType = () => {
  const c = settings.vrbinds?.controller || 'auto';
  return c !== 'auto' ? c : state.vrController || settings.vrbinds?.detected || '';
};
function renderVR() {
  const c = settings.vrbinds?.controller || 'auto', type = vrType(), info = vrInfo.controllers[type];
  const found = state.vrController || settings.vrbinds?.detected;
  const ctl = document.getElementById('vr-ctl');
  ctl.textContent = c === 'auto' ? (found ? `Automatic: ${vrInfo.controllers[found]?.name || found}` : 'Automatic (not found yet)') : vrInfo.controllers[c]?.name || c;
  ctl.onclick = () => pickFrom('Controllers', [{ v: 'auto', l: 'Find them automatically' }, ...Object.entries(vrInfo.controllers).map(([v, x]) => ({ v, l: x.name }))], c,
    v => tb.setSettings({ vrbinds: { controller: v } }));
  document.getElementById('vr-hint').textContent = !type
    ? 'Start SteamVR with your controllers on and My Toolbox finds them, or pick them above.'
    : !info ? `SteamVR reports "${type}", which My Toolbox doesn't know yet. Pick the closest controllers above.`
    : c === 'auto' && !state.vrController ? 'Remembered from the last time SteamVR ran.' : '';
  const box = document.getElementById('vrbinds');
  if (!info) { box.replaceChildren(); return; }
  const binds = settings.vrbinds?.binds?.[type] || {};
  const setBind = (action, patch) => tb.setSettings({ vrbinds: { binds: { [type]: { [action]: { ...(binds[action] || { press: 'double' }), ...patch } } } } });
  box.replaceChildren(...Object.entries(vrInfo.actions).map(([action, label]) => {
    const row = document.createElement('div'); row.className = 'vrbind';
    const n = document.createElement('span'); n.textContent = label;
    const b = binds[action] || {};
    const btn = document.createElement('span'); btn.className = 'pick';
    btn.textContent = info.buttons.find(x => x.v === b.button)?.l || 'Not set';
    btn.onclick = () => pickFrom(label + ': button', [{ v: '', l: 'Not set' }, ...info.buttons], b.button || '', v => setBind(action, { button: v }));
    const pr = document.createElement('span'); pr.className = 'pick';
    pr.textContent = vrInfo.presses[b.press || 'double'];
    pr.onclick = () => pickFrom(label + ': how to press', Object.entries(vrInfo.presses).map(([v, l]) => ({ v, l })), b.press || 'double', v => setBind(action, { press: v }));
    row.append(n, btn, pr);
    return row;
  }));
}
tb.onSettings(() => renderVR());
tb.onState(() => renderVR());
renderVR();

