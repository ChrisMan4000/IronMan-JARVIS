/* Sound of the phone page for the live voice (hud-voice2.js, only over the gateway). Runs in the browser's audio thread.
   Microphone -> 16 kHz 16-bit pieces of 32 ms to the engine; 24 kHz 16-bit pieces from the engine -> speaker.
   Messages in: an ArrayBuffer of sound, 'flush' (drop everything), 'pause', 'play'. Messages out: ArrayBuffers of microphone sound. */
const MIC_RATE = 16000;
const MIC_PIECE = 512; // samples
const VOICE_RATE = 24000;
const CUSHION_SECONDS = 0.25; // collected before he starts
const MAX_SECONDS = 3; // kept at most
const LATE_SECONDS = 0.2; // after this without new sound a short rest is played anyway

/** Low-pass filter for the microphone, so nothing above 8 kHz folds back; step: input samples per output sample.
 *  @param {number} step */
function lowPass(step) {
  const length = 2 * Math.ceil(12 * Math.max(1, step)) + 1;
  const cutoff = Math.min(0.5, 0.45 / step);
  const weights = Float32Array.from({ length }, (_, i) => {
    const offset = i - (length - 1) / 2;
    const hamming = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (length - 1));
    return (offset ? Math.sin(2 * Math.PI * cutoff * offset) / (Math.PI * offset) : 2 * cutoff) * hamming;
  });
  const sum = weights.reduce((total, weight) => total + weight, 0);
  return weights.map((weight) => weight / sum);
}

class JvPhone extends AudioWorkletProcessor {
  constructor() {
    super();
    this.micStep = sampleRate / MIC_RATE;
    this.filter = lowPass(this.micStep);
    this.micRest = new Float32Array(this.filter.length); // input samples the next call still needs
    this.micPosition = 0; // where in micRest the next output sample lies
    this.micPiece = new Int16Array(MIC_PIECE);
    this.micFilled = 0;
    this.lastSample = 0;
    this.dropVoice();
    this.port.onmessage = ({ data }) => {
      if (data instanceof ArrayBuffer) this.addVoice(new Int16Array(data));
      else if (data === 'flush') this.dropVoice();
      else this.paused = data === 'pause';
    };
  }

  /* ---------- microphone ---------- */
  /** @param {Float32Array} input  @param {number} start */
  filtered(input, start) {
    let sum = 0;
    for (let i = 0; i < this.filter.length; i++) sum += input[start + i] * this.filter[i];
    return sum;
  }

  /** @param {Float32Array} block */
  sendMicrophone(block) {
    const input = new Float32Array(this.micRest.length + block.length);
    input.set(this.micRest);
    input.set(block, this.micRest.length);
    const end = input.length - this.filter.length - 1;
    let position = this.micPosition;
    for (; position <= end; position += this.micStep) {
      const index = Math.floor(position);
      const part = position - index;
      let sample = this.filtered(input, index);
      if (part > 1e-6) sample += (this.filtered(input, index + 1) - sample) * part;
      this.micPiece[this.micFilled++] = Math.max(-1, Math.min(1, sample)) * 32767;
      if (this.micFilled < MIC_PIECE) continue;
      const { buffer } = this.micPiece;
      this.port.postMessage(buffer, [buffer]);
      this.micPiece = new Int16Array(MIC_PIECE);
      this.micFilled = 0;
    }
    const used = Math.min(Math.floor(position), input.length);
    this.micRest = input.slice(used);
    this.micPosition = position - used;
  }

  /* ---------- voice ---------- */
  dropVoice() {
    this.queue = [];
    this.queued = 0; // samples in the queue
    this.position = 0; // in the first piece of the queue
    this.collecting = true;
    this.paused = false;
    this.idleSeconds = 0; // since the last piece came
  }

  /** @param {Int16Array} piece */
  addVoice(piece) {
    if (!piece.length) return;
    this.queue.push(piece);
    this.queued += piece.length;
    this.idleSeconds = 0;
    while (this.queued > MAX_SECONDS * VOICE_RATE && this.queue.length > 1) {
      this.queued -= this.queue.shift().length;
      this.position = 0;
    }
  }

  /** The sample at the current position, between two samples when the rates differ.
   *  @param {number} step */
  nextVoiceSample(step) {
    const [piece, following] = this.queue;
    const index = Math.floor(this.position);
    const sample = piece[index];
    let next = sample;
    if (index + 1 < piece.length) next = piece[index + 1];
    else if (following) next = following[0];
    const value = (sample + (next - sample) * (this.position - index)) / 32768;
    this.position += step;
    if (this.position >= piece.length) {
      this.position -= piece.length;
      this.queued -= piece.length;
      this.queue.shift();
      if (!this.queue.length) {
        this.collecting = true; // ran dry: collect again instead of stuttering
        this.queued = 0;
        this.position = 0;
      }
    }
    return value;
  }

  /** @param {Float32Array} output */
  playVoice(output) {
    this.idleSeconds += output.length / sampleRate;
    const enough = this.queued >= CUSHION_SECONDS * VOICE_RATE || this.idleSeconds > LATE_SECONDS;
    if (this.queued && enough) this.collecting = false;
    const step = VOICE_RATE / sampleRate;
    for (let i = 0; i < output.length; i++) {
      const silent = this.paused || this.collecting || !this.queue.length;
      this.lastSample = silent ? this.lastSample * 0.97 : this.nextVoiceSample(step); // short fade, no click
      output[i] = this.lastSample;
    }
  }

  /** @param {Float32Array[][]} inputs  @param {Float32Array[][]} outputs */
  process(inputs, outputs) {
    const microphone = inputs[0] && inputs[0][0];
    if (microphone) this.sendMicrophone(microphone);
    const output = outputs[0][0];
    if (output) this.playVoice(output);
    return true;
  }
}
registerProcessor('jv-phone', JvPhone);
