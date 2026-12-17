import test from 'node:test';
import assert from 'node:assert/strict';
import { formatTime, formatTranspositionLabel, isVideoFile } from '../src/utils/format.js';
import { SessionStore } from '../src/state/session-store.js';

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
