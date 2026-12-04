'use strict';
// Development-only self test (TOOLBOX_TEST=<json file>): plays WAV files into the engine as if they came from the
// mic or from other players, waits for the conversation feed, saves a screenshot and a JSON report, then quits.
// {"settings": {...patch}, "wavs": [{"path": "...", "as": "mine"|"others"}], "shot": "out.png", "out": "out.json"}
const fs = require('fs');

module.exports = function selftest({ app, ipcMain, cfgPath, getWin, getEngine, setSettings, getState, getFeed, getVR, getIngame, setIngameTestGame, translators }) {
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  const wait = (cond, ms = 120000) => new Promise((res, rej) => {
    const t0 = Date.now(), iv = setInterval(() => {
      if (cond()) { clearInterval(iv); res(); } else if (Date.now() - t0 > ms) { clearInterval(iv); rej(new Error('timeout')); }
    }, 200);
  });
  (async () => {
    const report = { steps: [] };
    try {
      await wait(() => ['ready', 'standby'].includes(getState().engine.whisper) || String(getState().engine.whisper).startsWith('error'));
      if (cfg.waitAsr) await wait(() => cfg.waitAsr.every(id => getState().asr?.[id]?.ready), 1800000); // CPU speech models downloaded
      report.engine = getState().engine;
      if (cfg.settings) setSettings(cfg.settings);
      await new Promise(r => setTimeout(r, 1500));
      if (cfg.waitModel) { const t0 = Date.now(); await wait(() => getState().engine.model === cfg.waitModel && getState().engine.whisper === 'ready', 900000); report.modelLoadMs = Date.now() - t0; }
      for (const w of cfg.wavs || []) {
        const before = getFeed().length, t0 = Date.now();
        getEngine().webContents.send('test:audio', { as: w.as, data: fs.readFileSync(w.path), gain: w.gain, noise: w.noise, realtime: w.realtime });
        const since = () => getFeed().filter(e => e.at >= t0);
        await wait(() => since().length > 0, 90000).catch(() => {});
        // settle: keep collecting lines until none arrive for that long (several sentences in one clip)
        if (w.minMs) await new Promise(r => setTimeout(r, Math.max(0, t0 + w.minMs - Date.now()))); // the whole clip has played
        if (w.settle) { let n = -1, at = Date.now(); await wait(() => { const m = since().length; if (m !== n) { n = m; at = Date.now(); } return Date.now() - at > w.settle; }, 120000).catch(() => {}); }
        report.steps.push({ wav: w.path, as: w.as, ms: Date.now() - t0, entry: getFeed()[before] || null, entries: since().map(e => ({ original: e.original, translated: e.translated, ms: e.ms })) });
      }
      if (cfg.deskShot) { // the caption bar on the desktop screen (no SteamVR)
        const { BrowserWindow } = require('electron');
        const w = BrowserWindow.getAllWindows().find(x => x.webContents.getURL().includes('desk=1'));
        report.desk = w ? { bounds: w.getBounds(), onTop: w.isAlwaysOnTop(), visible: w.isVisible() } : null;
        if (w) fs.writeFileSync(cfg.deskShot, (await w.webContents.capturePage()).toPNG());
      }
      if (cfg.mineBurst) { // several things you say with short pauses: they should go out as ONE chatbox message
        const before = getFeed().length, t0 = Date.now();
        for (const w of cfg.mineBurst.wavs) { getEngine().webContents.send('test:audio', { as: 'mine', data: fs.readFileSync(w) }); await new Promise(r => setTimeout(r, cfg.mineBurst.gapMs)); }
        await wait(() => getFeed().length > before, 60000).catch(() => {});
        await new Promise(r => setTimeout(r, 6000)); // anything else that would arrive late
        report.mineBurst = { entries: getFeed().slice(before).map(e => ({ original: e.original, translated: e.translated, afterMs: e.at - t0 })) };
      }
      if (cfg.ingame) { // captions inside a stand-in Direct3D 11 game (vendor/ingame/cctest.exe: no sound, no anti-cheat)
        const { spawn } = require('child_process'), path = require('path');
        const game = spawn(path.join(__dirname, '..', '..', 'vendor', 'ingame', 'cctest.exe'), [String(cfg.ingame.secs), cfg.ingame.bmp], { windowsHide: true });
        let gameOut = ''; game.stdout.on('data', d => { gameOut += d; });
        const exited = new Promise(r => game.on('exit', code => r(code)));
        await new Promise(r => setTimeout(r, 1500));
        report.ingame = { steps: [] };
        const step = () => report.ingame.steps.push({ t: Date.now(), ...getState().ingame });
        setIngameTestGame({ pid: game.pid, exe: 'cctest.exe' });
        await wait(() => ['ask', 'blocked', 'error'].includes(getState().ingame?.status), 30000).catch(() => {}); step();
        if (getState().ingame?.status === 'ask') { await getIngame().answer(true); step(); }
        await wait(() => getState().ingame?.status === 'drawing', 15000).catch(() => {}); step();
        getEngine().webContents.send('test:audio', { as: 'others', data: fs.readFileSync(cfg.ingame.wav) });
        report.ingame.code = await exited; report.ingame.gameOut = gameOut; report.ingame.drawn = getIngame().drawn();
        step();
        setIngameTestGame(null);
      }
      if (cfg.panels) { // render the VR panels off-screen without SteamVR, like the overlays receive them
        const vrm = getVR();
        const dash = vrm.offscreen(vrm.url + '?vr=1', 1100, 720, 'tdash', false);
        const subs = vrm.offscreen(vrm.url.replace('index.html', 'subtitles.html'), 1024, 400, 'tsubs', true);
        await new Promise(r => setTimeout(r, 2500));
        getEngine().webContents.send('test:audio', { as: 'others', data: fs.readFileSync(cfg.panels.wav) });
        await new Promise(r => setTimeout(r, 6000));
        const save = (name, file) => { const img = vrm.frames[name]; if (img) fs.writeFileSync(file, img.toPNG()); return img ? img.getSize() : null; };
        report.panels = { dash: save('tdash', cfg.panels.dash), subs: save('tsubs', cfg.panels.subs) };
        dash.destroy(); subs.destroy();
      }
      if (cfg.cc) { // closed captions in real time: snapshots of the caption bar while they talk
        const vrm = getVR();
        const subs = vrm.offscreen(vrm.url.replace('index.html', 'subtitles.html'), 1024, 400, 'ccsubs', true);
        const caps = []; const onCap = (_e, c) => caps.push({ t: Date.now(), ...c });
        await new Promise(r => setTimeout(r, 2500));
        const t0 = Date.now(), origSend = subs.webContents.send.bind(subs.webContents);
        subs.webContents.send = (ch, d) => { if (ch === 'caption') caps.push({ t: Date.now() - t0, ...d }); return origSend(ch, d); };
        getEngine().webContents.send('test:audio', { as: 'others', data: fs.readFileSync(cfg.cc.wav), realtime: true, pan: cfg.cc.pan });
        report.ccShots = [];
        for (let i = 0; i < cfg.cc.shots; i++) {
          await new Promise(r => setTimeout(r, cfg.cc.everyMs));
          subs.webContents.invalidate();
          await new Promise(r => setTimeout(r, 150));
          const img = vrm.frames.ccsubs, f = cfg.cc.prefix + i + '.png';
          if (img) fs.writeFileSync(f, img.toPNG());
          report.ccShots.push({ ms: Date.now() - t0, file: img ? f : null });
        }
        report.captions = caps; report.ccFeed = getFeed().slice(-1);
        subs.destroy();
      }
      if (cfg.leak) { // memory over time while others keep talking, with the VR panels rendering like in the headset
        const vrm = getVR();
        const wins = [vrm.offscreen(vrm.url + '?vr=1', 1100, 720, 'ldash', false), vrm.offscreen(vrm.url.replace('index.html', 'subtitles.html'), 1024, 400, 'lsubs', true)];
        const mem = () => Object.fromEntries(app.getAppMetrics().map(m => [m.type + ':' + m.pid, Math.round(m.memory.workingSetSize / 1024)]));
        report.leak = [];
        for (let i = 0; i < cfg.leak.rounds; i++) {
          const before = getFeed().length;
          getEngine().webContents.send('test:audio', { as: 'others', data: fs.readFileSync(cfg.leak.wav) });
          await wait(() => getFeed().length > before, 60000).catch(() => {});
          await new Promise(r => setTimeout(r, cfg.leak.gapMs || 1000));
          report.leak.push({ round: i, mem: mem() });
        }
        wins.forEach(w => w.destroy());
      }
      if (cfg.vr) {
        await wait(() => getState().vr === 'connected', 60000).catch(() => {});
        await new Promise(r => setTimeout(r, 4000));
        const vrm = getVR();
        report.vr = { status: getState().vr, frames: vrm.lastFrame, handles: Object.fromEntries(Object.entries(vrm.h).map(([k, v]) => [k, String(v)])) };
        if (cfg.vrShot && vrm.wins.dash) fs.writeFileSync(cfg.vrShot, (await vrm.wins.dash.webContents.capturePage()).toPNG());
        if (cfg.subsShot && vrm.wins.subs) fs.writeFileSync(cfg.subsShot, (await vrm.wins.subs.webContents.capturePage()).toPNG());
      }
      await new Promise(r => setTimeout(r, 800 + (cfg.holdMs || 0)));
      if (cfg.translate) { // [[text, from, to], ...]: Firefox's translator, M2M100 and the real fallback chain (tr)
        if (cfg.waitM2m) { const t0 = Date.now(); await translators.m2mModel().ensure(); report.m2mDownloadMs = Date.now() - t0; }
        report.translate = [];
        for (const [text, from, to] of cfg.translate) {
          const r = { text, from, to };
          for (const k of ['firefox', 'm2m']) { const t0 = Date.now(); try { r[k] = await translators[k](text, from, to); } catch (e) { r[k] = 'ERROR ' + e.message; } r[k + 'Ms'] = Date.now() - t0; }
          r.tr = await translators.tr(text, from, to);
          report.translate.push(r);
        }
      }
      if (cfg.js) { report.js = await getWin().webContents.executeJavaScript(cfg.js); await new Promise(r => setTimeout(r, 500)); }
      if (cfg.shot) fs.writeFileSync(cfg.shot, (await getWin().webContents.capturePage()).toPNG());
    } catch (e) { report.error = e.message; }
    report.state = getState();
    fs.writeFileSync(cfg.out, JSON.stringify(report, null, 2));
    app.quit();
  })();
};
