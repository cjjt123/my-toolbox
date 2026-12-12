// Built-in BepInEx: My Toolbox keeps the My Toolbox Link sister mod in every supported Unity game on this PC by
// itself, with nothing to click: in the game folder (launching from Steam) and in every Thunderstore Mod Manager /
// r2modman / Gale profile for it (launching "modded", which uses the profile's own BepInEx).
// BepInEx (shipped in resources/bepinex) is added wherever it's missing. Never while the game is running.
// Every other Unity game on this PC gets the mod too (its game folder, whenever the game isn't running), so what you
// say goes into its chat without opening the chat box, from the first time you play it:
//  - Mono Unity games (64- or 32-bit): BepInEx 5 and MyToolboxLink.dll;
//  - IL2CPP Unity games (64- or 32-bit): BepInEx 6 and MyToolboxLink.IL2CPP.dll (the first start after that takes a
//    minute or two longer while BepInEx 6 prepares the game).
// Never one with anti-cheat, another mod loader, or on the skip list.
// .NET games that aren't Unity (XNA/FNA/MonoGame, like Terraria) only get it when you say yes (setupDotnet): BepInEx
// for them only loads when the game starts through BepInEx's launcher, so Steam needs one launch option per game.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const GAMES = [
  { id: 'repo', name: 'R.E.P.O.', steamDir: 'REPO', exe: 'REPO.exe', ts: 'REPO' }, // ts: the game's folder in mod managers
];
const MARK = 'added-by-my-toolbox.txt'; // in BepInEx/: My Toolbox added BepInEx itself

const vendorDir = () => [process.resourcesPath && path.join(process.resourcesPath, 'bepinex'), path.join(__dirname, '..', '..', 'vendor', 'bepinex')]
  .find(p => p && fs.existsSync(path.join(p, 'MyToolboxLink.dll')));

function steamLibraries() {
  const steam = ['C:\\Program Files (x86)\\Steam', 'C:\\Program Files\\Steam'].find(p => fs.existsSync(p));
  const libs = new Set(steam ? [steam] : []);
  try {
    const vdf = fs.readFileSync(path.join(steam, 'steamapps', 'libraryfolders.vdf'), 'utf8');
    for (const m of vdf.matchAll(/"path"\s+"([^"]+)"/g)) libs.add(m[1].replace(/\\\\/g, '\\'));
  } catch { /* no Steam */ }
  return [...libs];
}

function gameDir(g) {
  for (const lib of steamLibraries()) { const d = path.join(lib, 'steamapps', 'common', g.steamDir); if (fs.existsSync(path.join(d, g.exe))) return d; }
  return null;
}

// every mod-manager profile for the game
function profiles(g) {
  const appdata = process.env.APPDATA || '', out = [];
  const roots = [path.join(appdata, 'Thunderstore Mod Manager', 'DataFolder', g.ts), path.join(appdata, 'r2modmanPlus-local', g.ts), path.join(appdata, 'com.kesomannen.gale', g.ts.toLowerCase())];
  for (const r of roots) {
    const p = path.join(r, 'profiles'); if (!fs.existsSync(p)) continue;
    for (const name of fs.readdirSync(p)) { const d = path.join(p, name); if (fs.statSync(d).isDirectory()) out.push(d); }
  }
  return out;
}
const pluginDll = dir => path.join(dir, 'BepInEx', 'plugins', 'MyToolboxLink', 'MyToolboxLink.dll');
// the mod manager installed our Thunderstore package in this profile (its own folder name): never add a second copy
function hasPackage(d) {
  const plugins = path.join(d, 'BepInEx', 'plugins');
  try { return fs.readdirSync(plugins).some(n => n !== 'MyToolboxLink' && fs.existsSync(path.join(plugins, n, 'MyToolboxLink.dll'))); } catch { return false; }
}

// ---- any Unity game ----
const SKIP = /^(ovr toolkit|vrchat|steamvr)$/i; // tools and games that must never get it
// games whose chat the link can't send into yet: they keep the typed-in way, and BepInEx My Toolbox added is taken out
const NO_LINK = /^(big walk)$/i;
// what the BepInEx zips put in a game folder
const BEPINEX_FILES = ['.doorstop_version', 'changelog.txt', 'doorstop_config.ini', 'dotnet', 'winhttp.dll', 'BepInEx'];
function takeOut(dir) {
  if (!fs.existsSync(path.join(dir, 'BepInEx', MARK))) return; // only BepInEx My Toolbox added itself
  for (const n of BEPINEX_FILES) fs.rmSync(path.join(dir, n), { recursive: true, force: true });
}
const ANTI_CHEAT = /easyanticheat|battleye|start_protected_game|_be\.exe$|^beservice|gameguard|xigncode|nprotect|mhyprot|vanguard|equ8|punkbuster|anti.?cheat/i;
// 64 or 32 from the .exe's header (0 when it can't be read)
const bits = exe => { try { const b = fs.readFileSync(exe).subarray(0, 4096); const m = b.readUInt16LE(b.readUInt32LE(0x3c) + 4); return m === 0x8664 ? 64 : m === 0x14c ? 32 : 0; } catch { return 0; } };
const IL2CPP_ANTI_CHEAT = /CodeStage\.AntiCheat|EasyAntiCheat/;
let scan = null, scanAt = 0;
/** Unity games in the Steam libraries, without anti-cheat (looked up at most every 10 minutes):
 *  { name, dir, exe, il2cpp, bits } */
