/**
 * Real-Time 4-Stem STFT Music Rebalance Engine (Drums, Guitar/Keys/Other, Bass, Vocals).
 *
 * Modeled after spectral musical-rebalance separation in the Time-Frequency domain:
 * - 2048-point dual-real packed FFT with 512-sample hop (4x sqrt-Hann COLA reconstruction)
 * - 2D Harmonic-Percussive Source Separation (11-bin vertical spectral median vs
 *   9-frame causal + 1-frame lookahead temporal baseline)
 * - ADRess-style stereo azimuth / phase coherence panning extraction (Mid vs Side masks)
 * - Vocal F0 harmonic comb saliency (95-650 Hz fundamental tracking for lead vocals)
 * - Generalized Wiener soft masks with cross-bin blur and temporal gain smoothing to
 *   suppress musical noise while keeping unmuted playback transparent.
 */

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

const FFT_SIZE = 2048;
const HALF_BINS = FFT_SIZE / 2 + 1; // 1025
const HOP_SIZE = 512; // 4x overlap
const LOOKAHEAD_FRAMES = 1; // 10.7 ms lookahead @ 48 kHz
const HIST_FRAMES = 9; // ~96 ms temporal HPSS context
const VERT_RADIUS = 5; // 11 bins (~258 Hz) vertical spectral kernel
const LATENCY_SAMPLES = FFT_SIZE + LOOKAHEAD_FRAMES * HOP_SIZE; // 2560 samples (~53.3ms @ 48k)
const FIFO_CAP = 8192; // Power of 2, mask 8191

// Precomputed FFT tables (shared safely across instances)
const BIT_REV = new Uint16Array(FFT_SIZE);
const COS_TBL = new Float32Array(FFT_SIZE / 2);
const SIN_TBL = new Float32Array(FFT_SIZE / 2);
const WIN = new Float32Array(FFT_SIZE);

(function initTables() {
  const bits = Math.round(Math.log2(FFT_SIZE));
  for (let i = 0; i < FFT_SIZE; i++) {
    let x = i;
    let r = 0;
    for (let b = 0; b < bits; b++) {
      r = (r << 1) | (x & 1);
      x >>>= 1;
    }
    BIT_REV[i] = r;
  }
  for (let i = 0; i < FFT_SIZE / 2; i++) {
    const angle = (-2 * Math.PI * i) / FFT_SIZE;
    COS_TBL[i] = Math.cos(angle);
    SIN_TBL[i] = Math.sin(angle);
  }
  for (let n = 0; n < FFT_SIZE; n++) {
    WIN[n] = Math.sqrt(0.5 * (1 - Math.cos((2 * Math.PI * n) / FFT_SIZE)));
  }
})();

// Precompute 48 log-spaced F0 candidate frequencies (95 Hz - 650 Hz)
const F0_CANDIDATES = new Float32Array(48);
for (let i = 0; i < F0_CANDIDATES.length; i++) {
  F0_CANDIDATES[i] = 95 * Math.pow(650 / 95, i / (F0_CANDIDATES.length - 1));
}

