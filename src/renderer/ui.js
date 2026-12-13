// Control panel: the desktop window and the SteamVR dashboard panel (?vr=1) both run this page.
const tb = window.toolbox;
const VR = new URLSearchParams(location.search).has('vr');
document.body.classList.toggle('vr', VR);

let settings = await tb.getSettings();
const init = await tb.getState();
let state = init.state;
const LANGS = init.languages;

const get = (obj, key) => key.split('.').reduce((o, k) => o?.[k], obj);
const patchFor = (key, value) => key.split('.').reduceRight((v, k) => ({ [k]: v }), value);
const set = (key, value) => tb.setSettings(patchFor(key, value)).then(s => { settings = s; render(); });

/* ---- option lists for the pickers ---- */
const lists = {
  langs: () => LANGS.map(([v, l]) => ({ v, l })),
  chatKeys: () => [{ v: 'T', l: 'T' }, { v: 'Enter', l: 'Enter' }, { v: 'Y', l: 'Y' }, { v: '/', l: '/' }],
  langsAuto: () => [{ v: 'auto', l: 'Detect automatically' }, ...lists.langs()],
  modes: () => [{ v: 'view', l: 'In my view (VR)' }, { v: 'left', l: 'On my left wrist (VR)' }, { v: 'right', l: 'On my right wrist (VR)' }, { v: 'pinned', l: 'Pinned in place (VR)' }, { v: 'cc', l: 'Closed captions (VR)' }, { v: 'off', l: 'Off' }],
  // where your messages go: Automatic, VRChat's chatbox, or a game connected through our sister mod
  // where your messages go: Automatic, or any running program by its .exe
  chatTargets: () => {
    const cur = String(settings.chatbox.to || 'auto');
    return [{ v: 'auto', l: 'Automatic' },
      ...programs.filter(p => p.exe).map(p => ({ v: 'exe:' + p.exe, l: `[${p.exe}]` + (p.title ? `: ${p.title}` : '') })),
      ...(cur.startsWith('exe:') && !programs.some(p => 'exe:' + p.exe === cur) ? [{ v: cur, l: `[${cur.slice(4)}] (not running)` }] : [])];
  },
  sizes: () => [{ v: 's', l: 'Small' }, { v: 'm', l: 'Medium' }, { v: 'l', l: 'Large' }],
  mics: () => [{ v: 'default', l: 'System default' }, ...(state.engine.devices || []).filter(d => d.id !== 'default' && d.id !== 'communications').map(d => ({ v: d.id, l: d.label }))],
  sources: () => init.platform === 'win32' ? [
    { v: 'auto', l: 'Automatic' },
    { v: 'loopback', l: 'Everything' },
    // like OBS's list: [program.exe]: window title
    ...programs.filter(p => p.exe).map(p => ({ v: 'exe:' + p.exe, l: `[${p.exe}]` + (p.title ? `: ${p.title}` : '') })),
    ...(String(settings.listen.source).startsWith('exe:') && !programs.some(p => 'exe:' + p.exe === settings.listen.source)
      ? [{ v: settings.listen.source, l: `[${settings.listen.source.slice(4)}]` }] : []),
  ] : [
    // other people are in what your PC plays, never in a microphone: on Linux that's a 'Monitor of …' device
    ...(init.platform === 'win32' ? [] : (state.engine.devices || []).filter(d => /monitor/i.test(d.label)).map(d => ({ v: d.id, l: d.label }))),
  ],
  models: () => [{ v: 'best', l: 'Best for each language (CPU, no video memory)' }, { v: 'whisper', l: 'Whisper only' }],
  accuracy: () => [{ v: 'fast', l: 'Fast (Whisper base)' }, { v: 'accurate', l: 'More accurate, a bit slower (Whisper small)' }],
  speech: () => [{ v: 'gpu', l: 'GPU · fast' }, { v: 'cpu', l: 'CPU · no VRAM, ~3 s slower' }],
};

