'use strict';
// Minimal OpenVR binding through koffi (FFI). Uses Valve's openvr_api library (BSD-3, vendor/openvr) and its
// C function tables, so it works the same on Windows (openvr_api.dll) and Linux (libopenvr_api.so).
const path = require('path');
const fs = require('fs');
const koffi = require('koffi');
const TABLES = require('./openvr-fntables.json');

const IS_WIN = process.platform === 'win32';
// VREvent_t: Linux packs it to 4 bytes (60 bytes, data at 12); Windows uses natural alignment (64 bytes, data at 16).
const EVENT_SIZE = IS_WIN ? 64 : 60, EVENT_DATA = IS_WIN ? 16 : 12;
const POSE_SIZE = 80;
const CUMULATIVE_SIZE = 112, TIMING_SIZE = 192; // Compositor_CumulativeStats / Compositor_FrameTiming (64-bit layout) // TrackedDevicePose_t: 3x4 matrix, velocity, angular velocity, result, 2 bools (+pad)

const EV = { MouseMove: 300, MouseButtonDown: 301, MouseButtonUp: 302, ScrollDiscrete: 305, ScrollSmooth: 309, Quit: 700 };
const APP = { Overlay: 2, Background: 3 };
const FLAG = { SendVRDiscreteScrollEvents: 1 << 6, MakeOverlaysInteractiveIfVisible: 1 << 16, SendVRSmoothScrollEvents: 1 << 17 };
const ORIGIN_STANDING = 1;

function libPath() {
  const rel = IS_WIN ? ['win64', 'openvr_api.dll'] : ['linux64', 'libopenvr_api.so'];
  // packaged: resources/openvr/...; development: vendor/openvr/...
  const candidates = [
    process.resourcesPath && path.join(process.resourcesPath, 'openvr', ...rel),
    path.join(__dirname, '..', '..', 'vendor', 'openvr', ...rel),
  ].filter(Boolean);
  return candidates.find(p => fs.existsSync(p)) || candidates[candidates.length - 1];
}

let lib = null, api = null;
function loadLib() {
  if (lib) return;
  lib = koffi.load(libPath());
  api = {
    IsRuntimeInstalled: lib.func('bool VR_IsRuntimeInstalled()'),
    InitInternal2: lib.func('uint32 VR_InitInternal2(_Out_ int *err, int type, const char *info)'),
    ShutdownInternal: lib.func('void VR_ShutdownInternal()'),
    GetGenericInterface: lib.func('void *VR_GetGenericInterface(const char *ver, _Out_ int *err)'),
    InitErrorText: lib.func('const char *VR_GetVRInitErrorAsEnglishDescription(int err)'),
  };
}

