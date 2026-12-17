import test from 'node:test';
import assert from 'node:assert/strict';
import { WsolaPitchEngine } from '../src/dsp/wsola-core.mjs';

function makeSine(freq, durationSec, sampleRate = 44100) {
  const len = Math.floor(durationSec * sampleRate);
  const buf = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    buf[i] = 0.6 * Math.sin((2 * Math.PI * freq * i) / sampleRate);
  }
  return buf;
}

function estimateFreqZeroCrossings(samples, sampleRate, skipStart = 4096) {
  let crossings = 0;
  const end = samples.length - 1024;
  for (let i = skipStart + 1; i < end; i++) {
    if (samples[i - 1] <= 0 && samples[i] > 0) {
      crossings++;
    }
  }
  const dur = (end - skipStart) / sampleRate;
  return crossings / dur;
}

test('Bypass mode reproduces audio faithfully', () => {
  const sr = 44100;
  const src = makeSine(440, 0.5, sr);
  const engine = new WsolaPitchEngine();
  engine.loadBuffer(src, src, sr);
  engine.setPlaying(true);

  const outL = new Float32Array(128);
  const outR = new Float32Array(128);
  // Skip first 2 blocks (fade-in)
  engine.process(outL, outR);
  engine.process(outL, outR);
  engine.process(outL, outR);

  for (let i = 0; i < 128; i++) {
    assert.ok(Math.abs(outL[i] - src[256 + i]) < 1e-6);
  }
});

test('Tempo 0.5x doubles playback duration while preserving 440Hz pitch', () => {
  const sr = 44100;
  const src = makeSine(440, 1.0, sr);
  const engine = new WsolaPitchEngine();
  engine.loadBuffer(src, src, sr);
  engine.setTempo(0.5);
  engine.setPlaying(true);

  const rendered = [];
  const blockL = new Float32Array(128);
  const blockR = new Float32Array(128);
  let blocks = 0;
  while (engine.playing && blocks < 2000) {
    engine.process(blockL, blockR);
    rendered.push(...blockL);
    blocks++;
  }

  const output = new Float32Array(rendered);
  const outDuration = output.length / sr;
  assert.ok(outDuration > 1.85 && outDuration < 2.2, `Expected ~2.0s output, got ${outDuration.toFixed(3)}s`);

  const freq = estimateFreqZeroCrossings(output, sr);
  assert.ok(Math.abs(freq - 440) < 12, `Expected ~440Hz pitch, got ${freq.toFixed(1)}Hz`);
});

test('Transposition +12 semitones doubles pitch to 880Hz while preserving 1.0x duration', () => {
  const sr = 44100;
  const src = makeSine(440, 1.5, sr);
  const engine = new WsolaPitchEngine();
  engine.loadBuffer(src, src, sr);
  engine.setTransposition(12, 0);
  engine.setPlaying(true);

  const rendered = [];
  const blockL = new Float32Array(128);
  const blockR = new Float32Array(128);
  let blocks = 0;
  while (engine.playing && blocks < 2000) {
    engine.process(blockL, blockR);
    rendered.push(...blockL);
    blocks++;
  }

  const output = new Float32Array(rendered);
  const outDuration = output.length / sr;
  assert.ok(outDuration > 1.35 && outDuration < 1.65, `Expected ~1.5s output, got ${outDuration.toFixed(3)}s`);

  const freq = estimateFreqZeroCrossings(output, sr);
  assert.ok(Math.abs(freq - 880) < 20, `Expected ~880Hz pitch, got ${freq.toFixed(1)}Hz`);
});

test('Combined Tempo 0.75x and -5 semitones keeps accurate position advance and pitch', () => {
  const sr = 44100;
  const src = makeSine(440, 2.0, sr);
  const engine = new WsolaPitchEngine();
  engine.loadBuffer(src, src, sr);
  engine.setTempo(0.75);
  engine.setTransposition(-5, 0);
  engine.setPlaying(true);

  const rendered = [];
  const blockL = new Float32Array(128);
  const blockR = new Float32Array(128);
  // Render 1 second of output (44100 samples)
  for (let b = 0; b < Math.floor(44100 / 128); b++) {
    engine.process(blockL, blockR);
    rendered.push(...blockL);
  }

  const posSec = engine.getPositionSamples() / sr;
  assert.ok(Math.abs(posSec - 0.75) < 0.08, `Expected ~0.75s source position after 1s at 0.75x, got ${posSec.toFixed(3)}s`);

  const expectedFreq = 440 * Math.pow(2, -5 / 12);
  const freq = estimateFreqZeroCrossings(new Float32Array(rendered), sr);
  assert.ok(Math.abs(freq - expectedFreq) < 15, `Expected ~${expectedFreq.toFixed(1)}Hz, got ${freq.toFixed(1)}Hz`);
});

test('Looping stays within [loopStart, loopEnd) and triggers onLoopWrap', () => {
  const sr = 44100;
  const src = makeSine(330, 2.0, sr);
  const engine = new WsolaPitchEngine();
  engine.loadBuffer(src, src, sr);
  engine.setTempo(0.8);
  engine.setLoop(true, Math.floor(0.5 * sr), Math.floor(1.0 * sr));
  engine.seek(Math.floor(0.5 * sr));
  engine.setPlaying(true);

  let wraps = 0;
  engine.onLoopWrap = () => {
    wraps++;
  };

  const blockL = new Float32Array(128);
  const blockR = new Float32Array(128);
  // Render 2.0 seconds of audio at 0.8x -> 1.6s source advance across a 0.5s loop -> ~3 wraps
  for (let b = 0; b < Math.floor((2.0 * sr) / 128); b++) {
    engine.process(blockL, blockR);
    const pos = engine.getPositionSamples();
    assert.ok(pos >= 0.5 * sr - 1 && pos <= 1.0 * sr + 1, `Position ${pos} escaped loop`);
  }
  assert.ok(wraps >= 2, `Expected at least 2 loop wraps, got ${wraps}`);
});
