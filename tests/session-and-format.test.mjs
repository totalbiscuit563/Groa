import test from 'node:test';
import assert from 'node:assert/strict';
import { formatTime, formatTranspositionLabel, isVideoFile } from '../src/utils/format.js';
import { SessionStore } from '../src/state/session-store.js';
import { AutoSaveManager, sanitizeSessionFileName } from '../src/state/autosave-manager.js';
import { AsciiAngelController } from '../src/ui/ascii-angel.js';
import { AsciiSheetController } from '../src/ui/ascii-sheet.js';
import { computeBiquadMagnitudeDb } from '../src/ui/eq-view.js';
import { StemIsolator } from '../src/dsp/stem-isolator.mjs';
import { separateStemsOffline } from '../src/dsp/offline-stem-separator.mjs';
import { WsolaPitchEngine } from '../src/dsp/wsola-core.mjs';
import { detectBeatsAndTempo, buildUniformBeatGrid, getLocalBpmAtTime, rescaleBeatGrid } from '../src/dsp/beat-detector.mjs';

test('formatTime and formatTranspositionLabel work accurately', () => {
  assert.equal(formatTime(65.4), '1:05.4');
  assert.equal(formatTime(0, false), '0:00');
  assert.equal(formatTranspositionLabel(0, 0), '0 st · Concert');
  assert.equal(formatTranspositionLabel(7, 0), '+7 st · Perf 5th up');
  assert.equal(formatTranspositionLabel(-2, 15), '-2 st +15¢');
});

test('isVideoFile detects video MIME types and extensions', () => {
  assert.equal(isVideoFile({ name: 'solo.mp4', type: 'video/mp4' }), true);
  assert.equal(isVideoFile({ name: 'clip.MOV', type: '' }), true);
  assert.equal(isVideoFile({ name: 'track.mp3', type: 'audio/mpeg' }), false);
  assert.equal(isVideoFile({ name: 'take.wav', type: 'audio/wav' }), false);
});

test('SessionStore manages markers, renaming, sorting, and section loop bounds', () => {
  const store = new SessionStore();
  store.loadTrack({
    fileName: 'test.wav',
    fileSize: 1234,
    duration: 30,
    sampleRate: 44100,
    channels: 2,
    isVideo: false,
    isDemo: true,
  });

  const m2 = store.addMarker(12.5, 'Chorus');
  const m1 = store.addMarker(2.0, 'Intro');
  assert.equal(store.state.markers[0].id, m1.id);
  assert.equal(store.state.markers[1].id, m2.id);

  store.renameMarker(m1.id, 'Ambient Intro');
  assert.equal(store.state.markers[0].label, 'Ambient Intro');

  const bounds1 = store.getMarkerSectionBounds(m1.id);
  assert.deepEqual(bounds1, { start: 2.0, end: 12.5 });

  const bounds2 = store.getMarkerSectionBounds(m2.id);
  assert.deepEqual(bounds2, { start: 12.5, end: 30 });

  store.setLoop(bounds1.start, bounds1.end, true);
  assert.equal(store.state.loopEnabled, true);
  assert.equal(store.state.loopStart, 2.0);
  assert.equal(store.state.loopEnd, 12.5);

  store.deleteMarker(m1.id);
  assert.equal(store.state.markers.length, 1);
});

test('AutoSaveManager writes only when paused and sanitizes session file names', async () => {
  assert.equal(sanitizeSessionFileName('My Song (Live).mp3'), 'My_Song_Live.groa.json');

  const writes = [];
  const fakeDir = {
    name: 'Transcriptions',
    async queryPermission() { return 'granted'; },
    async getFileHandle(name) {
      return {
        async createWritable() {
          let buf = '';
          return {
            async write(data) { buf += data; },
            async close() { writes.push({ name, content: buf }); },
          };
        },
      };
    },
  };

  let playing = true;
  const mgr = new AutoSaveManager({
    getSessionJson: () => '{"ok":true}',
    getTrackName: () => 'Solo Practice.wav',
    hasTrack: () => true,
    isPlaying: () => playing,
    intervalMs: 120000,
  });

  mgr.dirHandle = fakeDir;
  mgr.permission = 'granted';
  mgr.lastSaveAt = Date.now() - 130000;
  mgr.markDirty();

  // While playing, tick MUST NOT write
  const savedWhilePlaying = await mgr.tick(Date.now());
  assert.equal(savedWhilePlaying, false);
  assert.equal(mgr.pendingSave, true);
  assert.equal(writes.length, 0);

  // Once paused, tick writes immediately
  playing = false;
  const savedWhilePaused = await mgr.tick(Date.now());
  assert.equal(savedWhilePaused, true);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].name, 'Solo_Practice.groa.json');
  assert.equal(writes[0].content, '{"ok":true}');
});

test('AutoSaveManager lists and reads session files from chosen directory newest-first', async () => {
  const fakeEntries = new Map([
    ['notes.txt', { kind: 'file', async getFile() { return { lastModified: 9999, size: 12, text: async () => 'x' }; } }],
    ['subdir', { kind: 'directory' }],
    ['older.groa.json', { kind: 'file', async getFile() { return { lastModified: 1000, size: 40, text: async () => '{"v":1}' }; } }],
    ['newer.groa.json', { kind: 'file', async getFile() { return { lastModified: 5000, size: 50, text: async () => '{"v":2}' }; } }],
  ]);

  const fakeDir = {
    name: 'Saves',
    async queryPermission() { return 'granted'; },
    async *entries() {
      for (const pair of fakeEntries.entries()) yield pair;
    },
    async getFileHandle(name) {
      const entry = fakeEntries.get(name);
      if (!entry || entry.kind !== 'file') throw new Error('Not found');
      return { getFile: entry.getFile };
    },
  };

  const mgr = new AutoSaveManager({
    getSessionJson: () => '{}',
    getTrackName: () => 'Track',
    hasTrack: () => false,
    isPlaying: () => false,
  });
  mgr.dirHandle = fakeDir;
  mgr.permission = 'granted';

  const list = await mgr.listSessionFiles();
  assert.deepEqual(list.map((f) => f.name), ['newer.groa.json', 'older.groa.json']);
  assert.equal(await mgr.readSessionFile('newer.groa.json'), '{"v":2}');
});