// programs playing sound right now, for "Hear others from" (Windows)
let programs = [];
async function refreshPrograms() { try { programs = await tb.listenPrograms(); } catch { programs = []; } }

/* ---- video memory estimate (measured on a GTX 1080) ---- */
const SMALL_GPU_VRAM = 1.05e9; // measured: about 1.0 GB
const gb = b => (b / 1e9).toFixed(1) + ' GB';
function vramEstimate() {
  const small = settings.performance.accuracy === 'accurate';
  // with the CPU models, Whisper only takes video memory while it's loaded for a language they don't cover
  const whisperOn = settings.performance.models === 'whisper' || state.engine.whisper === 'ready' || state.engine.whisper === 'loading';
  const speech = !whisperOn || settings.performance.speech === 'cpu' ? 0 : small ? SMALL_GPU_VRAM : 0.8e9;
  return { speech, total: speech };
}

/* ---- captions through RivaTuner Statistics Server ---- */
const RTSS_URL = 'https://www.guru3d.com/download/rtss-rivatuner-statistics-server-download/';
function renderRtss() {
  const row = document.getElementById('rtss-row'), el = document.getElementById('rtss-hint');
  row.hidden = el.hidden = init.platform !== 'win32';
  const on = settings.subtitles.rtss, st = state.rtss || 'off';
  const link = () => { const a = document.createElement('a'); a.href = RTSS_URL; a.target = '_blank'; a.textContent = 'RivaTuner Statistics Server'; return a; };
  // shown when you hover over the switch; only "RivaTuner isn't running" stays on screen, for its download link
  el.hidden = true;
  const say = (...parts) => { row.dataset.tip = parts.map(p => typeof p === 'string' ? p : p.textContent).join(''); };
  if (!on) return say('For older games: many take over the whole screen (exclusive fullscreen), so no window can show on top of them, the caption bar included. The free ', link(), ' (RTSS, comes with MSI Afterburner) draws its overlay inside the game itself, and My Toolbox hands it the captions to show there. My Toolbox only sends the text; it never touches the game.');
  if (!settings.listen.enabled) return say('Turn on listening above, and the captions go to RivaTuner too.');
  if (st === 'up') return say('Sending captions to RivaTuner. They show where its on-screen display is (RTSS → On-Screen Display position and zoom). If they don’t show in a game, check that RTSS’s “Show On-Screen Display” is on and the game isn’t set to “Application detection level: None”.');
  if (st === 'down') { const parts = ['RivaTuner isn’t running. Install the free ', link(), ' and start it (it sits in the tray), and captions will show in games.']; say(...parts); el.hidden = init.platform !== 'win32'; return el.replaceChildren(...parts.map(p => typeof p === 'string' ? document.createTextNode(p) : p)); }
  if (st === 'unsupported') return say('This build is missing its helper for RivaTuner.');
  say('Connecting to RivaTuner…');
}

/* ---- the CPU speech models: what's downloaded, what's in use ---- */
const MODEL_LANGS = { parakeet: 'English and 24 other European languages', 'parakeet-ja': 'Japanese', sensevoice: 'Chinese, Cantonese and Korean' };
function renderModels() {
  // shown when you hover over "Speech models"
  const best = settings.performance.models !== 'whisper', a = state.asr || {}, row = document.getElementById('models-row');
  document.getElementById('whisper-label').textContent = best ? 'Whisper (other languages) runs on' : 'Whisper runs on';
  if (!best) { row.dataset.tip = 'Whisper for every language. It makes about twice as many mistakes in English, and far more in Japanese.'; return; }
  const lines = ['parakeet', 'parakeet-ja', 'sensevoice'].map(id => {
    const m = a[id] || {}, name = `${m.name || id} · ${MODEL_LANGS[id]}`;
    if (m.progress != null) return `${name}: downloading… ${Math.round(m.progress * 100)}%`;
    if (m.error) return `${name}: download failed (${m.error}), it will try again`;
    return m.ready ? `${name}: ready` : `${name}: downloads (~${m.mb} MB) the first time it's needed`;
  });
  const using = { parakeet: 'Parakeet', 'parakeet-ja': 'Parakeet Japanese', sensevoice: 'SenseVoice' }[state.engine.lastModel]
    || (String(state.engine.lastModel || '').startsWith('whisper') ? 'Whisper' : null);
  const credit = 'Parakeet by NVIDIA (CC-BY-4.0) · SenseVoice Small by Alibaba FunASR (FunASR model licence) · language detector: OpenAI Whisper tiny (MIT) · converted by k2-fsa sherpa-onnx (Apache-2.0)';
  row.dataset.tip = [...lines, 'Other languages use Whisper.' + (using ? ` Last sentence: ${using}.` : ''), credit].join('\n');
}