function unityGames() {
  if (scan && Date.now() - scanAt < 600000) return scan;
  const listed = new Set(GAMES.map(g => g.steamDir.toLowerCase())), out = [];
  for (const lib of steamLibraries()) {
    const common = path.join(lib, 'steamapps', 'common');
    let dirs; try { dirs = fs.readdirSync(common); } catch { continue; }
    for (const name of dirs) {
      if (listed.has(name.toLowerCase()) || SKIP.test(name) || NO_LINK.test(name)) continue;
      const dir = path.join(common, name);
      let names; try { names = fs.readdirSync(dir); } catch { continue; }
      const il2cpp = names.includes('GameAssembly.dll');
      const data = names.find(n => /_Data$/i.test(n) && fs.existsSync(il2cpp ? path.join(dir, n, 'il2cpp_data', 'Metadata', 'global-metadata.dat') : path.join(dir, n, 'Managed', 'Assembly-CSharp.dll')));
      if (!data || !names.includes('UnityPlayer.dll')) continue; // not Unity
      const exe = names.find(n => n.toLowerCase() === data.slice(0, -5).toLowerCase() + '.exe');
      const b = exe && bits(path.join(dir, exe));
      if (!b) continue;
      if (names.some(n => ANTI_CHEAT.test(n) || /^melonloader$/i.test(n))) continue;
      if (il2cpp) { try { if (IL2CPP_ANTI_CHEAT.test(fs.readFileSync(path.join(dir, data, 'il2cpp_data', 'Metadata', 'global-metadata.dat')).toString('latin1'))) continue; } catch { continue; } }
      else { try { if (fs.readdirSync(path.join(dir, data, 'Managed')).some(n => /^ACTk|codestage\.anticheat|anti.?cheat/i.test(n))) continue; } catch { continue; } }
      out.push({ name, dir, exe, il2cpp, bits: b });
    }
  }
  scan = out; scanAt = Date.now(); return out;
}
// every running program's .exe name, lowercase
function runningExes() {
  try { return new Set([...execFileSync('tasklist', ['/FO', 'CSV', '/NH'], { windowsHide: true, encoding: 'utf8' }).matchAll(/^"([^"]+)"/gm)].map(m => m[1].toLowerCase())); }
  catch { return new Set(); }
}

function running(exe) {
  try { return execFileSync('tasklist', ['/FI', `IMAGENAME eq ${exe}`, '/NH'], { windowsHide: true, encoding: 'utf8' }).toLowerCase().includes(exe.toLowerCase()); }
  catch { return false; }
}

// which BepInEx a folder has: 5 (Mono), 'il2cpp' (BepInEx 6 for IL2CPP), 'other' (some other kind), or null
function loader(dir) {
  const core = path.join(dir, 'BepInEx', 'core');
  if (fs.existsSync(path.join(core, 'BepInEx.Preloader.dll'))) return 5;
  if (fs.existsSync(path.join(core, 'BepInEx.Unity.IL2CPP.dll'))) return 'il2cpp';
  if (fs.existsSync(path.join(core, 'BepInEx.NET.Common.dll'))) return 'net';
  return fs.existsSync(core) ? 'other' : null;
}
// BepInEx into a game folder or profile that doesn't have it (a profile gets the same files BepInExPack would add)
function addBepInEx(dir, src, kind = { il2cpp: false, bits: 64 }) {
  if (loader(dir)) return;
  const arch = kind.bits === 32 ? 'x86' : 'x64';
  const zip = fs.readdirSync(src).find(f => kind.il2cpp ? f.startsWith('BepInEx-Unity.IL2CPP-win-' + arch + '-6') && f.endsWith('.zip') : f.startsWith('BepInEx_win_' + arch + '_5') && f.endsWith('.zip'));
  if (!zip) throw new Error('no BepInEx for this game');
  execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Expand-Archive -LiteralPath $env:TB_ZIP -DestinationPath $env:TB_DIR -Force'],
    { windowsHide: true, env: { ...process.env, TB_ZIP: path.join(src, zip), TB_DIR: dir } });
  fs.writeFileSync(path.join(dir, 'BepInEx', MARK), 'My Toolbox added BepInEx here, for the My Toolbox Link mod.\n');
}

// the right plugin for the BepInEx a folder has (null: one we don't make a plugin for)
function pluginFor(d, src) {
  const l = loader(d);
  const file = l === 5 ? 'MyToolboxLink.dll' : l === 'il2cpp' ? 'MyToolboxLink.IL2CPP.dll' : l === 'net' ? 'MyToolboxLink.NET.dll' : null;
  return file ? fs.readFileSync(path.join(src, file)) : null;
}
function putPlugin(d, src, kind) {
  addBepInEx(d, src, kind);
  const fresh = pluginFor(d, src); if (!fresh) return false;
  if (fs.existsSync(pluginDll(d)) && fs.readFileSync(pluginDll(d)).equals(fresh)) return false;
  fs.mkdirSync(path.dirname(pluginDll(d)), { recursive: true });
  fs.writeFileSync(pluginDll(d), fresh);
  return true;
}

// BepInEx that My Toolbox added only runs while My Toolbox is open: switched on in each of those games when it opens
// (and every ensure), off when it quits. Games where you put BepInEx in yourself are never touched.
function ourGames() {
  const out = [];
  for (const lib of steamLibraries()) {
    const common = path.join(lib, 'steamapps', 'common');
    let dirs; try { dirs = fs.readdirSync(common); } catch { continue; }
    for (const n of dirs) if (fs.existsSync(path.join(common, n, 'BepInEx', MARK))) out.push(path.join(common, n));
  }
  return out;
}
function setActive(on) {
  if (process.platform !== 'win32') return 0;
  let n = 0;
  for (const dir of ourGames()) {
    const ini = path.join(dir, 'doorstop_config.ini');
    try {
      const t = fs.readFileSync(ini, 'utf8'), u = t.replace(/^(\s*enabled\s*=\s*)(true|false)/m, '$1' + on);
      if (u !== t) { fs.writeFileSync(ini, u); n++; }
    } catch { /* no ini or no access */ }
  }
  return n;
}

/** sets up (or updates) the mod everywhere it belongs; quiet, and skips games that are running.
 *  Returns the games that just got it for the first time. */
function ensure() {
  const src = vendorDir(); if (!src || process.platform !== 'win32') return [];
  const added = [];
  for (const g of GAMES) {
    const dir = gameDir(g); if (!dir || running(g.exe)) continue;
    for (const d of [dir, ...(g.ts ? profiles(g) : [])]) {
      try {
        if (d !== dir && hasPackage(d)) { fs.rmSync(path.dirname(pluginDll(d)), { recursive: true, force: true }); continue; }
        putPlugin(d, src);
      } catch { /* in use or no access: next time */ }
    }
  }
  // every other Unity game on this PC (each one the next time it isn't running)
  const exes = runningExes();
  for (const g of unityGames()) {
    if (exes.has(g.exe.toLowerCase())) continue;
    try {
      const fresh = loader(g.dir) && pluginFor(g.dir, src);
      if (fresh && fs.existsSync(pluginDll(g.dir)) && fs.readFileSync(pluginDll(g.dir)).equals(fresh)) continue; // up to date
      if (running(g.exe)) continue; // started since the scan began: next time
      const first = !fs.existsSync(pluginDll(g.dir));
      if (putPlugin(g.dir, src, g) && first) added.push(running(g.exe) ? g.name + ' (it started while this was going in, so start it again)' : g.name);
    } catch { /* in use or no access: next time */ }
  }
  // games the link doesn't work in yet: back to how they were (when not running)
  for (const lib of steamLibraries()) {
    const common = path.join(lib, 'steamapps', 'common');
    let dirs; try { dirs = fs.readdirSync(common); } catch { continue; }
    for (const name of dirs.filter(n => NO_LINK.test(n))) {
      const dir = path.join(common, name);
      try { if (fs.existsSync(path.join(dir, 'BepInEx', MARK)) && !fs.readdirSync(dir).some(n => exes.has(n.toLowerCase()))) takeOut(dir); } catch { /* in use: next time */ }
    }
  }
  // .NET games you said yes to: keep their plugin up to date
  for (const d of dotnetYes) {
    try { if (loader(d) === 'net') { const fresh = pluginFor(d, src); if (!fs.readFileSync(pluginDll(d)).equals(fresh)) fs.writeFileSync(pluginDll(d), fresh); } }
    catch { /* in use: next time */ }
  }
  setActive(true); // switched on while My Toolbox is open (new ones come switched on)
  return added;
}
let dotnetYes = [];
/** the .NET game folders you said yes to (from settings), so ensure() keeps them up to date */
function setDotnetYes(dirs) { dotnetYes = dirs || []; }

// ---- .NET games (not Unity) ----
const DOTNET_SKIP = /^(tmodloader|resonite|vrcfacetracking|vrchat|steamvr|wallpaper engine)$/i;
// a .NET Framework program (has a CLR header) built for 32-bit or any CPU (BepInEx's launcher for them is 32-bit)
function dotnetExe(exe) {
  try {
    const b = fs.readFileSync(exe).subarray(0, 4096), pe = b.readUInt32LE(0x3c);
    if (b.readUInt16LE(pe + 4) !== 0x14c) return false;
    const opt = pe + 24; if (b.readUInt16LE(opt) !== 0x10b) return false; // PE32
    return b.readUInt32LE(opt + 96 + 14 * 8) !== 0; // data directory 14: the CLR header
  } catch { return false; }
}
let dscan = null, dscanAt = 0;
/** .NET (non-Unity) games in the Steam libraries that have a chat: { name, dir, exe } (looked up every 10 minutes) */
function dotnetGames() {
  if (dscan && Date.now() - dscanAt < 600000) return dscan;
  const out = [];
  for (const lib of steamLibraries()) {
    const common = path.join(lib, 'steamapps', 'common');
    let dirs; try { dirs = fs.readdirSync(common); } catch { continue; }
    for (const name of dirs) {
      if (DOTNET_SKIP.test(name)) continue;
      const dir = path.join(common, name);
      let names; try { names = fs.readdirSync(dir); } catch { continue; }
      if (names.includes('UnityPlayer.dll') || names.some(n => ANTI_CHEAT.test(n) || /^melonloader$/i.test(n))) continue;
      if (!names.some(n => /^(FNA|MonoGame\.Framework|Microsoft\.Xna\.Framework.*)\.dll$/i.test(n))) continue;
      for (const exe of names.filter(n => /\.exe$/i.test(n) && !/server|launcher|setup|dotnetfx|crash|unins/i.test(n))) {
        const full = path.join(dir, exe);
        if (!dotnetExe(full)) continue;
        // only games whose code has a chat in it
        try { if (!/Chat/.test(fs.readFileSync(full).toString('latin1'))) continue; } catch { continue; }
        out.push({ name, dir, exe });
        break;
      }
    }
  }
  dscan = out; dscanAt = Date.now(); return out;
}
const LAUNCHER = 'BepInEx.NET.Framework.Launcher.exe';
/** the Steam launch option that starts this game through BepInEx */
const launchOption = g => `"${path.join(g.dir, LAUNCHER)}" %command%`;
/** adds BepInEx for .NET games and the plugin to a game folder, set to start the game's own .exe */
function setupDotnet(g) {
  const src = vendorDir(); if (!src) throw new Error('My Toolbox is missing its BepInEx files');
  if (!loader(g.dir)) {
    const zip = fs.readdirSync(src).find(f => /^BepInEx-NET\.Framework-.*\.zip$/.test(f));
    execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Expand-Archive -LiteralPath $env:TB_ZIP -DestinationPath $env:TB_DIR -Force'],
      { windowsHide: true, env: { ...process.env, TB_ZIP: path.join(src, zip), TB_DIR: g.dir } });
    fs.writeFileSync(path.join(g.dir, 'BepInEx', MARK), 'My Toolbox added BepInEx here, for the My Toolbox Link mod.\n');
  }
  if (loader(g.dir) !== 'net') throw new Error('this game already has a different mod loader');
  const cfgDir = path.join(g.dir, 'BepInEx', 'config'), cfg = path.join(cfgDir, 'BepInEx.cfg');
  fs.mkdirSync(cfgDir, { recursive: true });
  let text = ''; try { text = fs.readFileSync(cfg, 'utf8'); } catch { /* new */ }
  if (!/\[Preloader\.Entrypoint\]/.test(text)) fs.writeFileSync(cfg, text + (text && !text.endsWith('\n') ? '\n' : '') + `[Preloader.Entrypoint]\nAssembly = ${g.exe}\n`);
  fs.mkdirSync(path.dirname(pluginDll(g.dir)), { recursive: true });
  fs.writeFileSync(pluginDll(g.dir), pluginFor(g.dir, src));
  return launchOption(g);
}

module.exports = { ensure, setActive, GAMES, unityGames, putPlugin, dotnetGames, setupDotnet, launchOption, setDotnetYes };
