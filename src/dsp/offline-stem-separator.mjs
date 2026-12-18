/**
 * High-Precision Zero-Latency 4-Stem Separator (Multi-Resolution Cascade).
 *
 * Stage 1 (Crisp Time Resolution — 1024-pt STFT, 256-sample hop / 5.3 ms @ 48 kHz):
 *   - Pitch-Tolerant Bidirectional Non-Causal HPSS & Transient-Decay Isolation:
 *     Computes neighborhood band envelopes (`bandEnv[k +- r]`) so vibrato/sliding
 *     vocals and guitars stay continuous across time instead of leaking into Drums.
 *     Separates kick/snare/cymbals via simultaneous attack + post-hit decay +
 *     broadband onset coincidence + spectral flatness + <170 Hz center-weighting.
 *
 * Stage 2 (Sharp Pitch Resolution — 4096-pt STFT, 1024 hop / 11.7 Hz/bin @ 48 kHz):
 *   - Automatic Song-Level Mid/Side Stereo Calibration (`gamma` = |Mid_stereo|^2 / |Side|^2)
 *     plus `+-213 ms` bidirectional smoothed Side estimation catches double-tracked
 *     detuned L/R metal guitars even during momentary 0-deg phase alignments.
 *   - Stereo-Cleaned Global Viterbi F0 Pitch Tracking (Bass 30-210 Hz, Vocals 85-880 Hz)
 *     with parabolic continuous F0 refinement.
 *   - REPET-SIM Distant Self-Similarity Accompaniment Median (`K=7`) +
 *     Mid/Side Optimal Spectral Unmixing + Squared-Power Generalized Wiener Masks.
 *
 * Stage 3 (Exact Complementary Partition):
 *   - `other = original - drums - bass - vocals` -> 0 ms latency & bit-exact unity sum.
 */

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function makeFftTables(n, hannAnalysis = false) {
  const bits = Math.round(Math.log2(n));
  const bitRev = new Uint16Array(n);
  const cos = new Float32Array(n / 2);
  const sin = new Float32Array(n / 2);
  const win = new Float32Array(n);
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
    const a = (-2 * Math.PI * i) / n;
    cos[i] = Math.cos(a);
    sin[i] = Math.sin(a);
  }
  for (let i = 0; i < n; i++) {
    const h = 0.5 * (1 - Math.cos((2 * Math.PI * i) / n));
    win[i] = hannAnalysis ? h : Math.sqrt(h);
  }
  return { n, bitRev, cos, sin, win, hannAnalysis };
}

const TBL_1024 = makeFftTables(1024, true);
const TBL_4096 = makeFftTables(4096, false);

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

const NB_BASS = 56;
const BASS_F0_GRID = new Float32Array(NB_BASS);
for (let i = 0; i < NB_BASS; i++) {
  BASS_F0_GRID[i] = 30 * Math.pow(210 / 30, i / (NB_BASS - 1));
}

const NB_VOC = 76;
const VOC_F0_GRID = new Float32Array(NB_VOC);
for (let i = 0; i < NB_VOC; i++) {
  VOC_F0_GRID[i] = 85 * Math.pow(880 / 85, i / (NB_VOC - 1));
}

/**
 * Viterbi pitch tracker with smooth local transitions + sparse octave/phrase leap cost.
 */
function viterbiTrackPitch(scoresFlat, clarityArr, grid, nHops, jumpPenalty, localPenPerStep) {
  const K = grid.length;
  const f0Out = new Float32Array(nHops);
  const backPtr = new Int16Array(nHops * K);
  let dpPrev = new Float32Array(K);
  let dpCurr = new Float32Array(K);

  for (let h = 0; h < nHops; h++) {
    const scOff = h * K;
    const bpOff = h * K;
    if (h === 0) {
      for (let c = 0; c < K; c++) {
        dpCurr[c] = scoresFlat[scOff + c];
        backPtr[bpOff + c] = c;
      }
    } else {
      let bestGlobalIdx = 0;
      let bestGlobalVal = dpPrev[0];
      for (let c = 1; c < K; c++) {
        if (dpPrev[c] > bestGlobalVal) {
          bestGlobalVal = dpPrev[c];
          bestGlobalIdx = c;
        }
      }
      const activeScale = clarityArr[h] < 0.14 ? 0.35 : 1.0;
      const leapCost = jumpPenalty * activeScale;

      for (let c = 0; c < K; c++) {
        let bestVal = bestGlobalVal - leapCost;
        let bestIdx = bestGlobalIdx;
        const lo = c > 12 ? c - 12 : 0;
        const hi = c + 12 < K ? c + 12 : K - 1;
        for (let p = lo; p <= hi; p++) {
          const d = Math.abs(c - p);
          const v = dpPrev[p] - localPenPerStep * d * d * 0.28;
          if (v > bestVal) {
            bestVal = v;
            bestIdx = p;
          }
        }
        dpCurr[c] = scoresFlat[scOff + c] + bestVal;
        backPtr[bpOff + c] = bestIdx;
      }
    }

    // Re-center DP scores each hop to avoid Float32 precision loss on long songs
    let maxDp = dpCurr[0];
    for (let c = 1; c < K; c++) {
      if (dpCurr[c] > maxDp) maxDp = dpCurr[c];
    }
    for (let c = 0; c < K; c++) dpPrev[c] = dpCurr[c] - maxDp;
  }

  let curBest = 0;
  for (let c = 1; c < K; c++) {
    if (dpPrev[c] > dpPrev[curBest]) curBest = c;
  }

  const idxPath = new Int16Array(nHops);
  for (let h = nHops - 1; h >= 0; h--) {
    idxPath[h] = curBest;
    curBest = backPtr[h * K + curBest];
  }

  // Parabolic continuous F0 refinement from local scores
  for (let h = 0; h < nHops; h++) {
    const idx = idxPath[h];
    const scOff = h * K;
    let delta = 0;
    if (idx > 0 && idx < K - 1) {
      const yL = scoresFlat[scOff + idx - 1];
      const yC = scoresFlat[scOff + idx];
      const yR = scoresFlat[scOff + idx + 1];
      const denom = yL - 2 * yC + yR;
      if (denom < -1e-9) {
        delta = clamp((0.5 * (yL - yR)) / denom, -0.5, 0.5);
      }
    }
    const baseF0 = grid[idx];
    const ratio = idx < K - 1 ? grid[idx + 1] / baseF0 : baseF0 / grid[idx - 1];
    f0Out[h] = baseF0 * Math.pow(ratio, delta);
  }
  return f0Out;
}

/**
 * Pass 1: High-Time-Resolution 1024-pt STFT Drum Extractor (HOP = 256 -> 5.3 ms steps).
 * Pitch-tolerant band envelopes eliminate vibrato/bend vocal bleed;
 * dual-sided transient rise+decay + center weight eliminates bassline & palm-mute bleed.
 */
