/**
 * Main-thread Web Audio engine managing AudioContext, AudioWorkletNode,
 * peak extraction for waveform rendering, and smooth playhead interpolation.
 */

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

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.worklet = null;
    this.gainNode = null;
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

    this.gainNode = this.ctx.createGain();
    this.gainNode.gain.value = this.volume;
    this.worklet.connect(this.gainNode);
    this.gainNode.connect(this.ctx.destination);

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

    // Extract multi-resolution waveform peaks before transferring PCM buffers
    const finePeaks = extractWaveformPeaks(audioBuffer, 256);
    const overviewPeaks = extractWaveformPeaks(audioBuffer, 2048);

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

    // Re-apply current tempo, transposition, channel mode
    this.worklet.port.postMessage({ type: 'setTempo', tempo: this.tempo });
    this.worklet.port.postMessage({
      type: 'setTransposition',
      semitones: this.semitones,
      cents: this.cents,
    });
    this.worklet.port.postMessage({ type: 'setChannelMode', mode: this.channelMode });

    return {
      duration: this.duration,
      sampleRate: this.sampleRate,
      channels: audioBuffer.numberOfChannels,
      finePeaks,
      overviewPeaks,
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
