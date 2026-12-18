/**
 * Interactive Ambient Telemetry Canvases:
 * 1. Signal Mesh (#wireframeCanvas):
 *    - Pointer move pulls the gravity well
 *    - Click spawns expanding shockwave ripples & cycles 3D field topologies
 * 2. Phase Scope (#halftoneEyeCanvas):
 *    - Pointer move shifts harmonic phase angle
 *    - Click fires a sonar ping ring & morphs through musical Lissajous ratios
 */

const MESH_MODES = ['GRAVITY', 'VORTEX', 'INTERFERE', 'CREST'];
const HARMONIC_RATIOS = [
  { fx: 3, fy: 2, label: '3:2' },
  { fx: 4, fy: 3, label: '4:3' },
  { fx: 5, fy: 4, label: '5:4' },
  { fx: 7, fy: 4, label: '7:4' },
  { fx: 1, fy: 1, label: '1:1' },
];

export class VibeArtController {
  /**
   * @param {object} opts
   * @param {HTMLCanvasElement} opts.wireframeCanvas
   * @param {HTMLCanvasElement} opts.halftoneCanvas
   * @param {() => (object | null)} [opts.getAudioTelemetry]
   */
  constructor({ wireframeCanvas, halftoneCanvas, getAudioTelemetry = null }) {
    this.wireCanvas = wireframeCanvas;
    this.eyeCanvas = halftoneCanvas;
    this.getAudioTelemetry = getAudioTelemetry;
    this.wireCtx = wireframeCanvas ? wireframeCanvas.getContext('2d') : null;
    this.eyeCtx = halftoneCanvas ? halftoneCanvas.getContext('2d') : null;

    this.theme = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
    this.playing = false;
    this.tempo = 1.0;

    // Live audio telemetry envelopes
    this.cols = 22;
    this.rows = 15;
    this.smoothBands = new Float32Array(this.cols);
    this.waterfall = Array.from({ length: this.rows }, () => new Float32Array(this.cols));
    this._waterfallAccum = 0;
    this.smoothBass = 0;
    this.smoothMid = 0;
    this.smoothHigh = 0;
    this.smoothRms = 0;
    this.smoothCentroid = 0.35;
    this.smoothCorr = 1;
    this.latestTelemetry = null;

    // Interactive Signal Mesh state
    this.pointer = { x: 0.5, y: 0.5, active: false };
    this.meshModeIdx = 0;
    this.ripples = []; // { u, v, age, amp }

    // Interactive Phase Scope state
    this.eyePointer = { x: 0.5, y: 0.5, active: false };
    this.ratioIdx = 0;
    this.curFx = 3;
    this.curFy = 2;
    this.pings = []; // { age }

    this.phase = 0;
    this.lastTs = performance.now();
    this.eyeCache = null;
    this.eyeCacheKey = '';

    this._bindEvents();
    this._renderEye();
    requestAnimationFrame((ts) => this._tick(ts));
  }

  setTheme(theme) {
    this.theme = theme === 'light' ? 'light' : 'dark';
    this.eyeCache = null;
    this._renderEye();
  }

  setPlayback(playing, tempo) {
    this.playing = Boolean(playing);
    this.tempo = tempo || 1.0;
  }

  _bindEvents() {
    if (this.wireCanvas) {
      this.wireCanvas.addEventListener('pointermove', (e) => {
        const r = this.wireCanvas.getBoundingClientRect();
        this.pointer.x = (e.clientX - r.left) / Math.max(1, r.width);
        this.pointer.y = (e.clientY - r.top) / Math.max(1, r.height);
        this.pointer.active = true;
      });
      this.wireCanvas.addEventListener('pointerleave', () => {
        this.pointer.active = false;
      });
      this.wireCanvas.addEventListener('click', (e) => {
        const r = this.wireCanvas.getBoundingClientRect();
        const nx = (e.clientX - r.left) / Math.max(1, r.width);
        const ny = (e.clientY - r.top) / Math.max(1, r.height);
        this.ripples.push({
          u: nx * 2 - 1,
          v: ny * 2 - 1,
          age: 0,
          amp: 30,
        });
        this.meshModeIdx = (this.meshModeIdx + 1) % MESH_MODES.length;
      });
    }

    if (this.eyeCanvas) {
      this.eyeCanvas.addEventListener('pointermove', (e) => {
        const r = this.eyeCanvas.getBoundingClientRect();
        this.eyePointer.x = (e.clientX - r.left) / Math.max(1, r.width);
        this.eyePointer.y = (e.clientY - r.top) / Math.max(1, r.height);
        this.eyePointer.active = true;
      });
      this.eyeCanvas.addEventListener('pointerleave', () => {
        this.eyePointer.active = false;
      });
      this.eyeCanvas.addEventListener('click', () => {
        this.ratioIdx = (this.ratioIdx + 1) % HARMONIC_RATIOS.length;
        this.pings.push({ age: 0 });
      });
    }

    const ro = new ResizeObserver(() => {
      this.eyeCache = null;
      this._renderEye();
    });
    if (this.wireCanvas) ro.observe(this.wireCanvas);
    if (this.eyeCanvas) ro.observe(this.eyeCanvas);
  }

