// Bumps the patch version in package.json (0.1.4 -> 0.1.5) so every build is detectable as an update.
import fs from 'fs';
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const [a, b, c] = pkg.version.split('.').map(Number);
pkg.version = `${a}.${b}.${c + 1}`;
fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\n');
console.log('version ' + pkg.version);