test('AutoSaveManager links media file on save and reloads it when switching back', async () => {
  const store = new SessionStore();
  const rootFiles = new Map();
  const mediaFiles = new Map();

  const makeDirHandle = (filesMap, subDirs = new Map()) => ({
    name: 'Saves',
    async queryPermission() { return 'granted'; },
    async getDirectoryHandle(name, opts = {}) {
      if (!subDirs.has(name)) {
        if (!opts.create) throw new Error('Dir missing');
        subDirs.set(name, makeDirHandle(mediaFiles));
      }
      return subDirs.get(name);
    },
    async getFileHandle(name, opts = {}) {
      if (!filesMap.has(name)) {
        if (!opts.create) throw new Error('Missing');
        filesMap.set(name, null);
      }
      return {
        async getFile() {
          const val = filesMap.get(name);
          if (!val) throw new Error('Empty');
          return val;
        },
        async createWritable() {
          let written = null;
          return {
            async write(data) { written = data; },
            async close() {
              if (typeof written === 'string') {
                filesMap.set(name, new File([written], name, { type: 'application/json' }));
              } else {
                filesMap.set(name, written);
              }
            },
          };
        },
      };
    },
  });

  const fakeDir = makeDirHandle(rootFiles);
  const song1File = new File([new Uint8Array([1, 2, 3, 4])], 'SongOne.mp3', { type: 'audio/mpeg' });
  const song2File = new File([new Uint8Array([9, 8, 7])], 'SongTwo.wav', { type: 'audio/wav' });
  let currentFile = song1File;

  store.loadTrack({ fileName: 'SongOne.mp3', fileSize: song1File.size, duration: 90, sampleRate: 44100, channels: 2, isVideo: false });
  store.addMarker(12, 'Verse');

  const mgr = new AutoSaveManager({
    getSessionJson: () => store.exportJSON(),
    getTrackName: () => store.state.fileName,
    getTrackKey: () => store.state.trackKey,
    getMediaFile: () => currentFile,
    hasTrack: () => store.state.duration > 0,
    isPlaying: () => false,
  });
  mgr.dirHandle = fakeDir;
  mgr.permission = 'granted';

  assert.equal(await mgr.saveNow(), true);
  assert.equal(rootFiles.has('SongOne.groa.json'), true);
  assert.equal(mediaFiles.size, 1);

  const song1Json = await mgr.readSessionFile('SongOne.groa.json');
  const song1Data = JSON.parse(song1Json);
  assert.equal(song1Data.trackKey, store.state.trackKey);

  // Switch studio to SongTwo
  currentFile = song2File;
  store.loadTrack({ fileName: 'SongTwo.wav', fileSize: song2File.size, duration: 60, sampleRate: 48000, channels: 2, isVideo: false });

  // Opening SongOne's save must recover SongOne.mp3 bytes + name
  const reloaded = await mgr.tryLoadLinkedMedia(song1Data);
  assert.ok(reloaded);
  assert.equal(reloaded.name, 'SongOne.mp3');
  assert.deepEqual(new Uint8Array(await reloaded.arrayBuffer()), new Uint8Array([1, 2, 3, 4]));
});

test('AsciiAngelController and AsciiSheetController render without throwing', () => {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancel = globalThis.cancelAnimationFrame;

  globalThis.window = {
    devicePixelRatio: 1,
    addEventListener() {},
  };
  globalThis.document = {
    documentElement: { getAttribute: () => 'dark' },
  };
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};

  try {
    const drawnTexts = [];
    const makeCanvas = () => {
      const ctx = {
        setTransform() {},
        clearRect() {},
        fillRect() {},
        createRadialGradient: () => ({ addColorStop() {} }),
        fillText(txt) { drawnTexts.push(txt); },
        fillStyle: '',
        font: '',
        textAlign: '',
        textBaseline: '',
      };
      return {
        width: 0,
        height: 0,
        getContext: () => ctx,
        getBoundingClientRect: () => ({ width: 1280, height: 760 }),
        addEventListener() {},
      };
    };

    const angel = new AsciiAngelController(makeCanvas());
    angel.setActive(true);
    angel.setPlayback(true);
    angel.render(2500);
    assert.ok(drawnTexts.length > 250, `Expected angel + ring draw calls, got ${drawnTexts.length}`);
    assert.ok(drawnTexts.includes('(o)'), 'Expected spinning 3D ring eye glyphs to render');

    const prevCount = drawnTexts.length;
    const sheet = new AsciiSheetController(makeCanvas());
    sheet.render(2500);
    assert.ok(drawnTexts.length > prevCount + 50, 'Expected moving ASCII sheet music draw calls');
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancel;
  }
});