  _size(canvas, ctx) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { width: w, height: h };
  }

  _tick(ts) {
    const dt = Math.min(0.05, (ts - this.lastTs) / 1000);
    this.lastTs = ts;

    const tel = this.playing && this.getAudioTelemetry ? this.getAudioTelemetry() : null;
    this.latestTelemetry = tel;
    const attack = Math.min(1, dt * 16);
    const decay = Math.min(1, dt * 6);

    if (tel) {
      for (let i = 0; i < this.cols; i++) {
        const targetVal = tel.bands[i] || 0;
        const rate = targetVal > this.smoothBands[i] ? attack : decay;
        this.smoothBands[i] += (targetVal - this.smoothBands[i]) * rate;
      }
      this.smoothBass += (tel.bass - this.smoothBass) * attack;
      this.smoothMid += (tel.mid - this.smoothMid) * attack;
      this.smoothHigh += (tel.high - this.smoothHigh) * attack;
      this.smoothRms += (tel.rms - this.smoothRms) * attack;
      this.smoothCentroid += (tel.centroid - this.smoothCentroid) * decay;
      this.smoothCorr += (tel.corr - this.smoothCorr) * decay;
    } else {
      for (let i = 0; i < this.cols; i++) {
        this.smoothBands[i] *= Math.max(0, 1 - decay);
      }
      this.smoothBass *= Math.max(0, 1 - decay);
      this.smoothMid *= Math.max(0, 1 - decay);
      this.smoothHigh *= Math.max(0, 1 - decay);
      this.smoothRms *= Math.max(0, 1 - decay);
      this.smoothCorr += (1 - this.smoothCorr) * decay;
    }

    // Scroll live spectrum waterfall back through Signal Mesh rows (~24 Hz)
    this._waterfallAccum += dt;
    if (this._waterfallAccum >= 0.04) {
      this._waterfallAccum = 0;
      for (let r = 0; r < this.rows - 1; r++) {
        this.waterfall[r].set(this.waterfall[r + 1]);
      }
      this.waterfall[this.rows - 1].set(this.smoothBands);
    }

    const speed = (this.playing ? 0.65 * this.tempo + this.smoothRms * 0.18 : 0.42);
    this.phase += dt * speed;

    // Advance & prune shockwave ripples
    for (let i = this.ripples.length - 1; i >= 0; i--) {
      this.ripples[i].age += dt;
      if (this.ripples[i].age > 1.8) this.ripples.splice(i, 1);
    }

    // Advance & prune sonar pings
    for (let i = this.pings.length - 1; i >= 0; i--) {
      this.pings[i].age += dt;
      if (this.pings[i].age > 1.1) this.pings.splice(i, 1);
    }

    // Smoothly morph harmonic frequencies
    const target = HARMONIC_RATIOS[this.ratioIdx];
    this.curFx += (target.fx - this.curFx) * Math.min(1, dt * 8);
    this.curFy += (target.fy - this.curFy) * Math.min(1, dt * 8);

    this._renderWireframe();
    this._renderEye();
    requestAnimationFrame((t) => this._tick(t));
  }

  _renderWireframe() {
    if (!this.wireCanvas || !this.wireCtx) return;
    const ctx = this.wireCtx;
    const { width, height } = this._size(this.wireCanvas, ctx);
    if (width < 10 || height < 10) return;

    const isLight = this.theme === 'light';
    const orange = isLight ? '#f25c1f' : '#ff6b2c';
    const pale = isLight ? 'rgba(15, 23, 42, 0.16)' : 'rgba(238, 241, 246, 0.16)';

    ctx.clearRect(0, 0, width, height);

    const cols = this.cols;
    const rows = this.rows;
    const cx = this.pointer.active ? (this.pointer.x - 0.5) * 2.0 : Math.sin(this.phase * 0.45) * 0.28;
    const cy = this.pointer.active ? (this.pointer.y - 0.5) * 1.4 : Math.cos(this.phase * 0.35) * 0.2;
    const mode = this.meshModeIdx;

    // Uniform aspect scale so mesh stays crisp and never stretches in tall or wide panes
    const meshScale = Math.min(width * 0.92, height * 1.25);
    const halfW = meshScale * 0.46;
    const halfH = Math.min(height * 0.36, meshScale * 0.31);
    const dispScale = Math.max(0.42, Math.min(1.1, meshScale / 220));
    const hasAudio = this.playing && this.smoothRms > 0.005;

    const pts = [];
    for (let r = 0; r < rows; r++) {
      const rowPts = [];
      const v = r / (rows - 1);
      const depthScale = 0.5 + v * 0.64;
      const baseY = height * 0.56 + (v - 0.5) * 2 * halfH;

      for (let c = 0; c < cols; c++) {
        const u = (c / (cols - 1)) * 2 - 1;
        const dx = u - cx;
        const dy = (v * 2 - 1) - cy;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const angle = Math.atan2(dy, dx);

        const specEnergy = this.waterfall[r][c] || 0;
        let disp = -specEnergy * (this.playing ? 52 : 18);

        if (mode === 0) {
          // Spectrum terrain + gravity well
          const well = this.pointer.active ? -Math.exp(-dist * dist * 3.8) * 22 : 0;
          const ambient = hasAudio
            ? Math.sin(dist * 6 - this.phase * 2.2) * (3 + this.smoothBass * 7) * Math.exp(-dist * 0.8)
            : (-Math.exp(-dist * dist * 3.8) * 18 + Math.sin(dist * 7.5 - this.phase * 2.6) * 4 * Math.exp(-dist * 0.7));
          disp += well + ambient;
        } else if (mode === 1) {
          // Spiral vortex modulated by spectral energy
          const twist = 10 + this.smoothMid * 16;
          disp += Math.sin(angle * 3 + dist * 6 - this.phase * 2.8) * twist * Math.exp(-dist * 0.45);
        } else if (mode === 2) {
          // Dual-source bass vs treble interference
          const d2 = Math.hypot(u + cx * 0.6, v * 2 - 1 + cy * 0.6);
          const amp = 5 + (this.smoothBass + this.smoothHigh) * 8;
          disp += (Math.sin(dist * 9 - this.phase * 3) + Math.sin(d2 * 9 - this.phase * 2.5)) * amp;
        } else {
          // Traveling spectral crest
          disp += Math.sin(u * 4.2 + this.phase * 2.2) * Math.cos(v * 3.4 - this.phase * 1.4) * (8 + this.smoothRms * 12);
        }

        // Add click shockwave ripples
        for (const rip of this.ripples) {
          const rd = Math.hypot(u - rip.u, v * 2 - 1 - rip.v);
          const waveFront = rip.age * 2.4;
          const ring = Math.exp(-Math.pow(rd - waveFront, 2) * 18);
          const fade = Math.max(0, 1 - rip.age / 1.8);
          disp -= ring * rip.amp * fade;
        }

        const sx = width * 0.5 + u * halfW * depthScale;
        const sy = baseY + disp * dispScale * depthScale;
        rowPts.push([sx, sy]);
      }
      pts.push(rowPts);
    }

    ctx.lineWidth = 1;
    ctx.strokeStyle = pale;
    for (let c = 0; c < cols; c++) {
      ctx.beginPath();
      for (let r = 0; r < rows; r++) {
        const [x, y] = pts[r][c];
        if (r === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    ctx.strokeStyle = orange;
    ctx.lineWidth = 1.15;
    for (let r = 0; r < rows; r++) {
      ctx.beginPath();
      for (let c = 0; c < cols; c++) {
        const [x, y] = pts[r][c];
        if (c === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  }

  _buildEyeCache(width, height) {
    const off = document.createElement('canvas');
    off.width = width;
    off.height = height;
    const ctx = off.getContext('2d');

    const isLight = this.theme === 'light';
    const ink = isLight ? 'rgba(15, 23, 42, 0.34)' : 'rgba(238, 241, 246, 0.32)';

    ctx.clearRect(0, 0, width, height);

    const cx = width * 0.5;
    const cy = height * 0.5;
    const maxR = Math.min(width, height) * 0.42;

    ctx.strokeStyle = ink;
    ctx.lineWidth = 1;
    for (const frac of [0.32, 0.62, 0.94]) {
      ctx.beginPath();
      ctx.arc(cx, cy, maxR * frac, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.moveTo(cx - maxR, cy);
    ctx.lineTo(cx + maxR, cy);
    ctx.moveTo(cx, cy - maxR);
    ctx.lineTo(cx, cy + maxR);
    const diagR = maxR * 0.707;
    ctx.moveTo(cx - diagR, cy - diagR);
    ctx.lineTo(cx + diagR, cy + diagR);
    ctx.moveTo(cx + diagR, cy - diagR);
    ctx.lineTo(cx - diagR, cy + diagR);
    ctx.stroke();

    this.eyeCache = off;
    this.eyeCacheKey = `${this.theme}:${width}x${height}`;
  }

  _renderEye() {
    if (!this.eyeCanvas || !this.eyeCtx) return;
    const ctx = this.eyeCtx;
    const { width, height } = this._size(this.eyeCanvas, ctx);
    if (width < 10 || height < 10) return;

    const key = `${this.theme}:${width}x${height}`;
    if (!this.eyeCache || this.eyeCacheKey !== key) {
      this._buildEyeCache(width, height);
    }

    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(this.eyeCache, 0, 0, width, height);

    const cx = width * 0.5;
    const cy = height * 0.5;
    const maxR = Math.min(width, height) * 0.42;
    const orange = this.theme === 'light' ? '#e34c10' : '#ff6b2c';
    const pointerDelta = this.eyePointer.active ? (this.eyePointer.x - 0.5) * 3.2 : 0;
    const isLight = this.theme === 'light';

    // Harmonic Lissajous orbit driven gently by spectral energy & centroid
    ctx.save();
    const orbitScale = 0.54 + Math.min(0.28, this.smoothRms * 0.28 + (this.playing ? 0.08 : 0.14));
    ctx.strokeStyle = this.latestTelemetry
      ? (isLight ? 'rgba(227, 76, 16, 0.44)' : 'rgba(255, 107, 44, 0.48)')
      : orange;
    ctx.lineWidth = this.latestTelemetry ? 1.35 : 1.5;
    ctx.beginPath();
    const steps = 110;
    const fxMod = this.curFx + (this.playing ? this.smoothHigh * 0.12 : 0);
    const fyMod = this.curFy + (this.playing ? this.smoothBass * 0.09 : 0);
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * Math.PI * 2;
      const x = cx + Math.sin(fxMod * t + this.phase * 0.75 + pointerDelta) * maxR * orbitScale;
      const y = cy + Math.sin(fyMod * t) * maxR * orbitScale;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Real-time stereo M/S goniometer vector scope: high-gain bold trace with soft-knee reticle ceiling
    const tel = this.latestTelemetry;
    if (tel && tel.timeL && tel.timeR) {
      const tL = tel.timeL;
      const tR = tel.timeR;
      const n = tL.length;
      const scopeGain = (1.55 * maxR) / Math.max(0.52, 0.44 + this.smoothRms * 0.48);
      const maxVecR = maxR * 0.94;
      ctx.strokeStyle = orange;
      ctx.lineWidth = 1.65;
      ctx.beginPath();
      let smX = 0;
      let smY = 0;
      for (let i = 0; i < n; i += 2) {
        const l = tL[i];
        const r = tR[i];
        // Rotate 45 deg: vertical = Mono (L+R), horizontal = Side (L-R)
        let dx = (l - r) * 0.707 * scopeGain;
        let dy = -(l + r) * 0.707 * scopeGain;
        const rad = Math.hypot(dx, dy);
        if (rad > maxVecR) {
          const softR = maxVecR * Math.tanh(rad / maxVecR);
          const s = softR / rad;
          dx *= s;
          dy *= s;
        }
        if (i === 0) {
          smX = dx;
          smY = dy;
          ctx.moveTo(cx + smX, cy + smY);
        } else {
          smX += (dx - smX) * 0.86;
          smY += (dy - smY) * 0.86;
          ctx.lineTo(cx + smX, cy + smY);
        }
      }
      ctx.stroke();
    }

    // Expanding sonar ping rings from clicks
    for (const ping of this.pings) {
      const p = ping.age / 1.1;
      const rad = maxR * (0.18 + p * 0.92);
      ctx.strokeStyle = `rgba(255, 107, 44, ${Math.max(0, 1 - p)})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Phase correlation / centroid dot around perimeter
    const corrAngle = this.playing
      ? (-Math.PI * 0.5 + (1 - this.smoothCorr) * Math.PI * 0.45 + pointerDelta * 0.4)
      : (this.phase * 1.15 + pointerDelta);
    const dx = cx + Math.cos(corrAngle) * maxR * 0.94;
    const dy = cy + Math.sin(corrAngle) * maxR * 0.94;
    ctx.fillStyle = orange;
    ctx.beginPath();
    ctx.arc(dx, dy, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}
