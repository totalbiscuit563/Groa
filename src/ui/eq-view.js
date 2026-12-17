/**
 * Interactive 4-Band Parametric EQ curve visualizer and node controller.
 * Plots real analytical biquad frequency response (20Hz - 18kHz) and supports
 * dragging handles for Frequency/Gain plus wheel/Q fine-tuning.
 */

const MIN_FREQ = 20;
const MAX_FREQ = 18000;
const MIN_DB = -15;
const MAX_DB = 15;
const GRID_FREQS = [50, 100, 250, 500, 1000, 2000, 5000, 10000];
const GRID_LABELS = ['50', '100', '250', '500', '1k', '2k', '5k', '10k'];

export function computeBiquadMagnitudeDb(band, freqHz, sampleRate = 48000) {
  if (!band || Math.abs(band.gain) < 0.001) return 0;
  const fs = Math.max(22050, sampleRate || 48000);
  const f0 = Math.max(20, Math.min(fs * 0.45, band.freq));
  const q = Math.max(0.2, Math.min(12, band.q || 1.0));
  const A = Math.pow(10, band.gain / 40);
  const w0 = (2 * Math.PI * f0) / fs;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * q);

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1;
  let a1 = 0;
  let a2 = 0;

  if (band.type === 'lowshelf') {
    const beta = (sinW0 / q) * Math.sqrt(A);
    b0 = A * ((A + 1) - (A - 1) * cosW0 + beta);
    b1 = 2 * A * ((A - 1) - (A + 1) * cosW0);
    b2 = A * ((A + 1) - (A - 1) * cosW0 - beta);
    a0 = (A + 1) + (A - 1) * cosW0 + beta;
    a1 = -2 * ((A - 1) + (A + 1) * cosW0);
    a2 = (A + 1) + (A - 1) * cosW0 - beta;
  } else if (band.type === 'highshelf') {
    const beta = (sinW0 / q) * Math.sqrt(A);
    b0 = A * ((A + 1) + (A - 1) * cosW0 + beta);
    b1 = -2 * A * ((A - 1) + (A + 1) * cosW0);
    b2 = A * ((A + 1) + (A - 1) * cosW0 - beta);
    a0 = (A + 1) - (A - 1) * cosW0 + beta;
    a1 = 2 * ((A - 1) - (A + 1) * cosW0);
    a2 = (A + 1) - (A - 1) * cosW0 - beta;
  } else {
    // Peaking EQ
    b0 = 1 + alpha * A;
    b1 = -2 * cosW0;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cosW0;
    a2 = 1 - alpha / A;
  }

  const w = (2 * Math.PI * freqHz) / fs;
  const cw = Math.cos(w);
  const sw = Math.sin(w);
  const c2w = Math.cos(2 * w);
  const s2w = Math.sin(2 * w);

  const numRe = (b0 + b1 * cw + b2 * c2w) / a0;
  const numIm = (-b1 * sw - b2 * s2w) / a0;
  const denRe = 1 + (a1 / a0) * cw + (a2 / a0) * c2w;
  const denIm = -(a1 / a0) * sw - (a2 / a0) * s2w;

  const numMagSq = numRe * numRe + numIm * numIm;
  const denMagSq = Math.max(1e-12, denRe * denRe + denIm * denIm);
  return 10 * Math.log10(Math.max(1e-12, numMagSq / denMagSq));
}

export class EqView {
  /**
   * @param {object} opts
   * @param {HTMLCanvasElement} opts.canvas
   * @param {(index: number, patch: object) => void} opts.onBandChange
   * @param {(index: number) => void} [opts.onSelectBand]
   */
  constructor({ canvas, onBandChange, onSelectBand }) {
    this.canvas = canvas;
    this.ctx = canvas ? canvas.getContext('2d') : null;
    this.onBandChange = onBandChange;
    this.onSelectBand = onSelectBand;

    this.width = 0;
    this.height = 0;
    this.bands = [];
    this.enabled = true;
    this.sampleRate = 48000;
    this.selectedBand = 1;
    this.dragBand = -1;

    if (this.canvas) {
      this._onResize = () => {
        this.resize();
        this.render();
      };
      this._ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(this._onResize) : null;
      this._ro?.observe(this.canvas);
      window.addEventListener('resize', this._onResize);
      this._bindPointerEvents();
      this.resize();
    }
  }

