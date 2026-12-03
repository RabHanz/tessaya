/**
 * Hears him over her voice from an echo-cancelled copy of the mic (Chromium's AEC3 on the desktop, which already has
 * her playback as its reference), so speakers behave like headphones for talk-over. The speech detector runs on the
 * clean copy; the raw mic frame the core hands `process` is only its clock.
 */
import type { EchoGuard, EchoVerdict } from "./echoGuard.ts";
import type { VadProvider } from "./types.ts";

/** A clean frame older than this means the copy stopped (closed, or the device went): nothing it says is trusted. */
const LIVE_MS = 250;
/** The canceller is still finding the delay when a stream opens: her first words leak through it (cf. the Tessel's 400 ms). */
const WARM_MS = 1_000;

export interface CleanEar extends EchoGuard {
  /** One echo-cancelled mic frame (16 kHz mono) heard at `atMs`. */
  readonly hear: (frame: Int16Array, atMs: number) => void;
}

export const createCleanEar = (vad: VadProvider): CleanEar => {
  let lastAt = Number.NEGATIVE_INFINITY;
  let openedAt = Number.POSITIVE_INFINITY;
  let speech = false;
  const live = (atMs: number) => atMs - lastAt <= LIVE_MS;
  const reset = () => {
    vad.reset();
    speech = false;
    lastAt = Number.NEGATIVE_INFINITY;
    openedAt = Number.POSITIVE_INFINITY;
  };
  return {
    hear: (frame, atMs) => {
      // A gap is a new stream: the detector's state is from before it.
      if (!live(atMs)) {
        reset();
        openedAt = atMs;
      }
      speech = vad.isSpeech(frame);
      lastAt = atMs;
    },
    process: (_mic, atMs): EchoVerdict => {
      const ready = live(atMs) && atMs - openedAt >= WARM_MS;
      return { ready, nearEnd: ready && speech, erleDb: 0 };
    },
    // Chromium has her playback already; nothing to learn here.
    reference: () => undefined,
    reset,
    state: () => ({ delayMs: 0, erleDb: 0, converged: lastAt > Number.NEGATIVE_INFINITY }),
  };
};
