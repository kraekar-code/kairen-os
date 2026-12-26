// Real voice amplitude: microphone input or an audio file played through an
// analyser. level() returns a 0..1 loudness that main.js feeds to the organism.
export class VoiceInput {
  constructor() {
    this.ctx = null;
    this.analyser = null;
    this.source = null;
    this.stream = null;
    this.audio = null;
    this.buf = null;
  }

  ensureContext() {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 1024;
      this.buf = new Float32Array(this.analyser.fftSize);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
  }

  stop() {
    this.source?.disconnect();
    this.source = null;
    this.stream?.getTracks().forEach(t => t.stop());
    this.stream = null;
    if (this.audio) {
      this.audio.pause();
      URL.revokeObjectURL(this.audio.src);
      this.audio = null;
    }
  }

  async useMicrophone() {
    this.stop();
    this.ensureContext();
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.source.connect(this.analyser); // not to destination: no feedback
  }

  playFile(file, onEnded) {
    this.stop();
    this.ensureContext();
    this.audio = new Audio(URL.createObjectURL(file));
    this.source = this.ctx.createMediaElementSource(this.audio);
    this.source.connect(this.analyser);
    this.analyser.connect(this.ctx.destination);
    this.audio.addEventListener('ended', () => onEnded?.(), { once: true });
    return this.audio.play();
  }

  get active() {
    return !!this.source;
  }

  level() {
    if (!this.source) return 0;
    this.analyser.getFloatTimeDomainData(this.buf);
    let sum = 0;
    for (let i = 0; i < this.buf.length; i++) sum += this.buf[i] * this.buf[i];
    const rms = Math.sqrt(sum / this.buf.length);
    // Speech RMS sits around 0.02–0.3; map it onto 0..1 with a soft knee.
    return Math.min(1, Math.max(0, (rms - 0.01) * 5));
  }
}
