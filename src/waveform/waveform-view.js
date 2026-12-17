/**
 * High-DPI Ethereal Waveform + Overview Minimap Canvas View.
 * Handles rendering, zoom/pan, scrubbing, loop range dragging/trimming,
 * and marker pill placement, dragging, and inline rename triggers.
 */

import { clamp, formatTime } from '../utils/format.js';

const HEADER_HEIGHT = 36; // Top lane for time ruler & marker pills

const CANVAS_THEMES = {
  dark: {
    hairline: 'rgba(255, 255, 255, 0.085)',
    axis: 'rgba(255, 255, 255, 0.09)',
    emptyText: '#5d6678',
    tickGrid: 'rgba(255, 255, 255, 0.045)',
    tickText: '#6f788c',
    loopActiveTop: 'rgba(255, 107, 44, 0.16)',
    loopActiveMid: 'rgba(255, 167, 125, 0.09)',
    loopInactive: 'rgba(255, 255, 255, 0.04)',
    loopEdgeActive: '#ff6b2c',
    loopEdgeInactive: '#5d6678',
    loopHandleFill: '#0d1017',
    waveTop: 'rgba(152, 162, 179, 0.48)',
    waveMid: 'rgba(255, 167, 125, 0.42)',
    waveBot: 'rgba(152, 162, 179, 0.48)',
    coreTop: '#ff6b2c',
    coreMid: '#ffb996',
    coreBot: '#ff6b2c',
    markerThread: 'rgba(255, 255, 255, 0.18)',
    markerThreadHover: '#ff6b2c',
    markerPillBg: '#131722',
    markerPillHoverBg: '#ff6b2c',
    markerPillBorder: 'rgba(255, 255, 255, 0.18)',
    markerPillHoverBorder: '#ff6b2c',
    markerShadow: 'rgba(0, 0, 0, 0.35)',
    markerText: '#eef1f6',
    markerTextHover: '#090b10',
    playhead: '#ff6b2c',
    playheadCapFill: '#eef1f6',
    overviewWave: 'rgba(152, 162, 179, 0.45)',
    overviewMarker: 'rgba(255, 167, 125, 0.7)',
    overviewWindowFill: 'rgba(255, 107, 44, 0.12)',
    overviewWindowStroke: 'rgba(255, 107, 44, 0.65)',
    overviewPlayhead: '#ff6b2c',
  },
  light: {
    hairline: 'rgba(15, 23, 42, 0.09)',
    axis: 'rgba(15, 23, 42, 0.12)',
    emptyText: '#8892a4',
    tickGrid: 'rgba(15, 23, 42, 0.05)',
    tickText: '#647084',
    loopActiveTop: 'rgba(242, 92, 31, 0.14)',
    loopActiveMid: 'rgba(255, 143, 92, 0.09)',
    loopInactive: 'rgba(15, 23, 42, 0.04)',
    loopEdgeActive: '#f25c1f',
    loopEdgeInactive: '#8892a4',
    loopHandleFill: '#ffffff',
    waveTop: 'rgba(82, 93, 112, 0.42)',
    waveMid: 'rgba(242, 92, 31, 0.38)',
    waveBot: 'rgba(82, 93, 112, 0.42)',
    coreTop: '#f25c1f',
    coreMid: '#ff9c6e',
    coreBot: '#f25c1f',
    markerThread: 'rgba(15, 23, 42, 0.2)',
    markerThreadHover: '#f25c1f',
    markerPillBg: '#ffffff',
    markerPillHoverBg: '#f25c1f',
    markerPillBorder: 'rgba(15, 23, 42, 0.18)',
    markerPillHoverBorder: '#f25c1f',
    markerShadow: 'rgba(15, 23, 42, 0.12)',
    markerText: '#0f141e',
    markerTextHover: '#ffffff',
    playhead: '#f25c1f',
    playheadCapFill: '#0f141e',
    overviewWave: 'rgba(82, 93, 112, 0.42)',
    overviewMarker: 'rgba(242, 92, 31, 0.72)',
    overviewWindowFill: 'rgba(242, 92, 31, 0.12)',
    overviewWindowStroke: 'rgba(242, 92, 31, 0.65)',
    overviewPlayhead: '#f25c1f',
  },
};

