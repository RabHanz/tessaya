/**
 * Her voice and face as the phone route brings them (hands-free, a Sleeve or AirPods): her phase for the island and
 * Talk, her level for her mouth, and the moods and gestures the room loop gives a Tessel's eyes, for her body here.
 */
import { LEVEL_FRAME_MS, makeVoiceLevels } from "@t3tools/tessaya-shared/voiceLevel";

import { herPhaseNow, setHerPhase } from "../island/herPhase";

/** Her level now, null once she has stopped; or a mood or gesture for her face. */
export type HerVoiceEvent =
  | { readonly level: number | null }
  | { readonly mood: string }
  | { readonly gesture: string };

/** After his turn, this long for her answer before Talk stops showing her thinking. */
const THINK_MS = 15_000;

const levels = makeVoiceLevels();
const listeners = new Set<(e: HerVoiceEvent) => void>();
let tick: ReturnType<typeof setInterval> | null = null;
let thinking: ReturnType<typeof setTimeout> | null = null;
const emit = (e: HerVoiceEvent) => {
  for (const l of listeners) l(e);
};

/** Each level, mood and gesture of hers from the route, while a body of hers is on screen. */
export const onHerVoice = (l: (e: HerVoiceEvent) => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const herVoice = {
  /** The loop opened or closed his turn: she listens, then thinks until her voice comes. */
  listening: (on: boolean) => {
    if (tick !== null) return;
    if (thinking !== null) clearTimeout(thinking);
    thinking = null;
    if (on) return setHerPhase("listening");
    if (herPhaseNow() !== "listening") return;
    setHerPhase("thinking");
    thinking = setTimeout(() => {
      thinking = null;
      if (herPhaseNow() === "thinking") setHerPhase("idle");
    }, THINK_MS);
  },
  /** A chunk of her voice handed to the player. */
  played: (pcm: Uint8Array) => {
    levels.push(pcm, Date.now());
    if (tick !== null) return;
    if (thinking !== null) clearTimeout(thinking);
    thinking = null;
    setHerPhase("speaking");
    tick = setInterval(() => {
      const level = levels.at(Date.now());
      emit({ level });
      if (level !== null) return;
      if (tick !== null) clearInterval(tick);
      tick = null;
      setHerPhase("idle");
    }, LEVEL_FRAME_MS);
  },
  /** She was cut off: her mouth closes on the next frame. */
  flushed: () => levels.flush(),
  face: (e: { readonly mood: string } | { readonly gesture: string }) => emit(e),
};
