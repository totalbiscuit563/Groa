/**
 * Studio-Grade Stereo Phase-Locked Vocoder + Pre-Echo-Free Transient Engine +
 * 16-Tap Polyphase Kaiser-Sinc Resampler.
 *
 * Replaces time-domain WSOLA & 4-pt Hermite with:
 *   1. 4096-pt (8x overlap / 512-sample hop @ sqrt-Hann COLA) packed stereo STFT
 *      phase vocoder with exact dual-offset (`D = 256`) instantaneous frequency estimation.
 *   2. Multi-peak Stereo Identity Phase Locking (Laroche-Dolson IPL) + bin-crossing peak
 *      propagation: rotates both L & R channels by the exact shared coherent phasor so
 *      dissonant chords, guitars, vocals, and stereo imaging stay locked even at 0.25x & +-12st.
 *   3. Adaptive Transient Pre-Echo Suppression & Broadband Phase-Lock Reset with
 *      source-time cooldown (prevents drum stuttering & smearing at 25% speed).
 *   4. Zero-alias FFT spectral lowpass for upward transpositions + 16-tap Kaiser-windowed
 *      Sinc polyphase resampler (`beta = 7.5`, <-80 dB stopband).
 */

const RING_SIZE = 32768; // Must be power of 2
const RING_MASK = RING_SIZE - 1;

const PV_FFT = 4096;
const PV_BINS = PV_FFT / 2 + 1; // 2049
const PV_HALF = PV_FFT / 2; // 2048
const PV_HOP = 512; // 8x overlap with sqrt-Hann (exact COLA sum = 4.0 -> * 0.25)
const PV_REF_DELTA = 256; // Exact integer sample offset for phase derivative
const PV_PRIMES = 7; // 7 hops pre-roll = 3.5 hops lookahead -> 0-sample center alignment
const PV_CENTER_SHIFT = 1792; // 3.5 * PV_HOP
const TWO_PI = 2 * Math.PI;

// Precomputed 4096-pt FFT tables + symmetric sqrt-Hann window
function buildFftTables(n) {
  const bits = Math.round(Math.log2(n));
  const bitRev = new Uint16Array(n);
  const cos = new Float32Array(n / 2);
  const sin = new Float32Array(n / 2);
  const win = new Float32Array(n);
  const omegaBin = new Float32Array(n / 2 + 1);

  for (let i = 0; i < n; i++) {
    let x = i;
    let r = 0;
    for (let b = 0; b < bits; b++) {
      r = (r << 1) | (x & 1);
      x >>>= 1;
    }
    bitRev[i] = r;
  }
  for (let i = 0; i < n / 2; i++) {
    const a = (-TWO_PI * i) / n;
    cos[i] = Math.cos(a);
    sin[i] = Math.sin(a);
  }
  for (let i = 0; i < n; i++) {
    win[i] = Math.sqrt(0.5 * (1 - Math.cos((TWO_PI * i) / n)));
  }
  for (let k = 0; k <= n / 2; k++) {
    omegaBin[k] = (TWO_PI * k) / n;
  }
  return { n, bitRev, cos, sin, win, omegaBin };
}

const PV_TBL = buildFftTables(PV_FFT);

