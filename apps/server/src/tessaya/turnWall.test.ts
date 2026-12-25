import { it as effectIt } from "@effect/vitest";
import { skillFileText } from "@t3tools/tessaya-shared/skillLearning";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "vite-plus/test";

import { R1Brain, type RoomToolSet } from "../home/R1Brain.ts";
import type { R1Context } from "../home/R1Device.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import type { DeskData } from "./DeskTurn.ts";
import { brainTurn, type BrainReads, type RoomCall, type TurnNotes } from "./TessayaBrain.ts";
import { TessayaMemoryService } from "./TessayaMemoryService.ts";
import type { TurnEnvelope, TurnParts } from "./TessayaTurn.ts";
import {
  BRAIN_READS,
  DESK_DATA,
  ROOM_CONTEXT,
  ROOM_READS,
  TURN_PARTS,
  UNPLACED,
  ownTalk,
  roomRefusal,
  walled,
  type Hears,
  type Wall,
  type WallSpeaker,
} from "./turnWall.ts";

const OWNER: WallSpeaker = { member: "owner", assurance: 2, grants: null };
/** The owner's voice short of verified (a listen-level match, or placed by presence). */
const LIKELY: WallSpeaker = { member: "owner", assurance: 1, grants: null };
const adult = (machine: boolean): WallSpeaker => ({
  member: "sara",
  assurance: 2,
  grants: { role: "adult", machine },
});

// One of every field, each with words of its own, so a part that came through is seen by name.
const turnParts: Required<TurnParts> = {
  repair: "part repair",
  input: "part input",
  waiting: "part waiting",
  voice: "part voice",
  address: "part address",
  child: "part child",
  mood: "part mood",
  theirs: "part theirs",
  self: "part self",
  room: "part room",
  face: "part face",
  since: "part since",
  news: "part news",
  tone: "soft",
  vessel: "part vessel",
  here: "part here",
  live: "part live",
  handed: "part handed",
  talking: "part talking",
  board: "part board",
  lead: "part lead",
  standing: "part standing",
  matched: "part matched",
  ids: ["memory-1"],
  nameOnce: "part nameOnce",
  person: "part person",
  privateBlock: "part privateBlock",
  conversation: { key: "household", turns: [{ role: "user", content: "hi", vessel: "room" }] },
  preferences: { name: "Sam" },
  who: { member: null, name: "Ana", person: "person-1" },
  owner: "part owner",
};
const brainReads: Required<BrainReads> = {
  needs: { name: "tessaya_watch", text: "the deploy is stuck" },
  work: { name: "tessaya_work_now", text: "the billing session" },
  skills: "part skills",
  openers: "part openers",
  brain: "part brain",
};
const roomReads = {
  dictionary: [{ phrase: "BillingHub" }],
  followed: [{ entityId: "light.study" }],
  loop: [{ role: "user", content: "earlier" }],
};
const roomContext: Required<R1Context> = {
  heard: "part heard",
  privateBlock: "part privateBlock",
  owner: "part owner",
  history: [{ role: "user", content: "hi" }],
  devices: [{ entityId: "light.study", state: "on" }],
  lastAction: { id: "act-1" },
  automations: [{ id: "auto-1" }],
  memory: "part memory",
  feeling: "part feeling",
  self: "part self",
  tone: "soft",
  notice: "part notice",
  preferences: { name: "Sam" },
  people: [{ name: "Ana", said: "hello", preferences: {} }],
  voice: { speaker: { kind: "guest" } },
  now: "part now",
  work: "part work",
  brain: "part brain",
  skills: "part skills",
  openers: "part openers",
  persona: null,
  lead: undefined,
  switched: false,
  roster: "part roster",
  names: ["Freya"],
};
const deskData: Required<DeskData> = {
  frame: "part frame",
  persona: "part persona",
  context: "part context",
  text: "part text",
  memory: "part memory",
  feeling: "part feeling",
  tone: "soft",
  notice: "part notice",
  privateBlock: "part privateBlock",
  owner: "part owner",
  preferences: { name: "Sam" },
  conversation: [{ role: "user", content: "hi" }],
  notes: { brain: "", work: "", skills: "", openers: "" },
};

