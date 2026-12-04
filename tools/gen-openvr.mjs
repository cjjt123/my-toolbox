// Reads vendor/openvr/openvr_capi.h and writes the function-table slot of every IVRSystem / IVROverlay
// function to src/main/openvr-fntables.json, so the FFI layer never relies on hand-counted offsets.
import fs from 'fs';
const h = fs.readFileSync('vendor/openvr/openvr_capi.h', 'utf8').replace(/\r/g, '');
const out = {};
for (const iface of ['IVRSystem', 'IVROverlay', 'IVRCompositor', 'IVRInput', 'IVRSettings']) {
  const version = h.match(new RegExp(iface + '_Version = "(' + iface + '_[0-9]+)"'))[1];
  const body = h.match(new RegExp('struct VR_' + iface + '_FnTable\\s*\\{([\\s\\S]*?)\\n\\};'))[1];
  const names = [...body.matchAll(/\*(\w+)\)\(/g)].map(m => m[1]);
  out[iface] = { version, slots: Object.fromEntries(names.map((n, i) => [n, i])), count: names.length };
}
fs.writeFileSync('src/main/openvr-fntables.json', JSON.stringify(out, null, 1));
console.log(Object.values(out).map(v => `${v.version}: ${v.count} functions`).join(', '));
