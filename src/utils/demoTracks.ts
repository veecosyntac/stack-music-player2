import {TrackMeta} from '../types';

export const DEMO_TRACK_ID = 'demo-poster-check';
export const DEMO_CYRILLIC_ID = 'demo-cyrillic-translit';

export const DEMO_TRACKS: Array<{meta: TrackMeta; lrc: string; bpm: number}> = [
  {
    meta: {
      id: DEMO_TRACK_ID,
      title: 'Poster Check',
      artist: 'Built-In Preview',
      album: 'STACK Reference',
      year: '2026',
      duration: 28,
      isDemo: true,
      addedAt: 1,
    },
    bpm: 112,
    lrc: `[00:00.00]<00:00.00>Words <00:00.55>fill <00:01.10>the <00:01.55>entire <00:02.20>frame
[00:03.60]<00:03.60>Sharp <00:04.20>type <00:04.75>built <00:05.30>for <00:05.85>speed
[00:07.20]<00:07.20>Stack <00:07.80>every <00:08.40>single <00:09.00>line
[00:10.60]<00:10.60>Zero <00:11.20>blur <00:11.80>pure <00:12.40>motion
[00:14.00]<00:14.00>Portrait <00:14.70>or <00:15.20>wide <00:15.80>screen
[00:17.20]<00:17.20>Every <00:17.85>beat <00:18.45>locks <00:19.05>clean
[00:20.60]<00:20.60>Drop <00:21.15>your <00:21.65>local <00:22.25>audio <00:22.85>file
[00:24.20]<00:24.20>Let <00:24.75>the <00:25.25>lyrics <00:25.95>take <00:26.55>over`,
  },
  {
    meta: {
      id: DEMO_CYRILLIC_ID,
      title: 'Ночной Сигнал',
      artist: 'Built-In Preview (Cyrillic)',
      album: 'Offline Translit Check',
      year: '2026',
      duration: 24,
      isDemo: true,
      addedAt: 2,
    },
    bpm: 100,
    lrc: `[00:00.00]Свет горит над городом
[00:04.00]Мы слышим каждый звук
[00:08.00]Ночь рисует ритмы в небе
[00:12.00]Голос летит сквозь тишину
[00:16.00]Шаг за шагом к рассвету
[00:20.00]Слова держат весь экран`,
  },
];

/**
 * Generates a subtle WAV blob URL client-side for the built-in preview tracks
 * so HTML5 <audio> playback, scrubbing, loop, and 60fps word sync work identically
 * to any uploaded MP3/WAV/FLAC file.
 */
export function generatePreviewWavUrl(durationSec: number, bpm: number): string {
  const sampleRate = 22050;
  const numSamples = Math.floor(sampleRate * durationSec);
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, numSamples * 2, true);

  const beatSec = 60 / bpm;
  const freqs = [110, 130.81, 146.83, 164.81];

  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const beatPos = t % beatSec;
    const barIndex = Math.floor(t / (beatSec * 4)) % freqs.length;
    const rootFreq = freqs[barIndex];

    // Gentle muted pulse kick + warm harmonic pad
    const kickEnv = Math.exp(-beatPos * 14);
    const kickFreq = 52 + 85 * Math.exp(-beatPos * 26);
    const kick = Math.sin(2 * Math.PI * kickFreq * beatPos) * kickEnv * 0.24;

    const pad =
      (Math.sin(2 * Math.PI * rootFreq * t) * 0.08 +
        Math.sin(2 * Math.PI * rootFreq * 1.5 * t) * 0.045) *
      Math.min(1, t / 0.5) *
      Math.min(1, (durationSec - t) / 0.8);

    const hatEnv = Math.exp(-((t + beatSec * 0.5) % beatSec) * 38);
    const hat = (((Math.sin(i * 12.9898) * 43758.5453) % 1) * 2 - 1) * hatEnv * 0.02;

    const sample = Math.max(-0.95, Math.min(0.95, kick + pad + hat));
    view.setInt16(44 + i * 2, sample * 32767, true);
  }

  return URL.createObjectURL(new Blob([buffer], {type: 'audio/wav'}));
}
