// The subtitles overlay. Three looks:
//  - in view / pinned: others' speech, translated; lines fade out so the panel is see-through when nobody talks
//  - closed captions: video-style subtitle lines where words appear while they're still talking; each line settles
//    into the final translation when they pause. Text colour and transparency come from the settings.
//  - on a wrist (left/right): an always-visible card with mic/listening status and the last few lines, yours and others'
const tb = window.toolbox, box = document.getElementById('lines'), wl = document.getElementById('wtrack');
let settings = null;
const DESK = new URLSearchParams(location.search).has('desk'); // the caption bar on the desktop screen (no SteamVR)
const isCC = () => DESK || settings?.subtitles.mode === 'cc';

function applySettings(s) {
  settings = s;
  document.body.classList.toggle('wrist', !DESK && ['left', 'right'].includes(s.subtitles.mode));
  document.body.classList.toggle('cc', isCC());
  const st = s.subtitles, hex = /^#[0-9a-f]{6}$/i.test(st.textColor || '') ? st.textColor : '#ffffff';
  const rgb = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(', ');
  document.body.style.setProperty('--cc-text', `rgba(${rgb}, ${st.textAlpha ?? 1})`);
  document.body.style.setProperty('--cc-bg', `rgba(8, 8, 8, ${st.bgAlpha ?? 0.75})`);
  document.getElementById('c-mic').classList.toggle('on', s.mic.enabled);
  document.getElementById('c-mic').textContent = s.mic.enabled ? '🎙 Mic on' : '🎙 Mic off';
  document.getElementById('c-listen').classList.toggle('on', s.listen.enabled);
  document.getElementById('c-listen').textContent = s.listen.enabled ? '👂 Listening' : '👂 Not listening';
}

function wristLine(e) {
  const d = document.createElement('div'); d.className = 'w ' + e.source;
  const who = document.createElement('span'); who.className = 'who'; who.textContent = e.source === 'mine' ? 'You' : 'Them';
  const t = document.createElement('span'); t.className = 't'; t.textContent = e.translated || e.original;
  d.append(who, t);
  if (e.translated && e.original) { const o = document.createElement('div'); o.className = 'o'; o.textContent = e.original; d.append(o); }
  wl.querySelector('.empty')?.remove();
  wl.append(d);
  while (wl.children.length > 40) wl.firstChild.remove(); // kept so you can scroll back (grip or thumbstick)
  if (scroll.y > 0) back(); // a new line: glide back down to it
}
/* ---- scrolling the wrist card back (grip or thumbstick, sent as mouse wheel events by overlays.js) ----
   Smooth, with momentum: each push adds speed, which then eases off; a harder push goes further. */
const view = document.getElementById('wlines');
const scroll = { y: 0, v: 0, home: false, last: 0, raf: 0, idle: null }; // y: pixels scrolled back up from the newest line
const maxY = () => Math.max(0, wl.offsetHeight - view.clientHeight);
function back() { scroll.home = true; scroll.v = 0; run(); }
function run() { if (!scroll.raf) { scroll.last = performance.now(); scroll.raf = requestAnimationFrame(frame); } }
function frame(t) {
  const dt = Math.max(0, Math.min(0.05, (t - scroll.last) / 1000)); scroll.last = t; // the first frame can be stamped a moment earlier
  if (scroll.home) { scroll.y *= Math.exp(-7 * dt); if (scroll.y < 0.5) { scroll.y = 0; scroll.home = false; } }
  else { scroll.y += scroll.v * dt; scroll.v *= Math.exp(-5 * dt); }
  const m = maxY();
  if (scroll.y > m) { scroll.y = m; scroll.v = 0; }
  if (scroll.y < 0) { scroll.y = 0; scroll.v = 0; }
  wl.style.transform = `translateY(${scroll.y}px)`;
  view.classList.toggle('back', scroll.y > 1);
  scroll.raf = scroll.home || Math.abs(scroll.v) > 4 ? requestAnimationFrame(frame) : 0;
}
addEventListener('wheel', e => {
  if (!document.body.classList.contains('wrist')) return;
  scroll.home = false;
  scroll.v = Math.max(-3125, Math.min(3125, scroll.v - e.deltaY * 3.125)); // up (negative deltaY) scrolls back
  run();
  clearTimeout(scroll.idle); scroll.idle = setTimeout(back, 10000); // back to the newest after a while
}, { passive: true });