/* ---- pickers: an in-page sheet (native dropdowns don't show up inside VR overlays) ---- */
const sheet = document.getElementById('sheet');
async function openPicker(key, listName, title) {
  if (listName === 'sources' || listName === 'chatTargets') await refreshPrograms();
  const opts = lists[listName](), cur = get(settings, key);
  sheet.querySelector('.sheet-title').textContent = title;
  const box = sheet.querySelector('.sheet-list');
  box.classList.toggle('one-column', listName === 'sources' || listName === 'chatTargets'); // long window titles read better one per line
  box.replaceChildren(...(opts.length ? opts : [{ v: null, l: 'Nothing to choose yet' }]).map(o => {
    const b = document.createElement('button');
    b.textContent = o.l; b.className = o.v === cur ? 'sel' : '';
    b.disabled = o.v === null;
    b.onclick = () => { sheet.hidden = true; set(key, o.v); };
    return b;
  }));
  sheet.hidden = false;
  box.querySelector('.sel')?.scrollIntoView({ block: 'center' });
}
sheet.querySelector('.sheet-close').onclick = () => { sheet.hidden = true; };
sheet.onclick = e => { if (e.target === sheet) sheet.hidden = true; };
document.querySelectorAll('.pick[data-key]').forEach(el => {
  el.tabIndex = 0;
  el.onclick = () => openPicker(el.dataset.key, el.dataset.list, el.parentElement.firstChild.textContent.trim());
});
document.querySelectorAll('.toggle').forEach(el => { el.onclick = () => set(el.dataset.key, !get(settings, el.dataset.key)); });
document.querySelectorAll('input[type=range]').forEach(el => { el.oninput = () => set(el.dataset.key, Number(el.value)); });
const ccColor = document.getElementById('cc-color'); // white, red, yellow, blue
ccColor.querySelectorAll('button').forEach(b => { b.onclick = () => set('subtitles.textColor', b.dataset.c); });
const sleepTimer = document.getElementById('sleep-timer'); // Off, 5 min … 2 hours
sleepTimer.querySelectorAll('button').forEach(b => { b.onclick = () => set('sleep.timer', Number(b.dataset.m)); });
// the same times in the top bar: the stopwatch opens a list
const timerBtn = document.getElementById('timer-btn'), timerMenu = document.getElementById('timer-menu');
sleepTimer.querySelectorAll('button').forEach(src => {
  const b = document.createElement('button'); b.dataset.m = src.dataset.m; b.textContent = src.textContent;
  b.onclick = () => { timerMenu.hidden = true; set('sleep.timer', Number(b.dataset.m)); };
  timerMenu.append(b);
});
const micIgnore = document.getElementById('mic-ignore'); // a mic, crossed out while Sleep mode ignores it
micIgnore.onclick = () => set('sleep.ignoreMic', !settings.sleep?.ignoreMic);
timerBtn.onclick = e => { e.stopPropagation(); timerMenu.hidden = !timerMenu.hidden; };
document.addEventListener('click', e => { if (!timerMenu.hidden && !timerMenu.contains(e.target)) timerMenu.hidden = true; });
document.addEventListener('keydown', e => { if (e.key === 'Escape') timerMenu.hidden = true; });

