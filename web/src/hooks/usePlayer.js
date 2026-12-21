import { useEffect, useState } from 'react';

/** Steps per second at each speed. */
export const SPEEDS = [
  { label: 'Slow', perSecond: 2 },
  { label: 'Normal', perSecond: 6 },
  { label: 'Fast', perSecond: 25 },
  { label: 'Fastest', perSecond: 120 },
];

/**
 * Play / pause / step through `count` steps (FR-VIS-3). index -1 means "before the first step".
 * Reset whenever `resetKey` changes (a new trace).
 *
 * @param {number} count
 * @param {unknown} resetKey
 */
export function usePlayer(count, resetKey) {
  const [index, setIndex] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1); // index into SPEEDS
  const [lastKey, setLastKey] = useState(resetKey);

  // A new trace: back to the start (adjusting state during render, as React recommends).
  if (lastKey !== resetKey) {
    setLastKey(resetKey);
    setIndex(-1);
    setPlaying(false);
  }

  // Playing stops by itself on the last step: no timer runs there.
  const running = playing && index < count - 1;

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(
      () => setIndex((i) => Math.min(i + 1, count - 1)),
      1000 / SPEEDS[speed].perSecond,
    );
    return () => clearInterval(timer);
  }, [running, speed, count]);

  const clamp = (i) => Math.max(-1, Math.min(count - 1, i));
  /** Any move by hand pauses, so playback never resumes on its own. */
  const moveTo = (i) => {
    setPlaying(false);
    setIndex(clamp(i));
  };

  return {
    index,
    playing: running,
    speed,
    setSpeed,
    seek: moveTo,
    play: () => {
      if (index >= count - 1) setIndex(-1); // at the end: play again from the start
      setPlaying(true);
    },
    pause: () => setPlaying(false),
    step: () => moveTo(index + 1),
    back: () => moveTo(index - 1),
    reset: () => moveTo(-1),
  };
}

/** True when the OS asks for reduced motion; follows changes live. */
export function usePrefersReducedMotion() {
  const query = '(prefers-reduced-motion: reduce)';
  const [reduced, setReduced] = useState(() => window.matchMedia?.(query).matches ?? false);
  useEffect(() => {
    const media = window.matchMedia?.(query);
    if (!media) return;
    const onChange = () => setReduced(media.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);
  return reduced;
}