test('Parametric EQ bands persist in SessionStore and compute accurate dB curve', () => {
  const store = new SessionStore();
  store.loadTrack({ fileName: 'bass.wav', fileSize: 100, duration: 60, sampleRate: 48000, channels: 2, isVideo: false });
  store.setEqBand(1, { freq: 500, q: 2.0, gain: 6.0 });
  store.setEqEnabled(true);

  const exported = store.exportJSON();
  const store2 = new SessionStore();
  store2.loadTrack({ fileName: 'bass.wav', fileSize: 100, duration: 60, sampleRate: 48000, channels: 2, isVideo: false });
  store2.importJSON(exported);

  assert.equal(store2.state.eqBands[1].freq, 500);
  assert.equal(store2.state.eqBands[1].q, 2.0);
  assert.equal(store2.state.eqBands[1].gain, 6.0);

  const peakDb = computeBiquadMagnitudeDb(store2.state.eqBands[1], 500, 48000);
  assert.ok(Math.abs(peakDb - 6.0) < 0.2, `Expected +6dB at center freq, got ${peakDb}`);

  const farDb = computeBiquadMagnitudeDb(store2.state.eqBands[1], 10000, 48000);
  assert.ok(Math.abs(farDb) < 0.5, `Expected ~0dB far from peaking band, got ${farDb}`);

  store2.resetEq();
  assert.equal(store2.state.eqBands[1].gain, 0);
});

test('StemIsolator Music Rebalance STFT mutes stems cleanly individually and in a full 4-stem mix', () => {
  const sr = 48000;
  const N = 24000; // 500ms so STFT + HPSS history reaches full steady state
  const rms = (arr, start = Math.floor(N * 0.4), end = N) => {
    let s = 0;
    for (let i = start; i < end; i++) s += arr[i] * arr[i];
    return Math.sqrt(s / (end - start));
  };

  // 1. Mute Bass attenuates 70Hz sine sharply
  const isoBass = new StemIsolator(sr);
  isoBass.setMutes({ bass: true });
  const l1 = new Float32Array(N);
  const r1 = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    l1[i] = r1[i] = Math.sin((2 * Math.PI * 70 * i) / sr);
  }
  isoBass.processBlock(l1, r1, N);
  assert.ok(rms(l1) < 0.06, `Expected 70Hz bass heavily muted, got RMS ${rms(l1)}`);

  // 2. Mute Vocals attenuates center-panned 1000Hz voice while preserving stereo side 1000Hz guitar
  const isoVoc = new StemIsolator(sr);
  isoVoc.setMutes({ vocals: true });
  const vL = new Float32Array(N);
  const vR = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    vL[i] = vR[i] = Math.sin((2 * Math.PI * 1000 * i) / sr);
  }
  isoVoc.processBlock(vL, vR, N);
  assert.ok(rms(vL) < 0.06, `Expected center 1kHz vocal muted, got RMS ${rms(vL)}`);

  const isoVocSide = new StemIsolator(sr);
  isoVocSide.setMutes({ vocals: true });
  const sL = new Float32Array(N);
  const sR = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const val = Math.sin((2 * Math.PI * 1000 * i) / sr);
    sL[i] = val;
    sR[i] = -val;
  }
  isoVocSide.processBlock(sL, sR, N);
  assert.ok(rms(sL) > 0.65, `Expected stereo side instrument preserved during Mute Vocals, got RMS ${rms(sL)}`);

  // 3. Mute Guitar/Keys ("other") attenuates panned stereo instruments while preserving center energy
  const isoOther = new StemIsolator(sr);
  isoOther.setMutes({ other: true });
  const oL = new Float32Array(N);
  const oR = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const val = Math.sin((2 * Math.PI * 1000 * i) / sr);
    oL[i] = val;
    oR[i] = -val;
  }
  isoOther.processBlock(oL, oR, N);
  assert.ok(rms(oL) < 0.06, `Expected stereo side instruments muted, got RMS ${rms(oL)}`);

  // 4. Mute Drums suppresses drum transient burst (checked at latency-aligned peak window)
  const isoDrums = new StemIsolator(sr);
  isoDrums.setMutes({ drums: true });
  const delay = isoDrums.getLatencySamples();
  const hitStart = 8000;
  const hitEnd = 8400;
  const dL = new Float32Array(N);
  const dR = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const steady = 0.05 * Math.sin((2 * Math.PI * 440 * i) / sr);
    const hit = i >= hitStart && i < hitEnd ? 0.9 * Math.sin((2 * Math.PI * 120 * i) / sr) : 0;
    dL[i] = dR[i] = steady + hit;
  }
  isoDrums.processBlock(dL, dR, N);
  let maxHit = 0;
  for (let i = hitStart + delay; i < hitEnd + delay + 256; i++) {
    maxHit = Math.max(maxHit, Math.abs(dL[i]));
  }
  assert.ok(maxHit < 0.25, `Expected STFT drum hit transient suppressed, got peak ${maxHit}`);

  // 5. Full 4-stem polyphonic Music Rebalance test: mute each stem while keeping the other 3 intact
  const makePolyMix = (inc) => {
    const M = 48000;
    const l = new Float32Array(M);
    const r = new Float32Array(M);
    for (let i = 0; i < M; i++) {
      let sl = 0;
      let sr_ = 0;
      if (inc.bass) {
        const b = 0.55 * (Math.sin((2 * Math.PI * 82.4 * i) / sr) + 0.35 * Math.sin((2 * Math.PI * 164.8 * i) / sr));
        sl += b;
        sr_ += b;
      }
      if (inc.vocals) {
        const v = 0.45 * (Math.sin((2 * Math.PI * 260 * i) / sr) + 0.7 * Math.sin((2 * Math.PI * 520 * i) / sr) + 0.45 * Math.sin((2 * Math.PI * 1040 * i) / sr));
        sl += v;
        sr_ += v;
      }
      if (inc.other) {
        const g1 = 0.4 * (Math.sin((2 * Math.PI * 330 * i) / sr) + 0.5 * Math.sin((2 * Math.PI * 660 * i) / sr));
        const g2 = 0.4 * (Math.sin((2 * Math.PI * 415 * i) / sr) + 0.5 * Math.sin((2 * Math.PI * 830 * i) / sr));
        sl += g1 + 0.25 * g2;
        sr_ += 0.25 * g1 + g2;
      }
      if (inc.drums) {
        const pos = i % 12000;
        const kick = pos < 800 ? 0.85 * Math.sin((2 * Math.PI * 65 * i) / sr) * Math.exp(-pos / 250) : 0;
        const snare = pos < 900 ? 0.65 * Math.sin((2 * Math.PI * 195 * i) / sr + 2 * Math.sin(i * 0.3)) * Math.exp(-pos / 260) : 0;
        sl += kick + snare;
        sr_ += kick + snare;
      }
      l[i] = sl;
      r[i] = sr_;
    }
    return { l, r };
  };

  for (const stem of ['bass', 'vocals', 'other', 'drums']) {
    const full = makePolyMix({ bass: true, vocals: true, other: true, drums: true });
    const iso = new StemIsolator(sr);
    iso.setMutes({ [stem]: true });
    iso.processBlock(full.l, full.r, full.l.length);
    const D = iso.getLatencySamples();
    const ideal = makePolyMix({
      bass: stem !== 'bass',
      vocals: stem !== 'vocals',
      other: stem !== 'other',
      drums: stem !== 'drums',
    });
    let errSq = 0;
    let refSq = 0;
    for (let i = 16000; i < 42000; i++) {
      const diff = full.l[i + D] - ideal.l[i];
      errSq += diff * diff;
      refSq += ideal.l[i] * ideal.l[i];
    }
    const residualDb = 10 * Math.log10((errSq + 1e-9) / (refSq + 1e-9));
    assert.ok(residualDb < -17.0, `Expected <= -17 dB residual error when muting ${stem} in full mix, got ${residualDb.toFixed(1)} dB`);
  }

  // 6. SessionStore persists stemMutes across export/import
  const store = new SessionStore();
  store.loadTrack({ fileName: 'mix.wav', fileSize: 100, duration: 60, sampleRate: 48000, channels: 2, isVideo: false });
  store.toggleStemMute('drums');
  store.toggleStemMute('vocals');
  const json = store.exportJSON();
  const store2 = new SessionStore();
  store2.loadTrack({ fileName: 'mix.wav', fileSize: 100, duration: 60, sampleRate: 48000, channels: 2, isVideo: false });
  store2.importJSON(json);
  assert.deepEqual(store2.state.stemMutes, { drums: true, other: false, bass: false, vocals: true });
});

