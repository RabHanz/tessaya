import { it as effectIt } from "@effect/vitest";
import { AGENT_PROMPT } from "@t3tools/tessaya-shared/agentPrompt";
import { createHandsBroker } from "@t3tools/tessaya-shared/remoteHands";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { expect } from "vite-plus/test";

import { R1Brain, type SessionToolTurn } from "../home/R1Brain.ts";
import { TessayaRecordService } from "./TessayaRecordService.ts";
import { deskTurnStream } from "./DeskTurn.ts";
import { TessayaTurn, type TurnEnvelope, type WhoIsHome } from "./TessayaTurn.ts";
import { UNPLACED, type WallSpeaker } from "./turnWall.ts";
import { type PersonaLayer, PersonaLayers } from "./PersonaLayers.ts";
import { TessayaMood } from "./TessayaMood.ts";
import { TessayaOneShot } from "./TessayaOneShot.ts";
import { TessayaPrivateMemoryService } from "./TessayaPrivateMemoryService.ts";

const run = (
  ownMachine: boolean,
  layers: Array<PersonaLayer> = [],
  home: ReadonlyArray<WhoIsHome> = [],
  reply: (turn: SessionToolTurn) => Stream.Stream<string> = () => Stream.make("It's Notepad. "),
  /** Who the pipeline took the speaker for (`TurnContext.speaker`). */
  speaker: WallSpeaker = { member: "owner", assurance: 2, grants: null },
) =>
  Effect.gen(function* () {
    const seen: Array<SessionToolTurn> = [];
    const touched: Array<string> = [];
    const begun: Array<TurnEnvelope> = [];
    const ran: Array<{ name: string; input: unknown }> = [];
    const asked: Array<{ role: string; feature: string; model?: string; persona?: string }> = [];
    const sealed: Array<{ text: string; typed: boolean }> = [];
    const moods: Array<unknown> = [];
    const hands = createHandsBroker({ now: () => 0, newId: () => "c1" });
    // The desktop is listening and offers its screen.
    void hands.take(1, [
      { name: "screen_capture", description: "his screen", input_schema: { type: "object" } },
    ]);
    const said = yield* deskTurnStream(
      {
        text: "what's on my screen?",
        context: "the window he is using (data): Notepad",
        claudeBinary: "C:\\claude.exe",
        words: [
          { text: "what's", p: 0.98 },
          { text: "on", p: null },
        ],
        recogniser: "parakeet-tdt-0.6b-v3-Q8_0",
      },
      {
        specs: [
          {
            name: "home_do",
            description: "change a home device",
            input_schema: { type: "object" },
          },
          { name: "home_find", description: "find a device", input_schema: { type: "object" } },
          {
            name: "tessaya_memory_remember",
            description: "remember",
            input_schema: { type: "object" },
          },
        ],
        run: (name, input) =>
          Effect.sync(() => {
            ran.push({ name, input });
            return { text: "done", isError: false };
          }),
      },
      ownMachine,
      hands,
    ).pipe(
      Stream.runCollect,
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(
            R1Brain,
            R1Brain.of({
              route: Effect.succeed("subscription"),
              subscription: () => Stream.empty,
              converse: () => Stream.empty,
              warm: () => Effect.void,
              session: (turn) => {
                seen.push(turn);
                return reply(turn);
              },
            }),
          ),
          Layer.mock(TessayaTurn)({
            begin: (turn) =>
              Effect.sync(() => {
                touched.push("begin");
                begun.push(turn);
              }).pipe(
                Effect.as({
                  block: "he likes short answers",
                  feeling: "",
                  tone: null,
                  ids: [],
                  privateBlock: "",
                  conversation: {
                    key: "household",
                    turns: [{ role: "user", content: "hi", vessel: "R1" }],
                  },
                  preferences: {},
                  who: { member: null, name: null },
                  speaker,
                }),
              ),
            end: () => Effect.sync(() => touched.push("end")).pipe(Effect.as(null)),
            whoIsHome: Effect.succeed(home),
          }),
          Layer.mock(TessayaRecordService)({
            append: () => Effect.sync(() => touched.push("record")) as never,
          }),
          Layer.succeed(PersonaLayers, { all: layers }),
          Layer.mock(TessayaPrivateMemoryService)({
            remember: (input) =>
              Effect.sync(() => {
                sealed.push({ text: input.text, typed: input.turn.typed });
                return { stored: true, whose: "owner", reason: null };
              }),
          }),
          Layer.mock(TessayaMood)({
            note: (persona, event, member) =>
              Effect.sync(() => void moods.push([persona, event, member])),
            heard: (persona, _timeZone, member) =>
              Effect.sync(() => void moods.push([persona, "heard", member])),
          }),
          Layer.succeed(
            TessayaOneShot,
            TessayaOneShot.of({
              run: (input) =>
                Effect.sync(() => {
                  asked.push({
                    role: input.role,
                    feature: input.feature,
                    ...(input.model === undefined ? {} : { model: input.model }),
                    ...(input.attribution?.persona === undefined
                      ? {}
                      : { persona: input.attribution.persona }),
                  });
                  return { text: "Mm.", mood: "happy" } as never;
                }),
            }),
          ),
        ),
      ),
    );
    return {
      said: [...said].filter((w) => typeof w === "string").join(""),
      events: [...said],
      turn: seen[0],
      touched,
      begun,
      asked,
      sealed,
      moods,
      ran,
    };
  });