/** One test per source: what a voice nobody could place gets of it, and that the owner's is untouched. */
const sources = <T extends object>(name: string, wall: Wall<T>, sample: T) =>
  describe(`the wall, ${name}`, () => {
    it.each(Object.keys(sample) as Array<keyof T & string>)("%s", (key) => {
      const rule: Hears<unknown> = wall[key];
      for (const owner of [OWNER, LIKELY])
        expect(walled(wall, owner, sample)[key]).toBe(sample[key]);
      const guest = walled(wall, UNPLACED, sample)[key];
      if (typeof rule === "string") return expect(guest).toBe(sample[key]);
      // A tool-backed source is the role table's own answer to a guest for that tool.
      if (rule.tool !== null && roomRefusal(UNPLACED, null, rule.tool) === null)
        return expect(guest).toBe(sample[key]);
      expect(guest).toEqual(rule.without);
      expect(guest).not.toEqual(sample[key]);
    });
    it("has an entry for every field, and no entry without a field", () => {
      expect(Object.keys(wall).toSorted()).toEqual(Object.keys(sample).toSorted());
    });
  });

sources("TessayaTurn.begin", TURN_PARTS, turnParts);
sources("the brain's own reads", BRAIN_READS, brainReads);
sources("the room's own reads", ROOM_READS, roomReads);
sources("the room's context", ROOM_CONTEXT, roomContext);
sources("the desk's data", DESK_DATA, deskData);

const listed = (wall: Record<string, Hears<unknown>>) =>
  Object.entries(wall)
    .map(([key, rule]) => `${key}: ${typeof rule === "string" ? rule : (rule.tool ?? "placed")}`)
    .join(", ");

it("lists every source a turn is put together from and who may have it", () => {
  // A new source is added here on purpose, with who may have it: there is no other way into a turn.
  expect(listed(TURN_PARTS)).toBe(
    "repair: anyone, input: anyone, waiting: placed, voice: anyone, address: placed, child: placed, mood: anyone, theirs: placed, self: placed, room: placed, face: placed, since: placed, news: placed, tone: anyone, vessel: anyone, here: placed, live: placed, handed: tessaya_persona_handoff, talking: placed, board: placed, lead: placed, standing: placed, matched: placed, ids: placed, nameOnce: anyone, person: anyone, privateBlock: placed, conversation: talk, preferences: placed, who: anyone, owner: placed",
  );
  expect(listed(BRAIN_READS)).toBe(
    "needs: tessaya_watch, work: tessaya_work_now, skills: placed, openers: placed, brain: placed",
  );
  expect(listed(ROOM_READS)).toBe("dictionary: placed, followed: placed, loop: placed");
  expect(listed(ROOM_CONTEXT)).toBe(
    "heard: anyone, privateBlock: placed, owner: placed, history: talk, devices: home_state, lastAction: placed, automations: home_automations, memory: walled, feeling: walled, self: anyone, tone: anyone, notice: walled, preferences: placed, people: anyone, voice: anyone, now: anyone, work: tessaya_work_now, brain: placed, skills: placed, openers: placed, persona: anyone, lead: anyone, switched: anyone, roster: anyone, names: walled",
  );
  expect(listed(DESK_DATA)).toBe(
    "frame: placed, persona: anyone, context: placed, text: anyone, memory: walled, feeling: walled, tone: anyone, notice: walled, privateBlock: placed, owner: placed, preferences: placed, conversation: talk, notes: walled",
  );
});

it("a part with no entry is left out, never handed on", () => {
  const more = { ...brainReads, extra: "not listed" };
  expect(walled(BRAIN_READS as Wall<typeof more>, OWNER, more)).toEqual(brainReads);
});

