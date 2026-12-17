/**
 * Human-Feel Tempo & Beat Click Detector (Change-Point Bounded Tempogram + Elastic DP).
 *
 * Models how musicians actually feel and follow rhythm across complex/metal tracks:
 * 1. Computes a 5-band zero-delay SVF onset flux representation with overlapping 20 ms
 *    raised-cosine RMS windows (eliminates low guitar/bass cycle aliasing).
 * 2. Detects structural riff/section boundaries (crash hits + spectral/energy shifts) so
 *    tempogram windows never smear across modulations — new tempos lock in on Beat 1.
 * 3. Scores local tempo with alternating kick/snare backbeat awareness (prevents octave
 *    confusion on double-kick & breakdown feels) and Viterbi section tracking.
 * 4. Runs an elastic DP beat tracker (`tightness = 58`) weighted toward kick/snare hits
 *    so clicks sit in the drummer's natural pocket (tracking human push/pull & tempo
 *    ramps beat-by-beat rather than forcing a rigid robotic grid), and aligns Beat 1
 *    cleanly at every modulated section.
 */

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

class MonoSvf {
  constructor(cutoffHz, sr, q = 0.7071) {
    const fc = clamp(cutoffHz, 20, sr * 0.45);
    this.g = Math.tan((Math.PI * fc) / sr);
    this.k = 1 / Math.max(0.25, q);
    this.a1 = 1 / (1 + this.g * (this.g + this.k));
    this.a2 = this.g * this.a1;
    this.a3 = this.g * this.a2;
    this.ic1 = 0;
    this.ic2 = 0;
  }

  step(v0) {
    const v3 = v0 - this.ic2;
    const v1 = this.a1 * this.ic1 + this.a2 * v3;
    const v2 = this.ic2 + this.a2 * this.ic1 + this.a3 * v3;
    this.ic1 = 2 * v1 - this.ic1;
    this.ic2 = 2 * v2 - this.ic2;
    const hp = v0 - this.k * v1 - v2;
    return [v2, v1, hp];
  }
}

/**
 * Compute per-band locally normalized onset flux curves & band energies at ~100 Hz.
 */
