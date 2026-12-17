/**
 * Generates an ethereal Rhodes-like chord progression AudioBuffer
 * ("Aether Etude in Eb") so users can audition tempo, transposition,
 * looping, and markers immediately upon opening Groa.
 */

export function createSereneSampleBuffer(audioCtx) {
  const sampleRate = audioCtx.sampleRate;
  const duration = 16.0;
  const totalSamples = Math.floor(duration * sampleRate);
  const buffer = audioCtx.createBuffer(2, totalSamples, sampleRate);
  const chL = buffer.getChannelData(0);
  const chR = buffer.getChannelData(1);

  // 4 bars x 4 seconds each at 60 BPM
  const chords = [
    {
      start: 0.0,
      label: 'I · E♭maj9',
      notes: [155.56, 233.08, 311.13, 349.23, 392.0, 466.16], // Eb3 Bb3 Eb4 F4 G4 Bb4
    },
    {
      start: 4.0,
      label: 'vi · Cm9',
      notes: [130.81, 196.0, 293.66, 311.13, 392.0, 466.16], // C3 G3 D4 Eb4 G4 Bb4
    },
    {
      start: 8.0,
      label: 'IV · A♭maj7',
      notes: [103.83, 207.65, 261.63, 311.13, 392.0, 523.25], // Ab2 Ab3 C4 Eb4 G4 C5
    },
    {
      start: 12.0,
      label: 'V · B♭13sus4',
      notes: [116.54, 233.08, 311.13, 349.23, 415.3, 523.25], // Bb2 Bb3 Eb4 F4 Ab4 C5
    },
  ];

  // Gentle arpeggiated bell + warm electric piano voicing
  for (const chord of chords) {
    chord.notes.forEach((freq, idx) => {
      const noteStart = chord.start + idx * 0.22;
      const noteDur = 3.8 - idx * 0.12;
      const startSample = Math.floor(noteStart * sampleRate);
      const lenSamples = Math.min(totalSamples - startSample, Math.floor(noteDur * sampleRate));

      const pan = -0.35 + (idx / (chord.notes.length - 1)) * 0.7;
      const gainL = Math.cos(((pan + 1) * Math.PI) / 4);
      const gainR = Math.sin(((pan + 1) * Math.PI) / 4);

      for (let i = 0; i < lenSamples; i++) {
        const t = i / sampleRate;
        const attack = Math.min(1, t / 0.018);
        const decay = Math.exp(-t * 1.15);
        const bellDecay = Math.exp(-t * 5.2);

        // Fundamental + gentle 2nd/3rd warm harmonics + tine shimmer
        const fundamental = Math.sin(2 * Math.PI * freq * t);
        const warm2 = 0.24 * Math.sin(2 * Math.PI * freq * 2 * t) * Math.exp(-t * 2.2);
        const tine = 0.09 * Math.sin(2 * Math.PI * freq * 4 * t) * bellDecay;

        const amp = 0.11 * attack * decay * (fundamental + warm2 + tine);
        chL[startSample + i] += amp * gainL;
        chR[startSample + i] += amp * gainR;
      }
    });

    // Add a soft melody motif on top so transcription & pitch changes shine
    const melodyFreqs = [
      chord.notes[4] * 2,
      chord.notes[5] * 1,
      chord.notes[3] * 2,
      chord.notes[2] * 2,
    ];
    melodyFreqs.forEach((mFreq, mIdx) => {
      const mStart = chord.start + 1.5 + mIdx * 0.55;
      if (mStart >= duration) return;
      const s0 = Math.floor(mStart * sampleRate);
      const mLen = Math.min(totalSamples - s0, Math.floor(1.4 * sampleRate));
      for (let i = 0; i < mLen; i++) {
        const t = i / sampleRate;
        const env = Math.min(1, t / 0.012) * Math.exp(-t * 2.6);
        const sig = 0.09 * env * (Math.sin(2 * Math.PI * mFreq * t) + 0.18 * Math.sin(2 * Math.PI * mFreq * 2 * t));
        chL[s0 + i] += sig * 0.72;
        chR[s0 + i] += sig * 0.68;
      }
    });
  }

  // Soft tail fade-out on final 150ms
  const fadeSamples = Math.floor(0.15 * sampleRate);
  for (let i = 0; i < fadeSamples; i++) {
    const k = i / fadeSamples;
    const idx = totalSamples - 1 - i;
    chL[idx] *= k;
    chR[idx] *= k;
  }

  return {
    audioBuffer: buffer,
    suggestedMarkers: chords.map((c, idx) => ({
      id: `demo-${idx}`,
      time: c.start,
      label: c.label,
    })),
  };
}
