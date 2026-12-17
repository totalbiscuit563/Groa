import { AudioEngine } from './audio/audio-engine.js';
import { SessionStore } from './state/session-store.js';
import { AutoSaveManager } from './state/autosave-manager.js';
import { WaveformView } from './waveform/waveform-view.js';
import { VideoStage } from './ui/video-stage.js';
import { DragLayoutManager } from './ui/drag-layout.js';
import { VibeArtController } from './ui/vibe-art.js';
import { SpectralEqView } from './ui/spectral-eq-view.js';
import { AsciiSheetController } from './ui/ascii-sheet.js';
import { AsciiAngelController } from './ui/ascii-angel.js';
import { EqView } from './ui/eq-view.js';
import { buildUniformBeatGrid, getLocalBpmAtTime, rescaleBeatGrid } from './dsp/beat-detector.mjs';
import { createSereneSampleBuffer } from './utils/demo-generator.js';
import { formatTime, formatTranspositionLabel, isVideoFile } from './utils/format.js';

const audioEngine = new AudioEngine();
const store = new SessionStore();

// DOM references
const els = {
  dropVeil: document.getElementById('dropVeil'),
  fileInput: document.getElementById('fileInput'),
  openFileBtn: document.getElementById('openFileBtn'),
  demoBtn: document.getElementById('demoBtn'),
  portalRail: document.getElementById('portalRail'),
  collapseRailBtn: document.getElementById('collapseRailBtn'),
  freeDragBtn: document.getElementById('freeDragBtn'),
  resetLayoutBtn: document.getElementById('resetLayoutBtn'),
  exportBtn: document.getElementById('exportBtn'),
  importBtn: document.getElementById('importBtn'),
  chooseSaveDirBtn: document.getElementById('chooseSaveDirBtn'),
  autoSaveStatus: document.getElementById('autoSaveStatus'),
  pageCrumbLabel: document.getElementById('pageCrumbLabel'),
  sessionsModal: document.getElementById('sessionsModal'),
  sessionsFolderLabel: document.getElementById('sessionsFolderLabel'),
  sessionsEmpty: document.getElementById('sessionsEmpty'),
  sessionsList: document.getElementById('sessionsList'),
  changeFolderFromModalBtn: document.getElementById('changeFolderFromModalBtn'),
  closeSessionsBtn: document.getElementById('closeSessionsBtn'),
  themeToggleBtn: document.getElementById('themeToggleBtn'),
  themeIcon: document.getElementById('themeIcon'),
  themeLabel: document.getElementById('themeLabel'),
  shortcutsBtn: document.getElementById('shortcutsBtn'),
  shortcutsModal: document.getElementById('shortcutsModal'),
  closeShortcutsBtn: document.getElementById('closeShortcutsBtn'),

  welcomeView: document.getElementById('welcomeView'),
  welcomeAsciiCanvas: document.getElementById('welcomeAsciiCanvas'),
  welcomeOpenBtn: document.getElementById('welcomeOpenBtn'),
  studioView: document.getElementById('studioView'),
  studioAngelCanvas: document.getElementById('studioAngelCanvas'),
  studioGrid: document.getElementById('studioGrid'),

  trackPill: document.getElementById('trackPill'),
  trackTitle: document.getElementById('trackTitle'),
  trackMeta: document.getElementById('trackMeta'),

  videoStage: document.getElementById('videoStage'),
  videoEl: document.getElementById('videoEl'),
  videoSyncBadge: document.getElementById('videoSyncBadge'),
  videoPopoutBtn: document.getElementById('videoPopoutBtn'),

  waveformCanvas: document.getElementById('waveformCanvas'),
  overviewCanvas: document.getElementById('overviewCanvas'),
  floatingRename: document.getElementById('floatingRename'),
  floatingRenameInput: document.getElementById('floatingRenameInput'),

  zoomOutBtn: document.getElementById('zoomOutBtn'),
  zoomInBtn: document.getElementById('zoomInBtn'),
  zoomLoopBtn: document.getElementById('zoomLoopBtn'),
  zoomFitBtn: document.getElementById('zoomFitBtn'),
  zoomReadout: document.getElementById('zoomReadout'),

  currentTimeEl: document.getElementById('currentTimeEl'),
  totalTimeEl: document.getElementById('totalTimeEl'),
  playPauseBtn: document.getElementById('playPauseBtn'),
  playIcon: document.getElementById('playIcon'),
  rewindBtn: document.getElementById('rewindBtn'),
  forwardBtn: document.getElementById('forwardBtn'),
  restartBtn: document.getElementById('restartBtn'),

  loopToggleBtn: document.getElementById('loopToggleBtn'),
  anchorModeBtn: document.getElementById('anchorModeBtn'),
  anchorModeLabel: document.getElementById('anchorModeLabel'),
  setLoopInBtn: document.getElementById('setLoopInBtn'),
  setLoopOutBtn: document.getElementById('setLoopOutBtn'),
  clearLoopBtn: document.getElementById('clearLoopBtn'),
  loopSpanReadout: document.getElementById('loopSpanReadout'),

  tempoReadout: document.getElementById('tempoReadout'),
  tempoPct: document.getElementById('tempoPct'),
  tempoSlider: document.getElementById('tempoSlider'),
  tempoHashes: document.getElementById('tempoHashes'),
  tempoDownBtn: document.getElementById('tempoDownBtn'),
  tempoUpBtn: document.getElementById('tempoUpBtn'),
  resetTempoBtn: document.getElementById('resetTempoBtn'),
  clickToggleBtn: document.getElementById('clickToggleBtn'),
  clickBeatDot: document.getElementById('clickBeatDot'),
  tapTempoBtn: document.getElementById('tapTempoBtn'),
  autoBpmBtn: document.getElementById('autoBpmBtn'),
  beatHalfBtn: document.getElementById('beatHalfBtn'),
  bpmReadout: document.getElementById('bpmReadout'),
  bpmInput: document.getElementById('bpmInput'),
  beatDoubleBtn: document.getElementById('beatDoubleBtn'),
  songStartReadout: document.getElementById('songStartReadout'),
  setSongStartBtn: document.getElementById('setSongStartBtn'),
  clearSongStartBtn: document.getElementById('clearSongStartBtn'),

  pitchReadout: document.getElementById('pitchReadout'),
  pitchSubReadout: document.getElementById('pitchSubReadout'),
  semiSlider: document.getElementById('semiSlider'),
  semiDownBtn: document.getElementById('semiDownBtn'),
  semiUpBtn: document.getElementById('semiUpBtn'),
  centsSlider: document.getElementById('centsSlider'),
  centsReadout: document.getElementById('centsReadout'),
  resetPitchBtn: document.getElementById('resetPitchBtn'),
  volumeSlider: document.getElementById('volumeSlider'),

  addMarkerBtn: document.getElementById('addMarkerBtn'),
  markerCountBadge: document.getElementById('markerCountBadge'),
  markersEmpty: document.getElementById('markersEmpty'),
  markersList: document.getElementById('markersList'),
  eqCanvas: document.getElementById('eqCanvas'),
  eqToggleBtn: document.getElementById('eqToggleBtn'),
  eqResetBtn: document.getElementById('eqResetBtn'),
  eqQSlider: document.getElementById('eqQSlider'),
  eqReadout: document.getElementById('eqReadout'),
  spectralEqCanvas: document.getElementById('spectralEqCanvas'),
  halftoneEyeCanvas: document.getElementById('halftoneEyeCanvas'),
  toast: document.getElementById('toast'),
};

