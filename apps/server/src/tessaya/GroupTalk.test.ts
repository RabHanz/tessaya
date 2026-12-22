import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { Persona } from "@t3tools/tessaya-shared/osPack";

import * as CurrentPersona from "./CurrentPersona.ts";
import { changeGroup, groupFor, groupTurn, HIS_GROUP, type GroupChange } from "./GroupTalk.ts";
import { BrainUsage } from "./BrainUsage.ts";
import { TessayaMemoryService } from "./TessayaMemoryService.ts";
import { TessayaMood } from "./TessayaMood.ts";
import { TessayaOneShot } from "./TessayaOneShot.ts";
import type { TurnEnvelope } from "./TessayaTurn.ts";

const persona = (id: string, extra: Partial<Persona> = {}): Persona => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  wake: null,
  voice: "v",
  role: `${id}'s role`,
  lead: false,
  tools: null,
  projects: [],
  leads: [],
  ...extra,
});
const personas = [persona("freya"), persona("luna"), persona("velvet", { private: true })];
const hisKeyboard: TurnEnvelope = {
  vessel: { kind: "desktop", id: "desk" },
  text: "What do you two think?",
  speaker: null,
  member: "owner",
};
const guestVoice: TurnEnvelope = {
  ...hisKeyboard,
  vessel: { kind: "device", id: "tumble" },
  speaker: { kind: "guest", personId: null, verified: false, inherited: false },
};

// The cheap model always wants to keep going, so only the budget can stop the turn.
const picks: Array<string> = [];
const alwaysOn = Layer.succeed(TessayaOneShot, {
  run: (input: { readonly prompt: string; readonly feature: string }) =>
    Effect.sync(() => {
      picks.push(input.feature);
      return { next: /Who may speak: (\w+)/.exec(input.prompt)![1], confidence: 0.9 };
    }),
} as never);

it.layer(Layer.mergeAll(CurrentPersona.layer, alwaysOn))("GroupTalk", (it) => {
  it.effect("watch mode keeps choosing until the speaker budget stops it", () =>
    Effect.gen(function* () {
      picks.length = 0;
      const current = yield* CurrentPersona.CurrentPersona;
      yield* current.setGroup(HIS_GROUP, {
        mode: "watch",
        members: [{ id: "freya" }, { id: "luna" }],
      });
      const found = yield* groupFor(hisKeyboard, personas);
      assert.isNotNull(found);
      const spoken = yield* groupTurn({
        turn: hisKeyboard,
        ...found!,
        personas,
        speak: (p) => Effect.succeed(`${p.name} here.`),
      });
      assert.deepStrictEqual(
        spoken.map((s) => s.id),
        ["freya", "luna", "freya", "luna", "freya", "luna"],
      );
      assert.isTrue(picks.length > 0 && picks.every((f) => f === "group-turn"));
    }),
  );

  it.effect("a group with a private persona answers only his own turn", () =>
    Effect.gen(function* () {
      const current = yield* CurrentPersona.CurrentPersona;
      const members = [{ id: "freya" }, { id: "velvet" }];
      yield* current.setGroup(HIS_GROUP, { mode: "answer", members });
      yield* current.setGroup("household", { mode: "answer", members });
      assert.isTrue((yield* groupFor(hisKeyboard, personas))?.private === true);
      assert.isNull(yield* groupFor(guestVoice, personas));
      assert.isNull(yield* groupFor({ ...hisKeyboard, tainted: true }, personas));
    }),
  );
});

it.layer(CurrentPersona.layer)("changeGroup", (it) => {
  it.effect("starts, steers and ends his group, the way back included", () =>
    Effect.gen(function* () {
      const lines: Array<string> = [];
      const run = (change: GroupChange) =>
        Effect.map(changeGroup(HIS_GROUP, change, { owner: true }), (r) => {
          lines.push(r.line);
          return r.group;
        });
      assert.isNull(yield* run({ op: "start", personas: ["Freya"] }));
      yield* run({ op: "start", personas: ["Freya", "Alfred"] });
      yield* run({ op: "silent", persona: "freya" });
      const watching = yield* run({ op: "mode", mode: "watch" });
      assert.strictEqual(watching?.mode, "watch");
      assert.deepStrictEqual(
        watching?.members.map((m) => m.silent === true),
        [true, false],
      );
      assert.isNull(yield* run({ op: "leave", persona: "Alfred" }));
      assert.deepStrictEqual(lines, [
        "A group needs at least two personas.",
        "Group started: Freya and Alfred.",
        "Freya will listen, and speak when you ask.",
        "They'll talk among themselves.",
        "Alfred left, so the group is over.",
      ]);
    }),
  );
});