const FS_WARN_MS = 60000; let fsSeenAt = -Infinity, fsTimer = null;
function render() {
  document.querySelectorAll('.toggle').forEach(el => {
    const on = !!get(settings, el.dataset.key);
    el.classList.toggle('on', on); el.textContent = on ? el.dataset.on : el.dataset.off;
  });
  document.querySelectorAll('.pick[data-key]').forEach(el => {
    const v = get(settings, el.dataset.key), o = lists[el.dataset.list]().find(x => x.v === v);
    el.textContent = o ? o.l : (v ? 'Choose…' : 'Choose…');
  });
  document.querySelectorAll('input[type=range]').forEach(el => { if (document.activeElement !== el) el.value = get(settings, el.dataset.key); });
  ccColor.querySelectorAll('button').forEach(b => b.classList.toggle('sel', b.dataset.c === (settings.subtitles.textColor || '#ffffff')));
  { const sl = state.sleep || {}, m = settings.sleep?.afkMinutes || 30, f = n => n < 1 ? 'under a minute' : n + ' min';
    document.getElementById('afk-min').textContent = m + ' min';
    document.getElementById('afk-status').textContent = sl.sleepIn != null ? `Going to sleep in ${sl.sleepIn} s…` : sl.awayMin != null ? `You’ve been away for ${f(sl.awayMin)}.` : '';
    const t = Number(settings.sleep?.timer) || 0;
    [sleepTimer, timerMenu].forEach(box => box.querySelectorAll('button').forEach(b => b.classList.toggle('sel', Number(b.dataset.m) === t)));
    const left = !t ? '' : sl.timerSec != null ? `Going to sleep in ${sl.timerSec} s…`
      : sl.timerMin != null ? `Sleeps in ${sl.timerMin >= 60 ? Math.floor(sl.timerMin / 60) + ' h ' + (sl.timerMin % 60) + ' min' : sl.timerMin + ' min'}.` : '';
    document.getElementById('timer-status').textContent = left; document.getElementById('timer-note').textContent = left;
    const ign = !!settings.sleep?.ignoreMic; micIgnore.classList.toggle('ignoring', ign);
    micIgnore.dataset.tip = ign ? 'Sleep mode is ignoring your mic: talking doesn’t count as you being here, so the PC can still sleep while you talk. Click to count your mic again.'
      : 'When you talk (with the mic on), it knows you’re here and won’t sleep the PC. Click to ignore your mic.';
    timerBtn.classList.toggle('on', !!t); timerBtn.title = left ? 'Sleep timer: ' + left : 'Sleep timer';
    document.getElementById('gamma-val').textContent = Math.round((settings.display?.gamma ?? 1) * 100) + '%'; }
  document.querySelectorAll('[data-show]').forEach(el => { el.hidden = !get(settings, el.dataset.show); });
  const route = state.listenRoute || {}, rh = document.getElementById('route-hint');
  // switching to this window takes the game out of fullscreen, so the warning stays up for a minute after it was last seen
  if (state.exclusiveFullscreen) { fsSeenAt = Date.now(); clearTimeout(fsTimer); fsTimer = setTimeout(render, FS_WARN_MS + 100); }
  const fsRecent = Date.now() - fsSeenAt < FS_WARN_MS;
  document.getElementById('fs-warn').hidden = !fsRecent || VR;
  // fullscreen optimizations: off for the game (or every game) means the caption bar can't show over its fullscreen
  const f = state.fso, fname = (f?.name || '').replace(/\.exe$/i, '');
  const fsoOff = f && (f.perUser || f.forAllUsers || f.everyGame);
  document.getElementById('fso-box').hidden = VR || !settings.listen.enabled || !(fsoOff || (f && fsRecent));
  document.getElementById('fso-row').hidden = !(f?.perUser || f?.everyGame);
  document.getElementById('fso-text').textContent = !f ? ''
    : f.perUser ? `Fullscreen optimizations are turned off for ${fname} (its Properties → Compatibility). With them on, Windows can often show the caption bar over the game's fullscreen.`
    : f.everyGame ? 'Fullscreen optimizations are turned off for every game on this PC (a common "tweak"). With them on, Windows can often show the caption bar over fullscreen games.'
    : f.forAllUsers ? `Fullscreen optimizations are turned off for ${fname} for all users. To turn them on: right-click ${f.name} → Properties → Compatibility → "Change settings for all users", untick "Disable fullscreen optimizations" (needs admin).`
    : `Fullscreen optimizations are already on for ${fname}, but it still takes the screen for itself (common for very old games), so Windows can't put the caption bar on top. Easiest: turn on “Captions in games through RivaTuner” below, which draws the captions inside the game. Or use the game's windowed mode, or a wrapper like dgVoodoo2 that gives old DirectX 8/9 games a windowed mode.`;
  document.getElementById('borderless-row').hidden = VR || init.platform !== 'win32' || !settings.listen.enabled || route.kind !== 'game';
  rh.hidden = init.platform !== 'win32' || !settings.listen.enabled;
  rh.textContent = route.kind === 'game' ? `Hearing only ${route.exe.replace(/\.exe$/i, '')}: other programs' sound (YouTube, music, Discord) isn't captioned.`
    : route.kind === 'waiting' ? `Waiting for ${route.exe.replace(/\.exe$/i, '')} to play sound.`
    : route.kind === 'loopback' && route.why === 'no game' ? 'No game found yet, so it hears everything your PC plays. Start your game, or pick it in the list.'
    : route.kind === 'loopback' ? 'Hearing everything your PC plays.' : '';
  // VR-only settings (panel modes, wrist, pin) only while you're in VR
  const inVR = VR || state.vr === 'connected';
  document.getElementById('mode-row').hidden = !inVR;
  document.getElementById('place-row').hidden = !inVR || ['left', 'right', 'cc', 'off'].includes(settings.subtitles.mode);
  document.querySelectorAll('[data-show-wrist]').forEach(el => { el.hidden = !inVR || !['left', 'right'].includes(settings.subtitles.mode); });
  document.querySelectorAll('[data-show-cc]').forEach(el => { el.hidden = !inVR || settings.subtitles.mode !== 'cc'; });
  const sm = state.speechModel || {}, kind = settings.performance.speech === 'cpu' ? 'cpu' : 'gpu';
  document.getElementById('accuracy-row').dataset.tip = settings.performance.accuracy !== 'accurate'
    ? 'Fast is good for clear speech. "More accurate" makes fewer mistakes with accents, noise and quiet voices.'
    : sm.progress != null ? `Downloading the more accurate speech model… ${Math.round(sm.progress * 100)}%`
    : sm[kind] ? (state.engine.model === 'whisper-small' ? 'Using the more accurate model.' : 'Loading the more accurate model…')
    : `The more accurate model (~${sm.sizeMB?.[kind] || 300} MB) downloads once.`;
  renderModels();
  renderRtss();
  document.querySelectorAll('[data-show-not]').forEach(el => { const [k, v] = el.dataset.showNot.split('='); el.hidden = get(settings, k) === v; });
  const v = vramEstimate();
  const vt = document.getElementById('vram-total');
  vt.textContent = `My Toolbox uses about ${gb(v.total)} of video memory`;
  vt.className = v.total > 4e9 ? 'bad' : v.total > 1.5e9 ? 'wait' : 'ok';
  document.getElementById('vram-parts').textContent = `speech ${gb(v.speech)} + translator 0 GB (it runs on the CPU)`;
  const fx = state.fx || {};
  document.getElementById('vram-row').dataset.tip = fx.progress != null
    ? fx.pair === 'more languages' ? `Downloading the translator for more languages… ${Math.round(fx.progress * 100)}%` : `Downloading the ${fx.pair} language model… ${Math.round(fx.progress * 100)}%`
    : 'Translator: Mozilla’s free translator from Firefox, offline on your CPU (no VRAM, no daily limit, no account). Each language downloads once (~25–60 MB). Languages it doesn’t have use M2M100 by Meta, also offline on your CPU (one ~640 MB download, 100 languages).';
  document.getElementById('place-here').hidden = !VR && state.vr !== 'connected';

  renderIngame();
  renderDotnet();
  const gl = document.getElementById('game-link'), linked = state.gameLink || [];
  gl.hidden = !linked.length; gl.textContent = linked.length ? '🔗 ' + linked.join(', ') + ' mod connected: what you say goes straight into its chat.' : '';
  // in-game captions need the caption add-on, which isn't in this build: hide the switch
  const igOff = !state.ingame || state.ingame.status === 'unsupported';
  document.getElementById('ingame-row').hidden = igOff;
  if (igOff) document.getElementById('ingame-wrap').hidden = true;
  const err = document.getElementById('error');
  const engineErr = [state.engine.mic, state.engine.listen].find(s => s?.startsWith('error'));
  const msg = state.lastError || (engineErr ? engineErr.replace(/^error: /, 'Audio: ') : '');
  err.hidden = !msg; err.textContent = msg;
}

