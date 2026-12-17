/**
 * Reactive session state and localStorage persistence per loaded audio/video track.
 */

import { clamp } from '../utils/format.js';
import { DEFAULT_EQ_BANDS } from '../audio/audio-engine.js';

const STORAGE_PREFIX = 'groa.session.v1.';

function cloneDefaultEqBands() {
  return DEFAULT_EQ_BANDS.map((b) => ({ ...b }));
}

function sanitizeStemMutes(raw) {
  return {
    drums: Boolean(raw?.drums),
    other: Boolean(raw?.other),
    bass: Boolean(raw?.bass),
    vocals: Boolean(raw?.vocals),
  };
}

function sanitizeEqBands(rawBands) {
  const base = cloneDefaultEqBands();
  if (!Array.isArray(rawBands)) return base;
  return base.map((def, i) => {
    const src = rawBands[i];
    if (!src || typeof src !== 'object') return def;
    return {
      ...def,
      freq: Math.round(clamp(Number(src.freq ?? def.freq), 20, 18000)),
      q: Math.round(clamp(Number(src.q ?? def.q), 0.3, 8.0) * 100) / 100,
      gain: Math.round(clamp(Number(src.gain ?? def.gain), -15, 15) * 10) / 10,
    };
  });
}

export class SessionStore {
  constructor() {
    this.listeners = new Set();
    this.state = {
      trackKey: null,
      fileName: '',
      fileSize: 0,
      duration: 0,
      sampleRate: 44100,
      channels: 2,
      isVideo: false,
      isDemo: false,

      tempo: 1.0,
      semitones: 0,
      cents: 0,
      volume: 0.9,
      channelMode: 'stereo',

      hasLoopSelection: false,
      loopEnabled: false,
      loopStart: 0,
      loopEnd: 0,

      eqEnabled: true,
      eqBands: cloneDefaultEqBands(),
      stemMutes: { drums: false, other: false, bass: false, vocals: false },

      clickEnabled: false,
      detectedBpm: 0,
      beatMultiplier: 1,
      customBpm: null,
      customBeatAnchor: 0,
      songStart: 0,

      markers: [],
      nextMarkerNum: 1,
    };
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(reason = 'change') {
    for (const fn of this.listeners) {
      fn(this.state, reason);
    }
  }

  _persist() {
    if (!this.state.trackKey || this.state.isDemo) return;
    try {
      const payload = {
        tempo: this.state.tempo,
        semitones: this.state.semitones,
        cents: this.state.cents,
        channelMode: this.state.channelMode,
        hasLoopSelection: this.state.hasLoopSelection,
        loopEnabled: this.state.loopEnabled,
        loopStart: this.state.loopStart,
        loopEnd: this.state.loopEnd,
        eqEnabled: this.state.eqEnabled,
        eqBands: this.state.eqBands,
        stemMutes: this.state.stemMutes,
        clickEnabled: this.state.clickEnabled,
        beatMultiplier: this.state.beatMultiplier,
        customBpm: this.state.customBpm,
        customBeatAnchor: this.state.customBeatAnchor,
        songStart: this.state.songStart,
        markers: this.state.markers,
        nextMarkerNum: this.state.nextMarkerNum,
      };
      localStorage.setItem(STORAGE_PREFIX + this.state.trackKey, JSON.stringify(payload));
    } catch {
      // Ignore storage quota errors
    }
  }

  loadTrack({ fileName, fileSize = 0, duration, sampleRate, channels, isVideo, isDemo = false, initialMarkers = null }) {
    const key = isDemo ? 'demo' : `${fileName}::${fileSize}::${duration.toFixed(2)}`;
    this.state.trackKey = key;
    this.state.fileName = fileName;
    this.state.fileSize = fileSize;
    this.state.duration = duration;
    this.state.sampleRate = sampleRate;
    this.state.channels = channels;
    this.state.isVideo = isVideo;
    this.state.isDemo = isDemo;

    // Defaults
    this.state.tempo = 1.0;
    this.state.semitones = 0;
    this.state.cents = 0;
    this.state.channelMode = 'stereo';
    this.state.hasLoopSelection = false;
    this.state.loopEnabled = false;
    this.state.loopStart = 0;
    this.state.loopEnd = duration;
    this.state.eqEnabled = true;
    this.state.eqBands = cloneDefaultEqBands();
    this.state.stemMutes = { drums: false, other: false, bass: false, vocals: false };
    this.state.clickEnabled = false;
    this.state.detectedBpm = 0;
    this.state.beatMultiplier = 1;
    this.state.customBpm = null;
    this.state.customBeatAnchor = 0;
    this.state.songStart = 0;
    this.state.markers = [];
    this.state.nextMarkerNum = 1;

    if (!isDemo) {
      try {
        const raw = localStorage.getItem(STORAGE_PREFIX + key);
        if (raw) {
          const saved = JSON.parse(raw);
          this.state.tempo = clamp(saved.tempo ?? 1.0, 0.25, 2.0);
          this.state.semitones = clamp(saved.semitones ?? 0, -12, 12);
          this.state.cents = clamp(saved.cents ?? 0, -50, 50);
          this.state.channelMode = saved.channelMode || 'stereo';
          this.state.hasLoopSelection = Boolean(saved.hasLoopSelection);
          this.state.loopEnabled = Boolean(saved.loopEnabled);
          this.state.loopStart = clamp(saved.loopStart ?? 0, 0, duration);
          this.state.loopEnd = clamp(saved.loopEnd ?? duration, 0, duration);
          if (typeof saved.eqEnabled === 'boolean') this.state.eqEnabled = saved.eqEnabled;
          if (Array.isArray(saved.eqBands)) this.state.eqBands = sanitizeEqBands(saved.eqBands);
          if (saved.stemMutes) this.state.stemMutes = sanitizeStemMutes(saved.stemMutes);
          if (typeof saved.clickEnabled === 'boolean') this.state.clickEnabled = saved.clickEnabled;
          if (saved.beatMultiplier === 0.5 || saved.beatMultiplier === 1 || saved.beatMultiplier === 2) {
            this.state.beatMultiplier = saved.beatMultiplier;
          }
          if (typeof saved.customBpm === 'number' && saved.customBpm >= 30 && saved.customBpm <= 320) {
            this.state.customBpm = saved.customBpm;
          }
          if (typeof saved.customBeatAnchor === 'number' && saved.customBeatAnchor >= 0) {
            this.state.customBeatAnchor = saved.customBeatAnchor;
          }
          if (typeof saved.songStart === 'number' && saved.songStart >= 0) {
            this.state.songStart = clamp(saved.songStart, 0, Math.max(0, duration - 0.5));
          }
          if (Array.isArray(saved.markers)) {
            this.state.markers = saved.markers
              .filter((m) => typeof m.time === 'number')
              .map((m) => ({
                id: String(m.id || crypto.randomUUID()),
                time: clamp(m.time, 0, duration),
                label: String(m.label || 'Section'),
              }))
              .sort((a, b) => a.time - b.time);
          }
          this.state.nextMarkerNum = saved.nextMarkerNum || this.state.markers.length + 1;
        }
      } catch {
        // Ignore corrupt saved state
      }
    } else if (Array.isArray(initialMarkers)) {
      this.state.markers = initialMarkers.map((m) => ({ ...m }));
      this.state.nextMarkerNum = this.state.markers.length + 1;
    }

    this.emit('trackLoaded');
  }

  setTempo(tempo) {
    this.state.tempo = Math.round(clamp(tempo, 0.25, 2.0) * 100) / 100;
    this._persist();
    this.emit('tempo');
  }

  setTransposition(semitones, cents) {
    this.state.semitones = Math.round(clamp(semitones, -12, 12));
    this.state.cents = Math.round(clamp(cents, -50, 50));
    this._persist();
    this.emit('transposition');
  }

  setChannelMode(mode) {
    this.state.channelMode = mode;
    this._persist();
    this.emit('channelMode');
  }

  setEqEnabled(enabled) {
    this.state.eqEnabled = Boolean(enabled);
    this._persist();
    this.emit('eq');
  }

  setEqBand(index, patch) {
    const cur = this.state.eqBands[index];
    if (!cur) return;
    this.state.eqBands[index] = {
      ...cur,
      freq: patch.freq !== undefined ? Math.round(clamp(patch.freq, 20, 18000)) : cur.freq,
      q: patch.q !== undefined ? Math.round(clamp(patch.q, 0.3, 8.0) * 100) / 100 : cur.q,
      gain: patch.gain !== undefined ? Math.round(clamp(patch.gain, -15, 15) * 10) / 10 : cur.gain,
    };
    this._persist();
    this.emit('eq');
  }

  resetEq() {
    this.state.eqEnabled = true;
    this.state.eqBands = cloneDefaultEqBands();
    this._persist();
    this.emit('eq');
  }

  toggleStemMute(stemKey) {
    if (!Object.prototype.hasOwnProperty.call(this.state.stemMutes, stemKey)) return;
    this.state.stemMutes[stemKey] = !this.state.stemMutes[stemKey];
    this._persist();
    this.emit('stemMutes');
  }

  setDetectedTempo(bpm) {
    this.state.detectedBpm = bpm > 0 ? Math.round(bpm * 10) / 10 : 0;
    this.emit('beatGrid');
  }

  toggleClick() {
    this.state.clickEnabled = !this.state.clickEnabled;
    this._persist();
    this.emit('click');
  }

  setBeatMultiplier(mult) {
    if (mult !== 0.5 && mult !== 1 && mult !== 2) return;
    this.state.beatMultiplier = mult;
    this._persist();
    this.emit('beatGrid');
  }

  setTapTempo(bpm, anchorSec = 0) {
    this.state.customBpm = Math.round(clamp(bpm, 30, 320) * 10) / 10;
    this.state.customBeatAnchor = Math.max(this.state.songStart || 0, Number(anchorSec) || 0);
    this.state.beatMultiplier = 1;
    this._persist();
    this.emit('beatGrid');
  }

  setManualBpm(bpm, anchorSec = this.state.songStart || 0) {
    this.state.customBpm = Math.round(clamp(bpm, 30, 320) * 10) / 10;
    this.state.customBeatAnchor = Math.max(this.state.songStart || 0, Number(anchorSec) || 0);
    this.state.beatMultiplier = 1;
    this._persist();
    this.emit('beatGrid');
  }

  setSongStart(timeSec) {
    const dur = this.state.duration;
    if (dur <= 0) return;
    const clamped = clamp(Number(timeSec) || 0, 0, Math.max(0, dur - 0.5));
    this.state.songStart = Math.round(clamped * 1000) / 1000;
    if (this.state.customBpm) {
      this.state.customBeatAnchor = this.state.songStart;
    }
    this._persist();
    this.emit('songStart');
  }

  clearSongStart() {
    this.setSongStart(0);
  }

  resetBeatOverride() {
    this.state.customBpm = null;
    this.state.customBeatAnchor = this.state.songStart || 0;
    this.state.beatMultiplier = 1;
    this._persist();
    this.emit('beatGrid');
  }

  setVolume(vol) {
    this.state.volume = clamp(vol, 0, 1.2);
    this.emit('volume');
  }

  setLoop(startSec, endSec, enabled = true) {
    const dur = this.state.duration;
    if (dur <= 0) return;
    let s = clamp(Math.min(startSec, endSec), 0, dur);
    let e = clamp(Math.max(startSec, endSec), 0, dur);
    if (e - s < 0.08) {
      e = Math.min(dur, s + 0.08);
      if (e - s < 0.08) s = Math.max(0, e - 0.08);
    }
    this.state.loopStart = s;
    this.state.loopEnd = e;
    this.state.hasLoopSelection = true;
    this.state.loopEnabled = Boolean(enabled);
    this._persist();
    this.emit('loop');
  }

  toggleLoop() {
    if (!this.state.hasLoopSelection) {
      // Create a sensible default loop around current track or full track if none exists
      this.state.loopStart = 0;
      this.state.loopEnd = this.state.duration;
      this.state.hasLoopSelection = true;
      this.state.loopEnabled = true;
    } else {
      this.state.loopEnabled = !this.state.loopEnabled;
    }
    this._persist();
    this.emit('loop');
  }

  clearLoop() {
    this.state.hasLoopSelection = false;
    this.state.loopEnabled = false;
    this.state.loopStart = 0;
    this.state.loopEnd = this.state.duration;
    this._persist();
    this.emit('loop');
  }

  addMarker(timeSec, label = null) {
    const dur = this.state.duration;
    if (dur <= 0) return null;
    const clampedTime = clamp(timeSec, 0, dur);
    const id = typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `m-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const name = label && label.trim() ? label.trim() : `Phrase ${this.state.nextMarkerNum++}`;
    const marker = { id, time: clampedTime, label: name };
    this.state.markers.push(marker);
    this.state.markers.sort((a, b) => a.time - b.time);
    this._persist();
    this.emit('markers');
    return marker;
  }

  renameMarker(id, label) {
    const m = this.state.markers.find((x) => x.id === id);
    if (!m) return;
    const trimmed = (label || '').trim();
    if (trimmed) {
      m.label = trimmed;
      this._persist();
      this.emit('markers');
    }
  }

  moveMarker(id, newTime) {
    const m = this.state.markers.find((x) => x.id === id);
    if (!m) return;
    m.time = clamp(newTime, 0, this.state.duration);
    this.state.markers.sort((a, b) => a.time - b.time);
    this._persist();
    this.emit('markers');
  }

  deleteMarker(id) {
    const prevLen = this.state.markers.length;
    this.state.markers = this.state.markers.filter((x) => x.id !== id);
    if (this.state.markers.length !== prevLen) {
      this._persist();
      this.emit('markers');
    }
  }

  getMarkerSectionBounds(id) {
    const idx = this.state.markers.findIndex((x) => x.id === id);
    if (idx < 0) return null;
    const start = this.state.markers[idx].time;
    const next = this.state.markers[idx + 1];
    const end = next ? next.time : this.state.duration;
    return { start, end: Math.max(start + 0.1, end) };
  }

  exportJSON() {
    return JSON.stringify(
      {
        app: 'Groa',
        version: 2,
        trackKey: this.state.trackKey,
        fileName: this.state.fileName,
        fileSize: this.state.fileSize || 0,
        duration: this.state.duration,
        isVideo: this.state.isVideo,
        isDemo: this.state.isDemo,
        tempo: this.state.tempo,
        semitones: this.state.semitones,
        cents: this.state.cents,
        channelMode: this.state.channelMode,
        hasLoopSelection: this.state.hasLoopSelection,
        loopEnabled: this.state.loopEnabled,
        loopStart: this.state.loopStart,
        loopEnd: this.state.loopEnd,
        eqEnabled: this.state.eqEnabled,
        eqBands: this.state.eqBands,
        stemMutes: this.state.stemMutes,
        clickEnabled: this.state.clickEnabled,
        beatMultiplier: this.state.beatMultiplier,
        customBpm: this.state.customBpm,
        customBeatAnchor: this.state.customBeatAnchor,
        songStart: this.state.songStart,
        markers: this.state.markers,
      },
      null,
      2
    );
  }

  importJSON(jsonText) {
    const data = JSON.parse(jsonText);
    if (!data || typeof data !== 'object') throw new Error('Invalid session file');
    const dur = this.state.duration || data.duration || 0;
    if (typeof data.tempo === 'number') this.state.tempo = clamp(data.tempo, 0.25, 2.0);
    if (typeof data.semitones === 'number') this.state.semitones = clamp(data.semitones, -12, 12);
    if (typeof data.cents === 'number') this.state.cents = clamp(data.cents, -50, 50);
    if (data.channelMode) this.state.channelMode = data.channelMode;
    if (typeof data.hasLoopSelection === 'boolean') this.state.hasLoopSelection = data.hasLoopSelection;
    if (typeof data.loopEnabled === 'boolean') this.state.loopEnabled = data.loopEnabled;
    if (typeof data.loopStart === 'number') this.state.loopStart = clamp(data.loopStart, 0, dur);
    if (typeof data.loopEnd === 'number') this.state.loopEnd = clamp(data.loopEnd, 0, dur);
    if (typeof data.eqEnabled === 'boolean') this.state.eqEnabled = data.eqEnabled;
    if (Array.isArray(data.eqBands)) this.state.eqBands = sanitizeEqBands(data.eqBands);
    if (data.stemMutes) this.state.stemMutes = sanitizeStemMutes(data.stemMutes);
    if (typeof data.clickEnabled === 'boolean') this.state.clickEnabled = data.clickEnabled;
    if (data.beatMultiplier === 0.5 || data.beatMultiplier === 1 || data.beatMultiplier === 2) {
      this.state.beatMultiplier = data.beatMultiplier;
    }
    this.state.customBpm =
      typeof data.customBpm === 'number' && data.customBpm >= 30 && data.customBpm <= 320
        ? data.customBpm
        : null;
    this.state.customBeatAnchor =
      typeof data.customBeatAnchor === 'number' && data.customBeatAnchor >= 0
        ? data.customBeatAnchor
        : 0;
    this.state.songStart =
      typeof data.songStart === 'number' && data.songStart >= 0
        ? clamp(data.songStart, 0, Math.max(0, dur - 0.5))
        : 0;
    if (Array.isArray(data.markers)) {
      this.state.markers = data.markers
        .filter((m) => typeof m.time === 'number')
        .map((m) => ({
          id: String(m.id || `imp-${Math.random().toString(16).slice(2)}`),
          time: clamp(m.time, 0, dur),
          label: String(m.label || 'Section'),
        }))
        .sort((a, b) => a.time - b.time);
    }
    this._persist();
    this.emit('imported');
  }
}
