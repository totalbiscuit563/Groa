/**
 * Main-thread Web Audio engine managing AudioContext, AudioWorkletNode,
 * peak extraction for waveform rendering, beat/tempo detection, and smooth playhead interpolation.
 */

import { detectBeatsAndTempo } from '../dsp/beat-detector.mjs';

export function extractWaveformPeaks(audioBuffer, bucketSize = 256) {
  const numChannels = audioBuffer.numberOfChannels;
  const ch0 = audioBuffer.getChannelData(0);
  const ch1 = numChannels > 1 ? audioBuffer.getChannelData(1) : ch0;
  const totalSamples = audioBuffer.length;
  const bucketCount = Math.ceil(totalSamples / bucketSize);

  const mins = new Float32Array(bucketCount);
  const maxs = new Float32Array(bucketCount);
  const rms = new Float32Array(bucketCount);

  for (let b = 0; b < bucketCount; b++) {
    const start = b * bucketSize;
    const end = Math.min(totalSamples, start + bucketSize);
    let minV = 1.0;
    let maxV = -1.0;
    let sumSq = 0;
    let count = 0;

    // Step by 2 on very dense buckets for instantaneous decoding UX
    const step = bucketSize > 512 ? 2 : 1;
    for (let i = start; i < end; i += step) {
      const s = 0.5 * (ch0[i] + ch1[i]);
      if (s < minV) minV = s;
      if (s > maxV) maxV = s;
      sumSq += s * s;
      count++;
    }

    mins[b] = minV;
    maxs[b] = maxV;
    rms[b] = count > 0 ? Math.sqrt(sumSq / count) : 0;
  }

  return { bucketSize, bucketCount, mins, maxs, rms };
}

