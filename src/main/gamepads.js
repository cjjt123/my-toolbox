// Game controllers (Xbox-style / XInput, which also covers most PlayStation pads through Steam Input or DS4Windows).
// Windows doesn't count controller use as "someone is here", so Sleep mode asks the controllers itself.
// used(): true while any controller has a button held, or a stick / trigger pushed past a dead zone (so a controller
// lying on the desk, with a little stick drift, doesn't count).
let getState = null;
try {
  if (process.platform === 'win32') {
    const koffi = require('koffi');
    let lib; try { lib = koffi.load('xinput1_4.dll'); } catch { lib = koffi.load('xinput9_1_0.dll'); }
    getState = lib.func('uint32 __stdcall XInputGetState(uint32 user, _Out_ uint8 *state)');
  }
} catch { getState = null; }

const STICK = 8000, TRIGGER = 40;
const buf = Buffer.alloc(16);

function used() {
  if (!getState) return false;
  for (let i = 0; i < 4; i++) {
    if (getState(i, buf) !== 0) continue; // no controller in this slot
    // XINPUT_STATE: packet (4), buttons (2), left/right trigger (1+1), sticks lx ly rx ry (2 each)
    if (buf.readUInt16LE(4) !== 0 || buf[6] > TRIGGER || buf[7] > TRIGGER) return true;
    if ([8, 10, 12, 14].some(o => Math.abs(buf.readInt16LE(o)) > STICK)) return true;
  }
  return false;
}

module.exports = { used };
