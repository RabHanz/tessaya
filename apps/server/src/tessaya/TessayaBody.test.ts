import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import { DeviceRegistry } from "../home/DeviceRegistry.ts";
import { PersonaLayers, type PersonaLayer } from "./PersonaLayers.ts";
import { onAction } from "../provenance/ActionLog.ts";
import {
  bodyHolderLine,
  bodyState,
  feel,
  interruptBody,
  moveBody,
  resumeBody,
  playScene,
  noteDeskWorld,
  restBody,
  wishTick,
  type BodyCaller,
} from "./TessayaBody.ts";
import { TessayaCast } from "./TessayaCast.ts";
import { layerMemory as SqlitePersistenceMemory } from "./TessayaDatabase.ts";
import {
  layer as memoryLayer,
  MemoryViewer,
  OWNER_READER,
  TessayaMemoryService,
} from "./TessayaMemoryService.ts";
import { TessayaMood } from "./TessayaMood.ts";
import { TessayaPrivateMemoryService } from "./TessayaPrivateMemoryService.ts";
import { TessayaOneShot } from "./TessayaOneShot.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { SessionMember, TessayaTurn } from "./TessayaTurn.ts";
import * as TurnLiveContext from "./TurnLiveContext.ts";

const her: BodyCaller = { id: "desktop:a", kind: "persona", mayBePrivate: true };
const outside: BodyCaller = { id: "client:x", kind: "outside", mayBePrivate: false };

const openLayer = (taken: Array<unknown>): PersonaLayer => ({
  id: "test",
  onTurn: async () => null,
  signal: () => undefined,
  http: async () => ({ status: 404 }),
  body: (m) => (taken.push(m), { ok: true, said: "moved" }),
  bodyState: () => ({ posture: "stand" }),
});
const desk = (writes: Array<unknown>) =>
  Layer.succeed(DeviceRegistry)(
    DeviceRegistry.of({
      list: Effect.succeed([{ deviceId: "d1", online: true, items: [{ id: "mascot.do" }] }]),
      write: (deviceId: string, itemId: string, value: unknown) =>
        Effect.sync(() => void writes.push([deviceId, itemId, value])),
    } as never),
  );