  setState({ enabled, bands, sampleRate, selectedBand }) {
    this.enabled = Boolean(enabled);
    if (Array.isArray(bands)) this.bands = bands;
    if (sampleRate) this.sampleRate = sampleRate;
    if (typeof selectedBand === 'number') this.selectedBand = selectedBand;
    this.render();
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

  _freqToX(freq) {
    const padX = 14;
    const w = Math.max(20, this.width - padX * 2);
    const ratio = Math.log(freq / MIN_FREQ) / Math.log(MAX_FREQ / MIN_FREQ);
    return padX + Math.max(0, Math.min(1, ratio)) * w;
  }

  _xToFreq(x) {
    const padX = 14;
    const w = Math.max(20, this.width - padX * 2);
    const ratio = Math.max(0, Math.min(1, (x - padX) / w));
    return MIN_FREQ * Math.pow(MAX_FREQ / MIN_FREQ, ratio);
  }

  _dbToY(db) {
    const padY = 12;
    const h = Math.max(20, this.height - padY * 2);
    const ratio = (MAX_DB - db) / (MAX_DB - MIN_DB);
    return padY + Math.max(0, Math.min(1, ratio)) * h;
  }

  _yToDb(y) {
    const padY = 12;
    const h = Math.max(20, this.height - padY * 2);
    const ratio = Math.max(0, Math.min(1, (y - padY) / h));
    return MAX_DB - ratio * (MAX_DB - MIN_DB);
  }

  _hitBand(x, y) {
    let bestIdx = -1;
    let bestDist = 20;
    for (let i = 0; i < this.bands.length; i++) {
      const bx = this._freqToX(this.bands[i].freq);
      const by = this._dbToY(this.bands[i].gain);
      const d = Math.hypot(x - bx, y - by);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  _bindPointerEvents() {
    this.canvas.addEventListener('pointerdown', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      let hit = this._hitBand(x, y);
      if (hit < 0 && this.bands.length > 0) {
        // Snap nearest band by horizontal frequency
        let minDx = Infinity;
        for (let i = 0; i < this.bands.length; i++) {
          const dx = Math.abs(x - this._freqToX(this.bands[i].freq));
          if (dx < minDx) {
            minDx = dx;
            hit = i;
          }
        }
      }
      if (hit >= 0) {
        this.dragBand = hit;
        this.selectedBand = hit;
        this.onSelectBand?.(hit);
        this.canvas.setPointerCapture(e.pointerId);
        this.onBandChange?.(hit, {
          freq: Math.round(this._xToFreq(x)),
          gain: Math.round(this._yToDb(y) * 10) / 10,
        });
      }
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (this.dragBand < 0) return;
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      this.onBandChange?.(this.dragBand, {
        freq: Math.round(this._xToFreq(x)),
        gain: Math.round(this._yToDb(y) * 10) / 10,
      });
    });

    const end = () => { this.dragBand = -1; };
    this.canvas.addEventListener('pointerup', end);
    this.canvas.addEventListener('pointercancel', end);

    this.canvas.addEventListener('dblclick', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const hit = this._hitBand(e.clientX - rect.left, e.clientY - rect.top);
      if (hit >= 0) {
        this.onBandChange?.(hit, { gain: 0 });
      }
    });

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const band = this.bands[this.selectedBand];
        if (!band) return;
        const delta = e.deltaY < 0 ? 0.15 : -0.15;
        this.onBandChange?.(this.selectedBand, {
          q: Math.max(0.3, Math.min(8.0, band.q + delta)),
        });
      },
      { passive: false }
    );
  }

  render() {
    const ctx = this.ctx;
    if (!ctx) return;
    if (this.width <= 0 || this.height <= 0) {
      this.resize();
      if (this.width <= 0 || this.height <= 0) return;
    }

    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const gridStroke = isLight ? 'rgba(26, 26, 26, 0.1)' : 'rgba(255, 255, 255, 0.08)';
    const zeroStroke = isLight ? 'rgba(26, 26, 26, 0.22)' : 'rgba(255, 255, 255, 0.2)';
    const labelColor = isLight ? 'rgba(26, 26, 26, 0.48)' : 'rgba(255, 255, 255, 0.42)';
    const brand = '#e34c10';
    const brandSoft = isLight ? '#e34c10' : '#ff8f5c';

    ctx.clearRect(0, 0, this.width, this.height);

    // Frequency vertical grid
    ctx.font = '500 9px "IBM Plex Mono", Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    for (let i = 0; i < GRID_FREQS.length; i++) {
      const x = Math.round(this._freqToX(GRID_FREQS[i])) + 0.5;
      ctx.strokeStyle = gridStroke;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, 8);
      ctx.lineTo(x, this.height - 14);
      ctx.stroke();

      ctx.fillStyle = labelColor;
      ctx.fillText(GRID_LABELS[i], x, this.height - 2);
    }

    // dB horizontal lines (+6, 0, -6)
    for (const db of [6, 0, -6]) {
      const y = Math.round(this._dbToY(db)) + 0.5;
      ctx.strokeStyle = db === 0 ? zeroStroke : gridStroke;
      ctx.beginPath();
      ctx.moveTo(14, y);
      ctx.lineTo(this.width - 14, y);
      ctx.stroke();
    }

    if (this.bands.length === 0) return;

    const padX = 14;
    const plotW = Math.max(10, this.width - padX * 2);
    const steps = Math.min(180, Math.max(60, Math.round(plotW / 2)));
    const zeroY = this._dbToY(0);

    // Combined EQ magnitude curve
    const pts = [];
    for (let s = 0; s <= steps; s++) {
      const x = padX + (s / steps) * plotW;
      const f = this._xToFreq(x);
      let db = 0;
      if (this.enabled) {
        for (let b = 0; b < this.bands.length; b++) {
          db += computeBiquadMagnitudeDb(this.bands[b], f, this.sampleRate);
        }
      }
      pts.push({ x, y: this._dbToY(Math.max(MIN_DB, Math.min(MAX_DB, db))) });
    }

    // Fill area between curve and 0 dB line
    ctx.beginPath();
    ctx.moveTo(pts[0].x, zeroY);
    for (const p of pts) ctx.lineTo(p.x, p.y);
    ctx.lineTo(pts[pts.length - 1].x, zeroY);
    ctx.closePath();
    ctx.fillStyle = this.enabled
      ? (isLight ? 'rgba(227, 76, 16, 0.14)' : 'rgba(227, 76, 16, 0.2)')
      : 'rgba(128, 128, 128, 0.08)';
    ctx.fill();

    // Curve stroke
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.strokeStyle = this.enabled ? brandSoft : labelColor;
    ctx.lineWidth = 2;
    ctx.stroke();

    // Draw interactive handles (1..4)
    for (let i = 0; i < this.bands.length; i++) {
      const band = this.bands[i];
      const hx = this._freqToX(band.freq);
      const hy = this._dbToY(band.gain);
      const active = i === this.selectedBand;

      ctx.beginPath();
      ctx.arc(hx, hy, active ? 7 : 5.5, 0, Math.PI * 2);
      ctx.fillStyle = this.enabled
        ? (active ? brand : (isLight ? '#fdfdfd' : '#141925'))
        : labelColor;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = this.enabled ? brandSoft : labelColor;
      ctx.stroke();

      ctx.font = '600 9px "IBM Plex Mono", Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = active && this.enabled ? '#ffffff' : (isLight ? '#1a1a1a' : '#ffffff');
      ctx.fillText(String(i + 1), hx, hy + 0.5);
    }
  }
}