const dragLayout = new DragLayoutManager({
  container: els.studioGrid,
  freeModeBtn: els.freeDragBtn,
  resetBtn: els.resetLayoutBtn,
  onLayoutChange: () => {
    waveformView.render();
    eqView?.resize();
    eqView?.render();
    spectralEq?.resize();
    spectralEq?.render();
  },
});

if (els.tempoHashes) {
  for (let pct = 30; pct <= 200; pct += 10) {
    const tick = document.createElement('span');
    tick.className = 'tempo-hash';
    if (pct >= 50 && pct <= 110) tick.classList.add('is-core');
    if (pct === 100) tick.classList.add('is-unity');
    const ratio = (pct / 100 - 0.25) / 1.75;
    tick.style.left = `calc(6px + (100% - 12px) * ${ratio.toFixed(6)})`;
    els.tempoHashes.appendChild(tick);
  }
}

const vibeArt = new VibeArtController({
  wireframeCanvas: null,
  halftoneCanvas: els.halftoneEyeCanvas,
  getAudioTelemetry: () => audioEngine.getAudioTelemetry(),
});

const spectralEq = new SpectralEqView({
  canvas: els.spectralEqCanvas,
  getAudioTelemetry: () => audioEngine.getAudioTelemetry(),
});

const asciiSheet = new AsciiSheetController(els.welcomeAsciiCanvas);
const asciiAngel = new AsciiAngelController(els.studioAngelCanvas);

let selectedEqBand = 1;
const eqView = new EqView({
  canvas: els.eqCanvas,
  onBandChange: (index, patch) => {
    selectedEqBand = index;
    store.setEqBand(index, patch);
  },
  onSelectBand: (index) => {
    selectedEqBand = index;
    renderEqUI();
  },
});

const videoStage = new VideoStage({
  container: els.videoStage,
  video: els.videoEl,
  syncBadge: els.videoSyncBadge,
  popoutBtn: els.videoPopoutBtn,
});

const waveformView = new WaveformView({
  mainCanvas: els.waveformCanvas,
  overviewCanvas: els.overviewCanvas,
  callbacks: {
    onSeek: (timeSec) => seekTo(timeSec, { updateAnchor: true }),
    onSetLoop: (startSec, endSec, enabled) => {
      store.setLoop(startSec, endSec, enabled);
      if (anchorTime < startSec || anchorTime >= endSec) {
        anchorTime = startSec;
        waveformView.setAnchor(anchorTime, anchorMode);
      }
    },
    onAddMarker: (timeSec) => {
      const m = store.addMarker(timeSec);
      if (m) showToast(`Marked "${m.label}" at ${formatTime(m.time)}`);
    },
    onMoveMarker: (id, timeSec) => store.moveMarker(id, timeSec),
    onRequestRenameMarker: (id) => openFloatingMarkerRename(id),
    onZoomChange: (zoom) => {
      els.zoomReadout.textContent = `${zoom.toFixed(1)}×`;
    },
  },
});

let toastTimer = null;
function showToast(text) {
  els.toast.textContent = text;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, 2400);
}

function updateAutoSaveUI(status) {
  if (!els.autoSaveStatus) return;
  const folder = status?.folderName;
  if (!folder) {
    els.autoSaveStatus.textContent = 'Off';
    els.autoSaveStatus.dataset.state = 'off';
    return;
  }
  if (status.permission === 'prompt') {
    els.autoSaveStatus.textContent = `${folder} (click)`;
    els.autoSaveStatus.dataset.state = 'perm';
    return;
  }
  if (status.lastSavedTimeStr) {
    els.autoSaveStatus.textContent = `${folder} · ${status.lastSavedTimeStr}`;
    els.autoSaveStatus.dataset.state = status.pendingSave ? 'pending' : 'saved';
    return;
  }
  els.autoSaveStatus.textContent = status.pendingSave ? `${folder} · queued` : folder;
  els.autoSaveStatus.dataset.state = status.pendingSave ? 'pending' : 'ready';
}

let pendingSessionJson = null;
let currentMediaFile = null;

const autoSave = new AutoSaveManager({
  getSessionJson: () => store.exportJSON(),
  getTrackName: () => store.state.fileName,
  getTrackKey: () => store.state.trackKey,
  getMediaFile: () => currentMediaFile,
  hasTrack: () => store.state.duration > 0,
  isPlaying: () => audioEngine.playing,
  intervalMs: 120000,
  onStatusChange: updateAutoSaveUI,
});
autoSave.init();

// --- Media Loading ---
async function handleMediaFile(file) {
  if (!file) return;
  try {
    if (audioEngine.playing) {
      audioEngine.pause();
      videoStage.pause(audioEngine.getCurrentTime());
      updatePlayButtonUI();
    }

    showToast(`Decoding ${file.name}…`);
    const isVideo = isVideoFile(file);
    const decoded = await audioEngine.decodeFile(file);
    currentMediaFile = file;

    if (isVideo) {
      videoStage.loadFile(file);
    } else {
      videoStage.clear();
    }

    store.loadTrack({
      fileName: file.name,
      fileSize: file.size,
      duration: decoded.duration,
      sampleRate: decoded.sampleRate,
      channels: decoded.channels,
      isVideo,
      isDemo: false,
    });

    autoSave.cacheMediaFile(store.state.trackKey, file).catch(() => {});

    try {
      if (pendingSessionJson) {
        store.importJSON(pendingSessionJson);
        pendingSessionJson = null;
      } else {
        const savedJson = await autoSave.tryReadTrackSession(file.name);
        if (savedJson && store.state.markers.length === 0) {
          store.importJSON(savedJson);
        }
      }
    } catch {
      pendingSessionJson = null;
    }

    activateStudioWithTrack(decoded);
    showToast(isVideo ? 'Video & waveform synchronized' : 'Audio ready for transcription');
  } catch (err) {
    console.error(err);
    showToast(`Unable to decode "${file.name}" — try MP3, WAV, M4A, MP4, or WEBM`);
  }
}

