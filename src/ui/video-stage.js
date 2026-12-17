/**
 * Synced video stage controller.
 * Mutes the <video> element and keeps its frame clock aligned with the
 * Web Audio transcription engine across tempo changes, seeks, and loops.
 */

export class VideoStage {
  /**
   * @param {object} els
   * @param {HTMLElement} els.container
   * @param {HTMLVideoElement} els.video
   * @param {HTMLElement} els.syncBadge
   */
  constructor(els) {
    this.container = els.container;
    this.video = els.video;
    this.syncBadge = els.syncBadge;
    this.objectUrl = null;
    this.hasVideo = false;
    this.layoutMode = 'theater'; // 'theater' | 'compact' | 'hidden'
    this.lastSnapPerf = 0;
  }

  loadFile(file) {
    this.clear();
    this.objectUrl = URL.createObjectURL(file);
    this.video.src = this.objectUrl;
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.preload = 'auto';
    this.video.load();
    this.hasVideo = true;
    this.container.hidden = false;
    this.applyLayout();
  }

  clear() {
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
    this.video.removeAttribute('src');
    this.video.load();
    this.hasVideo = false;
    this.container.hidden = true;
  }

  setLayout(mode) {
    this.layoutMode = mode;
    this.applyLayout();
  }

  applyLayout() {
    this.container.dataset.layout = this.layoutMode;
  }

  setTempo(tempo) {
    if (!this.hasVideo) return;
    const clamped = Math.max(0.25, Math.min(2.0, tempo));
    if (Math.abs(this.video.playbackRate - clamped) > 0.005) {
      this.video.playbackRate = clamped;
    }
  }

  play(currentTimeSec, tempo) {
    if (!this.hasVideo) return;
    this.setTempo(tempo);
    if (Math.abs(this.video.currentTime - currentTimeSec) > 0.05) {
      this.video.currentTime = currentTimeSec;
    }
    const p = this.video.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => {});
    }
  }

  pause(currentTimeSec) {
    if (!this.hasVideo) return;
    this.video.pause();
    if (Math.abs(this.video.currentTime - currentTimeSec) > 0.02) {
      this.video.currentTime = currentTimeSec;
    }
  }

  snapTo(currentTimeSec) {
    if (!this.hasVideo) return;
    if (this.video.readyState >= 1) {
      this.video.currentTime = currentTimeSec;
      this.lastSnapPerf = performance.now();
    }
  }

  syncTick(audioTimeSec, isPlaying, tempo) {
    if (!this.hasVideo || this.video.readyState < 2) return;
    this.setTempo(tempo);

    if (isPlaying && this.video.paused) {
      const p = this.video.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } else if (!isPlaying && !this.video.paused) {
      this.video.pause();
    }

    const drift = Math.abs(this.video.currentTime - audioTimeSec);
    const now = performance.now();
    // Avoid thrashing seeks while video decoder is already seeking
    if (!this.video.seeking && drift > 0.075 && now - this.lastSnapPerf > 180) {
      this.video.currentTime = audioTimeSec;
      this.lastSnapPerf = now;
    }

    if (this.syncBadge) {
      const ms = Math.round(drift * 1000);
      this.syncBadge.textContent = ms <= 60 ? 'Synced' : `Syncing · ${ms}ms`;
    }
  }
}