function computeMultiBandFeatures(ch0, ch1, sr, maxAnalyzeSamples) {
  const hop = Math.max(64, Math.round(sr / 100)); // ~10 ms frame step
  const envRate = sr / hop;
  const numFrames = Math.floor(maxAnalyzeSamples / hop);

  const fSub = new MonoSvf(120, sr, 0.7071);
  const fLow = new MonoSvf(380, sr, 0.7071);
  const fMid = new MonoSvf(1400, sr, 0.7071);
  const fHi = new MonoSvf(4600, sr, 0.7071);

  const e0 = new Float32Array(numFrames);
  const e1 = new Float32Array(numFrames);
  const e2 = new Float32Array(numFrames);
  const e3 = new Float32Array(numFrames);
  const e4 = new Float32Array(numFrames);

  const sameChan = ch0 === ch1;
  const invHop = 1 / hop;
  const winA = new Float32Array(hop);
  const winB = new Float32Array(hop);
  for (let i = 0; i < hop; i++) {
    const w = 0.5 * (1 - Math.cos((Math.PI * i) / hop));
    winA[i] = w;
    winB[i] = 1 - w;
  }

  let prevS0 = 0;
  let prevS1 = 0;
  let prevS2 = 0;
  let prevS3 = 0;
  let prevS4 = 0;

  for (let f = 0; f < numFrames; f++) {
    const start = f * hop;
    let cur0 = 0;
    let cur1 = 0;
    let cur2 = 0;
    let cur3 = 0;
    let cur4 = 0;
    let tail0 = 0;
    let tail1 = 0;
    let tail2 = 0;
    let tail3 = 0;
    let tail4 = 0;

    for (let i = 0; i < hop; i++) {
      const m = sameChan ? ch0[start + i] : 0.5 * (ch0[start + i] + ch1[start + i]);
      const [bSub, , rest1] = fSub.step(m);
      const [bLow, , rest2] = fLow.step(rest1);
      const [bMid, , rest3] = fMid.step(rest2);
      const [bPresence, , bAir] = fHi.step(rest3);

      const wa = winA[i];
      const wb = winB[i];
      const p0 = bSub * bSub;
      const p1 = bLow * bLow;
      const p2 = bMid * bMid;
      const p3 = bPresence * bPresence;
      const p4 = bAir * bAir;

      cur0 += p0 * wa; tail0 += p0 * wb;
      cur1 += p1 * wa; tail1 += p1 * wb;
      cur2 += p2 * wa; tail2 += p2 * wb;
      cur3 += p3 * wa; tail3 += p3 * wb;
      cur4 += p4 * wa; tail4 += p4 * wb;
    }

    e0[f] = Math.log1p(28 * Math.sqrt((prevS0 + tail0) * invHop)); prevS0 = cur0;
    e1[f] = Math.log1p(24 * Math.sqrt((prevS1 + tail1) * invHop)); prevS1 = cur1;
    e2[f] = Math.log1p(20 * Math.sqrt((prevS2 + tail2) * invHop)); prevS2 = cur2;
    e3[f] = Math.log1p(22 * Math.sqrt((prevS3 + tail3) * invHop)); prevS3 = cur3;
    e4[f] = Math.log1p(24 * Math.sqrt((prevS4 + tail4) * invHop)); prevS4 = cur4;
  }

  // Independent per-band adaptive mean-subtracted flux normalization
  const halfWin = Math.round(0.36 * envRate);
  const bandArrays = [e0, e1, e2, e3, e4];
  const bandWeights = [1.35, 0.95, 0.65, 1.45, 0.90];
  const fluxBands = bandArrays.map((eb) => {
    const rawFlux = new Float32Array(numFrames);
    for (let f = 2; f < numFrames; f++) {
      const prev = 0.62 * eb[f - 1] + 0.38 * eb[f - 2];
      rawFlux[f] = Math.max(0, eb[f] - prev);
    }
    const prefix = new Float32Array(numFrames + 1);
    for (let f = 0; f < numFrames; f++) {
      prefix[f + 1] = prefix[f] + rawFlux[f];
    }
    const norm = new Float32Array(numFrames);
    let sq = 0;
    for (let f = 0; f < numFrames; f++) {
      const a = Math.max(0, f - halfWin);
      const b = Math.min(numFrames, f + halfWin + 1);
      const localMean = (prefix[b] - prefix[a]) / (b - a);
      const val = Math.max(0, rawFlux[f] - localMean * 0.88);
      norm[f] = val;
      sq += val * val;
    }
    const rms = Math.sqrt(sq / numFrames);
    if (rms > 1e-6) {
      const inv = 1 / rms;
      for (let f = 0; f < numFrames; f++) {
        norm[f] = Math.min(7.5, norm[f] * inv);
      }
    }
    return norm;
  });

  const onset = new Float32Array(numFrames);
  for (let f = 0; f < numFrames; f++) {
    let sum = 0;
    for (let b = 0; b < fluxBands.length; b++) {
      sum += fluxBands[b][f] * bandWeights[b];
    }
    onset[f] = sum / 5.30;
  }

  const oSmooth = new Float32Array(numFrames);
  for (let f = 1; f < numFrames - 1; f++) {
    oSmooth[f] = 0.2 * onset[f - 1] + 0.6 * onset[f] + 0.2 * onset[f + 1];
  }
  oSmooth[0] = onset[0];
  oSmooth[numFrames - 1] = onset[numFrames - 1];

  // Structural Riff / Section Change-Point Novelty Curve (~1.6s pre vs post band balance shift)
  const novHalf = Math.round(1.6 * envRate);
  const bandPrefixes = bandArrays.map((eb) => {
    const p = new Float32Array(numFrames + 1);
    for (let f = 0; f < numFrames; f++) p[f + 1] = p[f] + eb[f];
    return p;
  });
  const novelty = new Float32Array(numFrames);
  let novSum = 0;
  let novSq = 0;
  for (let f = novHalf; f < numFrames - novHalf; f++) {
    let diff = 0;
    for (let b = 0; b < bandPrefixes.length; b++) {
      const pref = bandPrefixes[b];
      const mPre = (pref[f] - pref[f - novHalf]) / novHalf;
      const mPost = (pref[f + novHalf] - pref[f]) / novHalf;
      diff += Math.abs(mPost - mPre);
    }
    novelty[f] = diff;
    novSum += diff;
    novSq += diff * diff;
  }

  const boundaries = [0];
  const minBoundaryGap = Math.round(4.5 * envRate);
  const nValid = Math.max(1, numFrames - 2 * novHalf);
  const novMean = novSum / nValid;
  const novStd = Math.sqrt(Math.max(0, novSq / nValid - novMean * novMean));
  const novThresh = novMean + Math.max(0.28, novStd * 1.45);

  for (let f = novHalf + 10; f < numFrames - novHalf - 10; f++) {
    if (novelty[f] <= novThresh) continue;
    let isPeak = true;
    for (let k = -25; k <= 25; k++) {
      if (k !== 0 && novelty[f + k] > novelty[f]) {
        isPeak = false;
        break;
      }
    }
    if (isPeak && f - boundaries[boundaries.length - 1] >= minBoundaryGap) {
      boundaries.push(f);
    }
  }
  boundaries.push(numFrames);

  return {
    hop,
    envRate,
    numFrames,
    oSmooth,
    kickCurve: fluxBands[0],
    snareCurve: fluxBands[3],
    crashCurve: fluxBands[4],
    boundaries,
  };
}

/**
 * Score candidate integer BPM grid `58 .. 216` over a slice `[wStart .. wEnd)`
 * using zero-mean normalized Pearson autocorrelation.
 */
