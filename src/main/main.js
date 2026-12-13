'use strict';
const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, net, session, shell, desktopCapturer, safeStorage, globalShortcut, clipboard } = require('electron');
const path = require('path');
const fs = require('fs/promises');
const fsSync = require('fs');
const { pathToFileURL } = require('url');
const crypto = require('crypto');
const { Chatbox, LiveChat } = require('./osc');
const { GameChat } = require('./gamechat');
const { GameLink } = require('./gamelink');
const gameMods = require('./modinstall');
const { SleepMode } = require('./sleepmode');
const { Display } = require('./display');
const appIcon = require('./appicon');
const { translate, listModels, unloadOllama, ENGINES, QuotaError } = require('./translate');
const { LANGUAGES } = require('./languages');
const { VRManager } = require('./overlays');
const { FirefoxModels } = require('./fxmodels');
const m2m = require('./m2m');
const { SpeechModels } = require('./speechmodels');
const { Asr, looksEnglish, guessLatin } = require('./asr');
const { RtssCaptions } = require('./rtss');
const { Stats } = require('./stats');
const { GameAudio } = require('./gameaudio');
const { InGame } = require('./ingame');
const os = require('os');

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);
if (process.env.TOOLBOX_PROFILE) app.setPath('userData', process.env.TOOLBOX_PROFILE);
if (!app.requestSingleInstanceLock()) app.quit();
if (process.env.TOOLBOX_NOGPU) app.disableHardwareAcceleration();

const RENDERER = path.join(__dirname, '..', 'renderer');
const PRELOAD = path.join(__dirname, 'preload.js');
const DEV_ICON = path.join(__dirname, '..', '..', 'build', 'icon.png');
const UI_URL = 'app://toolbox/index.html';

/* ---- settings ---- */
const DEFAULTS = {
  mic: { enabled: true, device: 'default', language: 'auto', sensitivity: 0.5 },
  chatbox: { dotnet: {}, to: 'auto', typeIn: false, chatKey: 'T', enabled: true, translate: false, target: 'es', format: 'both', typing: true, notify: true, host: '127.0.0.1', port: 9000 },
  listen: { enabled: false, source: process.platform === 'win32' ? 'auto' : '', target: 'en', showOriginal: true, sensitivity: 0.5, focus: false },
  // wrist panel: around = degrees around your wrist (-90 = palm side on the left hand, mirrored on the right),
  // along = metres back from the controller toward your elbow, lift = metres out from the wrist, tilt = lean
  subtitles: { wristPose: null, rtss: false, textColor: '#ffffff', textAlpha: 1, bgAlpha: 0.75, mode: 'view', size: 'm', pinned: null, tilt: -45, around: -90, along: 0.14, lift: 0.04, faceOnly: true },
  translator: { engine: 'firefox', url: 'http://127.0.0.1:11434', model: 'translategemma:4b' },
  performance: { speech: 'gpu', accuracy: 'fast', models: 'best' }, // models: 'best' (CPU models per language, asr.js) or 'whisper'
  // global key binds (Electron accelerators, e.g. "Ctrl+Alt+M"); empty = not bound
  sleep: { afk: false, afkMinutes: 30, timer: 0, ignoreMic: false }, // timer: minutes until it sleeps (0 = off)
  appearance: { icon: 'toolboxes', shortcuts: '' }, // shortcuts: the icon the Desktop / Start menu shortcuts were last set to (appicon.js)
  display: { gamma: 1, vrOrig: null }, // gamma: 1 = normal, lower = darker (display.js)
  keybinds: { mic: '', listen: '', captions: 'F4', clear: '', window: '' },
  // VR controller binds per controller type: { [type]: { mic: { button: 'left:y', press: 'double' } } }; controller 'auto' = detect
  vrbinds: { controller: 'auto', binds: {} },
  stats: { share: false },
  // captions inside the game (games without anti-cheat): games[exe path] = { name, answer: 'yes' | 'no' | 'blocked', found }
  ingame: { enabled: false, games: {} },
};
const SETTINGS_FILE = () => path.join(app.getPath('userData'), 'settings.json');
let settings = {};
const merge = (base, over) => {
  const out = { ...base };
  for (const k in over) out[k] = over[k] && typeof over[k] === 'object' && !Array.isArray(over[k]) && base[k] && typeof base[k] === 'object' ? merge(base[k], over[k]) : over[k];
  return out;
};
function loadSettings() {
  let saved = {};
  try { saved = JSON.parse(fsSync.readFileSync(SETTINGS_FILE(), 'utf8')); } catch { /* first run */ }
  settings = merge(DEFAULTS, saved);
  if (settings.subtitles.mode === 'hand') settings.subtitles.mode = 'left'; // older setting names
  if (settings.subtitles.mode === 'voice') settings.subtitles.mode = 'cc';
  // 0.1.37: F4 turns captions on and off by default (changeable under Key binds); given once, unless F4 is already used
  if (!settings.f4Given) {
    settings.f4Given = true;
    const kb = settings.keybinds;
    if (!kb.captions && !Object.values(kb).includes('F4')) kb.captions = 'F4';
  }
  // Sleep mode starts off every time the app opens (the minutes you picked are kept)
  delete settings.sleep.keepAwake; settings.sleep.afk = false; settings.sleep.timer = 0;
  settings.chatbox.to = 'auto'; // "Selected:" is back on Automatic each launch
  settings.display.gamma = 1; // gamma starts normal too
  fixedChoices();
}
// No longer choices: the mic switch also sends to the chatbox, the chatbox shows only the translation, and the
// translator is always the free one on the CPU (Firefox's), with M2M100 (also offline, m2m.js) for languages it doesn't have.
function fixedChoices() {
  if (settings.translator.engine === 'ollama') unloadOllama(settings.translator); // give back the GPU memory it held
  settings.translator.engine = 'firefox';
  settings.chatbox.enabled = true;
  settings.chatbox.format = 'translated';
  if (!settings.sleep.afk) settings.sleep.timer = 0; // the sleep timer is part of Sleep mode: off with it
  // Windows: the game's sound (auto), one program, or everything the PC plays; never a microphone
  if (process.platform === 'win32' && !process.env.TOOLBOX_TEST) {
    const src = settings.listen.source || '';
    if (!settings.listen.gameAudio || !(src === 'auto' || src === 'loopback' || src.startsWith('exe:'))) settings.listen.source = 'auto';
    settings.listen.gameAudio = true; // moved to "the game" once (0.1.16)
  }
}
let saveTimer = null;
function saveSettings() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    await fs.mkdir(app.getPath('userData'), { recursive: true });
    await fs.writeFile(SETTINGS_FILE(), JSON.stringify(settings, null, 2));
  }, 300);
}
function setSettings(patch) {
  settings = merge(settings, patch);
  // the wrist sliders (or Palm / Watch) replace a spot you placed the wrist panel at by hand
  const sp = patch?.subtitles;
  if (sp && !('wristPose' in sp) && ['around', 'along', 'lift', 'tilt'].some(k => k in sp)) settings.subtitles.wristPose = null;
  fixedChoices();
  saveSettings();
  chatbox.configure(settings.chatbox);
  broadcast('settings', settings);
  vrm?.place();
  desktopCaptions();
  applyKeybinds();
  sleepMode?.apply();
  display?.apply();
  applyIcon();
  applySharing();
  gameAudio?.apply(settings.listen);
  vrm?.reloadInput();
  prepareFirefox();
  prepareSpeech();
  rtss.enable(settings.subtitles.rtss && settings.listen.enabled);
  return settings;
}