export class WaveformView {
  /**
   * @param {object} opts
   * @param {HTMLCanvasElement} opts.mainCanvas
   * @param {HTMLCanvasElement} opts.overviewCanvas
   * @param {object} opts.callbacks
   */
  constructor({ mainCanvas, overviewCanvas, callbacks }) {
    this.mainCanvas = mainCanvas;
    this.overviewCanvas = overviewCanvas;
    this.mainCtx = mainCanvas.getContext('2d');
    this.overCtx = overviewCanvas.getContext('2d');
    this.cb = callbacks;

    this.duration = 0;
    this.sampleRate = 44100;
    this.finePeaks = null;
    this.overviewPeaks = null;

    // View window in seconds
    this.viewStart = 0;
    this.viewEnd = 0;
    this.zoom = 1;

    // Cached state mirrors for rendering
    this.currentTime = 0;
    this.anchorTime = 0;
    this.anchorEnabled = true;
    this.markers = [];
    this.hasLoop = false;
    this.loopEnabled = false;
    this.loopStart = 0;
    this.loopEnd = 0;
    this.beatTimes = null;
    this.beatIsDownbeat = null;
    this.clickEnabled = false;
    this.songStart = 0;

    // Hit-test cache for marker pills [{ id, x, y, w, h, time }]
    this.markerRects = [];
    this.hoveredMarkerId = null;
    this.hoverMode = null; // 'loopStart' | 'loopEnd' | 'marker' | null

    // Active drag operation
    this.drag = null;
    this.overDrag = null;
    this.theme = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';

    this._bindEvents();
    this._setupResizeObserver();
  }

  setTheme(theme) {
    this.theme = theme === 'light' ? 'light' : 'dark';
    this.render();
  }

  _palette() {
    return CANVAS_THEMES[this.theme] || CANVAS_THEMES.dark;
  }

  setTrack({ duration, sampleRate, finePeaks, overviewPeaks }) {
    this.duration = duration;
    this.sampleRate = sampleRate;
    this.finePeaks = finePeaks;
    this.overviewPeaks = overviewPeaks;
    this.viewStart = 0;
    this.viewEnd = duration;
    this.zoom = 1;
    this.currentTime = 0;
    this.render();
  }

  setBeats(beatTimes, beatIsDownbeat, clickEnabled = this.clickEnabled, songStart = this.songStart) {
    this.beatTimes = beatTimes && beatTimes.length ? beatTimes : null;
    this.beatIsDownbeat = beatIsDownbeat && beatIsDownbeat.length ? beatIsDownbeat : null;
    this.clickEnabled = Boolean(clickEnabled);
    if (typeof songStart === 'number') this.songStart = songStart;
    this.render();
  }

  syncState({ currentTime, anchorTime, anchorEnabled, markers, hasLoopSelection, loopEnabled, loopStart, loopEnd, clickEnabled, songStart }) {
    if (typeof currentTime === 'number') this.currentTime = currentTime;
    if (typeof anchorTime === 'number') this.anchorTime = anchorTime;
    if (typeof anchorEnabled === 'boolean') this.anchorEnabled = anchorEnabled;
    if (markers) this.markers = markers;
    if (typeof hasLoopSelection === 'boolean') this.hasLoop = hasLoopSelection;
    if (typeof loopEnabled === 'boolean') this.loopEnabled = loopEnabled;
    if (typeof loopStart === 'number') this.loopStart = loopStart;
    if (typeof clickEnabled === 'boolean') this.clickEnabled = clickEnabled;
    if (typeof songStart === 'number') this.songStart = songStart;
    if (typeof loopEnd === 'number') this.loopEnd = loopEnd;
  }

  setAnchor(timeSec, enabled) {
    if (typeof timeSec === 'number') this.anchorTime = timeSec;
    if (typeof enabled === 'boolean') this.anchorEnabled = enabled;
  }

  setPlayhead(timeSec) {
    this.currentTime = timeSec;
    // Gentle auto-follow if playhead exits visible window while zoomed in
    if (this.zoom > 1.02 && this.duration > 0) {
      const span = this.viewEnd - this.viewStart;
      if (timeSec > this.viewEnd - span * 0.04 || timeSec < this.viewStart) {
        let nextStart = timeSec - span * 0.15;
        nextStart = clamp(nextStart, 0, Math.max(0, this.duration - span));
        this.viewStart = nextStart;
        this.viewEnd = nextStart + span;
      }
    }
  }