function fftInPlace(re, im, tbl, inverse) {
  const { n, bitRev, cos, sin } = tbl;
  for (let i = 0; i < n; i++) {
    const j = bitRev[i];
    if (j > i) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >>> 1;
    const step = n / size;
    for (let i = 0; i < n; i += size) {
      let idx = 0;
      for (let j = 0; j < half; j++) {
        const wr = cos[idx];
        const wi = inverse ? -sin[idx] : sin[idx];
        idx += step;
        const a = i + j;
        const b = a + half;
        const br = re[b];
        const bi = im[b];
        const tr = wr * br - wi * bi;
        const ti = wr * bi + wi * br;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
  if (inverse) {
    const invN = 1 / n;
    for (let i = 0; i < n; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}

function wrapPi(x) {
  let y = x - Math.round(x / TWO_PI) * TWO_PI;
  if (y > Math.PI) y -= TWO_PI;
  else if (y < -Math.PI) y += TWO_PI;
  return y;
}

// Precomputed 16-tap Kaiser-windowed Sinc table (256 fractional phases, beta = 7.5)
const SINC_TAPS = 16;
const SINC_HALF = SINC_TAPS / 2; // 8 (indices -7..+8 around floor(pos))
const SINC_PHASES = 256;

function besselI0(x) {
  let sum = 1.0;
  let term = 1.0;
  const xHalf = x * 0.5;
  for (let k = 1; k <= 20; k++) {
    const f = xHalf / k;
    term *= f * f;
    sum += term;
    if (term < 1e-12 * sum) break;
  }
  return sum;
}

function buildSincTable() {
  const beta = 7.5;
  const invI0 = 1 / besselI0(beta);
  const tbl = new Float32Array(SINC_PHASES * SINC_TAPS);
  for (let p = 0; p < SINC_PHASES; p++) {
    const frac = p / SINC_PHASES;
    const off = p * SINC_TAPS;
    let sum = 0;
    for (let j = 0; j < SINC_TAPS; j++) {
      const n = j - (SINC_HALF - 1) - frac; // ranges roughly -7..+8
      const norm = n / SINC_HALF;
      const arg = 1 - norm * norm;
      const win = arg > 0 ? besselI0(beta * Math.sqrt(arg)) * invI0 : 0;
      const sinc = Math.abs(n) < 1e-7 ? 1.0 : Math.sin(Math.PI * n) / (Math.PI * n);
      const val = sinc * win;
      tbl[off + j] = val;
      sum += val;
    }
    const invSum = 1 / (sum || 1);
    for (let j = 0; j < SINC_TAPS; j++) {
      tbl[off + j] *= invSum;
    }
  }
  return tbl;
}

const SINC_TABLE = buildSincTable();

export class WsolaPitchEngine {
  /**
   * @param {object} [opts]
   * @param {number} [opts.windowSize=4096] Phase vocoder synthesis/analysis frame size
   */
  constructor(opts = {}) {
    this.windowSize = opts.windowSize ?? PV_FFT;
    this.hopS = PV_HOP;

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

    // Precomputed zero-latency 4-stem buffers (drums, bass, vocals, other)
    this.stems = null;
    this.hasPrecomputedStems = false;
    this.stemMutes = { drums: false, other: false, bass: false, vocals: false };
    this.anyStemMute = false;

    // Internal playback state
    this.bypass = true;
    this.directPos = 0;
    this.nominalPos = 0; // Source sample position corresponding to next emitted PV block start
    this.inLoopActive = false;

    // Phase-Vocoder OLA & State Buffers (zero allocation during process)
    this.olaL = new Float32Array(PV_FFT);
    this.olaR = new Float32Array(PV_FFT);
    this.pvPrimed = false;
    this.pvSubPos = 0;

    // Working STFT buffers
    this.reCurr = new Float32Array(PV_FFT);
    this.imCurr = new Float32Array(PV_FFT);
    this.rePrev = new Float32Array(PV_FFT);
    this.imPrev = new Float32Array(PV_FFT);

    this.cLr = new Float32Array(PV_BINS);
    this.cLi = new Float32Array(PV_BINS);
    this.cRr = new Float32Array(PV_BINS);
    this.cRi = new Float32Array(PV_BINS);

    this.pLr = new Float32Array(PV_BINS);
    this.pLi = new Float32Array(PV_BINS);
    this.pRr = new Float32Array(PV_BINS);
    this.pRi = new Float32Array(PV_BINS);

    // Cache of last analyzed frame to halve FFT work when pos0 - PV_REF_DELTA === cachedPos0
    this.cachedPos0 = -999999999;
    this.cacheValid = false;
    this.cachedLr = new Float32Array(PV_BINS);
    this.cachedLi = new Float32Array(PV_BINS);
    this.cachedRr = new Float32Array(PV_BINS);
    this.cachedRi = new Float32Array(PV_BINS);

    // Phase vocoder per-bin tracking & IPL rigid regions
    this.mag = new Float32Array(PV_BINS);
    this.smoothMag = new Float32Array(PV_BINS);
    this.refAngle = new Float32Array(PV_BINS);
    this.omegaTrue = new Float32Array(PV_BINS);
    this.synthPhase = new Float32Array(PV_BINS);
    this.prevSynthPhase = new Float32Array(PV_BINS);
    this.prevPeakFlags = new Uint8Array(PV_BINS);
    this.peakIndices = new Int32Array(PV_BINS);
    this.peakCount = 0;
    this.binRotR = new Float32Array(PV_BINS);
    this.binRotI = new Float32Array(PV_BINS);
    this.pvPhaseInit = false;

    // Precompute crisp 1024-pt transient core window for anti-smear transient reconstruction
    this.transientWin = new Float32Array(1024);
    for (let n = 0; n < 1024; n++) {
      this.transientWin[n] = 0.5 * (1 - Math.cos((TWO_PI * n) / 1024));
    }

    // Transient & Pre-echo protection state
    this.subEnergy = new Float32Array(8);
    this.transientCooldown = 0;
    this.pendingResetActive = false;

    // Ring buffer holding time-stretched intermediate audio for the Sinc resampler
    this.ringL = new Float32Array(RING_SIZE);
    this.ringR = new Float32Array(RING_SIZE);
    this.ringWriteIdx = 0;
    this.ringReadPos = 0;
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
    this.stems = null;
    this.hasPrecomputedStems = false;
    this.cacheValid = false;
    this.loopStart = 0;
    this.loopEnd = this.totalSamples;
    this.seek(0);
  }

  setSeparatedStems(stems) {
    if (!stems || !stems.drumsL || stems.drumsL.length !== this.totalSamples) {
      this.stems = null;
      this.hasPrecomputedStems = false;
      this.cacheValid = false;
      return;
    }
    this.stems = stems;
    this.hasPrecomputedStems = true;
    this.cacheValid = false;
    this._resetPvBuffers();
    this._triggerFade(160);
  }

  setStemMutes(mutes) {
    if (!mutes || typeof mutes !== 'object') return;
    this.stemMutes.drums = Boolean(mutes.drums);
    this.stemMutes.other = Boolean(mutes.other);
    this.stemMutes.bass = Boolean(mutes.bass);
    this.stemMutes.vocals = Boolean(mutes.vocals);
    this.anyStemMute =
      this.stemMutes.drums || this.stemMutes.other || this.stemMutes.bass || this.stemMutes.vocals;
    this.cacheValid = false;
    if (this.hasPrecomputedStems) {
      this._triggerFade(128);
    }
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
    this.cacheValid = false;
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
    this.inLoopActive = this.loopEnabled && clamped >= this.loopStart && clamped < this.loopEnd;
    this.cacheValid = false;
    this._resetPvBuffers();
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
    const bufferedStretched = Math.max(0, this.ringTotalWritten - this.ringReadPos);
    const stretchRatio = this.tempo / this.pitchFactor;
    let heard = this.nominalPos - bufferedStretched * stretchRatio;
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
      this._resetPvBuffers();
      this._triggerFade(160);
    }
  }

  _resetPvBuffers() {
    this.olaL.fill(0);
    this.olaR.fill(0);
    this.pvPrimed = false;
    this.pvPhaseInit = false;
    this.smoothMag.fill(0);
    this.prevPeakFlags.fill(0);
    this.transientCooldown = 0;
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

  _sampleDirect(isRight, i) {
    if (!this.hasPrecomputedStems || !this.stems || !this.anyStemMute) {
      return (isRight ? this.right : this.left)[i];
    }
    const s = this.stems;
    const gD = this.stemMutes.drums ? 0 : 1;
    const gB = this.stemMutes.bass ? 0 : 1;
    const gV = this.stemMutes.vocals ? 0 : 1;
    const gO = this.stemMutes.other ? 0 : 1;
    if (isRight) {
      return s.drumsR[i] * gD + s.bassR[i] * gB + s.vocalsR[i] * gV + s.otherR[i] * gO;
    }
    return s.drumsL[i] * gD + s.bassL[i] * gB + s.vocalsL[i] * gV + s.otherL[i] * gO;
  }

  /**
   * Read a single sample from source buffer (or precomputed stem mix), respecting active loop wrap.
   */
  _readSource(chOrIsRight, idx) {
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
    const isRight = chOrIsRight === true;
    return this._sampleDirect(isRight, i);
  }

  /**
   * Analyze a centered 4096-pt stereo window around `centerPos` into packed L/R bin arrays.
   * When `suppressFuturePreEcho` is true, measures sub-block energy and gently guards sharp
   * incoming hits on the far right edge so they do not bleed early as pre-echo.
   */
  _analyzeStereoFrame(centerPos, outLr, outLi, outRr, outRi, checkTransient) {
    const start = centerPos - PV_HALF;
    const { win } = PV_TBL;
    const re = this.reCurr;
    const im = this.imCurr;

    if (checkTransient) {
      this.subEnergy.fill(0);
    }

    for (let n = 0; n < PV_FFT; n++) {
      const si = start + n;
      const sL = this._readSource(false, si);
      const sR = this._readSource(true, si);
      if (checkTransient) {
        this.subEnergy[n >>> 9] += sL * sL + sR * sR;
      }
      const w = win[n];
      re[n] = sL * w;
      im[n] = sR * w;
    }

    // Detect pre-echo vs centered onset vs post-echo when requested
    let isCenteredTransient = false;
    if (checkTransient) {
      const ePast = (this.subEnergy[1] + this.subEnergy[2]) * 0.5;
      const eCenter = (this.subEnergy[3] + this.subEnergy[4]) * 0.5;
      const eRight1 = this.subEnergy[5];
      const eRightEdge = (this.subEnergy[6] + this.subEnergy[7]) * 0.5;
      const eLeftEdge = (this.subEnergy[0] + this.subEnergy[1]) * 0.5;

      // 1. Pre-echo guard: incoming hit in future right half while center is still quiet
      const maxRight = Math.max(eRight1, eRightEdge);
      if (maxRight > Math.max(0.015, eCenter * 3.2, ePast * 3.2)) {
        const ratio = Math.sqrt(Math.max(eCenter, ePast, 1e-6) / (maxRight + 1e-9));
        const guard = Math.max(0.08, Math.min(1.0, ratio * 1.15));
        for (let n = 2560; n < PV_FFT; n++) {
          const t = (n - 2560) / 1536;
          const fade = 1 - t * (1 - guard);
          re[n] *= fade;
          im[n] *= fade;
        }
      }

      // 2. Post-echo guard: already-passed transient sitting in left edge after cooldown fired
      if (this.transientCooldown > 0 && eLeftEdge > Math.max(0.015, eCenter * 2.8)) {
        const ratio = Math.sqrt(Math.max(eCenter, 1e-6) / (eLeftEdge + 1e-9));
        const guard = Math.max(0.10, Math.min(1.0, ratio * 1.15));
        for (let n = 0; n < 1536; n++) {
          const t = (1536 - n) / 1536;
          const fade = 1 - t * (1 - guard);
          re[n] *= fade;
          im[n] *= fade;
        }
      }

      // 3. True onset centered in [1536..2560]: mark for phase-lock reset if cooldown expired
      if (
        this.transientCooldown <= 0 &&
        eCenter > Math.max(0.02, ePast * 2.8) &&
        eCenter >= eRight1 * 0.80
      ) {
        isCenteredTransient = true;
      }
    }

    fftInPlace(re, im, PV_TBL, false);

    outLr[0] = re[0]; outLi[0] = 0;
    outRr[0] = im[0]; outRi[0] = 0;
    outLr[PV_HALF] = re[PV_HALF]; outLi[PV_HALF] = 0;
    outRr[PV_HALF] = im[PV_HALF]; outRi[PV_HALF] = 0;

    for (let k = 1; k < PV_HALF; k++) {
      const mk = PV_FFT - k;
      const zr = re[k];
      const zi = im[k];
      const znr = re[mk];
      const zni = im[mk];

      outLr[k] = 0.5 * (zr + znr);
      outLi[k] = 0.5 * (zi - zni);
      outRr[k] = 0.5 * (zi + zni);
      outRi[k] = 0.5 * (znr - zr);
    }

    return isCenteredTransient;
  }

  /**
   * Run one Phase-Vocoder synthesis frame centered at `centerSample` into `ola`,
   * applying IPL peak phase locking & transient reset, and shift out `PV_HOP` samples.
   */
  _processPvFrame(centerSample, emitToRing, stretchRatio) {
    const pos0 = Math.round(centerSample);
    const prevPos = pos0 - PV_REF_DELTA;

    // Analyze current centered frame (with pre-echo guard + transient check)
    const isTransientHit = this._analyzeStereoFrame(
      pos0,
      this.cLr,
      this.cLi,
      this.cRr,
      this.cRi,
      true
    );

    // Analyze reference frame `PV_REF_DELTA` samples earlier (reuse cache when pos0 - D === cachedPos0!)
    if (this.cacheValid && this.cachedPos0 === prevPos) {
      this.pLr.set(this.cachedLr);
      this.pLi.set(this.cachedLi);
      this.pRr.set(this.cachedRr);
      this.pRi.set(this.cachedRi);
    } else {
      this._analyzeStereoFrame(prevPos, this.pLr, this.pLi, this.pRr, this.pRi, false);
    }

    // Update cache with current untouched frame
    this.cachedPos0 = pos0;
    this.cacheValid = true;
    this.cachedLr.set(this.cLr);
    this.cachedLi.set(this.cLi);
    this.cachedRr.set(this.cRr);
    this.cachedRi.set(this.cRi);

    const { omegaBin } = PV_TBL;
    const invDelta = 1 / PV_REF_DELTA;
    let fluxSum = 0;
    let magSum = 0;

    // 1. Compute combined stereo magnitude, coherent reference phase, and exact omega_true
    for (let k = 0; k < PV_BINS; k++) {
      const lr = this.cLr[k], li = this.cLi[k];
      const rr = this.cRr[k], ri = this.cRi[k];
      const plr = this.pLr[k], pli = this.pLi[k];
      const prr = this.pRr[k], pri = this.pRi[k];

      const powL = lr * lr + li * li;
      const powR = rr * rr + ri * ri;
      const m = Math.sqrt(0.5 * (powL + powR));
      this.mag[k] = m;

      if (k > 25) {
        const sm = this.smoothMag[k];
        if (m > sm * 1.4) fluxSum += m - sm;
        magSum += m;
        this.smoothMag[k] = sm + (m - sm) * 0.25;
      } else {
        this.smoothMag[k] = m;
      }

      // Coherent dominant stereo phasor for joint L/R phase advance (preserves stereo width!)
      const midR = lr + rr;
      const midI = li + ri;
      const pMid = midR * midR + midI * midI;
      let refR, refI, prevR, prevI;
      if (pMid >= (powL + powR) * 0.45) {
        refR = midR; refI = midI;
        prevR = plr + prr; prevI = pli + pri;
      } else if (powL >= powR) {
        refR = lr; refI = li;
        prevR = plr; prevI = pli;
      } else {
        refR = rr; refI = ri;
        prevR = prr; prevI = pri;
      }

      this.refAngle[k] = Math.atan2(refI, refR);

      // Exact unwrapped cross-conjugate phase increment over `PV_REF_DELTA` samples
      const crossR = refR * prevR + refI * prevI;
      const crossI = refI * prevR - refR * prevI;
      const dPhiRaw = Math.atan2(crossI, crossR);
      const omegaNom = omegaBin[k];
      const dev = wrapPi(dPhiRaw - omegaNom * PV_REF_DELTA);
      this.omegaTrue[k] = omegaNom + dev * invDelta;
    }

    const specTransient = magSum > 1e-4 && fluxSum / (magSum + 1e-9) > 0.42;
    const doPhaseReset =
      !this.pvPhaseInit || (this.transientCooldown <= 0 && (isTransientHit || specTransient));

    if (doPhaseReset) {
      for (let k = 0; k < PV_BINS; k++) {
        this.synthPhase[k] = this.refAngle[k];
        this.prevSynthPhase[k] = this.refAngle[k];
      }
      this.pvPhaseInit = true;
      if (this.pvPrimed && (isTransientHit || specTransient)) {
        // Prevent re-resetting during the same hit at slow 0.25x playback!
        const srcStep = Math.max(1, PV_HOP * stretchRatio);
        this.transientCooldown = Math.max(3, Math.ceil((0.032 * this.sampleRate) / srcStep));
      }
    } else {
      if (this.transientCooldown > 0) this.transientCooldown--;

      // 2. Multi-Peak Identity Phase Locking (Laroche-Dolson IPL)
      let pCount = 0;
      for (let k = 1; k < PV_BINS - 1; k++) {
        const m = this.mag[k];
        if (m > 1e-8 && m >= this.mag[k - 1] && m > this.mag[k + 1]) {
          this.peakIndices[pCount++] = k;
        }
      }
      if (pCount === 0) {
        this.peakIndices[pCount++] = 1;
      }
      this.peakCount = pCount;

      // Advance synthesis phase ONLY at spectral peaks (with +-2 bin pitch-tracking lookup)
      for (let i = 0; i < pCount; i++) {
        const p = this.peakIndices[i];
        let srcPhaseIdx = p;
        if (!this.prevPeakFlags[p]) {
          // Track bin-crossing vibrato/bends from adjacent previous peak
          let bestPrevMag = -1;
          const lo = p > 2 ? p - 2 : 0;
          const hi = p + 2 < PV_BINS ? p + 2 : PV_BINS - 1;
          for (let q = lo; q <= hi; q++) {
            if (this.prevPeakFlags[q] && this.smoothMag[q] > bestPrevMag) {
              bestPrevMag = this.smoothMag[q];
              srcPhaseIdx = q;
            }
          }
        }
        const adv = this.omegaTrue[p] * PV_HOP;
        const nextTheta = wrapPi(this.prevSynthPhase[srcPhaseIdx] + adv);
        this.synthPhase[p] = nextTheta;

        const rot = nextTheta - this.refAngle[p];
        this.binRotR[p] = Math.cos(rot);
        this.binRotI[p] = Math.sin(rot);
      }

      // Assign rigid region boundaries at spectral valleys between adjacent peaks
      this.prevPeakFlags.fill(0);
      let startBin = 0;
      for (let i = 0; i < pCount; i++) {
        const p = this.peakIndices[i];
        this.prevPeakFlags[p] = 1;
        let endBin = PV_BINS - 1;
        if (i < pCount - 1) {
          const pNext = this.peakIndices[i + 1];
          // Find minimum-magnitude spectral valley between p and pNext
          let valley = (p + pNext) >>> 1;
          let minVal = this.mag[valley];
          for (let b = p + 1; b < pNext; b++) {
            if (this.mag[b] < minVal) {
              minVal = this.mag[b];
              valley = b;
            }
          }
          endBin = valley;
        }
        const rotR = this.binRotR[p];
        const rotI = this.binRotI[p];
        const pPhase = this.synthPhase[p];
        const pRef = this.refAngle[p];

        for (let b = startBin; b <= endBin; b++) {
          this.binRotR[b] = rotR;
          this.binRotI[b] = rotI;
          // Propagate locked bin phase smoothly for next hop's vibrato tracking
          this.synthPhase[b] = wrapPi(this.refAngle[b] + pPhase - pRef);
        }
        startBin = endBin + 1;
      }

      this.prevSynthPhase.set(this.synthPhase);

      // 3. Rotate BOTH Left and Right complex spectra by the EXACT SAME rigid-region phasor
      // Zero-alias brickwall rolloff if pitching UP (`pitchFactor > 1.0`)
      const maxOutBin = this.pitchFactor > 1.005 ? PV_HALF / this.pitchFactor : PV_BINS;
      const rollStart = maxOutBin * 0.90;
      const rollSpan = Math.max(1, maxOutBin * 0.08);

      for (let k = 1; k < PV_HALF; k++) {
        let lpGain = 1.0;
        if (k >= rollStart) {
          if (k >= maxOutBin * 0.98) lpGain = 0;
          else {
            const u = (k - rollStart) / rollSpan;
            lpGain = 0.5 * (1 + Math.cos(Math.PI * Math.min(1, u)));
          }
        }
        const rotR = this.binRotR[k] * lpGain;
        const rotI = this.binRotI[k] * lpGain;

        const lr = this.cLr[k], li = this.cLi[k];
        const rr = this.cRr[k], ri = this.cRi[k];

        const oLr = lr * rotR - li * rotI;
        const oLi = lr * rotI + li * rotR;
        const oRr = rr * rotR - ri * rotI;
        const oRi = rr * rotI + ri * rotR;

        this.reCurr[k] = oLr - oRi;
        this.imCurr[k] = oLi + oRr;
        const mk = PV_FFT - k;
        this.reCurr[mk] = oLr + oRi;
        this.imCurr[mk] = oRr - oLi;
      }
      // Re-pack DC & Nyquist
      this.reCurr[0] = this.cLr[0];
      this.imCurr[0] = this.cRr[0];
      if (this.pitchFactor > 1.02) {
        this.reCurr[PV_HALF] = 0;
        this.imCurr[PV_HALF] = 0;
      } else {
        this.reCurr[PV_HALF] = this.cLr[PV_HALF];
        this.imCurr[PV_HALF] = this.cRr[PV_HALF];
      }
    }

    // If phase-reset skipped the rotation loop above, apply lowpass rolloff for upward shifts cleanly
    if (doPhaseReset) {
      const maxOutBin = this.pitchFactor > 1.005 ? PV_HALF / this.pitchFactor : PV_BINS;
      const rollStart = maxOutBin * 0.90;
      const rollSpan = Math.max(1, maxOutBin * 0.08);
      for (let k = 1; k < PV_HALF; k++) {
        let lpGain = 1.0;
        if (k >= rollStart) {
          if (k >= maxOutBin * 0.98) lpGain = 0;
          else {
            const u = (k - rollStart) / rollSpan;
            lpGain = 0.5 * (1 + Math.cos(Math.PI * Math.min(1, u)));
          }
        }
        const oLr = this.cLr[k] * lpGain, oLi = this.cLi[k] * lpGain;
        const oRr = this.cRr[k] * lpGain, oRi = this.cRi[k] * lpGain;
        this.reCurr[k] = oLr - oRi;
        this.imCurr[k] = oLi + oRr;
        const mk = PV_FFT - k;
        this.reCurr[mk] = oLr + oRi;
        this.imCurr[mk] = oRr - oLi;
      }
      this.reCurr[0] = this.cLr[0];
      this.imCurr[0] = this.cRr[0];
      if (this.pitchFactor > 1.02) {
        this.reCurr[PV_HALF] = 0;
        this.imCurr[PV_HALF] = 0;
      } else {
        this.reCurr[PV_HALF] = this.cLr[PV_HALF];
        this.imCurr[PV_HALF] = this.cRr[PV_HALF];
      }
    }

    // 4. Inverse FFT + exact sqrt-Hann COLA synthesis (* 0.25 normalize for 8x overlap)
    fftInPlace(this.reCurr, this.imCurr, PV_TBL, true);
    const { win } = PV_TBL;
    const norm = 0.25;
    for (let n = 0; n < PV_FFT; n++) {
      const w = win[n] * norm;
      this.olaL[n] += this.reCurr[n] * w;
      this.olaR[n] += this.imCurr[n] * w;
    }

    // Crisp transient punch compensation: when a brief broadband impulse fires once on
    // slow stretches (stretchRatio < 0.85), short bursts receive fewer overlapping frames;
    // reinforce only the centered 1024-sample Hann transient core in phase with `ola`.
    if (doPhaseReset && this.pvPrimed && (isTransientHit || specTransient) && stretchRatio < 0.90) {
      const ePast = (this.subEnergy[1] + this.subEnergy[2]) * 0.5;
      const eCenter = (this.subEnergy[3] + this.subEnergy[4]) * 0.5;
      if (eCenter > ePast * 2.5) {
        const transBoost = Math.min(0.60, 0.55 * (1 - stretchRatio));
        const tWin = this.transientWin;
        for (let k = 0; k < 1024; k++) {
          const n = 1536 + k;
          const b = tWin[k] * transBoost;
          this.olaL[n] += this.reCurr[n] * b;
          this.olaR[n] += this.imCurr[n] * b;
        }
      }
    }

    // Emit leading `PV_HOP` samples to ring buffer when primed
    if (emitToRing) {
      for (let i = 0; i < PV_HOP; i++) {
        const idx = (this.ringWriteIdx + i) & RING_MASK;
        this.ringL[idx] = this.olaL[i];
        this.ringR[idx] = this.olaR[i];
      }
      this.ringWriteIdx = (this.ringWriteIdx + PV_HOP) & RING_MASK;
      this.ringTotalWritten += PV_HOP;
    }

    // Shift OLA tail left by `PV_HOP`
    this.olaL.copyWithin(0, PV_HOP);
    this.olaR.copyWithin(0, PV_HOP);
    this.olaL.fill(0, PV_FFT - PV_HOP);
    this.olaR.fill(0, PV_FFT - PV_HOP);
  }

  /**
   * Synthesize one hop into the ring buffer, pre-rolling `PV_PRIMES = 7` frames on start/seek
   * so output starts immediately at `nominalPos` with full 8x overlap and zero fade-in delay.
   */
  _synthesizePvHop() {
    const stretchRatio = this.tempo / this.pitchFactor;

    if (!this.pvPrimed) {
      // Pre-roll 7 overlapping frames centered at (-3*hop .. +3*hop) * stretchRatio relative to nominalPos + 256*r
      const startCenter = this.nominalPos + 256 * stretchRatio;
      for (let p = 0; p < PV_PRIMES; p++) {
        const c = startCenter + (p - 3) * PV_HOP * stretchRatio;
        this._processPvFrame(c, false, stretchRatio);
      }
      this.pvPrimed = true;
    }

    // Emit frame centered at nominalPos + (3.5 * hop + 256) * stretchRatio -> exact middle of emitted [0..511] is nominalPos + 256*stretchRatio!
    const centerSample = this.nominalPos + (PV_CENTER_SHIFT + 256) * stretchRatio;
    this._processPvFrame(centerSample, true, stretchRatio);
    this._advanceNominal(PV_HOP * stretchRatio);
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
   * 16-tap Kaiser-windowed Sinc interpolation from the ring buffer (256 fractional phases).
   */
  _sincRing(ring, pos) {
    const iCenter = Math.floor(pos);
    const phase = Math.min(SINC_PHASES - 1, Math.floor((pos - iCenter) * SINC_PHASES));
    const tblOff = phase * SINC_TAPS;
    const minValid = this.ringTotalWritten > RING_SIZE ? this.ringTotalWritten - RING_SIZE : 0;

    let acc = 0;
    for (let j = 0; j < SINC_TAPS; j++) {
      const idx = iCenter + j - (SINC_HALF - 1);
      if (idx >= minValid) {
        acc += ring[idx & RING_MASK] * SINC_TABLE[tblOff + j];
      }
    }
    return acc;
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
        rawL = this._sampleDirect(false, idx);
        rawR = this._sampleDirect(true, idx);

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
        // Maintain >= 16-tap lookahead in the ring buffer for Kaiser-Sinc interpolation
        while (this.ringTotalWritten - this.ringReadPos < 16) {
          this._synthesizePvHop();
        }

        const heard = this.getPositionSamples();
        if (!this.inLoopActive && heard >= this.totalSamples) {
          this.playing = false;
          outL.fill(0, i, numFrames);
          outR.fill(0, i, numFrames);
          if (this.onEnded) this.onEnded();
          return;
        }

        rawL = this._sincRing(this.ringL, this.ringReadPos);
        rawR = this._sincRing(this.ringR, this.ringReadPos);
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