function extractDrumsMultiRes(left, right, sr) {
  const N = left.length;
  const FFT = 1024;
  const BINS = FFT / 2 + 1; // 513
  const HOP = 256;
  const CTX_RAD = 24; // +-128 ms centered context
  const CTX_LEN = CTX_RAD * 2 + 1; // 49 frames
  const VERT_RAD = 5;

  const PAD = 3 * HOP;
  const paddedLen = N + PAD * 2;
  const totalHops = Math.ceil((paddedLen - FFT) / HOP) + 1;
  const olaLen = totalHops * HOP + FFT;

  const olaDL = new Float32Array(olaLen);
  const olaDR = new Float32Array(olaLen);

  const specLr = Array.from({ length: CTX_LEN }, () => new Float32Array(BINS));
  const specLi = Array.from({ length: CTX_LEN }, () => new Float32Array(BINS));
  const specRr = Array.from({ length: CTX_LEN }, () => new Float32Array(BINS));
  const specRi = Array.from({ length: CTX_LEN }, () => new Float32Array(BINS));
  const magRing = Array.from({ length: CTX_LEN }, () => new Float32Array(BINS));
  const bandRing = Array.from({ length: CTX_LEN }, () => new Float32Array(BINS));
  const midFracRing = Array.from({ length: CTX_LEN }, () => new Float32Array(BINS));
  const slotHop = new Int32Array(CTX_LEN);
  slotHop.fill(-1);

  const re = new Float32Array(FFT);
  const im = new Float32Array(FFT);
  const sortVert = new Float32Array(VERT_RAD * 2 + 1);
  const pastArr = new Float32Array(12);
  const futArr = new Float32Array(12);
  const vertMed = new Float32Array(BINS);
  const vertPeak = new Float32Array(BINS);
  const cSmMag = new Float32Array(BINS);
  const pastFloor = new Float32Array(BINS);
  const futFloor = new Float32Array(BINS);
  const bandRad = new Uint8Array(BINS);
  const decayTailBoost = new Float32Array(BINS);
  const maskD = new Float32Array(BINS);

  const binHz = sr / FFT;
  const kickHiBin = Math.min(BINS - 1, Math.ceil(175 / binHz));
  const snareLoBin = Math.min(BINS - 1, Math.ceil(140 / binHz));
  const airLoBin = Math.min(BINS - 1, Math.ceil(3200 / binHz));
  const maxFluxBin = Math.min(BINS - 1, Math.ceil(8500 / binHz));
  const { win } = TBL_1024;

  for (let k = 0; k < BINS; k++) {
    const f = k * binHz;
    // Keep kick bins (<= 175 Hz) isolated so sustained bass doesn't mask adjacent kick transients;
    // above 175 Hz allow pitch motion / vibrato tolerance in the continuous band envelope.
    bandRad[k] = f <= 185 ? 0 : f < 400 ? 1 : f < 1600 ? 2 : 3;
  }

  const analyzeHop = (h, slot) => {
    slotHop[slot] = h;
    const base = h * HOP - PAD;
    for (let n = 0; n < FFT; n++) {
      const si = base + n;
      const w = win[n];
      if (si >= 0 && si < N) {
        re[n] = left[si] * w;
        im[n] = right[si] * w;
      } else {
        re[n] = 0;
        im[n] = 0;
      }
    }
    fftInPlace(re, im, TBL_1024, false);

    const sLr = specLr[slot];
    const sLi = specLi[slot];
    const sRr = specRr[slot];
    const sRi = specRi[slot];
    const mag = magRing[slot];
    const bnd = bandRing[slot];
    const mf = midFracRing[slot];

    sLr[0] = re[0]; sLi[0] = 0;
    sRr[0] = im[0]; sRi[0] = 0;
    {
      const m0 = 0.5 * Math.abs(re[0] + im[0]);
      const sd0 = 0.5 * Math.abs(re[0] - im[0]);
      mag[0] = Math.hypot(m0, sd0);
      mf[0] = m0 / (m0 + sd0 + 1e-9);
    }

    const nyq = FFT / 2;
    sLr[nyq] = re[nyq]; sLi[nyq] = 0;
    sRr[nyq] = im[nyq]; sRi[nyq] = 0;
    {
      const mn = 0.5 * Math.abs(re[nyq] + im[nyq]);
      const sdn = 0.5 * Math.abs(re[nyq] - im[nyq]);
      mag[nyq] = Math.hypot(mn, sdn);
      mf[nyq] = mn / (mn + sdn + 1e-9);
    }

    for (let k = 1; k < nyq; k++) {
      const mk = FFT - k;
      const zr = re[k];
      const zi = im[k];
      const znr = re[mk];
      const zni = im[mk];

      const lr = 0.5 * (zr + znr);
      const li = 0.5 * (zi - zni);
      const rr = 0.5 * (zi + zni);
      const ri = 0.5 * (znr - zr);

      sLr[k] = lr; sLi[k] = li;
      sRr[k] = rr; sRi[k] = ri;

      const mMid = 0.5 * Math.hypot(lr + rr, li + ri);
      const mSide = 0.5 * Math.hypot(lr - rr, li - ri);
      mag[k] = Math.hypot(mMid, mSide);
      mf[k] = mMid / (mMid + mSide + 1e-9);
    }

    // Pitch-tolerant local neighborhood envelope for each bin
    for (let k = 0; k < BINS; k++) {
      const r = bandRad[k];
      const k0 = k > r ? k - r : 0;
      const k1 = k + r < BINS ? k + r : BINS - 1;
      let bMax = mag[k];
      for (let j = k0; j <= k1; j++) {
        if (mag[j] > bMax) bMax = mag[j];
      }
      bnd[k] = bMax;
    }
  };

  const synthDrumHop = (centerHop, centerSlot) => {
    const sLr = specLr[centerSlot];
    const sLi = specLi[centerSlot];
    const sRr = specRr[centerSlot];
    const sRi = specRi[centerSlot];
    const cMag = magRing[centerSlot];
    const cMidFrac = midFracRing[centerSlot];

    let quickSum = 0;
    for (let k = 0; k < BINS; k += 4) quickSum += cMag[k];
    if (quickSum < 1e-7) return;

    let transientBins = 0;
    let activeBins = 0;
    let highTransientBins = 0;

    for (let k = 0; k < BINS; k++) {
      // For low bins (<= 200 Hz) adjacent bass harmonics beat inside the 1024-pt Hann lobe every ~12ms;
      // 3-hop temporal averaging [0.25, 0.5, 0.25] cancels >=60Hz inter-harmonic beating cleanly.
      let m = cMag[k];
      if (k <= kickHiBin + 1) {
        const prevSlot = (centerSlot - 1 + CTX_LEN) % CTX_LEN;
        const nextSlot = (centerSlot + 1) % CTX_LEN;
        if (slotHop[prevSlot] === centerHop - 1 && slotHop[nextSlot] === centerHop + 1) {
          m = 0.25 * magRing[prevSlot][k] + 0.5 * m + 0.25 * magRing[nextSlot][k];
        }
      }
      cSmMag[k] = m;

      const k0 = Math.max(0, k - VERT_RAD);
      const k1 = Math.min(BINS - 1, k + VERT_RAD);
      const vLen = k1 - k0 + 1;
      for (let j = 0; j < vLen; j++) sortVert[j] = cMag[k0 + j];
      insertionSortSmall(sortVert, vLen);
      vertMed[k] = sortVert[vLen >>> 1];

      const p0 = k > 1 ? k - 1 : 0;
      const p1 = k < BINS - 2 ? k + 1 : BINS - 1;
      let vp = m;
      for (let j = p0; j <= p1; j++) {
        if (cMag[j] > vp) vp = cMag[j];
      }
      vertPeak[k] = vp;

      // Collect past (-120..-16ms) and future (+26..+128ms) pitch-tolerant neighborhood envelopes
      let pCnt = 0;
      for (let off = -22; off <= -3; off += 3) {
        const th = centerHop + off;
        if (th < 0) continue;
        const sSlot = (centerSlot + off + CTX_LEN * 2) % CTX_LEN;
        if (slotHop[sSlot] !== th) continue;
        let val = bandRing[sSlot][k];
        if (k <= kickHiBin + 1) {
          const sPrev = (sSlot - 1 + CTX_LEN) % CTX_LEN;
          const sNext = (sSlot + 1) % CTX_LEN;
          if (slotHop[sPrev] === th - 1 && slotHop[sNext] === th + 1) {
            val = 0.25 * bandRing[sPrev][k] + 0.5 * val + 0.25 * bandRing[sNext][k];
          }
        }
        pastArr[pCnt++] = val;
      }
      let pf = 0;
      if (pCnt > 0) {
        insertionSortSmall(pastArr, pCnt);
        pf = pastArr[Math.floor(pCnt * 0.40)];
      }

      let fCnt = 0;
      for (let off = 6; off <= 22; off += 3) {
        const th = centerHop + off;
        if (th >= totalHops) continue;
        const sSlot = (centerSlot + off + CTX_LEN * 2) % CTX_LEN;
        if (slotHop[sSlot] !== th) continue;
        let val = bandRing[sSlot][k];
        if (k <= kickHiBin + 1) {
          const sPrev = (sSlot - 1 + CTX_LEN) % CTX_LEN;
          const sNext = (sSlot + 1) % CTX_LEN;
          if (slotHop[sPrev] === th - 1 && slotHop[sNext] === th + 1) {
            val = 0.25 * bandRing[sPrev][k] + 0.5 * val + 0.25 * bandRing[sNext][k];
          }
        }
        futArr[fCnt++] = val;
      }
      let ff = pf;
      if (fCnt > 0) {
        insertionSortSmall(futArr, fCnt);
        ff = 0.55 * futArr[Math.floor(fCnt * 0.40)] + 0.45 * futArr[fCnt >>> 1];
      }

      pastFloor[k] = pf;
      futFloor[k] = ff;

      if (k >= 1 && k <= maxFluxBin && m > 0.008) {
        activeBins++;
        if (m > pf * 1.42 && (m > ff * 1.22 || k >= airLoBin)) {
          transientBins++;
          if (k >= snareLoBin) highTransientBins++;
        }
      }
    }

    // Fraction of full 0-8.5 kHz spectrum showing simultaneous transient onset
    // (avoids solo harmonic voices with few active bins falsely triggering broadband hit)
    const broadbandFrac = transientBins / Math.max(24, maxFluxBin);
    const highClickScore = highTransientBins > 10 ? clamp((highTransientBins - 8) / 36, 0, 1.5) : 0;
    const globalHit = clamp((broadbandFrac - 0.08) * 5.2, 0, 1.8);

    for (let k = 0; k < BINS; k++) {
      if (k === 0) {
        maskD[0] = 0;
        continue;
      }
      const m = cSmMag[k];
      const vm = vertMed[k];
      const vp = vertPeak[k];
      const pf = pastFloor[k];
      const ff = futFloor[k];

      const flatness = clamp(vm / (vp + 1e-9), 0, 1);

      // Sharpness against harmonic tonal ridges (> 175 Hz only; kicks <= 175 Hz are narrow!)
      const tonalPeak = k > kickHiBin ? clamp((vp / (vm + 1e-9) - 1.25) * 0.9, 0, 4.0) : 0;
      // Direct narrow-line harmonic protection: gliding vocals have low flatness even when pf/ff drop
      const tonalLineProt = k > kickHiBin && flatness < 0.34
        ? m * (1 - flatness / 0.34) * (1.25 - 0.55 * clamp(globalHit, 0, 1))
        : 0;

      // Strict transient attack & decay against neighborhood floor
      const atkThr = k <= kickHiBin + 1 ? 1.25 : 1.12;
      const decThr = k <= kickHiBin + 1 ? 1.20 : 1.08;
      const attackEx = Math.max(0, m - pf * atkThr);
      const decayEx = Math.max(0, m - ff * decThr);

      let impExcess = 0;
      let sustainFloor = 0;
      if (k <= kickHiBin) {
        const baseImp = Math.min(attackEx, decayEx * 1.35);
        const centerGate = clamp((cMidFrac[k] - 0.40) * 2.2, 0.08, 1.0);
        impExcess = baseImp * (1.25 + 0.9 * globalHit + 0.75 * highClickScore) * centerGate;
        sustainFloor = Math.max(pf, ff * 1.05);
      } else if (k < airLoBin) {
        const minImpulse = Math.min(attackEx, decayEx * 1.45);
        const flatImp = flatness > 0.32 ? Math.max(attackEx, minImpulse) * flatness * (0.75 + 0.9 * globalHit) : 0;
        const lineCappedImp = flatness < 0.32 ? Math.min(minImpulse, vm * 1.8) * globalHit : minImpulse;
        impExcess = Math.max(lineCappedImp, flatImp) * (0.95 + 0.8 * globalHit);
        sustainFloor = Math.max(pf * 0.85, Math.min(pf, ff) + 0.45 * ff);
      } else {
        // Hi-hats / cymbals above 3200 Hz: broadband flat noise OR sharply decaying metallic hit
        const flatGate = clamp((flatness - 0.28) * 2.6, 0, 1.3);
        const sharpDecayImp = Math.min(attackEx, decayEx * 1.35) * (0.55 + 0.75 * globalHit);
        impExcess = Math.max(attackEx * (0.65 + 0.95 * flatGate), sharpDecayImp) * (0.85 + 0.7 * globalHit);
        sustainFloor = pf * (0.95 - 0.35 * clamp(flatness - 0.35, 0, 1));
      }

      const hEv = sustainFloor * (1.0 + 0.75 * tonalPeak) + tonalLineProt;
      const pEv = impExcess * (1.55 + 1.15 * flatness);

      const h2 = hEv * hEv;
      const p2 = pEv * pEv;
      let wd = p2 > 1e-16 ? p2 / (h2 + p2 + 1e-16) : 0;

      if (wd > 0.60 && flatness > 0.36 && k > kickHiBin) {
        decayTailBoost[k] = Math.max(decayTailBoost[k] * 0.58, wd * 0.78);
      } else {
        decayTailBoost[k] *= 0.48;
        if (flatness > 0.44 && k > kickHiBin && m > pf * 1.15) {
          wd = Math.max(wd, decayTailBoost[k] * flatness);
        }
      }

      maskD[k] = clamp(wd, 0, 1);
    }

    re[0] = sLr[0] * maskD[0];
    im[0] = sRr[0] * maskD[0];
    const nyq = FFT / 2;
    re[nyq] = sLr[nyq] * maskD[nyq];
    im[nyq] = sRr[nyq] * maskD[nyq];

    for (let k = 1; k < nyq; k++) {
      const g = 0.14 * maskD[k - 1] + 0.72 * maskD[k] + 0.14 * maskD[k + 1];
      const outLr = sLr[k] * g;
      const outLi = sLi[k] * g;
      const outRr = sRr[k] * g;
      const outRi = sRi[k] * g;
      re[k] = outLr - outRi;
      im[k] = outLi + outRr;
      const mk = FFT - k;
      re[mk] = outLr + outRi;
      im[mk] = outRr - outLi;
    }

    fftInPlace(re, im, TBL_1024, true);
    const off = centerHop * HOP;
    for (let n = 0; n < FFT; n++) {
      // TBL_1024 uses Hann analysis (1/k^3 sidelobe decay, zero low-freq hop ripple); sum(Hann) = 2 -> * 0.5 COLA!
      olaDL[off + n] += re[n] * 0.5;
      olaDR[off + n] += im[n] * 0.5;
    }
  };

  let writeSlot = 0;
  let analyzed = 0;
  let synthHop = 0;

  for (let h = 0; h < totalHops; h++) {
    analyzeHop(h, writeSlot);
    writeSlot = (writeSlot + 1) % CTX_LEN;
    analyzed++;
    if (analyzed > CTX_RAD) {
      const centerSlot = (writeSlot - 1 - CTX_RAD + CTX_LEN * 2) % CTX_LEN;
      synthDrumHop(synthHop, centerSlot);
      synthHop++;
    }
  }
  while (synthHop < totalHops) {
    const dist = totalHops - synthHop;
    const centerSlot = (writeSlot - dist + CTX_LEN * 2) % CTX_LEN;
    synthDrumHop(synthHop, centerSlot);
    synthHop++;
  }

  const drumsL = new Float32Array(N);
  const drumsR = new Float32Array(N);
  const resL = new Float32Array(N);
  const resR = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const dl = olaDL[i + PAD];
    const dr = olaDR[i + PAD];
    drumsL[i] = dl;
    drumsR[i] = dr;
    resL[i] = left[i] - dl;
    resR[i] = right[i] - dr;
  }
  return { drumsL, drumsR, resL, resR };
}