effectIt.effect(
  "his sentence at the desk reaches the one brain with memory, the conversation from any vessel and the desktop's hands",
  () =>
    Effect.gen(function* () {
      const { said, turn: seenTurn, begun } = yield* run(true);
      const turn = seenTurn!;
      // His words' confidences reach transcript repair, judged on that recogniser's bounds.
      expect(begun[0]).toMatchObject({
        words: [
          { text: "what's", p: 0.98 },
          { text: "on", p: null },
        ],
        recogniser: "parakeet-tdt-0.6b-v3-Q8_0",
        // names the turn, so the memories it uses are kept as used (`markUsed`)
        turnRef: expect.stringMatching(/^[\da-f-]{36}$/),
      });
      expect(said).toBe("It's Notepad. ");
      expect(turn.system.startsWith(AGENT_PROMPT)).toBe(true);
      expect(turn.vessel).toBe("desktop");
      expect(turn.user).toContain("Notepad");
      expect(turn.user).toContain("he likes short answers");
      expect(turn.user).toContain('"vessel":"R1"');
      expect(turn.tools.map((t) => t.name)).toContain("screen_capture");
      expect(turn.builtins?.tools).toContain("Bash");
      expect(turn.builtins?.binary).toBe("C:\\claude.exe");
    }),
);

effectIt.effect(
  "a voice nobody could place at the desk is told neither the owner's window in front nor how the owner frames a job; the owner's message is as before",
  () =>
    Effect.gen(function* () {
      const his = (yield* run(true)).turn!.user;
      for (const speaker of [
        { member: "owner", assurance: 2, grants: null } as const,
        { member: "owner", assurance: 1, grants: null } as const,
      ])
        expect((yield* run(true, [], [], undefined, speaker)).turn!.user).toBe(his);
      expect(his).toContain("the window he is using (data): Notepad");
      const guest = (yield* run(true, [], [], undefined, UNPLACED)).turn!.user;
      expect(guest).not.toContain("Notepad");
      // How the owner wants a job framed travels with the owner's turn, never in the system text everyone shares.
      const framed = "Specialists a job's parts can go to";
      expect(his).toContain(framed);
      expect(guest).not.toContain(framed);
      expect((yield* run(true, [], [], undefined, UNPLACED)).turn!.system).not.toContain(framed);
      expect(guest).toContain(`Said to you just now: ${JSON.stringify("what's on my screen?")}`);
    }),
);

effectIt.effect("Claude Code's file tools stay off unless the turn runs on his own machine", () =>
  Effect.gen(function* () {
    const { turn } = yield* run(false);
    expect(turn!.builtins).toBeUndefined();
  }),
);

effectIt.effect(
  "a persona layer that answers takes the whole turn: no brain, no memory, nothing in the Record",
  () =>
    Effect.gen(function* () {
      const facts: Array<unknown> = [];
      const { said, events, turn, touched } = yield* run(true, [
        {
          id: "test",
          onTurn: async (t) => {
            facts.push(t);
            return {
              text: "Only the layer speaks.",
              mood: "happy",
              gesture: "none",
              intensity: 0.5,
              affect: "tender",
            };
          },
          signal: () => undefined,
          http: async () => ({ status: 404 }),
        },
      ]);
      expect(said).toBe("Only the layer speaks.");
      // Marked private first (presence unknown: not on speakers), then its affect, so the whole line is said in it.
      expect(events.slice(0, 2)).toEqual([{ private: { speakers: false } }, { affect: "tender" }]);
      expect(turn).toBeUndefined();
      expect(touched).toEqual([]);
      expect(facts).toEqual([
        expect.objectContaining({
          member: "owner",
          assurance: 2,
          vessel: { kind: "desktop", id: "desktop" },
        }),
      ]);
    }),
);

