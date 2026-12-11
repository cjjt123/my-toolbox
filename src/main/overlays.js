'use strict';
// SteamVR side of My Toolbox: a dashboard panel (the full control UI, clickable with the laser) and a
// subtitles panel. Pages are rendered off-screen by Chromium and copied into the overlays.
//
// The subtitles panel can sit in your view (subtitles or closed captions), on a wrist, or be pinned where you place
// it. Nothing here reads VRChat's memory or other players' positions (that would break VRChat's ToS); the captions'
// ◀ ▶ arrows come only from the left/right balance of the game audio you already hear.
const { BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const { OpenVR, EV, FLAG, ORIGIN_STANDING } = require('./openvr');

const DASH = { w: 1100, h: 720, meters: 2.0 };
const SUBS = { w: 1024, h: 400 };
const SUB_WIDTH = { s: 0.65, m: 0.9, l: 1.25 };
const ROLE = { left: 1, right: 2 }, HMD = 0;
const WRIST_WIDTH = { s: 0.2, m: 0.27, l: 0.35 }; // metres, like a watch-sized card
const FACE_SHOW = 0.55, FACE_HIDE = 0.35;          // how directly the wrist panel must face your eyes (cosine)
const HOLD_MS = 3000;                              // hold the trigger on the panel this long to pick it up
// captions in your view stay put through small head movements; turn further and they glide after you
const FOLLOW_DEG = 14, FOLLOW_M = 0.15, FOLLOW_DELAY = 500, FOLLOW_SPEED = 4;
const VIEW_OFFSET = [0, -0.3, -1.3], VIEW_TILT = 8; // low in your view, like film subtitles

/* ---- 3x4 row-major affine matrices ---- */
const ident = () => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);
function rotX(deg, t = [0, 0, 0]) {
  const r = deg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  return new Float32Array([1, 0, 0, t[0], 0, c, -s, t[1], 0, s, c, t[2]]);
}
function rotZ(deg) {
  const r = deg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  return new Float32Array([c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0]);
}
function mul(a, b) {
  const o = new Float32Array(12);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      o[r * 4 + c] = a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + (c === 3 ? a[r * 4 + 3] : 0);
    }
  }
  return o;
}
const col = (m, c) => [m[c], m[4 + c], m[8 + c]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len = a => Math.hypot(a[0], a[1], a[2]);
const norm = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const lerp = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
/** Inverse of a rotation + position matrix. */
function inv(m) {
  const o = new Float32Array(12);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) o[r * 4 + c] = m[c * 4 + r];
    o[r * 4 + 3] = -(m[r] * m[3] + m[4 + r] * m[7] + m[8 + r] * m[11]);
  }
  return o;
}
/** Where a pointing pose's ray (its -Z) hits a panel of w x h metres: { t (metres away), u, v (0..1 from top-left) } or null. */
function rayHit(aim, panel, w, h) {
  const o = col(aim, 3), d = col(aim, 2).map(v => -v), c = col(panel, 3), n = col(panel, 2), dn = dot(d, n);
  if (Math.abs(dn) < 1e-4) return null;
  const t = dot(sub(c, o), n) / dn;
  if (t <= 0 || t > 4) return null;
  const q = sub([o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t], c);
  const u = dot(q, col(panel, 0)) / w + 0.5, v = 0.5 - dot(q, col(panel, 1)) / h;
  return u >= 0 && u <= 1 && v >= 0 && v <= 1 ? { t, u, v } : null;
}
/** A head-facing frame at position p looking along f, kept upright (no head roll). */
function upright(f, p) {
  const z = f.map(v => -v); let x = cross([0, 1, 0], z);
  x = len(x) < 1e-3 ? [1, 0, 0] : norm(x);
  const y = cross(z, x);
  return new Float32Array([x[0], y[0], z[0], p[0], x[1], y[1], z[1], p[1], x[2], y[2], z[2], p[2]]);
}

