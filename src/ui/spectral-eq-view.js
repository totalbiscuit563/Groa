/**
 * Real-Time Spectral EQ Graph for the Stem Isolator pane.
 * Draws a 44-band logarithmic FFT bar + peak-hold envelope visualizer reflecting
 * live post-stem-isolator & post-EQ frequency energy, plus muted stem region hints.
 */

const NUM_BARS = 44;
const MIN_FREQ = 40;
const MAX_FREQ = 15000;
const AXIS_FREQS = [60, 185, 500, 1500, 4600, 12000];
const AXIS_LABELS = ['60', '185', '500', '1.5k', '4.6k', '12k'];

export class SpectralEqView {
  /**
   * @param {object} opts
   * @param {HTMLCanvasElement | null} opts.canvas
   * @param {() => (object | null)} [opts.getAudioTelemetry]
   */
  constructor({ canvas, getAudioTelemetry = null }) {
    this.canvas = canvas;
    this.ctx = canvas ? canvas.getContext('2d') : null;
    this.getAudioTelemetry = getAudioTelemetry;

    this.width = 0;
    this.height = 0;
    this.playing = false;
    this.mutes = { drums: false, other: false, bass: false, vocals: false };
    this.bars = new Float32Array(NUM_BARS);
    this.peaks = new Float32Array(NUM_BARS);
    this.lastTs = performance.now();

    if (this.canvas) {
      this._onResize = () => this.resize();
      this._ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(this._onResize) : null;
      this._ro?.observe(this.canvas);
      window.addEventListener('resize', this._onResize);
      this.resize();
      requestAnimationFrame((ts) => this._tick(ts));
    }
  }

  setState({ playing, mutes }) {
    if (typeof playing === 'boolean') this.playing = playing;
    if (mutes) this.mutes = { ...mutes };
  }