/* ---- cards open and close from their title (▼ open, ▶ closed); remembered on this PC ---- */
document.querySelectorAll('#tab-main .col:not(.feedcol) > .card').forEach((card, i, all) => {
  const h = card.querySelector('h2'), body = document.createElement('div');
  body.className = 'card-body';
  while (h.nextSibling) body.append(h.nextSibling);
  card.append(body);
  h.classList.add('fold');
  const key = 'fold:' + h.textContent.trim();
  const saved = localStorage.getItem(key);
  const setOpen = open => { card.classList.toggle('closed', !open); body.hidden = !open; localStorage.setItem(key, open ? '1' : '0'); };
  setOpen(saved != null ? saved === '1' : i !== all.length - 1); // the last one starts closed
  h.onclick = () => setOpen(card.classList.contains('closed'));
});

/* ---- .NET games (like Terraria): ask to add the chat link, then show the Steam launch option ---- */
const dotnetErr = {};
function renderDotnet() {
  const box = document.getElementById('dotnet-ask');
  box.replaceChildren(...(state.dotnet || []).filter(g => g.answer !== 'no').map(g => {
    const card = document.createElement('div'); card.className = 'ingame';
    const line = (t, cls) => { const d = document.createElement('div'); d.textContent = t; if (cls) d.className = cls; card.append(d); return d; };
    const row = document.createElement('div'); row.className = 'row';
    const btn = (t, f) => { const b = document.createElement('button'); b.textContent = t; b.onclick = f; row.append(b); };
    if (g.answer === 'yes') {
      line(`✓ Chat link added to ${g.name}.`, 'q');
      line(`One step left: in Steam, right-click ${g.name} › Properties › Launch options, and paste (Ctrl+V). It’s already copied. From then on, what you say goes into its chat while you keep moving.`, 'hint');
      const code = document.createElement('code'); code.textContent = g.option; code.style.wordBreak = 'break-all'; card.append(code);
      btn('Copy it again', () => tb.dotnetCopy(g.dir));
      btn('Forget', () => tb.dotnetForget(g.dir));
    } else {
      line(`Add the chat link to ${g.name}?`, 'q');
      line(`${g.name} isn’t a Unity game, so it needs one setting in Steam too (My Toolbox copies it for you). Then what you say goes into its chat without opening the chat box, so you keep moving.`, 'hint');
      if (dotnetErr[g.dir]) line(dotnetErr[g.dir], 'hint');
      btn('Yes, set it up', async () => { const r = await tb.dotnetAnswer(g.dir, true); dotnetErr[g.dir] = r?.error || ''; renderDotnet(); });
      btn('No', () => tb.dotnetAnswer(g.dir, false));
    }
    card.append(row); return card;
  }));
}

