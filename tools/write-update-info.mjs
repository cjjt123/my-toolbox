// After `electron-builder`, writes dist/latest.yml (version, installer name, sha512) that My Toolbox's
// Update button reads. Also deletes older installers so dist/ doesn't pile up.
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

const { version, build } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const file = `${build.productName} Setup ${version}.exe`, full = path.join('dist', file);
if (!fs.existsSync(full)) { console.error('missing ' + full); process.exit(1); }
const data = fs.readFileSync(full);
const sha512 = crypto.createHash('sha512').update(data).digest('base64');
fs.writeFileSync(path.join('dist', 'latest.yml'), `version: ${version}\npath: ${file}\nsha512: ${sha512}\nsize: ${data.length}\nreleaseDate: '${new Date().toISOString()}'\n`);
for (const f of fs.readdirSync('dist')) {
  if (/ Setup \d+\.\d+\.\d+\.exe(\.blockmap)?$/.test(f) && !f.startsWith(file)) fs.rmSync(path.join('dist', f));
}
console.log(`update info: ${file}`);
