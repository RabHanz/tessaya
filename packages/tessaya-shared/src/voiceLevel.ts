/**
 * Her voice's loudness for her mouth, read from the 16-bit mono samples she plays: the desk's player and the phone's
 * route both read it here, so every body opens its mouth on the same sound.
 */

/** Loudness of a run of mono 16-bit little-endian samples, 0..1. */
export const pcmLevel = (pcm: Uint8Array): number => {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let sum = 0;
  let count = 0;
  for (let i = 0; i + 2 <= pcm.length; i += 16) {
    const v = view.getInt16(i, true) / 32768;
    sum += v * v;
    count += 1;
  }
  return count === 0 ? 0 : Math.min(1, Math.sqrt(sum / count) * 3.2);
};

/** Her level is read every this long of sound, so the mouth follows syllables, not chunks. */
export const LEVEL_FRAME_MS = 40;

/**
 * Her voice as it is queued to a player that plays in order (the phone's route): each chunk is heard once what was
 * queued before it has played. `at` is her level at a moment, or null once nothing is left to hear.
 * shortcut: a clock from arrival, not the player's own; upgrade when the native player reports its position.
 */
export const makeVoiceLevels = (rate = 16_000) => {
  let frames: Array<{ readonly start: number; readonly end: number; readonly level: number }> = [];
  let heardUntil = 0;
  const step = Math.max(2, Math.round((rate * LEVEL_FRAME_MS) / 1000) * 2);
  return {
    push: (pcm: Uint8Array, now: number) => {
      let start = Math.max(now, heardUntil);
      for (let at = 0; at < pcm.length; at += step) {
        const part = pcm.subarray(at, at + step);
        const end = start + (part.length / 2 / rate) * 1000;
        frames.push({ start, end, level: pcmLevel(part) });
        start = end;
      }
      heardUntil = start;
    },
    /** She was cut off: what the player held goes with it. */
    flush: () => {
      frames = [];
      heardUntil = 0;
    },
    at: (now: number): number | null => {
      frames = frames.filter((f) => f.end > now);
      const f = frames[0];
      if (f === undefined) return null;
      return f.start <= now ? f.level : 0;
    },
  };
};
