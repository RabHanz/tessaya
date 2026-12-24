/**
 * What her character does on the companion surfaces (the desktop mascot, her face in the pill, a phone): one cue per
 * change of state, never a loop, so a surface draws nothing at rest. The names are the Character Studio's
 * (apps/web/public/companion/rig.js).
 */
import type { TessayaSessionState } from "@t3tools/tessaya-contracts";

import { faceFor, renderFor, VESSELS, type PropState } from "./expressionMap.ts";
import { drawnAs } from "./formMorph.ts";
import type { TurnPhase } from "./voiceTurn.ts";

/** Lively: every reaction and an occasional wander. Calm (default): reactions without the extra acts. Important
 * only: still except for her replies, finished or failed jobs and what needs him (after Taby's "Important only"). */
export type CompanionMotion = "lively" | "calm" | "important";
export const COMPANION_MOTIONS: ReadonlyArray<CompanionMotion> = ["lively", "calm", "important"];
export const parseCompanionMotion = (value: unknown): CompanionMotion =>
  COMPANION_MOTIONS.includes(value as CompanionMotion) ? (value as CompanionMotion) : "calm";

export type CompanionMoment =
  | "rest"
  | "listening"
  | "thinking"
  | "speaking"
  | "done"
  | "failed"
  | "needs"
  | "asleep";

export interface CompanionCue {
  readonly expression: string;
  /** A short act played once. */
  readonly clip?: string;
  /** A short burst (sparkle, sweat). */
  readonly fx?: string;
  /** How strongly her face shows it, 0 to 1; unset is the rig's own default. */
  readonly intensity?: number;
  /** The prop her mood brings; null puts the mood's prop away; unset leaves props as they are. */
  readonly prop?: string | null;
}

/** Gestures named after one of the rig's loops, as the one-off act that shows them. */
const RIG_GESTURE: Readonly<Record<string, string>> = {
  think: "lookAway",
  bounce: "hop",
  dizzy: "wobble",
};
/** A brain mood as the rig draws it (the mascot's manifest); a word the rig has by name passes through. */
export const rigMoodOf = (mood: string): string =>
  VESSELS.mascot.face.includes(mood) ? mood : (faceFor(VESSELS.mascot, mood) ?? mood);
export const rigGestureOf = (gesture: string): string =>
  Object.hasOwn(RIG_GESTURE, gesture) ? RIG_GESTURE[gesture]! : gesture;

/** A mood weaker than this (TessayaMood intensity, 0 to 1) is her plain rest. */
const MOOD_SHOWN = 0.2;

/** Her mood as a face she wears: its strength, and the prop it brings (null puts a mood's prop away). */
export interface MoodFace {
  readonly expression: string;
  readonly intensity: number;
  readonly prop: string | null;
}

/**
 * Her spine mood (TessayaMood's label and intensity) as her face at rest: a mild mood shows mild, a strong one in full.
 * Steps of a tenth, so a small drift between turns redraws nothing. What's going on (`state`) may bring a prop to any
 * face, her plain one too. Null is her plain rest with nothing to hold.
 */
export const restFaceOf = (
  label: string,
  intensity: number,
  state: PropState = {},
): MoodFace | null => {
  if (!/^[a-z]{2,20}$/.test(label) || label === "neutral" || intensity < MOOD_SHOWN) {
    const prop = renderFor(VESSELS.mascot, "neutral", 0, state).prop ?? null;
    return prop === null ? null : { expression: "neutral", intensity: 0.85, prop };
  }
  const shown = renderFor(VESSELS.mascot, label, intensity, state);
  return {
    expression: shown.face ?? rigMoodOf(label),
    intensity: Math.round((0.45 + 0.55 * Math.min(1, intensity)) * 10) / 10,
    prop: shown.prop ?? null,
  };
};

const CUES: Readonly<Record<CompanionMoment, CompanionCue>> = {
  rest: { expression: "neutral" },
  listening: { expression: "attentive", clip: "leanIn" },
  thinking: { expression: "thinking" },
  speaking: { expression: "neutral" },
  done: { expression: "proud", clip: "hop", fx: "sparkle" },
  failed: { expression: "concerned", fx: "sweat" },
  needs: { expression: "curious", clip: "raiseHand" },
  asleep: { expression: "asleep" },
};

/** Moments that are worth a reaction even in Important only. */
const IMPORTANT = new Set<CompanionMoment>([
  "rest",
  "speaking",
  "done",
  "failed",
  "needs",
  "asleep",
]);
/** Acts Calm keeps: the ones that tell him something happened. */
const CALM_ACTS = new Set<CompanionMoment>(["done", "needs"]);

/** The pill's phase as her moment; null leaves her as she is (dictation and its confirmations are his, not hers). */
export const momentOf = (phase: TurnPhase): CompanionMoment | null => {
  switch (phase) {
    case "listening":
      return "listening";
    case "thinking":
    case "working":
      return "thinking";
    case "speaking":
      return "speaking";
    case "error":
      return "failed";
    case "idle":
    case "ended":
    case "muted":
      return "rest";
    case "dictating":
    case "done":
      return null;
  }
};

/** Moments that say nothing of their own, so her face is her mood's: at rest, and while she speaks. */
const MOOD_MOMENTS = new Set<CompanionMoment>(["rest", "speaking"]);

/**
 * The cue for a moment at the motion level set; null means she stays exactly as she is. `mood` is her one mood from the
 * spine (restFaceOf), worn at rest and while she speaks; without one she is plain, with any mood's prop put away.
 */