// Prototypes for the functions we call out of the C function tables.
const P = {};
const proto = (name, sig) => { P[name] = koffi.proto(sig.replace('(', ` ${name}(`)); };
proto('CreateOverlay', 'int (const char *key, const char *name, _Out_ uint64 *handle)');
proto('CreateDashboardOverlay', 'int (const char *key, const char *name, _Out_ uint64 *main, _Out_ uint64 *thumb)');
proto('DestroyOverlay', 'int (uint64 h)');
proto('SetOverlayFlag', 'int (uint64 h, int flag, bool on)');
proto('SetOverlayAlpha', 'int (uint64 h, float a)');
proto('SetOverlaySortOrder', 'int (uint64 h, uint32 order)');
proto('SetOverlayWidthInMeters', 'int (uint64 h, float w)');
proto('SetOverlayTransformAbsolute', 'int (uint64 h, int origin, float *m34)');
proto('SetOverlayTransformTrackedDeviceRelative', 'int (uint64 h, uint32 device, float *m34)');
proto('ShowOverlay', 'int (uint64 h)');
proto('HideOverlay', 'int (uint64 h)');
proto('IsOverlayVisible', 'bool (uint64 h)');
proto('PollNextOverlayEvent', 'bool (uint64 h, uint8 *ev, uint32 size)');
proto('SetOverlayInputMethod', 'int (uint64 h, int method)');
proto('SetOverlayMouseScale', 'int (uint64 h, float *vec2)');
proto('SetOverlayRaw', 'int (uint64 h, uint8 *buf, uint32 w, uint32 hgt, uint32 bpp)');
proto('SetOverlayTexture', 'int (uint64 h, void *tex)');
proto('SetOverlayFromFile', 'int (uint64 h, const char *file)');
proto('GetOverlayErrorNameFromEnum', 'const char *(int err)');
proto('PollNextEvent', 'bool (uint8 *ev, uint32 size)');
proto('GetDeviceToAbsoluteTrackingPose', 'void (int origin, float predict, uint8 *poses, uint32 count)');
proto('GetTrackedDeviceIndexForControllerRole', 'uint32 (int role)');
proto('AcknowledgeQuit_Exiting', 'void ()');
proto('GetFloatTrackedDeviceProperty', 'float (uint32 dev, int prop, _Out_ int *err)');
// SteamVR settings (the headset's display colour gain, for the brightness control)
proto('GetFloat', 'float (const char *section, const char *key, _Out_ int *err)');
proto('SetFloat', 'void (const char *section, const char *key, float v, _Out_ int *err)');
proto('GetCumulativeStats', 'void (uint8 *stats, uint32 size)');
proto('GetFrameTiming', 'bool (uint8 *timing, uint32 framesAgo)');
proto('GetCurrentSceneFocusProcess', 'uint32 ()');
proto('GetStringTrackedDeviceProperty', 'uint32 (uint32 dev, int prop, uint8 *buf, uint32 size, _Out_ int *err)');
// SteamVR Input (controller binds)
proto('SetActionManifestPath', 'int (const char *path)');
proto('GetActionSetHandle', 'int (const char *name, _Out_ uint64 *h)');
proto('GetActionHandle', 'int (const char *name, _Out_ uint64 *h)');
proto('UpdateActionState', 'int (uint8 *sets, uint32 size, uint32 count)');
proto('GetDigitalActionData', 'int (uint64 action, uint8 *data, uint32 size, uint64 restrict)');
proto('GetAnalogActionData', 'int (uint64 action, uint8 *data, uint32 size, uint64 restrict)');
proto('GetPoseActionDataForNextFrame', 'int (uint64 action, int origin, uint8 *data, uint32 size, uint64 restrict)');

function bindTable(iface) {
  const { version, slots, count } = TABLES[iface];
  const err = [0];
  const ptr = api.GetGenericInterface('FnTable:' + version, err);
  if (!ptr || err[0]) throw new Error(`${version} unavailable (error ${err[0]})`);
  const fns = koffi.decode(ptr, koffi.array('void *', count));
  const out = {};
  for (const name of Object.keys(P)) {
    if (!(name in slots)) continue;
    const fp = fns[slots[name]];
    out[name] = (...args) => koffi.call(fp, P[name], ...args);
  }
  return out;
}

class OpenVR {
  constructor() { this.connected = false; this.sys = null; this.ov = null; this.ev = Buffer.alloc(EVENT_SIZE); }
  static runtimeInstalled() { try { loadLib(); return api.IsRuntimeInstalled(); } catch { return false; } }

  /** Connects only if SteamVR is already running (never starts SteamVR by itself). */
  connect() {
    loadLib();
    const err = [0];
    api.InitInternal2(err, APP.Background, '');
    if (err[0]) return { ok: false, reason: api.InitErrorText(err[0]) };
    api.ShutdownInternal();
    api.InitInternal2(err, APP.Overlay, '');
    if (err[0]) return { ok: false, reason: api.InitErrorText(err[0]) };
    this.sys = bindTable('IVRSystem');
    this.ov = bindTable('IVROverlay');
    try { this.comp = bindTable('IVRCompositor'); } catch { this.comp = null; } // only for the Stats page
    try { this.input = bindTable('IVRInput'); } catch { this.input = null; } // controller binds
    try { this.settings = bindTable('IVRSettings'); } catch { this.settings = null; } // headset brightness
    this.connected = true;
    return { ok: true };
  }
  shutdown() {
    if (!this.connected) return;
    this.connected = false; this.sys = this.ov = this.comp = this.input = this.settings = null;
    try { api.ShutdownInternal(); } catch { /* already gone */ }
  }
  check(r, what) { if (r) throw new Error(`${what}: ${this.ov.GetOverlayErrorNameFromEnum(r)}`); }