/* ---- closed captions ---- */
const ccbox = document.getElementById('ccbox'), ccLines = new Map(), ccDone = new Set();
function ccLine(seg) {
  let d = ccLines.get(seg);
  if (!d) {
    d = document.createElement('div'); d.className = 'cl live';
    d.innerHTML = '<span class="t"></span>';
    ccLines.set(seg, d); ccbox.append(d);
    while (ccbox.children.length > 3) { const first = ccbox.firstChild; ccLines.forEach((v, k) => { if (v === first) ccLines.delete(k); }); first.remove(); }
  }
  return d;
}
function ccRemove(seg, fade) {
  const d = ccLines.get(seg); if (!d) return;
  const go = () => { d.remove(); if (ccLines.get(seg) === d) ccLines.delete(seg); };
  if (fade) { d.classList.add('old'); setTimeout(go, 900); } else go();
}
tb.onCaption(c => {
  if (!isCC() || c.seg == null || ccDone.has(c.seg)) return;
  if (c.gone) return ccRemove(c.seg, false);
  ccLine(c.seg).querySelector('.t').textContent = c.text;
});
function ccFinal(e) {
  if (e.seg == null) return;
  ccDone.add(e.seg); if (ccDone.size > 200) ccDone.delete(ccDone.values().next().value);
  const d = ccLine(e.seg); d.classList.remove('live');
  d.querySelector('.t').textContent = e.translated || e.original;
  d.querySelector('.o')?.remove();
  if (settings?.listen.showOriginal && e.translated && e.original) { const o = document.createElement('span'); o.className = 'o'; o.textContent = e.original; d.append(o); }
  setTimeout(() => ccRemove(e.seg, true), 7000 + (e.translated || e.original || '').length * 60);
}

function subtitleLine(e) {
  if (e.source !== 'others') return;
  const d = document.createElement('div'); d.className = 'line';
  const t = document.createElement('div'); t.className = 't'; t.textContent = e.translated || e.original; d.append(t);
  if (settings?.listen.showOriginal && e.translated && e.original) { const o = document.createElement('div'); o.className = 'o'; o.textContent = e.original; d.append(o); }
  box.append(d);
  while (box.children.length > 3) box.firstChild.remove();
  const life = 6000 + (t.textContent.length * 60);
  setTimeout(() => { d.classList.add('old'); setTimeout(() => d.remove(), 1100); }, life);
}

tb.onSettings(applySettings);

/* ---- the VR pointer (overlays.js sends mouse events where your hand points) ---- */
const ptr = document.getElementById('ptr');
let ptrHide = null, downAt = 0;
addEventListener('mousemove', e => {
  ptr.style.display = 'block'; ptr.style.left = e.clientX + 'px'; ptr.style.top = e.clientY + 'px';
  clearTimeout(ptrHide); ptrHide = setTimeout(() => { ptr.style.display = 'none'; ptr.classList.remove('hold'); }, 300);
});
document.documentElement.addEventListener('mouseleave', () => { ptr.style.display = 'none'; ptr.classList.remove('hold'); });
addEventListener('mousedown', () => { downAt = Date.now(); ptr.classList.add('hold'); });
addEventListener('mouseup', () => ptr.classList.remove('hold'));
// a long hold picks the panel up: that isn't a click
addEventListener('click', e => { if (Date.now() - downAt > 1500) e.stopPropagation(); }, true);
document.getElementById('c-mic').onclick = () => tb.setSettings({ mic: { enabled: !settings.mic.enabled } });
document.getElementById('c-listen').onclick = () => tb.setSettings({ listen: { enabled: !settings.listen.enabled } });
let noticeTimer = null;
tb.onNotice(text => { const n = document.getElementById('notice'); n.textContent = text; n.classList.add('show'); clearTimeout(noticeTimer); noticeTimer = setTimeout(() => n.classList.remove('show'), 1800); });
tb.onTalking(on => { const c = document.getElementById('c-mic'); c.classList.toggle('talk', on); if (on) c.textContent = '🎙 Hearing you…'; else if (settings) applySettings(settings); });
tb.onFeed(e => {
  if (!e) { box.replaceChildren(); wl.replaceChildren(); ccbox.replaceChildren(); ccLines.clear(); scroll.y = 0; wl.style.transform = ''; return; }
  wristLine(e); subtitleLine(e);
  if (e.source === 'others' && isCC()) ccFinal(e);
});
(async () => {
  applySettings(await tb.getSettings());
  const { feed } = await tb.getState();
  feed.slice(-40).forEach(wristLine);
})();