  zoomBy(factor, anchorTime = null) {
    if (this.duration <= 0) return;
    const minSpan = Math.min(this.duration, 0.75);
    const oldSpan = Math.max(0.01, this.viewEnd - this.viewStart);
    const anchor = anchorTime ?? (this.viewStart + this.viewEnd) / 2;
    const anchorRatio = clamp((anchor - this.viewStart) / oldSpan, 0, 1);

    const newSpan = clamp(oldSpan / factor, minSpan, this.duration);
    let nextStart = anchor - anchorRatio * newSpan;
    nextStart = clamp(nextStart, 0, this.duration - newSpan);
    this.viewStart = nextStart;
    this.viewEnd = nextStart + newSpan;
    this.zoom = this.duration / newSpan;
    this.render();
    if (this.cb.onZoomChange) this.cb.onZoomChange(this.zoom);
  }

  zoomToFit() {
    if (this.duration <= 0) return;
    this.viewStart = 0;
    this.viewEnd = this.duration;
    this.zoom = 1;
    this.render();
    if (this.cb.onZoomChange) this.cb.onZoomChange(this.zoom);
  }

  zoomToLoop() {
    if (!this.hasLoop || this.duration <= 0) return;
    const loopLen = Math.max(0.5, this.loopEnd - this.loopStart);
    const pad = loopLen * 0.15;
    this.viewStart = clamp(this.loopStart - pad, 0, this.duration);
    this.viewEnd = clamp(this.loopEnd + pad, 0, this.duration);
    this.zoom = this.duration / Math.max(0.5, this.viewEnd - this.viewStart);
    this.render();
    if (this.cb.onZoomChange) this.cb.onZoomChange(this.zoom);
  }

  _timeToX(timeSec, width) {
    const span = this.viewEnd - this.viewStart;
    if (span <= 0) return 0;
    return ((timeSec - this.viewStart) / span) * width;
  }

  _xToTime(x, width) {
    const span = this.viewEnd - this.viewStart;
    if (width <= 0 || span <= 0) return 0;
    return clamp(this.viewStart + (x / width) * span, 0, this.duration);
  }

  _setupResizeObserver() {
    const ro = new ResizeObserver(() => this.render());
    ro.observe(this.mainCanvas);
    ro.observe(this.overviewCanvas);
  }