async function loadDemoSample() {
  try {
    if (audioEngine.playing) {
      audioEngine.pause();
      videoStage.pause(audioEngine.getCurrentTime());
      updatePlayButtonUI();
    }

    await audioEngine.ensureInitialized();
    const { audioBuffer, suggestedMarkers } = createSereneSampleBuffer(audioEngine.ctx);
    const decoded = audioEngine.loadAudioBuffer(audioBuffer);
    currentMediaFile = null;
    videoStage.clear();

    store.loadTrack({
      fileName: 'Aether Etude in E♭ (Sample)',
      fileSize: 0,
      duration: decoded.duration,
      sampleRate: decoded.sampleRate,
      channels: decoded.channels,
      isVideo: false,
      isDemo: true,
      initialMarkers: suggestedMarkers,
    });

    if (pendingSessionJson) {
      try {
        store.importJSON(pendingSessionJson);
      } catch {}
      pendingSessionJson = null;
    }

    activateStudioWithTrack(decoded);
    showToast('Loaded serene sample — press Space to listen');
  } catch (err) {
    console.error(err);
    showToast('Could not initialize Web Audio sample');
  }
}

function activateStudioWithTrack(decoded) {
  els.welcomeView.hidden = true;
  asciiSheet.setActive(false);
  els.studioView.hidden = false;
  asciiAngel.setActive(true);
  els.trackPill.hidden = false;
  els.freeDragBtn.hidden = false;
  els.resetLayoutBtn.hidden = false;
  els.exportBtn.hidden = false;
  els.importBtn.hidden = false;
  if (els.pageCrumbLabel) els.pageCrumbLabel.textContent = 'STUDIO';
  autoSave.resetForTrack();
  dragLayout.refreshFreeBounds();

  const s = store.state;
  els.trackTitle.textContent = s.fileName;
  els.trackMeta.textContent = `${formatTime(s.duration, false)} · ${(s.sampleRate / 1000).toFixed(1)} kHz`;
  els.totalTimeEl.textContent = formatTime(s.duration);
  els.currentTimeEl.textContent = formatTime(0);
  els.zoomReadout.textContent = '1.0×';
  anchorTime = 0;

  if (s.songStart > 0.04) {
    const startGrid = audioEngine.reanalyzeTempo(s.songStart);
    detectedBeatGrid = startGrid || decoded.beatAnalysis || null;
    lastAnalyzedStartSec = s.songStart;
  } else if (decoded.beatAnalysis) {
    detectedBeatGrid = decoded.beatAnalysis;
    lastAnalyzedStartSec = 0;
  } else {
    detectedBeatGrid = null;
    lastAnalyzedStartSec = 0;
  }
  if (detectedBeatGrid) {
    store.state.detectedBpm = detectedBeatGrid.bpm > 0 ? Math.round(detectedBeatGrid.bpm * 10) / 10 : 0;
  }

  waveformView.setTrack({
    duration: decoded.duration,
    sampleRate: decoded.sampleRate,
    finePeaks: decoded.finePeaks,
    overviewPeaks: decoded.overviewPeaks,
  });
  if (s.songStart > 0) {
    anchorTime = s.songStart;
  }
  waveformView.setAnchor(anchorTime, anchorMode);

  syncAudioEngineFromStore();
  syncBeatGridFromStore();
  renderAllUI();
}

// --- Anchor / Return-to-Start Playback State ---
let anchorTime = 0;
let anchorMode = true;
try {
  anchorMode = localStorage.getItem('groa.anchorMode') !== 'resume';
} catch {
  anchorMode = true;
}

function updateAnchorUI() {
  if (els.anchorModeBtn) els.anchorModeBtn.classList.toggle('active', anchorMode);
  if (els.anchorModeLabel) els.anchorModeLabel.textContent = anchorMode ? 'Anchor' : 'Resume';
  waveformView.setAnchor(anchorTime, anchorMode);
}

function toggleAnchorMode() {
  anchorMode = !anchorMode;
  if (anchorMode && !audioEngine.playing && store.state.duration > 0) {
    anchorTime = audioEngine.getCurrentTime();
  }
  try {
    localStorage.setItem('groa.anchorMode', anchorMode ? 'anchor' : 'resume');
  } catch {}
  updateAnchorUI();
  waveformView.render();
  showToast(anchorMode ? 'Anchor mode: Play returns to start spot' : 'Resume mode: Play continues where paused');
}
updateAnchorUI();

let detectedBeatGrid = null;
let activeBeatGrid = null;
let lastAnalyzedStartSec = 0;
let lastVisualBeatIdx = -1;
let beatPulseClearTimer = null;

function getEffectiveGridBpm(atSec = audioEngine.getCurrentTime()) {
  const s = store.state;
  if (s.customBpm) return s.customBpm * (s.beatMultiplier || 1);
  if (activeBeatGrid) {
    const local = getLocalBpmAtTime(activeBeatGrid, Math.max(s.songStart || 0, atSec));
    if (local > 0) return local;
  }
  const base = s.detectedBpm || 0;
  return base > 0 ? base * (s.beatMultiplier || 1) : 0;
}

function updateLiveBpmReadout(atSec = audioEngine.getCurrentTime()) {
  if (!els.bpmReadout) return;
  const baseBpm = getEffectiveGridBpm(atSec);
  if (baseBpm > 0) {
    const liveBpm = Math.round(baseBpm * store.state.tempo);
    const label = `${liveBpm} BPM`;
    if (els.bpmReadout.textContent !== label) {
      els.bpmReadout.textContent = label;
    }
  } else if (els.bpmReadout.textContent !== '-- BPM') {
    els.bpmReadout.textContent = '-- BPM';
  }
}

function filterGridAfterSongStart(grid, songStartSec) {
  if (!grid || !grid.beatTimes || grid.beatTimes.length === 0 || songStartSec <= 0.02) {
    return grid;
  }
  const minT = songStartSec - 0.02;
  let firstIdx = 0;
  while (firstIdx < grid.beatTimes.length && grid.beatTimes[firstIdx] < minT) {
    firstIdx++;
  }
  if (firstIdx === 0) return grid;
  return {
    ...grid,
    beatTimes: grid.beatTimes.subarray(firstIdx),
    beatBpms: grid.beatBpms ? grid.beatBpms.subarray(firstIdx) : undefined,
    beatIsDownbeat: grid.beatIsDownbeat ? grid.beatIsDownbeat.subarray(firstIdx) : undefined,
  };
}