function scoreLocalTempogram(oSmooth, kickCurve, snareCurve, wStart, wEnd, envRate, minBpm, maxBpm) {
  const numBpm = maxBpm - minBpm + 1;
  const winLen = wEnd - wStart;
  const minLag = Math.max(10, Math.floor((envRate * 60) / (maxBpm * 1.15)));
  const maxLag = Math.min(winLen - 4, Math.ceil((envRate * 60) / (minBpm * 0.55)));
  const acfCap = Math.min(winLen - 16, maxLag * 3 + 2);

  let meanAll = 0;
  let meanKick = 0;
  let meanSn = 0;
  for (let f = wStart; f < wEnd; f++) {
    meanAll += oSmooth[f];
    meanKick += kickCurve[f];
    meanSn += snareCurve[f];
  }
  meanAll /= winLen;
  meanKick /= winLen;
  meanSn /= winLen;

  let varAll = 0;
  let varKick = 0;
  let varSn = 0;
  for (let f = wStart; f < wEnd; f++) {
    const da = oSmooth[f] - meanAll;
    const dk = kickCurve[f] - meanKick;
    const ds = snareCurve[f] - meanSn;
    varAll += da * da;
    varKick += dk * dk;
    varSn += ds * ds;
  }
  const avgVarAll = varAll / winLen + 1e-9;
  const avgVarKick = varKick / winLen + 1e-9;
  const avgVarSn = varSn / winLen + 1e-9;

  const acf = new Float32Array(acfCap + 1);
  const kickAcf = new Float32Array(acfCap + 1);
  const snareAcf = new Float32Array(acfCap + 1);

  for (let lag = Math.max(8, Math.floor(minLag * 0.48)); lag <= acfCap; lag++) {
    let sAll = 0;
    let sKk = 0;
    let sSn = 0;
    const limit = wEnd - lag;
    const overlap = limit - wStart;
    if (overlap < 24) continue;
    for (let f = wStart; f < limit; f++) {
      sAll += (oSmooth[f] - meanAll) * (oSmooth[f + lag] - meanAll);
      sKk += (kickCurve[f] - meanKick) * (kickCurve[f + lag] - meanKick);
      sSn += (snareCurve[f] - meanSn) * (snareCurve[f + lag] - meanSn);
    }
    acf[lag] = sAll / (overlap * avgVarAll);
    kickAcf[lag] = sKk / (overlap * avgVarKick);
    snareAcf[lag] = sSn / (overlap * avgVarSn);
  }

  const interpAcf = (arr, k) => {
    const f = Math.floor(k);
    if (f < 0 || f >= acfCap) return 0;
    const d = k - f;
    return arr[f] * (1 - d) + arr[f + 1] * d;
  };

  const scores = new Float32Array(numBpm);
  let maxVal = 1e-6;

  for (let b = 0; b < numBpm; b++) {
    const bpm = minBpm + b;
    const lag = (envRate * 60) / bpm;
    if (lag >= acfCap - 1) continue;

    const a1 = interpAcf(acf, lag);
    const a2 = Math.max(0, interpAcf(acf, lag * 2));
    const a3 = Math.max(0, interpAcf(acf, lag * 3));
    const aHalf = Math.max(0, interpAcf(acf, lag * 0.5));

    const octDist = Math.log2(bpm / 134);
    const prior = Math.exp(-0.5 * (octDist / 1.25) * (octDist / 1.25));

    const sn1 = Math.max(0, interpAcf(snareAcf, lag));
    const sn2 = Math.max(0, interpAcf(snareAcf, lag * 2));
    const kk1 = Math.max(0, interpAcf(kickAcf, lag));
    const kk2 = Math.max(0, interpAcf(kickAcf, lag * 2));
    const backbeatContrast = Math.max(0, sn2 - sn1) * 0.34 + Math.max(0, kk2 - kk1) * 0.24;

    const comb = a1 + (a1 > 0.05 ? 0.45 * a2 + 0.22 * a3 + 0.08 * aHalf + backbeatContrast : 0);
    const val = Math.max(0, comb) * prior;
    scores[b] = val;
    if (val > maxVal) maxVal = val;
  }

  const invMax = 1 / maxVal;
  for (let b = 0; b < numBpm; b++) {
    scores[b] *= invMax;
  }
  return scores;
}

/**
 * Detect tempo curve, modulation sections, human-pocket beat timestamps, per-beat BPMs,
 * and section-aligned bar downbeats.
 *
 * @param {AudioBuffer|{left:Float32Array, right?:Float32Array, sampleRate:number}} source
 * @param {object} [opts]
 * @returns {{
 *   bpm: number,
 *   beatTimes: Float32Array,
 *   beatBpms: Float32Array,
 *   beatIsDownbeat: Uint8Array,
 *   downbeatPhase: number,
 *   beatOffset: number,
 *   confidence: number,
 *   hasTempoChanges: boolean
 * }}
 */