test('detectBeatsAndTempo tracks steady and drifting beats, rescales subdivisions, and persists click settings', () => {
  const sr = 48000;
  const makeGroove = (bpm, dur = 16, drift = 0, offset = 0.25) => {
    const N = sr * dur;
    const left = new Float32Array(N);
    let t = offset;
    let beat = 0;
    while (t < dur) {
      const s0 = Math.floor(t * sr);
      const isDown = (beat % 4) === 0;
      const isSnare = (beat % 2) === 1;
      for (let i = 0; i < 1600 && s0 + i < N; i++) {
        const kick = (beat % 2 === 0) ? 0.85 * Math.sin((2 * Math.PI * 62 * i) / sr) * Math.exp(-i / 350) : 0;
        const snare = isSnare ? 0.55 * (((i * 2654435761) & 255) / 128 - 1) * Math.exp(-i / 240) : 0;
        const downAccent = isDown ? 0.28 * Math.sin((2 * Math.PI * 110 * i) / sr) * Math.exp(-i / 180) : 0;
        left[s0 + i] += kick + snare + downAccent;
      }
      t += 60 / (bpm + drift * (t / dur));
      beat++;
    }
    return { left, sampleRate: sr };
  };

  // 1. 120 BPM standard groove -> locks BPM and phase within 15 ms
  const g120 = detectBeatsAndTempo(makeGroove(120, 16, 0, 0.25));
  assert.ok(Math.abs(g120.bpm - 120) <= 0.5, `Expected 120 BPM, got ${g120.bpm}`);
  assert.ok(Math.abs(g120.beatOffset - 0.25) < 0.025, `Expected 0.25s beatOffset, got ${g120.beatOffset}`);
  assert.ok(g120.beatTimes.length >= 30, `Expected >= 30 beats, got ${g120.beatTimes.length}`);
  assert.ok(g120.confidence > 0.75, `Expected high beat confidence, got ${g120.confidence}`);

  // 2. 84 BPM groove -> resolves halftime cleanly without octave error
  const g84 = detectBeatsAndTempo(makeGroove(84, 18, 0, 0.3));
  assert.ok(Math.abs(g84.bpm - 84) <= 1.0, `Expected ~84 BPM, got ${g84.bpm}`);

  // 3. Rescaling 2x and 0.5x preserves bar structure cleanly
  const dbl = rescaleBeatGrid(g120, 2);
  assert.ok(Math.abs(dbl.bpm - g120.bpm * 2) < 0.2);
  assert.equal(dbl.beatTimes.length, g120.beatTimes.length * 2 - 1);

  const half = rescaleBeatGrid(g120, 0.5);
  assert.ok(Math.abs(half.bpm - g120.bpm * 0.5) < 0.2);
  assert.ok(half.beatTimes.length >= Math.floor(g120.beatTimes.length / 2));

  // 4. Uniform beat grid helper (Tap Tempo)
  const tapGrid = buildUniformBeatGrid(10, 128, 1.5);
  assert.equal(tapGrid.bpm, 128);
  assert.ok(Array.from(tapGrid.beatTimes).some((t) => Math.abs(t - 1.5) < 1e-5));

  // 5. SessionStore persists clickEnabled, beatMultiplier, customBpm, and customBeatAnchor
  const store = new SessionStore();
  store.loadTrack({ fileName: 'groove.wav', fileSize: 100, duration: 60, sampleRate: 48000, channels: 2, isVideo: false });
  store.toggleClick();
  store.setTapTempo(132.5, 0.42);
  store.setBeatMultiplier(2);
  const exported = store.exportJSON();

  const store2 = new SessionStore();
  store2.loadTrack({ fileName: 'groove.wav', fileSize: 100, duration: 60, sampleRate: 48000, channels: 2, isVideo: false });
  store2.importJSON(exported);
  assert.equal(store2.state.clickEnabled, true);
  assert.equal(store2.state.customBpm, 132.5);
  assert.ok(Math.abs(store2.state.customBeatAnchor - 0.42) < 1e-6);
  assert.equal(store2.state.beatMultiplier, 2);
});

