/**
 * The wall (25 Dec): everything the server puts into a turn by itself passes here, and the gate asks who is speaking.
 * A voice nobody could place gets nothing of the owner's. Each context a turn is put together from has one record
 * below with an entry per field, so a new field without an entry does not compile; no entry is a right of its own: a
 * tool-backed one is the role table's answer for that tool (`roomRefusal`), as the model's own call would get.
 */
import {
  OWNER_MEMBER_ID,
  type Assurance,
  type MemberRole,
} from "@t3tools/tessaya-shared/household";
import { principalRefusal } from "@t3tools/tessaya-shared/trust";

import type { R1Context } from "../home/R1Device.ts";
import type { DeskData } from "./DeskTurn.ts";
import type { BrainReads } from "./TessayaBrain.ts";
import type { TurnParts } from "./TessayaTurn.ts";

/**
 * Why a room turn may not use this tool, or null. Only a guest's voice or a member other than the owner is narrowed; a
 * voice that names nobody we know is a guest.
 */
export const roomRefusal = (
  origin: {
    readonly member?: string | null | undefined;
    readonly assurance?: Assurance | undefined;
  },
  grants: {
    readonly role: MemberRole;
    readonly machine: boolean;
    readonly quietNow?: boolean | undefined;
  } | null,
  tool: string,
  input?: unknown,
): string | null =>
  origin.member === undefined || origin.member === OWNER_MEMBER_ID
    ? null
    : principalRefusal(
        {
          role: grants?.role ?? "guest",
          machine: grants?.machine ?? false,
          assurance: origin.assurance ?? 0,
          ...(grants?.quietNow === true ? { quiet: true } : {}),
        },
        tool,
        input,
      );

/** Who the wall takes a turn's speaker for: `turnIdentity`, and a member's grants. A null member is nobody we could place. */
export interface WallSpeaker {
  readonly member: string | null;
  readonly assurance: Assurance;
  readonly grants: Parameters<typeof roomRefusal>[1];
}

/** A turn the room hears with a voice nobody could place in it: the wall holds for the whole turn. */
export const UNPLACED: WallSpeaker = { member: null, assurance: 0, grants: null };

/** Who may have one part of a turn. */
export type Hears<V> =
  /** Hers, the moment's or this turn's own: the time, who answers, the words just said. */
  | "anyone"
  /** Put together from parts that were walled where they were read (`TURN_PARTS`, `BRAIN_READS`). */
  | "walled"
  /** The conversation: read through `ownTalk`, so a voice nobody could place has only its own lines. */
  | "talk"
  /** Someone's own (`tool` null: any placed voice), or what the role table lets the speaker ask `tool` for; else `without`. */
  | { readonly tool: string | null; readonly without: V };

export type Wall<T> = { readonly [K in keyof T]-?: Hears<T[K]> };

/** Someone's own, the owner's or the speaker's: a voice nobody could place gets `without`. */
const placed = <V>(without: V) => ({ tool: null, without });
/** What the role table lets whoever speaks ask `tool` for. */
const asks = <V>(tool: string, without: V) => ({ tool, without });

export const mayHear = (rule: Hears<unknown>, who: WallSpeaker): boolean =>
  typeof rule === "string" ||
  (rule.tool === null ? who.member !== null : roomRefusal(who, who.grants, rule.tool) === null);

/** The parts this speaker may have: every other one is its entry's `without`, and one with no entry is left out. */
export const walled = <T extends object>(wall: Wall<T>, who: WallSpeaker, parts: T): T => {
  const out: Partial<T> = {};
  for (const key of Object.keys(parts) as Array<keyof T>) {
    const rule: Hears<T[keyof T]> | undefined = wall[key];
    if (rule === undefined) continue;
    out[key] = typeof rule === "string" || mayHear(rule, who) ? parts[key] : rule.without;
  }
  return out as T;
};

/**
 * The kept lines a speaker may read: all of them once placed. A voice nobody could place reads only what unplaced
 * turns left on this same vessel; a line that does not say so (kept before the mark, or the loop's own) is withheld.
 */
