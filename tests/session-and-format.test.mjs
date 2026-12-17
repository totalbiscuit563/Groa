import test from 'node:test';
import assert from 'node:assert/strict';
import { formatTime, formatTranspositionLabel, isVideoFile } from '../src/utils/format.js';
import { SessionStore } from '../src/state/session-store.js';
import { AutoSaveManager, sanitizeSessionFileName } from '../src/state/autosave-manager.js';
import { AsciiAngelController } from '../src/ui/ascii-angel.js';
import { AsciiSheetController } from '../src/ui/ascii-sheet.js';
import { computeBiquadMagnitudeDb } from '../src/ui/eq-view.js';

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
