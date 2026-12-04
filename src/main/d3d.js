'use strict';
// Windows only: a small Direct3D 11 device for feeding SteamVR overlays with GPU textures (SetOverlayTexture).
// SetOverlayRaw makes SteamVR build a new texture on every update, which flickers in the dashboard; real overlay
// apps hand it a texture instead. Each overlay gets two textures, used in turn, so SteamVR never reads one we're
// still writing. Chromium's BGRA pixels go straight in (no colour swap needed).
const koffi = require('koffi');

const DXGI_FORMAT_B8G8R8A8_UNORM = 87, BIND_SHADER_RESOURCE = 0x8;
const VT = { Release: 2, CreateTexture2D: 5, GetImmediateContext: 40, UpdateSubresource: 48, Flush: 111 };

let lib = null, P = null;
function load() {
  if (lib) return;
  lib = koffi.load('d3d11.dll');
  P = {
    create: lib.func('long D3D11CreateDevice(void *adapter, int driverType, void *software, uint32 flags, void *levels, uint32 nLevels, uint32 sdk, _Out_ void **device, _Out_ int *level, _Out_ void **ctx)'),
    Release: koffi.proto('uint32 D3DRelease(void *self)'),
    CreateTexture2D: koffi.proto('long D3DCreateTexture2D(void *self, void *desc, void *init, _Out_ void **tex)'),
    UpdateSubresource: koffi.proto('void D3DUpdateSubresource(void *self, void *dst, uint32 sub, void *box, void *src, uint32 rowPitch, uint32 depthPitch)'),
    Flush: koffi.proto('void D3DFlush(void *self)'),
  };
}
// calls method `slot` of a COM object
function com(obj, slot, proto, ...args) {
  const vtbl = koffi.decode(obj, 'void *');
  const fn = koffi.decode(vtbl, koffi.array('void *', slot + 1))[slot];
  return koffi.call(fn, proto, obj, ...args);
}

class D3D {
  constructor() {
    load();
    const dev = [null], lvl = [0], ctx = [null];
    // hardware driver, BGRA support (0x20), default adapter (the one SteamVR uses on a single-GPU PC)
    const hr = P.create(null, 1, null, 0x20, null, 0, 7, dev, lvl, ctx);
    if (hr < 0 || !dev[0]) throw new Error('Direct3D 11 unavailable (0x' + (hr >>> 0).toString(16) + ')');
    this.dev = dev[0]; this.ctx = ctx[0];
    this.slots = {}; // overlay name -> { w, h, tex: [a, b], next, desc }
  }

  texture(w, h) {
    const desc = Buffer.alloc(44);
    [w, h, 1, 1, DXGI_FORMAT_B8G8R8A8_UNORM, 1, 0, 0, BIND_SHADER_RESOURCE, 0, 0].forEach((v, i) => desc.writeUInt32LE(v, i * 4));
    const out = [null];
    const hr = com(this.dev, VT.CreateTexture2D, P.CreateTexture2D, desc, null, out);
    if (hr < 0 || !out[0]) throw new Error('couldn’t create an overlay texture (0x' + (hr >>> 0).toString(16) + ')');
    return out[0];
  }

  /** Uploads BGRA pixels for an overlay; returns an OpenVR Texture_t (16 bytes) to pass to SetOverlayTexture. */
  upload(name, bgra, w, h) {
    let s = this.slots[name];
    if (!s || s.w !== w || s.h !== h) {
      this.free(name);
      s = this.slots[name] = { w, h, tex: [this.texture(w, h), this.texture(w, h)], next: 0, desc: Buffer.alloc(16) };
    }
    const tex = s.tex[s.next]; s.next ^= 1;
    com(this.ctx, VT.UpdateSubresource, P.UpdateSubresource, tex, 0, null, bgra, w * 4, 0);
    com(this.ctx, VT.Flush, P.Flush);
    s.desc.writeBigUInt64LE(BigInt(koffi.address(tex)), 0);
    s.desc.writeUInt32LE(0, 8);  // TextureType_DirectX
    s.desc.writeUInt32LE(1, 12); // ColorSpace_Gamma (ordinary sRGB pixels)
    return s.desc;
  }

  free(name) {
    const s = this.slots[name];
    if (!s) return;
    for (const t of s.tex) { try { com(t, VT.Release, P.Release); } catch { /* gone */ } }
    delete this.slots[name];
  }
  dispose() {
    for (const k of Object.keys(this.slots)) this.free(k);
    for (const o of [this.ctx, this.dev]) { try { com(o, VT.Release, P.Release); } catch { /* gone */ } }
    this.ctx = this.dev = null;
  }
}

module.exports = { D3D };
