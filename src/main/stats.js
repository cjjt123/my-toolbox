'use strict';
// The Stats page: GPU, video memory, CPU and RAM for the game, the PC and My Toolbox, plus SteamVR's frame stats.
// Nothing here touches the game: Windows' own performance counters (the numbers Task Manager shows), nvidia-smi when
// an NVIDIA driver is installed, and SteamVR's compositor. It only runs while the Stats page is open or reports are on.
const os = require('os');
const { spawn, execFile } = require('child_process');

const HISTORY = 150; // samples kept (~5 min at one every 2 s)

// One PowerShell process that keeps sampling: GPU use per engine and per process, video memory per process.
const PS_LOOP = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
while ($true) {
  $c = Get-Counter -Counter @('\GPU Engine(*)\Utilization Percentage', '\GPU Process Memory(*)\Dedicated Usage', '\GPU Adapter Memory(*)\Dedicated Usage')
  $eng = @{}; $pidEng = @{}; $pidMem = @{}; $adapter = 0
  foreach ($s in $c.CounterSamples) {
    $n = $s.InstanceName; $v = $s.CookedValue
    if ($s.Path -like '*\gpu engine(*') {
      if ($n -match 'pid_(\d+)_.*engtype_(.+)$') { $eng[$matches[2]] += $v; $pidEng[$matches[1] + '|' + $matches[2]] += $v }
    } elseif ($s.Path -like '*\gpu process memory(*') {
      if ($n -match 'pid_(\d+)_') { $pidMem[$matches[1]] += $v }
    } else { $adapter += $v }
  }
  $pidGpu = @{}
  foreach ($k in $pidEng.Keys) { $id = $k.Split('|')[0]; if ($pidEng[$k] -gt $pidGpu[$id]) { $pidGpu[$id] = $pidEng[$k] } }
  $ids = @($pidGpu.Keys | Where-Object { $pidGpu[$_] -gt 0.3 }) + @($pidMem.Keys | Where-Object { $pidMem[$_] -gt 40MB })
  $procs = @{}
  if ($ids.Count) { foreach ($p in Get-Process -Id ($ids | Select-Object -Unique)) { $procs[[string]$p.Id] = @{ name = $p.ProcessName; path = $p.Path; cpu = $p.CPU; ram = $p.WorkingSet64 } } }
  $gpu = 0; foreach ($v in $eng.Values) { if ($v -gt $gpu) { $gpu = $v } }
  [pscustomobject]@{ gpu = $gpu; adapterMem = $adapter; pidGpu = $pidGpu; pidMem = $pidMem; procs = $procs } | ConvertTo-Json -Compress -Depth 4
  Start-Sleep -Milliseconds 1000
}`;

// Not "the game": Windows, SteamVR's own processes, streaming apps, browsers and so on.
const NOT_GAME = /^(dwm|explorer|csrss|system|idle|searchhost|startmenuexperiencehost|textinputhost|shellexperiencehost|applicationframehost|ctfmon|nvcontainer|nvidia.*|nvdisplay.*|vrserver|vrcompositor|vrmonitor|vrdashboard|vrwebhelper|vrstartup|steam|steamwebhelper|virtualdesktop.*|oculus.*|ovr.*|discord|chrome|msedge|firefox|opera|brave|obs64|obs|code|claude|electron|my toolbox|widgets|lockapp|powershell|conhost)$/i;

// Only things that are clearly games count as "the game" (shown on the Stats page and named in reports): the app
// SteamVR is running, or a program installed in a game library. Anything else (chat apps, video players, tools)
// never counts, so its name never leaves this PC.
const GAME_DIRS = /\\(steamapps\\common|epic games|gog galaxy\\games|gog games|xboxgames|ubisoft game launcher\\games|ea games|origin games|riot games|itch\\apps|vintagestory|vintage story)\\/i;
const isGame = (pid, p, vrFocus) => pid === vrFocus || (!!p.path && GAME_DIRS.test(p.path));

class Stats {
  constructor({ ourPids, getVR, getPipeline, onSample }) {
    Object.assign(this, { ourPids, getVR, getPipeline, onSample });
    this.users = new Set(); this.history = []; this.ps = null; this.timer = null;
    this.lastCpu = os.cpus(); this.lastProc = new Map(); this.lastVR = null; this.win = null; this.nv = null;
  }
  /** Start or stop sampling for one reason ('page', 'reports'); it runs while any reason wants it. */
  want(who, on) {
    if (on) this.users.add(who); else this.users.delete(who);
    if (this.users.size && !this.timer) this.start(); else if (!this.users.size && this.timer) this.stop();
  }
  start() {
    if (process.platform === 'win32') this.startCounters();
    this.timer = setInterval(() => this.sample(), 2000);
    this.sample();
  }
  stop() {
    clearInterval(this.timer); this.timer = null;
    if (this.ps) { this.ps.kill(); this.ps = null; }
  }
  startCounters() {
    const ps = this.ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(PS_LOOP, 'utf16le').toString('base64')], { windowsHide: true });
    let buf = '';
    ps.stdout.on('data', d => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (line.startsWith('{')) try { this.win = { ...JSON.parse(line), at: Date.now() }; } catch { /* partial line */ }
      }
    });
    ps.on('exit', () => { if (this.ps === ps) { this.ps = null; if (this.timer) setTimeout(() => this.timer && !this.ps && this.startCounters(), 5000); } });
  }
  nvidia() {
    return new Promise(res => execFile('nvidia-smi', ['--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,clocks.gr,power.draw,power.limit',
      '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 3000 }, (err, out) => {
      if (err) return res(null);
      const [name, util, used, total, temp, clock, power, limit] = out.trim().split('\n')[0].split(',').map(s => s.trim());
      const num = v => (isFinite(+v) ? +v : null);
      res({ name, util: num(util), vramUsed: num(used) * 1048576, vramTotal: num(total) * 1048576, temp: num(temp), clock: num(clock), power: num(power), powerLimit: num(limit) });
    }));
  }
  cpuTotal() {
    const now = os.cpus(); let idle = 0, all = 0;
    now.forEach((c, i) => { const p = this.lastCpu[i]?.times || c.times;
      for (const k in c.times) all += c.times[k] - p[k]; idle += c.times.idle - p.idle; });
    this.lastCpu = now;
    return all > 0 ? 100 * (1 - idle / all) : 0;
  }
  // CPU % of a process (of the whole CPU) from its CPU seconds between samples
  procCpu(pid, cpuSeconds, t) {
    const last = this.lastProc.get(pid); this.lastProc.set(pid, { s: cpuSeconds, t });
    if (!last || cpuSeconds == null) return null;
    return Math.max(0, 100 * (cpuSeconds - last.s) / ((t - last.t) / 1000) / os.cpus().length);
  }
  vrFrames(t) {
    const vr = this.getVR?.();
    let f = null;
    try { f = vr?.connected ? vr.frameStats() : null; } catch { f = null; }
    if (!f) { this.lastVR = null; return null; }
    const last = this.lastVR; this.lastVR = { ...f, t };
    if (!last || last.pid !== f.pid || f.submits < last.submits) return { ...f, fps: null };
    const dt = (t - last.t) / 1000, presents = f.presents - last.presents;
    return { ...f, fps: (f.submits - last.submits) / dt, droppedPerSec: (f.dropped - last.dropped) / dt,
      reprojectedPct: presents > 0 ? 100 * (f.reprojected - last.reprojected) / presents : 0 };
  }
  async sample() {
    const t = Date.now();
    this.nv = await this.nvidia();
    const ours = new Set(this.ourPids()), w = this.win && t - this.win.at < 8000 ? this.win : null;
    const vr = this.vrFrames(t);
    // the game: SteamVR's focused app in VR, else the busiest GPU process that isn't Windows, a browser or us
    let game = null;
    if (w) {
      const cands = Object.entries(w.procs || {}).filter(([pid, p]) => !ours.has(+pid) && !NOT_GAME.test(p.name) && isGame(+pid, p, vr?.focusPid))
        .map(([pid, p]) => ({ pid: +pid, name: p.name, gpu: w.pidGpu?.[pid] || 0, vram: w.pidMem?.[pid] || 0, ram: p.ram, cpuS: p.cpu }));
      game = (vr?.focusPid && cands.find(c => c.pid === vr.focusPid)) || cands.sort((a, b) => (b.gpu + b.vram / 1e8) - (a.gpu + a.vram / 1e8))[0] || null;
      if (game && game.gpu < 1 && game.vram < 2e8) game = null;
      if (game) game.cpu = this.procCpu(game.pid, game.cpuS, t);
    }
    let appGpu = 0, appVram = 0;
    if (w) for (const pid of ours) { appGpu += w.pidGpu?.[pid] || 0; appVram += w.pidMem?.[pid] || 0; }
    const pipe = this.getPipeline();
    const s = {
      t,
      pc: { gpu: w ? w.gpu : this.nv?.util ?? null, vramUsed: this.nv?.vramUsed ?? (w ? w.adapterMem : null), vramTotal: this.nv?.vramTotal ?? null,
        gpuName: this.nv?.name || null, temp: this.nv?.temp ?? null, clock: this.nv?.clock ?? null, power: this.nv?.power ?? null, powerLimit: this.nv?.powerLimit ?? null,
        cpu: this.cpuTotal(), ramUsed: os.totalmem() - os.freemem(), ramTotal: os.totalmem() },
      game: game && { name: game.name, gpu: game.gpu, vram: game.vram, ram: game.ram, cpu: game.cpu },
      vr: vr && { fps: vr.fps, hz: vr.hz, droppedPerSec: vr.droppedPerSec ?? null, reprojectedPct: vr.reprojectedPct ?? null,
        gameGpuMs: vr.gameGpuMs, compositorGpuMs: vr.compositorGpuMs },
      app: { cpu: pipe.cpu, ram: pipe.ram, gpu: w ? appGpu : null, vram: w ? appVram : null, speechMs: pipe.speechMs, translateMs: pipe.translateMs },
    };
    s.problems = problems(s);
    this.history.push(s); if (this.history.length > HISTORY) this.history.shift();
    this.onSample(s);
  }
}

// Plain-language reasons the game or the app may be slow, from one sample
function problems(s) {
  const out = [], pct = (a, b) => (a != null && b ? 100 * a / b : null);
  const vramPct = pct(s.pc.vramUsed, s.pc.vramTotal);
  if (vramPct > 92) out.push({ id: 'vram', text: `Video memory is ${Math.round(vramPct)}% full. When it overflows, games stutter. Close other apps that use the GPU, or set My Toolbox's speech to CPU.` });
  if (s.pc.gpu > 95) out.push({ id: 'gpu', text: 'The GPU is at full load, so the game is limited by the GPU. Lower its graphics settings or resolution.' });
  if (s.vr?.reprojectedPct > 10) out.push({ id: 'reproj', text: `SteamVR is filling in ${Math.round(s.vr.reprojectedPct)}% of frames (reprojection): the game can't keep up with the headset's ${Math.round(s.vr.hz || 0)} Hz.` });
  if (s.vr?.droppedPerSec > 1) out.push({ id: 'dropped', text: `${s.vr.droppedPerSec.toFixed(1)} dropped frames a second in the headset.` });
  if (s.pc.ramUsed / s.pc.ramTotal > 0.9) out.push({ id: 'ram', text: `RAM is ${Math.round(100 * s.pc.ramUsed / s.pc.ramTotal)}% full. Windows starts swapping to disk, which causes hitches.` });
  if (s.pc.temp > 83) out.push({ id: 'temp', text: `The GPU is hot (${s.pc.temp} °C) and may slow itself down.` });
  if (s.app.gpu > 15) out.push({ id: 'appgpu', text: `My Toolbox is using ${Math.round(s.app.gpu)}% of the GPU right now (speech recognition). If the game needs it, set Speech recognition to CPU.` });
  if (s.app.speechMs > 3500) out.push({ id: 'speech', text: `Speech recognition takes ${(s.app.speechMs / 1000).toFixed(1)} s a sentence. Captions will lag; "Fast" accuracy or GPU speech is quicker.` });
  return out;
}

module.exports = { Stats, NOT_GAME };