export function detectBeatsAndTempo(source, opts = {}) {
  const sr = Math.max(8000, source.sampleRate || 44100);
  const minBpm = opts.minBpm ?? 58;
  const maxBpm = opts.maxBpm ?? 216;

  let ch0;
  let ch1;
  if (typeof source.getChannelData === 'function') {
    ch0 = source.getChannelData(0);
    ch1 = source.numberOfChannels > 1 ? source.getChannelData(1) : ch0;
  } else {
    ch0 = source.left || new Float32Array(0);
    ch1 = source.right || ch0;
  }

  const totalSamples = ch0.length;
  const duration = totalSamples / sr;
  const startSec = clamp(Number(opts.startSec) || 0, 0, Math.max(0, duration - 1.5));
  if (startSec > 0.02) {
    const startSample = Math.floor(startSec * sr);
    const sub = detectBeatsAndTempo(
      {
        left: ch0.subarray(startSample),
        right: ch1 === ch0 ? undefined : ch1.subarray(startSample),
        sampleRate: sr,
      },
      { ...opts, startSec: 0 }
    );
    const shifted = new Float32Array(sub.beatTimes.length);
    for (let i = 0; i < shifted.length; i++) {
      shifted[i] = sub.beatTimes[i] + startSec;
    }
    return {
      ...sub,
      beatTimes: shifted,
      beatOffset: shifted.length > 0 ? shifted[0] : startSec,
    };
  }

  if (totalSamples < sr * 1.2) {
    return {
      ...buildUniformBeatGrid(duration, 120, 0, 0),
      hasTempoChanges: false,
    };
  }

  const maxAnalyzeSamples = Math.min(totalSamples, Math.floor(sr * 480));
  const {
    hop,
    envRate,
    numFrames,
    oSmooth,
    kickCurve,
    snareCurve,
    crashCurve,
    boundaries,
  } = computeMultiBandFeatures(ch0, ch1, sr, maxAnalyzeSamples);

  let envEnergy = 0;
  for (let f = 0; f < numFrames; f++) envEnergy += oSmooth[f];
  if (envEnergy < 1e-3) {
    return {
      ...buildUniformBeatGrid(duration, 120, 0, 0),
      hasTempoChanges: false,
    };
  }

  // --- Stage 1: Change-Point Bounded Local Tempogram + Viterbi Tempo Trajectory ---
  const numBpm = maxBpm - minBpm + 1;
  const winFrames = Math.min(numFrames, Math.round(5.0 * envRate));
  const stepFrames = Math.max(25, Math.round(0.45 * envRate));
  const halfWinF = Math.floor(winFrames / 2);

  // Locate enclosing structural riff segment `[segA .. segB)` for each window center
  const findSegment = (frame) => {
    for (let i = 0; i < boundaries.length - 1; i++) {
      if (frame >= boundaries[i] && frame < boundaries[i + 1]) {
        return [boundaries[i], boundaries[i + 1]];
      }
    }
    return [0, numFrames];
  };

  const winCenters = [];
  const winProfiles = [];
  for (let center = halfWinF; center < numFrames; center += stepFrames) {
    const [segA, segB] = findSegment(center);
    // Clamp window to structural boundaries so transition tempos never smear across riff drops
    let wStart = Math.max(segA, center - halfWinF);
    let wEnd = Math.min(segB, wStart + winFrames);
    wStart = Math.max(segA, wEnd - winFrames);

    if (wEnd - wStart < Math.round(2.4 * envRate)) {
      wStart = Math.max(0, center - halfWinF);
      wEnd = Math.min(numFrames, wStart + winFrames);
    }
    if (wEnd - wStart < Math.round(2.0 * envRate)) break;

    winCenters.push(center);
    winProfiles.push(scoreLocalTempogram(oSmooth, kickCurve, snareCurve, wStart, wEnd, envRate, minBpm, maxBpm));
  }

  if (winProfiles.length === 0) {
    winCenters.push(Math.floor(numFrames / 2));
    winProfiles.push(scoreLocalTempogram(oSmooth, kickCurve, snareCurve, 0, numFrames, envRate, minBpm, maxBpm));
  }

  const W = winProfiles.length;
  const dpTempo = Array.from({ length: W }, () => new Float32Array(numBpm));
  const backTempo = Array.from({ length: W }, () => new Int16Array(numBpm));

  for (let b = 0; b < numBpm; b++) {
    dpTempo[0][b] = winProfiles[0][b];
    backTempo[0][b] = -1;
  }

  const switchPenalty = 0.24;
  for (let w = 1; w < W; w++) {
    const prevDp = dpTempo[w - 1];
    let bestGlobalScore = -1e9;
    let bestGlobalIdx = 0;
    for (let b = 0; b < numBpm; b++) {
      if (prevDp[b] > bestGlobalScore) {
        bestGlobalScore = prevDp[b];
        bestGlobalIdx = b;
      }
    }

    // Lower switch cost slightly when crossing a detected structural riff boundary
    const [sPrevA] = findSegment(winCenters[w - 1]);
    const [sCurA] = findSegment(winCenters[w]);
    const effSwitchPen = sPrevA !== sCurA ? 0.14 : switchPenalty;

    const prof = winProfiles[w];
    const curDp = dpTempo[w];
    const curBack = backTempo[w];

    for (let b = 0; b < numBpm; b++) {
      let bestPrev = bestGlobalScore - effSwitchPen;
      let bestPrevB = bestGlobalIdx;

      const lo = Math.max(0, b - 7);
      const hi = Math.min(numBpm - 1, b + 7);
      for (let pb = lo; pb <= hi; pb++) {
        const diff = Math.abs(b - pb);
        const pen = diff <= 2 ? diff * 0.012 : 0.024 + (diff - 2) * 0.055;
        const cand = prevDp[pb] - pen;
        if (cand > bestPrev) {
          bestPrev = cand;
          bestPrevB = pb;
        }
      }
      curDp[b] = prof[b] + bestPrev;
      curBack[b] = bestPrevB;
    }
  }

  const winBpmPath = new Float32Array(W);
  let lastB = 0;
  let maxLast = -1e9;
  for (let b = 0; b < numBpm; b++) {
    if (dpTempo[W - 1][b] > maxLast) {
      maxLast = dpTempo[W - 1][b];
      lastB = b;
    }
  }
  for (let w = W - 1; w >= 0; w--) {
    const prof = winProfiles[w];
    let exactBpm = minBpm + lastB;
    if (lastB > 0 && lastB < numBpm - 1) {
      const denom = prof[lastB - 1] - 2 * prof[lastB] + prof[lastB + 1];
      if (denom < -1e-6) {
        exactBpm += clamp((0.5 * (prof[lastB - 1] - prof[lastB + 1])) / denom, -0.5, 0.5);
      }
    }
    winBpmPath[w] = exactBpm;
    lastB = backTempo[w][lastB];
  }

  // Group into modulation sections, snapping boundaries onto the exact nearby structural riff boundary if within +-1.2s
  const rawSections = [];
  let secStartIdx = 0;
  for (let w = 1; w <= W; w++) {
    const isEnd = w === W;
    const isJump = !isEnd && Math.abs(winBpmPath[w] - winBpmPath[w - 1]) > 7.5;
    if (isEnd || isJump) {
      const slice = Array.from(winBpmPath.slice(secStartIdx, w)).sort((a, b) => a - b);
      const med = slice[slice.length >> 1];
      const roundInt = Math.round(med);
      const snappedBpm = Math.abs(med - roundInt) <= 0.3 ? roundInt : Math.round(med * 10) / 10;

      const midFrame = secStartIdx === 0 ? 0 : Math.round((winCenters[secStartIdx - 1] + winCenters[secStartIdx]) * 0.5);
      let startFrame = midFrame;
      if (secStartIdx > 0) {
        let bestDist = Math.round(1.4 * envRate);
        for (const bnd of boundaries) {
          const d = Math.abs(bnd - midFrame);
          if (d < bestDist) {
            bestDist = d;
            startFrame = bnd;
          }
        }
      }

      rawSections.push({ startFrame, endFrame: numFrames, bpm: snappedBpm });
      if (rawSections.length > 1) {
        rawSections[rawSections.length - 2].endFrame = startFrame;
      }
      secStartIdx = w;
    }
  }

  // Continuous smooth local target lag `localLagFrame[f]` (tracks human drift cleanly while snapping on modulations)
  const localBpmFrame = new Float32Array(numFrames);
  const localLagFrame = new Float32Array(numFrames);

  // Interpolate smooth BPM curve inside each modulated section from `winBpmPath`
  for (const sec of rawSections) {
    const secWins = [];
    for (let w = 0; w < W; w++) {
      if (winCenters[w] >= sec.startFrame && winCenters[w] < sec.endFrame) {
        secWins.push({ f: winCenters[w], bpm: winBpmPath[w] });
      }
    }
    for (let f = sec.startFrame; f < sec.endFrame; f++) {
      let targetBpm = sec.bpm;
      if (secWins.length >= 2) {
        // Piecewise smooth local tempo so gradual human accel/ritard tracks organically
        let idx = 0;
        while (idx + 1 < secWins.length && secWins[idx + 1].f <= f) idx++;
        if (f <= secWins[0].f) {
          targetBpm = secWins[0].bpm;
        } else if (idx + 1 >= secWins.length) {
          targetBpm = secWins[secWins.length - 1].bpm;
        } else {
          const a = secWins[idx];
          const b = secWins[idx + 1];
          const frac = clamp((f - a.f) / Math.max(1, b.f - a.f), 0, 1);
          targetBpm = a.bpm * (1 - frac) + b.bpm * frac;
        }
      }
      localBpmFrame[f] = targetBpm;
      localLagFrame[f] = (60 * envRate) / targetBpm;
    }
  }

  let dominantSec = rawSections[0];
  let maxLen = 0;
  for (const sec of rawSections) {
    const len = sec.endFrame - sec.startFrame;
    if (len > maxLen) {
      maxLen = len;
      dominantSec = sec;
    }
  }
  const hasTempoChanges = rawSections.length > 1;

  let profMeanSum = 0;
  for (let w = 0; w < W; w++) {
    let mean = 0;
    for (let b = 0; b < numBpm; b++) mean += winProfiles[w][b];
    profMeanSum += mean / numBpm;
  }
  const avgMean = profMeanSum / W;
  const confidence = avgMean > 1e-6 ? clamp((1.0 / avgMean - 1.2) / 2.6, 0.08, 0.99) : 0.15;

  // --- Stage 2: Human-Pocket Elastic DP Beat Tracker (`tightness = 58`) ---
  // Tracks kicks, snares, and crash downbeats directly in the drummer's natural pocket
  // rather than snapping back to a rigid synthetic machine grid.
  const cumScore = new Float32Array(numFrames);
  const backPtr = new Int32Array(numFrames);
  backPtr.fill(-1);

  const tightness = 58;
  const beatActivation = new Float32Array(numFrames);
  for (let f = 0; f < numFrames; f++) {
    beatActivation[f] = oSmooth[f] + 0.30 * kickCurve[f] + 0.42 * snareCurve[f] + 0.15 * crashCurve[f];
  }

  for (let f = 0; f < numFrames; f++) {
    const act = beatActivation[f];
    const targetLag = localLagFrame[f];
    const winLo = Math.max(8, Math.round(targetLag * 0.62));
    const winHi = Math.min(f, Math.round(targetLag * 1.55));

    if (f < winLo) {
      cumScore[f] = act;
      continue;
    }

    let bestPrevScore = -1e12;
    let bestPrevIdx = -1;
    for (let dt = winLo; dt <= winHi; dt++) {
      const pf = f - dt;
      const crossMod = Math.abs(localBpmFrame[f] - localBpmFrame[pf]) > 6;
      const err = Math.log(dt / targetLag);
      const pen = (crossMod ? 8 : tightness) * err * err;
      const cand = cumScore[pf] - pen;
      if (cand > bestPrevScore) {
        bestPrevScore = cand;
        bestPrevIdx = pf;
      }
    }

    if (bestPrevScore > 0) {
      cumScore[f] = act + bestPrevScore;
      backPtr[f] = bestPrevIdx;
    } else {
      cumScore[f] = act;
      backPtr[f] = -1;
    }
  }

  const lastLag = localLagFrame[numFrames - 1];
  const tailStart = Math.max(0, numFrames - Math.round(lastLag * 1.7));
  let endIdx = numFrames - 1;
  let maxEndScore = -1e12;
  for (let f = tailStart; f < numFrames; f++) {
    if (cumScore[f] > maxEndScore) {
      maxEndScore = cumScore[f];
      endIdx = f;
    }
  }

  const dpFrames = [];
  let cur = endIdx;
  while (cur >= 0) {
    dpFrames.push(cur);
    cur = backPtr[cur];
  }
  dpFrames.reverse();

  // Sub-frame peak refinement on DP beat frames -> exact human pocket timestamps
  const coreBeats = [];
  const coreFrames = [];
  for (let i = 0; i < dpFrames.length; i++) {
    const f = dpFrames[i];
    let exactF = f;
    if (f > 0 && f < numFrames - 1) {
      const vL = beatActivation[f - 1];
      const vC = beatActivation[f];
      const vR = beatActivation[f + 1];
      const denom = vL - 2 * vC + vR;
      if (denom < -1e-6) {
        exactF = f + clamp((0.5 * (vL - vR)) / denom, -0.5, 0.5);
      }
    }
    coreFrames.push(Math.round(exactF));
    coreBeats.push((exactF * hop) / sr);
  }

  // Refine overall section dominant BPM cleanly from steady beat intervals
  if (coreBeats.length >= 5) {
    for (const sec of rawSections) {
      const intervals = [];
      for (let i = 1; i < coreBeats.length; i++) {
        if (coreFrames[i - 1] >= sec.startFrame && coreFrames[i] <= sec.endFrame) {
          const dt = coreBeats[i] - coreBeats[i - 1];
          const expPeriod = 60 / sec.bpm;
          if (dt > expPeriod * 0.70 && dt < expPeriod * 1.40) {
            intervals.push(60 / dt);
          }
        }
      }
      if (intervals.length >= 4) {
        intervals.sort((a, b) => a - b);
        const lo = Math.floor(intervals.length * 0.2);
        const hi = Math.max(lo + 1, Math.ceil(intervals.length * 0.8));
        let sum = 0;
        for (let i = lo; i < hi; i++) sum += intervals[i];
        const refined = sum / (hi - lo);
        const rInt = Math.round(refined);
        sec.bpm = Math.abs(refined - rInt) <= 0.25 ? rInt : Math.round(refined * 10) / 10;
      }
    }
  }

  maxLen = 0;
  for (const sec of rawSections) {
    const len = sec.endFrame - sec.startFrame;
    if (len > maxLen) {
      maxLen = len;
      dominantSec = sec;
    }
  }

  // Assemble full beatTimes & per-beat rolling smoothed instantaneous BPMs (human push/pull aware!)
  const beatList = [];
  const beatBpmList = [];

  if (coreBeats.length > 0) {
    const leadBpm = rawSections[0].bpm;
    const leadPeriod = 60 / leadBpm;
    const backLead = [];
    let tPrev = coreBeats[0] - leadPeriod;
    while (tPrev >= 0.0) {
      backLead.push(tPrev);
      tPrev -= leadPeriod;
    }
    backLead.reverse();
    for (const t of backLead) {
      beatList.push(t);
      beatBpmList.push(leadBpm);
    }

    // Per-beat local BPM using median over neighboring ±2 beats (follows accel/ritard naturally without jitter)
    for (let i = 0; i < coreBeats.length; i++) {
      const t = coreBeats[i];
      beatList.push(t);

      const frame = clamp(coreFrames[i], 0, numFrames - 1);
      let secBpm = dominantSec.bpm;
      let secObj = rawSections[0];
      for (const s of rawSections) {
        if (frame >= s.startFrame && frame < s.endFrame) {
          secBpm = s.bpm;
          secObj = s;
          break;
        }
      }

      // Compute local tempo cleanly via multi-beat span across [-4 .. +4] neighbors inside same section
      // Cancels 10ms frame quantization error at high BPM (172+) while tracking smooth accelerando/ritard
      let wA = i;
      while (wA > 0 && i - wA < 4 && coreFrames[wA - 1] >= secObj.startFrame) {
        const dt = coreBeats[wA] - coreBeats[wA - 1];
        if (dt <= (60 / secBpm) * 0.72 || dt >= (60 / secBpm) * 1.38) break;
        wA--;
      }
      let wB = i;
      while (wB + 1 < coreBeats.length && wB - i < 4 && coreFrames[wB + 1] <= secObj.endFrame) {
        const dt = coreBeats[wB + 1] - coreBeats[wB];
        if (dt <= (60 / secBpm) * 0.72 || dt >= (60 / secBpm) * 1.38) break;
        wB++;
      }

      let instBpm = secBpm;
      if (wB - wA >= 3) {
        const spanBpm = (60 * (wB - wA)) / Math.max(0.05, coreBeats[wB] - coreBeats[wA]);
        const rInt = Math.round(spanBpm);
        instBpm = Math.abs(spanBpm - rInt) <= 0.35 ? rInt : Math.round(spanBpm * 10) / 10;
      }
      beatBpmList.push(instBpm);
    }

    const tailBpm = rawSections[rawSections.length - 1].bpm;
    const tailPeriod = 60 / tailBpm;
    let tNext = beatList[beatList.length - 1] + tailPeriod;
    while (tNext < duration - 0.02) {
      beatList.push(tNext);
      beatBpmList.push(tailBpm);
      tNext += tailPeriod;
    }
  } else {
    return {
      ...buildUniformBeatGrid(duration, dominantSec.bpm, 0, confidence),
      hasTempoChanges,
    };
  }

  // --- Stage 3: Section & Crash-Aligned Downbeat Detection ---
  // Re-evaluates Beat 1 phase cleanly at every tempo modulation (and favors crash + kick impact on Beat 1!)
  const beatTimes = new Float32Array(beatList.length);
  const beatBpms = new Float32Array(beatBpmList.length);
  const beatIsDownbeat = new Uint8Array(beatList.length);

  for (let i = 0; i < beatList.length; i++) {
    beatTimes[i] = beatList[i];
    beatBpms[i] = beatBpmList[i];
  }

  let bStart = 0;
  let firstDownbeatPhase = 0;
  for (let i = 1; i <= beatTimes.length; i++) {
    const endOfList = i === beatTimes.length;
    const bpmChanged = !endOfList && Math.abs(beatBpms[i] - beatBpms[bStart]) > 7.5;
    if (endOfList || bpmChanged) {
      const bEnd = i;
      const phaseScores = [0, 0, 0, 0];
      for (let b = bStart; b < bEnd; b++) {
        const frame = Math.round((beatTimes[b] * sr) / hop);
        if (frame >= 1 && frame < numFrames - 1) {
          const pkLow = Math.max(kickCurve[frame - 1], kickCurve[frame], kickCurve[frame + 1]);
          const pkCrash = Math.max(crashCurve[frame - 1], crashCurve[frame], crashCurve[frame + 1]);
          const pkAll = Math.max(oSmooth[frame - 1], oSmooth[frame], oSmooth[frame + 1]);
          // Weight Beat 1 boundary proximity strongly so the crash drop opening a new section gets Beat 1
          const openingBonus = (b - bStart) < 4 ? 1.5 : 1.0;
          phaseScores[(b - bStart) % 4] += (pkLow * 1.45 + pkCrash * 0.9 + pkAll * 0.45) * openingBonus;
        }
      }
      let bestPhase = 0;
      for (let p = 1; p < 4; p++) {
        if (phaseScores[p] > phaseScores[bestPhase]) bestPhase = p;
      }
      if (bStart === 0) firstDownbeatPhase = bestPhase;
      for (let b = bStart; b < bEnd; b++) {
        beatIsDownbeat[b] = ((b - bStart) % 4 === bestPhase) ? 1 : 0;
      }
      bStart = i;
    }
  }

  const beatOffset = beatTimes.length > 0 ? beatTimes[0] : 0;
  return {
    bpm: dominantSec.bpm,
    beatTimes,
    beatBpms,
    beatIsDownbeat,
    downbeatPhase: firstDownbeatPhase,
    beatOffset,
    confidence,
    hasTempoChanges,
  };
}

