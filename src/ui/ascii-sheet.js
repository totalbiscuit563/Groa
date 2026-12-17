/**
 * Moving ASCII Sheet Music canvas for the Groa Overview page.
 * Renders looping 5-line monospace staves, barlines, clefs, chords, ties,
 * beamed note groups, and subtle orange beat highlights.
 */

const CHORDS = ['Em9', 'Am11', 'D13', 'Gmaj7', 'Cmaj9', 'F#m7b5', 'B7alt', 'Em7'];
const DYNAMICS = ['p', 'mp', 'mf', 'cresc.', 'f', 'dim.', 'pp', 'espr.'];

// Deterministic melodic phrase pattern across 8 bars (steps inside/around 5-line staff: -1..9)
function buildMeasureTemplate(barIdx, isBass) {
  const seed = (barIdx * 17 + (isBass ? 7 : 3)) % 13;
  const notes = [];
  const stepPositions = [2, 6, 10, 14, 18, 22, 26];
  const phrase = isBass
    ? [8, 6, 4, 6, 2, 4, 6]
    : [6, 4, 3, 5, 2, 1, 3];

  for (let i = 0; i < stepPositions.length; i++) {
    const col = stepPositions[i];
    // Leave occasional rhythmic rests
    if ((barIdx + i) % 7 === 5) {
      notes.push({ col, row: 4, kind: 'rest' });
      continue;
    }
    const offset = ((seed + i * 3) % 5) - 2;
    const row = Math.max(-1, Math.min(9, phrase[i] + offset));
    const hasBeam = i < stepPositions.length - 1 && (barIdx + i) % 3 === 0;
    const accidental = (barIdx * 5 + i) % 11 === 0 ? '#' : ((barIdx + i * 3) % 13 === 0 ? 'b' : '');
    const kind = (i === 0 && barIdx % 2 === 0) ? 'half' : (hasBeam ? 'eighth' : 'quarter');
    notes.push({ col, row, kind, accidental, beamedNext: hasBeam });
  }
  return notes;
}

export class AsciiSheetController {
  /**
   * @param {HTMLCanvasElement | null} canvas
   */
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas ? canvas.getContext('2d') : null;
    this.active = Boolean(canvas && this.ctx);
    this.rafId = null;
    this.lastTs = 0;
    this.scrollPx = 0;
    this.width = 0;
    this.height = 0;
    this.pointer = { x: -9999, y: -9999, active: false };
    this.pulses = [];
    this.bars = Array.from({ length: 16 }, (_, i) => ({
      chord: CHORDS[i % CHORDS.length],
      dynamic: DYNAMICS[i % DYNAMICS.length],
      treble: buildMeasureTemplate(i, false),
      bass: buildMeasureTemplate(i, true),
    }));

