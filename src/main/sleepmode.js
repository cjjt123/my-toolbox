// Sleep mode: put the PC to sleep once you've been away (AFK) for a while, and/or when a sleep timer runs out.
// While either is on, Windows' own sleep timer is held off (in VR it can't tell you're playing) — My Toolbox decides.
// Away means: no keyboard, mouse or game controller use, you haven't spoken into the mic, and (in VR) the headset hasn't moved.
// A minute before sleeping it warns you; any of those cancels it. The sleep timer starts over every time you do any of
// those (talking only when the mic isn't ignored), so it sleeps once you've been away for the whole time you picked.
const { powerSaveBlocker, powerMonitor } = require('electron');
const { execFile } = require('child_process');
const gamepads = require('./gamepads');

const WARN_S = 60;       // the warning before it sleeps
const MOVED_M = 0.03;    // the headset moving 3 cm counts as you being there

class SleepMode {
  constructor({ getSettings, getPose, helper, notice, onState, onSlept }) {
    Object.assign(this, { getSettings, getPose, helper, notice, onState, onSlept });
    this.blocker = null; this.lastTalk = Date.now(); this.lastMove = Date.now(); this.lastPos = null;
    this.warnUntil = 0; this.timerMin = 0; this.timerEnd = 0;
    this.timer = setInterval(() => this.tick(), 1000);
  }
  apply() {
    const s = this.getSettings().sleep, t = s.afk ? Number(s.timer) || 0 : 0;
    if (t !== this.timerMin) { // picking a time (again) starts the timer from now
      this.timerMin = t; this.timerEnd = t ? Date.now() + t * 60000 : 0;
      if (!t && this.timerWarned) { this.timerWarned = false; this.notice?.('💤 Sleep timer off'); }
    }
    const hold = !!s.afk || !!t;
    if (hold && this.blocker == null) this.blocker = powerSaveBlocker.start('prevent-app-suspension');
    if (!hold && this.blocker != null) { powerSaveBlocker.stop(this.blocker); this.blocker = null; }
    if (!s.afk) this.cancel();
    this.tick();
  }
  talked() { if (!this.getSettings().sleep.ignoreMic) this.lastTalk = Date.now(); } // unless you set it to ignore your mic
  /** seconds since you last did anything */
  awaySeconds() {
    const p = this.getPose?.(); // headset position (x, y, z), or null without SteamVR
    if (p) {
      if (!this.lastPos || Math.hypot(p[0] - this.lastPos[0], p[1] - this.lastPos[1], p[2] - this.lastPos[2]) > MOVED_M) { this.lastPos = p; this.lastMove = Date.now(); }
    } else this.lastPos = null;
    const sinceVR = p ? (Date.now() - this.lastMove) / 1000 : Infinity;
    if (gamepads.used()) this.lastPad = Date.now(); // a game controller (Windows doesn't count those)
    const sincePad = this.lastPad ? (Date.now() - this.lastPad) / 1000 : Infinity;
    return Math.min(powerMonitor.getSystemIdleTime(), (Date.now() - this.lastTalk) / 1000, sinceVR, sincePad);
  }
  cancel() {
    if (this.warnUntil) { this.warnUntil = 0; this.notice?.('💤 Sleep cancelled'); }
  }
  tick() {
    const s = this.getSettings().sleep, away = this.awaySeconds(), limit = Math.max(1, s.afkMinutes) * 60;
    const state = { afk: !!s.afk, awayMin: s.afk ? Math.floor(away / 60) : null, sleepIn: null, timerMin: null, timerSec: null };
    if (s.afk) {
      if (away < limit - WARN_S) this.cancel();
      else {
        const left = Math.max(0, Math.round(limit - away));
        state.sleepIn = left;
        if (!this.warnUntil) this.warnUntil = Date.now() + left * 1000;
        if (left % 10 === 0 || left <= 5) this.notice?.(`💤 Going to sleep in ${left} s — move or press a key to stay`);
        if (left <= 0) return this.sleep();
      }
    }
    if (this.timerEnd) {
      // counts from whichever came last: picking the time, or the last thing you did
      const since = Math.min(away, (Date.now() - (this.timerEnd - this.timerMin * 60000)) / 1000);
      const left = Math.max(0, Math.round(this.timerMin * 60 - since));
      if (left > WARN_S) { state.timerMin = Math.ceil(left / 60); if (this.timerWarned) { this.timerWarned = false; this.notice?.('💤 Sleep timer started over'); } }
      else {
        state.timerSec = left; this.timerWarned = true;
        if (left % 10 === 0 || left <= 5) this.notice?.(`💤 Sleep timer: going to sleep in ${left} s — move or press a key to stay`);
        if (left <= 0) return this.sleep();
      }
    }
    // only tell the window when something it shows changed (not every second)
    const sig = JSON.stringify(state); if (sig !== this.sent) { this.sent = sig; this.onState?.(state); }
  }
  sleep() {
    this.warnUntil = 0; this.timerEnd = 0; this.timerMin = 0; this.timerWarned = false;
    this.lastTalk = this.lastMove = Date.now();
    this.onSlept?.(); // sleeping turns sleep mode and the timer back off
    if (process.env.TOOLBOX_TEST) return; // self tests never sleep the PC
    const exe = this.helper(); if (exe) execFile(exe, ['sleep'], { windowsHide: true }, () => {});
  }
  stop() { clearInterval(this.timer); if (this.blocker != null) powerSaveBlocker.stop(this.blocker); this.blocker = null; }
}

module.exports = { SleepMode };
