/**
 * WSOLA (Waveform Similarity Overlap-Add) + Cubic Hermite Pitch Resampler.
 *
 * Designed to run inside an AudioWorkletProcessor as well as in Node tests.
 * Provides independent, high-quality musical time-stretching (tempo) and
 * pitch shifting (transposition in semitones + cents), plus sample-accurate
 * loop wrapping with anti-click crossfading.
 */

const RING_SIZE = 16384; // Must be power of 2
const RING_MASK = RING_SIZE - 1;

export class WsolaPitchEngine {
  /**
   * @param {object} [opts]
   * @param {number} [opts.windowSize=2560] WSOLA synthesis window length (must be even)
   * @param {number} [opts.searchRadius=640] Cross-correlation search tolerance (+/- samples)
   */
  constructor(opts = {}) {
    this.windowSize = opts.windowSize ?? 2560;
    this.hopS = this.windowSize >> 1; // 50% overlap for exact Hann COLA
    this.searchRadius = opts.searchRadius ?? 640;

    // Precompute exact COLA Hann window
    this.hann = new Float32Array(this.windowSize);
    for (let i = 0; i < this.windowSize; i++) {
      this.hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / this.windowSize));
    }

    // Source buffers
    this.left = new Float32Array(0);
    this.right = new Float32Array(0);
    this.totalSamples = 0;
    this.sampleRate = 44100;

    // Transport & DSP parameters
    this.tempo = 1.0;
    this.semitones = 0;
    this.cents = 0;
    this.pitchFactor = 1.0;
    this.playing = false;

    // Loop configuration
    this.loopEnabled = false;
    this.loopStart = 0;
    this.loopEnd = 0;

    // Stereo monitoring mode: 'stereo' | 'mono' | 'left' | 'right' | 'side'
    this.channelMode = 'stereo';

    // Internal playback state
    this.bypass = true;
    this.directPos = 0; // Floating sample index used in bypass mode
    this.nominalPos = 0; // Floating sample index used by WSOLA analysis
    this.prevBestPos = 0;
    this.inLoopActive = false;

    // WSOLA overlap tail buffers
    this.overlapL = new Float32Array(this.hopS);
    this.overlapR = new Float32Array(this.hopS);
    this.wsolaPrimed = false;

    // Ring buffer holding time-stretched intermediate audio for the resampler
    this.ringL = new Float32Array(RING_SIZE);
    this.ringR = new Float32Array(RING_SIZE);
    this.ringWriteIdx = 0;
    this.ringReadPos = 0; // Fractional index relative to monotonic stream counter
    this.ringReadBase = 0; // Monotonic integer samples consumed/base
    this.ringTotalWritten = 0;

    // Smooth gain ramp to prevent clicks on play/pause/seek/wrap
    this.fadeSamplesRemaining = 0;
    this.fadeTotal = 160;
    this.lastOutL = 0;
    this.lastOutR = 0;
    this.snapOutL = 0;
    this.snapOutR = 0;

    // Callbacks / notifications
    this.onEnded = null;
    this.onLoopWrap = null;
  }

  /**
   * Load stereo audio buffers into the engine.
   * @param {Float32Array} left
   * @param {Float32Array} right
   * @param {number} sampleRate
   */
  loadBuffer(left, right, sampleRate) {
    this.left = left || new Float32Array(0);
    this.right = right || this.left;
    this.totalSamples = this.left.length;
    this.sampleRate = sampleRate || 44100;
    this.loopStart = 0;
    this.loopEnd = this.totalSamples;
    this.seek(0);
  }

  setTempo(tempo) {
    const clamped = Math.max(0.25, Math.min(2.0, Number(tempo) || 1.0));
    if (Math.abs(clamped - this.tempo) < 1e-6) return;
    const currentPos = this.getPositionSamples();
    this.tempo = clamped;
    this._updateBypassState(currentPos);
  }

  setTransposition(semitones, cents = 0) {
    const s = Math.max(-12, Math.min(12, Number(semitones) || 0));
    const c = Math.max(-50, Math.min(50, Number(cents) || 0));
    const nextPitch = Math.pow(2, (s + c / 100) / 12);
    if (Math.abs(nextPitch - this.pitchFactor) < 1e-6) return;
    const currentPos = this.getPositionSamples();
    this.semitones = s;
    this.cents = c;
    this.pitchFactor = nextPitch;
    this._updateBypassState(currentPos);
  }

  setChannelMode(mode) {
    this.channelMode = mode || 'stereo';
  }

  setLoop(enabled, startSample, endSample) {
    this.loopEnabled = Boolean(enabled);
    if (this.totalSamples > 0) {
      const s = Math.max(0, Math.min(this.totalSamples - 1, Math.floor(startSample || 0)));
      const e = Math.max(s + 1, Math.min(this.totalSamples, Math.floor(endSample || this.totalSamples)));
      this.loopStart = s;
      this.loopEnd = e;
    } else {
      this.loopStart = 0;
      this.loopEnd = 0;
    }
    const pos = this.getPositionSamples();
    this.inLoopActive = this.loopEnabled && pos >= this.loopStart && pos < this.loopEnd;
  }

  setPlaying(playing) {
    const next = Boolean(playing);
    if (next === this.playing) return;
    this.playing = next;
    if (next) {
      this._triggerFade(128);
      if (this.getPositionSamples() >= this.totalSamples - 1) {
        this.seek(0);
      }
    }
  }

  seek(samplePos) {
    const clamped = Math.max(0, Math.min(Math.max(0, this.totalSamples - 1), Number(samplePos) || 0));
    this.directPos = clamped;
    this.nominalPos = clamped;
    this.prevBestPos = Math.round(clamped) - this.hopS;
    this.inLoopActive = this.loopEnabled && clamped >= this.loopStart && clamped < this.loopEnd;
    this._resetWsolaBuffers();
    this._triggerFade(160);
  }

  /**
   * Current heard playback position in source samples.
   */
  getPositionSamples() {
    if (this.totalSamples === 0) return 0;
    if (this.bypass) {
      return Math.max(0, Math.min(this.totalSamples, this.directPos));
    }
    const bufferedWsolaSamples = Math.max(0, this.ringTotalWritten - this.ringReadPos);
    const stretchRatio = this.tempo / this.pitchFactor;
    let heard = this.nominalPos - bufferedWsolaSamples * stretchRatio;
    if (this.inLoopActive && this.loopEnabled && this.loopEnd > this.loopStart) {
      const loopLen = this.loopEnd - this.loopStart;
      while (heard < this.loopStart) heard += loopLen;
      while (heard >= this.loopEnd) heard -= loopLen;
    }
    return Math.max(0, Math.min(this.totalSamples, heard));
  }

  _updateBypassState(currentPos) {
    const shouldBypass =
      Math.abs(this.tempo - 1.0) < 1e-4 && Math.abs(this.pitchFactor - 1.0) < 1e-4;
    if (shouldBypass !== this.bypass) {
      this.bypass = shouldBypass;
      this.directPos = currentPos;
      this.nominalPos = currentPos;
      this.prevBestPos = Math.round(currentPos) - this.hopS;
      this._resetWsolaBuffers();
      this._triggerFade(160);
    }
  }

  _resetWsolaBuffers() {
    this.overlapL.fill(0);
    this.overlapR.fill(0);
    this.wsolaPrimed = false;
    this.ringWriteIdx = 0;
    this.ringReadPos = 0;
    this.ringTotalWritten = 0;
  }

  _triggerFade(samples = 160) {
    this.snapOutL = this.lastOutL;
    this.snapOutR = this.lastOutR;
    this.fadeTotal = samples;
    this.fadeSamplesRemaining = samples;
  }

  /**
   * Read a single sample from source buffer, respecting active loop wrap.
   */
  _readSource(ch, idx) {
    if (this.totalSamples === 0) return 0;
    let i = idx;
    if (this.inLoopActive && this.loopEnabled && this.loopEnd - this.loopStart > 64) {
      const loopLen = this.loopEnd - this.loopStart;
      if (i >= this.loopEnd) {
        i = this.loopStart + ((i - this.loopStart) % loopLen);
      } else if (i < this.loopStart) {
        i = this.loopEnd - 1 - ((this.loopStart - 1 - i) % loopLen);
      }
    }
    if (i < 0 || i >= this.totalSamples) return 0;
    return ch[i];
  }

  _readMonoSource(idx) {
    return 0.5 * (this._readSource(this.left, idx) + this._readSource(this.right, idx));
  }

  /**
   * Two-stage coarse-to-fine normalized cross-correlation to find the most
   * phase-coherent analysis frame near `nominalCenter`.
   */
  _findBestMatch(nominalCenter, naturalNext) {
    const hop = this.hopS;
    const radius = this.searchRadius;
    const startOffset = -radius;
    const endOffset = radius;

    // Precompute energy of reference template at naturalNext
    let refEnergy = 0;
    for (let i = 0; i < hop; i += 4) {
      const v = this._readMonoSource(naturalNext + i);
      refEnergy += v * v;
    }
    if (refEnergy < 1e-8) {
      return nominalCenter;
    }

    // Stage 1: Coarse search (stride 4 in offset and sample index)
    let bestCoarseOffset = 0;
    let bestCoarseScore = -Infinity;

    for (let off = startOffset; off <= endOffset; off += 4) {
      const cand = nominalCenter + off;
      let dot = 0;
      let candEnergy = 0;
      for (let i = 0; i < hop; i += 4) {
        const a = this._readMonoSource(naturalNext + i);
        const b = this._readMonoSource(cand + i);
        dot += a * b;
        candEnergy += b * b;
      }
      const score = dot / (Math.sqrt(candEnergy) + 1e-6);
      if (score > bestCoarseScore) {
        bestCoarseScore = score;
        bestCoarseOffset = off;
      }
    }

    // Stage 2: Fine search around best coarse peak (+/- 4 samples, stride 2)
    let bestFineOffset = bestCoarseOffset;
    let bestFineScore = -Infinity;
    const fineMin = Math.max(startOffset, bestCoarseOffset - 4);
    const fineMax = Math.min(endOffset, bestCoarseOffset + 4);

    for (let off = fineMin; off <= fineMax; off++) {
      const cand = nominalCenter + off;
      let dot = 0;
      let candEnergy = 0;
      for (let i = 0; i < hop; i += 2) {
        const a = this._readMonoSource(naturalNext + i);
        const b = this._readMonoSource(cand + i);
        dot += a * b;
        candEnergy += b * b;
      }
      const score = dot / (Math.sqrt(candEnergy) + 1e-6);
      if (score > bestFineScore) {
        bestFineScore = score;
        bestFineOffset = off;
      }
    }

    return nominalCenter + bestFineOffset;
  }

  /**
   * Synthesize one hopS-length WSOLA frame into the intermediate ring buffer.
   */
  _synthesizeWsolaHop() {
    const hop = this.hopS;
    const stretchRatio = this.tempo / this.pitchFactor;
    const nominalCenter = Math.round(this.nominalPos);

    let bestPos;
    if (!this.wsolaPrimed) {
      bestPos = nominalCenter;
      // Prime overlap with [nominalCenter .. nominalCenter + hop) so the first
      // synthesized hop reconstructs [nominalCenter .. nominalCenter + hop) at unity gain.
      for (let i = 0; i < hop; i++) {
        this.overlapL[i] = this._readSource(this.left, bestPos + i) * this.hann[hop + i];
        this.overlapR[i] = this._readSource(this.right, bestPos + i) * this.hann[hop + i];
      }
      this.wsolaPrimed = true;
      this.prevBestPos = bestPos - hop;
      return;
    }

    const naturalNext = this.prevBestPos + hop;
    bestPos = this._findBestMatch(nominalCenter, naturalNext);

    for (let i = 0; i < hop; i++) {
      const wIn = this.hann[i];
      const wOut = this.hann[hop + i];
      const sL = this._readSource(this.left, bestPos + i);
      const sR = this._readSource(this.right, bestPos + i);
      const outL = this.overlapL[i] + sL * wIn;
      const outR = this.overlapR[i] + sR * wIn;

      const idx = (this.ringWriteIdx + i) & RING_MASK;
      this.ringL[idx] = outL;
      this.ringR[idx] = outR;

      this.overlapL[i] = this._readSource(this.left, bestPos + hop + i) * wOut;
      this.overlapR[i] = this._readSource(this.right, bestPos + hop + i) * wOut;
    }

    this.ringWriteIdx = (this.ringWriteIdx + hop) & RING_MASK;
    this.ringTotalWritten += hop;
    this.prevBestPos = bestPos;
    this._advanceNominal(hop * stretchRatio);
  }

  _advanceNominal(delta) {
    const prev = this.nominalPos;
    let next = prev + delta;

    if (this.loopEnabled && this.loopEnd > this.loopStart) {
      if (!this.inLoopActive && prev < this.loopStart && next >= this.loopStart) {
        this.inLoopActive = true;
      }
      if (!this.inLoopActive && prev >= this.loopStart && prev < this.loopEnd) {
        this.inLoopActive = true;
      }
      if (this.inLoopActive && next >= this.loopEnd) {
        const loopLen = this.loopEnd - this.loopStart;
        next = this.loopStart + ((next - this.loopStart) % loopLen);
        this.prevBestPos = Math.round(next) - this.hopS;
        if (this.onLoopWrap) this.onLoopWrap();
      }
    }

    this.nominalPos = next;
  }

  _applyChannelMode(l, r) {
    switch (this.channelMode) {
      case 'mono': {
        const m = 0.5 * (l + r);
        return [m, m];
      }
      case 'left':
        return [l, l];
      case 'right':
        return [r, r];
      case 'side': {
        const s = 0.5 * (l - r);
        return [s, -s];
      }
      default:
        return [l, r];
    }
  }

  /**
   * 4-point Cubic Hermite spline interpolation from ring buffer.
   */
  _hermiteRing(ring, pos) {
    const i1 = Math.floor(pos);
    const frac = pos - i1;
    const i0 = i1 > 0 ? i1 - 1 : 0;
    const y0 = ring[i0 & RING_MASK];
    const y1 = ring[i1 & RING_MASK];
    const y2 = ring[(i1 + 1) & RING_MASK];
    const y3 = ring[(i1 + 2) & RING_MASK];

    const c0 = y1;
    const c1 = 0.5 * (y2 - y0);
    const c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
    const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
    return ((c3 * frac + c2) * frac + c1) * frac + c0;
  }

  /**
   * Render `numFrames` stereo samples into `outL`, `outR`.
   * @param {Float32Array} outL
   * @param {Float32Array} outR
   * @param {number} [numFrames=outL.length]
   */
  process(outL, outR, numFrames = outL.length) {
    if (!this.playing || this.totalSamples === 0) {
      outL.fill(0, 0, numFrames);
      outR.fill(0, 0, numFrames);
      this.lastOutL = 0;
      this.lastOutR = 0;
      return;
    }

    for (let i = 0; i < numFrames; i++) {
      let rawL = 0;
      let rawR = 0;

      if (this.bypass) {
        const idx = Math.floor(this.directPos);
        if (idx >= this.totalSamples) {
          this.playing = false;
          this.directPos = this.totalSamples;
          outL.fill(0, i, numFrames);
          outR.fill(0, i, numFrames);
          if (this.onEnded) this.onEnded();
          return;
        }
        rawL = this.left[idx];
        rawR = this.right[idx];

        const prev = this.directPos;
        let next = prev + 1;
        if (this.loopEnabled && this.loopEnd > this.loopStart) {
          if (!this.inLoopActive && prev >= this.loopStart && prev < this.loopEnd) {
            this.inLoopActive = true;
          }
          if (this.inLoopActive && next >= this.loopEnd) {
            next = this.loopStart;
            this._triggerFade(128);
            if (this.onLoopWrap) this.onLoopWrap();
          }
        }
        this.directPos = next;
      } else {
        // Ensure ring buffer has enough lookahead for 4-point Hermite interpolation
        while (this.ringTotalWritten - this.ringReadPos < 8) {
          this._synthesizeWsolaHop();
        }

        const heard = this.getPositionSamples();
        if (!this.inLoopActive && heard >= this.totalSamples) {
          this.playing = false;
          outL.fill(0, i, numFrames);
          outR.fill(0, i, numFrames);
          if (this.onEnded) this.onEnded();
          return;
        }

        rawL = this._hermiteRing(this.ringL, this.ringReadPos);
        rawR = this._hermiteRing(this.ringR, this.ringReadPos);
        this.ringReadPos += this.pitchFactor;
      }

      let [sL, sR] = this._applyChannelMode(rawL, rawR);

      if (this.fadeSamplesRemaining > 0) {
        const t = 1 - this.fadeSamplesRemaining / this.fadeTotal;
        sL = this.snapOutL * (1 - t) + sL * t;
        sR = this.snapOutR * (1 - t) + sR * t;
        this.fadeSamplesRemaining--;
      }

      outL[i] = sL;
      outR[i] = sR;
      this.lastOutL = sL;
      this.lastOutR = sR;
    }
  }
}