it("the role table answers for a tool-backed source: a guest may have a lamp's state, never the automations", () => {
  const guest = walled(ROOM_CONTEXT, UNPLACED, roomContext);
  expect(guest.devices).toBe(roomContext.devices);
  expect(guest.automations).toBeNull();
});

it("a member who is not the owner gets the owner's work only with the machine grant, as the tool answers them", () => {
  expect(walled(BRAIN_READS, adult(false), brainReads)).toMatchObject({ needs: null, work: null });
  expect(walled(BRAIN_READS, adult(true), brainReads)).toEqual(brainReads);
});

it("a voice nobody could place reads back only what unplaced turns left on its own vessel", () => {
  const lines = [
    { role: "user", content: "the owner's line", vessel: "room" },
    { role: "user", content: "a guest in the hall", vessel: "hall", unplaced: true },
    { role: "user", content: "a guest here", vessel: "room", unplaced: true },
    { role: "assistant", content: "her reply to the guest here", vessel: "room", unplaced: true },
    { role: "assistant", content: "kept before the mark" },
  ];
  expect(ownTalk(UNPLACED, "room", lines).map((l) => l.content)).toEqual([
    "a guest here",
    "her reply to the guest here",
  ]);
  for (const placed of [OWNER, LIKELY, adult(false)])
    expect(ownTalk(placed, "room", lines)).toBe(lines);
});

// The brain's own reads on the real path: `brainTurn`, with a vessel that hands on its notes as they come.
const SOUL = "wall-soul";
const guestVoice = { kind: "guest", personId: null, verified: false, inherited: false } as const;
const ownerVoice = { kind: "owner", personId: "owner", verified: true, inherited: false } as const;
const toolSet = (): RoomToolSet => ({
  specs: [],
  run: (name) =>
    Effect.succeed({
      text:
        name === "tessaya_watch"
          ? "NEEDS the deploy is stuck"
          : name === "tessaya_work_now"
            ? "WORK the billing session"
            : "found",
      isError: false,
    }),
});
const ask = Effect.fn("turnWall.test.ask")(function* (
  tools: RoomToolSet,
  speaker: WallSpeaker,
  voice: TurnEnvelope["speaker"],
  options: { readonly text?: string; readonly lookup?: string } = {},
) {
  let sent = "";
  const calls: Array<RoomCall> = [];
  const brain = R1Brain.of({
    route: Effect.succeed("subscription"),
    subscription: () => Stream.empty,
    warm: () => Effect.void,
    converse: () => Stream.empty,
    session: (turn) =>
      Stream.unwrap(
        Effect.gen(function* () {
          sent = turn.user;
          if (options.lookup !== undefined)
            yield* turn.run("tessaya_sessions", { say: options.lookup });
          return Stream.make("Done.");
        }),
      ),
  });
  yield* brainTurn(
    {
      system: "",
      tools,
      device: "wall-room",
      hold: () => (call) => call,
      gather: Effect.succeed({
        turn: {
          vessel: { kind: "device" as const, id: "wall-room" },
          text: options.text ?? "what are the agents working on right now?",
          persona: SOUL,
          speaker: voice,
        },
        speaker,
        names: [],
        user: (n: TurnNotes) => [n.work, n.skills, n.openers, n.brain].join("\n"),
        readBefore: [],
        own: [],
        finish: () => Effect.void,
      }),
    },
    brain,
    () => undefined,
    "session",
    calls,
  );
  return {
    sent,
    read: calls.filter((c) => c.status === "read before the turn").map((c) => c.name),
  };
});