describe("every present soul takes the turn in (REQ-05-030, REQ-04-102)", () => {
  const notes: Array<{
    readonly soul: string;
    readonly kind: string;
    readonly row: string | null;
    readonly most?: number;
  }> = [];
  const kept: Array<{ readonly persona: string; readonly text: string }> = [];
  const calls: Array<string> = [];
  const moodMock = Layer.mock(TessayaMood)({
    view: () =>
      Effect.succeed({
        impression: { text: "kind", why: "", lean: 0.3, tentative: false, misjudged: null },
      } as never),
    heard: (soul, _tz, row) =>
      Effect.sync(() => void notes.push({ soul: soul!, kind: "heard", row })),
    note: (soul, event, row) =>
      Effect.sync(
        () =>
          void notes.push({
            soul: soul!,
            kind: event.kind,
            row: row ?? null,
            ...("most" in event ? { most: event.most } : {}),
          }),
      ),
  });
  const memoryMock = Layer.mock(TessayaMemoryService)({
    origin: "test",
    meta: () => Effect.succeed(null),
    add: (draft) =>
      Effect.sync(() => (kept.push({ persona: draft.persona!, text: draft.text }), {}) as never),
  });
  const views = Layer.succeed(TessayaOneShot, {
    run: (input: { readonly feature: string }) =>
      Effect.sync(() => {
        calls.push(input.feature);
        return input.feature === "soul-appraise"
          ? {
              views: [
                {
                  persona: "luna",
                  view: "I think he was braver than he lets on",
                  lean: 0.9,
                  why: "he said it out loud",
                },
              ],
            }
          : { next: "freya", confidence: 0.9 };
      }),
  } as never);
  const spent = (n: number) =>
    Layer.mock(BrainUsage)({
      totals: () =>
        Effect.succeed([
          { feature: "soul-appraise", calls: n, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
        ] as never),
    });
  const turnWith = (text: string, said: string) =>
    Effect.gen(function* () {
      notes.length = 0;
      kept.length = 0;
      calls.length = 0;
      return yield* groupTurn({
        turn: { ...hisKeyboard, text: `Freya, ${text}` },
        group: { mode: "answer", members: [{ id: "freya" }, { id: "luna" }] },
        private: false,
        personas,
        speak: () => Effect.succeed(said),
      });
    });

  it.effect("a plain turn: the listener feels it by rule, with no model call", () =>
    Effect.gen(function* () {
      yield* turnWith("turn the lamp on", "Done. Thanks for the reminder earlier, Luna.");
      assert.deepEqual(calls, []);
      assert.deepInclude(notes, { soul: "luna", kind: "heard", row: "owner" });
      assert.deepInclude(notes, { soul: "luna", kind: "heard", row: "persona:freya" });
      // Freya thanked Luna by name: Luna takes it as praise from Freya, in her row with Freya only
      assert.deepInclude(notes, { soul: "luna", kind: "praise", row: "persona:freya" });
      assert.isFalse(notes.some((n) => n.soul === "freya"));
    }).pipe(
      Effect.provide(Layer.mergeAll(CurrentPersona.layer, moodMock, memoryMock, views, spent(0))),
    ),
  );

  it.effect(
    "a salient turn: one batched call; the silent soul keeps its own view and leans 0.1 at most",
    () =>
      Effect.gen(function* () {
        yield* turnWith("I finally told my dad I'm proud of him", "That took courage.");
        assert.deepEqual(calls, ["soul-appraise"]);
        assert.deepEqual(
          kept.map((k) => k.persona),
          ["luna"],
        );
        assert.include(kept[0]!.text, "braver than he lets on");
        assert.deepInclude(notes, { soul: "luna", kind: "reflected", row: "owner", most: 0.1 });
      }).pipe(
        Effect.provide(Layer.mergeAll(CurrentPersona.layer, moodMock, memoryMock, views, spent(0))),
      ),
  );

  it.effect("past the day's cap the listeners feel by rule alone", () =>
    Effect.gen(function* () {
      yield* turnWith("I finally told my dad I'm proud of him", "That took courage.");
      assert.deepEqual(calls, []);
      assert.deepInclude(notes, { soul: "luna", kind: "heard", row: "owner" });
    }).pipe(
      Effect.provide(Layer.mergeAll(CurrentPersona.layer, moodMock, memoryMock, views, spent(30))),
    ),
  );
});