export const cueFor = (
  moment: CompanionMoment,
  motion: CompanionMotion,
  mood: MoodFace | null = null,
): CompanionCue | null => {
  const cue = CUES[moment];
  if (MOOD_MOMENTS.has(moment)) return { ...cue, prop: null, ...mood };
  if (motion === "lively") return cue;
  if (motion === "important" && !IMPORTANT.has(moment)) return null;
  if (CALM_ACTS.has(moment)) return cue;
  return {
    expression: cue.expression,
    ...(motion === "calm" && cue.fx !== undefined ? { fx: cue.fx } : {}),
  };
};

/** Only Lively wanders; Calm and Important only stay where he put her. */
export const wanders = (motion: CompanionMotion): boolean => motion === "lively";

/** Her face in the pill shows only while he is talking to her, and not while the desktop mascot is on. */
export const islandFaceShows = (input: {
  readonly phase: TurnPhase;
  readonly faceOn: boolean;
  readonly mascotOn: boolean;
}): boolean =>
  input.faceOn &&
  !input.mascotOn &&
  (input.phase === "listening" ||
    input.phase === "thinking" ||
    input.phase === "working" ||
    input.phase === "speaking");

export interface JobSnapshot {
  readonly id: string;
  readonly title: string;
  readonly state: TessayaSessionState;
  /** The persona leading it (a pack id), when the server says. */
  readonly lead?: string;
}

/** Jobs whose lead persona changed since the last read: one persona handing work to another. */
export const jobLeadMoves = (
  prev: ReadonlyArray<JobSnapshot> | null,
  next: ReadonlyArray<JobSnapshot>,
): ReadonlyArray<{ readonly from: string; readonly to: string; readonly title: string }> => {
  if (prev === null) return [];
  const before = new Map(prev.map((job) => [job.id, job.lead]));
  return next.flatMap((job) => {
    const from = before.get(job.id);
    return from === undefined || job.lead === undefined || from === job.lead
      ? []
      : [{ from, to: job.lead, title: job.title }];
  });
};

const JOB_MOMENT: Partial<Record<TessayaSessionState, CompanionMoment>> = {
  done_unseen: "done",
  failed: "failed",
  needs_approval: "needs",
  needs_input: "needs",
};

/**
 * What changed between two reads of the jobs, as moments: a job that just finished, failed or started waiting for him.
 * The first read (prev null) is what was already there, so it says nothing. `lead` is whose job it is, when known.
 */
export const jobMoments = (
  prev: ReadonlyArray<JobSnapshot> | null,
  next: ReadonlyArray<JobSnapshot>,
): ReadonlyArray<{
  readonly moment: CompanionMoment;
  readonly title: string;
  readonly lead?: string;
}> => {
  if (prev === null) return [];
  const before = new Map(prev.map((job) => [job.id, job.state]));
  return next.flatMap((job) => {
    const moment = JOB_MOMENT[job.state];
    if (moment === undefined || before.get(job.id) === job.state) return [];
    // Done to done_unseen and back are the same news.
    if (moment === JOB_MOMENT[before.get(job.id) ?? "idle"]) return [];
    return [{ moment, title: job.title, ...(job.lead === undefined ? {} : { lead: job.lead }) }];
  });
};

/** Her own small wishes as her desk character plays them (deskActs.ts, mascotPage `wish`): silent, on her own edge. */
export const WISH_ACTS = ["sit", "turnAway", "lean", "walk", "dance"] as const;
export type WishAct = (typeof WISH_ACTS)[number];
export const isWishAct = (value: string): value is WishAct =>
  (WISH_ACTS as ReadonlyArray<string>).includes(value);

/**
 * The body a persona wears, from her persona record (SPINE-UNIFY §10, P3): `persona` names the studio's preset
 * (bodies.js TCS.PERSONAS, "custom" for one the studio has no preset for), and the record's character, as its forms
 * draw it (formMorph PERSONA_FORMS), and traits win.
 */
export interface PersonaBody {
  readonly persona: string;
  readonly character?: string;
  readonly traits?: Readonly<Record<string, number>>;
}

const STUDIO_PRESETS = new Set(["tessaya", "freya", "alfred", "sebastian"]);

/** A persona (its name or id, any case) in the roster, as the body the mascot, the pill and the phone's stage draw. */
export const bodyOf = (
  personas: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly character?: string | undefined;
    readonly traits?: Readonly<Record<string, number>> | undefined;
  }>,
  chosen: string,
): PersonaBody => {
  const key = chosen.toLowerCase();
  const p = personas.find((x) => x.id === key || x.name.toLowerCase() === key);
  const preset = STUDIO_PRESETS.has(key) ? key : "custom";
  return {
    persona: preset,
    ...(p?.character === undefined ? {} : { character: drawnAs(p.character) }),
    ...(p?.traits === undefined ? {} : { traits: p.traits }),
  };
};

/** What the desktop mascot can be asked to do (the device registry's `mascot.do`): a gesture, a funny moment, a place. */
export const MASCOT_ACTS = [
  "hop",
  "wave",
  "nod",
  "funny",
  "signature",
  "sneeze",
  "yawn",
  "dizzy",
  "doubleTake",
  "slip",
  "flat",
  "hang",
  "peek",
  "window",
  "taskbar",
  "otherScreen",
  ...WISH_ACTS,
] as const;
export type MascotAct = (typeof MASCOT_ACTS)[number];
export const isMascotAct = (value: unknown): value is MascotAct =>
  typeof value === "string" && (MASCOT_ACTS as ReadonlyArray<string>).includes(value);
