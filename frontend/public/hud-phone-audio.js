/* Sound of the phone page for the live voice (hud-voice2.js, only over the gateway).
   Microphone -> 16 kHz 16-bit pieces of 32 ms to the engine; 24 kHz 16-bit pieces from the engine -> speaker. */
const CUSHION = 0.25, MAX_S = 3, LATE_S = 0.2;   // seconds: collected before he starts, kept at most, then play a short rest anyway
class JvPhone extends AudioWorkletProcessor {
  constructor() {
    super();
    const r = this.r = sampleRate / 16000, n = this.n = 2 * Math.ceil(12 * Math.max(1, r)) + 1, fc = Math.min(0.5, 0.45 / r), h = this.h = new Float32Array(n);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const k = i - (n - 1) / 2, w = 0.54 - 0.46 * Math.cos(2 * Math.PI * i / (n - 1));
      h[i] = (k ? Math.sin(2 * Math.PI * fc * k) / (Math.PI * k) : 2 * fc) * w; sum += h[i];
    }
    for (let i = 0; i < n; i++) h[i] /= sum;   // low-pass, so nothing above 8 kHz folds back
    this.tail = new Float32Array(n); this.mp = 0; this.f = new Int16Array(512); this.fi = 0;
    this.reset();
    this.port.onmessage = e => {
      const m = e.data;
      if (m instanceof ArrayBuffer) {
        const x = new Int16Array(m); if (!x.length) return;
        this.q.push(x); this.have += x.length; this.idle = 0;
        while (this.have > MAX_S * 24000 && this.q.length > 1) { this.have -= this.q.shift().length; this.at = 0 }
      } else if (m === 'flush') this.reset();
      else this.paused = m === 'pause';
    };
  }
  reset() { this.q = []; this.at = 0; this.have = 0; this.hold = true; this.paused = false; this.idle = 0; this.last = this.last || 0 }
  fir(x, p) { let y = 0; for (let i = 0; i < this.n; i++) y += x[p + i] * this.h[i]; return y }
  mic(inp) {
    const x = new Float32Array(this.tail.length + inp.length); x.set(this.tail); x.set(inp, this.tail.length);
    let p = this.mp; const end = x.length - this.n - 1;
    for (; p <= end; p += this.r) {
      const i = Math.floor(p), fr = p - i; let y = this.fir(x, i); if (fr > 1e-6) y += (this.fir(x, i + 1) - y) * fr;
      this.f[this.fi++] = Math.max(-1, Math.min(1, y)) * 32767;
      if (this.fi === 512) { const b = this.f; this.f = new Int16Array(512); this.fi = 0; this.port.postMessage(b.buffer, [b.buffer]) }
    }
    const cut = Math.min(Math.floor(p), x.length); this.tail = x.slice(cut); this.mp = p - cut;
  }
  process(inputs, outputs) {
    const inp = inputs[0] && inputs[0][0]; if (inp) this.mic(inp);
    const out = outputs[0][0]; if (!out) return true;
    this.idle += out.length / sampleRate;
    if (this.hold && this.have && (this.have >= CUSHION * 24000 || this.idle > LATE_S)) this.hold = false;
    const step = 24000 / sampleRate;
    for (let i = 0; i < out.length; i++) {
      if (this.paused || this.hold || !this.q.length) { this.last *= 0.97; out[i] = this.last; continue }   // short fade, no click
      const a = this.q[0], k = Math.floor(this.at), s0 = a[k], s1 = k + 1 < a.length ? a[k + 1] : this.q[1] ? this.q[1][0] : s0;
      this.last = out[i] = (s0 + (s1 - s0) * (this.at - k)) / 32768;
      this.at += step;
      if (this.at >= a.length) {
        this.at -= a.length; this.have -= a.length; this.q.shift();
        if (!this.q.length) { this.hold = true; this.have = 0; this.at = 0 }   // ran dry: collect again instead of stuttering
      }
    }
    return true;
  }
}
registerProcessor('jv-phone', JvPhone);