function syncBeatGridFromStore() {
  const s = store.state;
  const songStart = s.songStart || 0;

  if (!s.customBpm && audioEngine.lastAudioBuffer && Math.abs(songStart - lastAnalyzedStartSec) > 0.02) {
    const reanalyzed = audioEngine.reanalyzeTempo(songStart);
    if (reanalyzed) {
      detectedBeatGrid = reanalyzed;
      store.state.detectedBpm = reanalyzed.bpm > 0 ? Math.round(reanalyzed.bpm * 10) / 10 : 0;
    }
    lastAnalyzedStartSec = songStart;
  }

  const baseGrid = s.customBpm && s.duration > 0
    ? buildUniformBeatGrid(s.duration, s.customBpm, s.customBeatAnchor, 1, songStart)
    : filterGridAfterSongStart(detectedBeatGrid, songStart);
  activeBeatGrid = baseGrid ? rescaleBeatGrid(baseGrid, s.beatMultiplier || 1) : null;

  if (activeBeatGrid && activeBeatGrid.beatTimes?.length > 0) {
    audioEngine.setBeatGrid(activeBeatGrid.beatTimes, activeBeatGrid.beatIsDownbeat);
    waveformView.setBeats(activeBeatGrid.beatTimes, activeBeatGrid.beatIsDownbeat, s.clickEnabled, songStart);
  } else {
    audioEngine.setBeatGrid(null, null);
    waveformView.setBeats(null, null, s.clickEnabled, songStart);
  }
  audioEngine.setClickConfig(s.clickEnabled);
}

function findBeatAtOrBefore(beatTimes, sec) {
  let lo = 0;
  let hi = beatTimes.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (beatTimes[mid] <= sec) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

function triggerVisualBeatFlash(isDownbeat) {
  if (els.clickBeatDot) {
    els.clickBeatDot.classList.add('is-beat-hit');
    els.clickBeatDot.classList.toggle('is-beat-downbeat', Boolean(isDownbeat));
  }
  els.bpmReadout?.classList.add('is-beat-hit');
  clearTimeout(beatPulseClearTimer);
  beatPulseClearTimer = setTimeout(() => {
    els.clickBeatDot?.classList.remove('is-beat-hit', 'is-beat-downbeat');
    els.bpmReadout?.classList.remove('is-beat-hit');
  }, 95);
}

function syncAudioEngineFromStore() {
  const s = store.state;
  audioEngine.setTempo(s.tempo);
  audioEngine.setTransposition(s.semitones, s.cents);
  audioEngine.setChannelMode(s.channelMode);
  audioEngine.setStemMutes(s.stemMutes);
  audioEngine.setClickConfig(s.clickEnabled);
  audioEngine.setVolume(s.volume);
  audioEngine.setEq(s.eqEnabled, s.eqBands);
  audioEngine.setLoop(s.loopEnabled && s.hasLoopSelection, s.loopStart, s.loopEnd);
  videoStage.setTempo(s.tempo);
  vibeArt.setPlayback(audioEngine.playing, s.tempo);
  spectralEq.setState({ playing: audioEngine.playing, mutes: s.stemMutes });
  asciiAngel.setPlayback(audioEngine.playing);
}

// --- Playback & Sync ---
async function togglePlayPause() {
  if (store.state.duration <= 0) return;
  if (audioEngine.playing) {
    audioEngine.pause();
    videoStage.pause(audioEngine.getCurrentTime());
    autoSave.onPlaybackPaused();
  } else {
    if (anchorMode) {
      seekTo(anchorTime, { updateAnchor: false });
    }
    await audioEngine.play();
    videoStage.play(audioEngine.getCurrentTime(), store.state.tempo);
  }
  vibeArt.setPlayback(audioEngine.playing, store.state.tempo);
  spectralEq.setState({ playing: audioEngine.playing, mutes: store.state.stemMutes });
  asciiAngel.setPlayback(audioEngine.playing);
  updatePlayButtonUI();
}

function seekTo(seconds, { updateAnchor = true } = {}) {
  if (store.state.duration <= 0) return;
  const clamped = Math.max(0, Math.min(store.state.duration, seconds));
  if (updateAnchor) {
    anchorTime = clamped;
    waveformView.setAnchor(anchorTime, anchorMode);
  }
  audioEngine.seek(clamped);
  const t = audioEngine.getCurrentTime();
  videoStage.snapTo(t);
  els.currentTimeEl.textContent = formatTime(t);
  waveformView.setPlayhead(t);
  waveformView.render();
  updateLiveBpmReadout(t);
}

audioEngine.onLoopWrap = (timeSec) => {
  videoStage.snapTo(timeSec);
};

audioEngine.onEnded = () => {
  videoStage.pause(store.state.duration);
  vibeArt.setPlayback(false, store.state.tempo);
  spectralEq.setState({ playing: false, mutes: store.state.stemMutes });
  asciiAngel.setPlayback(false);
  updatePlayButtonUI();
  autoSave.onPlaybackPaused();
};

// 60fps animation loop for silky playhead + video drift check
function animationLoop() {
  if (store.state.duration > 0) {
    const t = audioEngine.getCurrentTime();
    if (audioEngine.playing) {
      els.currentTimeEl.textContent = formatTime(t);
      waveformView.setPlayhead(t);
      waveformView.render();
      const heardSec = Math.max(0, t - audioEngine.getOutputLatencySec());
      videoStage.syncTick(heardSec, true, store.state.tempo);
      updateLiveBpmReadout(heardSec);

      const beats = activeBeatGrid?.beatTimes;
      if (store.state.clickEnabled && beats && beats.length > 0) {
        const idx = findBeatAtOrBefore(beats, heardSec);
        if (idx >= 0 && idx !== lastVisualBeatIdx && (heardSec - beats[idx]) < 0.095) {
          lastVisualBeatIdx = idx;
          const isDown = Boolean(activeBeatGrid.beatIsDownbeat?.[idx]);
          triggerVisualBeatFlash(isDown);
        } else if (idx < 0) {
          lastVisualBeatIdx = -1;
        }
      } else {
        lastVisualBeatIdx = -1;
      }
    } else {
      lastVisualBeatIdx = -1;
      videoStage.syncTick(t, false, store.state.tempo);
    }
  }
  requestAnimationFrame(animationLoop);
}
requestAnimationFrame(animationLoop);

// --- Floating Canvas Marker Rename ---
let activeFloatingMarkerId = null;
function openFloatingMarkerRename(markerId) {
  const m = store.state.markers.find((x) => x.id === markerId);
  if (!m) return;
  const rect = waveformView.markerRects.find((r) => r.id === markerId);
  if (!rect) return;
  activeFloatingMarkerId = markerId;
  els.floatingRename.style.left = `${rect.x + rect.w / 2}px`;
  els.floatingRenameInput.value = m.label;
  els.floatingRename.hidden = false;
  els.floatingRenameInput.focus();
  els.floatingRenameInput.select();
}

function commitFloatingRename(save) {
  if (!activeFloatingMarkerId) return;
  if (save) {
    store.renameMarker(activeFloatingMarkerId, els.floatingRenameInput.value);
  }
  activeFloatingMarkerId = null;
  els.floatingRename.hidden = true;
}

els.floatingRenameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    commitFloatingRename(true);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    commitFloatingRename(false);
  }
});
els.floatingRenameInput.addEventListener('blur', () => commitFloatingRename(true));