  _sizeCanvas(canvas, ctx) {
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

  _bindEvents() {
    // --- Main Waveform Interactions ---
    this.mainCanvas.addEventListener('pointerdown', (e) => {
      if (this.duration <= 0) return;
      const rect = this.mainCanvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const width = rect.width;

      // 1. Check marker pill hit
      const hitMarker = this._hitTestMarkerPill(x, y);
      if (hitMarker) {
        this.mainCanvas.setPointerCapture(e.pointerId);
        this.drag = {
          type: 'marker',
          id: hitMarker.id,
          startX: x,
          moved: false,
          origTime: hitMarker.time,
        };
        return;
      }

      // 2. Check loop edge handle hit
      if (this.hasLoop) {
        const xStart = this._timeToX(this.loopStart, width);
        const xEnd = this._timeToX(this.loopEnd, width);
        if (Math.abs(x - xStart) <= 8) {
          this.mainCanvas.setPointerCapture(e.pointerId);
          this.drag = { type: 'loopStart', startX: x, moved: true };
          return;
        }
        if (Math.abs(x - xEnd) <= 8) {
          this.mainCanvas.setPointerCapture(e.pointerId);
          this.drag = { type: 'loopEnd', startX: x, moved: true };
          return;
        }
      }

      // 3. Shift+drag or middle mouse pans
      if (e.shiftKey || e.button === 1) {
        this.mainCanvas.setPointerCapture(e.pointerId);
        this.drag = {
          type: 'pan',
          startX: x,
          origStart: this.viewStart,
          origEnd: this.viewEnd,
          moved: false,
        };
        return;
      }

      // 4. Waveform click (seek) or drag (define loop)
      this.mainCanvas.setPointerCapture(e.pointerId);
      const t = this._xToTime(x, width);
      this.drag = {
        type: 'selectOrSeek',
        startX: x,
        startTime: t,
        currentTime: t,
        moved: false,
      };
    });

    this.mainCanvas.addEventListener('pointermove', (e) => {
      if (this.duration <= 0) return;
      const rect = this.mainCanvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const width = rect.width;

      if (!this.drag) {
        this._updateHoverCursor(x, y, width);
        return;
      }

      const dx = Math.abs(x - this.drag.startX);
      if (dx >= 4) this.drag.moved = true;

      if (this.drag.type === 'marker' && this.drag.moved) {
        const t = this._xToTime(x, width);
        if (this.cb.onMoveMarker) this.cb.onMoveMarker(this.drag.id, t);
      } else if (this.drag.type === 'loopStart') {
        const t = this._xToTime(x, width);
        const s = Math.min(t, this.loopEnd - 0.1);
        if (this.cb.onSetLoop) this.cb.onSetLoop(s, this.loopEnd, true);
      } else if (this.drag.type === 'loopEnd') {
        const t = this._xToTime(x, width);
        const end = Math.max(t, this.loopStart + 0.1);
        if (this.cb.onSetLoop) this.cb.onSetLoop(this.loopStart, end, true);
      } else if (this.drag.type === 'pan') {
        const span = this.drag.origEnd - this.drag.origStart;
        const deltaSec = -((x - this.drag.startX) / width) * span;
        const nextStart = clamp(this.drag.origStart + deltaSec, 0, Math.max(0, this.duration - span));
        this.viewStart = nextStart;
        this.viewEnd = nextStart + span;
        this.render();
      } else if (this.drag.type === 'selectOrSeek' && this.drag.moved) {
        const t = this._xToTime(x, width);
        this.drag.currentTime = t;
        const s = Math.min(this.drag.startTime, t);
        const end = Math.max(this.drag.startTime, t);
        if (end - s >= 0.08 && this.cb.onSetLoop) {
          this.cb.onSetLoop(s, end, true);
        }
      }
    });

    const endDrag = (e) => {
      if (!this.drag) return;
      const d = this.drag;
      this.drag = null;
      if (this.mainCanvas.hasPointerCapture(e.pointerId)) {
        this.mainCanvas.releasePointerCapture(e.pointerId);
      }
      if (d.type === 'marker' && !d.moved) {
        if (this.cb.onSeek) this.cb.onSeek(d.origTime);
      } else if (d.type === 'selectOrSeek' && !d.moved) {
        if (this.cb.onSeek) this.cb.onSeek(d.startTime);
      }
    };

    this.mainCanvas.addEventListener('pointerup', endDrag);
    this.mainCanvas.addEventListener('pointercancel', endDrag);

    this.mainCanvas.addEventListener('dblclick', (e) => {
      if (this.duration <= 0) return;
      const rect = this.mainCanvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;

      const hitMarker = this._hitTestMarkerPill(x, y);
      if (hitMarker) {
        if (this.cb.onRequestRenameMarker) this.cb.onRequestRenameMarker(hitMarker.id);
        return;
      }

      // Double-click in ruler/marker strip adds a marker at that spot
      if (y <= HEADER_HEIGHT + 10) {
        const t = this._xToTime(x, rect.width);
        if (this.cb.onAddMarker) this.cb.onAddMarker(t);
      }
    });

    this.mainCanvas.addEventListener(
      'wheel',
      (e) => {
        if (this.duration <= 0) return;
        e.preventDefault();
        const rect = this.mainCanvas.getBoundingClientRect();
        const x = e.clientX - rect.left;

        if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
          const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
          const span = this.viewEnd - this.viewStart;
          const shiftSec = (delta / rect.width) * span * 0.85;
          const nextStart = clamp(this.viewStart + shiftSec, 0, Math.max(0, this.duration - span));
          this.viewStart = nextStart;
          this.viewEnd = nextStart + span;
          this.render();
        } else {
          const anchorTime = this._xToTime(x, rect.width);
          const zoomFactor = e.deltaY < 0 ? 1.22 : 1 / 1.22;
          this.zoomBy(zoomFactor, anchorTime);
        }
      },
      { passive: false }
    );

    // --- Overview Minimap Interactions ---
    const panFromOverview = (clientX) => {
      if (this.duration <= 0) return;
      const rect = this.overviewCanvas.getBoundingClientRect();
      const ratio = clamp((clientX - rect.left) / rect.width, 0, 1);
      const center = ratio * this.duration;
      const span = this.viewEnd - this.viewStart;
      if (this.zoom <= 1.01) {
        if (this.cb.onSeek) this.cb.onSeek(center);
      } else {
        const nextStart = clamp(center - span / 2, 0, Math.max(0, this.duration - span));
        this.viewStart = nextStart;
        this.viewEnd = nextStart + span;
        this.render();
      }
    };

    this.overviewCanvas.addEventListener('pointerdown', (e) => {
      if (this.duration <= 0) return;
      this.overviewCanvas.setPointerCapture(e.pointerId);
      this.overDrag = true;
      panFromOverview(e.clientX);
    });

    this.overviewCanvas.addEventListener('pointermove', (e) => {
      if (!this.overDrag) return;
      panFromOverview(e.clientX);
    });

    const endOverDrag = (e) => {
      this.overDrag = null;
      if (this.overviewCanvas.hasPointerCapture(e.pointerId)) {
        this.overviewCanvas.releasePointerCapture(e.pointerId);
      }
    };
    this.overviewCanvas.addEventListener('pointerup', endOverDrag);
    this.overviewCanvas.addEventListener('pointercancel', endOverDrag);
  }

