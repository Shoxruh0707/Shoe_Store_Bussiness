class TinyAsrResampler extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.position = 0;
    this.previous = 0;
    this.previousSmoothed = 0;
    this.pending = [];
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;

    const smoothed = new Float32Array(channel.length);
    for (let i = 0; i < channel.length; i++) {
      const before = i > 0 ? channel[i - 1] : this.previous;
      const current = channel[i];
      const after = i + 1 < channel.length ? channel[i + 1] : current;
      smoothed[i] = this.ratio >= 2 ? (before + current + after) / 3 : current;
    }

    let at = this.position;
    while (at < channel.length - 1) {
      const index = Math.floor(at);
      const fraction = at - index;
      const left = index < 0 ? this.previousSmoothed : smoothed[index];
      this.pending.push(left + (smoothed[index + 1] - left) * fraction);
      at += this.ratio;
    }
    this.position = at - channel.length;
    this.previous = channel[channel.length - 1];
    this.previousSmoothed = smoothed[channel.length - 1];

    if (this.pending.length >= 640) {
      const samples = Float32Array.from(this.pending);
      this.pending = [];
      this.port.postMessage(samples, [samples.buffer]);
    }
    return true;
  }
}

registerProcessor("ombor-tinyasr-resampler", TinyAsrResampler);