/**
 * Look up the local instantaneous BPM at playback timestamp `timeSec`.
 */
export function getLocalBpmAtTime(grid, timeSec) {
  if (!grid) return 0;
  const times = grid.beatTimes;
  const bpms = grid.beatBpms;
  if (!times || times.length === 0 || !bpms || bpms.length !== times.length) {
    return grid.bpm || 0;
  }
  if (timeSec <= times[0]) return bpms[0];
  const last = times.length - 1;
  if (timeSec >= times[last]) return bpms[last];

  let lo = 0;
  let hi = last;
  let idx = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid] <= timeSec) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return bpms[idx] || grid.bpm || 0;
}

/**
 * Build an exact uniform click grid (used for Manual BPM, Tap Tempo, or short fallbacks).
 * Respects `minBeatSec` (`songStart`) so no clicks fire before the true song start.
 */
export function buildUniformBeatGrid(duration, bpm = 120, anchorSec = 0, confidence = 1, minBeatSec = 0) {
  const safeBpm = clamp(Number(bpm) || 120, 30, 320);
  const period = 60 / safeBpm;
  const dur = Math.max(0, Number(duration) || 0);
  const minSec = Math.max(0, Number(minBeatSec) || 0);
  if (dur <= 0 || minSec >= dur) {
    return {
      bpm: safeBpm,
      beatTimes: new Float32Array(0),
      beatBpms: new Float32Array(0),
      beatIsDownbeat: new Uint8Array(0),
      downbeatPhase: 0,
      beatOffset: 0,
      confidence,
      hasTempoChanges: false,
    };
  }

  const effAnchor = anchorSec >= minSec ? anchorSec : minSec;
  const stepsBack = Math.floor((effAnchor - minSec) / period);
  const startBeat = Math.max(minSec, effAnchor - stepsBack * period);
  const downbeatPhase = ((stepsBack % 4) + 4) % 4;

  const list = [];
  for (let t = startBeat; t < dur - 0.01; t += period) {
    list.push(t);
  }
  const roundedBpm = Math.round(safeBpm * 10) / 10;
  const beatTimes = new Float32Array(list.length);
  const beatBpms = new Float32Array(list.length);
  const beatIsDownbeat = new Uint8Array(list.length);
  for (let i = 0; i < list.length; i++) {
    beatTimes[i] = list[i];
    beatBpms[i] = roundedBpm;
    beatIsDownbeat[i] = (i % 4 === downbeatPhase) ? 1 : 0;
  }
  return {
    bpm: roundedBpm,
    beatTimes,
    beatBpms,
    beatIsDownbeat,
    downbeatPhase,
    beatOffset: startBeat,
    confidence,
    hasTempoChanges: false,
  };
}

