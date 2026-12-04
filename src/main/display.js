// Gamma: darken the picture for bright worlds. 1 = normal, lower = darker.
// - Monitors: the Windows gamma curve (proccap gamma <g>), put back to normal when My Toolbox closes.
// - Headset: SteamVR's display colour gain (the same setting SteamVR's own colour sliders change). Your own gains are
//   remembered (in settings, so a crash can't leave the headset dim) and put back at 1 / on close / next start.
const { execFile, execFileSync } = require('child_process');

const KEYS = ['hmdDisplayColorGainR', 'hmdDisplayColorGainG', 'hmdDisplayColorGainB'];

class Display {
  constructor({ getSettings, setSettings, getVR, helper }) {
    Object.assign(this, { getSettings, setSettings, getVR, helper });
    this.deskGamma = 1; this.vrGamma = 1; this.timer = null;
    if (getSettings().display?.deskDim) this.deskGamma = 0; // a crash left the monitors dark: the next apply puts them back
  }
  // the gamma control only shows while Sleep mode is on, so with Sleep mode off the picture is normal
  get g() { const s = this.getSettings(); return s.sleep?.afk ? Math.max(0.3, Math.min(1, Number(s.display?.gamma) || 1)) : 1; }
  /** called on every settings change and while SteamVR connects; slider drags are batched */
  apply() { clearTimeout(this.timer); this.timer = setTimeout(() => { this.desktop(this.g); this.vr(this.g); }, 120); }

  desktop(g) {
    if (Math.abs(g - this.deskGamma) < 0.001) return;
    const exe = this.helper(); if (!exe) return;
    this.deskGamma = g; execFile(exe, ['gamma', String(g)], { windowsHide: true }, () => {});
    if (!!this.getSettings().display?.deskDim !== g < 1) this.save({ display: { deskDim: g < 1 } });
  }
  vr(g) {
    const vr = this.getVR(), s = vr?.connected && vr.settings; if (!s) { this.vrGamma = 1; return; }
    const saved = this.getSettings().display?.vrOrig;
    if (Math.abs(g - this.vrGamma) < 0.001 && !(g === 1 && saved)) return;
    try {
      const err = [0];
      let orig = saved;
      if (!orig) { // your own gains before we touch them
        if (g === 1) { this.vrGamma = 1; return; }
        orig = KEYS.map(k => { const v = s.GetFloat('steamvr', k, err); return err[0] || !(v > 0) ? 1 : v; });
        this.save({ display: { vrOrig: orig } });
      }
      KEYS.forEach((k, i) => s.SetFloat('steamvr', k, orig[i] * g, err));
      this.vrGamma = g;
      if (g === 1) this.save({ display: { vrOrig: null } });
    } catch { /* SteamVR went away */ }
  }
  save(patch) { if (this.closing) Object.assign(this.getSettings().display, patch.display); else this.setSettings(patch); }
  /** My Toolbox is closing: everything back to normal (main saves settings right after) */
  restore() {
    clearTimeout(this.timer); this.closing = true;
    this.vr(1);
    if (this.deskGamma !== 1) { const exe = this.helper(); try { if (exe) execFileSync(exe, ['gamma', '1'], { windowsHide: true, timeout: 3000 }); } catch { /* ignore */ } this.deskGamma = 1;
      this.save({ display: { deskDim: false } }); }
  }
}

module.exports = { Display };
