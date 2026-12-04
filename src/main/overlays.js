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

/** Wrist panel relative to the controller: around the wrist, back toward the elbow, out from the skin, leaning. */
function wristTransform(s, hand) {
  const around = (s.around ?? -90) * (hand === 'right' ? -1 : 1); // mirror the right hand so "palm side" stays palm side
  return mul(rotZ(around), rotX(s.tilt ?? -45, [0, s.lift ?? 0.04, s.along ?? 0.14]));
}

const { writeManifest, detectController, ACTIONS, SET } = require('./vrinput');

class VRManager {
  constructor({ preload, url, getSettings, setSettings, onStatus, inputDir, onAction, onController }) {
    Object.assign(this, { preload, url, getSettings, setSettings, onStatus, inputDir, onAction, onController });
    this.vr = new OpenVR();
    this.status = OpenVR.runtimeInstalled() ? 'waiting for SteamVR' : 'SteamVR not installed';
    this.wins = {}; this.frames = {}; this.h = {}; this.sent = {};
    this.mouse = { x: 0, y: 0 };
    this.lastTry = 0;
    this.alpha = 1; this.facing = false;
  }
  start() { this.timer = setInterval(() => this.tick(), 33); }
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
      for (const a of this.vr.pressedActions()) this.onAction?.(a);
      if (ROLE[mode]) this.wristFade();
    } catch (e) { this.teardown(); this.setStatus('error: ' + e.message); }
  }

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
    this.wins.dash = this.offscreen(this.url + '?vr=1', DASH.w, DASH.h, 'dash', false);
    this.wins.subs = this.offscreen(this.url.replace('index.html', 'subtitles.html'), SUBS.w, SUBS.h, 'subs', true);
    this.place();
    this.setupInput();
  }

  // VR controller binds (vrinput.js): if they can't be set up, the rest of the overlay still works
  setupInput() {
    if (!this.inputDir) return;
    try { const { file } = writeManifest(this.inputDir, this.getSettings().vrbinds); this.vr.setupActions(file, SET, Object.keys(ACTIONS)); this.inputError = null; }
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
    win.webContents.setFrameRate(20);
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
    if (s.mode === 'off') { ov.HideOverlay(h); return; }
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
      else ov.SetOverlayTransformTrackedDeviceRelative(h, HMD, rotX(8, [0, -0.3, -1.3])); // low in your view, like film subtitles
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
    if (!s.faceOnly || this.handIndex < 0) return this.setAlpha(1);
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
    this.wins = {}; this.frames = {}; this.sent = {}; this.alpha = 1;
    if (this.vr.connected) {
      for (const k of ['dash', 'subs']) if (this.h[k]) this.vr.destroy(this.h[k]);
      this.vr.shutdown();
    }
    try { this.d3d?.dispose(); } catch { /* gone */ }
    this.d3d = null;
    this.h = {};
  }
  stop() { clearInterval(this.timer); this.teardown(); }
}

module.exports = { VRManager, ident, wristTransform, mul, col };
