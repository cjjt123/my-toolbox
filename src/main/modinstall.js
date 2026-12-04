// Built-in BepInEx: My Toolbox keeps the My Toolbox Link sister mod in every supported Unity game on this PC by
// itself, with nothing to click: in the game folder (launching from Steam) and in every Thunderstore Mod Manager /
// r2modman / Gale profile for it (launching "modded", which uses the profile's own BepInEx).
// BepInEx 5 (shipped in resources/bepinex) is added wherever it's missing. Only games listed here (no anti-cheat,
// mods allowed) are ever touched, and never while the game is running.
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

function running(exe) {
  try { return execFileSync('tasklist', ['/FI', `IMAGENAME eq ${exe}`, '/NH'], { windowsHide: true, encoding: 'utf8' }).toLowerCase().includes(exe.toLowerCase()); }
  catch { return false; }
}

// BepInEx into a game folder or profile that doesn't have it (a profile gets the same files BepInExPack would add)
function addBepInEx(dir, src) {
  if (fs.existsSync(path.join(dir, 'BepInEx', 'core', 'BepInEx.Preloader.dll'))) return;
  const zip = fs.readdirSync(src).find(f => /^BepInEx_win_x64_.*\.zip$/.test(f));
  execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Expand-Archive -LiteralPath $env:TB_ZIP -DestinationPath $env:TB_DIR -Force'],
    { windowsHide: true, env: { ...process.env, TB_ZIP: path.join(src, zip), TB_DIR: dir } });
  fs.writeFileSync(path.join(dir, 'BepInEx', MARK), 'My Toolbox added BepInEx here, for the My Toolbox Link mod.\n');
}

/** sets up (or updates) the mod everywhere it belongs; quiet, and skips games that are running */
function ensure() {
  const src = vendorDir(); if (!src || process.platform !== 'win32') return;
  const fresh = fs.readFileSync(path.join(src, 'MyToolboxLink.dll'));
  for (const g of GAMES) {
    const dir = gameDir(g); if (!dir || running(g.exe)) continue;
    for (const d of [dir, ...(g.ts ? profiles(g) : [])]) {
      try {
        if (d !== dir && hasPackage(d)) { fs.rmSync(path.dirname(pluginDll(d)), { recursive: true, force: true }); continue; }
        addBepInEx(d, src);
        if (fs.existsSync(pluginDll(d)) && fs.readFileSync(pluginDll(d)).equals(fresh)) continue;
        fs.mkdirSync(path.dirname(pluginDll(d)), { recursive: true });
        fs.writeFileSync(pluginDll(d), fresh);
      } catch { /* in use or no access: next time */ }
    }
  }
}

module.exports = { ensure, GAMES };