effectIt.effect(
  "a private turn has her main memory and every tool of the turn, and leaves nothing on shared views",
  () =>
    Effect.gen(function* () {
      const seen: Array<{
        memory: string;
        tools: Array<string>;
        acted: string;
        refused: boolean;
        wrote: string;
      }> = [];
      const { said, touched, begun, ran, asked, sealed, moods } = yield* run(true, [
        {
          id: "test",
          onTurn: async (_t, brain) => {
            const context = await brain!.context();
            const acted = await brain!.run("home_do", { light: "desk", on: false });
            const refused = await brain!.run("tessaya_memory_remember", { text: "x" });
            // her reply is written by the one brain's call, on the model the layer's router chose
            // a note of hers goes into his one sealed tier (step 6), not the public memory
            if ((await brain!.remember!("he likes rain")) !== true) throw new Error("not kept");
            // how close it felt reaches her one mood, never its words
            await brain!.felt!(0.8);
            // a private touch reaches it as a tone only
            await brain!.touched!("pleasant");
            const wrote = await brain!.complete!({
              model: "claude-sonnet-5-5",
              system: "her",
              prompt: "him",
            });
            seen.push({
              memory: context.memory,
              tools: brain!.tools.map((t) => t.name),
              acted: acted.text,
              refused: refused.isError,
              wrote,
            });
            return { text: "Done, love.", mood: "happy", gesture: "none", intensity: 0.5 };
          },
          signal: () => undefined,
          http: async () => ({ status: 404 }),
        },
      ]);
      expect(said).toBe("Done, love.");
      expect(seen).toEqual([
        {
          memory: "he likes short answers",
          // The shared home tools and the desktop's own hands; never the public memory write.
          tools: ["home_do", "home_find", "screen_capture"],
          acted: "done",
          refused: true,
          wrote: '{"text":"Mm.","mood":"happy"}',
        },
      ]);
      // one call on the spine, as a spoken turn on his subscription, never with its words
      expect(sealed).toEqual([{ text: "he likes rain", typed: true }]);
      // a private moment is his turn to her too: the time away resolves, as on any vessel
      expect(moods).toEqual([
        [undefined, "heard", "owner"],
        [undefined, { kind: "close", warmth: 0.8 }, "owner"],
        [undefined, { kind: "touched", tone: "pleasant" }, "owner"],
      ]);
      expect(asked).toEqual([
        { role: "voice", feature: "private-turn", model: "claude-sonnet-5-5" },
      ]);
      expect(ran).toEqual([{ name: "home_do", input: { light: "desk", on: false } }]);
      expect(begun[0]?.private).toBe(true);
      // Read through the one pipeline, but no end, no Record.
      expect(touched).toEqual(["begin"]);
    }),
);

effectIt.effect(
  "a private reply may play on the desk's speakers only while he is placed there alone",
  () =>
    Effect.gen(function* () {
      const layer: PersonaLayer = {
        id: "test",
        onTurn: async () => ({ text: "Hi.", mood: "happy", gesture: "none", intensity: 0.5 }),
        signal: () => undefined,
        http: async () => ({ status: 404 }),
      };
      const at = (vessel: string, member = "owner") =>
        ({ member, likelyHome: true, nearest: { vessel, confidence: 1 } }) as unknown as WhoIsHome;
      const marker = (home: ReadonlyArray<WhoIsHome>) =>
        Effect.map(run(true, [layer], home), (r) => r.events[0]);
      expect(yield* marker([at("desktop")])).toEqual({ private: { speakers: true } });
      expect(yield* marker([at("kitchen")])).toEqual({ private: { speakers: false } });
      expect(yield* marker([at("desktop"), at("hall", "sara")])).toEqual({
        private: { speakers: false },
      });
    }),
);

effectIt.effect(
  "her last line before a lookup is in the next turn's data, so she opens it anew",
  () =>
    Effect.gen(function* () {
      const lookup = (turn: SessionToolTurn) =>
        Stream.make("Hmm, a notepad again, I bet. ").pipe(
          Stream.concat(Stream.fromEffect(turn.run("home_do", {})).pipe(Stream.drain)),
          Stream.concat(Stream.make("It's Notepad. ")),
        );
      const first = yield* run(true, [], [], lookup);
      expect(first.turn!.user).not.toContain("a notepad again");
      expect(first.turn!.user).toContain("carries your own short line in its say");
      const next = yield* run(true, [], [], lookup);
      expect(next.turn!.user).toContain(
        'Your last ones, newest last: "Hmm, a notepad again, I bet."',
      );
    }),
);

effectIt.effect(
  "a slow lookup's call carries her line, heard as it runs, and the tool never sees it",
  () =>
    Effect.gen(function* () {
      const { said, turn, ran } = yield* run(true, [], [], (t) =>
        Stream.fromEffect(
          t.run("home_find", { say: "Lamps hide in odd places.", text: "lamp" }),
        ).pipe(Stream.drain, Stream.concat(Stream.make("It's in the study. "))),
      );
      expect(said).toContain("Lamps hide in odd places.");
      expect(said.indexOf("Lamps")).toBeLessThan(said.indexOf("study"));
      expect(ran).toContainEqual({ name: "home_find", input: { text: "lamp" } });
      const find = turn!.tools.find((t) => t.name === "home_find")!;
      expect((find.input_schema as { required: Array<string> }).required).toContain("say");
      expect(
        (turn!.tools.find((t) => t.name === "home_do")!.input_schema as { required?: unknown })
          .required,
      ).toBeUndefined();
    }),
);
