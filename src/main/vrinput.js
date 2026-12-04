'use strict';
// VR controller binds through SteamVR Input: My Toolbox registers its own actions (mic, listening, captions, clear),
// and writes a default binding for each controller type from the choices on the Key binds page. The game still gets
// the same button, so the press styles that don't clash are double-press and hold.
const fs = require('fs');
const path = require('path');

const SET = '/actions/toolbox';
const ACTIONS = { mic: 'Mic on / off', listen: 'Listening on / off', captions: 'Subtitles / captions on / off', clear: 'Clear the captions' };

// controller type (SteamVR's Prop_ControllerType_String) -> name and the buttons we offer
const CONTROLLERS = {
  oculus_touch: { name: 'Meta Quest / Rift (Touch)', buttons: ['left:x', 'left:y', 'left:joystick', 'left:system', 'right:a', 'right:b', 'right:joystick'] },
  knuckles: { name: 'Valve Index', buttons: ['left:a', 'left:b', 'left:thumbstick', 'left:trackpad', 'right:a', 'right:b', 'right:thumbstick', 'right:trackpad'] },
  vive_controller: { name: 'HTC Vive wands', buttons: ['left:application_menu', 'left:trackpad', 'right:application_menu', 'right:trackpad'] },
  vive_cosmos_controller: { name: 'HTC Vive Cosmos', buttons: ['left:x', 'left:y', 'left:joystick', 'right:a', 'right:b', 'right:joystick'] },
  holographic_controller: { name: 'Windows Mixed Reality', buttons: ['left:menu', 'left:joystick', 'left:trackpad', 'right:menu', 'right:joystick', 'right:trackpad'] },
  pico_controller: { name: 'Pico', buttons: ['left:x', 'left:y', 'left:joystick', 'right:a', 'right:b', 'right:joystick'] },
};
const BUTTON_NAME = { x: 'X', y: 'Y', a: 'A', b: 'B', joystick: 'stick click', thumbstick: 'stick click', trackpad: 'trackpad click', system: 'menu button', menu: 'menu button', application_menu: 'menu button' };
const buttonLabel = b => { const [hand, input] = b.split(':'); return `${hand === 'left' ? 'Left' : 'Right'} ${BUTTON_NAME[input] || input}`; };
const PRESSES = { double: 'Double-press', long: 'Hold for a moment', click: 'Press' };

function bindingFile(type, binds) {
  const byPath = {};
  for (const [action, b] of Object.entries(binds || {})) {
    if (!b?.button || !ACTIONS[action]) continue;
    const [hand, input] = b.button.split(':');
    const p = `/user/hand/${hand}/input/${input}`;
    (byPath[p] = byPath[p] || { path: p, mode: 'button', inputs: {} }).inputs[b.press || 'double'] = { output: `${SET}/in/${action}` };
  }
  return { controller_type: type, name: 'My Toolbox', description: 'My Toolbox key binds (set in the app)', bindings: { [SET]: { sources: Object.values(byPath) } } };
}

/** Writes the action manifest and one binding file per controller type; returns the manifest path and whether anything changed. */
function writeManifest(dir, vrbinds) {
  fs.mkdirSync(dir, { recursive: true });
  let changed = false;
  const write = (name, obj) => {
    const f = path.join(dir, name), text = JSON.stringify(obj, null, 2);
    let old = null; try { old = fs.readFileSync(f, 'utf8'); } catch { /* new */ }
    if (old !== text) { fs.writeFileSync(f, text); changed = true; }
  };
  for (const type of Object.keys(CONTROLLERS)) write(`bindings_${type}.json`, bindingFile(type, vrbinds?.binds?.[type]));
  write('actions.json', {
    default_bindings: Object.keys(CONTROLLERS).map(type => ({ controller_type: type, binding_url: `bindings_${type}.json` })),
    actions: Object.keys(ACTIONS).map(a => ({ name: `${SET}/in/${a}`, type: 'boolean', requirement: 'optional' })),
    action_sets: [{ name: SET, usage: 'leftright' }],
    localization: [{ language_tag: 'en_US', [SET]: 'My Toolbox', ...Object.fromEntries(Object.entries(ACTIONS).map(([a, l]) => [`${SET}/in/${a}`, l])) }],
  });
  return { file: path.join(dir, 'actions.json'), changed };
}

/** The controller type SteamVR reports for the left or right hand, or '' */
function detectController(vr) {
  if (!vr?.connected) return '';
  for (const role of [1, 2]) { // left, right hand
    const i = vr.controllerIndex(role);
    if (i >= 0) { const t = vr.stringProp(i, 7000); if (t) return t; }
  }
  return '';
}

module.exports = { ACTIONS, CONTROLLERS, PRESSES, SET, buttonLabel, writeManifest, detectController };