const skill = {
  sourceRef: "skill:export-invoices",
  text: skillFileText({
    slug: "export-invoices",
    when: "export the invoices",
    apps: [],
    tools: [],
    persona: null,
    project: null,
    verified: true,
    evidence: "11 calls -> 2",
    body: "Open File, then Export, then pick CSV.",
  }),
};
const ownersThings = Layer.mergeAll(
  Layer.mock(TessayaMemoryService)({
    origin: "test",
    list: () => Effect.succeed([skill] as never),
  }),
  ServerSettingsService.layerTest({
    brainEscalation: { rules: [{ when: "coding questions", then: "opus" }] },
  }),
);
const EXPORT = "export the invoices please";
const OPENER = "Opening the ledger for you.";

effectIt.effect(
  "a voice nobody could place gets none of the owner's work, skills, past lines or Opus rules, and the trace shows none",
  () =>
    Effect.gen(function* () {
      const tools = toolSet();
      const guest = yield* ask(tools, UNPLACED, guestVoice, { text: EXPORT });
      expect(guest.sent).not.toContain("NEEDS");
      expect(guest.sent).not.toContain("WORK");
      expect(guest.sent).not.toContain("pick CSV");
      expect(guest.sent).not.toContain("coding questions");
      expect(guest.read).toEqual([]);
    }).pipe(Effect.provide(ownersThings)),
);

effectIt.effect(
  "an owner turn fills the kept reads, the skills and her past lines; a guest turn right after gets none of them",
  () =>
    Effect.gen(function* () {
      const tools = toolSet();
      const owner = yield* ask(tools, OWNER, ownerVoice, { text: EXPORT, lookup: OPENER });
      expect(owner.sent).toContain("What needs him (tessaya_watch), live as of this turn: NEEDS");
      expect(owner.sent).toContain("WORK the billing session");
      expect(owner.sent).toContain("pick CSV");
      expect(owner.sent).toContain("coding questions");
      expect(owner.read).toEqual(["tessaya_watch", "tessaya_work_now"]);
      // The same tool set and vessel within the 30 s the reads are kept, and the same soul's past lines.
      const guest = yield* ask(tools, UNPLACED, guestVoice, { text: EXPORT });
      expect(guest.sent.trim()).toBe("");
      expect(guest.read).toEqual([]);
      // The owner again: nothing the guest's turn did took any of it away.
      const again = yield* ask(tools, OWNER, ownerVoice, { text: EXPORT });
      expect(again.sent).toContain(JSON.stringify(OPENER));
      expect(again.sent).toContain("NEEDS");
    }).pipe(Effect.provide(ownersThings)),
);

effectIt.effect(
  "a guest turn first, then the owner's: the owner's message is whole, for a verified and for a likely voice",
  () =>
    Effect.gen(function* () {
      const alone = yield* ask(toolSet(), OWNER, ownerVoice, { text: EXPORT });
      const tools = toolSet();
      yield* ask(tools, UNPLACED, guestVoice, { text: EXPORT });
      const after = yield* ask(tools, OWNER, ownerVoice, { text: EXPORT });
      expect(after.sent).toBe(alone.sent);
      expect(after.read).toEqual(["tessaya_watch", "tessaya_work_now"]);
      const likely = yield* ask(
        tools,
        LIKELY,
        { ...ownerVoice, verified: false },
        { text: EXPORT },
      );
      expect(likely.sent).toBe(alone.sent);
    }).pipe(Effect.provide(ownersThings)),
);

effectIt.effect(
  "an adult of the home gets the owner's work lines with the machine grant, and none without it",
  () =>
    Effect.gen(function* () {
      const sara = { kind: "saved", personId: "sara", verified: true, inherited: false } as const;
      const tools = toolSet();
      const without = yield* ask(tools, adult(false), sara);
      expect(without.sent).not.toContain("WORK");
      expect(without.read).toEqual([]);
      const granted = yield* ask(tools, adult(true), sara);
      expect(granted.sent).toContain("WORK the billing session");
      expect(granted.read).toEqual(["tessaya_watch", "tessaya_work_now"]);
    }),
);