/* ---- captions inside the game: status, the question, and remembered answers ---- */
function renderIngame() {
  const box = document.getElementById('ingame-box'), list = document.getElementById('ingame-games');
  const st = state.ingame || {}, nm = (st.name || '').replace(/\.exe$/i, '');
  box.replaceChildren(); box.className = 'ingame ' + (st.status || '');
  const line = t => { const d = document.createElement('div'); d.textContent = t; box.append(d); return d; };
  const msg = { off: '', unsupported: 'Not available on this system.', vr: 'Off while SteamVR runs: VR games show captions in the headset instead.',
    'no game': 'Waiting for a game (it uses the game “Hear others from” finds).', checking: `Checking ${nm} for anti-cheat…`,
    declined: `You said no for ${nm}, so it uses the normal caption bar.`, loading: `Adding captions to ${nm}…`,
    drawing: `✓ Captions are inside ${nm}.`, 'not-d3d11': `${nm} doesn’t draw with Direct3D 11, so in-game captions can’t work there. The normal caption bar is used.`,
    error: `Couldn’t add captions to ${nm}: ${st.error || ''}` }[st.status];
  if (st.status === 'blocked') {
    line(`Anti-cheat found in ${nm}, so My Toolbox won’t touch it:`);
    const ul = document.createElement('ul'); (st.found || []).slice(0, 6).forEach(f => { const li = document.createElement('li'); li.textContent = f; ul.append(li); }); box.append(ul);
  } else if (st.status === 'ask') {
    line(`No anti-cheat found in ${nm}. Put captions inside it?`).className = 'q';
    line('Only say yes for single-player or offline games. Online games can still ban players for added code even without anti-cheat software.').className = 'hint';
    const row = document.createElement('div'); row.className = 'row';
    const yes = document.createElement('button'); yes.textContent = 'Yes, for ' + nm; yes.onclick = () => tb.ingameAnswer(true);
    const no = document.createElement('button'); no.textContent = 'No'; no.onclick = () => tb.ingameAnswer(false);
    row.append(yes, no); box.append(row);
  } else if (msg) line(msg);
  const games = Object.entries(settings.ingame?.games || {});
  list.replaceChildren(...games.map(([key, g]) => {
    const r = document.createElement('div'); r.className = 'row';
    const t = document.createElement('span'); t.className = 'hint';
    t.textContent = `${String(g.name).replace(/\.exe$/i, '')}: ${g.answer === 'yes' ? 'yes' : g.answer === 'no' ? 'no' : 'anti-cheat found'}`;
    const f = document.createElement('button'); f.textContent = 'Forget'; f.onclick = () => tb.ingameForget(key);
    r.append(t, f); return r;
  }));
}