export const ownTalk = <
  L extends { readonly vessel?: string | undefined; readonly unplaced?: boolean | undefined },
>(
  who: WallSpeaker,
  vessel: string,
  lines: ReadonlyArray<L>,
): ReadonlyArray<L> =>
  who.member !== null ? lines : lines.filter((l) => l.unplaced === true && l.vessel === vessel);

/** `TessayaTurn.begin`: what every vessel's turn reads of memory, mood, the conversation and the moment. */
export const TURN_PARTS: Wall<TurnParts> = {
  repair: "anyone",
  input: "anyone",
  waiting: placed(""),
  voice: "anyone",
  // It names the owner's form of address to forbid it, and no persona's own text carries that word.
  address: placed(""),
  child: placed(""),
  mood: "anyone",
  theirs: placed(""),
  self: placed(""),
  room: placed(""),
  face: placed(""),
  since: placed(""),
  news: placed(""),
  tone: "anyone",
  // The vessel in front of whoever speaks; `here` adds who is home and her other bodies.
  vessel: "anyone",
  here: placed(""),
  live: placed(""),
  handed: asks("tessaya_persona_handoff", ""),
  talking: placed(""),
  board: placed(""),
  lead: placed(""),
  standing: placed(""),
  matched: placed(""),
  ids: placed([]),
  nameOnce: "anyone",
  // A guest's own line from the people graph, by their voice.
  person: "anyone",
  privateBlock: placed(""),
  conversation: "talk",
  preferences: placed({}),
  who: "anyone",
  owner: placed(""),
};

/** `brainTurn`: what the brain reads beside the vessel, for every vessel. */
export const BRAIN_READS: Wall<BrainReads> = {
  needs: asks("tessaya_watch", null),
  work: asks("tessaya_work_now", null),
  skills: placed(""),
  openers: placed(""),
  brain: placed(""),
};

/** `r1Gather`: the room's own reads that are not a field of its context by themselves. */
export const ROOM_READS: Wall<{
  readonly dictionary: ReadonlyArray<unknown>;
  readonly followed: ReadonlyArray<unknown>;
  readonly loop: ReadonlyArray<unknown>;
}> = {
  // The owner's names for projects and people; persona and body names are hers and stay.
  dictionary: placed([]),
  // The devices of the last thing done in the house: from what the owner did, not from these words.
  followed: placed([]),
  // What the room heard, as the loop kept it: its lines do not say who spoke.
  loop: placed([]),
};

/** `r1Gather`: the room's turn, for the tools route, the acts form and the subscription form. */
export const ROOM_CONTEXT: Wall<R1Context> = {
  heard: "anyone",
  privateBlock: placed(""),
  owner: placed(""),
  history: "talk",
  // What in the house matches the words just said: a guest may ask the house for a lamp's state.
  devices: asks("home_state", []),
  lastAction: placed(null),
  automations: asks("home_automations", null),
  memory: "walled",
  feeling: "walled",
  self: "anyone",
  tone: "anyone",
  notice: "walled",
  preferences: placed({}),
  // Each one's name, words and own preferences this turn; with a voice nobody could place among them, `UNPLACED`.
  people: "anyone",
  voice: "anyone",
  now: "anyone",
  work: asks("tessaya_work_now", ""),
  brain: placed(""),
  skills: placed(""),
  openers: placed(""),
  persona: "anyone",
  lead: "anyone",
  switched: "anyone",
  roster: "anyone",
  names: "walled",
};

/** `deskData`: the desk's turn, and a phone's or a carried one through it. */
export const DESK_DATA: Wall<DeskData> = {
  frame: placed(""),
  persona: "anyone",
  // What the desktop sees: the owner's window in front.
  context: placed(""),
  text: "anyone",
  memory: "walled",
  feeling: "walled",
  tone: "anyone",
  notice: "walled",
  privateBlock: placed(""),
  owner: placed(""),
  preferences: placed({}),
  conversation: "talk",
  notes: "walled",
};