// --- UI Rendering ---
store.subscribe((_state, reason) => {
  syncAudioEngineFromStore();
  if (reason === 'beatGrid' || reason === 'songStart' || reason === 'click' || reason === 'imported' || reason === 'trackLoaded') {
    syncBeatGridFromStore();
  }
  renderAllUI(reason);
  if (['tempo', 'transposition', 'channelMode', 'stemMutes', 'click', 'beatGrid', 'songStart', 'loop', 'markers', 'eq', 'imported'].includes(reason)) {
    autoSave.markDirty();
  }
});

function updatePlayButtonUI() {
  const isPlaying = audioEngine.playing;
  els.playPauseBtn.classList.toggle('playing', isPlaying);
  els.playIcon.textContent = isPlaying ? '❚❚' : '▶';
}

function renderAllUI() {
  const s = store.state;
  updatePlayButtonUI();

  // Tempo & Detected BPM Click UI
  els.tempoSlider.value = String(s.tempo);
  els.tempoReadout.textContent = `${s.tempo.toFixed(2)}×`;
  els.tempoPct.textContent = `${Math.round(s.tempo * 100)}%`;
  document.querySelectorAll('[data-tempo]').forEach((btn) => {
    const val = Number(btn.dataset.tempo);
    btn.classList.toggle('active', Math.abs(val - s.tempo) < 0.005);
  });
  if (els.clickToggleBtn) {
    els.clickToggleBtn.classList.toggle('active', Boolean(s.clickEnabled));
  }
  if (!s.clickEnabled) {
    clearTimeout(beatPulseClearTimer);
    els.clickBeatDot?.classList.remove('is-beat-hit', 'is-beat-downbeat');
    els.bpmReadout?.classList.remove('is-beat-hit');
  }
  if (els.autoBpmBtn) {
    const isOverridden = Boolean(s.customBpm || (s.beatMultiplier && s.beatMultiplier !== 1));
    els.autoBpmBtn.classList.toggle('is-override', isOverridden);
  }
  if (els.songStartReadout) {
    const startSec = s.songStart || 0;
    els.songStartReadout.textContent = `Start ${formatTime(startSec)}`;
    els.songStartReadout.classList.toggle('is-active', startSec > 0.02);
  }
  if (els.clearSongStartBtn) {
    els.clearSongStartBtn.hidden = (s.songStart || 0) <= 0.02;
  }
  updateLiveBpmReadout();

  // Transposition UI
  els.semiSlider.value = String(s.semitones);
  els.centsSlider.value = String(s.cents);
  const signS = s.semitones > 0 ? `+${s.semitones}` : `${s.semitones}`;
  els.pitchReadout.textContent = `${signS} st`;
  els.pitchSubReadout.textContent = formatTranspositionLabel(s.semitones, s.cents);
  els.centsReadout.textContent = s.cents > 0 ? `+${s.cents}¢` : `${s.cents}¢`;

  // Channel mode pills
  document.querySelectorAll('[data-channel]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.channel === s.channelMode);
  });

  // Stem mute buttons
  document.querySelectorAll('[data-stem-mute]').forEach((btn) => {
    const key = btn.dataset.stemMute;
    btn.classList.toggle('active', Boolean(s.stemMutes?.[key]));
  });

  // Loop UI
  els.loopToggleBtn.classList.toggle('active', s.loopEnabled && s.hasLoopSelection);
  if (s.hasLoopSelection) {
    const len = Math.max(0, s.loopEnd - s.loopStart);
    els.loopSpanReadout.textContent = `${formatTime(s.loopStart)} → ${formatTime(s.loopEnd)} (${len.toFixed(1)}s)`;
  } else {
    els.loopSpanReadout.textContent = 'No loop';
  }

  // Sync waveform canvas state
  waveformView.syncState({
    currentTime: audioEngine.getCurrentTime(),
    anchorTime,
    anchorEnabled: anchorMode,
    markers: s.markers,
    hasLoopSelection: s.hasLoopSelection,
    loopEnabled: s.loopEnabled,
    loopStart: s.loopStart,
    loopEnd: s.loopEnd,
    clickEnabled: s.clickEnabled,
    songStart: s.songStart,
  });
  waveformView.render();

  renderMarkersList();
  renderEqUI();
}

function formatFreqLabel(hz) {
  return hz >= 1000 ? `${(hz / 1000).toFixed(hz >= 10000 ? 1 : 2).replace(/\.00$/, '')}k` : `${Math.round(hz)}Hz`;
}

function renderEqUI() {
  const s = store.state;
  const band = s.eqBands?.[selectedEqBand] || s.eqBands?.[0];
  if (els.eqToggleBtn) {
    els.eqToggleBtn.classList.toggle('active', s.eqEnabled);
    els.eqToggleBtn.textContent = s.eqEnabled ? 'On' : 'Bypass';
  }
  document.querySelectorAll('[data-eq-band]').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.eqBand) === selectedEqBand);
  });
  if (band) {
    const sign = band.gain > 0 ? '+' : '';
    if (els.eqReadout) {
      els.eqReadout.textContent = `${band.label} · ${formatFreqLabel(band.freq)} · ${sign}${band.gain.toFixed(1)}dB`;
    }
    if (els.eqQSlider) {
      els.eqQSlider.value = String(band.q);
    }
  }
  eqView.setState({
    enabled: s.eqEnabled,
    bands: s.eqBands,
    sampleRate: s.sampleRate,
    selectedBand: selectedEqBand,
  });
}

function renderMarkersList() {
  const markers = store.state.markers;
  els.markerCountBadge.textContent = String(markers.length);
  els.markersEmpty.hidden = markers.length > 0;
  els.markersList.innerHTML = '';

  markers.forEach((m, index) => {
    const li = document.createElement('li');
    li.className = 'marker-item';

    const idxBadge = document.createElement('span');
    idxBadge.className = 'marker-index';
    idxBadge.textContent = index < 9 ? String(index + 1) : '•';

    const timeBtn = document.createElement('button');
    timeBtn.type = 'button';
    timeBtn.className = 'marker-time-btn';
    timeBtn.textContent = formatTime(m.time);
    timeBtn.title = 'Jump to marker';
    timeBtn.addEventListener('click', () => seekTo(m.time));

    const labelInput = document.createElement('input');
    labelInput.type = 'text';
    labelInput.className = 'marker-label-input';
    labelInput.value = m.label;
    labelInput.maxLength = 48;
    labelInput.setAttribute('aria-label', `Marker ${index + 1} name`);

    const commitRename = () => {
      if (labelInput.value.trim() && labelInput.value.trim() !== m.label) {
        store.renameMarker(m.id, labelInput.value);
      } else {
        labelInput.value = m.label;
      }
    };
    labelInput.addEventListener('blur', commitRename);
    labelInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        labelInput.blur();
      } else if (e.key === 'Escape') {
        labelInput.value = m.label;
        labelInput.blur();
      }
    });

    const loopSecBtn = document.createElement('button');
    loopSecBtn.type = 'button';
    loopSecBtn.className = 'marker-action-btn';
    loopSecBtn.textContent = 'Loop';
    loopSecBtn.title = 'Loop from this marker to the next marker';
    loopSecBtn.addEventListener('click', () => {
      const bounds = store.getMarkerSectionBounds(m.id);
      if (bounds) {
        store.setLoop(bounds.start, bounds.end, true);
        seekTo(bounds.start);
        showToast(`Looping "${m.label}"`);
      }
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'marker-delete-btn';
    delBtn.textContent = '×';
    delBtn.title = 'Remove marker';
    delBtn.addEventListener('click', () => store.deleteMarker(m.id));

    li.append(idxBadge, timeBtn, labelInput, loopSecBtn, delBtn);
    els.markersList.appendChild(li);
  });
}