    if (this.canvas) {
      this._onResize = () => this.resize();
      this._ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(this._onResize) : null;
      this._ro?.observe(this.canvas);
      window.addEventListener('resize', this._onResize);

      this.canvas.addEventListener('pointermove', (e) => {
        const rect = this.canvas.getBoundingClientRect();
        this.pointer.x = e.clientX - rect.left;
        this.pointer.y = e.clientY - rect.top;
        this.pointer.active = true;
      });
      this.canvas.addEventListener('pointerleave', () => {
        this.pointer.active = false;
      });
      this.canvas.addEventListener('pointerdown', (e) => {
        const rect = this.canvas.getBoundingClientRect();
        this.pulses.push({
          x: e.clientX - rect.left,
          y: e.clientY - rect.top,
          r: 8,
          alpha: 0.9,
        });
      });

      this.resize();
      this.start();
    }
  }

  setActive(isActive) {
    this.active = Boolean(isActive && this.canvas && this.ctx);
    if (this.active) {
      this.resize();
      this.start();
    } else if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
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

  start() {
    if (this.rafId || !this.active) return;
    this.lastTs = performance.now();
    const tick = (now) => {
      if (!this.active) {
        this.rafId = null;
        return;
      }
      const dt = Math.min(0.05, Math.max(0, (now - this.lastTs) / 1000));
      this.lastTs = now;
      this.scrollPx += dt * 36; // Smooth sheet-music drift speed (px/sec)
      this.render(now);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  render(nowMs = performance.now()) {
    const ctx = this.ctx;
    if (!ctx || this.width <= 0 || this.height <= 0) return;

    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const inkDim = isLight ? 'rgba(26, 26, 26, 0.22)' : 'rgba(255, 255, 255, 0.2)';
    const inkLine = isLight ? 'rgba(26, 26, 26, 0.14)' : 'rgba(255, 255, 255, 0.13)';
    const inkNote = isLight ? 'rgba(26, 26, 26, 0.56)' : 'rgba(255, 255, 255, 0.58)';
    const brandHot = '#e34c10';
    const brandSoft = isLight ? '#e34c10' : '#ff8f5c';

    ctx.clearRect(0, 0, this.width, this.height);

    const charW = 8.4;
    const lineStepY = 12;
    const staffBlockH = 152;
    const barCols = 30;
    const barPx = barCols * charW;
    const totalBars = this.bars.length;
    const loopPx = totalBars * barPx;

    ctx.font = '500 13px "IBM Plex Mono", Consolas, monospace';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';

    const staffCount = Math.max(2, Math.floor((this.height + 24) / staffBlockH));
    const totalHeight = staffCount * staffBlockH;
    const topStart = Math.round((this.height - totalHeight) / 2) + 34;

    // Advance and trim click pulse rings
    for (let p = this.pulses.length - 1; p >= 0; p--) {
      this.pulses[p].r += 4.2;
      this.pulses[p].alpha *= 0.94;
      if (this.pulses[p].alpha < 0.03) this.pulses.splice(p, 1);
    }

    const scanX = ((nowMs * 0.08) % (this.width + 240)) - 120;
    const clefWidthPx = 62;

    for (let s = 0; s < staffCount; s++) {
      const isBass = s % 2 === 1;
      const staffTopY = topStart + s * staffBlockH;
      const lineYs = [0, 2, 4, 6, 8].map((r) => staffTopY + (r / 2) * lineStepY);

      // Subtle continuous 5-line ASCII dashes clipped after clef block
      const speedMult = isBass ? 0.94 : 1.0;
      const offsetPx = ((this.scrollPx * speedMult) + s * 110) % loopPx;

      // Draw continuous 5-line staff across full width
      ctx.fillStyle = inkLine;
      const dashCols = Math.ceil(this.width / charW) + 2;
      const dashStr = '-'.repeat(dashCols);
      for (let l = 0; l < 5; l++) {
        ctx.fillText(dashStr, 0, lineYs[l]);
      }

      // Scrolling measures across viewport
      const startBar = Math.floor((offsetPx - clefWidthPx) / barPx) - 1;
      const endBar = Math.ceil((offsetPx + this.width) / barPx) + 1;

      for (let b = startBar; b <= endBar; b++) {
        const barIndex = ((b % totalBars) + totalBars) % totalBars;
        const bar = this.bars[barIndex];
        const barX = Math.round(b * barPx - offsetPx + clefWidthPx);
        if (barX + barPx < clefWidthPx - 20 || barX > this.width + 20) continue;

        // Measure barline & number
        const barNearScan = Math.abs(barX - scanX) < 90;
        ctx.fillStyle = barNearScan ? brandSoft : inkDim;
        for (let l = 0; l < 5; l++) {
          ctx.fillText(barIndex % 4 === 0 ? '||' : '|', barX, lineYs[l]);
        }

        // Measure index & chord above staff
        ctx.fillStyle = inkDim;
        ctx.fillText(String(barIndex + 1 + s * 8).padStart(2, '0'), barX + 6, staffTopY - 22);
        ctx.fillStyle = barNearScan ? brandHot : brandSoft;
        ctx.fillText(bar.chord, barX + 30, staffTopY - 22);

        // Dynamic cue below staff
        if (barIndex % 2 === 0) {
          ctx.fillStyle = inkDim;
          ctx.fillText(bar.dynamic, barX + 12, lineYs[4] + 22);
        }

        // Draw notes inside this measure
        const notes = isBass ? bar.bass : bar.treble;
        for (let n = 0; n < notes.length; n++) {
          const note = notes[n];
          const nx = barX + note.col * charW;
          if (nx < clefWidthPx - 8 || nx > this.width + 12) continue;

          const ny = staffTopY + (note.row / 2) * lineStepY;
          let glow = Math.max(0, 1 - Math.abs(nx - scanX) / 110);

          if (this.pointer.active) {
            const dist = Math.hypot(nx - this.pointer.x, ny - this.pointer.y);
            if (dist < 110) glow = Math.max(glow, 1 - dist / 110);
          }
          for (const pulse of this.pulses) {
            const dist = Math.abs(Math.hypot(nx - pulse.x, ny - pulse.y) - pulse.r);
            if (dist < 42) glow = Math.max(glow, pulse.alpha * (1 - dist / 42));
          }

          if (note.kind === 'rest') {
            ctx.fillStyle = glow > 0.35 ? brandSoft : inkDim;
            ctx.fillText('%', nx, lineYs[2]);
            continue;
          }

          // Ledger line for notes above/below staff
          if (note.row <= -1 || note.row >= 9) {
            ctx.fillStyle = inkDim;
            ctx.fillText('---', nx - charW * 0.7, ny);
          }

          // Accidental
          if (note.accidental) {
            ctx.fillStyle = glow > 0.35 ? brandHot : inkDim;
            ctx.fillText(note.accidental, nx - charW * 1.05, ny);
          }

          // Note head
          const headChar = note.kind === 'half' ? 'O' : (glow > 0.45 ? '@' : 'o');
          ctx.fillStyle = glow > 0.25 ? brandHot : inkNote;
          ctx.fillText(headChar, nx, ny);

          // Stem & beam
          const stemUp = note.row >= 4;
          const stemChar = '|';
          ctx.fillStyle = glow > 0.3 ? brandSoft : inkDim;
          if (stemUp) {
            ctx.fillText(stemChar, nx + charW * 0.55, ny - lineStepY * 0.9);
            ctx.fillText(stemChar, nx + charW * 0.55, ny - lineStepY * 1.8);
            if (note.beamedNext) {
              ctx.fillText('====', nx + charW * 0.65, ny - lineStepY * 2.1);
            }
          } else {
            ctx.fillText(stemChar, nx - charW * 0.15, ny + lineStepY * 0.9);
            ctx.fillText(stemChar, nx - charW * 0.15, ny + lineStepY * 1.8);
            if (note.beamedNext) {
              ctx.fillText('====', nx - charW * 0.1, ny + lineStepY * 2.1);
            }
          }
        }
      }

      // Fixed left ASCII clef & time-signature margin overlay
      ctx.fillStyle = isLight ? 'rgba(253, 253, 253, 0.92)' : 'rgba(13, 16, 23, 0.92)';
      ctx.fillRect(0, staffTopY - 14, clefWidthPx - 4, lineYs[4] - staffTopY + 30);

      ctx.fillStyle = brandSoft;
      ctx.fillText(isBass ? '|:F' : '|:G', 10, lineYs[1]);
      ctx.fillStyle = inkNote;
      ctx.fillText('4/4', 36, lineYs[1]);
      ctx.fillText('---', 36, lineYs[2]);
      ctx.fillText('4/4', 36, lineYs[3]);
    }
  }
}