function fftInPlace(re, im, inverse) {
  const n = FFT_SIZE;
  for (let i = 0; i < n; i++) {
    const j = BIT_REV[i];
    if (j > i) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }

  for (let size = 2; size <= n; size <<= 1) {
    const half = size >>> 1;
    const step = n / size;
    for (let i = 0; i < n; i += size) {
      let tblIdx = 0;
      for (let j = 0; j < half; j++) {
        const wr = COS_TBL[tblIdx];
        const wi = inverse ? -SIN_TBL[tblIdx] : SIN_TBL[tblIdx];
        tblIdx += step;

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

function insertionSortSmall(arr, len) {
  for (let i = 1; i < len; i++) {
    const key = arr[i];
    let j = i - 1;
    while (j >= 0 && arr[j] > key) {
      arr[j + 1] = arr[j];
      j--;
    }
    arr[j + 1] = key;
  }
}

export class StemIsolator {
  constructor(sampleRate = 48000) {
    this.sampleRate = 48000;
    this.mutes = {
      drums: false,
      other: false,
      bass: false,
      vocals: false,
    };

    // Smoothed per-stem audible gains (updated per hop smoothly)
    this.gBass = 1;
    this.gVocal = 1;
    this.gOther = 1;
    this.gDrum = 1;

    // Input STFT sliding window
    this.winInL = new Float32Array(FFT_SIZE);
    this.winInR = new Float32Array(FFT_SIZE);
    this.hopInL = new Float32Array(HOP_SIZE);
    this.hopInR = new Float32Array(HOP_SIZE);
    this.hopFill = 0;

    // FFT / IFFT working scratch buffers
    this.fftRe = new Float32Array(FFT_SIZE);
    this.fftIm = new Float32Array(FFT_SIZE);

    // Delayed lookahead spectrum ring (holds LOOKAHEAD_FRAMES + 1 complex frames)
    const specSlots = LOOKAHEAD_FRAMES + 1;
    this.specLr = Array.from({ length: specSlots }, () => new Float32Array(HALF_BINS));
    this.specLi = Array.from({ length: specSlots }, () => new Float32Array(HALF_BINS));
    this.specRr = Array.from({ length: specSlots }, () => new Float32Array(HALF_BINS));
    this.specRi = Array.from({ length: specSlots }, () => new Float32Array(HALF_BINS));
    this.specWriteSlot = 0;
    this.framesAnalyzed = 0;

    // Spectrogram history ring for 2D HPSS
    this.magHist = Array.from({ length: HIST_FRAMES }, () => new Float32Array(HALF_BINS));
    this.magHistWrite = 0;

    // Precomputed frequency priors
    this.binFreq = new Float32Array(HALF_BINS);
    this.priorBass = new Float32Array(HALF_BINS);
    this.priorVocal = new Float32Array(HALF_BINS);
    this.priorOther = new Float32Array(HALF_BINS);

    // Per-frame spectral feature scratch arrays
    this.curMag = new Float32Array(HALF_BINS);
    this.curMagM = new Float32Array(HALF_BINS);
    this.curMagS = new Float32Array(HALF_BINS);
    this.curCenter = new Float32Array(HALF_BINS);
    this.curHarmSpec = new Float32Array(HALF_BINS);
    this.vertMed = new Float32Array(HALF_BINS);
    this.vertPeak = new Float32Array(HALF_BINS);
    this.tempBase = new Float32Array(HALF_BINS);
    this.pHarm = new Float32Array(HALF_BINS);
    this.pPerc = new Float32Array(HALF_BINS);

    // Per-bin soft gains & cross-frame smoothing
    this.rawGainM = new Float32Array(HALF_BINS);
    this.rawGainS = new Float32Array(HALF_BINS);
    this.blurGainM = new Float32Array(HALF_BINS);
    this.blurGainS = new Float32Array(HALF_BINS);
    this.smoothGainM = new Float32Array(HALF_BINS);
    this.smoothGainS = new Float32Array(HALF_BINS);

    // Small fixed sort scratch buffers (zero allocation in audio thread)
    this.sortVert = new Float32Array(VERT_RADIUS * 2 + 1);
    this.sortTemp = new Float32Array(HIST_FRAMES);

    // Overlap-add accumulator + circular output FIFO
    this.olaL = new Float32Array(FFT_SIZE);
    this.olaR = new Float32Array(FFT_SIZE);
    this.outFifoL = new Float32Array(FIFO_CAP);
    this.outFifoR = new Float32Array(FIFO_CAP);
    this.fifoRead = 0;
    this.fifoWrite = 0;
    this.fifoCount = 0;

    // Cross-frame musical envelopes
    this.subBassEnv = 0;
    this.vocalPresenceEnv = 0;
    this.prevActive = false;
    this.totalProcessed = 0;

    this.setSampleRate(sampleRate);
    this.reset();
  }

  getLatencySamples() {
    return this.isBypassed() ? 0 : LATENCY_SAMPLES;
  }

  setSampleRate(sr) {
    this.sampleRate = Math.max(8000, sr || 48000);
    const binHz = this.sampleRate / FFT_SIZE;

    for (let k = 0; k < HALF_BINS; k++) {
      const f = k * binHz;
      this.binFreq[k] = f;

      // Bass prior: peak 20 - 145 Hz, tapers cleanly 145 - 255 Hz to keep vocals above 250 Hz transparent
      let pb = 0;
      if (f >= 20 && f <= 145) {
        pb = f < 32 ? (f - 20) / 12 : 1.0;
      } else if (f > 145 && f < 255) {
        const t = (f - 145) / 110;
        pb = 0.5 * (1 + Math.cos(Math.PI * t));
      }
      this.priorBass[k] = pb;

      // Vocal prior: ramps 115 -> 225 Hz, core 225 -> 3600 Hz, sibilance tail 3600 -> 8200 Hz
      let pv = 0;
      if (f >= 115 && f < 225) {
        const t = (f - 115) / 110;
        pv = 0.5 * (1 - Math.cos(Math.PI * t));
      } else if (f >= 225 && f <= 3600) {
        pv = 1.0;
      } else if (f > 3600 && f < 8200) {
        const t = (f - 3600) / 4600;
        pv = 0.1 + 0.9 * (0.5 * (1 + Math.cos(Math.PI * t)));
      } else if (f >= 8200 && f < 10500) {
        pv = 0.1 * (1 - (f - 8200) / 2300);
      }
      this.priorVocal[k] = pv;

      // Other (Guitar/Keys/Synths) spectral reach
      let po = 0.05;
      if (f >= 135 && f < 290) {
        const t = (f - 135) / 155;
        po = 0.05 + 0.95 * 0.5 * (1 - Math.cos(Math.PI * t));
      } else if (f >= 290) {
        po = 1.0;
      }
      this.priorOther[k] = po;
    }
  }

  setMutes(mutes) {
    if (!mutes || typeof mutes !== 'object') return;
    this.mutes.drums = Boolean(mutes.drums);
    this.mutes.other = Boolean(mutes.other);
    this.mutes.bass = Boolean(mutes.bass);
    this.mutes.vocals = Boolean(mutes.vocals);
  }

  reset() {
    this.winInL.fill(0);
    this.winInR.fill(0);
    this.hopInL.fill(0);
    this.hopInR.fill(0);
    this.hopFill = 0;

    for (let s = 0; s < this.specLr.length; s++) {
      this.specLr[s].fill(0);
      this.specLi[s].fill(0);
      this.specRr[s].fill(0);
      this.specRi[s].fill(0);
    }
    this.specWriteSlot = 0;
    this.framesAnalyzed = 0;

    for (let h = 0; h < HIST_FRAMES; h++) {
      this.magHist[h].fill(0);
    }
    this.magHistWrite = 0;

    this.olaL.fill(0);
    this.olaR.fill(0);
    this.outFifoL.fill(0);
    this.outFifoR.fill(0);
    this.fifoRead = 0;
    this.fifoWrite = 0;
    this.fifoCount = 0;

    this.smoothGainM.fill(1);
    this.smoothGainS.fill(1);
    this.subBassEnv = 0;
    this.vocalPresenceEnv = 0;
    this.totalProcessed = 0;

    this.gBass = this.mutes.bass ? 0.015 : 1;
    this.gVocal = this.mutes.vocals ? 0.022 : 1;
    this.gOther = this.mutes.other ? 0.02 : 1;
    this.gDrum = this.mutes.drums ? 0.04 : 1;
  }

  isBypassed() {
    return (
      !this.mutes.drums &&
      !this.mutes.other &&
      !this.mutes.bass &&
      !this.mutes.vocals &&
      this.gBass > 0.995 &&
      this.gVocal > 0.995 &&
      this.gOther > 0.995 &&
      this.gDrum > 0.995
    );
  }

  _pushHopAnalysis() {
    // Shift input window left by HOP_SIZE and append new hop
    this.winInL.copyWithin(0, HOP_SIZE);
    this.winInR.copyWithin(0, HOP_SIZE);
    this.winInL.set(this.hopInL, FFT_SIZE - HOP_SIZE);
    this.winInR.set(this.hopInR, FFT_SIZE - HOP_SIZE);

    // Dual-real complex packing: z[n] = L[n]*w[n] + i * R[n]*w[n]
    const re = this.fftRe;
    const im = this.fftIm;
    for (let n = 0; n < FFT_SIZE; n++) {
      const w = WIN[n];
      re[n] = this.winInL[n] * w;
      im[n] = this.winInR[n] * w;
    }

    fftInPlace(re, im, false);

    // Untangle real L(k) & R(k) from single complex FFT
    const slot = this.specWriteSlot;
    const sLr = this.specLr[slot];
    const sLi = this.specLi[slot];
    const sRr = this.specRr[slot];
    const sRi = this.specRi[slot];
    const magRow = this.magHist[this.magHistWrite];

    sLr[0] = re[0];
    sLi[0] = 0;
    sRr[0] = im[0];
    sRi[0] = 0;
    magRow[0] = Math.sqrt(0.5 * (re[0] * re[0] + im[0] * im[0]));

    const nyq = FFT_SIZE / 2;
    sLr[nyq] = re[nyq];
    sLi[nyq] = 0;
    sRr[nyq] = im[nyq];
    sRi[nyq] = 0;
    magRow[nyq] = Math.sqrt(0.5 * (re[nyq] * re[nyq] + im[nyq] * im[nyq]));

    for (let k = 1; k < nyq; k++) {
      const mk = FFT_SIZE - k;
      const zr = re[k];
      const zi = im[k];
      const znr = re[mk];
      const zni = im[mk];

      const lr = 0.5 * (zr + znr);
      const li = 0.5 * (zi - zni);
      const rr = 0.5 * (zi + zni);
      const ri = 0.5 * (znr - zr);

      sLr[k] = lr;
      sLi[k] = li;
      sRr[k] = rr;
      sRi[k] = ri;

      const pTotal = lr * lr + li * li + rr * rr + ri * ri;
      magRow[k] = Math.sqrt(0.5 * pTotal);
    }

    this.specWriteSlot = (slot + 1) % this.specLr.length;
    this.magHistWrite = (this.magHistWrite + 1) % HIST_FRAMES;
    this.framesAnalyzed++;

    if (this.framesAnalyzed <= LOOKAHEAD_FRAMES) {
      // Wait 1 hop so lookahead frame is ready before pushing first synthesized hop
      return;
    }

    // Target frame is 1 frame behind the latest analyzed frame (true symmetric lookahead!)
    const targetSpecSlot = (this.specWriteSlot - 1 - LOOKAHEAD_FRAMES + this.specLr.length * 2) % this.specLr.length;
    const targetHistIdx = (this.magHistWrite - 1 - LOOKAHEAD_FRAMES + HIST_FRAMES * 2) % HIST_FRAMES;
    this._synthesizeMaskedHop(targetSpecSlot, targetHistIdx);
  }

  _synthesizeMaskedHop(specSlot, targetHistIdx) {
    // Smooth mute parameter transitions cleanly per hop
    const tBass = this.mutes.bass ? 0.014 : 1.0;
    const tVocal = this.mutes.vocals ? 0.018 : 1.0;
    const tOther = this.mutes.other ? 0.016 : 1.0;
    const tDrum = this.mutes.drums ? 0.032 : 1.0;
    this.gBass += (tBass - this.gBass) * 0.58;
    this.gVocal += (tVocal - this.gVocal) * 0.58;
    this.gOther += (tOther - this.gOther) * 0.58;
    this.gDrum += (tDrum - this.gDrum) * 0.68;

    const sLr = this.specLr[specSlot];
    const sLi = this.specLi[specSlot];
    const sRr = this.specRr[specSlot];
    const sRi = this.specRi[specSlot];
    const targetMag = this.magHist[targetHistIdx];

    const binHz = this.sampleRate / FFT_SIZE;
    const maxVocBin = Math.min(HALF_BINS - 1, Math.ceil(4200 / binHz));
    const lowSubMaxBin = Math.min(HALF_BINS - 1, Math.ceil(155 / binHz));
    const kickHiBin = Math.min(HALF_BINS - 1, Math.ceil(145 / binHz));

    // 1. Vertical spectral median (11 bins) + 9-frame temporal lower-median baseline
    let fluxExcessSum = 0;
    let totalMagSum = 0;
    let subEnergy = 0;

    for (let k = 0; k < HALF_BINS; k++) {
      const m = targetMag[k];
      this.curMag[k] = m;

      // Vertical median across [k - VERT_RADIUS .. k + VERT_RADIUS]
      const k0 = Math.max(0, k - VERT_RADIUS);
      const k1 = Math.min(HALF_BINS - 1, k + VERT_RADIUS);
      const vLen = k1 - k0 + 1;
      for (let j = 0; j < vLen; j++) {
        this.sortVert[j] = targetMag[k0 + j];
      }
      insertionSortSmall(this.sortVert, vLen);
      const vm = this.sortVert[vLen >>> 1];
      this.vertMed[k] = vm;

      // Local Hann main-lobe peak [k - 2 .. k + 2] prevents skirt bins from leaking
      const p0 = k > 1 ? k - 2 : 0;
      const p1 = k < HALF_BINS - 2 ? k + 2 : HALF_BINS - 1;
      let vp = m;
      for (let j = p0; j <= p1; j++) {
        if (targetMag[j] > vp) vp = targetMag[j];
      }
      this.vertPeak[k] = vp;

      // Temporal 9-frame baseline (blend 38th percentile & 50th percentile to catch kicks cleanly)
      for (let f = 0; f < HIST_FRAMES; f++) {
        this.sortTemp[f] = this.magHist[f][k];
      }
      insertionSortSmall(this.sortTemp, HIST_FRAMES);
      const tb = 0.55 * this.sortTemp[3] + 0.45 * this.sortTemp[4];
      this.tempBase[k] = tb;

      if (k >= 2 && k <= maxVocBin) {
        fluxExcessSum += Math.max(0, m - tb * 1.15);
        totalMagSum += m;
      }
      if (k >= 1 && k <= lowSubMaxBin) {
        subEnergy += m;
      }
    }

    const rawSubNorm = subEnergy / (Math.max(1, lowSubMaxBin) * 0.45 + 1e-6);
    this.subBassEnv += (clamp(rawSubNorm, 0, 1.5) - this.subBassEnv) * 0.28;

    // Frame-level broadband onset burst indicator (spikes when snare/kick attacks hit many bins together)
    const frameFluxRatio = totalMagSum > 1e-6 ? fluxExcessSum / totalMagSum : 0;
    const drumBurstBoost = clamp((frameFluxRatio - 0.19) * 3.1, 0, 1.45);

    // 2. Per-bin Stereo Coherence + 2D HPSS harmonic/percussive probabilities
    let vocalCoreEnergy = 0;
    let totalCoreEnergy = 0;

    for (let k = 0; k < HALF_BINS; k++) {
      const lr = sLr[k];
      const li = sLi[k];
      const rr = sRr[k];
      const ri = sRi[k];

      const pL = lr * lr + li * li;
      const pR = rr * rr + ri * ri;
      const aL = Math.sqrt(pL);
      const aR = Math.sqrt(pR);

      const mr = 0.5 * (lr + rr);
      const mi = 0.5 * (li + ri);
      const sr = 0.5 * (lr - rr);
      const si = 0.5 * (li - ri);
      const pM = mr * mr + mi * mi;
      const pS = sr * sr + si * si;

      this.curMagM[k] = Math.sqrt(pM);
      this.curMagS[k] = Math.sqrt(pS);

      // ADRess-style amplitude symmetry & cross-phase coherence
      const ampBal = (2 * aL * aR) / (pL + pR + 1e-12);
      const coh = clamp((lr * rr + li * ri) / (aL * aR + 1e-12), 0, 1);
      const msCenter = clamp((pM - pS) / (pM + pS + 1e-12), 0, 1);
      const cProb = ampBal * coh * (0.28 + 0.72 * msCenter);
      this.curCenter[k] = cProb;

      // 2D HPSS Wiener soft split (exponential weight p = 2)
      const m = this.curMag[k];
      const vm = this.vertMed[k];
      const vp = this.vertPeak[k];
      const tb = this.tempBase[k];

      const peakRef = 0.35 * m + 0.65 * vp;
      const tonalPeak = clamp((peakRef / (vm + 1e-9) - 1.05) * 0.55, 0, 2.2);
      const temporalRise = clamp((m / (tb + 1e-9) - 1.08) * 0.9, 0, 2.4);

      const hEv = tb * (0.95 + 0.85 * tonalPeak);
      const pEv = vm * (0.78 + 1.2 * temporalRise + (k <= kickHiBin ? 0.95 : 0.65) * drumBurstBoost);

      const h2 = hEv * hEv;
      const p2 = pEv * pEv;
      const ph = h2 / (h2 + p2 + 1e-15);
      const pp = 1 - ph;

      this.pHarm[k] = ph;
      this.pPerc[k] = pp;

      const ch = this.curMagM[k] * cProb * ph;
      this.curHarmSpec[k] = ch;

      if (this.binFreq[k] >= 180 && this.binFreq[k] <= 3400) {
        vocalCoreEnergy += ch * (0.4 + 0.6 * tonalPeak);
        totalCoreEnergy += m;
      }
    }

    const vocRatio = totalCoreEnergy > 1e-6 ? clamp((vocalCoreEnergy / totalCoreEnergy) * 2.2, 0, 1) : 0;
    this.vocalPresenceEnv += (vocRatio - this.vocalPresenceEnv) * 0.25;

    // 3. Harmonic F0 Comb Scanner (95 - 650 Hz) to track lead centered vocal pitch cleanly
    let bestF0 = 220;
    let bestScore = 0;
    let avgScore = 0;
    for (let c = 0; c < F0_CANDIDATES.length; c++) {
      const f0 = F0_CANDIDATES[c];
      let score = 0;
      for (let h = 1; h <= 6; h++) {
        const bFloat = (f0 * h) / binHz;
        const b0 = Math.floor(bFloat);
        if (b0 >= HALF_BINS - 1) break;
        const frac = bFloat - b0;
        const peakVal = this.curHarmSpec[b0] * (1 - frac) + this.curHarmSpec[b0 + 1] * frac;
        const floorVal = this.vertMed[b0] * 0.7;
        score += Math.max(0, peakVal - floorVal) / Math.sqrt(h);
      }
      avgScore += score;
      if (score > bestScore) {
        bestScore = score;
        bestF0 = f0;
      }
    }
    avgScore /= F0_CANDIDATES.length;
    const f0Clarity = bestScore > 1e-5 ? clamp((bestScore / (avgScore + 1e-5) - 1.3) * 0.45, 0, 1) : 0;

    // 4. Compute Mid and Side normalized generalized Wiener soft masks (exponent 1.5 fast pow)
    for (let k = 0; k < HALF_BINS; k++) {
      const f = this.binFreq[k];
      const ph = this.pHarm[k];
      const pp = this.pPerc[k];
      const cProb = this.curCenter[k];
      const sProb = 1 - cProb;

      const m = this.curMag[k];
      const vm = this.vertMed[k];
      const vp = this.vertPeak[k];
      const peakRef = 0.3 * m + 0.7 * vp;
      const peakRatio = clamp((peakRef / (vm + 1e-9) - 1.05) * 0.75, 0, 1.5);
      const chordFill = clamp(1.0 - peakRatio * 0.82, 0.05, 1.0);

      // Lead vocal harmonic comb proximity (only for strongly center-coherent partials)
      let combBonus = 0;
      if (f >= 95 && f <= 4000 && f0Clarity > 0.12 && cProb > 0.52) {
        const hNearest = Math.max(1, Math.round(f / bestF0));
        if (hNearest <= 12) {
          const distHz = Math.abs(f - hNearest * bestF0);
          const tolHz = Math.max(binHz * 1.4, f * 0.042);
          if (distHz < tolHz) {
            combBonus = f0Clarity * (1 - distHz / tolHz);
          }
        }
      }

      // Dynamic bass overtone coupling (145 - 245 Hz) when sub-bass fundamental is active
      const bassDyn = f >= 145 && f <= 245 && this.subBassEnv > 0.2
        ? Math.max(this.priorBass[k], 0.48 * (1 - (f - 145) / 100) * clamp(this.subBassEnv, 0, 1))
        : this.priorBass[k];

      // Suppress low vocal overlap (< 225 Hz) when sub-bass fundamental dominates
      const subVocMask = f < 225 ? clamp(1 - this.subBassEnv * 0.65 * (1 - (f - 115) / 110), 0.2, 1.0) : 1.0;
      // Dynamic sibilance gating above 3.6 kHz linked to active singing voice
      const vocPrior = (f > 3600 ? this.priorVocal[k] * (0.22 + 0.78 * this.vocalPresenceEnv) : this.priorVocal[k]) * subVocMask;

      // Steep stereo panning gate for lead vocals (cProb^2.5 rejects panned instruments cleanly)
      const vocalPan = cProb * cProb * Math.sqrt(cProb);

      // --- MID CHANNEL STEM COMPETITION ---
      const eM_d = pp * (0.95 + (f > 4200 ? 0.5 : 0) + (f < 140 ? 0.25 * drumBurstBoost : 0)) + 1e-6;
      const eM_b = ph * bassDyn * (0.45 + 0.55 * cProb) * 1.85 + 1e-6;
      const eM_v = ph * vocPrior * vocalPan * (0.45 + 0.9 * peakRatio) * (0.85 + 0.75 * combBonus) + 1e-6;
      const vocDomSuppress = clamp(vocalPan * Math.min(1, peakRatio) * vocPrior, 0, 0.985);
      const eM_o = ph * this.priorOther[k] * (
        0.018 * (1 - vocDomSuppress) +
        0.92 * sProb +
        0.42 * chordFill * (1 - 0.88 * vocDomSuppress)
      ) + 1e-6;

      const wMd = eM_d * Math.sqrt(eM_d);
      const wMb = eM_b * Math.sqrt(eM_b);
      const wMv = eM_v * Math.sqrt(eM_v);
      const wMo = eM_o * Math.sqrt(eM_o);
      const sumM = wMd + wMb + wMv + wMo;

      this.rawGainM[k] = (wMd * this.gDrum + wMb * this.gBass + wMv * this.gVocal + wMo * this.gOther) / sumM;

      // --- SIDE CHANNEL STEM COMPETITION ---
      const eS_d = pp * (0.85 + (f > 4000 ? 0.45 : 0)) + 1e-6;
      const eS_b = ph * (f < 145 ? 0.22 : 0.008) + 1e-6;
      const eS_v = ph * vocPrior * 0.018 + 1e-6;
      const eS_o = ph * (0.38 + 0.62 * this.priorOther[k]) * (0.72 + 0.65 * sProb) + 1e-6;

      const wSd = eS_d * Math.sqrt(eS_d);
      const wSb = eS_b * Math.sqrt(eS_b);
      const wSv = eS_v * Math.sqrt(eS_v);
      const wSo = eS_o * Math.sqrt(eS_o);
      const sumS = wSd + wSb + wSv + wSo;

      this.rawGainS[k] = (wSd * this.gDrum + wSb * this.gBass + wSv * this.gVocal + wSo * this.gOther) / sumS;
    }

    // 5. Cross-bin spectral blur + asymmetric temporal gain smoothing (suppresses musical noise)
    for (let k = 0; k < HALF_BINS; k++) {
      const kPrev = k > 0 ? k - 1 : 0;
      const kNext = k < HALF_BINS - 1 ? k + 1 : HALF_BINS - 1;
      const edgeWeight = this.binFreq[k] < 200 ? 0.08 : 0.17;
      const midWeight = 1 - 2 * edgeWeight;

      const gm = edgeWeight * this.rawGainM[kPrev] + midWeight * this.rawGainM[k] + edgeWeight * this.rawGainM[kNext];
      const gs = edgeWeight * this.rawGainS[kPrev] + midWeight * this.rawGainS[k] + edgeWeight * this.rawGainS[kNext];

      const coefM = gm < this.smoothGainM[k] ? 0.76 : 0.48;
      const coefS = gs < this.smoothGainS[k] ? 0.76 : 0.48;
      this.smoothGainM[k] += (gm - this.smoothGainM[k]) * coefM;
      this.smoothGainS[k] += (gs - this.smoothGainS[k]) * coefS;
    }

    // 6. Apply Mid/Side gains per bin, recombine L/R, and dual-pack inverse FFT
    const re = this.fftRe;
    const im = this.fftIm;

    const gM0 = this.smoothGainM[0];
    const gS0 = this.smoothGainS[0];
    const m0 = 0.5 * (sLr[0] + sRr[0]) * gM0;
    const s0 = 0.5 * (sLr[0] - sRr[0]) * gS0;
    re[0] = m0 + s0;
    im[0] = m0 - s0;

    const nyq = FFT_SIZE / 2;
    const gMn = this.smoothGainM[nyq];
    const gSn = this.smoothGainS[nyq];
    const mn = 0.5 * (sLr[nyq] + sRr[nyq]) * gMn;
    const sn = 0.5 * (sLr[nyq] - sRr[nyq]) * gSn;
    re[nyq] = mn + sn;
    im[nyq] = mn - sn;

    for (let k = 1; k < nyq; k++) {
      const gm = this.smoothGainM[k];
      const gs = this.smoothGainS[k];

      const lr = sLr[k];
      const li = sLi[k];
      const rr = sRr[k];
      const ri = sRi[k];

      const mr = 0.5 * (lr + rr) * gm;
      const mi = 0.5 * (li + ri) * gm;
      const sr = 0.5 * (lr - rr) * gs;
      const si = 0.5 * (li - ri) * gs;

      const outLr = mr + sr;
      const outLi = mi + si;
      const outRr = mr - sr;
      const outRi = mi - si;

      // Pack L'(k) + i * R'(k) at bin k and conjugate at N - k
      re[k] = outLr - outRi;
      im[k] = outLi + outRr;

      const mk = FFT_SIZE - k;
      re[mk] = outLr + outRi;
      im[mk] = outRr - outLi;
    }

    fftInPlace(re, im, true);

    // Overlap-add synthesis with sqrt-Hann * 0.5 for exact COLA reconstruction
    for (let n = 0; n < FFT_SIZE; n++) {
      const w = WIN[n] * 0.5;
      this.olaL[n] += re[n] * w;
      this.olaR[n] += im[n] * w;
    }

    // Push completed HOP_SIZE samples to output FIFO
    for (let n = 0; n < HOP_SIZE; n++) {
      if (this.fifoCount < FIFO_CAP) {
        this.outFifoL[this.fifoWrite] = this.olaL[n];
        this.outFifoR[this.fifoWrite] = this.olaR[n];
        this.fifoWrite = (this.fifoWrite + 1) & (FIFO_CAP - 1);
        this.fifoCount++;
      }
    }

    // Shift OLA buffer left by HOP_SIZE
    this.olaL.copyWithin(0, HOP_SIZE);
    this.olaR.copyWithin(0, HOP_SIZE);
    this.olaL.fill(0, FFT_SIZE - HOP_SIZE);
    this.olaR.fill(0, FFT_SIZE - HOP_SIZE);
  }

  _pushFifoSilence(count) {
    for (let n = 0; n < count; n++) {
      if (this.fifoCount < FIFO_CAP) {
        this.outFifoL[this.fifoWrite] = 0;
        this.outFifoR[this.fifoWrite] = 0;
        this.fifoWrite = (this.fifoWrite + 1) & (FIFO_CAP - 1);
        this.fifoCount++;
      }
    }
  }

  processBlock(bufL, bufR, frameCount = bufL.length) {
    const anyMute = this.mutes.drums || this.mutes.other || this.mutes.bass || this.mutes.vocals;

    if (!anyMute && this.isBypassed()) {
      if (this.prevActive) {
        this.reset();
        this.prevActive = false;
      }
      return;
    }

    if (!this.prevActive) {
      // Fresh engagement from bypass
      this.reset();
      this.prevActive = true;
    }

    for (let i = 0; i < frameCount; i++) {
      const inL = bufL[i];
      const inR = bufR[i];

      this.hopInL[this.hopFill] = inL;
      this.hopInR[this.hopFill] = inR;
      this.hopFill++;

      if (this.hopFill === HOP_SIZE) {
        this._pushHopAnalysis();
        this.hopFill = 0;
      }

      let outL = 0;
      let outR = 0;
      if (this.fifoCount > 0) {
        outL = this.outFifoL[this.fifoRead];
        outR = this.outFifoR[this.fifoRead];
        this.fifoRead = (this.fifoRead + 1) & (FIFO_CAP - 1);
        this.fifoCount--;
      }

      // Smooth fade-out of unshifted input only if priming right from playhead start (< 1536 samples)
      if (this.totalProcessed < LATENCY_SAMPLES) {
        const dryFade = this.totalProcessed < 1280
          ? 1.0
          : clamp(1 - (this.totalProcessed - 1280) / 512, 0, 1);
        const targetFactor = anyMute ? 0.85 : 1.0;
        bufL[i] = outL + inL * dryFade * targetFactor * 0.15;
        bufR[i] = outR + inR * dryFade * targetFactor * 0.15;
      } else {
        bufL[i] = outL;
        bufR[i] = outR;
      }
      this.totalProcessed++;
    }
  }
}
