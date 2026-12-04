// The installer for the public download (GitHub releases): the same version as the last `npm run dist`, built into
// dist-public/ WITHOUT the private report link (build/report-webhook.txt), so nobody can dig it out of a public file.
// People who want to send performance reports paste their own link in Stats.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execSync } from 'child_process';

const hook = 'build/report-webhook.txt', aside = path.join(os.tmpdir(), `my-toolbox-webhook-${process.pid}.txt`);
const had = fs.existsSync(hook);
if (had) fs.renameSync(hook, aside);
try {
  execSync('npx electron-builder --win -c.directories.output=dist-public', { stdio: 'inherit' });
} finally {
  if (had) fs.renameSync(aside, hook);
}
const { version, build } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
for (const f of fs.readdirSync('dist-public')) if (/ Setup \d+\.\d+\.\d+\.exe(\.blockmap)?$/.test(f) && !f.includes(` ${version}.exe`)) fs.rmSync(path.join('dist-public', f));
const exe = path.join('dist-public', `${build.productName} Setup ${version}.exe`);
if (fs.existsSync('dist-public/win-unpacked/resources/report-webhook.txt')) { console.error('the report link got into the public build'); process.exit(1); }
console.log('public installer: ' + exe);
