import { WsolaPitchEngine } from '../dsp/wsola-core.mjs';
import { StemIsolator } from '../dsp/stem-isolator.mjs';

function lowerBoundBeat(arr, targetSec) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] < targetSec) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

class TranscribeWorkletProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.engine = new WsolaPitchEngine();
    this.stemIsolator = new StemIsolator(sampleRate);
    this.blocksSinceReport = 0;

    // Sample-accurate tempo click synthesizer synced to detected beat grid
    this.clickEnabled = false;
    this.clickVolume = 0.72;
    this.beatTimes = null;
    this.beatIsDownbeat = null;
    this.nextBeatIdx = 0;

    // Active organic woodblock / rimstick metronome voice state (no heap alloc in process)
    this.clickPhase = 0;
    this.clickOvertonePhase = 0;
    this.clickBaseFreq = 680;
    this.clickPitchSweep = 320;
    this.clickPitchEnv = 0;
    this.clickPitchDecay = Math.exp(-1 / (0.0035 * sampleRate));
    this.clickEnv = 0;
    this.clickDecay = Math.exp(-1 / (0.015 * sampleRate));
    this.clickTransientEnv = 0;
    this.clickTransientDecay = Math.exp(-1 / (0.0018 * sampleRate));
    this.clickNoiseSeed = 2463534242;
    this.clickHitSeq = 0;

    this.engine.onEnded = () => {
      this.clickEnv = 0;
      this.port.postMessage({
        type: 'ended',
        samplePos: this.engine.getPositionSamples(),
      });
    };

    this.engine.onLoopWrap = () => {
      this.stemIsolator.reset();
      this._syncBeatCursor();
      this.port.postMessage({
        type: 'loopWrap',
        samplePos: this.engine.getPositionSamples(),
      });
    };

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg) return;

      switch (msg.type) {
        case 'loadBuffer': {
          const left = new Float32Array(msg.left);
          const right = msg.right ? new Float32Array(msg.right) : left;
          this.engine.loadBuffer(left, right, msg.sampleRate || sampleRate);
          this.stemIsolator.setSampleRate(sampleRate);
          this.stemIsolator.reset();
          this._syncBeatCursor();
          this.port.postMessage({
            type: 'loaded',
            samplePos: 0,
            totalSamples: this.engine.totalSamples,
          });
          break;
        }
        case 'play':
          this.engine.setPlaying(true);
          this._syncBeatCursor();
          this.port.postMessage({
            type: 'position',
            samplePos: this.engine.getPositionSamples(),
          });
          break;
        case 'pause':
          this.engine.setPlaying(false);
          this.clickEnv = 0;
          this.port.postMessage({
            type: 'position',
            samplePos: this.engine.getPositionSamples(),
          });
          break;
        case 'seek':
          this.engine.seek(msg.samplePos);
          this.stemIsolator.reset();
          this.clickEnv = 0;
          this._syncBeatCursor();
          this.port.postMessage({
            type: 'position',
            samplePos: this.engine.getPositionSamples(),
          });
          break;
        case 'setTempo':
          this.engine.setTempo(msg.tempo);
          break;
        case 'setTransposition':
          this.engine.setTransposition(msg.semitones, msg.cents);
          break;
        case 'setLoop':
          this.engine.setLoop(msg.enabled, msg.startSample, msg.endSample);
          break;
        case 'setChannelMode':
          this.engine.setChannelMode(msg.mode);
          break;
        case 'setStemMutes':
          this.engine.setStemMutes(msg.mutes);
          this.stemIsolator.setMutes(msg.mutes);
          break;
        case 'setSeparatedStems':
          this.engine.setSeparatedStems({
            drumsL: new Float32Array(msg.drumsL),
            drumsR: new Float32Array(msg.drumsR),
            bassL: new Float32Array(msg.bassL),
            bassR: new Float32Array(msg.bassR),
            vocalsL: new Float32Array(msg.vocalsL),
            vocalsR: new Float32Array(msg.vocalsR),
            otherL: new Float32Array(msg.otherL),
            otherR: new Float32Array(msg.otherR),
          });
          this.stemIsolator.reset();
          this.port.postMessage({ type: 'stemsReady' });
          break;
        case 'setBeatGrid':
          this.beatTimes = msg.beatTimes ? new Float32Array(msg.beatTimes) : null;
          this.beatIsDownbeat = msg.beatIsDownbeat ? new Uint8Array(msg.beatIsDownbeat) : null;
          this._syncBeatCursor();
          break;
        case 'setClickConfig':
          this.clickEnabled = Boolean(msg.enabled);
          if (typeof msg.volume === 'number') {
            this.clickVolume = Math.max(0, Math.min(1.5, msg.volume));
          }
          if (!this.clickEnabled) {
            this.clickEnv = 0;
          } else {
            this._syncBeatCursor();
          }
          break;
      }
    };
  }

  _getEffectiveOutputTimeSec(samplePos) {
    const srcSr = this.engine.sampleRate || sampleRate;
    const stemDelay = this.engine.hasPrecomputedStems ? 0 : this.stemIsolator.getLatencySamples();
    const stemLatencySec =
      (stemDelay / sampleRate) * (this.engine.tempo || 1);
    return samplePos / srcSr - stemLatencySec;
  }

  _syncBeatCursor() {
    if (!this.beatTimes || this.beatTimes.length === 0) {
      this.nextBeatIdx = 0;
      return;
    }
    const effSec = this._getEffectiveOutputTimeSec(this.engine.getPositionSamples());
    this.nextBeatIdx = lowerBoundBeat(this.beatTimes, effSec - 0.002);
  }

  _mixClickIntoBlock(outL, outR, n, prevSamplePos, currSamplePos) {
    const srcSr = this.engine.sampleRate || sampleRate;
    const delayOutSamples = this.engine.hasPrecomputedStems ? 0 : this.stemIsolator.getLatencySamples();
    const delaySrcSamples = delayOutSamples * (this.engine.tempo || 1) * (srcSr / sampleRate);
    const effPrevSec = (prevSamplePos - delaySrcSamples) / srcSr;
    const effCurrSec = (currSamplePos - delaySrcSamples) / srcSr;

    let trigOffset = -1;
    let trigAccent = false;

    if (this.clickEnabled && this.beatTimes && this.beatTimes.length > 0 && effCurrSec > effPrevSec) {
      const span = effCurrSec - effPrevSec;
      // Guard against loop-wrap / discontinuous jumps
      if (span > 0 && span < 0.25) {
        if (this.nextBeatIdx > 0 && this.beatTimes[this.nextBeatIdx - 1] >= effPrevSec) {
          this.nextBeatIdx = lowerBoundBeat(this.beatTimes, effPrevSec - 0.001);
        }
        while (this.nextBeatIdx < this.beatTimes.length && this.beatTimes[this.nextBeatIdx] < effPrevSec) {
          this.nextBeatIdx++;
        }
        if (this.nextBeatIdx < this.beatTimes.length && this.beatTimes[this.nextBeatIdx] < effCurrSec) {
          const beatSec = this.beatTimes[this.nextBeatIdx];
          const frac = (beatSec - effPrevSec) / span;
          trigOffset = Math.max(0, Math.min(n - 1, Math.floor(frac * n)));
          trigAccent = Boolean(this.beatIsDownbeat && this.beatIsDownbeat[this.nextBeatIdx]);
          this.nextBeatIdx++;
        }
      } else {
        this.nextBeatIdx = lowerBoundBeat(this.beatTimes, effPrevSec - 0.001);
      }
    }

    if (trigOffset < 0 && this.clickEnv <= 1e-4 && this.clickTransientEnv <= 1e-4) {
      return;
    }

    const twoPiOverSr = (2 * Math.PI) / sampleRate;
    for (let i = 0; i < n; i++) {
      if (i === trigOffset) {
        this.clickHitSeq = (this.clickHitSeq + 1) | 0;
        // Subtle deterministic human rim-tap micro-variation (+-1.5% pitch, +-3% velocity)
        const jitter = (((this.clickHitSeq * 1103515245 + 12345) >>> 16) & 255) / 127.5 - 1.0;
        const pitchMod = 1 + jitter * 0.015;
        const velMod = 1 + jitter * 0.03;

        this.clickPhase = 0;
        this.clickOvertonePhase = 0;
        this.clickBaseFreq = (trigAccent ? 690 : 510) * pitchMod;
        this.clickPitchSweep = trigAccent ? 410 : 280;
        this.clickPitchEnv = 1.0;
        this.clickEnv = (trigAccent ? 0.36 : 0.25) * velMod * this.clickVolume;
        this.clickDecay = Math.exp(-1 / ((trigAccent ? 0.018 : 0.013) * sampleRate));
        this.clickTransientEnv = (trigAccent ? 0.19 : 0.13) * velMod * this.clickVolume;
      }
      if (this.clickEnv > 1e-4 || this.clickTransientEnv > 1e-4) {
        const instFreq = this.clickBaseFreq + this.clickPitchSweep * this.clickPitchEnv;
        // Hollow wooden modal partials (1.0f + 1.58f + subtle 2.41f stick bite)
        const woodBody =
          Math.sin(this.clickPhase) +
          0.32 * Math.sin(this.clickOvertonePhase) * (0.35 + 0.65 * this.clickPitchEnv);

        // Xorshift micro-noise stick impact burst
        let x = this.clickNoiseSeed;
        x ^= x << 13;
        x ^= x >>> 17;
        x ^= x << 5;
        this.clickNoiseSeed = x;
        const stickBurst = ((x >>> 16) / 32768 - 1.0) * this.clickTransientEnv;

        const amp = woodBody * this.clickEnv + stickBurst;
        outL[i] += amp;
        outR[i] += amp;

        this.clickPhase += instFreq * twoPiOverSr;
        this.clickOvertonePhase += instFreq * 1.58 * twoPiOverSr;
        this.clickPitchEnv *= this.clickPitchDecay;
        this.clickEnv *= this.clickDecay;
        this.clickTransientEnv *= this.clickTransientDecay;
      }
    }
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    const outL = output[0];
    const outR = output[1] || output[0];
    const prevSamplePos = this.engine.getPositionSamples();
    this.engine.process(outL, outR, outL.length);

    if (this.engine.playing) {
      if (!this.engine.hasPrecomputedStems) {
        this.stemIsolator.processBlock(outL, outR, outL.length);
      }
      const currSamplePos = this.engine.getPositionSamples();
      this._mixClickIntoBlock(outL, outR, outL.length, prevSamplePos, currSamplePos);

      this.blocksSinceReport++;
      if (this.blocksSinceReport >= 8) {
        this.blocksSinceReport = 0;
        this.port.postMessage({
          type: 'position',
          samplePos: currSamplePos,
        });
      }
    }

    return true;
  }
}

registerProcessor('transcribe-worklet-processor', TranscribeWorkletProcessor);