/** Wrist panel relative to the controller: around the wrist, back toward the elbow, out from the skin, leaning. */
function wristTransform(s, hand) {
  const saved = s.wristPose?.[hand]; // a spot you placed it at by hand (hold the trigger on it)
  if (Array.isArray(saved) && saved.length === 12) return new Float32Array(saved);
  const around = (s.around ?? -90) * (hand === 'right' ? -1 : 1); // mirror the right hand so "palm side" stays palm side
  return mul(rotZ(around), rotX(s.tilt ?? -45, [0, s.lift ?? 0.04, s.along ?? 0.14]));
}

const { writeManifest, detectController, ACTIONS, POINTER, SET } = require('./vrinput');

class VRManager {
  constructor({ preload, url, getSettings, setSettings, onStatus, inputDir, onAction, onController, notice }) {
    Object.assign(this, { preload, url, getSettings, setSettings, onStatus, inputDir, onAction, onController, notice });
    this.vr = new OpenVR();
    this.status = OpenVR.runtimeInstalled() ? 'waiting for SteamVR' : 'SteamVR not installed';
    this.wins = {}; this.frames = {}; this.h = {}; this.sent = {};
    this.mouse = { x: 0, y: 0 };
    this.lastTry = 0;
    this.alpha = 1; this.facing = false;
  }
  start() {
    this.timer = setInterval(() => this.tick(), 33);
    this.fastTimer = setInterval(() => this.fast(), 11); // controllers, the pointer and following your view: smooth motion
  }
  /** the dashboard thumbnail (the app icon you picked) */
  setThumb(p) { this.thumbIcon = p; try { if (this.vr.connected && this.h?.thumb) this.vr.ov.SetOverlayFromFile(this.h.thumb, p); } catch { /* SteamVR went away */ } }
  setStatus(s) { if (s !== this.status) { this.status = s; this.onStatus(s); } }

  tick() {
    if (!this.vr.connected) {
      if (Date.now() - this.lastTry < 3000 || this.status === 'SteamVR not installed') return;
      this.lastTry = Date.now();
      let r;
      try { r = this.vr.connect(); } catch (e) { r = { ok: false, reason: e.message }; }
      if (!r.ok) {
        const why = String(r.reason || '').replace(/\s*\(\d+\)$/, '');
        return this.setStatus(/not starting vrserver/i.test(why) || !why ? 'waiting for SteamVR' : 'waiting: ' + why);
      }
      try { this.setup(); this.setStatus('connected'); } catch (e) { this.teardown(); this.setStatus('error: ' + e.message); }
      return;
    }
    try {
      let ev;
      while ((ev = this.vr.nextSystemEvent())) if (ev.type === EV.Quit) { this.vr.sys.AcknowledgeQuit_Exiting(); this.teardown(); this.setStatus('waiting for SteamVR'); return; }
      while ((ev = this.vr.nextOverlayEvent(this.h.dash))) this.input(ev);
      const dashOpen = this.vr.ov.IsOverlayVisible(this.h.dash);
      this.painting('dash', dashOpen || !this.sent.dash);
      this.pushFrame('dash', this.h.dash);
      this.pushFrame('subs', this.h.subs);
      const mode = this.getSettings().subtitles.mode;
      // controllers turn on and off: keep the wrist panel on the right one
      if (Date.now() - (this.lastHandCheck || 0) > 1000) {
        this.lastHandCheck = Date.now();
        if (ROLE[mode] && this.vr.controllerIndex(ROLE[mode]) !== this.handIndex) this.place();
        const type = detectController(this.vr);
        if (type && type !== this.controllerType) { this.controllerType = type; this.onController?.(type); }
      }
      if (ROLE[mode]) this.wristFade();
    } catch (e) { this.teardown(); this.setStatus('error: ' + e.message); }
  }

