'use strict';
// Windows' "fullscreen optimizations": when they're on, Windows runs many DirectX 9–11 games' fullscreen through
// its own compositor, so always-on-top windows (the caption bar) can show over the game. People often turn them
// off for a game (Properties → Compatibility → "Disable fullscreen optimizations") or for every game (tweak
// guides). This finds both, and turns them back on when you click the button. It only edits your own settings
// (HKEY_CURRENT_USER); the "for all users" one needs admin rights, so it says how to change it instead.
const { execFile } = require('child_process');

const LAYERS = 'Software\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags\\Layers';
const GAMECONFIG = 'HKCU\\System\\GameConfigStore';
const FLAG = 'DISABLEDXMAXIMIZEDWINDOWEDMODE';

const reg = args => new Promise(res => execFile('reg.exe', args, { windowsHide: true, timeout: 5000 }, (err, out) => res(err ? null : String(out))));
async function readValue(key, name) {
  const out = await reg(['query', key, '/v', name]);
  if (!out) return null;
  const line = out.split(/\r?\n/).find(l => l.includes('REG_'));
  if (!line) return null;
  const m = line.match(/\s+REG_\w+\s+(.*)$/);
  return m ? m[1].trim() : '';
}

/** { perUser, forAllUsers, everyGame } — true where fullscreen optimizations are turned OFF */
async function check(exe) {
  if (process.platform !== 'win32' || !exe) return null;
  const [u, m, g] = await Promise.all([readValue('HKCU\\' + LAYERS, exe), readValue('HKLM\\' + LAYERS, exe), readValue(GAMECONFIG, 'GameDVR_FSEBehaviorMode')]);
  return {
    perUser: !!u && u.toUpperCase().split(/\s+/).includes(FLAG),
    forAllUsers: !!m && m.toUpperCase().split(/\s+/).includes(FLAG),
    everyGame: g != null && parseInt(g, 16) === 2,
  };
}

/** Turns them back on where it can (your own settings). Returns the new check. */
async function fix(exe) {
  const st = await check(exe);
  if (!st) return null;
  if (st.perUser) {
    const v = await readValue('HKCU\\' + LAYERS, exe);
    const rest = v.split(/\s+/).filter(t => t && t.toUpperCase() !== FLAG);
    if (!rest.length || (rest.length === 1 && rest[0] === '~')) await reg(['delete', 'HKCU\\' + LAYERS, '/v', exe, '/f']);
    else await reg(['add', 'HKCU\\' + LAYERS, '/v', exe, '/t', 'REG_SZ', '/d', rest.join(' '), '/f']);
  }
  if (st.everyGame) await reg(['add', GAMECONFIG, '/v', 'GameDVR_FSEBehaviorMode', '/t', 'REG_DWORD', '/d', '0', '/f']);
  return check(exe);
}

module.exports = { check, fix };