  createOverlay(key, name) { const h = [0n]; this.check(this.ov.CreateOverlay(key, name, h), 'CreateOverlay'); return BigInt(h[0]); }
  createDashboard(key, name) {
    const m = [0n], t = [0n];
    this.check(this.ov.CreateDashboardOverlay(key, name, m, t), 'CreateDashboardOverlay');
    return { main: BigInt(m[0]), thumb: BigInt(t[0]) };
  }
  destroy(h) { try { this.ov.DestroyOverlay(h); } catch { /* ignore */ } }

  /** RGBA pixels, top row first. */
  setRaw(h, rgba, w, hgt) { return this.ov.SetOverlayRaw(h, rgba, w, hgt, 4); }
  /** A Direct3D texture (see d3d.js). */
  setTexture(h, tex) { return this.ov.SetOverlayTexture(h, tex); }

  nextOverlayEvent(h) { return this.ov.PollNextOverlayEvent(h, this.ev, EVENT_SIZE) ? this.readEvent() : null; }
  nextSystemEvent() { return this.sys.PollNextEvent(this.ev, EVENT_SIZE) ? this.readEvent() : null; }
  readEvent() {
    const b = this.ev, d = EVENT_DATA;
    return { type: b.readUInt32LE(0), device: b.readUInt32LE(4),
      x: b.readFloatLE(d), y: b.readFloatLE(d + 4), button: b.readUInt32LE(d + 8) };
  }