  resize() {
    if (!this.canvas || !this.ctx) return;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = rect.width;
    this.height = rect.height;
    this.canvas.width = Math.round(rect.width * dpr);
    this.canvas.height = Math.round(rect.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  _freqToX(freq, padX, plotW) {
    const ratio = Math.log(freq / MIN_FREQ) / Math.log(MAX_FREQ / MIN_FREQ);
    return padX + Math.max(0, Math.min(1, ratio)) * plotW;
  }

  _tick(ts) {
    const dt = Math.min(0.05, Math.max(0, (ts - this.lastTs) / 1000));
    this.lastTs = ts;

    const tel = this.playing && this.getAudioTelemetry ? this.getAudioTelemetry() : null;
    const attack = Math.min(1, dt * 16);
    const decay = Math.min(1, dt * 7.5);
    const peakDecay = dt * 0.24;

    if (tel && tel.freqBytes) {
      const freqBytes = tel.freqBytes;
      const nyquist = (tel.sampleRate || 48000) * 0.5;
      const binCount = freqBytes.length;

      for (let i = 0; i < NUM_BARS; i++) {
        const fLo = MIN_FREQ * Math.pow(MAX_FREQ / MIN_FREQ, i / NUM_BARS);
        const fHi = MIN_FREQ * Math.pow(MAX_FREQ / MIN_FREQ, (i + 1) / NUM_BARS);
        const b0 = Math.max(1, Math.floor((fLo / nyquist) * binCount));
        const b1 = Math.min(binCount - 1, Math.max(b0, Math.ceil((fHi / nyquist) * binCount)));

        let maxVal = 0;
        let sumVal = 0;
        for (let b = b0; b <= b1; b++) {
          const v = freqBytes[b] / 255;
          if (v > maxVal) maxVal = v;
          sumVal += v;
        }
        const avgVal = sumVal / Math.max(1, b1 - b0 + 1);
        const raw = 0.6 * maxVal + 0.4 * avgVal;
        // Soft headroom curve caps loud mastered mixes around ~80% Y-axis height cleanly
        const shaped = Math.pow(raw, 1.18) * 0.80;
        const rate = shaped > this.bars[i] ? attack : decay;
        this.bars[i] += (shaped - this.bars[i]) * rate;
        this.peaks[i] = Math.max(this.bars[i], Math.max(0, this.peaks[i] - peakDecay));
      }
    } else {
      for (let i = 0; i < NUM_BARS; i++) {
        this.bars[i] *= Math.max(0, 1 - decay);
        this.peaks[i] = Math.max(0, this.peaks[i] - peakDecay);
      }
    }

    this.render();
    requestAnimationFrame((t) => this._tick(t));
  }

  render() {
    const ctx = this.ctx;
    if (!ctx) return;
    if (this.width <= 0 || this.height <= 0) {
      this.resize();
      if (this.width <= 0 || this.height <= 0) return;
    }

    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const gridColor = isLight ? 'rgba(26, 26, 26, 0.1)' : 'rgba(255, 255, 255, 0.08)';
    const labelColor = isLight ? 'rgba(26, 26, 26, 0.45)' : 'rgba(255, 255, 255, 0.4)';
    const brand = '#e34c10';
    const brandSoft = isLight ? '#e34c10' : '#ff8f5c';

    const padX = 10;
    const padTop = 8;
    const padBot = 15;
    const plotW = Math.max(20, this.width - padX * 2);
    const plotH = Math.max(18, this.height - padTop - padBot);

    ctx.clearRect(0, 0, this.width, this.height);

    // Highlight active stem attenuation zones subtly in background
    const x185 = this._freqToX(185, padX, plotW);
    const x4600 = this._freqToX(4600, padX, plotW);

    if (this.mutes.bass) {
      ctx.fillStyle = isLight ? 'rgba(227, 76, 16, 0.1)' : 'rgba(227, 76, 16, 0.12)';
      ctx.fillRect(padX, padTop, Math.max(0, x185 - padX), plotH);
    }
    if (this.mutes.vocals || this.mutes.other) {
      ctx.fillStyle = isLight ? 'rgba(227, 76, 16, 0.07)' : 'rgba(227, 76, 16, 0.08)';
      ctx.fillRect(x185, padTop, Math.max(0, x4600 - x185), plotH);
    }
    if (this.mutes.drums) {
      ctx.fillStyle = isLight ? 'rgba(227, 76, 16, 0.08)' : 'rgba(227, 76, 16, 0.1)';
      ctx.fillRect(x4600, padTop, Math.max(0, padX + plotW - x4600), plotH);
    }

    // Frequency vertical grid & labels
    ctx.font = '500 8.5px "IBM Plex Mono", Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    for (let i = 0; i < AXIS_FREQS.length; i++) {
      const x = Math.round(this._freqToX(AXIS_FREQS[i], padX, plotW)) + 0.5;
      ctx.strokeStyle = gridColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, padTop + plotH);
      ctx.stroke();

      ctx.fillStyle = labelColor;
      ctx.fillText(AXIS_LABELS[i], x, this.height - 2);
    }

    // Horizontal reference lines
    for (const frac of [0.33, 0.66, 1.0]) {
      const y = Math.round(padTop + plotH * frac) + 0.5;
      ctx.strokeStyle = gridColor;
      ctx.beginPath();
      ctx.moveTo(padX, y);
      ctx.lineTo(padX + plotW, y);
      ctx.stroke();
    }

    // Draw logarithmic spectral bars
    const stepW = plotW / NUM_BARS;
    const barW = Math.max(1.5, stepW - 1.5);

    for (let i = 0; i < NUM_BARS; i++) {
      const val = this.bars[i];
      const h = val * plotH;
      const x = padX + i * stepW;
      const y = padTop + plotH - h;

      if (h > 0.5) {
        ctx.fillStyle = isLight ? 'rgba(227, 76, 16, 0.42)' : 'rgba(255, 107, 44, 0.46)';
        ctx.fillRect(x, y, barW, h);
        ctx.fillStyle = brandSoft;
        ctx.fillRect(x, y, barW, Math.min(2, h));
      }
    }

    // Smooth peak-hold spectral contour curve
    ctx.beginPath();
    for (let i = 0; i < NUM_BARS; i++) {
      const px = padX + (i + 0.5) * stepW;
      const py = padTop + plotH - this.peaks[i] * plotH;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = brand;
    ctx.lineWidth = 1.35;
    ctx.stroke();
  }
}
