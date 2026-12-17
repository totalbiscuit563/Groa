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
   */
  constructor({ wireframeCanvas, halftoneCanvas }) {
    this.wireCanvas = wireframeCanvas;
    this.eyeCanvas = halftoneCanvas;
    this.wireCtx = wireframeCanvas ? wireframeCanvas.getContext('2d') : null;
    this.eyeCtx = halftoneCanvas ? halftoneCanvas.getContext('2d') : null;

    this.theme = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
    this.playing = false;
    this.tempo = 1.0;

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
    const speed = this.playing ? 1.8 * this.tempo : 0.6;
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

    const cols = 22;
    const rows = 15;
    const cx = this.pointer.active ? (this.pointer.x - 0.5) * 2.0 : Math.sin(this.phase * 0.45) * 0.28;
    const cy = this.pointer.active ? (this.pointer.y - 0.5) * 1.4 : Math.cos(this.phase * 0.35) * 0.2;
    const mode = this.meshModeIdx;

    const pts = [];
    for (let r = 0; r < rows; r++) {
      const rowPts = [];
      const v = r / (rows - 1);
      const depthScale = 0.46 + v * 0.72;
      const baseY = height * (0.2 + v * 0.74);

      for (let c = 0; c < cols; c++) {
        const u = (c / (cols - 1)) * 2 - 1;
        const dx = u - cx;
        const dy = (v * 2 - 1) - cy;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const angle = Math.atan2(dy, dx);

        let disp = 0;
        if (mode === 0) {
          // Gravity well + radial ripple
          disp =
            -Math.exp(-dist * dist * 3.8) * (this.playing ? 34 : 22) +
            Math.sin(dist * 7.5 - this.phase * 2.6) * (this.playing ? 11 : 5) * Math.exp(-dist * 0.7);
        } else if (mode === 1) {
          // Spiral vortex torsion
          disp = Math.sin(angle * 3 + dist * 6 - this.phase * 2.8) * 18 * Math.exp(-dist * 0.45);
        } else if (mode === 2) {
          // Dual-source wave interference
          const d2 = Math.hypot(u + cx * 0.6, v * 2 - 1 + cy * 0.6);
          disp = (Math.sin(dist * 9 - this.phase * 3) + Math.sin(d2 * 9 - this.phase * 2.5)) * 9;
        } else {
          // Traveling ocean crest
          disp = Math.sin(u * 4.2 + this.phase * 2.2) * Math.cos(v * 3.4 - this.phase * 1.4) * 17;
        }

        // Add click shockwave ripples
        for (const rip of this.ripples) {
          const rd = Math.hypot(u - rip.u, v * 2 - 1 - rip.v);
          const waveFront = rip.age * 2.4;
          const ring = Math.exp(-Math.pow(rd - waveFront, 2) * 18);
          const fade = Math.max(0, 1 - rip.age / 1.8);
          disp -= ring * rip.amp * fade;
        }

        const sx = width * 0.5 + u * (width * 0.48) * depthScale;
        const sy = baseY + disp * depthScale;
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

    // Harmonic Lissajous orbit
    ctx.save();
    ctx.strokeStyle = orange;
    ctx.lineWidth = 1.45;
    ctx.beginPath();
    const steps = 110;
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * Math.PI * 2;
      const x = cx + Math.sin(this.curFx * t + this.phase * 0.75 + pointerDelta) * maxR * 0.72;
      const y = cy + Math.sin(this.curFy * t) * maxR * 0.72;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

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

    // Sweeping cursor dot
    const dotA = this.phase * 1.15 + pointerDelta;
    const dx = cx + Math.cos(dotA) * maxR * 0.94;
    const dy = cy + Math.sin(dotA) * maxR * 0.94;
    ctx.fillStyle = orange;
    ctx.beginPath();
    ctx.arc(dx, dy, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}