/* ---- API keys for the online translators: kept out of settings.json, encrypted with the OS key store ---- */
const KEYS_FILE = () => path.join(app.getPath('userData'), 'keys.bin');
let keys = {};
function loadKeys() {
  try {
    const buf = fsSync.readFileSync(KEYS_FILE());
    keys = JSON.parse(safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(buf) : buf.toString('utf8'));
  } catch { keys = {}; }
}
async function saveKeys() {
  const json = JSON.stringify(keys);
  await fs.mkdir(app.getPath('userData'), { recursive: true });
  await fs.writeFile(KEYS_FILE(), safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(json) : json);
}
// the report channel, built into private builds from build/report-webhook.txt (kept out of the source)
const BUILT_HOOK = (() => { for (const p of [process.resourcesPath && path.join(process.resourcesPath, 'report-webhook.txt'), path.join(__dirname, '..', '..', 'build', 'report-webhook.txt')]) { try { const u = p && fsSync.readFileSync(p, 'utf8').trim(); if (u) return u; } catch { /* none */ } } return ''; })();
const hookUrl = () => BUILT_HOOK;
// the invite link behind the community button (empty = no button)
const DISCORD_INVITE = 'https://discord.gg/sqBUvp8Bd9';
const keyStatus = () => ({ deepl: !!keys.deepl, google: !!keys.google, webhook: !!hookUrl() });

/* ---- windows ---- */
let win = null, engine = null, vrm = null, sleepMode = null, display = null;
const allWebContents = () => BrowserWindow.getAllWindows().map(w => w.webContents).filter(w => !w.isDestroyed());
const broadcast = (ch, data) => allWebContents().forEach(wc => wc.send(ch, data));