export const DEFAULT_EQ_BANDS = [
  { id: 'low', label: 'Low', type: 'lowshelf', freq: 110, q: 0.7, gain: 0 },
  { id: 'lowMid', label: 'Low Mid', type: 'peaking', freq: 420, q: 1.2, gain: 0 },
  { id: 'highMid', label: 'High Mid', type: 'peaking', freq: 2400, q: 1.2, gain: 0 },
  { id: 'high', label: 'High', type: 'highshelf', freq: 7500, q: 0.7, gain: 0 },
];

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.worklet = null;
    this.eqFilters = [];
    this.gainNode = null;
    this.analyser = null;
    this.splitter = null;
    this.analyserL = null;
    this.analyserR = null;
    this._freqBytes = null;
    this._timeL = null;
    this._timeR = null;
    this._bandOut = new Float32Array(22);
    this.ready = false;

    this.sampleRate = 44100;
    this.totalSamples = 0;
    this.duration = 0;

    this.playing = false;
    this.tempo = 1.0;
    this.semitones = 0;
    this.cents = 0;
    this.volume = 0.9;
    this.channelMode = 'stereo';
    this.stemMutes = { drums: false, other: false, bass: false, vocals: false };
    this.clickEnabled = false;
    this.clickVolume = 0.72;
    this.beatTimes = new Float32Array(0);
    this.beatIsDownbeat = new Uint8Array(0);
    this.lastAudioBuffer = null;
    this.hasPrecomputedStems = false;
    this._stemWorker = null;
    this._stemJobId = 0;
    this.onStemsReady = null;
    this.eqEnabled = true;
    this.eqBands = DEFAULT_EQ_BANDS.map((b) => ({ ...b }));

    this.loopEnabled = false;
    this.loopStartSec = 0;
    this.loopEndSec = 0;

    // Smooth clock tracking
    this.reportedSamplePos = 0;
    this.lastReportPerf = 0;

    // Event handlers
    this.onTimeUpdate = null;
    this.onEnded = null;
    this.onLoopWrap = null;
  }

  async ensureInitialized() {
    if (this.ready) {
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      return;
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AudioCtx();
    await this.ctx.audioWorklet.addModule('./src/audio/transcribe-worklet.js');

    this.worklet = new AudioWorkletNode(this.ctx, 'transcribe-worklet-processor', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });

    this.eqFilters = this.eqBands.map((band) => {
      const f = this.ctx.createBiquadFilter();
      f.type = band.type;
      f.frequency.value = band.freq;
      f.Q.value = band.q;
      f.gain.value = this.eqEnabled ? band.gain : 0;
      return f;
    });

    this.gainNode = this.ctx.createGain();
    this.gainNode.gain.value = this.volume;

    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.analyser.smoothingTimeConstant = 0.72;

    this.splitter = this.ctx.createChannelSplitter(2);
    this.analyserL = this.ctx.createAnalyser();
    this.analyserL.fftSize = 256;
    this.analyserR = this.ctx.createAnalyser();
    this.analyserR.fftSize = 256;

    this._freqBytes = new Uint8Array(this.analyser.frequencyBinCount);
    this._timeL = new Float32Array(this.analyserL.fftSize);
    this._timeR = new Float32Array(this.analyserR.fftSize);

    let tail = this.worklet;
    for (const f of this.eqFilters) {
      tail.connect(f);
      tail = f;
    }
    tail.connect(this.gainNode);
    this.gainNode.connect(this.analyser);
    this.analyser.connect(this.ctx.destination);

    this.gainNode.connect(this.splitter);
    this.splitter.connect(this.analyserL, 0);
    this.splitter.connect(this.analyserR, 1);

    this.worklet.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg) return;

      if (msg.type === 'position') {
        this.reportedSamplePos = msg.samplePos;
        this.lastReportPerf = performance.now();
        if (this.onTimeUpdate) this.onTimeUpdate(this.getCurrentTime());
      } else if (msg.type === 'loopWrap') {
        this.reportedSamplePos = msg.samplePos;
        this.lastReportPerf = performance.now();
        if (this.onLoopWrap) this.onLoopWrap(this.getCurrentTime());
      } else if (msg.type === 'ended') {
        this.playing = false;
        this.reportedSamplePos = msg.samplePos;
        this.lastReportPerf = performance.now();
        if (this.onEnded) this.onEnded();
      } else if (msg.type === 'stemsReady') {
        this.hasPrecomputedStems = true;
        if (this.onStemsReady) this.onStemsReady();
      }
    };

    this.ready = true;
  }

  async decodeFile(file) {
    await this.ensureInitialized();
    const arrayBuffer = await file.arrayBuffer();
    const audioBuffer = await this.ctx.decodeAudioData(arrayBuffer);
    return this.loadAudioBuffer(audioBuffer);
  }

  loadAudioBuffer(audioBuffer) {
    this.sampleRate = audioBuffer.sampleRate;
    this.totalSamples = audioBuffer.length;
    this.duration = audioBuffer.duration;
    this.playing = false;
    this.reportedSamplePos = 0;
    this.lastReportPerf = performance.now();
    this.lastAudioBuffer = audioBuffer;
    this.hasPrecomputedStems = false;

    // Extract multi-resolution waveform peaks & beat grid before transferring PCM buffers
    const finePeaks = extractWaveformPeaks(audioBuffer, 256);
    const overviewPeaks = extractWaveformPeaks(audioBuffer, 2048);
    const beatAnalysis = detectBeatsAndTempo(audioBuffer);
    this.beatTimes = beatAnalysis.beatTimes;
    this.beatIsDownbeat = beatAnalysis.beatIsDownbeat;

    const leftCopy = new Float32Array(audioBuffer.getChannelData(0));
    const rightCopy =
      audioBuffer.numberOfChannels > 1
        ? new Float32Array(audioBuffer.getChannelData(1))
        : new Float32Array(leftCopy);

    this.worklet.port.postMessage(
      {
        type: 'loadBuffer',
        left: leftCopy.buffer,
        right: rightCopy.buffer,
        sampleRate: this.sampleRate,
      },
      [leftCopy.buffer, rightCopy.buffer]
    );

    // Re-apply current tempo, transposition, channel mode, stem mutes, and click grid
    this.worklet.port.postMessage({ type: 'setTempo', tempo: this.tempo });
    this.worklet.port.postMessage({
      type: 'setTransposition',
      semitones: this.semitones,
      cents: this.cents,
    });
    this.worklet.port.postMessage({ type: 'setChannelMode', mode: this.channelMode });
    this.worklet.port.postMessage({ type: 'setStemMutes', mutes: this.stemMutes });
    this.setBeatGrid(this.beatTimes, this.beatIsDownbeat);
    this.setClickConfig(this.clickEnabled, this.clickVolume);
    this._startOfflineStemSeparation(audioBuffer);

    return {
      duration: this.duration,
      sampleRate: this.sampleRate,
      channels: audioBuffer.numberOfChannels,
      finePeaks,
      overviewPeaks,
      beatAnalysis,
    };
  }

  async play() {
    await this.ensureInitialized();
    if (this.totalSamples === 0) return;
    this.playing = true;
    this.lastReportPerf = performance.now();
    this.worklet.port.postMessage({ type: 'play' });
  }

  pause() {
    if (!this.ready) return;
    this.playing = false;
    this.reportedSamplePos = this.getCurrentTime() * this.sampleRate;
    this.lastReportPerf = performance.now();
    this.worklet.port.postMessage({ type: 'pause' });
  }

  seek(seconds) {
    if (!this.ready || this.totalSamples === 0) return;
    const clampedSec = Math.max(0, Math.min(this.duration, seconds));
    const samplePos = clampedSec * this.sampleRate;
    this.reportedSamplePos = samplePos;
    this.lastReportPerf = performance.now();
    this.worklet.port.postMessage({ type: 'seek', samplePos });
  }

  setTempo(tempo) {
    this.tempo = Math.max(0.25, Math.min(2.0, tempo));
    if (this.ready) {
      this.worklet.port.postMessage({ type: 'setTempo', tempo: this.tempo });
    }
  }

  setTransposition(semitones, cents = 0) {
    this.semitones = Math.max(-12, Math.min(12, semitones));
    this.cents = Math.max(-50, Math.min(50, cents));
    if (this.ready) {
      this.worklet.port.postMessage({
        type: 'setTransposition',
        semitones: this.semitones,
        cents: this.cents,
      });
    }
  }

  setLoop(enabled, startSec, endSec) {
    this.loopEnabled = Boolean(enabled);
    this.loopStartSec = Math.max(0, Math.min(this.duration, startSec || 0));
    this.loopEndSec = Math.max(
      this.loopStartSec + 0.05,
      Math.min(this.duration, endSec ?? this.duration)
    );
    if (this.ready) {
      this.worklet.port.postMessage({
        type: 'setLoop',
        enabled: this.loopEnabled,
        startSample: Math.floor(this.loopStartSec * this.sampleRate),
        endSample: Math.floor(this.loopEndSec * this.sampleRate),
      });
    }
  }

  setVolume(val) {
    this.volume = Math.max(0, Math.min(1.5, val));
    if (this.gainNode && this.ctx) {
      this.gainNode.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.015);
    }
  }

  setChannelMode(mode) {
    this.channelMode = mode;
    if (this.ready) {
      this.worklet.port.postMessage({ type: 'setChannelMode', mode });
    }
  }

  setStemMutes(mutes) {
    this.stemMutes = {
      drums: Boolean(mutes?.drums),
      other: Boolean(mutes?.other),
      bass: Boolean(mutes?.bass),
      vocals: Boolean(mutes?.vocals),
    };
    if (this.ready) {
      this.worklet.port.postMessage({ type: 'setStemMutes', mutes: this.stemMutes });
    }
  }

  setBeatGrid(beatTimes, beatIsDownbeat) {
    this.beatTimes = beatTimes ? new Float32Array(beatTimes) : new Float32Array(0);
    this.beatIsDownbeat = beatIsDownbeat ? new Uint8Array(beatIsDownbeat) : new Uint8Array(0);
    if (this.ready) {
      this.worklet.port.postMessage({
        type: 'setBeatGrid',
        beatTimes: this.beatTimes,
        beatIsDownbeat: this.beatIsDownbeat,
      });
    }
  }

  reanalyzeTempo(startSec = 0) {
    if (!this.lastAudioBuffer) return null;
    return detectBeatsAndTempo(this.lastAudioBuffer, { startSec });
  }

  setClickConfig(enabled, volume = this.clickVolume) {
    this.clickEnabled = Boolean(enabled);
    if (typeof volume === 'number' && Number.isFinite(volume)) {
      this.clickVolume = Math.max(0, Math.min(1.5, volume));
    }
    if (this.ready) {
      this.worklet.port.postMessage({
        type: 'setClickConfig',
        enabled: this.clickEnabled,
        volume: this.clickVolume,
      });
    }
  }

  setEq(enabled, bands) {
    this.eqEnabled = Boolean(enabled);
    if (Array.isArray(bands) && bands.length === this.eqBands.length) {
      this.eqBands = bands.map((b, i) => ({ ...this.eqBands[i], ...b }));
    }
    if (!this.ready || !this.ctx || this.eqFilters.length === 0) return;
    const now = this.ctx.currentTime;
    for (let i = 0; i < this.eqFilters.length; i++) {
      const f = this.eqFilters[i];
      const b = this.eqBands[i];
      f.type = b.type;
      f.frequency.setTargetAtTime(Math.max(20, Math.min(18000, b.freq)), now, 0.015);
      f.Q.setTargetAtTime(Math.max(0.2, Math.min(12, b.q)), now, 0.015);
      f.gain.setTargetAtTime(this.eqEnabled ? Math.max(-18, Math.min(18, b.gain)) : 0, now, 0.015);
    }
  }

  getAudioTelemetry() {
    if (!this.ready || !this.playing || !this.analyser || !this.analyserL || !this.analyserR) {
      return null;
    }

    this.analyser.getByteFrequencyData(this._freqBytes);
    this.analyserL.getFloatTimeDomainData(this._timeL);
    this.analyserR.getFloatTimeDomainData(this._timeR);

    const nyquist = (this.ctx.sampleRate || 48000) * 0.5;
    const binCount = this._freqBytes.length;
    const numBands = this._bandOut.length;
    const minFreq = 40;
    const maxFreq = Math.min(14000, nyquist * 0.92);

    let weightedSum = 0;
    let totalMag = 0;
    let bassSum = 0;
    let midSum = 0;
    let highSum = 0;

    for (let i = 0; i < numBands; i++) {
      const fLo = minFreq * Math.pow(maxFreq / minFreq, i / numBands);
      const fHi = minFreq * Math.pow(maxFreq / minFreq, (i + 1) / numBands);
      const b0 = Math.max(1, Math.floor((fLo / nyquist) * binCount));
      const b1 = Math.min(binCount - 1, Math.max(b0, Math.ceil((fHi / nyquist) * binCount)));

      let peak = 0;
      let sum = 0;
      for (let b = b0; b <= b1; b++) {
        const v = this._freqBytes[b] / 255;
        if (v > peak) peak = v;
        sum += v;
      }
      const val = 0.65 * peak + 0.35 * (sum / Math.max(1, b1 - b0 + 1));
      this._bandOut[i] = val;

      weightedSum += i * val;
      totalMag += val;
      if (i < 6) bassSum += val;
      else if (i < 15) midSum += val;
      else highSum += val;
    }

    let sumLL = 0;
    let sumRR = 0;
    let sumLR = 0;
    const nSamples = this._timeL.length;
    for (let i = 0; i < nSamples; i++) {
      const l = this._timeL[i];
      const r = this._timeR[i];
      sumLL += l * l;
      sumRR += r * r;
      sumLR += l * r;
    }
    const rms = Math.min(1, Math.sqrt(0.5 * (sumLL + sumRR) / nSamples) * 3.2);
    const denom = Math.sqrt(sumLL * sumRR);
    const corr = denom > 1e-6 ? Math.max(-1, Math.min(1, sumLR / denom)) : 1;

    return {
      bands: this._bandOut,
      freqBytes: this._freqBytes,
      sampleRate: this.ctx.sampleRate || 48000,
      bass: bassSum / 6,
      mid: midSum / 9,
      high: highSum / 7,
      rms,
      corr,
      centroid: totalMag > 0.01 ? (weightedSum / (totalMag * Math.max(1, numBands - 1))) : 0.35,
      timeL: this._timeL,
      timeR: this._timeR,
    };
  }

  _startOfflineStemSeparation(audioBuffer) {
    if (typeof Worker === 'undefined' || !this.ready || !audioBuffer) return;
    // Limit precomputed 4-stem memory to tracks up to 8 minutes cleanly (~400 MB peak)
    if (audioBuffer.duration > 480 || audioBuffer.length === 0) return;

    const jobId = ++this._stemJobId;
    if (this._stemWorker) {
      try { this._stemWorker.terminate(); } catch {}
      this._stemWorker = null;
    }

    try {
      const worker = new Worker('./src/dsp/stem-worker.js', { type: 'module' });
      this._stemWorker = worker;

      const leftCopy = new Float32Array(audioBuffer.getChannelData(0));
      const rightCopy = audioBuffer.numberOfChannels > 1
        ? new Float32Array(audioBuffer.getChannelData(1))
        : new Float32Array(leftCopy);

      worker.onmessage = (event) => {
        const msg = event.data;
        if (!msg || msg.jobId !== this._stemJobId) return;
        if (msg.type === 'done' && msg.stems && this.worklet) {
          const s = msg.stems;
          const transfers = [
            s.drumsL.buffer,
            s.drumsR.buffer,
            s.bassL.buffer,
            s.bassR.buffer,
            s.vocalsL.buffer,
            s.vocalsR.buffer,
            s.otherL.buffer,
            s.otherR.buffer,
          ];
          this.worklet.port.postMessage(
            {
              type: 'setSeparatedStems',
              drumsL: s.drumsL.buffer,
              drumsR: s.drumsR.buffer,
              bassL: s.bassL.buffer,
              bassR: s.bassR.buffer,
              vocalsL: s.vocalsL.buffer,
              vocalsR: s.vocalsR.buffer,
              otherL: s.otherL.buffer,
              otherR: s.otherR.buffer,
            },
            transfers
          );
        }
        try { worker.terminate(); } catch {}
        if (this._stemWorker === worker) this._stemWorker = null;
      };

      worker.onerror = () => {
        try { worker.terminate(); } catch {}
        if (this._stemWorker === worker) this._stemWorker = null;
      };

      worker.postMessage(
        {
          type: 'separate',
          jobId,
          left: leftCopy.buffer,
          right: rightCopy.buffer,
          sampleRate: audioBuffer.sampleRate,
        },
        [leftCopy.buffer, rightCopy.buffer]
      );
    } catch {
      // Fallback transparently to real-time StemIsolator if Worker isn't available
    }
  }

  getOutputLatencySec() {
    if (!this.ctx) return 0;
    const base = Number.isFinite(this.ctx.baseLatency) ? this.ctx.baseLatency : 0;
    const out = Number.isFinite(this.ctx.outputLatency) && this.ctx.outputLatency > 0 ? this.ctx.outputLatency : 0.025;
    const hasStemMute = this.stemMutes.drums || this.stemMutes.other || this.stemMutes.bass || this.stemMutes.vocals;
    const stemDelay = hasStemMute && !this.hasPrecomputedStems && this.sampleRate > 0 ? (2560 / this.sampleRate) : 0;
    return Math.min(0.32, base + out + stemDelay);
  }

  getCurrentTime() {
    if (this.totalSamples === 0) return 0;
    const baseSec = this.reportedSamplePos / this.sampleRate;
    if (!this.playing) return Math.max(0, Math.min(this.duration, baseSec));

    const elapsedSec = Math.max(0, (performance.now() - this.lastReportPerf) / 1000);
    let est = baseSec + elapsedSec * this.tempo;
    if (this.loopEnabled && this.loopEndSec > this.loopStartSec) {
      if (baseSec >= this.loopStartSec && baseSec < this.loopEndSec && est >= this.loopEndSec) {
        const len = this.loopEndSec - this.loopStartSec;
        est = this.loopStartSec + ((est - this.loopStartSec) % len);
      }
    }
    return Math.max(0, Math.min(this.duration, est));
  }
}
