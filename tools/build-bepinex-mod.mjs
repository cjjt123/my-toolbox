// Builds the BepInEx sister mod (mods/bepinex) into vendor/bepinex/MyToolboxLink.dll, which My Toolbox ships and
// installs into a game's BepInEx/plugins folder. Compiled against a Unity game's own libraries (R.E.P.O. by default,
// or GAME_MANAGED=<game>_Data/Managed) and BepInEx 5 (vendor/bepinex/BepInEx_win_x64_*.zip).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..');
const mod = path.join(root, 'mods', 'bepinex');
const vendor = path.join(root, 'vendor', 'bepinex');
const managed = process.env.GAME_MANAGED || 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\REPO\\REPO_Data\\Managed';
if (!fs.existsSync(path.join(managed, 'Assembly-CSharp.dll'))) throw new Error('Game libraries not found: set GAME_MANAGED');
const zip = fs.readdirSync(vendor).find(f => /^BepInEx_win_x64_.*\.zip$/.test(f));
if (!zip) throw new Error('BepInEx zip missing from vendor/bepinex');

// BepInEx's own dlls, unpacked once into a temp folder for compiling against
const bx = fs.mkdtempSync(path.join(os.tmpdir(), 'bepinex-'));
execFileSync('powershell.exe', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${path.join(vendor, zip)}' -DestinationPath '${bx}' -Force`]);
const core = path.join(bx, 'BepInEx', 'core');

const refs = [
  ...['mscorlib', 'System', 'System.Core', 'netstandard', 'UnityEngine', 'UnityEngine.CoreModule', 'Newtonsoft.Json', 'Assembly-CSharp'].map(n => path.join(managed, n + '.dll')),
  path.join(core, 'BepInEx.dll'), path.join(core, '0Harmony.dll'),
].filter(p => fs.existsSync(p));

const dotnet = 'C:\\Program Files\\dotnet';
const newest = dir => fs.readdirSync(dir).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop();
const csc = path.join(dotnet, 'sdk', newest(path.join(dotnet, 'sdk')), 'Roslyn', 'bincore', 'csc.dll');
const out = path.join(mod, 'build'); fs.mkdirSync(out, { recursive: true });
const dll = path.join(out, 'MyToolboxLink.dll');
const rsp = path.join(out, 'csc.rsp');
const sources = fs.readdirSync(path.join(mod, 'src')).filter(f => f.endsWith('.cs')).map(f => path.join(mod, 'src', f));
fs.writeFileSync(rsp, ['-target:library', '-nologo', '-optimize+', '-nostdlib+', '-langversion:9', '-nullable:disable',
  `-out:"${dll}"`, ...refs.map(r => `-r:"${r}"`), ...sources.map(s => `"${s}"`)].join('\n'));
execFileSync(path.join(dotnet, 'dotnet.exe'), [csc, '@' + rsp], { stdio: 'inherit' });
fs.copyFileSync(dll, path.join(vendor, 'MyToolboxLink.dll'));
fs.rmSync(bx, { recursive: true, force: true });
console.log('built', path.join(vendor, 'MyToolboxLink.dll'));

// The Thunderstore package (for Thunderstore Mod Manager / r2modman / Gale: "Import local mod", or upload to
// thunderstore.io): manifest.json + icon.png (256x256) + README.md + the dll. The manager adds BepInExPack itself.
const version = fs.readFileSync(path.join(mod, 'src', 'MyToolboxLink.cs'), 'utf8').match(/Version = "([\d.]+)"/)[1];
const ts = path.join(out, 'thunderstore'); fs.rmSync(ts, { recursive: true, force: true }); fs.mkdirSync(ts, { recursive: true });
fs.writeFileSync(path.join(ts, 'manifest.json'), JSON.stringify({
  name: 'MyToolboxLink', version_number: version, website_url: 'https://discord.gg/sqBUvp8Bd9',
  description: 'Links the game to My Toolbox (speech-to-text and translation): what you say goes straight into the chat, no key presses.',
  dependencies: ['BepInEx-BepInExPack-5.4.2305'],
}, null, 2));
fs.copyFileSync(path.join(mod, 'README.md'), path.join(ts, 'README.md'));
fs.copyFileSync(dll, path.join(ts, 'MyToolboxLink.dll'));
const sharp = (await import('sharp')).default;
await sharp(path.join(root, 'build', 'icons', 'toolboxes.png')).resize(256, 256).png().toFile(path.join(ts, 'icon.png'));
const dist = path.join(mod, 'dist'); fs.mkdirSync(dist, { recursive: true });
const tsZip = path.join(dist, `MyToolbox-MyToolboxLink-${version}.zip`); fs.rmSync(tsZip, { force: true });
execFileSync('powershell.exe', ['-NoProfile', '-Command', `Compress-Archive -Path '${path.join(ts, '*')}' -DestinationPath '${tsZip}'`]);
console.log('built', tsZip);