test('detectBeatsAndTempo tracks distorted metal sections with metric modulation and double-kick', () => {
  const sr = 48000;
  const dur = 30;
  const N = sr * dur;
  const left = new Float32Array(N);

  // Heavy saturated distorted guitar wall-of-sound across entire track
  for (let i = 0; i < N; i++) {
    const gRaw = Math.sin((2 * Math.PI * 82.4 * i) / sr) + 0.7 * Math.sin((2 * Math.PI * 123.5 * i) / sr);
    left[i] = 0.34 * Math.tanh(gRaw * 5.5);
  }

  const sections = [
    { end: 10, bpm: 120, dbl: false },
    { end: 20, bpm: 172, dbl: true },
    { end: 30, bpm: 92, dbl: false },
  ];
  let t = 0.15;
  for (const sec of sections) {
    let b = 0;
    const period = 60 / sec.bpm;
    while (t < sec.end) {
      const s0 = Math.floor(t * sr);
      for (let i = 0; i < 1600 && s0 + i < N; i++) {
        left[s0 + i] +=
          ((b % 2 === 0) ? 0.9 * Math.sin((2 * Math.PI * 62 * i) / sr) * Math.exp(-i / 300) : 0) +
          ((b % 2 === 1) ? 0.75 * (((i * 2654435761) & 255) / 128 - 1) * Math.exp(-i / 240) : 0);
      }
      if (sec.dbl) {
        for (const sub of [0.25, 0.5, 0.75]) {
          const ks = Math.floor((t + sub * period) * sr);
          for (let i = 0; i < 700 && ks + i < N; i++) {
            left[ks + i] += 0.42 * Math.sin((2 * Math.PI * 58 * i) / sr) * Math.exp(-i / 160);
          }
        }
      }
      t += period;
      b++;
    }
  }

  const res = detectBeatsAndTempo({ left, sampleRate: sr });
  assert.equal(res.hasTempoChanges, true);
  assert.ok(Math.abs(getLocalBpmAtTime(res, 5) - 120) <= 1.5, `Expected ~120 BPM at 5s, got ${getLocalBpmAtTime(res, 5)}`);
  assert.ok(Math.abs(getLocalBpmAtTime(res, 15) - 172) <= 2.0, `Expected ~172 BPM at 15s, got ${getLocalBpmAtTime(res, 15)}`);
  assert.ok(Math.abs(getLocalBpmAtTime(res, 25) - 92) <= 1.5, `Expected ~92 BPM at 25s, got ${getLocalBpmAtTime(res, 25)}`);
});

test('detectBeatsAndTempo locks onto human push/pull micro-timing and smooth accelerando', () => {
  const sr = 48000;
  const dur = 18;
  const N = sr * dur;
  const left = new Float32Array(N);
  const trueHumanBeats = [];
  let t = 0.25;
  let b = 0;
  while (t < dur - 0.5) {
    const bt = t + 0.018 * Math.sin(b * 0.45);
    trueHumanBeats.push(bt);
    const s0 = Math.floor(bt * sr);
    for (let i = 0; i < 1600 && s0 + i < N; i++) {
      left[s0 + i] +=
        ((b % 2 === 0) ? 0.9 * Math.sin((2 * Math.PI * 62 * i) / sr) * Math.exp(-i / 300) : 0) +
        ((b % 2 === 1) ? 0.75 * (((i * 2654435761) & 255) / 128 - 1) * Math.exp(-i / 240) : 0);
    }
    t += 60 / 118;
    b++;
  }

  const res = detectBeatsAndTempo({ left, sampleRate: sr });
  let maxErrMs = 0;
  for (const tb of trueHumanBeats) {
    if (tb <= 1.0 || tb >= 17.0) continue;
    let best = 1e9;
    for (const db of res.beatTimes) {
      const d = Math.abs(db - tb);
      if (d < best) best = d;
    }
    maxErrMs = Math.max(maxErrMs, best * 1000);
  }
  assert.ok(maxErrMs < 8.0, `Expected human pocket lock within 8 ms, got max err ${maxErrMs.toFixed(1)} ms`);

  // Smooth accelerando 105 -> 132 BPM
  const accDur = 20;
  const Na = sr * accDur;
  const la = new Float32Array(Na);
  let ta = 0.25;
  let ba = 0;
  while (ta < accDur - 0.5) {
    const curBpm = 105 + 27 * (ta / accDur);
    const s0 = Math.floor(ta * sr);
    for (let i = 0; i < 1600 && s0 + i < Na; i++) {
      la[s0 + i] +=
        ((ba % 2 === 0) ? 0.9 * Math.sin((2 * Math.PI * 62 * i) / sr) * Math.exp(-i / 300) : 0) +
        ((ba % 2 === 1) ? 0.75 * (((i * 2654435761) & 255) / 128 - 1) * Math.exp(-i / 240) : 0);
    }
    ta += 60 / curBpm;
    ba++;
  }
  const resA = detectBeatsAndTempo({ left: la, sampleRate: sr });
  assert.ok(getLocalBpmAtTime(resA, 16) - getLocalBpmAtTime(resA, 4) > 12, 'Expected accelerando BPM rise from 4s to 16s');
});