  /** Device pose as a 3x4 row-major matrix (Float32Array(12)) in standing space, or null. */
  pose(device) {
    const n = device + 1, buf = Buffer.alloc(POSE_SIZE * n);
    this.sys.GetDeviceToAbsoluteTrackingPose(ORIGIN_STANDING, 0, buf, n);
    const o = POSE_SIZE * device;
    if (!buf[o + 76]) return null; // bPoseIsValid
    return new Float32Array(buf.buffer.slice(buf.byteOffset + o, buf.byteOffset + o + 48));
  }
  /** Poses of devices 0..count-1 in one call: Array of Float32Array(12) or null. */
  poses(count) {
    const buf = Buffer.alloc(POSE_SIZE * count);
    this.sys.GetDeviceToAbsoluteTrackingPose(ORIGIN_STANDING, 0.02, buf, count);
    const out = [];
    for (let i = 0; i < count; i++) {
      const o = POSE_SIZE * i;
      out.push(buf[o + 76] ? new Float32Array(buf.buffer.slice(buf.byteOffset + o, buf.byteOffset + o + 48)) : null);
    }
    return out;
  }
  /** Frame stats for the Stats page: the game's frames from SteamVR's compositor (like fpsVR shows). */
  frameStats() {
    if (!this.comp) return null;
    const cs = Buffer.alloc(CUMULATIVE_SIZE);
    this.comp.GetCumulativeStats(cs, CUMULATIVE_SIZE);
    const ft = Buffer.alloc(TIMING_SIZE); ft.writeUInt32LE(TIMING_SIZE, 0);
    const okT = this.comp.GetFrameTiming(ft, 0);
    const err = [0], hz = this.sys.GetFloatTrackedDeviceProperty(0, 2002, err); // Prop_DisplayFrequency_Float of the headset
    return {
      pid: cs.readUInt32LE(0), presents: cs.readUInt32LE(4), dropped: cs.readUInt32LE(8), reprojected: cs.readUInt32LE(12), submits: cs.readUInt32LE(60),
      focusPid: this.comp.GetCurrentSceneFocusProcess(), hz: err[0] ? 0 : hz,
      gameGpuMs: okT ? ft.readFloatLE(40) : null, compositorGpuMs: okT ? ft.readFloatLE(44) : null, frameIntervalMs: okT ? ft.readFloatLE(56) : null,
    };
  }
  /** A string property of a device (e.g. 7000 = Prop_ControllerType_String), or ''. */
  stringProp(device, prop) {
    const buf = Buffer.alloc(256), err = [0];
    const n = this.sys.GetStringTrackedDeviceProperty(device, prop, buf, 256, err);
    return err[0] || !n ? '' : buf.toString('utf8', 0, n - 1);
  }
  /** SteamVR Input: register our actions and return their handles. */
  setupActions(manifestPath, setName, names) {
    if (!this.input) throw new Error('SteamVR Input unavailable');
    const r = this.input.SetActionManifestPath(manifestPath);
    if (r) throw new Error('SetActionManifestPath error ' + r);
    const sh = [0n]; this.input.GetActionSetHandle(setName, sh);
    const actions = {};
    for (const n of names) { const h = [0n]; this.input.GetActionHandle(setName + '/in/' + n, h); actions[n] = BigInt(h[0]); }
    this.actionSet = BigInt(sh[0]); this.actions = actions;
    this.activeSet = Buffer.alloc(32); this.activeSet.writeBigUInt64LE(this.actionSet, 0);
    this.digital = Buffer.alloc(24); this.poseBuf = Buffer.alloc(96);
    return actions;
  }
  /** Reads the controllers once; call before pressedActions / held / aimPose. */
  updateInput() { return !!(this.input && this.actions) && !this.input.UpdateActionState(this.activeSet, 32, 1); }
  /** Names of the bind actions that were just pressed (rising edge) at the last updateInput. */
  pressedActions() {
    if (!this.input || !this.actions) return [];
    const out = [];
    for (const [n, h] of Object.entries(this.actions)) {
      if (n.startsWith('ptr_') || this.input.GetDigitalActionData(h, this.digital, 24, 0n)) continue;
      const active = this.digital[0], state = this.digital[16], changed = this.digital[17];
      if (active && state && changed) out.push(n);
    }
    return out;
  }
  /** Whether a button action is held down right now. */
  held(name) {
    const h = this.actions?.[name];
    if (h == null || this.input.GetDigitalActionData(h, this.digital, 24, 0n)) return false;
    return !!(this.digital[0] && this.digital[16]);
  }
  /** A joystick / trackpad action: { x, y } from -1 to 1, or null when it isn't available. */
  stick(name) {
    const h = this.actions?.[name];
    if (h == null) return null;
    const b = this.analogBuf || (this.analogBuf = Buffer.alloc(48));
    // InputAnalogActionData_t is 48 bytes in 64-bit builds (44 + padding); older runtimes may want exactly 44
    if (this.input.GetAnalogActionData(h, b, this.analogSize || 48, 0n)) {
      if (this.analogSize) return null;
      this.analogSize = 44; if (this.input.GetAnalogActionData(h, b, 44, 0n)) return null;
    } else this.analogSize = this.analogSize || 48;
    return b[0] ? { x: b.readFloatLE(16), y: b.readFloatLE(20) } : null;
  }
  /** A pose action (where a hand points: its "tip" pose) as a 3x4 matrix in standing space, or null. */
  aimPose(name) {
    const h = this.actions?.[name], b = this.poseBuf;
    if (h == null || this.input.GetPoseActionDataForNextFrame(h, ORIGIN_STANDING, b, 96, 0n)) return null;
    if (!b[0] || !b[16 + 76]) return null; // bActive, bPoseIsValid
    return new Float32Array(b.buffer.slice(b.byteOffset + 16, b.byteOffset + 64));
  }
  controllerIndex(role) { const i = this.sys.GetTrackedDeviceIndexForControllerRole(role); return i >= 64 ? -1 : i; }
}

module.exports = { OpenVR, EV, FLAG, ORIGIN_STANDING };