  _hitTestMarkerPill(x, y) {
    for (let i = this.markerRects.length - 1; i >= 0; i--) {
      const r = this.markerRects[i];
      if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) {
        return r;
      }
    }
    return null;
  }

  _updateHoverCursor(x, y, width) {
    const hitMarker = this._hitTestMarkerPill(x, y);
    const prevHover = this.hoveredMarkerId;
    this.hoveredMarkerId = hitMarker ? hitMarker.id : null;

    if (hitMarker) {
      this.mainCanvas.style.cursor = 'grab';
    } else if (this.hasLoop) {
      const xS = this._timeToX(this.loopStart, width);
      const xE = this._timeToX(this.loopEnd, width);
      if (Math.abs(x - xS) <= 8 || Math.abs(x - xE) <= 8) {
        this.mainCanvas.style.cursor = 'ew-resize';
      } else {
        this.mainCanvas.style.cursor = y <= HEADER_HEIGHT ? 'crosshair' : 'pointer';
      }
    } else {
      this.mainCanvas.style.cursor = y <= HEADER_HEIGHT ? 'crosshair' : 'pointer';
    }

    if (prevHover !== this.hoveredMarkerId) {
      this.render();
    }
  }

  render() {
    this._renderMain();
    this._renderOverview();
  }

  _renderMain() {
    const ctx = this.mainCtx;
    const { width, height } = this._sizeCanvas(this.mainCanvas, ctx);
    ctx.clearRect(0, 0, width, height);
    const pal = this._palette();

    const waveTop = HEADER_HEIGHT;
    const waveHeight = height - waveTop;
    const midY = waveTop + waveHeight / 2;

    // Subtle header separator hairline
    ctx.strokeStyle = pal.hairline;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, waveTop);
    ctx.lineTo(width, waveTop);
    ctx.stroke();

    // Horizon center axis
    ctx.strokeStyle = pal.axis;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(width, midY);
    ctx.stroke();

    if (this.duration <= 0 || !this.finePeaks) {
      ctx.fillStyle = pal.emptyText;
      ctx.font = '500 12px "IBM Plex Mono", ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.fillText('Drop audio or video', width / 2, midY + 5);
      this.markerRects = [];
      return;
    }

    // 1. Time grid & ruler ticks + detected beat grid
    this._drawTimeRuler(ctx, width, height, waveTop, pal);
    this._drawBeatGrid(ctx, width, height, waveTop, pal);

    // 1b. Song Start shade & marker line when track begins after 0:00
    if (this.songStart > 0.02) {
      const sx = this._timeToX(this.songStart, width);
      if (sx > 0) {
        ctx.save();
        ctx.fillStyle = this.theme === 'light' ? 'rgba(15, 23, 42, 0.08)' : 'rgba(4, 6, 10, 0.42)';
        ctx.fillRect(0, waveTop, Math.min(width, sx), waveHeight);
        ctx.restore();
      }
      if (sx >= 0 && sx <= width) {
        ctx.save();
        ctx.strokeStyle = pal.playhead;
        ctx.globalAlpha = 0.72;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(sx, waveTop);
        ctx.lineTo(sx, height);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = '600 9px "IBM Plex Mono", ui-monospace, monospace';
        ctx.fillStyle = pal.playhead;
        ctx.fillText('START', sx + 4, height - 6);
        ctx.restore();
      }
    }

    // 2. Loop Veil (under waveform)
    if (this.hasLoop) {
      const lx1 = this._timeToX(this.loopStart, width);
      const lx2 = this._timeToX(this.loopEnd, width);
      const left = Math.max(0, Math.min(lx1, lx2));
      const right = Math.min(width, Math.max(lx1, lx2));
      if (right > left) {
        const veilGrad = ctx.createLinearGradient(0, waveTop, 0, height);
        if (this.loopEnabled) {
          veilGrad.addColorStop(0, pal.loopActiveTop);
          veilGrad.addColorStop(0.5, pal.loopActiveMid);
          veilGrad.addColorStop(1, pal.loopActiveTop);
        } else {
          veilGrad.addColorStop(0, pal.loopInactive);
          veilGrad.addColorStop(1, pal.loopInactive);
        }
        ctx.fillStyle = veilGrad;
        ctx.fillRect(left, waveTop, right - left, waveHeight);
      }
    }

    // 3. Waveform peaks
    this._drawWaveformColumns(ctx, width, waveTop, waveHeight, midY, pal);

    // 4. Loop boundary threads & pearl handles
    if (this.hasLoop) {
      const lx1 = this._timeToX(this.loopStart, width);
      const lx2 = this._timeToX(this.loopEnd, width);
      const edgeColor = this.loopEnabled ? pal.loopEdgeActive : pal.loopEdgeInactive;

      for (const lx of [lx1, lx2]) {
        if (lx < -10 || lx > width + 10) continue;
        ctx.save();
        ctx.strokeStyle = edgeColor;
        ctx.lineWidth = 1.5;
        if (!this.loopEnabled) ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(lx, waveTop);
        ctx.lineTo(lx, height);
        ctx.stroke();
        ctx.setLineDash([]);

        // Square brutalist drag handle
        ctx.fillStyle = pal.loopHandleFill;
        ctx.strokeStyle = pal.hairline;
        ctx.lineWidth = 1.5;
        ctx.fillRect(lx - 5, waveTop + 5, 10, 10);
        ctx.strokeRect(lx - 5, waveTop + 5, 10, 10);
        ctx.restore();
      }
    }

    // 5. Markers (vertical threads + sharp rectangular tags)
    this._drawMarkers(ctx, width, height, waveTop, pal);

    // 5b. Anchor pin (shows return-to-start spot when Anchor mode is active)
    if (this.anchorEnabled) {
      const ax = this._timeToX(this.anchorTime, width);
      if (ax >= -2 && ax <= width + 2) {
        ctx.save();
        ctx.strokeStyle = pal.playhead;
        ctx.globalAlpha = 0.55;
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(ax, waveTop);
        ctx.lineTo(ax, height);
        ctx.stroke();
        ctx.setLineDash([]);

        // Small bottom anchor triangle
        ctx.globalAlpha = 0.9;
        ctx.fillStyle = pal.playhead;
        ctx.beginPath();
        ctx.moveTo(ax, height - 8);
        ctx.lineTo(ax + 5, height);
        ctx.lineTo(ax - 5, height);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }

    // 6. Sharp Playhead
    const px = this._timeToX(this.currentTime, width);
    if (px >= -2 && px <= width + 2) {
      ctx.save();
      ctx.strokeStyle = pal.playhead;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(px, waveTop - 4);
      ctx.lineTo(px, height);
      ctx.stroke();

      // Square block playhead cap
      ctx.fillStyle = pal.playhead;
      ctx.strokeStyle = pal.playheadCapFill;
      ctx.lineWidth = 1.5;
      ctx.fillRect(px - 5, waveTop - 10, 10, 10);
      ctx.strokeRect(px - 5, waveTop - 10, 10, 10);
      ctx.restore();
    }
  }

  _drawTimeRuler(ctx, width, height, waveTop, pal) {
    const span = this.viewEnd - this.viewStart;
    if (span <= 0) return;

    const targetTicks = Math.max(3, Math.floor(width / 110));
    const rawStep = span / targetTicks;
    const niceSteps = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
    let step = niceSteps[niceSteps.length - 1];
    for (const s of niceSteps) {
      if (s >= rawStep) {
        step = s;
        break;
      }
    }

    const firstTick = Math.ceil(this.viewStart / step) * step;
    ctx.save();
    ctx.font = '500 10px "IBM Plex Mono", ui-monospace, monospace';
    ctx.fillStyle = pal.tickText;
    ctx.textAlign = 'left';

    for (let t = firstTick; t <= this.viewEnd; t += step) {
      const x = this._timeToX(t, width);
      if (x < 4 || x > width - 36) continue;

      ctx.strokeStyle = pal.tickGrid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, waveTop);
      ctx.lineTo(x, height);
      ctx.stroke();

      ctx.fillText(formatTime(t, step < 1), x + 4, waveTop - 6);
    }
    ctx.restore();
  }

  _drawBeatGrid(ctx, width, height, waveTop, pal) {
    if (!this.clickEnabled) return;
    const beats = this.beatTimes;
    if (!beats || beats.length < 2) return;

    const span = this.viewEnd - this.viewStart;
    if (span <= 0) return;

    // Estimate average pixel spacing between beats inside visible window
    const approxSpacingPx = ((beats[1] - beats[0]) / span) * width;
    const showOffbeats = approxSpacingPx >= 13;
    const barSpacingPx = approxSpacingPx * 4;
    if (barSpacingPx < 10) return;

    const downColor = this.theme === 'light' ? 'rgba(242, 92, 31, 0.34)' : 'rgba(255, 107, 44, 0.34)';
    const beatColor = this.theme === 'light' ? 'rgba(15, 23, 42, 0.11)' : 'rgba(255, 255, 255, 0.095)';

    ctx.save();
    ctx.lineWidth = 1;
    for (let i = 0; i < beats.length; i++) {
      const t = beats[i];
      if (this.songStart > 0.02 && t < this.songStart - 0.02) continue;
      if (t < this.viewStart) continue;
      if (t > this.viewEnd) break;

      const isDown = Boolean(this.beatIsDownbeat && this.beatIsDownbeat[i]);
      if (!isDown && !showOffbeats) continue;

      const x = Math.round(this._timeToX(t, width)) + 0.5;
      if (x < 0 || x > width) continue;

      if (isDown) {
        ctx.strokeStyle = downColor;
        ctx.beginPath();
        ctx.moveTo(x, waveTop);
        ctx.lineTo(x, height);
        ctx.stroke();

        // Subtle orange cap tick at top edge of waveTop
        ctx.fillStyle = downColor;
        ctx.fillRect(x - 1, waveTop - 4, 2, 4);
      } else {
        ctx.strokeStyle = beatColor;
        ctx.beginPath();
        ctx.moveTo(x, height - 14);
        ctx.lineTo(x, height);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  _drawWaveformColumns(ctx, width, waveTop, waveHeight, midY, pal) {
    const peaks = this.finePeaks;
    const samplesPerSec = this.sampleRate;
    const bucketSize = peaks.bucketSize;
    const maxAmp = (waveHeight * 0.44);

    // Outer ethereal pastel gradient
    const outerGrad = ctx.createLinearGradient(0, midY - maxAmp, 0, midY + maxAmp);
    outerGrad.addColorStop(0, pal.waveTop);
    outerGrad.addColorStop(0.5, pal.waveMid);
    outerGrad.addColorStop(1, pal.waveBot);

    // Inner luminous RMS core gradient
    const coreGrad = ctx.createLinearGradient(0, midY - maxAmp * 0.65, 0, midY + maxAmp * 0.65);
    coreGrad.addColorStop(0, pal.coreTop);
    coreGrad.addColorStop(0.5, pal.coreMid);
    coreGrad.addColorStop(1, pal.coreBot);

    const span = this.viewEnd - this.viewStart;
    const colWidth = 1.5;
    const stepPx = 2;

    ctx.fillStyle = outerGrad;
    ctx.beginPath();
    const rmsPointsTop = [];
    const rmsPointsBot = [];

    for (let px = 0; px < width; px += stepPx) {
      const t0 = this.viewStart + (px / width) * span;
      const t1 = this.viewStart + ((px + stepPx) / width) * span;
      const b0 = clamp(Math.floor((t0 * samplesPerSec) / bucketSize), 0, peaks.bucketCount - 1);
      const b1 = clamp(Math.ceil((t1 * samplesPerSec) / bucketSize), b0, peaks.bucketCount - 1);

      let minV = 0;
      let maxV = 0;
      let maxRms = 0;
      for (let b = b0; b <= b1; b++) {
        if (peaks.mins[b] < minV) minV = peaks.mins[b];
        if (peaks.maxs[b] > maxV) maxV = peaks.maxs[b];
        if (peaks.rms[b] > maxRms) maxRms = peaks.rms[b];
      }

      const topY = midY - Math.max(0.5, maxV * maxAmp);
      const botY = midY - Math.min(-0.5, minV * maxAmp);
      ctx.rect(px, topY, colWidth, Math.max(1, botY - topY));

      const rH = Math.max(0.5, maxRms * maxAmp * 0.82);
      rmsPointsTop.push([px, midY - rH]);
      rmsPointsBot.push([px, midY + rH]);
    }
    ctx.fill();

    // Draw soft RMS core ribbon
    if (rmsPointsTop.length > 1) {
      ctx.fillStyle = coreGrad;
      ctx.beginPath();
      ctx.moveTo(rmsPointsTop[0][0], rmsPointsTop[0][1]);
      for (let i = 1; i < rmsPointsTop.length; i++) {
        ctx.lineTo(rmsPointsTop[i][0], rmsPointsTop[i][1]);
      }
      for (let i = rmsPointsBot.length - 1; i >= 0; i--) {
        ctx.lineTo(rmsPointsBot[i][0], rmsPointsBot[i][1]);
      }
      ctx.closePath();
      ctx.fill();
    }
  }

  _drawMarkers(ctx, width, height, waveTop, pal) {
    this.markerRects = [];
    if (!this.markers || this.markers.length === 0) return;

    ctx.save();
    ctx.font = '500 11px "IBM Plex Sans", system-ui, sans-serif';

    for (const m of this.markers) {
      const mx = this._timeToX(m.time, width);
      if (mx < -60 || mx > width + 60) continue;

      const isHovered = this.hoveredMarkerId === m.id;

      ctx.strokeStyle = isHovered ? pal.markerThreadHover : pal.markerThread;
      ctx.lineWidth = isHovered ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(mx, waveTop - 10);
      ctx.lineTo(mx, height);
      ctx.stroke();

      const label = m.label || 'Section';
      const textWidth = ctx.measureText(label).width;
      const pillW = Math.min(136, textWidth + 16);
      const pillH = 20;
      const pillX = clamp(mx - pillW / 2, 4, width - pillW - 4);
      const pillY = 6;

      ctx.fillStyle = isHovered ? pal.markerPillHoverBg : pal.markerPillBg;
      ctx.strokeStyle = isHovered ? pal.markerPillHoverBorder : pal.markerPillBorder;
      ctx.lineWidth = 1;
      this._roundRect(ctx, pillX, pillY, pillW, pillH, 5);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isHovered ? pal.markerTextHover : pal.markerText;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, pillX + pillW / 2, pillY + pillH / 2 + 0.5, pillW - 10);

      this.markerRects.push({
        id: m.id,
        time: m.time,
        x: pillX,
        y: pillY,
        w: pillW,
        h: pillH,
      });
    }
    ctx.restore();
  }

  _renderOverview() {
    const ctx = this.overCtx;
    const { width, height } = this._sizeCanvas(this.overviewCanvas, ctx);
    ctx.clearRect(0, 0, width, height);
    const pal = this._palette();

    if (this.duration <= 0 || !this.overviewPeaks) return;

    const peaks = this.overviewPeaks;
    const midY = height / 2;
    const maxAmp = height * 0.38;

    // Loop highlight on overview
    if (this.hasLoop) {
      const lx1 = (this.loopStart / this.duration) * width;
      const lx2 = (this.loopEnd / this.duration) * width;
      ctx.fillStyle = this.loopEnabled ? pal.loopActiveTop : pal.loopInactive;
      ctx.fillRect(lx1, 0, Math.max(2, lx2 - lx1), height);
    }

    // Overview silhouette
    ctx.fillStyle = pal.overviewWave;
    for (let px = 0; px < width; px += 2) {
      const b = clamp(Math.floor((px / width) * peaks.bucketCount), 0, peaks.bucketCount - 1);
      const topY = midY - Math.max(0.5, peaks.maxs[b] * maxAmp);
      const botY = midY - Math.min(-0.5, peaks.mins[b] * maxAmp);
      ctx.fillRect(px, topY, 1.5, Math.max(1, botY - topY));
    }

    // Marker ticks on overview
    ctx.fillStyle = pal.overviewMarker;
    for (const m of this.markers) {
      const mx = (m.time / this.duration) * width;
      ctx.fillRect(mx - 0.5, 0, 1, height);
    }

    // Visible zoom viewport frame
    const vx1 = (this.viewStart / this.duration) * width;
    const vx2 = (this.viewEnd / this.duration) * width;
    ctx.fillStyle = pal.overviewWindowFill;
    ctx.fillRect(vx1, 1, Math.max(8, vx2 - vx1), height - 2);
    ctx.strokeStyle = pal.overviewWindowStroke;
    ctx.lineWidth = 1;
    ctx.strokeRect(vx1 + 0.5, 1.5, Math.max(7, vx2 - vx1 - 1), height - 3);

    // Playhead tick on overview
    const px = (this.currentTime / this.duration) * width;
    ctx.fillStyle = pal.overviewPlayhead;
    ctx.fillRect(px - 0.75, 0, 1.5, height);
  }

  _roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
}