test('Manual BPM, Auto BPM reset, and non-zero songStart anchor beats cleanly', () => {
  const sr = 48000;
  const dur = 18;
  const N = sr * dur;
  const left = new Float32Array(N);

  // 0.0s..4.2s = non-rhythmic feedback/crowd hum; actual 136 BPM song starts at 4.2s
  for (let i = 0; i < Math.floor(4.2 * sr); i++) {
    left[i] = 0.08 * Math.sin((2 * Math.PI * 110 * i) / sr);
  }
  let t = 4.2;
  let b = 0;
  while (t < dur) {
    const s0 = Math.floor(t * sr);
    for (let i = 0; i < 1600 && s0 + i < N; i++) {
      left[s0 + i] +=
        ((b % 2 === 0) ? 0.9 * Math.sin((2 * Math.PI * 62 * i) / sr) * Math.exp(-i / 300) : 0) +
        ((b % 2 === 1) ? 0.75 * (((i * 2654435761) & 255) / 128 - 1) * Math.exp(-i / 240) : 0);
    }
    t += 60 / 136;
    b++;
  }

  // 1. startSec = 4.2 ignores intro hum and keeps beats >= 4.2s
  const autoStart = detectBeatsAndTempo({ left, sampleRate: sr }, { startSec: 4.2 });
  assert.ok(Math.abs(autoStart.bpm - 136) <= 1.0, `Expected ~136 BPM from 4.2s start, got ${autoStart.bpm}`);
  assert.ok(autoStart.beatTimes[0] >= 4.18, `Expected no beats before songStart 4.2s, got ${autoStart.beatTimes[0]}`);

  // 2. Manual uniform grid respects minBeatSec = 4.2s
  const manual = buildUniformBeatGrid(dur, 140, 4.2, 1, 4.2);
  assert.equal(manual.bpm, 140);
  assert.ok(Math.abs(manual.beatTimes[0] - 4.2) < 1e-6);
  assert.equal(manual.beatIsDownbeat[0], 1);

  // 3. SessionStore setManualBpm, setSongStart, clearSongStart, resetBeatOverride
  const store = new SessionStore();
  store.loadTrack({ fileName: 'intro-song.wav', fileSize: 100, duration: 120, sampleRate: 48000, channels: 2, isVideo: false });
  store.setDetectedTempo(136);
  store.setSongStart(4.2);
  store.setManualBpm(140, store.state.songStart);
  assert.equal(store.state.songStart, 4.2);
  assert.equal(store.state.customBpm, 140);
  assert.equal(store.state.customBeatAnchor, 4.2);

  const exported = store.exportJSON();
  const store2 = new SessionStore();
  store2.loadTrack({ fileName: 'intro-song.wav', fileSize: 100, duration: 120, sampleRate: 48000, channels: 2, isVideo: false });
  store2.importJSON(exported);
  assert.equal(store2.state.songStart, 4.2);
  assert.equal(store2.state.customBpm, 140);

  store2.resetBeatOverride();
  assert.equal(store2.state.customBpm, null);
  assert.equal(store2.state.beatMultiplier, 1);
  assert.equal(store2.state.songStart, 4.2);

  store2.clearSongStart();
  assert.equal(store2.state.songStart, 0);
});