/* ---- conversation feed ---- */
// 'es' -> 'Spanish' (in your system's language); an unknown code is shown as it is
const langNames = (() => { try { return new Intl.DisplayNames([navigator.language, 'en'], { type: 'language' }); } catch { return null; } })();
const langName = code => { try { return langNames?.of(code) || code; } catch { return code; } };
const feedEl = document.getElementById('feed');
const time = t => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
function addEntry(e) {
  const old = e.id != null ? feedEl.querySelector(`[data-id="${e.id}"]`) : null; // your chatbox message, grown
  const d = document.createElement('div');
  if (e.id != null) d.dataset.id = e.id;
  d.className = 'msg ' + e.source;
  const main = document.createElement('div'); main.className = 'main'; main.textContent = e.translated || e.original;
  d.append(main);
  if (e.translated && e.original) { const o = document.createElement('div'); o.className = 'orig'; o.textContent = e.original; d.append(o); }
  const m = document.createElement('div'); m.className = 'meta';
  m.textContent = `${e.source === 'mine' ? 'You' : 'Others'} · ${time(e.at)}`;
  if (e.source === 'mine' && e.id != null) m.textContent += ` · ${(e.translated || e.original).length}/144`;
  if (e.source === 'others' && e.lang) m.textContent += ` · heard ${langName(e.lang)}`; // the language Whisper thought it heard
  d.append(m);
  if (old) { old.replaceWith(d); return; }
  feedEl.append(d);
  while (feedEl.children.length > 60) feedEl.firstChild.remove();
  feedEl.scrollTop = feedEl.scrollHeight;
}
init.feed.forEach(addEntry);
tb.onFeed(e => { if (!e) feedEl.replaceChildren(); else addEntry(e); });

