// Collects 16 kHz audio into ~64 ms blocks and hands them to the engine: the mono mix, the left/right loudness of
// each block (games position voices in stereo, so the balance hints which side someone is talking from), and the
// two channels themselves for Focus (focus.js), which keeps mostly the person in front of you.
class Capture extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(1024); this.bl = new Float32Array(1024); this.br = new Float32Array(1024); this.n = 0; this.l = 0; this.r = 0; }
  process(inputs) {
    const ch = inputs[0];
    if (!ch || !ch.length) return true;
    const a = ch[0], b = ch[1];
    for (let i = 0; i < a.length; i++) {
      if (b) { this.bl[this.n] = a[i]; this.br[this.n] = b[i]; this.buf[this.n++] = (a[i] + b[i]) * 0.5; this.l += a[i] * a[i]; this.r += b[i] * b[i]; }
      else this.buf[this.n++] = a[i];
      if (this.n === this.buf.length) {
        this.port.postMessage({ block: this.buf.slice(), l: b ? this.l : -1, r: b ? this.r : -1, L: b ? this.bl.slice() : null, R: b ? this.br.slice() : null });
        this.n = 0; this.l = 0; this.r = 0;
      }
    }
    return true;
  }
}
registerProcessor('capture', Capture);