  fast() {
    if (!this.vr.connected || !this.h.subs) return;
    try {
      const mode = this.getSettings().subtitles.mode;
      if (this.vr.updateInput()) {
        for (const a of this.vr.pressedActions()) this.onAction?.(a);
      }
      let ev; while ((ev = this.vr.nextOverlayEvent(this.h.subs))) this.subsInput(ev);
      if (this.vr.actions) this.pointer(mode);
      this.follow(mode);
      this.pushFrame('subs', this.h.subs); // as soon as it's drawn, so scrolling looks smooth
    } catch (e) { console.warn('VR pointer:', e.message); }
  }

  /* ---- My Toolbox's own pointer: point a hand at the wrist or pinned panel, pull the trigger to click,
     hold it 3 s to pick the panel up, move it, let go to put it there (SteamVR's laser only works in its dashboard) ---- */
  panelSize(s) { const w = ROLE[s.mode] ? WRIST_WIDTH[s.size] || WRIST_WIDTH.m : SUB_WIDTH[s.size] || SUB_WIDTH.m; return [w, w * SUBS.h / SUBS.w]; }
  panelMatrix(s) {
    if (ROLE[s.mode]) { const ctrl = this.handIndex >= 0 ? this.vr.pose(this.handIndex) : null; return ctrl ? mul(ctrl, wristTransform(s, s.mode)) : null; }
    return s.mode === 'pinned' && s.pinned ? new Float32Array(s.pinned) : null;
  }
  pointer(mode) {
    const s = this.getSettings().subtitles, vr = this.vr, wc = this.wins.subs?.webContents, now = Date.now();
    if (!wc || wc.isDestroyed()) return;
    if (this.grab) { // carrying the panel: it moves with the controller that picked it up
      const g = this.grab, C = vr.pose(g.device);
      if (C) { g.M = mul(C, g.rel); vr.ov.SetOverlayTransformAbsolute(this.h.subs, ORIGIN_STANDING, g.M); }
      const let_go = g.released || (!this.steamLaser && !vr.held('ptr_click_' + g.hand));
      if (let_go || now - g.t > 60000) this.drop();
      return;
    }
    const panel = (ROLE[mode] || mode === 'pinned') && this.alpha > 0.5 ? this.panelMatrix(s) : null;
    let hit = null;
    if (panel) {
      const [w, h] = this.panelSize(s);
      for (const hand of ROLE[mode] ? [mode === 'left' ? 'right' : 'left'] : ['left', 'right']) { // not the hand it's on
        const A = vr.aimPose('ptr_aim_' + hand), r = A && rayHit(A, panel, w, h);
        if (r && (!hit || r.t < hit.t)) hit = { ...r, hand };
      }
    }
    // While you point at the panel, SteamVR's own laser takes over: the game doesn't get the trigger, and SteamVR
    // sends the clicks (subsInput). It goes back to the game a moment after you point away.
    if (hit) { this.lastHit = now; this.lastHitHand = hit.hand; }
    // while you point at it, the left stick scrolls it; further = faster
    const pointing = this.lastHitHand && now - (this.lastHit || 0) < 400 && this.ptr;
    const st = pointing ? vr.stick('ptr_stick_left') : null;
    this.ownStick = !!st; // read the stick ourselves; SteamVR's scroll events are only the fallback
    if (st && Math.abs(st.y) > 0.15) {
      const y = (Math.abs(st.y) - 0.15) / 0.85 * Math.sign(st.y);
      wc.sendInputEvent({ type: 'mouseWheel', ...this.ptr, deltaX: 0, deltaY: y * 30, canScroll: true });
    }
    this.setInteractive(!!panel && (now - (this.lastHit || 0) < 400 || now - (this.lastSteamEv || 0) < 400 || !!this.press));
    if (this.press && now - this.press.t >= HOLD_MS) return this.startGrab(panel);
    if (this.steamLaser) return; // SteamVR's laser is doing the clicking
    // without SteamVR's laser (it hasn't sent anything yet): our own pointer clicks
    if (!hit) return this.pointerOff();
    const x = Math.round(hit.u * SUBS.w), y = Math.round(hit.v * SUBS.h);
    wc.sendInputEvent({ type: 'mouseMove', x, y });
    this.ptr = { x, y };
    const down = vr.held('ptr_click_' + hit.hand);
    if (down && !this.press) { this.press = { device: vr.controllerIndex(ROLE[hit.hand]), t: now }; wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 }); }
    else if (!down && this.press) { wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 }); this.press = null; }
  }
  /** Mouse events from SteamVR's laser on the subtitles panel. */
  subsInput(ev) {
    const wc = this.wins.subs?.webContents;
    if (!wc || wc.isDestroyed()) return;
    if (ev.type === EV.ScrollSmooth || ev.type === EV.ScrollDiscrete) { // the thumbstick
      const d = Math.max(-120, Math.min(120, ev.y * 30)); // the further you push, the faster it goes
      if (this.ptr && Math.abs(d) > 0.5 && !this.ownStick) wc.sendInputEvent({ type: 'mouseWheel', ...this.ptr, deltaX: 0, deltaY: d, canScroll: true });
      return;
    }
    if (![EV.MouseMove, EV.MouseButtonDown, EV.MouseButtonUp].includes(ev.type)) return;
    this.steamLaser = true; this.lastSteamEv = Date.now();
    const x = Math.round(ev.x), y = Math.round(SUBS.h - ev.y); // OpenVR's origin is bottom-left
    this.ptr = { x, y };
    if (ev.type === EV.MouseMove) return wc.sendInputEvent({ type: 'mouseMove', x, y });
    if (ev.type === EV.MouseButtonDown) {
      this.press = { device: ev.device, t: Date.now() };
      return wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    }
    if (this.grab) { this.grab.released = true; return; }
    this.press = null;
    wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
  }
  setInteractive(on) {
    if (on === !!this.interactive) return;
    this.interactive = on;
    this.vr.ov.SetOverlayInputMethod(this.h.subs, on ? 1 : 0);
    this.vr.ov.SetOverlayFlag(this.h.subs, FLAG.MakeOverlaysInteractiveIfVisible, on);
    this.vr.ov.SetOverlayFlag(this.h.subs, FLAG.SendVRSmoothScrollEvents, on);
  }
  startGrab(panel) {
    const p = this.press, wc = this.wins.subs.webContents, vr = this.vr;
    this.press = null;
    // the controller that clicked; SteamVR doesn't always say, so then the hand you're pointing with
    let device = p.device >= 0 && p.device < 64 && p.device !== 0 ? p.device : -1;
    if (device < 0) { const s = this.getSettings().subtitles; device = vr.controllerIndex(ROLE[this.lastHitHand || (s.mode === 'left' ? 'right' : 'left')]); }
    const C = device >= 0 ? vr.pose(device) : null;
    if (!panel || !C) return;
    if (this.ptr) wc.sendInputEvent({ type: 'mouseUp', ...this.ptr, button: 'left', clickCount: 1 }); // the page ignores this as a click (held too long)
    const hand = device === vr.controllerIndex(ROLE.left) ? 'left' : 'right';
    this.grab = { device, hand, rel: mul(inv(C), panel), mode: this.getSettings().subtitles.mode, M: panel, t: Date.now() };
    this.setAlpha(1);
    this.notice?.('Moving the panel: let go of the trigger to put it there');
  }
  pointerOff() {
    const wc = this.wins.subs?.webContents;
    if (this.ptr && wc && !wc.isDestroyed()) {
      if (this.press) wc.sendInputEvent({ type: 'mouseUp', ...this.ptr, button: 'left', clickCount: 1 });
      wc.sendInputEvent({ type: 'mouseLeave', ...this.ptr });
    }
    this.ptr = null; this.press = null;
  }
  drop() {
    const g = this.grab; this.grab = null;
    if (ROLE[g.mode]) {
      const ctrl = this.handIndex >= 0 ? this.vr.pose(this.handIndex) : null;
      if (ctrl) this.setSettings({ subtitles: { wristPose: { [g.mode]: Array.from(mul(inv(ctrl), g.M)) } } });
    } else this.setSettings({ subtitles: { pinned: Array.from(g.M) } });
    this.notice?.('Panel placed');
    this.place();
  }

  /* ---- subtitles / closed captions in your view: they ignore small head movements, and when you turn further
     they wait a moment, then glide after you ---- */
  follow(mode) {
    const s = this.getSettings().subtitles; // in your view; also "pinned" until you've pinned it somewhere
    if (ROLE[mode] || mode === 'off' || (mode === 'pinned' && s.pinned)) { this.anchor = null; return; }
    const hmd = this.vr.pose(HMD);
    if (!hmd) return;
    const f = norm(col(hmd, 2).map(v => -v)), p = col(hmd, 3), now = Date.now(), a = this.anchor;
    if (!a) { this.anchor = { f, p, moving: false, since: 0, t: now }; return this.setFollow(); }
    const dt = Math.min(0.1, (now - a.t) / 1000); a.t = now;
    const ang = Math.acos(Math.max(-1, Math.min(1, dot(a.f, f)))) * 180 / Math.PI, dist = len(sub(p, a.p));
    if (!a.moving) {
      if (ang > FOLLOW_DEG || dist > FOLLOW_M) { a.since = a.since || now; if (now - a.since > FOLLOW_DELAY) a.moving = true; }
      else a.since = 0;
    }
    if (a.moving) {
      const k = 1 - Math.exp(-dt * FOLLOW_SPEED);
      a.f = norm(lerp(a.f, f, k)); a.p = lerp(a.p, p, k);
      if (ang < 1.5 && dist < 0.02) { a.moving = false; a.since = 0; }
      this.setFollow();
    }
  }
  setFollow() { this.vr.ov.SetOverlayTransformAbsolute(this.h.subs, ORIGIN_STANDING, mul(upright(this.anchor.f, this.anchor.p), rotX(VIEW_TILT, VIEW_OFFSET))); }

  setup() {
    const vr = this.vr;
    if (process.platform === 'win32') {
      try { const { D3D } = require('./d3d'); this.d3d = new D3D(); } catch (e) { this.d3d = null; console.warn('Direct3D textures unavailable, using raw uploads:', e.message); }
    }
    const d = vr.createDashboard('mytoolbox.dashboard', 'My Toolbox');
    this.h.dash = d.main; this.h.thumb = d.thumb;
    vr.ov.SetOverlayWidthInMeters(d.main, DASH.meters);
    vr.ov.SetOverlayInputMethod(d.main, 1); // mouse: the controller laser clicks the page
    vr.ov.SetOverlayMouseScale(d.main, new Float32Array([DASH.w, DASH.h]));
    vr.ov.SetOverlayFlag(d.main, FLAG.SendVRSmoothScrollEvents, true);
    const icon = this.thumbIcon || [process.resourcesPath && path.join(process.resourcesPath, 'icon.png'), path.join(__dirname, '..', '..', 'build', 'icon.png')].find(p => p && fs.existsSync(p));
    if (icon) vr.ov.SetOverlayFromFile(d.thumb, icon);

    this.h.subs = vr.createOverlay('mytoolbox.subtitles', 'My Toolbox subtitles');
    vr.ov.SetOverlayMouseScale(this.h.subs, new Float32Array([SUBS.w, SUBS.h])); // for SteamVR's laser while you point at it
    this.wins.dash = this.offscreen(this.url + '?vr=1', DASH.w, DASH.h, 'dash', false);
    this.wins.subs = this.offscreen(this.url.replace('index.html', 'subtitles.html'), SUBS.w, SUBS.h, 'subs', true);
    this.place();
    this.setupInput();
  }

  // VR controller binds (vrinput.js): if they can't be set up, the rest of the overlay still works
  setupInput() {
    if (!this.inputDir) return;
    try { const { file } = writeManifest(this.inputDir, this.getSettings().vrbinds); this.vr.setupActions(file, SET, [...Object.keys(ACTIONS), ...Object.keys(POINTER)]); this.inputError = null; }
    catch (e) { this.inputError = e.message; console.warn('controller binds unavailable:', e.message); }
  }
  /** New controller binds: SteamVR reads binding files when an app connects, so reconnect if they changed. */
  reloadInput() {
    if (!this.inputDir) return;
    let changed = false;
    try { changed = writeManifest(this.inputDir, this.getSettings().vrbinds).changed; } catch { return; }
    if (changed && this.vr.connected) { this.teardown(); this.setStatus('waiting for SteamVR'); this.lastTry = 0; }
  }

  offscreen(url, w, h, name, transparent) {
    const win = new BrowserWindow({
      width: w, height: h, show: false, frame: false, transparent, backgroundColor: transparent ? '#00000000' : '#14161b',
      webPreferences: { offscreen: true, preload: this.preload, contextIsolation: true, sandbox: true, backgroundThrottling: false, zoomFactor: 1 },
    });
    win.webContents.setFrameRate(name === 'subs' ? 60 : 20); // the subtitles panel scrolls and fades: smooth
    win.webContents.on('paint', (_e, _dirty, img) => { this.frames[name] = img; });
    win.loadURL(url);
    return win;
  }

  // The dashboard page only renders while the SteamVR dashboard shows it (and once at the start, so it has a picture).
  painting(name, on) {
    const wc = this.wins[name]?.webContents;
    if (!wc || wc.isDestroyed()) return;
    if (on && !wc.isPainting()) { wc.startPainting(); wc.invalidate(); }
    else if (!on && wc.isPainting()) { wc.stopPainting(); this.frames[name] = null; }
  }

  pushFrame(name, handle) {
    const img = this.frames[name];
    if (!img || !handle) return;
    this.frames[name] = null;
    const { width, height } = img.getSize();
    let r;
    if (this.d3d) {
      try { r = this.vr.setTexture(handle, this.d3d.upload(name, img.toBitmap(), width, height)); }
      catch (e) { console.warn('texture upload failed, using raw uploads:', e.message); this.d3d.dispose(); this.d3d = null; }
    }
    if (!this.d3d) {
      const px = img.toBitmap(); // BGRA -> RGBA
      for (let i = 0; i < px.length; i += 4) { const b = px[i]; px[i] = px[i + 2]; px[i + 2] = b; }
      r = this.vr.setRaw(handle, px, width, height);
    }
    this.sent[name] = true;
    this.lastFrame = { ...this.lastFrame, [name]: { result: r, width, height, via: this.d3d ? 'texture' : 'raw' } };
  }

  input(ev) {
    const wc = this.wins.dash?.webContents;
    if (!wc) return;
    if (ev.type === EV.MouseMove || ev.type === EV.MouseButtonDown || ev.type === EV.MouseButtonUp) {
      this.mouse = { x: Math.round(ev.x), y: Math.round(DASH.h - ev.y) }; // OpenVR's origin is bottom-left
      const type = ev.type === EV.MouseMove ? 'mouseMove' : ev.type === EV.MouseButtonDown ? 'mouseDown' : 'mouseUp';
      wc.sendInputEvent({ type, ...this.mouse, button: 'left', clickCount: 1 });
    } else if (ev.type === EV.ScrollSmooth || ev.type === EV.ScrollDiscrete) {
      wc.sendInputEvent({ type: 'mouseWheel', ...this.mouse, deltaX: 0, deltaY: ev.y * 120, canScroll: true });
    }
  }

  /** Positions the subtitles panel according to settings.subtitles. */
  place() {
    if (!this.vr.connected || !this.h.subs) return;
    const s = this.getSettings().subtitles, ov = this.vr.ov, h = this.h.subs;
    if (this.grab && this.grab.mode !== s.mode) this.grab = null; // switched mode while carrying it
    if (s.mode === 'off') { ov.HideOverlay(h); return; }
    if (this.grab) return; // you're carrying it
    const wrist = !!ROLE[s.mode];
    ov.SetOverlayWidthInMeters(h, wrist ? WRIST_WIDTH[s.size] || WRIST_WIDTH.m : SUB_WIDTH[s.size] || SUB_WIDTH.m);
    if (wrist) {
      const idx = this.vr.controllerIndex(ROLE[s.mode]);
      this.handIndex = idx;
      if (idx < 0) { ov.HideOverlay(h); return; }
      ov.SetOverlayTransformTrackedDeviceRelative(h, idx, wristTransform(s, s.mode));
      if (!s.faceOnly) this.setAlpha(1);
    } else {
      this.setAlpha(1);
      if (s.mode === 'pinned' && s.pinned) ov.SetOverlayTransformAbsolute(h, ORIGIN_STANDING, new Float32Array(s.pinned));
      else if (this.anchor) this.setFollow(); // in your view: follow() moves it
      else this.follow(s.mode);
    }
    ov.ShowOverlay(h);
  }

  setAlpha(a) {
    if (Math.abs(a - this.alpha) < 0.001) return;
    this.alpha = a;
    this.vr.ov.SetOverlayAlpha(this.h.subs, a);
  }

  /* ---- wrist: show the card only while it faces your eyes (turn your palm toward you to read it) ---- */
  wristFade() {
    const s = this.getSettings().subtitles;
    if (!s.faceOnly || this.handIndex < 0 || this.grab) return this.setAlpha(1);
    const ps = this.vr.poses(this.handIndex + 1), hmd = ps[HMD], ctrl = ps[this.handIndex];
    if (!hmd || !ctrl) return;
    const m = mul(ctrl, wristTransform(s, s.mode));
    const n = col(m, 2), p = col(m, 3), eye = col(hmd, 3);
    const v = [eye[0] - p[0], eye[1] - p[1], eye[2] - p[2]], len = Math.hypot(...v) || 1;
    const facing = (n[0] * v[0] + n[1] * v[1] + n[2] * v[2]) / len;
    if (facing > FACE_SHOW) this.facing = true; else if (facing < FACE_HIDE) this.facing = false;
    this.setAlpha(Math.max(0, Math.min(1, this.alpha + (this.facing ? 0.2 : -0.2))));
  }

  /** Pins the subtitles panel 1.2 m in front of where you are looking, upright and facing you. */
  placeHere() {
    if (!this.vr.connected) return { ok: false, error: 'SteamVR isn’t connected' };
    const m = this.vr.pose(HMD);
    if (!m) return { ok: false, error: 'headset isn’t being tracked' };
    let fx = -m[2], fz = -m[10];
    const len = Math.hypot(fx, fz) || 1; fx /= len; fz /= len;
    const z = [-fx, 0, -fz], x = [z[2], 0, -z[0]];
    const pinned = [x[0], 0, z[0], m[3] + fx * 1.2, x[1], 1, z[1], m[7] - 0.15, x[2], 0, z[2], m[11] + fz * 1.2];
    this.setSettings({ subtitles: { mode: 'pinned', pinned } });
    return { ok: true };
  }

  teardown() {
    for (const k of Object.keys(this.wins)) { try { this.wins[k].destroy(); } catch { /* gone */ } }
    this.wins = {}; this.frames = {}; this.sent = {}; this.alpha = 1; this.anchor = null; this.grab = null; this.ptr = null; this.press = null; this.interactive = false; this.steamLaser = false;
    if (this.vr.connected) {
      for (const k of ['dash', 'subs']) if (this.h[k]) this.vr.destroy(this.h[k]);
      this.vr.shutdown();
    }
    try { this.d3d?.dispose(); } catch { /* gone */ }
    this.d3d = null;
    this.h = {};
  }
  stop() { clearInterval(this.timer); clearInterval(this.fastTimer); this.teardown(); }
}

module.exports = { VRManager, ident, wristTransform, mul, col, inv, rayHit, upright };