/* ---- live bits ---- */
const lvl = (id, v) => { document.getElementById(id).style.width = Math.min(100, Math.sqrt(v) * 260) + '%'; };
tb.onLevels(l => {
  lvl('lvl-mic', l.mic); lvl('lvl-others', l.others);
  document.getElementById('talk-mic').textContent = l.micTalking ? 'hearing you…' : '';
  document.getElementById('talk-others').textContent = l.othersTalking ? 'hearing someone…' : '';
});
tb.onSettings(s => { settings = s; render(); });
tb.onState(s => { state = s; render(); });

document.getElementById('wrist-palm').onclick = () => tb.setSettings({ subtitles: { around: -90, along: 0.14, lift: 0.04, tilt: -45 } }).then(s => { settings = s; render(); });
document.getElementById('wrist-watch').onclick = () => tb.setSettings({ subtitles: { around: 0, along: 0.14, lift: 0.03, tilt: -45 } }).then(s => { settings = s; render(); });
document.getElementById('fso-fix').onclick = async () => { const b = document.getElementById('fso-fix'); b.disabled = true; await tb.fixFso(); b.disabled = false; };
document.getElementById('make-borderless').onclick = async () => {
  const r = await tb.makeBorderless();
  document.getElementById('borderless-hint').textContent = r.ok ? `Done: the game's window now fills the screen (${r.size}). If the picture looks stretched or blurry, set the game's resolution to ${r.size}.` : 'Couldn’t: ' + r.error;
};
document.getElementById('test-chatbox').onclick = () => tb.testChatbox();
document.getElementById('place-here').onclick = async () => { const r = await tb.placeSubtitlesHere(); if (!r.ok) { state.lastError = r.error; render(); } };
document.getElementById('clear-feed').onclick = () => tb.clearFeed();

/* ---- update button (desktop window only) ---- */
const upd = document.getElementById('update');
function showUpdate(u) {
  upd.hidden = VR || !u?.available;
  if (u?.available) upd.textContent = `Update to ${u.latest}`;
}
upd.onclick = async () => {
  upd.disabled = true; upd.textContent = 'Updating…';
  try { await tb.installUpdate(); } catch (e) { upd.disabled = false; upd.textContent = 'Update failed'; upd.title = e.message; }
};
tb.onUpdate(showUpdate);
tb.checkUpdate().then(showUpdate);

render();
if (init.platform === 'win32') refreshPrograms().then(render);


// hover pop-outs: one floating box, kept inside the window (below the control, or above it when there's no room)
{
  const tip = Object.assign(document.createElement('div'), { id: 'tip', hidden: true });
  document.body.append(tip);
  let on = null;
  const place = () => {
    if (!on || !on.isConnected || !on.dataset.tip) { tip.hidden = true; on = null; return; }
    tip.textContent = on.dataset.tip; tip.hidden = false;
    const r = on.getBoundingClientRect(), t = tip.getBoundingClientRect(), W = innerWidth, H = innerHeight;
    const left = Math.max(8, Math.min(r.left, W - t.width - 8));
    let top = r.bottom + 8;
    if (top + t.height > H - 8) top = r.top - 8 - t.height >= 8 ? r.top - 8 - t.height : Math.max(8, H - 8 - t.height);
    tip.style.left = left + 'px'; tip.style.top = top + 'px';
  };
  document.addEventListener('mouseover', e => { const el = e.target.closest?.('[data-tip]') || null; if (el !== on) { on = el; place(); } });
  document.addEventListener('scroll', () => { on = null; place(); }, true);
  document.documentElement.addEventListener('mouseleave', () => { on = null; place(); });
}
