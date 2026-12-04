// Builds the Vintage Story sister mod (mods/vintagestory) into mods/vintagestory/dist/MyToolboxLink_<version>.zip,
// the file you upload to the Vintage Story mod DB or drop into VintagestoryData/Mods.
// Needs Vintage Story installed (for VintagestoryAPI.dll), a .NET SDK (for the C# compiler) and the .NET 10 runtime.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..');
const mod = path.join(root, 'mods', 'vintagestory');
const info = JSON.parse(fs.readFileSync(path.join(mod, 'modinfo.json'), 'utf8'));
const vs = [process.env.VINTAGE_STORY, path.join(process.env.APPDATA || '', 'Vintagestory'), 'C:\\Program Files\\Vintagestory']
  .find(p => p && fs.existsSync(path.join(p, 'VintagestoryAPI.dll')));
if (!vs) throw new Error('Vintage Story not found: set VINTAGE_STORY to its folder');

const dotnet = 'C:\\Program Files\\dotnet';
const newest = dir => fs.readdirSync(dir).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop();
const sdk = path.join(dotnet, 'sdk', newest(path.join(dotnet, 'sdk')));
const csc = path.join(sdk, 'Roslyn', 'bincore', 'csc.dll');
const rtDir = path.join(dotnet, 'shared', 'Microsoft.NETCore.App');
const rt = fs.readdirSync(rtDir).filter(v => v.startsWith('10.')).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop();
if (!rt) throw new Error('.NET 10 runtime not found (Vintage Story 1.22 runs on it)');
const refs = fs.readdirSync(path.join(rtDir, rt))
  .filter(f => /^(System|Microsoft\.Win32|mscorlib|netstandard).*\.dll$/i.test(f) && !/native/i.test(f))
  .map(f => path.join(rtDir, rt, f));
refs.push(path.join(vs, 'VintagestoryAPI.dll'));

const out = path.join(mod, 'build'); fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
const dll = path.join(out, 'MyToolboxLink.dll');
const rsp = path.join(out, 'csc.rsp');
const sources = fs.readdirSync(path.join(mod, 'src')).filter(f => f.endsWith('.cs')).map(f => path.join(mod, 'src', f));
fs.writeFileSync(rsp, ['-target:library', '-nologo', '-optimize+', '-debug:portable', '-nostdlib+', '-langversion:latest', '-nullable:disable',
  `-out:"${dll}"`, ...refs.map(r => `-r:"${r}"`), ...sources.map(s => `"${s}"`)].join('\n'));
execFileSync(path.join(dotnet, 'dotnet.exe'), [csc, '@' + rsp], { stdio: 'inherit' });

// the zip: modinfo.json + the dll + the My Toolbox icon as modicon.png
const stage = path.join(out, 'zip'); fs.mkdirSync(stage);
fs.copyFileSync(path.join(mod, 'modinfo.json'), path.join(stage, 'modinfo.json'));
fs.copyFileSync(dll, path.join(stage, 'MyToolboxLink.dll'));
fs.copyFileSync(path.join(root, 'build', 'icons', 'toolboxes.png'), path.join(stage, 'modicon.png'));
const dist = path.join(mod, 'dist'); fs.mkdirSync(dist, { recursive: true });
const zip = path.join(dist, `MyToolboxLink_${info.version}.zip`); fs.rmSync(zip, { force: true });
execFileSync('powershell.exe', ['-NoProfile', '-Command', `Compress-Archive -Path '${stage}\\*' -DestinationPath '${zip}'`], { stdio: 'inherit' });
console.log('built', zip);