function createWindow() {
  win = new BrowserWindow({
    width: 1100, height: 760, minWidth: 820, minHeight: 600, backgroundColor: '#14161b', title: 'My Toolbox', show: false,
    ...(appIcon.current('toolboxes') ? { icon: appIcon.current('toolboxes') } : fsSync.existsSync(DEV_ICON) ? { icon: DEV_ICON } : {}),
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true },
  });
  if (process.env.TOOLBOX_TEST) { win.setPosition(-4000, 0); win.webContents.setAudioMuted(true); } // test runs stay off your screen
  // shown when the page has painted, or after 4 s whatever happens, so the app never runs with no window
  const reveal = why => { if (win && !win.isDestroyed() && !win.isVisible()) { if (why) log('window shown by ' + why); process.env.TOOLBOX_TEST ? win.showInactive() : win.show(); } };
  win.once('ready-to-show', () => reveal());
  setTimeout(() => reveal('timeout (the page never said it was ready)'), 4000);
  win.webContents.on('did-fail-load', (_e, code, desc) => log(`window failed to load: ${code} ${desc}`));
  win.webContents.on('render-process-gone', (_e, d) => log('window renderer gone: ' + d.reason));
  win.on('unresponsive', () => log('window not responding'));
  win.loadURL(UI_URL);
  win.on('closed', () => { win = null; app.quit(); });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
}
function createEngine() {
  engine = new BrowserWindow({ show: false, webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  engine.webContents.setAudioMuted(!!process.env.TOOLBOX_TEST); // it plays the spoken translation into the cable
  engine.loadURL('app://toolbox/engine.html');
  engine.webContents.on('render-process-gone', () => setTimeout(() => { if (!app.isQuitting) { engine.destroy(); createEngine(); } }, 1000));
}

/* ---- state shown in the UI ---- */
const state = { vr: 'starting', discordInvite: !!DISCORD_INVITE, engine: { whisper: 'loading' }, ollama: { ok: null, models: [], sizes: {} }, keys: {}, fx: {}, speechModel: {}, asr: {}, chatboxSent: 0, gameLink: [], dotnet: [], lastError: '' };
const pushState = () => { broadcast('state', state); desktopCaptions(); };

/* ---- captions on the desktop screen, for games played without SteamVR ----
   A see-through, click-through bar near the bottom of the screen, always on top of the game. */
let deskCC = null;
function desktopCaptions() {
  if (!app.isReady() || !win) return;
  const want = settings.listen.enabled && !settings.subtitles.desktopHidden && state.vr !== 'connected' && !process.env.TOOLBOX_NODESKCC && !ingame?.drawing;
  if (!want) { if (deskCC && !deskCC.isDestroyed()) deskCC.destroy(); deskCC = null; return; }
  const { screen } = require('electron');
  const zoom = { s: 0.8, m: 1, l: 1.25 }[settings.subtitles.size] || 1, area = screen.getPrimaryDisplay().workArea;
  const w = Math.min(area.width, Math.round(1100 * zoom)), h = Math.round(330 * zoom);
  const bounds = { x: area.x + Math.round((area.width - w) / 2), y: area.y + area.height - h - Math.round(area.height * 0.06), width: w, height: h };
  if (process.env.TOOLBOX_TEST) bounds.x -= 10000; // self-test: keep it off your screen
  if (deskCC && !deskCC.isDestroyed()) { deskCC.setBounds(bounds); deskCC.webContents.setZoomFactor(zoom); return; }
  deskCC = new BrowserWindow({ ...bounds, frame: false, transparent: true, resizable: false, movable: false, focusable: false,
    skipTaskbar: true, hasShadow: false, alwaysOnTop: true, show: false,
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  deskCC.setAlwaysOnTop(true, 'screen-saver');
  deskCC.setIgnoreMouseEvents(true);
  deskCC.loadURL(UI_URL.replace('index.html', 'subtitles.html') + '?desk=1');
  deskCC.webContents.once('did-finish-load', () => { if (deskCC && !deskCC.isDestroyed()) { deskCC.webContents.setZoomFactor(zoom); deskCC.showInactive(); } });
}
const feed = [];
// captions inside games through RivaTuner Statistics Server (rtss.js), when you switch it on
const rtss = new RtssCaptions(s => { state.rtss = s; pushState(); });
function addFeed(entry) {
  // in games only your language shows (the Conversation panel keeps the rest)
  if (entry.source === 'others' && (entry.translated || entry.original)) { if (entry.untranslated) rtss.gone(entry.seg); else rtss.show(entry.seg, entry.translated || entry.original, true); }
  // an entry with an id (your live chatbox message) is updated in place as it grows
  const i = entry.id != null ? feed.findIndex(e => e.id === entry.id) : -1;
  entry.at = i >= 0 ? feed[i].at : Date.now();
  if (i >= 0) feed[i] = entry; else { feed.push(entry); if (feed.length > 60) feed.shift(); }
  broadcast('feed', entry);
}
// a message goes away by itself after 3 minutes (it comes back if the problem happens again)
let errorTimer = null;
function setError(msg) {
  state.lastError = msg; pushState();
  clearTimeout(errorTimer);
  if (msg) errorTimer = setTimeout(() => { if (state.lastError === msg) { state.lastError = ''; pushState(); } }, 3 * 60 * 1000);
}

/* ---- the pipeline: your speech -> (translate) -> VRChat chatbox; others' speech -> (translate) -> subtitles ---- */
const chatbox = new Chatbox();
let mineChain = Promise.resolve(), othersChain = Promise.resolve();

ipcMain.on('engine:speechStart', (_e, source) => {
  if (source === 'mine') sleepMode?.talked(); // talking means you're here
  if (source === 'mine' && settings.mic.enabled && settings.chatbox.typing) chatbox.typing(true);
  if (source === 'mine') broadcast('talking', true);
});
const pipeline = { speechMs: null, translateMs: null };
const ema = (old, v) => (old == null ? v : old * 0.7 + v * 0.3);
ipcMain.on('engine:result', (_e, r) => {
  if (r.text && r.ms && !r.partial) pipeline.speechMs = ema(pipeline.speechMs, r.ms);
  if (r.source === 'mine') mineChain = mineChain.then(() => handleMine(r)).catch(e => setError(e.message));
  else if (r.partial) handlePartial(r).catch(() => {});
  else if (!r.text) { broadcast('caption', { seg: r.seg, gone: true }); rtss.gone(r.seg); }
  else othersChain = othersChain.then(() => handleOthers(r)).catch(e => setError(e.message));
});
async function tr(text, from, to) {
  try {
    let out; const t0 = Date.now();
    try { out = await translate(text, from, to, { engine: 'firefox', firefox: firefoxTranslate }); }
    catch (e) { // a language Firefox's translator doesn't have (or it failed): M2M100, also offline
      if (e instanceof QuotaError) throw e;
      out = await m2mTranslate(text, from, to);
    }
    if (from !== to) pipeline.translateMs = ema(pipeline.translateMs, Date.now() - t0);
    if (state.lastError.startsWith('Translation')) setError('');
    return out;
  }
  catch (e) { setError(e instanceof QuotaError ? 'Translation paused: ' + e.message : 'Translation failed: ' + e.message); return null; }
}
// Each sentence you say goes into your chatbox message as soon as it's recognised (osc.js LiveChat): the message
// grows while you talk, and once it's full (144 characters) it stays up 5 s before the next one starts. Listening
// never pauses, so what you say meanwhile goes into the next message.
const liveChat = new LiveChat(chatbox);
// games without an OSC chatbox: each thing you say is typed into the game's own chat (gamechat.js), when it's in front
// No on-screen notice when it can't type (the game wasn't in front): it's only counted for the opt-in report,
// never which window was in front instead.
const gameChatCount = { typed: 0, notTyped: 0 };
const gameChat = new GameChat(result => { if (result.startsWith('skip')) gameChatCount.notTyped++; else if (result.startsWith('typed')) gameChatCount.typed++; });
// sister mods (gamelink.js): a game with our mod gets your message straight into its chat, no key presses
const gameLink = new GameLink({ onChange: games => { state.gameLink = games; pushState(); } });
// "Selected:" where your messages go. Automatic (the default each launch): a game with our mod when its window is
// in front, otherwise VRChat's chatbox. Or a running program by its .exe: its mod if it has one, VRChat's chatbox for
// VRChat, otherwise typed into it with key presses. Returns 'vrchat', 'mod:<game>' or 'type:<exe>'.
function chatTarget() {
  const sel = String(settings.chatbox.to || 'auto');
  if (sel.startsWith('exe:')) {
    const exe = sel.slice(4), g = gameLink.byExe(exe);
    return g ? 'mod:' + g : /^vrchat\.exe$/i.test(exe) ? 'vrchat' : 'type:' + exe;
  }
  const g = gameLink.front(); return g ? 'mod:' + g : 'vrchat';
}
function typeIntoGame(message) {
  const r = gameAudio?.route, src = settings.listen.source || '';
  const game = r?.kind === 'game' ? r.exe : src.startsWith('exe:') ? src.slice(4) : '*';
  if (/^vrchat\.exe$/i.test(game) && settings.chatbox.enabled) return; // VRChat gets it through its chatbox, never typed twice
  gameChat.send(message, settings.chatbox.chatKey, game);
}
// the Conversation panel shows your chatbox messages exactly as they appear in the game (never over 144 characters)
liveChat.onShow = m => addFeed({ id: 'chat' + m.id, source: 'mine', original: m.translated ? m.orig.join(' ') : m.text, translated: m.translated ? m.text : null, ms: m.ms });
async function handleMine({ text, lang, ms }) {
  broadcast('talking', false);
  if (!settings.mic.enabled) { chatbox.typing(false); return; } // switched off: nothing of yours goes out
  if (!text) { chatbox.typing(false); return; } // a cough or noise
  // half-decoded characters (�): Whisper guessing some other language from noise, never real speech
  if (text.includes('�')) { chatbox.typing(false); return; }
  const cb = settings.chatbox;
  let translated = null;
  const spoken = settings.mic.language !== 'auto' ? settings.mic.language : lang;
  if (cb.translate) translated = await tr(text, spoken, cb.target);
  const same = !translated || translated.toLowerCase() === text.toLowerCase();
  // couldn't be translated: it goes out as you said it (the error shows in My Toolbox, never in the game)
  const message = same ? text : translated;
  const to = chatTarget();
  if (to.startsWith('mod:')) { // a game with our sister mod: straight into its chat, nothing to VRChat
    chatbox.typing(false);
    if (gameLink.send(to.slice(4), message)) {
      addFeed({ source: 'mine', original: text, translated: same ? null : translated, ms });
    }
    return;
  }
  if (to.startsWith('type:')) { // a program you picked that has no mod: typed in with key presses
    chatbox.typing(false);
    gameChat.send(message, cb.chatKey, to.slice(5));
    addFeed({ source: 'mine', original: text, translated: same ? null : translated, ms });
    return;
  }
  if (cb.typeIn && !String(cb.to).startsWith('exe:')) typeIntoGame(message);
  liveChat.add(message, { notify: cb.notify, original: text }); state.chatboxSent++; // sending clears VRChat's typing bubble
}
async function handleOthers({ text, lang, task, ms, seg, pan }) {
  const l = settings.listen;
  // said to be English but clearly Portuguese, Spanish… (the speech models got the language wrong): translated from that
  const other = l.target === 'en' && lang === 'en' && !looksEnglish(text) ? guessLatin(text) : null;
  if (other) lang = other;
  if (task === 'translate') return addFeed({ source: 'others', original: null, translated: text, ms, seg, pan, lang }); // Whisper → English
  const translated = await tr(text, lang, l.target);
  // couldn't be translated (no translator for it, or it failed): shown as heard, marked (null)
  if (translated == null && lang !== l.target) return addFeed({ source: 'others', original: text, translated: text + ' (null)', ms, seg, pan, lang, untranslated: true });
  const same = !translated || translated.toLowerCase() === text.toLowerCase();
  addFeed({ source: 'others', original: text, translated: same ? null : translated, ms, seg, pan, lang });
}
// Closed captions: what they've said so far, while they're still talking. Translated live only by the offline
// Firefox translator (fast, free); online translators would burn their quota, so those show the words as heard
// until the sentence ends.
let partialBusy = false;
async function handlePartial({ text, lang, task, seg, pan }) {
  if (!text) return;
  const target = settings.listen.target;
  // said to be English but clearly Portuguese, Spanish…: translated from that
  if (target === 'en' && lang === 'en' && task !== 'translate' && !looksEnglish(text)) lang = guessLatin(text) || lang;
  let shown = text, translated = task === 'translate' || lang === target;
  if (!translated) {
    if (partialBusy) return; // still translating the last update: skip this one rather than flash the other language
    partialBusy = true;
    try { const out = await firefoxTranslate(text, lang, target); if (out) { shown = out; translated = true; } } catch { /* the final line will try again */ }
    partialBusy = false;
  }
  if (!translated) return; // not in your language yet: nothing in the game until it is
  broadcast('caption', { seg, text: shown, pan, translated });
  rtss.show(seg, shown, false);
}

/* ---- Firefox's offline translator: models downloaded on demand, the engine runs in the engine window ---- */
let fxm = null, mtId = 1;
const mtPending = new Map();
ipcMain.on('engine:mtDone', (_e, r) => { const p = mtPending.get(r.id); if (!p) return; mtPending.delete(r.id); r.error ? p.reject(new Error(r.error)) : p.resolve(r); });
async function fxLegs(from, to) {
  const legs = await fxm.route(from, to);
  if (!legs) throw new Error(`the Firefox translator doesn't have ${from}→${to} yet`);
  const out = [];
  for (const [a, b] of legs) out.push({ from: a, to: b, files: await fxm.ensure(a, b) });
  return out;
}
async function firefoxTranslate(text, from, to) {
  if (!from) throw new Error('couldn’t tell which language that was');
  const legs = await fxLegs(from, to);
  if (!legs.length) return text;
  const id = mtId++;
  const r = await new Promise((resolve, reject) => {
    mtPending.set(id, { resolve, reject });
    engine.webContents.send('mt:run', { id, text, legs });
    setTimeout(() => { if (mtPending.delete(id)) reject(new Error('the Firefox translator took too long')); }, 60000);
  });
  return r.text;
}
/* ---- M2M100: the offline translator for languages Firefox's doesn't have (m2m.js; runs in the engine window) ---- */
let m2mModel = null, m2mId = 1;
const m2mPending = new Map();
ipcMain.on('engine:m2mDone', (_e, r) => { const p = m2mPending.get(r.id); if (!p) return; m2mPending.delete(r.id); r.error ? p.reject(new Error(r.error)) : p.resolve(r); });
async function m2mTranslate(text, from, to) {
  if (!from) throw new Error('couldn’t tell which language that was');
  if (!m2m.supports(from, to)) throw new Error(`there's no offline translator for ${from}→${to}`);
  if (!m2mModel.ready()) {
    m2mModel.ensure().catch(e => setError('Translator download failed: ' + e.message));
    throw new Error('the translator for more languages is still downloading (~640 MB, once)');
  }
  const id = m2mId++;
  const r = await new Promise((resolve, reject) => {
    m2mPending.set(id, { resolve, reject });
    engine.webContents.send('m2m:run', { id, text, from: m2m.code(from), to: m2m.code(to) });
    setTimeout(() => { if (m2mPending.delete(id)) reject(new Error('the translator took too long')); }, 90000);
  });
  return r.text;
}
// fetch the languages you're likely to need before you speak, so the first sentence isn't slow
async function prepareFirefox() {
  if (!fxm) return;
  const jobs = [];
  if (settings.chatbox.translate) jobs.push([settings.mic.language === 'auto' ? 'en' : settings.mic.language, settings.chatbox.target]);
  if (settings.listen.enabled && settings.listen.target !== 'en') jobs.push(['en', settings.listen.target]);
  for (const [a, b] of jobs) {
    try { await fxLegs(a, b); } catch { if (m2m.supports(a, b)) m2mModel?.ensure().catch(() => {}); } // Firefox's doesn't have it: M2M100 does
  }
  state.fx = { ...state.fx, progress: null }; pushState();
}

/* ---- "More accurate" speech: Whisper small, downloaded the first time it's picked ---- */
let speechModels = null;
function speechState() { state.speechModel = { ...state.speechModel, ...speechModels.status() }; pushState(); }
async function prepareSpeech() {
  if (!speechModels) return;
  speechState();
  // the CPU speech models for the languages we know we'll hear: yours, and English (most games and players)
  if (asr && settings.performance.models !== 'whisper' && (settings.mic.enabled || settings.listen.enabled))
    asr.prefetch([settings.mic.language !== 'auto' ? settings.mic.language : 'en', 'en']);
  if (settings.performance.accuracy !== 'accurate') return;
  try { await speechModels.ensure(settings.performance.speech === 'cpu' ? 'cpu' : 'gpu'); }
  catch (e) { setError(e.message); }
  state.speechModel.progress = null; speechState();
}

/* ---- "Best for each language" speech recognition: CPU models in their own process (asr.js) ---- */
let asr = null;
ipcMain.handle('asr:run', async (_e, job) => {
  if (!asr) return { fallback: true, lang: null };
  if (job.detectOnly) { // "Whisper only": just name the language for Whisper, if the detector is here
    if (job.language || !asr.ready('lid')) return { fallback: true, lang: job.language || null };
    return { fallback: true, lang: (await asr.call('lid', job.audio)).lang };
  }
  return asr.recognize(job);
});

/* ---- IPC ---- */
ipcMain.handle('settings:get', () => settings);
ipcMain.handle('settings:set', (_e, patch) => setSettings(patch));
ipcMain.handle('state:get', () => ({ state, feed, languages: LANGUAGES, engines: ENGINES, version: app.getVersion(), platform: process.platform }));
ipcMain.handle('translator:set-key', async (_e, { engine: which, key }) => {
  if (!['deepl', 'google'].includes(which)) return keyStatus();
  if (key) keys[which] = String(key).trim(); else delete keys[which];
  await saveKeys();
  state.keys = keyStatus(); pushState();
  return state.keys;
});
ipcMain.on('engine:status', (_e, s) => { state.engine = s; pushState(); });
ipcMain.on('engine:levels', (_e, l) => broadcast('levels', l));
ipcMain.handle('ollama:refresh', async () => { state.ollama = await listModels(settings.translator.url); pushState(); return state.ollama; });
ipcMain.handle('chatbox:test', () => { chatbox.configure(settings.chatbox); chatbox.say('My Toolbox is connected ✓', false); return true; });
ipcMain.handle('subtitles:place-here', () => vrm.placeHere());
ipcMain.handle('feed:clear', () => { feed.length = 0; rtss.clear(); broadcast('feed', null); return true; });

/* ---- hearing only the game (Windows): see gameaudio.js ---- */
let gameAudio = null;
ipcMain.handle('vrbinds:info', () => {
  const { CONTROLLERS, PRESSES, ACTIONS, buttonLabel } = require('./vrinput');
  return { actions: ACTIONS, presses: PRESSES, controllers: Object.fromEntries(Object.entries(CONTROLLERS).map(([k, c]) => [k, { name: c.name, buttons: c.buttons.map(b => ({ v: b, l: buttonLabel(b) })) }])) };
});
/* ---- fullscreen optimizations for the game being heard (fso.js) ---- */
const fso = require('./fso');
let fsoPid = 0;
async function fsoCheck(force) {
  const r = gameAudio?.route;
  if (r?.kind !== 'game') { if (state.fso) { state.fso = null; pushState(); } fsoPid = 0; return; }
  if (r.pid === fsoPid && !force) return;
  fsoPid = r.pid;
  const info = require('./anticheat').exePath(r.pid);
  const st = info ? await fso.check(info.path) : null;
  state.fso = st ? { ...st, exe: info.path, name: r.exe } : null; pushState();
}
setInterval(() => fsoCheck(false).catch(() => {}), 3000);
ipcMain.handle('fso:fix', async () => {
  if (!state.fso?.exe) return { ok: false };
  await fso.fix(state.fso.exe); await fsoCheck(true);
  return { ok: true };
});
ipcMain.handle('listen:borderless', async () => {
  const r = gameAudio?.route;
  if (r?.kind !== 'game') return { ok: false, error: 'No game is being heard right now' };
  return gameAudio.borderless(r.pid);
});
// a game in exclusive fullscreen hides every other window, the caption bar too: tell the user
let shell32 = null;
function exclusiveFullscreen() {
  if (process.platform !== 'win32') return false;
  try {
    if (!shell32) { const koffi = require('koffi'); shell32 = koffi.load('shell32.dll').func('long SHQueryUserNotificationState(_Out_ int *state)'); }
    const st = [0]; return shell32(st) === 0 && st[0] === 3; // QUNS_RUNNING_D3D_FULL_SCREEN
  } catch { return false; }
}
setInterval(() => {
  const ex = !!(settings.listen?.enabled && state.vr !== 'connected' && exclusiveFullscreen());
  if (ex !== !!state.exclusiveFullscreen) { state.exclusiveFullscreen = ex; pushState(); }
}, 2000);
ipcMain.handle('listen:programs', async () => {
  if (!gameAudio) return [];
  const ours = new Set(app.getAppMetrics().map(m => m.pid)), seen = new Map();
  const [wins, sessions] = await Promise.all([gameAudio.listWindows(), gameAudio.listSessions()]);
  const sound = new Set(sessions.filter(s => s.flow === 'play').map(s => s.exe.toLowerCase()));
  // like OBS: [program.exe]: window title, one per program (My Toolbox records the whole program)
  for (const w of wins) if (!ours.has(w.pid) && !/^(explorer|taskmgr|textinputhost|applicationframehost|systemsettings|shellexperiencehost|startmenuexperiencehost|searchhost|lockapp|my toolbox|electron).exe$/i.test(w.exe) && !seen.has(w.exe.toLowerCase()))
    seen.set(w.exe.toLowerCase(), { exe: w.exe, title: w.title, sound: sound.has(w.exe.toLowerCase()) });
  for (const x of sessions) if (x.flow === 'play' && !ours.has(x.pid) && !/^(my toolbox|electron|shellexperiencehost|explorer).exe$/i.test(x.exe) && !seen.has(x.exe.toLowerCase())) seen.set(x.exe.toLowerCase(), { exe: x.exe, title: '', sound: true });
  return [...seen.values()];
});

/* ---- captions inside the game (ingame.js): check for anti-cheat, ask you, remember, then load ---- */
let ingame = null, ingameTestGame = null;
function ingameTick() {
  if (!ingame) return;
  const r = gameAudio?.route, game = ingameTestGame || (r?.kind === 'game' ? { pid: r.pid, exe: r.exe } : null);
  ingame.update(settings.listen.enabled ? game : null, { vrConnected: state.vr === 'connected' }).catch(() => {});
}
ipcMain.handle('ingame:answer', (_e, yes) => ingame?.answer(!!yes));
ipcMain.handle('ingame:forget', (_e, key) => {
  if (settings.ingame?.games?.[key]) { delete settings.ingame.games[key]; saveSettings(); broadcast('settings', settings); }
  if (ingame?.state.key === key) { ingame.stop(); ingame.pid = 0; ingameTick(); }
  return true;
});

/* ---- key binds: system-wide shortcuts, so they work while the game has focus ---- */
// Mic, listening and captions each have three binds: toggle ('mic'), turn on ('mic:on') and turn off ('mic:off')
const setMic = on => { setSettings({ mic: { enabled: on } }); notice(on ? '🎙 Mic on' : '🎙 Mic off'); };
const setListen = on => { setSettings({ listen: { enabled: on } }); notice(on ? '👂 Listening' : '👂 Not listening'); };
const captionsOn = () => (state.vr !== 'connected' ? !settings.subtitles.desktopHidden : settings.subtitles.mode !== 'off');
function setCaptions(on) {
  if (on === captionsOn()) { notice(on ? '💬 Captions on' : '💬 Captions off'); return; }
  if (state.vr !== 'connected') setSettings({ subtitles: { desktopHidden: !on } });
  else setSettings({ subtitles: on ? { mode: settings.subtitles.lastMode || 'view' } : { mode: 'off', lastMode: settings.subtitles.mode } });
  notice(on ? '💬 Captions on' : '💬 Captions off');
}
const KEY_ACTIONS = {
  mic: () => setMic(!settings.mic.enabled), 'mic:on': () => setMic(true), 'mic:off': () => setMic(false),
  listen: () => setListen(!settings.listen.enabled), 'listen:on': () => setListen(true), 'listen:off': () => setListen(false),
  captions: () => setCaptions(!captionsOn()), 'captions:on': () => setCaptions(true), 'captions:off': () => setCaptions(false),
  clear: () => { feed.length = 0; broadcast('feed', null); },
  window: () => { if (!win) return; if (win.isVisible() && win.isFocused()) win.minimize(); else { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } },
};
let boundKeys = '';
function applyKeybinds() {
  const kb = settings.keybinds || {}, sig = JSON.stringify(kb);
  if (sig === boundKeys || !app.isReady()) return;
  boundKeys = sig;
  globalShortcut.unregisterAll();
  const failed = {};
  for (const [action, acc] of Object.entries(kb)) {
    if (!acc || !KEY_ACTIONS[action]) continue;
    let ok = false;
    try { ok = globalShortcut.register(acc, KEY_ACTIONS[action]); } catch { ok = false; }
    if (!ok) failed[action] = true;
  }
  state.keybindFailed = failed; pushState();
}
const notice = text => broadcast('notice', text);

/* ---- app icon: Toolboxes is My Toolbox's one icon (taskbar, window, SteamVR dashboard, shortcuts) ---- */
let iconShown = null;
function applyIcon(force) {
  const id = 'toolboxes'; appIcon.clearOld();
  if (id === iconShown && !force) return;
  iconShown = id;
  appIcon.apply(id, { setThumb: p => vrm?.setThumb(p), shortcutsAre: settings.appearance.shortcuts,
    onShortcuts: done => setSettings({ appearance: { shortcuts: done } }) });
}
// built-in BepInEx: the sister mod for Unity games (modinstall.js)
// .NET games: yes adds BepInEx and the mod to the game and copies the Steam launch option; no remembers it
ipcMain.handle('dotnet:answer', (_e, { dir, yes }) => {
  const g = (state.dotnet || []).find(x => x.dir === dir); if (!g) return { error: 'That game isn’t there anymore.' };
  if (!yes) { setSettings({ chatbox: { dotnet: { [dir]: 'no' } } }); state.dotnet = state.dotnet.map(x => x.dir === dir ? { ...x, answer: 'no' } : x); pushState(); return { ok: true }; }
  try {
    const option = gameMods.setupDotnet(g);
    clipboard.writeText(option);
    setSettings({ chatbox: { dotnet: { [dir]: 'yes' } } });
    state.dotnet = state.dotnet.map(x => x.dir === dir ? { ...x, answer: 'yes' } : x); pushState();
    return { ok: true };
  } catch (e) { return { error: /EBUSY|EPERM|in use/i.test(String(e.message)) ? 'Close ' + g.name + ' first, then try again.' : String(e.message) }; }
});
ipcMain.handle('dotnet:copy', (_e, dir) => { const g = (state.dotnet || []).find(x => x.dir === dir); if (g) clipboard.writeText(g.option); return !!g; });
ipcMain.handle('dotnet:forget', (_e, dir) => { const d = { ...(settings.chatbox.dotnet || {}) }; delete d[dir]; settings.chatbox.dotnet = d; setSettings({}); state.dotnet = (state.dotnet || []).map(x => x.dir === dir ? { ...x, answer: null } : x); pushState(); return true; });

/* ---- stats + opt-in performance reports (never any conversation text) ---- */
let stats = null, shareTimer = null;
ipcMain.handle('stats:watch', (_e, on) => { stats.want('page', !!on); return stats.history; });
function report() {
  const h = stats.history, num = v => (typeof v === 'number' && isFinite(v) ? v : null);
  // only what helps make My Toolbox better: no times of day, no names, no paths. avg + peak of each number.
  const agg = pick => { const v = h.map(pick).map(num).filter(x => x != null);
    return v.length ? { avg: +(v.reduce((a, b) => a + b, 0) / v.length).toFixed(1), max: +Math.max(...v).toFixed(1) } : null; };
  // the program it ran next to, by its .exe — only ones in a game library or SteamVR's app (stats.js), never others
  const exes = {}; h.forEach(x => { if (x.game) { const e = x.game.name + '.exe'; exes[e] = (exes[e] || 0) + 1; } });
  const probs = {}; h.forEach(x => x.problems.forEach(p => { probs[p.id] = (probs[p.id] || 0) + 1; }));
  const last = h[h.length - 1];
  return {
    version: app.getVersion(), minutes: h.length > 1 ? Math.round((last.t - h[0].t) / 60000) : 0,
    system: { os: `windows ${os.release()}`, cpu: os.cpus()[0]?.model?.trim(), ramGB: Math.round(os.totalmem() / 1e9),
      gpu: last?.pc.gpuName || null, vramGB: last?.pc.vramTotal ? Math.round(last.pc.vramTotal / 1e9) : null, vr: state.vr === 'connected' },
    settings: { speech: settings.performance.speech, accuracy: settings.performance.accuracy, speechDevice: state.engine.device,
      subtitles: settings.subtitles.mode, listening: settings.listen.enabled, mic: settings.mic.enabled, translateChatbox: settings.chatbox.translate },
    pc: { gpuPct: agg(x => x.pc.gpu), cpuPct: agg(x => x.pc.cpu), vramUsedGB: agg(x => x.pc.vramUsed / 1e9) },
    exe: Object.keys(exes).length ? { names: exes, gpuPct: agg(x => x.game?.gpu), vramGB: agg(x => x.game?.vram / 1e9) } : null,
    vr: last?.vr ? { fps: agg(x => x.vr?.fps), hz: last.vr.hz ?? null, reprojectedPct: agg(x => x.vr?.reprojectedPct), droppedPerSec: agg(x => x.vr?.droppedPerSec) } : null,
    app: { cpuPct: agg(x => x.app.cpu), ramMB: agg(x => x.app.ram / 1048576), gpuPct: agg(x => x.app.gpu), vramMB: agg(x => x.app.vram / 1048576), speechMs: agg(x => x.app.speechMs), translateMs: agg(x => x.app.translateMs) },
    problems: probs,
    typeIntoGame: settings.chatbox.typeIn ? { ...gameChatCount } : null, // how often typing into a game's chat worked
    // file paths hold your Windows user name: never sent
    lastError: state.lastError ? state.lastError.replace(/[a-z]:\\[^\s'"]*/gi, '<path>').replace(/\\\\[^\s'"]+/g, '<path>').slice(0, 300) : '',
  };
}
const WEBHOOK_RE = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+$/;
async function sendReport() {
  if (!hookUrl()) throw new Error('Reports aren’t set up in this version');
  if (!stats.history.length) throw new Error('No stats yet: leave the Stats page open for a few seconds');
  const r = report(), form = new FormData();
  const line = `My Toolbox ${r.version} · ${r.system.gpu || 'GPU ?'} · exe: ${r.exe ? Object.keys(r.exe.names).join(', ') : 'none'} · GPU avg ${r.pc.gpuPct?.avg ?? '?'}%` +
    (r.vr?.fps ? ` · VR ${r.vr.fps.avg} fps` : '') + (Object.keys(r.problems).length ? ` · problems: ${Object.keys(r.problems).join(', ')}` : '');
  form.append('payload_json', JSON.stringify({ username: 'My Toolbox reports', content: line.slice(0, 1900), allowed_mentions: { parse: [] } }));
  form.append('files[0]', new Blob([JSON.stringify(r, null, 2)], { type: 'application/json' }), 'report.json');
  const res = await fetch(hookUrl(), { method: 'POST', body: form, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error('Discord answered ' + res.status);
  state.reportSent = Date.now(); pushState();
}
function applySharing() {
  if (!stats) return;
  const on = !!(settings.stats?.share && hookUrl());
  stats.want('reports', on);
  if (on && !shareTimer) shareTimer = setInterval(() => sendReport().catch(e => setError('Performance report: ' + e.message)), 30 * 60 * 1000);
  if (!on && shareTimer) { clearInterval(shareTimer); shareTimer = null; }
}
ipcMain.handle('stats:report', () => report());
ipcMain.handle('stats:send', async () => { try { await sendReport(); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; } });
ipcMain.handle('stats:save', async () => {
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), `my-toolbox-report-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.json`), filters: [{ name: 'JSON', extensions: ['json'] }] });
  if (r.canceled || !r.filePath) return { ok: false };
  await fs.writeFile(r.filePath, JSON.stringify(report(), null, 2));
  return { ok: true, path: r.filePath };
});
// open-source licences: resources/licenses when installed, build/licenses when run from source
ipcMain.handle('licenses:open', () => {
  const f = [process.resourcesPath && path.join(process.resourcesPath, 'licenses'), path.join(__dirname, '..', '..', 'build', 'licenses')]
    .map(d => d && path.join(d, 'THIRD-PARTY-NOTICES.txt')).find(p => p && fsSync.existsSync(p));
  return f ? shell.openPath(f) : 'missing';
});
ipcMain.handle('discord:open', () => { if (/^https:\/\/(discord\.gg|discord\.com\/invite)\//.test(DISCORD_INVITE)) shell.openExternal(DISCORD_INVITE); });

/* ---- updates (Windows installer, same scheme as the Anvil apps) ----
   Source: the folder the installer ran from (update-source.txt, written by the installer) holding latest.yml. */
const newer = (a, b) => { const pa = a.split('.').map(Number), pb = b.split('.').map(Number); for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); } return false; };
const readText = buf => (buf[0] === 0xff && buf[1] === 0xfe ? buf.toString('utf16le', 2) : buf.toString('utf8')).replace(/^﻿/, '').trim();
function log(msg) { fs.appendFile(path.join(app.getPath('userData'), 'toolbox.log'), `${new Date().toISOString()} v${app.getVersion()} ${msg}\n`).catch(() => {}); }
async function findUpdate() {
  const current = app.getVersion();
  let src = null;
  try { src = readText(await fs.readFile(path.join(app.getPath('userData'), 'update-source.txt'))) || null; } catch { /* not installed */ }
  if (!src) return { current, available: false, reason: 'no-source', packaged: app.isPackaged };
  try {
    const yml = await fs.readFile(path.join(src, 'latest.yml'), 'utf8');
    const latest = (yml.match(/^version:\s*(.+)$/m) || [])[1]?.trim();
    const file = (yml.match(/^path:\s*(.+)$/m) || [])[1]?.trim();
    const sha512 = (yml.match(/^sha512:\s*(.+)$/m) || [])[1]?.trim();
    if (!latest || !file) return { current, available: false, reason: 'unreadable' };
    return { current, latest, available: newer(latest, current), installer: path.join(src, file), sha512, packaged: app.isPackaged };
  } catch { return { current, available: false, reason: 'unreachable' }; }
}
async function runInstaller(u) {
  if (!app.isPackaged) throw new Error('Updating works in the installed app (this is the development copy)');
  const data = await fs.readFile(u.installer);
  if (u.sha512 && crypto.createHash('sha512').update(data).digest('base64') !== u.sha512) throw new Error('The installer doesn’t match its checksum; rebuild it and try again');
  const script = path.join(require('os').tmpdir(), 'my-toolbox-update.cmd');
  await fs.writeFile(script, ['@echo off', 'ping -n 3 127.0.0.1 >nul', `start "" /wait "${u.installer}" /S`,
    `if errorlevel 1 start "" /wait "${u.installer}"`, `start "" "${process.execPath}"`].join('\r\n'));
  log(`installing ${u.latest} from ${u.installer}`);
  require('child_process').spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/c', script], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  setTimeout(() => app.quit(), 300);
  return u.latest;
}
ipcMain.handle('update:check', () => findUpdate());
ipcMain.handle('update:install', async () => {
  const u = await findUpdate();
  if (!u.available) throw new Error('No newer version found');
  return runInstaller(u);
});
let lastUpdate = null;
async function backgroundUpdateCheck() {
  const u = await findUpdate().catch(() => null);
  const latest = u?.available ? u.latest : null;
  if (latest !== lastUpdate) { lastUpdate = latest; broadcast('update', u); }
}

/* ---- start ---- */
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } }); // opening it again brings the window back
app.on('will-quit', () => globalShortcut.unregisterAll());
// BepInEx in your games only runs while My Toolbox is open: switched off when it quits or Windows signs out / shuts down
const gameModsOff = () => { try { gameMods.setActive(false); } catch { /* ignore */ } };
app.on('session-end', gameModsOff);
app.on('before-quit', () => { gameModsOff(); app.isQuitting = true; rtss.enable(false); asr?.stop(); stats?.stop(); gameAudio?.stop(); gameChat.stop(); gameLink.stop(); sleepMode?.stop(); if (display) { display.restore(); try { fsSync.writeFileSync(SETTINGS_FILE(), JSON.stringify(settings, null, 2)); } catch { /* ignore */ } } ingame?.stop(); vrm?.stop(); });
app.whenReady().then(() => {
  gameLink.start();
  // built-in BepInEx: supported games, their mod-manager profiles, and every other Unity game get the mod by
  // themselves (modinstall.js)
  const ensureMods = () => {
    try {
      const answers = settings.chatbox.dotnet || {};
      gameMods.setDotnetYes(Object.keys(answers).filter(d => answers[d] === 'yes'));
      const added = gameMods.ensure();
      // .NET games (like Terraria): asked about one by one (chat section), since Steam needs a launch option for them
      const dn = gameMods.dotnetGames().map(g => ({ ...g, answer: answers[g.dir] || null, option: gameMods.launchOption(g) }));
      if (JSON.stringify(dn) !== JSON.stringify(state.dotnet)) { state.dotnet = dn; pushState(); }
      if (added.length) notice('🔗 Chat link added to ' + (added.length > 3 ? added.length + ' Unity games' : added.join(', ')) + ': what you say goes into their chat while you keep moving.');
    } catch { /* ignore */ }
  };
  try { gameMods.setActive(true); } catch { /* ignore */ } setTimeout(ensureMods, 5000); setInterval(ensureMods, 120000);
  loadSettings();
  loadKeys(); state.keys = keyStatus();
  fxm = new FirefoxModels(path.join(app.getPath('userData'), 'firefox-models'), (pair, f) => { state.fx = { pair, progress: f < 1 ? f : null }; pushState(); });
  m2mModel = new m2m.M2M(path.join(app.getPath('userData'), 'mt-models'), f => { state.fx = { pair: 'more languages', progress: f < 1 ? f : null }; pushState(); });
  asr = new Asr(path.join(app.getPath('userData'), 'speech-models'), () => { state.asr = asr.status(); pushState(); });
  state.asr = asr.status();
  speechModels = new SpeechModels(path.join(app.getPath('userData'), 'speech-models'), f => { state.speechModel = { ...state.speechModel, progress: f < 1 ? f : null }; pushState(); });
  // "Speak my translation" was removed (0.1.71): its downloaded voices go too
  fsSync.rm(path.join(app.getPath('userData'), 'voices'), { recursive: true, force: true }, () => {});
  chatbox.configure(settings.chatbox);
  rtss.enable(settings.subtitles.rtss && settings.listen.enabled);
  protocol.handle('app', async req => {
    const rel = decodeURIComponent(new URL(req.url).pathname);
    const p = path.normalize(path.join(RENDERER, rel));
    let file = p;
    if (rel.startsWith('/fxmodels/')) { // downloaded Firefox translator models
      const parts = rel.split('/').filter(Boolean); // fxmodels, pair, file
      file = path.join(app.getPath('userData'), 'firefox-models', path.basename(parts[1] || ''), path.basename(parts[2] || ''));
    } else if (rel.startsWith('/models/whisper-small/')) { // downloaded "More accurate" speech model
      const dir = path.join(app.getPath('userData'), 'speech-models', 'whisper-small');
      file = path.normalize(path.join(dir, rel.slice('/models/whisper-small/'.length)));
      if (!file.startsWith(dir)) return new Response('Not found', { status: 404 });
    } else if (rel.startsWith('/models/' + m2m.NAME + '/')) { // the downloaded M2M100 translator
      const dir = path.join(app.getPath('userData'), 'mt-models', m2m.NAME);
      file = path.normalize(path.join(dir, rel.slice(('/models/' + m2m.NAME + '/').length)));
      if (!file.startsWith(dir)) return new Response('Not found', { status: 404 });
    } else if (!p.startsWith(RENDERER)) return new Response('Not found', { status: 404 });
    const res = await net.fetch(pathToFileURL(file).toString());
    const headers = new Headers(res.headers);
    headers.set('cache-control', 'no-store');
    // cross-origin isolation lets the CPU fallback of Whisper use several threads
    headers.set('cross-origin-opener-policy', 'same-origin');
    headers.set('cross-origin-embedder-policy', 'require-corp');
    return new Response(res.body, { status: res.status, headers });
  });
  const ours = url => (url || '').startsWith('app://toolbox');
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(perm === 'media' && ours(wc.getURL())));
  session.defaultSession.setPermissionCheckHandler((wc, perm) => perm === 'media' && ours(wc?.getURL()));
  // "Desktop audio": what you hear (VRChat included), captured without any video.
  session.defaultSession.setDisplayMediaRequestHandler((_req, cb) => {
    desktopCapturer.getSources({ types: ['screen'] }).then(s => cb({ video: s[0], audio: 'loopback' })).catch(() => cb({}));
  }, { useSystemPicker: false });

  Menu.setApplicationMenu(null);
  createWindow();
  createEngine();
  vrm = new VRManager({ notice: t => notice(t), preload: PRELOAD, url: UI_URL, getSettings: () => settings, setSettings, onStatus: s => { state.vr = s; pushState(); if (s === 'connected') display?.apply(); },
    inputDir: path.join(app.getPath('userData'), 'vrinput'), onAction: a => KEY_ACTIONS[a]?.(),
    onController: t => { state.vrController = t; if (settings.vrbinds.detected !== t) setSettings({ vrbinds: { detected: t } }); else pushState(); } });
  state.vr = vrm.status;
  applyIcon(); // the dashboard thumbnail and the window
  sleepMode = new SleepMode({ getSettings: () => settings, notice: t => notice(t), onState: s => { state.sleep = s; broadcast('state', state); },
    onSlept: () => setSettings({ sleep: { afk: false, timer: 0 } }), // it put the PC to sleep: switch itself back off
    getPose: () => { try { if (state.vr !== 'connected') return null; const m = vrm.vr.pose(0); return m ? [m[3], m[7], m[11]] : null; } catch { return null; } },
    helper: () => [process.resourcesPath && path.join(process.resourcesPath, 'proccap', 'proccap.exe'), path.join(__dirname, '..', '..', 'vendor', 'proccap', 'proccap.exe')].filter(Boolean).find(p => fsSync.existsSync(p)) });
  sleepMode.apply();
  display = new Display({ getSettings: () => settings, setSettings, getVR: () => vrm?.vr, helper: () => sleepMode.helper() });
  display.apply(); // puts back headset colours a crash left dim
  stats = new Stats({ ourPids: () => app.getAppMetrics().map(m => m.pid), getVR: () => vrm?.vr,
    getPipeline: () => { const m = app.getAppMetrics(), cores = os.cpus().length;
      return { cpu: m.reduce((a, x) => a + (x.cpu?.percentCPUUsage || 0), 0) / cores, ram: m.reduce((a, x) => a + x.memory.workingSetSize * 1024, 0), ...pipeline }; },
    onSample: s => broadcast('stats', s) });
  applyKeybinds();
  applySharing();
  gameAudio = new GameAudio({ ourPids: () => app.getAppMetrics().map(m => m.pid),
    focusPid: () => { try { return vrm?.vr?.comp ? vrm.vr.comp.GetCurrentSceneFocusProcess() : 0; } catch { return 0; } },
    onPcm: b => { if (engine && !engine.isDestroyed()) engine.webContents.send('others:pcm', b); },
    onRoute: r => { state.listenRoute = r; pushState(); } });
  const src = settings.listen.source || '';
  if (process.platform === 'win32' && (src === 'auto' || src.startsWith('exe:') || src === 'loopback')) gameAudio.apply(settings.listen);
  else state.listenRoute = { kind: 'device' };
  ingame = new InGame({ preload: PRELOAD, url: UI_URL, getSettings: () => settings, setSettings,
    onState: st => { state.ingame = st; pushState(); desktopCaptions(); if (st.status === 'ask') { notice('💬 My Toolbox has a question for you (in its window)'); win?.flashFrame(true); } } });
  setInterval(ingameTick, 3000);
  if (!process.env.TOOLBOX_NOVR) vrm.start(); // test runs can leave a running SteamVR alone
  prepareFirefox();
  prepareSpeech();
  desktopCaptions();
  win.webContents.once('did-finish-load', () => setTimeout(backgroundUpdateCheck, 2500));
  setInterval(backgroundUpdateCheck, 5 * 60 * 1000);
  win.on('focus', backgroundUpdateCheck);
  if (process.env.TOOLBOX_TEST) {
    require('./selftest')({ app, ipcMain, cfgPath: process.env.TOOLBOX_TEST, getWin: () => win, getEngine: () => engine,
      setSettings, getState: () => state, getFeed: () => feed, getVR: () => vrm,
      getIngame: () => ingame, translators: { tr, firefox: firefoxTranslate, m2m: m2mTranslate, m2mModel: () => m2mModel }, setIngameTestGame: g => { ingameTestGame = g; ingameTick(); } });
  }
});
app.on('window-all-closed', () => app.quit());
