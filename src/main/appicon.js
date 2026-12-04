// My Toolbox's icon (Toolboxes): the window and taskbar icon, the SteamVR dashboard thumbnail and, in the installed
// app, the Desktop / Start menu / pinned taskbar shortcuts. It lives in build/icons (resources/icons when installed).
// Icons from the old picker (Speech bubbles, your own picture) are cleared away.
const { app, nativeImage, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');

const dir = () => [process.resourcesPath && path.join(process.resourcesPath, 'icons'), path.join(__dirname, '..', '..', 'build', 'icons')].find(p => p && fs.existsSync(p));
function files(id) { const d = dir(); return d && id === 'toolboxes' ? { png: path.join(d, id + '.png'), ico: path.join(d, id + '.ico') } : null; }

/** the icon for new windows (null = the program's own) */
function current(id) { const f = files(id); return f && fs.existsSync(f.png) ? f.png : null; }

// old picker leftovers in your settings folder
function clearOld() {
  for (const f of ['custom-icon.png', 'custom-icon.ico', 'app-icon-bubbles.ico', 'app-icon-custom.ico']) { try { fs.rmSync(path.join(app.getPath('userData'), f), { force: true }); } catch { /* in use */ } }
}

function apply(id, { setThumb, shortcutsAre = '', onShortcuts } = {}) {
  const f = files(id); if (!f || !fs.existsSync(f.png)) return;
  const img = nativeImage.createFromPath(f.png);
  for (const w of BrowserWindow.getAllWindows()) { try { w.setIcon(img); } catch { /* closed */ } }
  setThumb?.(f.png);
  // shortcuts: only the installed app (a dev or test run has none), and only once (remembered in settings)
  if (process.platform !== 'win32' || !app.isPackaged || process.env.TOOLBOX_TEST || shortcutsAre === id || !fs.existsSync(f.ico)) return;
  onShortcuts?.(id);
  // copied next to the settings so the shortcut keeps working after an update replaces resources
  let ico = path.join(app.getPath('userData'), 'app-icon-' + id + '.ico');
  try { fs.copyFileSync(f.ico, ico); } catch { ico = f.ico; }
  const ps = `$exe = $env:TB_EXE; $ico = $env:TB_ICO; $sh = New-Object -ComObject WScript.Shell
$dirs = @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs'), (Join-Path $env:APPDATA 'Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar'))
foreach ($d in $dirs) { if (Test-Path $d) { Get-ChildItem $d -Filter *.lnk -Recurse -ErrorAction SilentlyContinue | ForEach-Object {
  try { $l = $sh.CreateShortcut($_.FullName); if ($l.TargetPath -ieq $exe) { $l.IconLocation = "$ico,0"; $l.Save() } } catch {} } } }
ie4uinit.exe -show`;
  execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps],
    { windowsHide: true, env: { ...process.env, TB_EXE: process.execPath, TB_ICO: ico } }, () => {});
}

module.exports = { current, apply, clearOld };
