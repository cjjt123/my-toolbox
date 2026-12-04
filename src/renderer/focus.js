// Focused listening: keeps mostly the sound coming from in front of you.
// Games position voices for your head (VR and desktop alike): someone you're facing reaches both ears about equally
// and at about the same moment, someone off to the side is louder and earlier in one ear. So the game's stereo sound
// is split into 256 frequency bands about 60 times a second, and each band is kept only while it sounds like it comes
// from in front (within a margin, so someone a little off-centre still counts); everything else is turned down.
// How direction is told, like hearing does: low pitches by the timing between the ears, high pitches by loudness
// (the head shadows them). It works from the sound alone: nothing reads the game. Limits of stereo: someone straight
// behind you also sounds "in front", and two people both in front of you can't be told apart.
const N = 512, HOP = 256, BINS = N / 2 + 1, SR = 16000;
const FREQ = Float32Array.from({ length: BINS }, (_, k) => Math.max(1, k * SR / N));

// iterative radix-2 FFT, in place
const rev = new Uint16Array(N);
for (let i = 0, bits = Math.log2(N); i < N; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); rev[i] = r; }
const cosT = new Float32Array(N / 2), sinT = new Float32Array(N / 2);
for (let i = 0; i < N / 2; i++) { cosT[i] = Math.cos(-2 * Math.PI * i / N); sinT[i] = Math.sin(-2 * Math.PI * i / N); }
function fft(re, im, inverse) {
  for (let i = 0; i < N; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let size = 2; size <= N; size <<= 1) {
    const half = size >> 1, step = N / size;
    for (let i = 0; i < N; i += size) for (let j = 0; j < half; j++) {
      const wr = cosT[j * step], wi = inverse ? -sinT[j * step] : sinT[j * step];
      const a = i + j, b = a + half;
      const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
      re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
    }
  }
  if (inverse) for (let i = 0; i < N; i++) { re[i] /= N; im[i] /= N; }
}
// square-root Hann for both analysis and synthesis: at 50% overlap they add back up to exactly the input
const win = new Float32Array(N);
for (let i = 0; i < N; i++) win[i] = Math.sqrt(0.5 - 0.5 * Math.cos(2 * Math.PI * i / N));

export class CenterFocus {
  /** width: 0 = only about 10° either side … 1 = about 35°. */
  constructor(width = 0.4) {
    this.setWidth(width);
    this.inL = new Float32Array(N); this.inR = new Float32Array(N); this.fill = 0;
    this.out = new Float32Array(N); this.mask = new Float32Array(BINS).fill(1);
    this.re = [new Float32Array(N), new Float32Array(N)]; this.im = [new Float32Array(N), new Float32Array(N)];
    this.yr = new Float32Array(N); this.yi = new Float32Array(N);
    this.pending = []; // finished output samples waiting to be handed out
  }
  setWidth(w) { this.maxDelayMs = 0.09 + 0.25 * w; this.maxLevelDb = 1.5 + 4.5 * w; }
  frame() {
    const [lr, rr] = this.re, [li, ri] = this.im, yr = this.yr, yi = this.yi;
    for (let i = 0; i < N; i++) { lr[i] = this.inL[i] * win[i]; rr[i] = this.inR[i] * win[i]; li[i] = 0; ri[i] = 0; }
    fft(lr, li, false); fft(rr, ri, false);
    for (let k = 0; k < BINS; k++) {
      const pl = lr[k] * lr[k] + li[k] * li[k], pr = rr[k] * rr[k] + ri[k] * ri[k];
      const cr = lr[k] * rr[k] + li[k] * ri[k], ci = li[k] * rr[k] - lr[k] * ri[k]; // L · conj(R)
      // how far outside "in front" this band sounds: 0 = dead centre, 1 = the edge of the margin.
      // (above ~700 Hz a voice from the side can be a whole wave late and look "in time", so timing alone is only
      // trusted below that; 700–1500 Hz needs both to agree; above 1500 Hz loudness decides)
      const f = FREQ[k];
      const byDelay = () => Math.abs(Math.atan2(ci, cr)) / (2 * Math.PI * f) * 1000 / this.maxDelayMs;
      const byLevel = () => Math.abs(10 * Math.log10((pl + 1e-12) / (pr + 1e-12))) / this.maxLevelDb;
      const off = f < 700 ? byDelay() : f < 1500 ? Math.max(byDelay(), byLevel()) : byLevel();
      let m = 1.5 - off; m = m <= 0 ? 0 : m >= 1 ? 1 : m * m * (3 - 2 * m); // full inside the margin, fading out to 1.5×
      m = Math.max(0.03, m);                       // never fully silent: avoids the "underwater" sound of hard gating
      this.mask[k] = this.mask[k] * 0.5 + m * 0.5; // smoothed over time
      const g = this.mask[k] * 0.5;
      yr[k] = (lr[k] + rr[k]) * g; yi[k] = (li[k] + ri[k]) * g;
      if (k > 0 && k < N / 2) { yr[N - k] = yr[k]; yi[N - k] = -yi[k]; }
    }
    fft(yr, yi, true);
    for (let i = 0; i < N; i++) this.out[i] += yr[i] * win[i];
    this.pending.push(this.out.slice(0, HOP));
    this.out.copyWithin(0, HOP); this.out.fill(0, N - HOP);
    this.inL.copyWithin(0, HOP); this.inR.copyWithin(0, HOP);
  }
  /** Takes a stereo block, returns the same number of mono samples (delayed by 16 ms). */
  process(L, R) {
    for (let i = 0; i < L.length; i++) {
      this.inL[HOP + this.fill] = L[i]; this.inR[HOP + this.fill] = R[i];
      if (++this.fill === HOP) { this.fill = 0; this.frame(); }
    }
    const want = L.length, y = new Float32Array(want); let n = 0;
    while (n < want && this.pending.length) {
      const p = this.pending[0], take = Math.min(p.length, want - n);
      y.set(p.subarray(0, take), n); n += take;
      if (take === p.length) this.pending.shift(); else this.pending[0] = p.subarray(take);
    }
    return y;
  }
}
