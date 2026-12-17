/**
 * Formatting and media-type utilities for Groa.
 */

export function formatTime(seconds, showTenths = true) {
  if (!Number.isFinite(seconds) || seconds < 0) return showTenths ? '0:00.0' : '0:00';
  const mins = Math.floor(seconds / 60);
  const secs = seconds - mins * 60;
  if (showTenths) {
    const whole = Math.floor(secs);
    const tenths = Math.floor((secs - whole) * 10 + 1e-6);
    return `${mins}:${String(whole).padStart(2, '0')}.${tenths}`;
  }
  const whole = Math.floor(secs);
  return `${mins}:${String(whole).padStart(2, '0')}`;
}

const SEMITONE_NAMES = {
  '-12': 'Octave down',
  '-11': 'Maj 7th down',
  '-10': 'Min 7th down',
  '-9': 'Maj 6th down',
  '-8': 'Min 6th down',
  '-7': 'Perf 5th down',
  '-6': 'Tritone down',
  '-5': 'Perf 4th down',
  '-4': 'Maj 3rd down',
  '-3': 'Min 3rd down',
  '-2': 'Maj 2nd down',
  '-1': 'Min 2nd down',
  0: 'Concert pitch',
  1: 'Min 2nd up',
  2: 'Maj 2nd up',
  3: 'Min 3rd up',
  4: 'Maj 3rd up',
  5: 'Perf 4th up',
  6: 'Tritone up',
  7: 'Perf 5th up',
  8: 'Min 6th up',
  9: 'Maj 6th up',
  10: 'Min 7th up',
  11: 'Maj 7th up',
  12: 'Octave up',
};

export function formatTranspositionLabel(semitones, cents = 0) {
  const s = Math.round(semitones);
  const c = Math.round(cents);
  const signS = s > 0 ? `+${s}` : `${s}`;
  const signC = c > 0 ? `+${c}¢` : `${c}¢`;
  if (s === 0 && c === 0) return '0 st · Concert';
  if (c === 0) return `${signS} st · ${SEMITONE_NAMES[s] || ''}`.trim();
  return `${signS} st ${signC}`;
}

const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.webm', '.m4v', '.mkv', '.ogv', '.avi']);

export function isVideoFile(file) {
  if (!file) return false;
  if (file.type && file.type.startsWith('video/')) return true;
  const name = (file.name || '').toLowerCase();
  const dot = name.lastIndexOf('.');
  if (dot >= 0 && VIDEO_EXTENSIONS.has(name.slice(dot))) return true;
  return false;
}

export function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}
