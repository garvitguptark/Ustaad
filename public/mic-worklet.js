// Turns microphone audio at the device's sample rate into 16 kHz 16-bit mono, in 100 ms chunks, which is what Gemini Live expects.
// ponytail: averaging each window is a crude low-pass filter. Fine for speech; use a proper resampler if recognition suffers.
class Mic extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.acc = 0; this.n = 0; this.pos = 0;
    this.out = new Int16Array(1600); this.len = 0;
  }
  process(inputs) {
    const x = inputs[0][0];
    if (!x) return true;
    for (let i = 0; i < x.length; i++) {
      this.acc += x[i]; this.n++; this.pos++;
      if (this.pos >= this.ratio) {
        this.pos -= this.ratio;
        this.out[this.len++] = Math.max(-1, Math.min(1, this.acc / this.n)) * 32767;
        this.acc = 0; this.n = 0;
        if (this.len === this.out.length) { this.port.postMessage(this.out.slice().buffer); this.len = 0; }
      }
    }
    return true;
  }
}
registerProcessor('mic', Mic);