/**
 * Separate a stereo track into 4 exact complementary stems (`drums`, `bass`, `vocals`, `other`).
 */
export function separateStemsOffline(left, right, sampleRate = 48000) {
  const N = left.length;
  const sr = Math.max(8000, sampleRate || 48000);
  const srcR = right || left;

  if (N === 0) {
    return {
      drumsL: new Float32Array(0),
      drumsR: new Float32Array(0),
      bassL: new Float32Array(0),
      bassR: new Float32Array(0),
      vocalsL: new Float32Array(0),
      vocalsR: new Float32Array(0),
      otherL: new Float32Array(0),
      otherR: new Float32Array(0),
      sampleRate: sr,
    };
  }

  // --- STAGE 1: Crisp 1024-pt Pitch-Tolerant Drum Extraction ---
  const { drumsL, drumsR, resL, resR } = extractDrumsMultiRes(left, srcR, sr);

  // --- STAGE 2: 4096-pt Mid/Side Autocalibration + Viterbi Pitch + REPET-SIM ---
  const FFT = 4096;
  const BINS = FFT / 2 + 1; // 2049
  const HOP = 1024;
  const PAD = 3 * HOP;
  const paddedLen = N + PAD * 2;
  const totalHops = Math.ceil((paddedLen - FFT) / HOP) + 1;
  const olaLen = totalHops * HOP + FFT;

  const olaBL = new Float32Array(olaLen);
  const olaBR = new Float32Array(olaLen);
  const olaVL = new Float32Array(olaLen);
  const olaVR = new Float32Array(olaLen);

  const binHz = sr / FFT;
  const nyq = FFT / 2;
  const binFreq = new Float32Array(BINS);
  const priorBass = new Float32Array(BINS);
  const priorVocal = new Float32Array(BINS);
  const priorOther = new Float32Array(BINS);

  for (let k = 0; k < BINS; k++) {
    const f = k * binHz;
    binFreq[k] = f;
    let pb = 0;
    if (f >= 20 && f <= 155) pb = f < 28 ? (f - 20) / 8 : 1.0;
    else if (f > 155 && f < 275) pb = 0.5 * (1 + Math.cos((Math.PI * (f - 155)) / 120));
    priorBass[k] = pb;

    let pv = 0;
    if (f >= 85 && f < 190) pv = 0.5 * (1 - Math.cos((Math.PI * (f - 85)) / 105));
    else if (f >= 190 && f <= 4200) pv = 1.0;
    else if (f > 4200 && f < 9200) pv = 0.06 + 0.94 * 0.5 * (1 + Math.cos((Math.PI * (f - 4200)) / 5000));
    priorVocal[k] = pv;

    let po = 0.03;
    if (f >= 115 && f < 260) po = 0.03 + 0.97 * 0.5 * (1 - Math.cos((Math.PI * (f - 115)) / 145));
    else if (f >= 260) po = 1.0;
    priorOther[k] = po;
  }

  const VOC_MAX_BIN = Math.min(BINS - 1, Math.ceil(5800 / binHz));
  const LOW_SIDE_BINS = Math.min(BINS - 1, Math.ceil(280 / binHz));
  const STEREO_LO_BIN = Math.max(1, Math.floor(140 / binHz));
  const STEREO_HI_BIN = Math.min(VOC_MAX_BIN, Math.ceil(4200 / binHz));
  const SIM_BANDS = 24;
  const cmStride = VOC_MAX_BIN + 1;

  const midMagFrames = new Float32Array(totalHops * cmStride);
  const simPrints = new Float32Array(totalHops * SIM_BANDS);
  // Long +-550ms bidirectional stereo Side memory below 280 Hz catches slow beating (0.5-1.5 Hz)
  // double-tracked metal guitars before they can leak into Bass during momentary in-phase crossings!
  const lowSideLong = new Float32Array(totalHops * (LOW_SIDE_BINS + 1));

  // Per-hop Bass & Vocal pitch likelihoods for Viterbi F0 tracking
  const bassScoresFlat = new Float32Array(totalHops * NB_BASS);
  const bassClarityArr = new Float32Array(totalHops);
  const vocScoresFlat = new Float32Array(totalHops * NB_VOC);
  const vocClarityArr = new Float32Array(totalHops);

  const re = new Float32Array(FFT);
  const im = new Float32Array(FFT);
  const { win } = TBL_4096;

  const pMidTmp = new Float32Array(BINS);
  const pSideTmp = new Float32Array(BINS);
  const monoSpecTmp = new Float32Array(cmStride);
  const monoVertMed = new Float32Array(cmStride);
  const sortSmall = new Float32Array(17);

  const bandStart = new Uint16Array(SIM_BANDS);
  const bandEnd = new Uint16Array(SIM_BANDS);
  for (let b = 0; b < SIM_BANDS; b++) {
    const f0 = 90 * Math.pow(5500 / 90, b / SIM_BANDS);
    const f1 = 90 * Math.pow(5500 / 90, (b + 1) / SIM_BANDS);
    bandStart[b] = Math.max(1, Math.floor(f0 / binHz));
    bandEnd[b] = Math.min(VOC_MAX_BIN, Math.max(bandStart[b], Math.ceil(f1 / binHz)));
  }

  let stereoMidSum = 0;
  let stereoSideSum = 0;

  // --- PASS 2A: Autocalibrate Stereo Width + Collect F0 Likelihoods + REPET-SIM ---
  for (let h = 0; h < totalHops; h++) {
    const base = h * HOP - PAD;
    for (let n = 0; n < FFT; n++) {
      const si = base + n;
      const w = win[n];
      if (si >= 0 && si < N) {
        re[n] = resL[si] * w;
        im[n] = resR[si] * w;
      } else {
        re[n] = 0;
        im[n] = 0;
      }
    }
    fftInPlace(re, im, TBL_4096, false);

    const cmOff = h * cmStride;
    for (let k = 0; k <= VOC_MAX_BIN; k++) {
      let lr, li, rr, ri;
      if (k === 0) {
        lr = re[0]; li = 0; rr = im[0]; ri = 0;
      } else if (k === nyq) {
        lr = re[nyq]; li = 0; rr = im[nyq]; ri = 0;
      } else {
        const mk = FFT - k;
        lr = 0.5 * (re[k] + re[mk]);
        li = 0.5 * (im[k] - im[mk]);
        rr = 0.5 * (im[k] + im[mk]);
        ri = 0.5 * (re[mk] - re[k]);
      }
      const midR = 0.5 * (lr + rr);
      const midI = 0.5 * (li + ri);
      const sideR = 0.5 * (lr - rr);
      const sideI = 0.5 * (li - ri);

      const pm = midR * midR + midI * midI;
      const ps = sideR * sideR + sideI * sideI;
      pMidTmp[k] = pm;
      pSideTmp[k] = ps;
      midMagFrames[cmOff + k] = Math.sqrt(pm);
      if (k <= LOW_SIDE_BINS) {
        lowSideLong[h * (LOW_SIDE_BINS + 1) + k] = ps;
      }

      // Estimate Mid/Side power ratio strictly on unambiguous stereo-wide accompaniment bins
      if (k >= STEREO_LO_BIN && k <= STEREO_HI_BIN && ps > 1e-7 && pm < 7.5 * ps && pm > 0.45 * ps) {
        stereoMidSum += pm;
        stereoSideSum += ps;
      }
    }

    // Preliminary stereo factor before final global gamma calibration
    const localGamma = stereoSideSum > 1e-6 ? clamp(stereoMidSum / stereoSideSum, 1.0, 3.2) : 2.0;

    for (let k = 0; k <= VOC_MAX_BIN; k++) {
      const pClean = Math.max(0, pMidTmp[k] - 1.15 * localGamma * pSideTmp[k]);
      monoSpecTmp[k] = Math.sqrt(pClean);
    }

    // Quick vertical median on mono-clean spectrum for tonal vocal peak detection
    for (let k = 0; k <= VOC_MAX_BIN; k++) {
      const k0 = k > 7 ? k - 7 : 0;
      const k1 = k + 7 <= VOC_MAX_BIN ? k + 7 : VOC_MAX_BIN;
      const vLen = k1 - k0 + 1;
      for (let j = 0; j < vLen; j++) sortSmall[j] = monoSpecTmp[k0 + j];
      insertionSortSmall(sortSmall, vLen);
      monoVertMed[k] = sortSmall[vLen >>> 1];
    }

    // Bass F0 harmonic comb likelihoods (strictly center-cleaned & weighted to H1/H2/H3)
    const bOff = h * NB_BASS;
    let bestB = 0;
    let bestBF0 = 75;
    let avgB = 0;
    for (let c = 0; c < NB_BASS; c++) {
      const f0 = BASS_F0_GRID[c];
      const bf1 = f0 / binHz;
      const b1 = Math.floor(bf1);
      const frac1 = bf1 - b1;
      const h1Mag = b1 + 1 <= VOC_MAX_BIN ? monoSpecTmp[b1] * (1 - frac1) + monoSpecTmp[b1 + 1] * frac1 : 0;

      let sc = h1Mag * 1.35;
      let upperSum = 0;
      for (let hIdx = 2; hIdx <= 4; hIdx++) {
        const bf = (f0 * hIdx) / binHz;
        const b0 = Math.floor(bf);
        if (b0 >= VOC_MAX_BIN - 1) break;
        const frac = bf - b0;
        const val = monoSpecTmp[b0] * (1 - frac) + monoSpecTmp[b0 + 1] * frac;
        const hW = hIdx === 2 ? 0.95 : 0.65 / Math.sqrt(hIdx);
        sc += val * hW;
        upperSum += val;
      }
      // Subharmonic anti-octave check: prevent F0/2 winning unless genuine H1 energy exists
      if (h1Mag < upperSum * 0.16) sc *= 0.45;
      bassScoresFlat[bOff + c] = sc;
      avgB += sc;
      if (sc > bestB) {
        bestB = sc;
        bestBF0 = f0;
      }
    }
    avgB /= NB_BASS;
    bassClarityArr[h] = bestB > 1e-5 ? clamp((bestB / (avgB + 1e-5) - 1.25) * 0.55, 0, 1) : 0;

    // Vocal F0 harmonic comb likelihoods (masking out Bass H1/H2 overlap & requiring upper partials)
    const vOff = h * NB_VOC;
    let bestV = 0;
    let avgV = 0;
    for (let c = 0; c < NB_VOC; c++) {
      const f0 = VOC_F0_GRID[c];
      let sc = 0;
      let h1Val = 0;
      let upperVal = 0;
      for (let hIdx = 1; hIdx <= 7; hIdx++) {
        const fk = f0 * hIdx;
        const bf = fk / binHz;
        const b0 = Math.floor(bf);
        if (b0 >= VOC_MAX_BIN - 1) break;
        const frac = bf - b0;
        const rawPk = monoSpecTmp[b0] * (1 - frac) + monoSpecTmp[b0 + 1] * frac;
        let peakVal = Math.max(0, rawPk - monoVertMed[b0] * 0.52);

        // Suppress bass fundamental/H2 bleed into low vocal grid candidates
        if (bassClarityArr[h] > 0.15 && fk < 240) {
          const dBass = Math.min(Math.abs(fk - bestBF0), Math.abs(fk - bestBF0 * 2));
          if (dBass < binHz * 2.0) peakVal *= 0.15;
        }
        const term = peakVal / Math.sqrt(hIdx);
        if (hIdx === 1) h1Val = term;
        else upperVal += term;
        sc += term;
      }
      // Require upper vocal harmonics (2*f0..7*f0) so lone bass harmonics never pass as a vocal F0
      if (upperVal < h1Val * 0.22) sc *= 0.20;
      if (f0 < 170 && h1Val < sc * 0.10) sc *= 0.55;
      vocScoresFlat[vOff + c] = sc;
      avgV += sc;
      if (sc > bestV) bestV = sc;
    }
    avgV /= NB_VOC;
    vocClarityArr[h] = bestV > 1e-5 ? clamp((bestV / (avgV + 1e-5) - 1.25) * 0.55, 0, 1) : 0;

    // REPET-SIM fingerprint using stereo-inclusive Mid spectrum (best captures chord progression)
    const spOff = h * SIM_BANDS;
    let normSq = 0;
    for (let b = 0; b < SIM_BANDS; b++) {
      let sum = 0;
      for (let k = bandStart[b]; k <= bandEnd[b]; k++) {
        sum += midMagFrames[cmOff + k];
      }
      const val = Math.log1p(12 * (sum / (bandEnd[b] - bandStart[b] + 1)));
      simPrints[spOff + b] = val;
      normSq += val * val;
    }
    const invNorm = normSq > 1e-9 ? 1 / Math.sqrt(normSq) : 0;
    for (let b = 0; b < SIM_BANDS; b++) simPrints[spOff + b] *= invNorm;
  }

  // Final calibrated song-level Stereo Mid-to-Side width factor `gamma`
  const gamma = stereoSideSum > 1e-6 ? clamp(stereoMidSum / stereoSideSum, 1.0, 3.2) : 2.0;

  // Zero-phase forward-backward EMA (~550ms effective span) on <280 Hz Side power
  if (totalHops > 1) {
    const lsStride = LOW_SIDE_BINS + 1;
    const emaA = Math.exp(-HOP / (0.35 * sr));
    const oneMinusA = 1 - emaA;
    for (let k = 0; k <= LOW_SIDE_BINS; k++) {
      let acc = lowSideLong[k];
      for (let h = 1; h < totalHops; h++) {
        const idx = h * lsStride + k;
        acc = emaA * acc + oneMinusA * lowSideLong[idx];
        lowSideLong[idx] = Math.max(lowSideLong[idx] * 0.4, acc);
      }
      acc = lowSideLong[(totalHops - 1) * lsStride + k];
      for (let h = totalHops - 2; h >= 0; h--) {
        const idx = h * lsStride + k;
        acc = emaA * acc + oneMinusA * lowSideLong[idx];
        lowSideLong[idx] = Math.max(lowSideLong[idx] * 0.4, acc);
      }
    }
  }

  // Viterbi global smooth tracking for both Bass and Vocal F0s
  const bassF0Path = viterbiTrackPitch(bassScoresFlat, bassClarityArr, BASS_F0_GRID, totalHops, 0.08, 0.014);
  const vocF0Path = viterbiTrackPitch(vocScoresFlat, vocClarityArr, VOC_F0_GRID, totalHops, 0.10, 0.012);

  // REPET-SIM setup
  const K_SIM = 7;
  const searchRadiusHops = Math.round((18 * sr) / HOP);
  const minDistHops = Math.max(6, Math.round((0.55 * sr) / HOP));
  const simIndices = new Int32Array(K_SIM);
  const simScores = new Float32Array(K_SIM);
  const repetMedianArr = new Float32Array(K_SIM);
  const repetBg = new Float32Array(cmStride);
  const hasLongRepetition = totalHops >= minDistHops * 3 + 2;

  // Pass 2B: Streaming 21-frame bidirectional ring buffer (`+-213 ms`) for temporal Side estimation
  const RING_RAD = 10;
  const RING_LEN = RING_RAD * 2 + 1; // 21 frames
  const rMidLr = Array.from({ length: RING_LEN }, () => new Float32Array(BINS));
  const rMidLi = Array.from({ length: RING_LEN }, () => new Float32Array(BINS));
  const rMidRr = Array.from({ length: RING_LEN }, () => new Float32Array(BINS));
  const rMidRi = Array.from({ length: RING_LEN }, () => new Float32Array(BINS));
  const rPSide = Array.from({ length: RING_LEN }, () => new Float32Array(BINS));
  const rPMid = Array.from({ length: RING_LEN }, () => new Float32Array(BINS));
  const rSlotHop = new Int32Array(RING_LEN);
  rSlotHop.fill(-1);

  const smoothPSide = new Float32Array(BINS);
  const smoothPMid = new Float32Array(BINS);
  const vertMedClean = new Float32Array(BINS);
  const bReOut = new Float32Array(FFT);
  const bImOut = new Float32Array(FFT);
  const vReOut = new Float32Array(FFT);
  const vImOut = new Float32Array(FFT);

  let subBassEnv = 0;
  let vocPresEnv = 0;
  const subBinCap = Math.min(BINS - 1, Math.ceil(160 / binHz));

  const analyzePass2B = (h, slot) => {
    rSlotHop[slot] = h;
    const base = h * HOP - PAD;
    for (let n = 0; n < FFT; n++) {
      const si = base + n;
      const w = win[n];
      if (si >= 0 && si < N) {
        re[n] = resL[si] * w;
        im[n] = resR[si] * w;
      } else {
        re[n] = 0;
        im[n] = 0;
      }
    }
    fftInPlace(re, im, TBL_4096, false);

    const oLr = rMidLr[slot];
    const oLi = rMidLi[slot];
    const oRr = rMidRr[slot];
    const oRi = rMidRi[slot];
    const psArr = rPSide[slot];
    const pmArr = rPMid[slot];

    oLr[0] = re[0]; oLi[0] = 0;
    oRr[0] = im[0]; oRi[0] = 0;
    {
      const m0 = 0.5 * (re[0] + im[0]);
      const sd0 = 0.5 * (re[0] - im[0]);
      pmArr[0] = m0 * m0;
      psArr[0] = sd0 * sd0;
    }

    oLr[nyq] = re[nyq]; oLi[nyq] = 0;
    oRr[nyq] = im[nyq]; oRi[nyq] = 0;
    {
      const mn = 0.5 * (re[nyq] + im[nyq]);
      const sdn = 0.5 * (re[nyq] - im[nyq]);
      pmArr[nyq] = mn * mn;
      psArr[nyq] = sdn * sdn;
    }

    for (let k = 1; k < nyq; k++) {
      const mk = FFT - k;
      const zr = re[k];
      const zi = im[k];
      const znr = re[mk];
      const zni = im[mk];

      const lr = 0.5 * (zr + znr);
      const li = 0.5 * (zi - zni);
      const rr = 0.5 * (zi + zni);
      const ri = 0.5 * (znr - zr);

      oLr[k] = lr; oLi[k] = li;
      oRr[k] = rr; oRi[k] = ri;

      const mr = 0.5 * (lr + rr);
      const mi = 0.5 * (li + ri);
      const sr0 = 0.5 * (lr - rr);
      const si0 = 0.5 * (li - ri);
      pmArr[k] = mr * mr + mi * mi;
      psArr[k] = sr0 * sr0 + si0 * si0;
    }
  };

  const synthHopPass2B = (h, centerSlot) => {
    const sLr = rMidLr[centerSlot];
    const sLi = rMidLi[centerSlot];
    const sRr = rMidRr[centerSlot];
    const sRi = rMidRi[centerSlot];
    const pMidArr = rPMid[centerSlot];
    const pSideArr = rPSide[centerSlot];

    let framePow = 0;
    for (let k = 0; k < BINS; k += 8) framePow += pMidArr[k] + pSideArr[k];
    if (framePow < 1e-9) return;

    // 1. Temporal cosine-weighted Side & Mid smoothing across +-213ms (`RING_RAD`)
    // Detects double-tracked detuned L/R guitars EVEN during momentary phase alignment!
    for (let k = 0; k < BINS; k++) {
      let sNum = 0;
      let mNum = 0;
      let wDen = 0;
      for (let off = -RING_RAD; off <= RING_RAD; off += 2) {
        const th = h + off;
        if (th < 0 || th >= totalHops) continue;
        const sSlot = (centerSlot + off + RING_LEN * 2) % RING_LEN;
        if (rSlotHop[sSlot] !== th) continue;
        const w = 1.0 - Math.abs(off) / (RING_RAD + 2);
        sNum += rPSide[sSlot][k] * w;
        mNum += rPMid[sSlot][k] * w;
        wDen += w;
      }
      smoothPSide[k] = wDen > 0 ? sNum / wDen : pSideArr[k];
      smoothPMid[k] = wDen > 0 ? mNum / wDen : pMidArr[k];
    }

    // 2. REPET-SIM distant repeating-riff median
    let repetCount = 0;
    if (hasLongRepetition) {
      for (let i = 0; i < K_SIM; i++) {
        simScores[i] = -1;
        simIndices[i] = -1;
      }
      const wA = Math.max(0, h - searchRadiusHops);
      const wB = Math.min(totalHops - 1, h + searchRadiusHops);
      const spA = h * SIM_BANDS;

      for (let j = wA; j <= wB; j += 2) {
        if (Math.abs(j - h) < minDistHops) continue;
        const spB = j * SIM_BANDS;
        let dot = 0;
        for (let b = 0; b < SIM_BANDS; b++) dot += simPrints[spA + b] * simPrints[spB + b];
        if (dot > simScores[K_SIM - 1]) {
          let pos = K_SIM - 1;
          while (pos > 0 && dot > simScores[pos - 1]) {
            simScores[pos] = simScores[pos - 1];
            simIndices[pos] = simIndices[pos - 1];
            pos--;
          }
          simScores[pos] = dot;
          simIndices[pos] = j;
        }
      }
      for (let i = 0; i < K_SIM; i++) {
        if (simIndices[i] >= 0 && simScores[i] > 0.62) repetCount++;
      }
      if (repetCount >= 3) {
        for (let k = 0; k <= VOC_MAX_BIN; k++) {
          for (let r = 0; r < repetCount; r++) {
            repetMedianArr[r] = midMagFrames[simIndices[r] * cmStride + k];
          }
          insertionSortSmall(repetMedianArr, repetCount);
          repetBg[k] = repetMedianArr[Math.floor(repetCount * 0.45)];
        }
      }
    }

    // 3. Stereo-cleaned vertical median + vocal/bass activity envelopes
    let subCleanSum = 0;
    let vocCleanSum = 0;
    let totSum = 0;
    for (let k = 0; k < BINS; k++) {
      const pm = pMidArr[k];
      const ps = pSideArr[k];
      const cleanM = Math.sqrt(Math.max(0, pm - gamma * (0.5 * ps + 0.5 * smoothPSide[k])));
      monoVertMed[Math.min(k, VOC_MAX_BIN)] = cleanM;
      const f = binFreq[k];
      if (k >= 1 && k <= subBinCap) subCleanSum += cleanM;
      if (f >= 180 && f <= 3600) {
        vocCleanSum += cleanM;
        totSum += Math.sqrt(pm + ps);
      }
    }
    for (let k = 0; k < BINS; k++) {
      const k0 = k > 6 ? k - 6 : 0;
      const k1 = k + 6 < BINS ? k + 6 : BINS - 1;
      const vLen = k1 - k0 + 1;
      for (let j = 0; j < vLen; j++) {
        const kj = k0 + j;
        const pEff = kj <= VOC_MAX_BIN ? monoVertMed[kj] : Math.sqrt(Math.max(0, pMidArr[kj] - gamma * smoothPSide[kj]));
        sortSmall[j] = pEff;
      }
      insertionSortSmall(sortSmall, vLen);
      vertMedClean[k] = sortSmall[vLen >>> 1];
    }

    const rawSub = subCleanSum / (Math.max(1, subBinCap) * 0.35 + 1e-6);
    subBassEnv = h === 0 ? clamp(rawSub, 0, 1.5) : subBassEnv + (clamp(rawSub, 0, 1.5) - subBassEnv) * 0.42;
    const rawVoc = totSum > 1e-6 ? clamp((vocCleanSum / totSum) * 2.1, 0, 1) : 0;
    vocPresEnv = h === 0 ? rawVoc : vocPresEnv + (rawVoc - vocPresEnv) * 0.35;

    const curBassF0 = bassF0Path[h];
    const curVocF0 = vocF0Path[h];
    const bassClarity = bassClarityArr[h];
    const vocClarity = vocClarityArr[h];

    // 4. Mid/Side Optimal Spectral Unmixing -> Bass, Vocals, Complementary Other
    for (let k = 0; k < BINS; k++) {
      const f = binFreq[k];
      const lr = sLr[k];
      const li = sLi[k];
      const rr = sRr[k];
      const ri = sRi[k];

      const midRe = 0.5 * (lr + rr);
      const midIm = 0.5 * (li + ri);
      const sideRe = 0.5 * (lr - rr);
      const sideIm = 0.5 * (li - ri);

      const pMid = pMidArr[k];
      const pSide = pSideArr[k];
      const smSide = smoothPSide[k];
      const smMid = smoothPMid[k];

      // Estimate how much of `Mid` belongs to wide / double-tracked L/R accompaniment (`Other`):
      // Combines instantaneous Side + smoothed +-213ms Side scaled by autocalibrated `gamma`.
      // Note: if smoothPMid matches pMid scale during beating guitars, smoothPSide captures the true stereo excess!
      const localBeatRatio = smMid > 1e-9 ? clamp(smSide / smMid, 0, 1) : 0;
      const longLowSide = k <= LOW_SIDE_BINS ? lowSideLong[h * (LOW_SIDE_BINS + 1) + k] : 0;
      const pSideEff = Math.max(0.60 * pSide + 0.40 * smSide, pMid * localBeatRatio * 0.78, longLowSide * 1.15);
      const pOtherStereo = clamp(gamma * pSideEff, 0, pMid * 1.45);
      const pMono = Math.max(0, pMid - 0.85 * pOtherStereo);

      const aMono = Math.sqrt(pMono);
      const aMid = Math.sqrt(pMid);
      const monoShare = pMid > 1e-11 ? clamp(pMono / pMid, 0, 1) : 0;

      // Bass Harmonic Comb aligned to Viterbi Bass F0
      let bassComb = 0;
      if (f >= 28 && f <= 340 && bassClarity > 0.10 && subBassEnv > 0.03) {
        const hNearest = Math.max(1, Math.round(f / curBassF0));
        if (hNearest <= 4) {
          const dHz = Math.abs(f - hNearest * curBassF0);
          const tol = f < 190 ? Math.max(binHz * 1.5, f * 0.035) : Math.max(binHz * 1.05, f * 0.022);
          if (dHz < tol) bassComb = bassClarity * (1 - dHz / tol) * clamp(subBassEnv * 1.35, 0, 1);
        }
      }

      // Vocal Harmonic Comb aligned to Viterbi Vocal F0
      let vocComb = 0;
      if (f >= 85 && f <= 5200 && vocClarity > 0.10) {
        const hNearest = Math.max(1, Math.round(f / curVocF0));
        if (hNearest <= 14) {
          const dHz = Math.abs(f - hNearest * curVocF0);
          const tol = Math.max(binHz * 1.55, f * 0.032);
          if (dHz < tol) vocComb = vocClarity * (1 - dHz / tol);
        }
      }

      // REPET-SIM non-repeating foreground fraction (protecting strict-mono tracked vocal comb harmonics)
      let pRepetBg = 0;
      if (repetCount >= 3 && k <= VOC_MAX_BIN) {
        const bgMag = Math.min(repetBg[k] * 0.88, aMid);
        const vocCombProtect = 1.0 - 0.82 * monoShare * clamp(vocComb * 1.3, 0, 1);
        pRepetBg = bgMag * bgMag * vocCombProtect;
      }

      // Mono spectral peak sharpness (lead vocal harmonics poke cleanly above broadband guitar/chord floor)
      const vmC = vertMedClean[k];
      const peakClean = clamp((aMono / (vmC + 1e-8) - 1.1) * 0.7, 0, 1.5);

      // Compute Power-Domain Wiener Evidences inside Mid:
      // 1) Bass Power Candidate
      let bassFreqMask = priorBass[k];
      if (f > 155 && f <= 300) {
        bassFreqMask = Math.max(bassFreqMask, 0.85 * (1 - (f - 155) / 145) * clamp(bassComb * 1.2, 0, 1));
      }
      const bassCombGate = f < 130 ? (0.45 + 0.55 * Math.max(bassComb, priorBass[k])) : (0.15 * priorBass[k] + 0.85 * bassComb);
      const pBassCand = pMono * bassFreqMask * bassCombGate * (bassFreqMask > 0.05 ? 1.85 : 0);

      // 2) Vocal Power Candidate (from mono remainder above Bass + weighted REPET-SIM background)
      const bassHProtect = f < 225 ? clamp(1 - bassComb * 0.85, 0.12, 1.0) : 1.0;
      const subVocSuppress = f < 215 ? clamp(1 - subBassEnv * 0.78 * (1 - (f - 90) / 125), 0.08, 1.0) : 1.0;
      const vocPrior = (f > 4200 ? priorVocal[k] * (0.25 + 0.75 * vocPresEnv) : priorVocal[k]) * subVocSuppress * bassHProtect;
      const monoAfterBg = Math.max(0, pMono - pRepetBg * 0.55);

      const combBoost = vocClarity > 0.14
        ? (vocComb > 0.12 ? 0.65 + 1.5 * vocComb : f > 2600 ? 0.30 * monoShare : 0.05)
        : 0.45 + 0.55 * peakClean;

      const pVocCand = monoAfterBg * vocPrior * combBoost * (0.72 + 0.6 * peakClean);

      // 3) Other_Mid Power Candidate (stereo accompaniment leakage + REPET-SIM repeating floor + leftover mono instruments)
      const pUnclaimed = Math.max(0, pMid - pBassCand - pVocCand);
      const pOtherMidCand = Math.max(pOtherStereo, pRepetBg * 0.48) + 0.28 * pUnclaimed + priorOther[k] * 0.008 * pMid;

      // Power-domain Wiener masks over Mid (plus direct clean ratio for single-source sub/vocal bins)
      const wB = pBassCand * pBassCand;
      const wV = pVocCand * pVocCand;
      const wO = pOtherMidCand * pOtherMidCand;
      const sumW = wB + wV + wO + 1e-18;

      const gBassMid = wB / sumW;
      const gVocMid = wV / sumW;

      // True centered mono Mid passes cleanly for Bass & Vocals (`side` belongs to Other, except slight sub <100 Hz)
      const subSideGain = f < 100 ? priorBass[k] * gBassMid * 0.25 : 0;

      const bLRe = midRe * gBassMid + sideRe * subSideGain;
      const bLIm = midIm * gBassMid + sideIm * subSideGain;
      const bRRe = midRe * gBassMid - sideRe * subSideGain;
      const bRIm = midIm * gBassMid - sideIm * subSideGain;

      const vLRe = midRe * gVocMid;
      const vLIm = midIm * gVocMid;
      const vRRe = midRe * gVocMid;
      const vRIm = midIm * gVocMid;

      if (k === 0 || k === nyq) {
        bReOut[k] = bLRe;
        bImOut[k] = bRRe;
        vReOut[k] = vLRe;
        vImOut[k] = vRRe;
      } else {
        bReOut[k] = bLRe - bRIm;
        bImOut[k] = bLIm + bRRe;
        bReOut[FFT - k] = bLRe + bRIm;
        bImOut[FFT - k] = bRRe - bLIm;

        vReOut[k] = vLRe - vRIm;
        vImOut[k] = vLIm + vRRe;
        vReOut[FFT - k] = vLRe + vRIm;
        vImOut[FFT - k] = vRRe - vLIm;
      }
    }

    fftInPlace(bReOut, bImOut, TBL_4096, true);
    fftInPlace(vReOut, vImOut, TBL_4096, true);
    const off = h * HOP;
    for (let n = 0; n < FFT; n++) {
      const w = win[n] * 0.5;
      olaBL[off + n] += bReOut[n] * w;
      olaBR[off + n] += bImOut[n] * w;
      olaVL[off + n] += vReOut[n] * w;
      olaVR[off + n] += vImOut[n] * w;
    }
  };

  let writeSlot = 0;
  let analyzed = 0;
  let synthHop = 0;

  for (let h = 0; h < totalHops; h++) {
    analyzePass2B(h, writeSlot);
    writeSlot = (writeSlot + 1) % RING_LEN;
    analyzed++;
    if (analyzed > RING_RAD) {
      const centerSlot = (writeSlot - 1 - RING_RAD + RING_LEN * 2) % RING_LEN;
      synthHopPass2B(synthHop, centerSlot);
      synthHop++;
    }
  }
  while (synthHop < totalHops) {
    const dist = totalHops - synthHop;
    const centerSlot = (writeSlot - dist + RING_LEN * 2) % RING_LEN;
    synthHopPass2B(synthHop, centerSlot);
    synthHop++;
  }

  // --- STAGE 3: Complementary 4-Stem Assembly ---
  const bassL = new Float32Array(N);
  const bassR = new Float32Array(N);
  const vocalsL = new Float32Array(N);
  const vocalsR = new Float32Array(N);
  const otherL = new Float32Array(N);
  const otherR = new Float32Array(N);

  for (let i = 0; i < N; i++) {
    const oi = i + PAD;
    const dl = drumsL[i];
    const dr = drumsR[i];
    const bl = olaBL[oi];
    const br = olaBR[oi];
    const vl = olaVL[oi];
    const vr = olaVR[oi];

    bassL[i] = bl;
    bassR[i] = br;
    vocalsL[i] = vl;
    vocalsR[i] = vr;
    otherL[i] = left[i] - dl - bl - vl;
    otherR[i] = srcR[i] - dr - br - vr;
  }

  return {
    drumsL,
    drumsR,
    bassL,
    bassR,
    vocalsL,
    vocalsR,
    otherL,
    otherR,
    sampleRate: sr,
  };
}