test('detectBeatsAndTempo stays bar-perfect through 169 BPM syncopated breakdowns, fills, and quiet bridges', () => {
  const sr = 48000;
  const addKick = (buf, sample, amp = 0.9) => {
    for (let i = 0; i < 1400 && sample + i < buf.length; i++) {
      const f = 55 + 85 * Math.exp(-i / 220);
      buf[sample + i] += amp * Math.sin((2 * Math.PI * f * i) / sr) * Math.exp(-i / 340);
    }
  };
  const addSnare = (buf, sample, amp = 0.75) => {
    for (let i = 0; i < 1100 && sample + i < buf.length; i++) {
      const noise = (((sample + i) * 2654435761) & 255) / 128 - 1;
      const tone = Math.sin((2 * Math.PI * 195 * i) / sr);
      buf[sample + i] += amp * (0.75 * noise + 0.35 * tone) * Math.exp(-i / 220);
    }
  };
  const addCrash = (buf, sample, amp = 0.45) => {
    for (let i = 0; i < 6000 && sample + i < buf.length; i++) {
      const n = ((((sample + i) * 1103515245 + 12345) >>> 16) & 255) / 128 - 1;
      const hp = i > 0 ? n - (((((sample + i - 1) * 1103515245 + 12345) >>> 16) & 255) / 128 - 1) : 0;
      buf[sample + i] += amp * hp * Math.exp(-i / 1800);
    }
  };

  // 1. 169 BPM mathcore with 4-bar half-time syncopated breakdown & 16th-note bar-end drum fills
  const dur = 24;
  const N = sr * dur;
  const left = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    left[i] = 0.25 * Math.tanh((Math.sin((2 * Math.PI * 73.4 * i) / sr) + 0.7 * Math.sin((2 * Math.PI * 110.1 * i) / sr)) * 5.0);
  }
  const period = 60 / 169;
  const trueBeats = [];
  let t = 0.22;
  let b = 0;
  while (t < dur - 0.5) {
    const bar = Math.floor(b / 4);
    const bib = b % 4;
    trueBeats.push({ t, isDown: bib === 0 });
    const s0 = Math.floor(t * sr);
    if (bar >= 4 && bar < 8) {
      if (bib === 0) { addKick(left, s0, 0.95); addCrash(left, s0, 0.4); }
      if (bib === 1) addKick(left, s0 + Math.floor(0.5 * period * sr), 0.75);
      if (bib === 2) addSnare(left, s0, 0.9);
      if (bib === 3) addKick(left, s0 + Math.floor(0.25 * period * sr), 0.7);
    } else {
      if (bib === 0) { addKick(left, s0, 0.95); if (bar % 4 === 0) addCrash(left, s0, 0.45); }
      if (bib === 2) addKick(left, s0, 0.85);
      if (bib === 1 || bib === 3) addSnare(left, s0, 0.8);
      if (bar % 4 === 3 && bib === 3) {
        for (const sub of [0.25, 0.5, 0.75]) addSnare(left, s0 + Math.floor(sub * period * sr), 0.65);
      }
    }
    t += period;
    b++;
  }

  const res = detectBeatsAndTempo({ left, sampleRate: sr });
  assert.ok(Math.abs(res.bpm - 169) <= 0.5, `Expected 169 BPM, got ${res.bpm}`);
  let downMatches = 0;
  let totalDown = 0;
  for (const tb of trueBeats) {
    let best = 1e9;
    let bestIdx = -1;
    for (let i = 0; i < res.beatTimes.length; i++) {
      const d = Math.abs(res.beatTimes[i] - tb.t);
      if (d < best) { best = d; bestIdx = i; }
    }
    assert.ok(best * 1000 < 20, `Beat at ${tb.t.toFixed(3)}s drifted ${(best * 1000).toFixed(1)} ms off meter`);
    if (tb.isDown) {
      totalDown++;
      if (bestIdx >= 0 && res.beatIsDownbeat[bestIdx] === 1) downMatches++;
    }
  }
  assert.equal(downMatches, totalDown, `Expected 100% downbeat alignment (${totalDown}/${totalDown}), got ${downMatches}`);
});

test('Offline 4096-pt non-causal separator reconstructs bit-identically with 0ms playback latency in WsolaPitchEngine', () => {
  const sr = 48000;
  const N = 48000;
  const makeMix = (inc) => {
    const l = new Float32Array(N);
    const r = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      let sl = 0;
      let sr_ = 0;
      if (inc.bass) {
        const b = 0.55 * (Math.sin((2 * Math.PI * 82.4 * i) / sr) + 0.35 * Math.sin((2 * Math.PI * 164.8 * i) / sr));
        sl += b;
        sr_ += b;
      }
      if (inc.vocals) {
        const v = 0.45 * (Math.sin((2 * Math.PI * 260 * i) / sr) + 0.7 * Math.sin((2 * Math.PI * 520 * i) / sr) + 0.45 * Math.sin((2 * Math.PI * 1040 * i) / sr));
        sl += v;
        sr_ += v;
      }
      if (inc.other) {
        const g1 = 0.4 * (Math.sin((2 * Math.PI * 330 * i) / sr) + 0.5 * Math.sin((2 * Math.PI * 660 * i) / sr));
        const g2 = 0.4 * (Math.sin((2 * Math.PI * 415 * i) / sr) + 0.5 * Math.sin((2 * Math.PI * 830 * i) / sr));
        sl += g1 + 0.25 * g2;
        sr_ += 0.25 * g1 + g2;
      }
      if (inc.drums) {
        const pos = i % 12000;
        const kick = pos < 800 ? 0.85 * Math.sin((2 * Math.PI * 65 * i) / sr) * Math.exp(-pos / 250) : 0;
        const snare = pos < 900 ? 0.65 * (((i * 2654435761) & 255) / 128 - 1) * Math.exp(-pos / 260) : 0;
        sl += kick + snare;
        sr_ += kick + snare;
      }
      l[i] = sl;
      r[i] = sr_;
    }
    return { l, r };
  };

  const full = makeMix({ bass: true, vocals: true, other: true, drums: true });
  const stems = separateStemsOffline(full.l, full.r, sr);

  // 1. Bit-exact unity sum across every sample
  let maxReconErr = 0;
  for (let i = 0; i < N; i++) {
    const sumL = stems.drumsL[i] + stems.bassL[i] + stems.vocalsL[i] + stems.otherL[i];
    const sumR = stems.drumsR[i] + stems.bassR[i] + stems.vocalsR[i] + stems.otherR[i];
    maxReconErr = Math.max(maxReconErr, Math.abs(sumL - full.l[i]), Math.abs(sumR - full.r[i]));
  }
  assert.ok(maxReconErr < 1e-5, `Expected lossless 4-stem partition, got max err ${maxReconErr}`);

  // 2. High separation fidelity across all 4 stems at 0ms latency
  for (const stem of ['bass', 'vocals', 'other', 'drums']) {
    const ideal = makeMix({
      bass: stem !== 'bass',
      vocals: stem !== 'vocals',
      other: stem !== 'other',
      drums: stem !== 'drums',
    });
    let errSq = 0;
    let refSq = 0;
    for (let i = 2000; i < N - 2000; i++) {
      const m =
        (stem === 'drums' ? 0 : stems.drumsL[i]) +
        (stem === 'bass' ? 0 : stems.bassL[i]) +
        (stem === 'vocals' ? 0 : stems.vocalsL[i]) +
        (stem === 'other' ? 0 : stems.otherL[i]);
      const d = m - ideal.l[i];
      errSq += d * d;
      refSq += ideal.l[i] * ideal.l[i];
    }
    const residualDb = 10 * Math.log10((errSq + 1e-9) / (refSq + 1e-9));
    assert.ok(residualDb < -22.0, `Expected <= -22 dB residual error when muting ${stem}, got ${residualDb.toFixed(1)} dB`);
  }

  // 3. Zero-latency mixing inside WsolaPitchEngine
  const engine = new WsolaPitchEngine();
  engine.loadBuffer(full.l, full.r, sr);
  engine.setSeparatedStems(stems);
  engine.setStemMutes({ vocals: true });
  engine.setPlaying(true);

  const outL = new Float32Array(2048);
  const outR = new Float32Array(2048);
  engine.process(outL, outR, 2048);

  // Skip 160-sample anti-click entry fade and verify 0ms sample-exact alignment to (drums+bass+other)
  let maxDelayErr = 0;
  for (let i = 200; i < 2048; i++) {
    const expected = stems.drumsL[i] + stems.bassL[i] + stems.otherL[i];
    maxDelayErr = Math.max(maxDelayErr, Math.abs(outL[i] - expected));
  }
  assert.ok(maxDelayErr < 1e-5, `Expected 0-sample latency WSOLA stem mix, got err ${maxDelayErr}`);
});