/**
 * Apply half-time (0.5x) or double-time (2x) click subdivision cleanly onto an existing
 * beat grid while preserving bar downbeats and human micro-timing.
 */
export function rescaleBeatGrid(baseGrid, multiplier = 1) {
  if (!baseGrid || !baseGrid.beatTimes || baseGrid.beatTimes.length === 0) {
    return baseGrid;
  }
  if (multiplier === 1) return baseGrid;

  const src = baseGrid.beatTimes;
  const srcBpms = baseGrid.beatBpms;
  const srcDown = baseGrid.beatIsDownbeat;

  if (multiplier === 2) {
    const out = [];
    const bpms = [];
    const db = [];
    for (let i = 0; i < src.length; i++) {
      const curBpm = Math.round(((srcBpms ? srcBpms[i] : baseGrid.bpm) * 2) * 10) / 10;
      const isDown = srcDown ? srcDown[i] : (i % 4 === (baseGrid.downbeatPhase || 0) ? 1 : 0);
      out.push(src[i]);
      bpms.push(curBpm);
      db.push(isDown);
      if (i + 1 < src.length) {
        out.push(0.5 * (src[i] + src[i + 1]));
        bpms.push(curBpm);
        db.push(0);
      }
    }
    return {
      ...baseGrid,
      bpm: Math.round(baseGrid.bpm * 20) / 10,
      beatTimes: new Float32Array(out),
      beatBpms: new Float32Array(bpms),
      beatIsDownbeat: new Uint8Array(db),
    };
  }

  if (multiplier === 0.5) {
    const out = [];
    const bpms = [];
    const db = [];
    let keepFlag = 1;
    for (let i = 0; i < src.length; i++) {
      const isDown = srcDown ? srcDown[i] : 0;
      if (isDown) keepFlag = 1;
      if (keepFlag) {
        out.push(src[i]);
        bpms.push(Math.round(((srcBpms ? srcBpms[i] : baseGrid.bpm) * 0.5) * 10) / 10);
        db.push(isDown);
      }
      keepFlag = 1 - keepFlag;
    }
    return {
      ...baseGrid,
      bpm: Math.round(baseGrid.bpm * 5) / 10,
      beatTimes: new Float32Array(out),
      beatBpms: new Float32Array(bpms),
      beatIsDownbeat: new Uint8Array(db),
    };
  }

  return baseGrid;
}
