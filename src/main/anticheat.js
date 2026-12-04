'use strict';
// Before My Toolbox ever puts captions INSIDE a game (by loading its caption add-on into the game), it checks
// whether the game has anti-cheat, without touching the game itself: it reads the game's folder on disk and the
// list of running services. It only gets the game's file path, with the lowest access Windows has (the same
// access Task Manager uses). If anything is found, it never tries.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

// files and folders anti-cheats install next to a game (lower case)
const FOLDER_MARKERS = [
  [/^easyanticheat(_eos)?$/, 'Easy Anti-Cheat'], [/^easyanticheat.*\.(dll|exe|sys)$/, 'Easy Anti-Cheat'], [/^start_protected_game\.exe$/, 'Easy Anti-Cheat'],
  [/^battleye$/, 'BattlEye'], [/^be(client|service)(_x64)?\.(dll|exe)$/, 'BattlEye'], [/_be\.exe$/, 'BattlEye'],
  [/^xigncode3?$/, 'XIGNCODE3'], [/^x3\.xem$/, 'XIGNCODE3'],
  [/^gameguard$/, 'nProtect GameGuard'], [/^gamemon(64)?\.des$/, 'nProtect GameGuard'],
  [/^hshield$/, 'AhnLab HackShield'],
  [/^pbcl\.dll$/, 'PunkBuster'], [/^pnkbstr[ab]\.exe$/, 'PunkBuster'],
  [/^equ8.*$/, 'EQU8'], [/^mhyprot.*\.sys$/, 'miHoYo protect'], [/^ace-.*\.sys$/, 'Tencent ACE'], [/^sguard.*$/, 'Tencent ACE'],
  [/^randgrid\.sys$/, 'Ricochet'], [/^vgk\.sys$/, 'Riot Vanguard'], [/^anticheat.*$/, 'an anti-cheat'], [/^nprotect$/, 'nProtect'],
];
// Valve's VAC leaves no files: its online games by name
const VAC_GAMES = /^(cs2|csgo|hl2|tf|tf_win64|dota2|left4dead2|project8|deadlock|insurgency|dayofdefeat|garrysmod)\.exe$/i;
// anti-cheat services: if one is running while you play, assume the game uses it
const SERVICES = { EasyAntiCheat: 'Easy Anti-Cheat', EasyAntiCheat_EOS: 'Easy Anti-Cheat', BEService: 'BattlEye', vgc: 'Riot Vanguard', vgk: 'Riot Vanguard',
  FACEIT: 'FACEIT', ESEADriver2: 'ESEA', PnkBstrA: 'PunkBuster', xhunter1: 'XIGNCODE3', GameGuard: 'nProtect GameGuard', ACE_BASE: 'Tencent ACE', mhyprot2: 'miHoYo protect' };

/** The game's .exe path from its process id, using only PROCESS_QUERY_LIMITED_INFORMATION; null if Windows won't say. */
let k32 = null;
function exePath(pid) {
  if (process.platform !== 'win32') return null;
  const koffi = require('koffi');
  if (!k32) {
    const lib = koffi.load('kernel32.dll');
    k32 = {
      OpenProcess: lib.func('void *OpenProcess(uint32 access, bool inherit, uint32 pid)'),
      Query: lib.func('bool QueryFullProcessImageNameW(void *h, uint32 flags, _Out_ uint16 *buf, _Inout_ uint32 *size)'),
      IsWow64Process: lib.func('bool IsWow64Process(void *h, _Out_ bool *wow)'),
      CloseHandle: lib.func('bool CloseHandle(void *h)'),
    };
  }
  const h = k32.OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
  if (!h) return null;
  try {
    const buf = new Uint16Array(1024), size = [1024];
    if (!k32.Query(h, 0, buf, size)) return null;
    const wow = [false]; k32.IsWow64Process(h, wow);
    return { path: String.fromCharCode(...buf.subarray(0, size[0])), is32bit: !!wow[0] };
  } finally { k32.CloseHandle(h); }
}

// the game's own folder: Unreal games keep the .exe in <game>\Binaries\Win64, so go up to the game's root
function gameRoot(exe) {
  let dir = path.dirname(exe);
  const parts = dir.split(path.sep).map(s => s.toLowerCase());
  const bi = parts.lastIndexOf('binaries');
  if (bi > 0) dir = parts.slice(0, bi - 0).length ? dir.split(path.sep).slice(0, bi).join(path.sep) : dir;
  // one more level if that's the project folder inside the game's install folder (…\Game\Game\Binaries)
  const up = path.dirname(dir);
  if (bi > 0 && fs.existsSync(path.join(up, 'Engine'))) dir = up;
  return dir;
}

function scanFolder(root, found, limit = { n: 0 }) {
  const walk = (dir, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (++limit.n > 30000) return;
      const name = e.name.toLowerCase();
      for (const [re, what] of FOLDER_MARKERS) if (re.test(name)) found.add(`${what} (${path.relative(root, path.join(dir, e.name)) || e.name})`);
      if (e.isDirectory() && depth < 4 && !/^(content|paks|movies|data|streamingassets|resources|_data)$/i.test(name)) walk(path.join(dir, e.name), depth + 1);
    }
  };
  walk(root, 0);
}

function runningServices() {
  return new Promise(res => execFile('sc.exe', ['query', 'type=', 'all', 'state=', 'active'], { windowsHide: true, timeout: 8000 }, (err, out) => {
    if (err) return res([]);
    res([...String(out).matchAll(/SERVICE_NAME:\s*(\S+)/g)].map(m => m[1]));
  }));
}

/**
 * Checks one game. Returns { exe, name, is32bit, found: [..what was found..], ok } where ok = nothing found.
 * Throws nothing: any doubt counts as "found".
 */
async function checkGame(pid) {
  const info = exePath(pid);
  if (!info) return { ok: false, found: ['Windows wouldn’t tell My Toolbox where this program is, which protected games do'], exe: null };
  const exe = info.path, name = path.basename(exe), found = new Set();
  if (VAC_GAMES.test(name)) found.add('Valve Anti-Cheat (VAC)');
  scanFolder(gameRoot(exe), found);
  const svc = await runningServices();
  for (const s of svc) if (SERVICES[s]) found.add(`${SERVICES[s]} is running right now (service ${s})`);
  if (info.is32bit) found.add('this is a 32-bit game, which the caption add-on doesn’t support');
  return { exe, name, is32bit: info.is32bit, found: [...found], ok: found.size === 0, root: gameRoot(exe) };
}

module.exports = { checkGame, exePath };