describe("TessayaBody", () => {
  it.effect("puts a move on her shown full body as bounded cues, private moment or not", () =>
    Effect.gen(function* () {
      const taken: Array<{ cues: Array<{ kind: string }>; private: boolean }> = [];
      const answer = yield* moveBody(
        { act: "lean", mood: { name: "shy" }, then: [{ afterMs: 500, look: { x: -1, y: 0 } }] },
        her,
      ).pipe(Effect.provideService(PersonaLayers, { all: [openLayer(taken as Array<unknown>)] }));
      expect(answer).toEqual({ ok: true, route: "body", said: "moved" });
      expect(taken[0]!.private).toBe(false);
      expect(taken[0]!.cues.map((c) => c.kind)).toEqual(["act", "mood", "seq"]);
    }),
  );

  it.effect("keeps private moves inside a private moment and away from outside agents", () =>
    Effect.gen(function* () {
      const writes: Array<unknown> = [];
      const none = yield* moveBody({ posture: "aroused" }, her).pipe(Effect.provide(desk(writes)));
      expect(none).toMatchObject({ ok: false, route: "none" });
      const taken: Array<unknown> = [];
      const refused = yield* moveBody({ act: "myOwnAct" }, outside).pipe(
        Effect.provideService(PersonaLayers, { all: [openLayer(taken)] }),
      );
      expect(refused).toMatchObject({ ok: false, route: "none" });
      expect(taken).toEqual([]);
      expect(writes).toEqual([]);
      const felt = yield* bodyState(outside).pipe(
        Effect.provideService(PersonaLayers, { all: [openLayer([])] }),
      );
      expect(felt).toMatchObject({ open: true, body: null });
    }),
  );

  it.effect("a private cue her shown body refuses outside a private moment goes nowhere else", () =>
    Effect.gen(function* () {
      const writes: Array<unknown> = [];
      const shownPublic: PersonaLayer = {
        ...openLayer([]),
        body: (m) =>
          m.private
            ? { ok: false, said: "Not outside a private moment." }
            : { ok: true, said: "moved" },
      };
      const refused = yield* moveBody({ posture: "aroused" }, her).pipe(
        Effect.provideService(PersonaLayers, { all: [shownPublic] }),
        Effect.provide(desk(writes)),
      );
      expect(refused).toEqual({
        ok: false,
        route: "private",
        said: "Not outside a private moment.",
      });
      const waved = yield* moveBody({ act: "wave" }, her).pipe(
        Effect.provideService(PersonaLayers, { all: [shownPublic] }),
        Effect.provide(desk(writes)),
      );
      expect(waved).toMatchObject({ ok: true, route: "body" });
      expect(writes).toEqual([]);
    }),
  );

  it.effect(
    "with no full body shown, her desk character does what it can of an everyday move",
    () =>
      Effect.gen(function* () {
        const writes: Array<unknown> = [];
        const answer = yield* moveBody(
          { act: "wave", then: [{ afterMs: 800, gesture: "nodSmall" }] },
          her,
        ).pipe(Effect.provide(desk(writes)));
        expect(answer).toMatchObject({ ok: true, route: "desk" });
        expect(writes).toEqual([
          ["d1", "mascot.do", "wave"],
          ["d1", "mascot.do", "nod"],
        ]);
        // a performance becomes the nearest of its few acts: joy hops
        yield* moveBody(
          { perform: { feel: { valence: 0.9, arousal: 0.8, dominance: 0.4 } } },
          her,
        ).pipe(Effect.provide(desk(writes)));
        expect(writes.at(-1)).toEqual(["d1", "mascot.do", "hop"]);
        const cannot = yield* moveBody({ bones: { head: [0.2, 0, 0] } }, her).pipe(
          Effect.provide(desk(writes)),
        );
        expect(cannot).toMatchObject({ ok: false, route: "none" });
      }),
  );

  it.effect(
    "only the conversation he is in moves her body, a scene holds it until he speaks elsewhere, and her desk is his alone",
    () =>
      Effect.gen(function* () {
        yield* restBody();
        const writes: Array<unknown> = [];
        const focused: Array<unknown> = [];
        const off = onAction((e) => void (e.kind === "body.focus" && focused.push(e.data)));
        const desks = Layer.succeed(DeviceRegistry)(
          DeviceRegistry.of({
            list: Effect.succeed([
              { deviceId: "his", online: true, items: [{ id: "mascot.do" }] },
              { deviceId: "saras", online: true, member: "sara", items: [{ id: "mascot.do" }] },
            ]),
            write: (deviceId: string, itemId: string, value: unknown) =>
              Effect.sync(() => void writes.push([deviceId, itemId, value])),
          } as never),
        );
        const a: BodyCaller = {
          ...her,
          id: "desktop:focus",
          thread: "freya|person:owner",
          signal: "type",
        };
        const b: BodyCaller = {
          id: "phone:p",
          kind: "persona",
          mayBePrivate: true,
          thread: "freya|w2",
          signal: "type",
        };
        expect(yield* moveBody({ act: "wave" }, a).pipe(Effect.provide(desks))).toMatchObject({
          ok: true,
          route: "desk",
        });
        expect(writes).toEqual([["his", "mascot.do", "wave"]]);
        // B's reply a moment later does not mix in; once he has been in B a while, B has her
        expect(yield* moveBody({ act: "nod" }, b).pipe(Effect.provide(desks))).toMatchObject({
          ok: false,
          route: "none",
        });
        yield* TestClock.adjust("3 seconds");
        expect(yield* moveBody({ act: "nod" }, b).pipe(Effect.provide(desks))).toMatchObject({
          ok: true,
        });
        // B's scene holds her: A typing a moment later still does not, but his voice in A pauses it and A has her
        const layers = { all: [openLayer([])] };
        expect(
          yield* playScene("greeting", b, false).pipe(Effect.provideService(PersonaLayers, layers)),
        ).toMatchObject({ ok: true });
        const spoke: BodyCaller = { ...a, signal: "speak" };
        expect(yield* moveBody({ act: "wave" }, spoke).pipe(Effect.provide(desks))).toMatchObject({
          ok: true,
        });
        // and a third conversation a moment later does not take it from the one he spoke in
        const c: BodyCaller = {
          id: "phone:q",
          kind: "persona",
          mayBePrivate: true,
          thread: "freya|w3",
          signal: "type",
        };
        expect(yield* moveBody({ act: "nod" }, c).pipe(Effect.provide(desks))).toMatchObject({
          ok: false,
        });
        off();
        expect(focused).toEqual([
          { from: null, to: "freya|person:owner", event: "presence" },
          { from: "freya|person:owner", to: "freya|w2", event: "presence" },
          { from: "freya|w2", to: "freya|person:owner", event: "presence" },
        ]);
        yield* restBody();
      }),
  );

  it.effect("says which of his conversations has her desk body, and when she is free", () =>
    Effect.gen(function* () {
      yield* restBody();
      expect(yield* bodyHolderLine()).toBe("Her desk body is free: no conversation holds it.");
      const agent: BodyCaller = {
        id: "thread:t3-a",
        kind: "agent",
        mayBePrivate: true,
        signal: "touch",
      };
      yield* moveBody({ act: "wave" }, agent).pipe(
        Effect.provideService(PersonaLayers, { all: [openLayer([])] }),
      );
      expect(yield* bodyHolderLine()).toBe("Her desk body is with one of his agents.");
      yield* TestClock.adjust("3 seconds");
      const freya: BodyCaller = {
        ...her,
        id: "desktop:who",
        thread: "freya|person:owner",
        signal: "speak",
      };
      yield* playScene("greeting", freya, false).pipe(
        Effect.provideService(PersonaLayers, { all: [openLayer([])] }),
      );
      expect(yield* bodyHolderLine()).toBe(
        "Her desk body is with a conversation that has gone quiet (a scene is playing).",
      );
      yield* restBody();
    }),
  );

  it.effect("carry on plays the rest of a scene he paused, and nothing else resumes it", () =>
    Effect.gen(function* () {
      yield* restBody();
      yield* TestClock.adjust("3 seconds");
      const taken: Array<{ cues: ReadonlyArray<unknown> }> = [];
      const layers = { all: [openLayer(taken as Array<unknown>)] };
      const freya: BodyCaller = { ...her, id: "desktop:sc", thread: "freya|w9", signal: "speak" };
      yield* playScene("greeting", freya, false).pipe(Effect.provideService(PersonaLayers, layers));
      const whole = taken[0]!.cues.length;
      yield* TestClock.adjust("1 second");
      yield* interruptBody();
      const resume = (said: string) =>
        resumeBody(said).pipe(Effect.provideService(PersonaLayers, layers));
      expect(yield* resume("what's the weather")).toBe(false);
      expect(yield* resume("Carry on.")).toBe(true);
      expect(taken).toHaveLength(2);
      expect(taken[1]!.cues.length).toBeLessThanOrEqual(whole);
      expect(yield* bodyHolderLine()).toMatch(/a scene is playing/);
      // nothing paused now: carry on is only words
      expect(yield* resume("carry on")).toBe(false);
      yield* restBody();
    }),
  );

  it.effect("her own wish moves her only at rest, and the record keeps why", () =>
    Effect.gen(function* () {
      yield* restBody();
      yield* TestClock.adjust("2 hours");
      const taken: Array<{ cues: Array<{ kind: string; act?: string }> }> = [];
      const wants: Array<unknown> = [];
      const off = onAction((e) => void (e.kind === "body.want" && wants.push([e.subject, e.data])));
      const world = Layer.mergeAll(
        Layer.mock(TessayaTurn)({
          threads: () => Effect.succeed([]),
          whoIsHome: Effect.succeed([]),
        }),
        Layer.mock(TessayaMood)({
          view: () => Effect.succeed({ label: "sleepy", intensity: 0.5, energy: 0.1 } as never),
        }),
        Layer.succeed(PersonaLayers, { all: [openLayer(taken as Array<unknown>)] }),
      );
      expect(yield* wishTick().pipe(Effect.provide(world))).toMatchObject({ want: "rest" });
      expect(taken[0]?.cues.find((c) => c.kind === "act")?.act).toBe("sit");
      // a conversation of his has her body: no wish of her own mixes in
      yield* TestClock.adjust("5 minutes");
      yield* moveBody(
        { act: "wave" },
        { ...her, id: "desktop:wish", thread: "freya|person:owner" },
      ).pipe(Effect.provide(world));
      expect(yield* wishTick().pipe(Effect.provide(world))).toBeNull();
      off();
      expect(wants).toEqual([["rest", { why: "she is tired", route: "body" }]]);
      // a full-screen app in front: she rests out of his way, however she feels
      yield* restBody();
      yield* TestClock.adjust("20 minutes");
      yield* noteDeskWorld({ fullscreen: true });
      const bright = Layer.mergeAll(
        world,
        Layer.mock(TessayaMood)({
          view: () => Effect.succeed({ label: "happy", intensity: 0.5, energy: 0.9 } as never),
        }),
      );
      expect(yield* wishTick().pipe(Effect.provide(bright))).toEqual({
        want: "rest",
        why: "he is in a full-screen app",
      });
      yield* noteDeskWorld({ fullscreen: false });
      // another app comes to the front: she goes to look, at once, not at the next minute
      yield* restBody();
      yield* TestClock.adjust("20 minutes");
      const calm = Layer.mergeAll(
        world,
        Layer.mock(TessayaMood)({
          view: () => Effect.succeed({ label: "neutral", intensity: 0.1, energy: 0.6 } as never),
        }),
      );
      const seen: Array<unknown> = [];
      const watch = onAction((e) => void (e.kind === "body.want" && seen.push(e.subject)));
      yield* noteDeskWorld({ opened: true }).pipe(Effect.provide(calm));
      watch();
      expect(seen).toEqual(["curious"]);
      yield* restBody();
    }),
  );

  it.effect(
    "a room turn a minute ago means he was with her: her desk wish never says she misses him",
    () =>
      Effect.gen(function* () {
        yield* restBody();
        yield* TestClock.adjust("6 hours");
        const world = (seenAt: number | null) =>
          Layer.mergeAll(
            // no thread of his says he was present (a room-loop turn sets none): her affect's seenAt does
            Layer.mock(TessayaTurn)({
              threads: () => Effect.succeed([]),
              whoIsHome: Effect.succeed([{ member: "owner", likelyHome: true } as never]),
            }),
            Layer.mock(TessayaMood)({
              view: () =>
                Effect.succeed({ label: "neutral", intensity: 0.1, energy: 0.6, seenAt } as never),
            }),
            Layer.succeed(PersonaLayers, { all: [openLayer([])] }),
          );
        expect(yield* wishTick().pipe(Effect.provide(world(null)))).toMatchObject({
          want: "seekHim",
        });
        yield* restBody();
        yield* TestClock.adjust("20 minutes");
        const now = yield* Clock.currentTimeMillis;
        expect((yield* wishTick().pipe(Effect.provide(world(now - 60_000))))?.want).not.toBe(
          "seekHim",
        );
        yield* restBody();
      }),
  );

  it.effect("when the rules give her nothing, a lively her asks the cheap model now and then", () =>
    Effect.gen(function* () {
      yield* restBody();
      // past the earlier cases' last wish (her wish rhythm is per process)
      yield* TestClock.adjust("12 hours");
      const asked: Array<{ role: string; feature: string }> = [];
      const world = Layer.mergeAll(
        Layer.mock(TessayaTurn)({
          threads: () => Effect.succeed([]),
          whoIsHome: Effect.succeed([]),
        }),
        Layer.mock(TessayaMood)({
          view: () => Effect.succeed({ label: "neutral", intensity: 0.1, energy: 0.6 } as never),
        }),
        Layer.mock(ServerSettingsService)({
          getSettings: Effect.succeed({ tessayaLiveliness: "lively" } as never),
        }),
        Layer.mock(TessayaOneShot)({
          run: (input: { role: string; feature: string }) =>
            Effect.sync(() => {
              asked.push({ role: input.role, feature: input.feature });
              return { want: "play", why: "a bright moment" };
            }) as never,
        }),
        Layer.succeed(PersonaLayers, { all: [openLayer([])] }),
      );
      // something new: the rules' own wish, no model call
      yield* noteDeskWorld({ opened: true }).pipe(Effect.provide(world));
      expect(asked).toEqual([]);
      // her own wish lets go of her body at once: on the dial's interval (lively, a minute) the next can fire
      expect(yield* bodyHolderLine()).toBe("Her desk body is free: no conversation holds it.");
      yield* noteDeskWorld({ opened: false });
      yield* TestClock.adjust("70 seconds");
      expect(yield* wishTick().pipe(Effect.provide(world))).toEqual({
        want: "play",
        why: "she felt like it: a bright moment",
      });
      expect(asked).toEqual([{ role: "intent", feature: "wish" }]);
      yield* restBody();
    }),
  );

  it.effect(
    "a persona with her own body in his desktop's crew moves that body, not the lead's",
    () =>
      Effect.gen(function* () {
        yield* restBody();
        const writes: Array<unknown> = [];
        const crew = Layer.succeed(DeviceRegistry)(
          DeviceRegistry.of({
            list: Effect.succeed([
              {
                deviceId: "his",
                online: true,
                items: [{ id: "mascot.do" }, { id: "mascot.do.alfred" }],
              },
            ]),
            write: (deviceId: string, itemId: string, value: unknown) =>
              Effect.sync(() => void writes.push([itemId, value])),
          } as never),
        );
        const alfred: BodyCaller = {
          id: "desktop:alfred",
          kind: "persona",
          mayBePrivate: true,
          persona: "alfred",
          thread: "alfred|person:owner",
        };
        yield* moveBody({ act: "wave" }, alfred).pipe(Effect.provide(crew));
        yield* TestClock.adjust("3 seconds");
        const freya: BodyCaller = {
          ...alfred,
          id: "desktop:freya",
          persona: "freya",
          thread: "freya|person:owner",
          signal: "speak",
        };
        yield* moveBody({ act: "nod" }, freya).pipe(Effect.provide(crew));
        expect(writes).toEqual([
          ["mascot.do.alfred", "wave"],
          ["mascot.do", "nod"],
        ]);
        yield* restBody();
      }),
  );

  it.effect("limits each caller to a burst, then tells it when to try again", () =>
    Effect.gen(function* () {
      // past the last test's hold on her body (body focus), so this agent's thread has it
      yield* TestClock.adjust("3 seconds");
      const caller: BodyCaller = { id: "thread:burst", kind: "agent", mayBePrivate: true };
      const layers = Layer.succeed(PersonaLayers, { all: [openLayer([])] });
      const answers = [];
      for (let i = 0; i < 13; i++)
        answers.push(yield* moveBody({ gesture: "tilt" }, caller).pipe(Effect.provide(layers)));
      expect(answers.slice(0, 12).every((a) => a.ok)).toBe(true);
      expect(answers[12]).toMatchObject({ ok: false, retryMs: expect.any(Number) });
      // a live stream has its own bucket: its frames still go through, then it too is held to its rate
      const frames = [];
      for (let i = 0; i < 31; i++)
        frames.push(
          yield* moveBody({ stream: true, bones: { head: [0.01 * i, 0, 0] } }, caller).pipe(
            Effect.provide(layers),
          ),
        );
      expect(frames.slice(0, 30).every((a) => a.ok)).toBe(true);
      expect(frames[30]).toMatchObject({ ok: false, said: expect.stringMatching(/30 a second/) });
      expect(yield* moveBody({ bones: { tail: [0, 0, 0] } }, her)).toMatchObject({
        ok: false,
        said: expect.stringMatching(/unknown bone/),
      });
    }),
  );

  it.effect(
    "plays a core scene on the open session as one timed sequence, and dry-runs one with a fix per error",
    () =>
      Effect.gen(function* () {
        yield* TestClock.adjust("10 seconds");
        const taken: Array<{ cues: Array<{ kind: string }> }> = [];
        const played = yield* playScene(
          "greeting",
          { id: "thread:scene", kind: "agent", mayBePrivate: true },
          false,
        ).pipe(Effect.provideService(PersonaLayers, { all: [openLayer(taken as Array<unknown>)] }));
        expect(played).toMatchObject({ ok: true, route: "body" });
        expect(taken[0]!.cues.map((c) => c.kind)).toEqual(["mood", "gaze", "seq"]);
        const bad = yield* playScene(
          {
            version: 1,
            id: "k",
            beats: [{ atMs: 0, move: { bones: { leftLowerLeg: [-0.8, 0, 0] } } }],
          },
          her,
          true,
        );
        expect(bad).toMatchObject({
          ok: true,
          corrected: [{ at: "beats[0]", corrected: [{ bone: "leftLowerLeg", kind: "reversal" }] }],
        });
        expect(yield* playScene("nope", her, false)).toMatchObject({ ok: false });
      }),
  );

  it.effect(
    "a touch on the desk body is one provenance row with its member and vessel, and the next turn on any vessel knows it",
    () =>
      Effect.gen(function* () {
        const rows: Array<{ kind: string; actor: { kind: string; id?: string }; data: unknown }> =
          [];
        yield* restBody();
        const off = onAction((e) => void (e.kind === "body.felt" && rows.push(e)));
        const live = yield* TurnLiveContext.TurnLiveContext;
        const noted: Array<[unknown, string | null | undefined]> = [];
        const mood = {
          note: (_: unknown, event: unknown, member?: string | null) =>
            Effect.sync(() => void noted.push([event, member])),
        } as unknown as TessayaMood["Service"];
        yield* feel({ vessel: "desktop", part: "head", kind: "pat" }).pipe(
          Effect.provideService(SessionMember, "member-sam"),
          Effect.provideService(TessayaMood, mood),
        );
        // a hard pull on her hair, through the hand frame's own stretch: it hurts, and her reaction says so
        yield* feel({ vessel: "phone", part: "hair", kind: "hold", stretch: 0.95 }).pipe(
          Effect.provideService(SessionMember, "member-sam"),
          Effect.provideService(TessayaMood, mood),
        );
        expect(noted).toEqual([
          [{ kind: "touched", tone: "firm" }, "member-sam"],
          [{ kind: "touched", tone: "hurt" }, "member-sam"],
        ]);
        // an agent's hand through a move is felt the same way, named as the agent
        yield* moveBody({ touch: { part: "arm", motion: "stroke" } }, her).pipe(
          Effect.provideService(PersonaLayers, { all: [openLayer([])] }),
        );
        // body to body: Sebastian's hand reaching for Freya is felt by her, as his, and her own body shows it
        const shown: Array<{ persona?: string; cues: ReadonlyArray<{ kind: string }> }> = [];
        yield* moveBody(
          {
            touch: { part: "shoulder", motion: "pat" },
            toward: { kind: "persona", id: "freya" },
          },
          { ...her, persona: "sebastian" },
        ).pipe(Effect.provideService(PersonaLayers, { all: [openLayer(shown as Array<unknown>)] }));
        expect(shown.find((m) => m.persona === "freya")?.cues.map((c) => c.kind)).toContain("hand");
        // named as his, so on a stage they share his own arm is the one that reaches her
        expect(
          shown
            .find((m) => m.persona === "freya")
            ?.cues.find((c): c is { kind: string; by?: string } => c.kind === "hand")?.by,
        ).toBe("sebastian");
        expect(
          shown.find((m) => m.persona === undefined)?.cues.some((c) => c.kind === "hand"),
        ).toBe(false);
        // her own clap is her own act: hers in the record and in her turn, and no one's hand on her
        yield* feel({
          vessel: "desktop",
          part: "hand",
          kind: "clap",
          self: true,
          persona: "freya",
          pressure: 0.9,
        }).pipe(
          Effect.provideService(SessionMember, "member-sam"),
          Effect.provideService(TessayaMood, mood),
        );
        expect(noted).toHaveLength(2);
        expect(
          yield* live.take({ vessel: "tessel-1", persona: "freya", owner: true, spend: false }),
        ).toMatch(/on his desktop, you clapped your hands/);
        // a private moment's touch is sealed: recorded, but never in shared context
        yield* feel({ vessel: "window", part: "hand", kind: "hold", private: true });
        off();
        expect(rows.map((r) => [r.actor.kind, r.actor.id, r.data])).toEqual([
          ["member", "member-sam", { vessel: "desktop" }],
          ["member", "member-sam", { vessel: "phone" }],
          ["agent", "desktop:a", { vessel: "window", pressure: 0.4 }],
          ["persona", "sebastian", { vessel: "window", pressure: 0.4 }],
          ["persona", "freya", { vessel: "desktop", pressure: 0.9 }],
        ]);
        expect(rows.at(-2)).toMatchObject({ persona: "freya" });
        const onTumble = yield* live.take({
          vessel: "tessel-1",
          persona: null,
          owner: true,
          spend: true,
        });
        expect(onTumble).toMatch(/on his desktop, someone in the household patted your head/);
        // her nerves say what it was like: a slow stroke on hairy skin reaches her caress fibres
        expect(onTumble).toMatch(
          /an agent's hand stroked your arm \(you felt a slow stroke, 5 cm\/s\)/,
        );
        expect(onTumble).not.toMatch(/hand:|held your hand/);
        expect(onTumble).toMatch(/sebastian's hand patted your shoulder/);
        // and it is hers: his own turn doesn't read it as his shoulder
        expect(
          yield* live.take({ vessel: "tessel-1", persona: "sebastian", owner: true, spend: false }),
        ).not.toMatch(/patted your shoulder/);
        expect(onTumble).toMatch(/held your hair \(you felt a pull that hurts\)/);
      }).pipe(Effect.provide(TurnLiveContext.layer)),
  );
  it.effect(
    "reads a touch through the form its vessel shows: Tumble's shell has no hair to caress",
    () =>
      Effect.gen(function* () {
        const live = yield* TurnLiveContext.TurnLiveContext;
        const forms: Record<string, "cartoon" | "tumble"> = {
          desktop: "cartoon",
          "r1-a": "tumble",
        };
        const cast = {
          form: (v: string) => Effect.succeed(forms[v]!),
        } as unknown as TessayaCast["Service"];
        const stroke = (vessel: string, persona: string) =>
          feel({ vessel, part: "head", kind: "stroke", persona }).pipe(
            Effect.provideService(TessayaCast, cast),
          );
        expect(yield* stroke("desktop", "freya")).toMatchObject({ tone: "pleasant" });
        expect(yield* stroke("r1-a", "sebastian")).toMatchObject({ tone: "firm" });
        const told = yield* live.take({ vessel: "x", persona: null, owner: true, spend: true });
        expect(told).toMatch(/on his desktop, he stroked your head \(you felt a slow stroke/);
        expect(told).toMatch(/on r1-a, he stroked your head \(you felt a firm press\)/);
      }).pipe(Effect.provide(TurnLiveContext.layer)),
  );
});

const withMemory = it.layer(memoryLayer.pipe(Layer.provideMerge(SqlitePersistenceMemory)));
withMemory("felt moments become memories (REQ-05-115)", (it) => {
  it.effect(
    "the wearing soul keeps the day's first pat and being picked up, not a repeat, a faint touch or a private one, and recalls it",
    () =>
      Effect.gen(function* () {
        const memory = yield* TessayaMemoryService;
        yield* memory.setMeta("timeZone", "Asia/Karachi");
        // 09:10 in his zone (GMT+5) on Sunday 29 November 2026
        yield* TestClock.setTime(Date.parse("2026-11-29T04:10:00.000Z"));
        const events: string[] = [];
        const off = onAction((e) => void (e.kind === "body.felt" && events.push(e.id)));
        yield* feel({ vessel: "desktop", part: "head", kind: "pat", persona: "mira" });
        yield* TestClock.adjust("2 minutes");
        yield* feel({ vessel: "desktop", part: "head", kind: "pat", persona: "mira" });
        yield* feel({
          vessel: "desktop",
          part: "arm",
          kind: "rest",
          persona: "mira",
          pressure: 0.05,
        });
        yield* feel({ vessel: "phone", part: "body", kind: "carry", persona: "mira" });
        yield* feel({
          vessel: "window",
          part: "hand",
          kind: "hold",
          persona: "mira",
          private: true,
        });
        off();
        const felt = (yield* memory
          .list({ kinds: ["episode"], admin: true })
          .pipe(Effect.provideService(MemoryViewer, "server"))).filter((i) => i.source === "felt");
        expect(felt.map((i) => i.text).toSorted()).toEqual([
          "Sunday, 29 November 2026, in the morning on his desktop: he patted your head (you felt a firm press)",
          "Sunday, 29 November 2026, in the morning on phone: he carried your body",
        ]);
        expect(felt[0]).toMatchObject({ persona: "mira", visibility: "persona", speaker: "owner" });
        // each weighs something, so a night's reflection has them to think over: a pat more than being carried
        const weight = (verb: string) => felt.find((i) => i.text.includes(verb))?.importance ?? 0;
        expect(weight("carried")).toBe(0.1);
        expect(weight("patted")).toBeGreaterThan(0.15);
        expect(weight("patted")).toBeLessThan(0.4);
        expect(felt.map((i) => i.sourceRef).toSorted()).toEqual(
          [events[0], events[3]].map((id) => `body.felt:${id}`).toSorted(),
        );
        // the next day's first pat is a new memory
        yield* TestClock.adjust("1 day");
        yield* feel({ vessel: "desktop", part: "head", kind: "pat", persona: "mira" });
        // and "this morning" in his words finds this morning's, for her and no other soul
        const recall = (agent: string) =>
          memory
            .related({
              reader: OWNER_READER,
              text: "do you remember when I patted you this morning?",
              agent,
            })
            .pipe(Effect.provideService(MemoryViewer, "desktop"));
        expect((yield* recall("mira")).map((i) => i.text)).toContainEqual(
          expect.stringMatching(
            /^Monday, 30 November 2026, in the morning on his desktop: he patted/,
          ),
        );
        expect(yield* recall("sebastian")).toEqual([]);
      }),
  );

  it.effect(
    "what she kept today outlives a restart; a motion sensor's moment is nobody's; a private touch is sealed only",
    () =>
      Effect.gen(function* () {
        const memory = yield* TessayaMemoryService;
        yield* memory.setMeta("timeZone", "Asia/Karachi");
        // 10:00 in his zone on Saturday 5 December 2026
        yield* TestClock.setTime(Date.parse("2026-12-05T05:00:00.000Z"));
        // kept before the server restarted: today's pat is already in her memory
        yield* memory.add({
          kind: "episode",
          text: "Saturday, 5 December 2026, in the early hours by the bed: he patted your back while you both read",
          source: "felt",
          persona: "mira",
          visibility: "persona",
        });
        yield* feel({ vessel: "desktop", part: "head", kind: "pat", persona: "mira" });
        // picked up and shaken, as the phone's or Tumble's motion sensor says, nobody in particular holding her
        yield* feel({ vessel: "r1-a", part: "body", kind: "lift", persona: "mira", sensed: true });
        // a private moment's touch, twice
        const sealed: Array<Parameters<TessayaPrivateMemoryService["Service"]["remember"]>[0]> = [];
        const stores = Layer.mock(TessayaPrivateMemoryService)({
          remember: (input) =>
            Effect.sync(() => {
              sealed.push(input);
              return { stored: true, whose: "yours", reason: null };
            }),
        });
        const hold = feel({
          vessel: "window",
          part: "hand",
          kind: "hold",
          persona: "mira",
          private: true,
        }).pipe(Effect.provide(stores));
        yield* hold;
        yield* hold;
        const today = (yield* memory
          .list({ kinds: ["episode"] })
          .pipe(Effect.provideService(MemoryViewer, "server"))).filter(
          (i) => i.source === "felt" && i.text.startsWith("Saturday, 5 December"),
        );
        expect(today.map((i) => i.text).toSorted()).toEqual([
          "Saturday, 5 December 2026, in the early hours by the bed: he patted your back while you both read",
          "Saturday, 5 December 2026, in the morning on r1-a: someone picked up your body",
        ]);
        expect(today.find((i) => i.text.includes("picked up"))?.speaker).toBeNull();
        expect(sealed).toEqual([
          {
            turn: { route: "assistant", typed: true, tainted: false, speaker: null },
            text: "Saturday, 5 December 2026, in the morning in her window: he held your hand",
            kind: "episode",
            moment: true,
            persona: "mira",
          },
        ]);
      }),
  );
});