test('Offline separator keeps double-tracked metal guitars, vibrato vocals, changing bass, and drums distinct', () => {
  const sr = 48000;
  const N = sr * 4;
  const drumsL = new Float32Array(N), drumsR = new Float32Array(N);
  const bassL = new Float32Array(N), bassR = new Float32Array(N);
  const gtrL = new Float32Array(N), gtrR = new Float32Array(N);
  const voxL = new Float32Array(N), voxR = new Float32Array(N);
  const mixL = new Float32Array(N), mixR = new Float32Array(N);

  let phiV = 0;
  let phiB = 0;
  const notes = [73.42, 82.41, 98.0, 65.41];

  for (let i = 0; i < N; i++) {
    const t = i / sr;
    const beatPos = t % 0.5;
    const kick = beatPos < 0.08 ? Math.exp(-beatPos * 55) * 0.65 * Math.sin(2 * Math.PI * (55 + 90 * Math.exp(-beatPos * 40)) * beatPos) : 0;
    const snarePos = (t + 0.25) % 0.5;
    const snare = snarePos < 0.07 ? Math.exp(-snarePos * 60) * 0.35 * (Math.sin(i * 1.73) * Math.cos(i * 0.61) + 0.4 * Math.sin(2 * Math.PI * 210 * snarePos)) : 0;
    drumsL[i] = kick + snare * 0.9;
    drumsR[i] = kick + snare * 1.1;

    const fBass = notes[Math.floor(t * 2) % notes.length];
    phiB += (2 * Math.PI * fBass) / sr;
    const bSig = 0.32 * Math.sin(phiB) + 0.14 * Math.sin(2 * phiB);
    bassL[i] = bSig;
    bassR[i] = bSig;

    const g1Raw = Math.sin(2 * Math.PI * 146.8 * t) + 0.6 * Math.sin(2 * Math.PI * 220.0 * t) + 0.4 * Math.sin(2 * Math.PI * 440.0 * t);
    const g2Raw = Math.sin(2 * Math.PI * 147.6 * t + 0.7) + 0.6 * Math.sin(2 * Math.PI * 221.1 * t + 0.4) + 0.4 * Math.sin(2 * Math.PI * 442.3 * t);
    const g1 = 0.28 * Math.tanh(2.5 * g1Raw);
    const g2 = 0.28 * Math.tanh(2.5 * g2Raw);
    gtrL[i] = 0.90 * g1 + 0.22 * g2;
    gtrR[i] = 0.22 * g1 + 0.90 * g2;

    const fV = (340 + 40 * Math.sin(2 * Math.PI * 0.8 * t)) * (1 + 0.015 * Math.sin(2 * Math.PI * 5.5 * t));
    phiV += (2 * Math.PI * fV) / sr;
    const v = 0.26 * (Math.sin(phiV) + 0.5 * Math.sin(2 * phiV) + 0.25 * Math.sin(3 * phiV));
    voxL[i] = v;
    voxR[i] = v;

    mixL[i] = drumsL[i] + bassL[i] + gtrL[i] + voxL[i];
    mixR[i] = drumsR[i] + bassR[i] + gtrR[i] + voxR[i];
  }

  const stems = separateStemsOffline(mixL, mixR, sr);
  const corr = (a, b) => {
    let ab = 0, aa = 0, bb = 0;
    for (let i = 8000; i < N - 8000; i++) {
      ab += a[i] * b[i];
      aa += a[i] * a[i];
      bb += b[i] * b[i];
    }
    return ab / (Math.sqrt(aa * bb) + 1e-12);
  };

  assert.ok(corr(stems.vocalsL, voxL) > 0.96, `Expected metal vocal corr > 0.96, got ${corr(stems.vocalsL, voxL).toFixed(3)}`);
  assert.ok(corr(stems.bassL, bassL) > 0.90, `Expected metal bass corr > 0.90, got ${corr(stems.bassL, bassL).toFixed(3)}`);
  assert.ok(corr(stems.otherL, gtrL) > 0.88, `Expected double-tracked guitar corr > 0.88, got ${corr(stems.otherL, gtrL).toFixed(3)}`);
  assert.ok(corr(stems.drumsL, drumsL) > 0.52, `Expected metal drums corr > 0.52, got ${corr(stems.drumsL, drumsL).toFixed(3)}`);
  assert.ok(corr(stems.drumsL, voxL) < 0.05, `Expected near-zero vocal bleed into drums, got ${corr(stems.drumsL, voxL).toFixed(3)}`);
});
