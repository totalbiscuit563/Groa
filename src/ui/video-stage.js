/**
 * Synced video stage controller.
 * Mutes the <video> element, compensates Web Audio output latency, and uses a
 * phase-locked playbackRate nudge + requestVideoFrameCallback tracking so frames
 * stay locked to audio without decoder-seek stuttering.
 */

export class VideoStage {
  /**
   * @param {object} els
   * @param {HTMLElement} els.container
   * @param {HTMLVideoElement} els.video
   * @param {HTMLElement} els.syncBadge
   * @param {HTMLElement} [els.popoutBtn]
   */
  constructor(els) {
    this.container = els.container;
    this.video = els.video;
    this.syncBadge = els.syncBadge;
    this.popoutBtn = els.popoutBtn || null;
    this.objectUrl = null;
    this.hasVideo = false;
    this.layoutMode = 'theater'; // 'theater' | 'popout' | 'hidden'
    this.lastSnapPerf = 0;
    this.baseTempo = 1.0;

    // requestVideoFrameCallback precise media clock state
    this._vfcHandle = null;
    this._hasFrameClock = false;
    this._frameMediaTime = 0;
    this._framePerf = 0;

    this._bindVideoEvents();
  }

  _bindVideoEvents() {
    if (!this.video) return;
    this.video.addEventListener('enterpictureinpicture', () => {
      this.popoutBtn?.classList.add('active');
    });
    this.video.addEventListener('leavepictureinpicture', () => {
      if (this.layoutMode !== 'popout') {
        this.popoutBtn?.classList.remove('active');
      }
    });
    this.video.addEventListener('seeked', () => {
      this._hasFrameClock = false;
      this.lastSnapPerf = performance.now();
    });

    // Drag floating pop-out window when layoutMode === 'popout'
    const handle = this.container?.querySelector('.module-drag-handle');
    if (handle) {
      let drag = null;
      handle.addEventListener('pointerdown', (e) => {
        if (this.layoutMode !== 'popout') return;
        if (e.target.closest('button, input')) return;
        e.preventDefault();
        handle.setPointerCapture(e.pointerId);
        const r = this.container.getBoundingClientRect();
        drag = { startX: e.clientX, startY: e.clientY, origLeft: r.left, origTop: r.top, w: r.width, h: r.height };
      });
      handle.addEventListener('pointermove', (e) => {
        if (!drag) return;
        const x = Math.max(8, Math.min(window.innerWidth - drag.w - 8, drag.origLeft + (e.clientX - drag.startX)));
        const y = Math.max(8, Math.min(window.innerHeight - drag.h - 8, drag.origTop + (e.clientY - drag.startY)));
        this.container.style.left = `${x}px`;
        this.container.style.top = `${y}px`;
        this.container.style.right = 'auto';
        this.container.style.bottom = 'auto';
      });
      const endDrag = () => { drag = null; };
      handle.addEventListener('pointerup', endDrag);
      handle.addEventListener('pointercancel', endDrag);
    }
  }

  _startFrameClock() {
    if (!this.video || typeof this.video.requestVideoFrameCallback !== 'function') return;
    if (this._vfcHandle != null) return;
    const step = (now, metadata) => {
      this._vfcHandle = null;
      if (!this.hasVideo) return;
      if (metadata && Number.isFinite(metadata.mediaTime)) {
        this._frameMediaTime = metadata.mediaTime;
        this._framePerf = now;
        this._hasFrameClock = true;
      }
      this._vfcHandle = this.video.requestVideoFrameCallback(step);
    };
    this._vfcHandle = this.video.requestVideoFrameCallback(step);
  }

  _stopFrameClock() {
    if (this._vfcHandle != null && typeof this.video.cancelVideoFrameCallback === 'function') {
      try {
        this.video.cancelVideoFrameCallback(this._vfcHandle);
      } catch {}
    }
    this._vfcHandle = null;
    this._hasFrameClock = false;
  }

  loadFile(file) {
    this.clear();
    this.objectUrl = URL.createObjectURL(file);
    this.video.src = this.objectUrl;
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.preload = 'auto';
    try {
      this.video.preservesPitch = false;
      this.video.mozPreservesPitch = false;
      this.video.webkitPreservesPitch = false;
    } catch {}
    this.video.load();
    this.hasVideo = true;
    this.container.hidden = false;
    this._startFrameClock();
    this.applyLayout();
  }

  clear() {
    this._stopFrameClock();
    if (typeof document !== 'undefined' && document.pictureInPictureElement === this.video) {
      document.exitPictureInPicture().catch(() => {});
    }
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
    this.video.removeAttribute('src');
    this.video.load();
    this.hasVideo = false;
    if (this.layoutMode === 'popout') {
      this.layoutMode = 'theater';
      this.container.style.left = '';
      this.container.style.top = '';
      this.container.style.right = '';
      this.container.style.bottom = '';
    }
    this.container.hidden = true;
    this.popoutBtn?.classList.remove('active');
  }

