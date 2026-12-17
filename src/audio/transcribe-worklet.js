import { WsolaPitchEngine } from '../dsp/wsola-core.mjs';

class TranscribeWorkletProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.engine = new WsolaPitchEngine();
    this.blocksSinceReport = 0;

    this.engine.onEnded = () => {
      this.port.postMessage({
        type: 'ended',
        samplePos: this.engine.getPositionSamples(),
      });
    };

    this.engine.onLoopWrap = () => {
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
          this.port.postMessage({
            type: 'loaded',
            samplePos: 0,
            totalSamples: this.engine.totalSamples,
          });
          break;
        }
        case 'play':
          this.engine.setPlaying(true);
          this.port.postMessage({
            type: 'position',
            samplePos: this.engine.getPositionSamples(),
          });
          break;
        case 'pause':
          this.engine.setPlaying(false);
          this.port.postMessage({
            type: 'position',
            samplePos: this.engine.getPositionSamples(),
          });
          break;
        case 'seek':
          this.engine.seek(msg.samplePos);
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
      }
    };
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    const outL = output[0];
    const outR = output[1] || output[0];
    this.engine.process(outL, outR, outL.length);

    if (this.engine.playing) {
      this.blocksSinceReport++;
      if (this.blocksSinceReport >= 8) {
        this.blocksSinceReport = 0;
        this.port.postMessage({
          type: 'position',
          samplePos: this.engine.getPositionSamples(),
        });
      }
    }

    return true;
  }
}

registerProcessor('transcribe-worklet-processor', TranscribeWorkletProcessor);