// --- Theme Management (Dark mode default) ---
function applyTheme(theme) {
  const resolved = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', resolved);
  try {
    localStorage.setItem('groa.theme', resolved);
  } catch {
    // Ignore storage issues
  }
  if (els.themeIcon) els.themeIcon.textContent = resolved === 'dark' ? '☾' : '☀';
  if (els.themeLabel) els.themeLabel.textContent = resolved === 'dark' ? 'Dark' : 'Light';
  waveformView.setTheme(resolved);
  vibeArt.setTheme(resolved);
}

applyTheme(document.documentElement.getAttribute('data-theme') || 'dark');
els.themeToggleBtn.addEventListener('click', () => {
  const current = document.documentElement.getAttribute('data-theme');
  applyTheme(current === 'dark' ? 'light' : 'dark');
});

// --- Sidebar Rail Collapse (Nous Portal style) ---
try {
  if (localStorage.getItem('groa.railCollapsed') === '1') {
    els.portalRail?.classList.add('is-collapsed');
    els.collapseRailBtn?.setAttribute('aria-expanded', 'false');
  }
} catch {}

els.collapseRailBtn?.addEventListener('click', () => {
  if (!els.portalRail) return;
  const collapsed = els.portalRail.classList.toggle('is-collapsed');
  els.collapseRailBtn.setAttribute('aria-expanded', String(!collapsed));
  try {
    localStorage.setItem('groa.railCollapsed', collapsed ? '1' : '0');
  } catch {}
  setTimeout(() => waveformView.render(), 220);
});

// --- Event Bindings ---
const openPicker = () => els.fileInput.click();
els.openFileBtn.addEventListener('click', openPicker);
els.welcomeOpenBtn.addEventListener('click', openPicker);
els.fileInput.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (file) handleMediaFile(file);
  els.fileInput.value = '';
});

els.demoBtn.addEventListener('click', loadDemoSample);

// Drag and drop anywhere on page
let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth++;
  els.dropVeil.hidden = false;
});
window.addEventListener('dragover', (e) => {
  e.preventDefault();
});
window.addEventListener('dragleave', (e) => {
  e.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) els.dropVeil.hidden = true;
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  els.dropVeil.hidden = true;
  const file = e.dataTransfer?.files?.[0];
  if (file) handleMediaFile(file);
});

// Transport
els.playPauseBtn.addEventListener('click', togglePlayPause);
els.anchorModeBtn.addEventListener('click', toggleAnchorMode);
els.rewindBtn.addEventListener('click', () => {
  seekTo(audioEngine.getCurrentTime() - 2, { updateAnchor: !audioEngine.playing });
});
els.forwardBtn.addEventListener('click', () => {
  seekTo(audioEngine.getCurrentTime() + 2, { updateAnchor: !audioEngine.playing });
});
els.restartBtn.addEventListener('click', () => {
  const sStart = store.state.songStart || 0;
  const cur = audioEngine.getCurrentTime();
  const target = sStart > 0.05 && Math.abs(cur - sStart) > 0.3 ? sStart : 0;
  seekTo(target, { updateAnchor: true });
});

// Loop
els.loopToggleBtn.addEventListener('click', () => store.toggleLoop());
els.setLoopInBtn.addEventListener('click', () => {
  const t = audioEngine.getCurrentTime();
  const end = store.state.hasLoopSelection && store.state.loopEnd > t + 0.1
    ? store.state.loopEnd
    : store.state.duration;
  store.setLoop(t, end, true);
});
els.setLoopOutBtn.addEventListener('click', () => {
  const t = audioEngine.getCurrentTime();
  const start = store.state.hasLoopSelection && store.state.loopStart < t - 0.1
    ? store.state.loopStart
    : 0;
  store.setLoop(start, t, true);
});
els.clearLoopBtn.addEventListener('click', () => store.clearLoop());

// Zoom
els.zoomInBtn.addEventListener('click', () => waveformView.zoomBy(1.5));
els.zoomOutBtn.addEventListener('click', () => waveformView.zoomBy(1 / 1.5));
els.zoomFitBtn.addEventListener('click', () => waveformView.zoomToFit());
els.zoomLoopBtn.addEventListener('click', () => waveformView.zoomToLoop());

// Tempo & Tempo Click Detection controls
els.tempoSlider.addEventListener('input', (e) => store.setTempo(Number(e.target.value)));
els.tempoDownBtn.addEventListener('click', () => store.setTempo(store.state.tempo - 0.01));
els.tempoUpBtn.addEventListener('click', () => store.setTempo(store.state.tempo + 0.01));
els.resetTempoBtn.addEventListener('click', () => store.setTempo(1.0));
document.querySelectorAll('[data-tempo]').forEach((btn) => {
  btn.addEventListener('click', () => store.setTempo(Number(btn.dataset.tempo)));
});

const tapTimes = [];
function handleTapTempo() {
  if (store.state.duration <= 0) return;
  const now = performance.now();
  if (tapTimes.length > 0 && now - tapTimes[tapTimes.length - 1] > 2200) {
    tapTimes.length = 0;
  }
  tapTimes.push(now);
  if (tapTimes.length > 6) tapTimes.shift();

  triggerVisualBeatFlash(true);

  if (tapTimes.length >= 2) {
    let sumMs = 0;
    for (let i = 1; i < tapTimes.length; i++) {
      sumMs += tapTimes[i] - tapTimes[i - 1];
    }
    const avgSec = sumMs / ((tapTimes.length - 1) * 1000);
    if (avgSec > 0.15 && avgSec < 2.2) {
      // Scale tapped wall-clock BPM back to song-native BPM and anchor on current playback spot
      const currentSpeed = store.state.tempo || 1.0;
      const nativeBpm = (60 / avgSec) / currentSpeed;
      const anchorSec = audioEngine.playing ? Math.max(0, audioEngine.getCurrentTime() - audioEngine.getOutputLatencySec()) : audioEngine.getCurrentTime();
      store.setTapTempo(nativeBpm, anchorSec);
      if (tapTimes.length >= 3) {
        showToast(`Tap tempo: ${Math.round(nativeBpm * currentSpeed)} BPM`);
      }
    }
  }
}