  setLayout(mode) {
    if (mode !== 'popout' && this.layoutMode === 'popout') {
      this.container.style.left = '';
      this.container.style.top = '';
      this.container.style.right = '';
      this.container.style.bottom = '';
    }
    this.layoutMode = mode;
    this.applyLayout();
    if (typeof document !== 'undefined' && document.pictureInPictureElement === this.video && mode !== 'popout') {
      document.exitPictureInPicture().catch(() => {});
    }
    this.popoutBtn?.classList.toggle('active', mode === 'popout');
  }

  async togglePopout() {
    if (!this.hasVideo) return false;

    // Exit active floating popout first
    if (this.layoutMode === 'popout') {
      this.setLayout('theater');
      return false;
    }

    // Toggle native Picture-in-Picture if already active
    if (typeof document !== 'undefined' && document.pictureInPictureElement === this.video) {
      await document.exitPictureInPicture().catch(() => {});
      return false;
    }

    // Try native OS Picture-in-Picture floating window first
    if (
      typeof document !== 'undefined' &&
      document.pictureInPictureEnabled &&
      typeof this.video.requestPictureInPicture === 'function' &&
      this.video.readyState >= 1
    ) {
      try {
        await this.video.requestPictureInPicture();
        return true;
      } catch {
        // Fall through to in-app floating pop-out window
      }
    }

    this.setLayout('popout');
    return true;
  }

  applyLayout() {
    this.container.dataset.layout = this.layoutMode;
  }

  setTempo(tempo) {
    this.baseTempo = Math.max(0.25, Math.min(2.0, tempo));
    if (!this.hasVideo) return;
    if (Math.abs(this.video.playbackRate - this.baseTempo) > 0.004) {
      this.video.playbackRate = this.baseTempo;
    }
  }

  _getEffectiveVideoTime(now = performance.now()) {
    if (!this._hasFrameClock || this.video.paused || this.video.seeking) {
      return this.video.currentTime;
    }
    // Use requestVideoFrameCallback clock when recently refreshed (< 250ms)
    const ageSec = Math.max(0, (now - this._framePerf) / 1000);
    if (ageSec < 0.25) {
      return this._frameMediaTime + ageSec * this.video.playbackRate;
    }
    return this.video.currentTime;
  }

  play(currentTimeSec, tempo) {
    if (!this.hasVideo) return;
    this.baseTempo = Math.max(0.25, Math.min(2.0, tempo));
    this.video.playbackRate = this.baseTempo;
    if (this.video.readyState >= 1 && Math.abs(this.video.currentTime - currentTimeSec) > 0.025) {
      this.video.currentTime = currentTimeSec;
      this._hasFrameClock = false;
      this.lastSnapPerf = performance.now();
    }
    this._startFrameClock();
    const p = this.video.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => {});
    }
  }

  pause(currentTimeSec) {
    if (!this.hasVideo) return;
    this.video.pause();
    this.video.playbackRate = this.baseTempo;
    this._hasFrameClock = false;
    if (this.video.readyState >= 1 && Math.abs(this.video.currentTime - currentTimeSec) > 0.02) {
      this.video.currentTime = currentTimeSec;
    }
  }

  snapTo(currentTimeSec) {
    if (!this.hasVideo) return;
    if (this.video.readyState >= 1) {
      this.video.currentTime = currentTimeSec;
      this._hasFrameClock = false;
      this.lastSnapPerf = performance.now();
    }
  }

  syncTick(audioTimeSec, isPlaying, tempo) {
    if (!this.hasVideo || this.video.readyState < 2) return;
    const baseRate = Math.max(0.25, Math.min(2.0, tempo));
    this.baseTempo = baseRate;

    if (isPlaying && this.video.paused) {
      const p = this.video.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } else if (!isPlaying && !this.video.paused) {
      this.video.pause();
    }

    const now = performance.now();
    const videoTime = this._getEffectiveVideoTime(now);
    const err = audioTimeSec - videoTime; // positive = video is behind audio
    const absErr = Math.abs(err);

    if (isPlaying) {
      if (!this.video.seeking && absErr > 0.35 && now - this.lastSnapPerf > 220) {
        // Large jump (scrub / loop wrap / anchor seek) -> hard seek once
        this.video.currentTime = Math.max(0, audioTimeSec);
        this._hasFrameClock = false;
        this.lastSnapPerf = now;
        this.video.playbackRate = baseRate;
      } else if (!this.video.seeking) {
        // Micro-PLL phase lock: smoothly pull video into dead-zero drift without stalling frames
        if (absErr <= 0.012) {
          if (Math.abs(this.video.playbackRate - baseRate) > 0.002) {
            this.video.playbackRate = baseRate;
          }
        } else {
          const nudge = Math.max(-0.08, Math.min(0.08, err * 0.85));
          const targetRate = Math.max(0.25, Math.min(2.0, baseRate * (1 + nudge)));
          if (Math.abs(this.video.playbackRate - targetRate) > 0.003) {
            this.video.playbackRate = targetRate;
          }
        }
      }
    } else {
      if (!this.video.seeking && absErr > 0.03 && now - this.lastSnapPerf > 180) {
        this.video.currentTime = Math.max(0, audioTimeSec);
        this.lastSnapPerf = now;
      }
    }

    if (this.syncBadge) {
      const ms = Math.round(absErr * 1000);
      this.syncBadge.textContent = ms <= 35 ? 'Synced' : `Sync ±${ms}ms`;
    }
  }
}