function handleSetSongStart() {
  if (store.state.duration <= 0) return;
  const cur = audioEngine.playing
    ? Math.max(0, audioEngine.getCurrentTime() - audioEngine.getOutputLatencySec())
    : audioEngine.getCurrentTime();
  store.setSongStart(cur);
  if (anchorMode && anchorTime < cur) {
    anchorTime = cur;
    waveformView.setAnchor(anchorTime, anchorMode);
  }
  showToast(`Song start set at ${formatTime(store.state.songStart)}`);
}

let isEditingBpm = false;
function openInlineBpmEdit() {
  if (store.state.duration <= 0 || !els.bpmInput || !els.bpmReadout) return;
  isEditingBpm = true;
  const baseBpm = getEffectiveGridBpm();
  els.bpmInput.value = String(baseBpm > 0 ? Math.round(baseBpm * 10) / 10 : 120);
  els.bpmReadout.hidden = true;
  els.bpmInput.hidden = false;
  els.bpmInput.focus();
  els.bpmInput.select();
}

function commitInlineBpmEdit(save) {
  if (!isEditingBpm) return;
  isEditingBpm = false;
  const raw = els.bpmInput?.value;
  if (els.bpmInput) els.bpmInput.hidden = true;
  if (els.bpmReadout) els.bpmReadout.hidden = false;

  if (!save) return;
  const parsed = Number(raw);
  if (Number.isFinite(parsed) && parsed >= 30 && parsed <= 320) {
    store.setManualBpm(parsed, store.state.songStart || 0);
    showToast(`Manual BPM: ${Math.round(parsed * 10) / 10} BPM`);
  }
}

els.bpmReadout?.addEventListener('click', openInlineBpmEdit);
els.bpmInput?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    commitInlineBpmEdit(true);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    commitInlineBpmEdit(false);
  }
});
els.bpmInput?.addEventListener('blur', () => commitInlineBpmEdit(true));

els.clickToggleBtn?.addEventListener('click', () => {
  store.toggleClick();
  showToast(store.state.clickEnabled ? 'Tempo click on' : 'Tempo click off');
});
els.tapTempoBtn?.addEventListener('click', handleTapTempo);
els.autoBpmBtn?.addEventListener('click', () => {
  store.resetBeatOverride();
  const autoBpm = store.state.detectedBpm || detectedBeatGrid?.bpm || 0;
  showToast(autoBpm > 0 ? `Auto BPM: ${Math.round(autoBpm)} BPM` : 'Automatic BPM restored');
});
els.beatHalfBtn?.addEventListener('click', () => {
  const cur = store.state.beatMultiplier || 1;
  const next = cur === 2 ? 1 : 0.5;
  store.setBeatMultiplier(next);
});
els.beatDoubleBtn?.addEventListener('click', () => {
  const cur = store.state.beatMultiplier || 1;
  const next = cur === 0.5 ? 1 : 2;
  store.setBeatMultiplier(next);
});
els.setSongStartBtn?.addEventListener('click', handleSetSongStart);
els.clearSongStartBtn?.addEventListener('click', () => {
  store.clearSongStart();
  showToast('Song start reset to 0:00');
});

// Transposition & Monitoring
els.semiSlider.addEventListener('input', (e) => {
  store.setTransposition(Number(e.target.value), store.state.cents);
});
els.semiDownBtn.addEventListener('click', () => {
  store.setTransposition(store.state.semitones - 1, store.state.cents);
});
els.semiUpBtn.addEventListener('click', () => {
  store.setTransposition(store.state.semitones + 1, store.state.cents);
});
els.centsSlider.addEventListener('input', (e) => {
  store.setTransposition(store.state.semitones, Number(e.target.value));
});
els.resetPitchBtn.addEventListener('click', () => store.setTransposition(0, 0));
els.volumeSlider.addEventListener('input', (e) => store.setVolume(Number(e.target.value)));

document.querySelectorAll('[data-channel]').forEach((btn) => {
  btn.addEventListener('click', () => store.setChannelMode(btn.dataset.channel));
});

// Stem isolator mute toggles
document.querySelectorAll('[data-stem-mute]').forEach((btn) => {
  btn.addEventListener('click', () => store.toggleStemMute(btn.dataset.stemMute));
});

// Parametric EQ controls
els.eqToggleBtn?.addEventListener('click', () => store.setEqEnabled(!store.state.eqEnabled));
els.eqResetBtn?.addEventListener('click', () => store.resetEq());
els.eqQSlider?.addEventListener('input', (e) => {
  store.setEqBand(selectedEqBand, { q: Number(e.target.value) });
});
document.querySelectorAll('[data-eq-band]').forEach((btn) => {
  btn.addEventListener('click', () => {
    selectedEqBand = Number(btn.dataset.eqBand);
    renderEqUI();
  });
});

// Video layout & Pop Out toggles
document.querySelectorAll('[data-video-layout]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.videoLayout;
    videoStage.setLayout(mode);
    document.querySelectorAll('[data-video-layout]').forEach((b) => {
      b.classList.toggle('active', b.dataset.videoLayout === mode);
    });
  });
});

els.videoPopoutBtn?.addEventListener('click', async () => {
  const popped = await videoStage.togglePopout();
  if (popped) {
    document.querySelectorAll('[data-video-layout]').forEach((b) => {
      b.classList.toggle('active', false);
    });
  } else {
    document.querySelectorAll('[data-video-layout]').forEach((b) => {
      b.classList.toggle('active', b.dataset.videoLayout === videoStage.layoutMode);
    });
  }
});

// Markers
els.addMarkerBtn.addEventListener('click', () => {
  const m = store.addMarker(audioEngine.getCurrentTime());
  if (m) showToast(`Marked "${m.label}"`);
});

// Save / Open sessions in the chosen saves folder
async function handleLoadSessionFile(fileName) {
  try {
    const text = await autoSave.readSessionFile(fileName);
    const data = JSON.parse(text);
    els.sessionsModal.hidden = true;

    const isSameTrack =
      store.state.duration > 0 &&
      ((data.trackKey && store.state.trackKey === data.trackKey) ||
        (Boolean(data.isDemo) && store.state.isDemo) ||
        (!data.trackKey &&
          store.state.fileName === data.fileName &&
          Math.abs(store.state.duration - (data.duration || 0)) < 0.25));

    if (isSameTrack) {
      if (audioEngine.playing) {
        audioEngine.pause();
        videoStage.pause(audioEngine.getCurrentTime());
        vibeArt.setPlayback(false, store.state.tempo);
        asciiAngel.setPlayback(false);
        updatePlayButtonUI();
      }
      store.importJSON(text);
      showToast(`Opened ${fileName}`);
      return;
    }

    if (data.isDemo || data.fileName === 'Aether Etude in E♭ (Sample)') {
      pendingSessionJson = text;
      await loadDemoSample();
      showToast(`Opened ${fileName}`);
      return;
    }

    const linkedMedia = await autoSave.tryLoadLinkedMedia(data);
    if (linkedMedia) {
      pendingSessionJson = text;
      await handleMediaFile(linkedMedia);
      showToast(`Opened ${fileName}`);
      return;
    }

    pendingSessionJson = text;
    showToast(`Select audio/video for ${data?.fileName || fileName}`);
    els.fileInput.click();
  } catch {
    showToast('Invalid session JSON file');
  }
}

async function openSessionsModal() {
  try {
    if (!autoSave.hasDirectory()) {
      await autoSave.chooseDirectory();
    }
    const files = await autoSave.listSessionFiles();
    els.sessionsFolderLabel.textContent = autoSave.getFolderName();
    els.sessionsList.innerHTML = '';
    els.sessionsEmpty.hidden = files.length > 0;

    for (const f of files) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'session-file-btn';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'session-file-name';
      nameSpan.textContent = f.name;

      const metaSpan = document.createElement('span');
      metaSpan.className = 'session-file-meta';
      metaSpan.textContent = f.lastModified
        ? new Date(f.lastModified).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
        : '';

      btn.append(nameSpan, metaSpan);
      btn.addEventListener('click', () => handleLoadSessionFile(f.name));
      li.appendChild(btn);
      els.sessionsList.appendChild(li);
    }

    els.sessionsModal.hidden = false;
  } catch (err) {
    if (err?.name !== 'AbortError') {
      showToast(err?.message || 'Could not read saves folder');
    }
  }
}

els.exportBtn.addEventListener('click', async () => {
  try {
    if (!autoSave.hasDirectory()) {
      await autoSave.chooseDirectory();
    }
    const ok = await autoSave.saveNow({ auto: false });
    if (ok) {
      showToast(`Saved to ${autoSave.getFolderName()}`);
    } else {
      showToast('Could not save session');
    }
  } catch (err) {
    if (err?.name !== 'AbortError') {
      showToast(err?.message || 'Could not select folder');
    }
  }
});

els.importBtn.addEventListener('click', openSessionsModal);

els.changeFolderFromModalBtn.addEventListener('click', async () => {
  try {
    await autoSave.chooseDirectory();
    await openSessionsModal();
  } catch (err) {
    if (err?.name !== 'AbortError') {
      showToast(err?.message || 'Could not select folder');
    }
  }
});

els.closeSessionsBtn.addEventListener('click', () => {
  els.sessionsModal.hidden = true;
});

els.sessionsModal.addEventListener('click', (e) => {
  if (e.target === els.sessionsModal) els.sessionsModal.hidden = true;
});

els.chooseSaveDirBtn?.addEventListener('click', async () => {
  try {
    const folderName = await autoSave.chooseDirectory();
    showToast(`Saves folder: ${folderName}`);
    if (store.state.duration > 0 && !audioEngine.playing) {
      await autoSave.saveNow({ auto: false });
    }
  } catch (err) {
    if (err?.name !== 'AbortError') {
      showToast(err?.message || 'Could not select folder');
    }
  }
});

// Shortcuts modal
els.shortcutsBtn.addEventListener('click', () => {
  els.shortcutsModal.hidden = false;
});
els.closeShortcutsBtn.addEventListener('click', () => {
  els.shortcutsModal.hidden = true;
});
els.shortcutsModal.addEventListener('click', (e) => {
  if (e.target === els.shortcutsModal) els.shortcutsModal.hidden = true;
});

// Keyboard shortcuts
window.addEventListener('keydown', (e) => {
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;

  if (e.key === '?' || (e.key === '/' && e.shiftKey)) {
    e.preventDefault();
    els.shortcutsModal.hidden = !els.shortcutsModal.hidden;
    return;
  }
  if (e.key === 'Escape' && !els.shortcutsModal.hidden) {
    els.shortcutsModal.hidden = true;
    return;
  }
  if (e.key === 'Escape' && !els.sessionsModal.hidden) {
    els.sessionsModal.hidden = true;
    return;
  }
  if (store.state.duration <= 0) return;

  if (e.code === 'Space') {
    e.preventDefault();
    togglePlayPause();
  } else if (e.key === 'r' || e.key === 'R') {
    e.preventDefault();
    toggleAnchorMode();
  } else if (e.key === 'ArrowLeft') {
    e.preventDefault();
    seekTo(audioEngine.getCurrentTime() - (e.shiftKey ? 0.25 : 2), { updateAnchor: !audioEngine.playing });
  } else if (e.key === 'ArrowRight') {
    e.preventDefault();
    seekTo(audioEngine.getCurrentTime() + (e.shiftKey ? 0.25 : 2), { updateAnchor: !audioEngine.playing });
  } else if (e.key === 'm' || e.key === 'M') {
    e.preventDefault();
    const m = store.addMarker(audioEngine.getCurrentTime());
    if (m) showToast(`Marked "${m.label}"`);
  } else if (e.key === 'k' || e.key === 'K') {
    e.preventDefault();
    store.toggleClick();
    showToast(store.state.clickEnabled ? 'Tempo click on' : 'Tempo click off');
  } else if (e.key === 't' || e.key === 'T') {
    e.preventDefault();
    handleTapTempo();
  } else if (e.key === 's' || e.key === 'S') {
    e.preventDefault();
    handleSetSongStart();
  } else if (e.key === 'l' || e.key === 'L') {
    e.preventDefault();
    store.toggleLoop();
  } else if (e.key === 'i' || e.key === 'I') {
    e.preventDefault();
    els.setLoopInBtn.click();
  } else if (e.key === 'o' || e.key === 'O') {
    e.preventDefault();
    els.setLoopOutBtn.click();
  } else if (e.key === 'c' || e.key === 'C') {
    e.preventDefault();
    store.clearLoop();
  } else if (e.key === '+' || e.key === '=') {
    e.preventDefault();
    waveformView.zoomBy(1.4);
  } else if (e.key === '-' || e.key === '_') {
    e.preventDefault();
    waveformView.zoomBy(1 / 1.4);
  } else if (e.key >= '1' && e.key <= '9') {
    const idx = Number(e.key) - 1;
    const m = store.state.markers[idx];
    if (m) {
      e.preventDefault();
      seekTo(m.time);
    }
  }
});
