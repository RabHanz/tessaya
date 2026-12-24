import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import { BrainUsage } from "./BrainUsage.ts";
import { beat, dueText, emptyPulseState, react, sense } from "./TessayaPulse.ts";
import { DeviceRegistry } from "../home/DeviceRegistry.ts";
import { layerMemory as SqlitePersistenceMemory } from "./TessayaDatabase.ts";
import { TessayaMemoryService } from "./TessayaMemoryService.ts";
import { TessayaOneShot } from "./TessayaOneShot.ts";
import { TessayaPeople } from "./TessayaPeople.ts";
import { TessayaPhoneInbox } from "./TessayaPhoneInbox.ts";
import { TessayaRecordService, layer as recordLayer } from "./TessayaRecordService.ts";
import { TessayaCast } from "./TessayaCast.ts";
import { TessayaMood } from "./TessayaMood.ts";
import { TessayaPresence } from "./TessayaPresence.ts";

/** Which model each review asked ("haiku" first, undefined for the role's own), and what the fake answers. */
const asked: Array<string | undefined> = [];
const speak = {
  action: "speak",
  category: "sessions",
  member: null,
  text: "The build session has been waiting on you. Want me to look?",
  why: "it waits on him",
  about: ["wait:s1"],
  remindInMinutes: null,
};
const oneShot = Layer.succeed(TessayaOneShot, {
  run: ((input: { model?: string }) => {
    asked.push(input.model);
    return Effect.succeed(speak as never);
  }) as TessayaOneShot["Service"]["run"],
});
const base = recordLayer.pipe(Layer.provideMerge(SqlitePersistenceMemory));
const NOON = 12 * 3_600_000;
const DAY = 86_400_000;

const waiting = {
  kind: "notice",
  actor: "desktop",
  ref: "wait:s1",
  subject: "Build session",
  outcome: "session_waiting",
  detail: "Build session has been waiting for you 20 min.",
};

it.layer(base.pipe(Layer.provideMerge(oneShot)))("TessayaPulse", (it) => {
  it.effect(
    "spends no model call on routine events, reviews an urgent one, logs why, and learns from his reaction",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOON);
        const record = yield* TessayaRecordService;
        yield* beat();
        // Job news already said this one; a mood drift alone is too light: no review, no call.
        yield* TestClock.adjust("1 second");
        yield* record.append({
          kind: "job",
          actor: "w",
          ref: "j1",
          subject: "Docs",
          outcome: "done",
        });
        yield* TestClock.adjust("1 minute");
        assert.strictEqual((yield* beat()).decision, null);
        assert.deepStrictEqual(asked, []);

        yield* record.append(waiting);
        yield* TestClock.adjust("1 minute");
        const reviewed = yield* beat();
        // The cheap model first; a proposal to speak about something weighty is checked by the role's model.
        assert.deepStrictEqual(asked, ["haiku", undefined]);
        // No vessel to say it on here, so it is kept as a note, with the reason.
        assert.strictEqual(reviewed.decision?.action, "note");
        const [logged] = yield* record.query({ kind: "pulse", limit: 1 });
        assert.strictEqual(logged?.outcome, "note");
        assert.include(logged?.detail ?? "", "held:");

        // Reviewed once: the same event does not wake another review.
        yield* TestClock.adjust("30 minutes");
        assert.strictEqual((yield* beat()).decision, null);
        assert.strictEqual(asked.length, 2);
      }),
  );
});

const remembered: Array<{ text: string; sourceRef?: string | null }> = [];
const memory = Layer.succeed(TessayaMemoryService, {
  add: (draft: { text: string; sourceRef?: string | null }) => {
    remembered.push(draft);
    return Effect.succeed({} as never);
  },
  meta: () => Effect.succeed(null),
} as unknown as TessayaMemoryService["Service"]);
const people = Layer.succeed(TessayaPeople, {
  lastHeard: Effect.sync(() => [{ id: "p1", name: "Sara", lastAt: 5 * DAY, seen: 6 }]),
} as unknown as TessayaPeople["Service"]);

it.layer(base.pipe(Layer.provideMerge(memory), Layer.provideMerge(people)))(
  "TessayaPulse patterns",
  (it) => {
    it.effect("writes a confirmed pattern into the one memory once, with its provenance", () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(20 * DAY);
        yield* beat();
        assert.strictEqual(remembered.length, 1);
        assert.include(remembered[0]?.text ?? "", "Sara has not been heard for 15 days");
        assert.include(remembered[0]?.text ?? "", "confidence 0.80");
        assert.strictEqual(remembered[0]?.sourceRef, "pulse:pattern:quiet:p1");
        // The next pattern pass still sees it, waiting to be raised or already raised: not written again.
        yield* TestClock.adjust("7 hours");
        yield* beat();
        assert.strictEqual(remembered.length, 1);
      }),
    );
  },
);

const budgetSpent = Layer.succeed(BrainUsage, {
  totals: () =>
    Effect.succeed([
      { feature: "pulse", calls: 48, input: 1000, cacheRead: 0, cacheWrite: 0, output: 100 },
    ]),
} as unknown as BrainUsage["Service"]);

it.layer(base.pipe(Layer.provideMerge(oneShot), Layer.provideMerge(budgetSpent)))(
  "TessayaPulse budget",
  (it) => {
    it.effect(
      "goes rules-only near the daily cap: no model call, and only the urgent is kept",
      () =>
        Effect.gen(function* () {
          asked.length = 0;
          yield* TestClock.setTime(NOON);
          const record = yield* TessayaRecordService;
          yield* beat();
          yield* TestClock.adjust("1 second");
          yield* record.append(waiting);
          yield* TestClock.adjust("1 minute");
          const result = yield* beat();
          assert.deepStrictEqual(asked, []);
          assert.strictEqual(result.decision?.action, "nothing");
          assert.include(result.decision?.why ?? "", "budget");
          // His reaction reaches the gate through the Record.
          yield* record.append({
            kind: "pulse",
            actor: "Tessaya",
            ref: "pulse:1",
            subject: "x",
            outcome: "speak",
            detail: "category: sessions",
          });
          assert.include(yield* react("told_off"), "sessions");
          yield* TestClock.adjust("1 minute");
          assert.strictEqual((yield* beat()).state.learned.sessions, -0.4);
          // From Settings, a reaction names its row; a reaction row is never itself reacted to.
          const [decided] = (yield* record.query({ kind: "pulse", limit: 10 })).filter(
            (r) => r.outcome === "nothing",
          );
          assert.include(yield* react("liked", decided!.id), "keep raising");
          const [liked] = yield* record.query({ kind: "pulse", limit: 1 });
          assert.strictEqual(liked?.outcome, "liked");
          assert.include(liked?.detail ?? "", `row: ${decided!.id}`);
          assert.strictEqual(yield* react("stop", liked!.id), "I can't find that one.");
        }),
    );
  },
);

const cards: Array<{ id: string; detail: string }> = [];
const answers = new Map<string, number>();
const inbox = Layer.succeed(TessayaPhoneInbox, {
  mirror: (card: { id: string; detail: string }) => Effect.sync(() => void cards.push(card)),
  promptAnswer: (id: string) => Effect.sync(() => answers.get(id) ?? null),
} as unknown as TessayaPhoneInbox["Service"]);
const askOneShot = Layer.succeed(TessayaOneShot, {
  run: (() =>
    Effect.succeed({
      ...speak,
      action: "ask",
      text: "Want a reminder to stretch at three?",
    } as never)) as TessayaOneShot["Service"]["run"],
});

it.layer(base.pipe(Layer.provideMerge(askOneShot), Layer.provideMerge(inbox)))(
  "TessayaPulse asks",
  (it) => {
    it.effect(
      "puts her question in the one inbox even with no vessel near, and learns from his answer there",
      () =>
        Effect.gen(function* () {
          yield* TestClock.setTime(NOON);
          const record = yield* TessayaRecordService;
          yield* beat();
          yield* TestClock.adjust("1 second");
          yield* record.append(waiting);
          yield* TestClock.adjust("1 minute");
          assert.strictEqual((yield* beat()).decision?.action, "ask");
          assert.deepStrictEqual(
            cards.map((c) => c.detail),
            ["Want a reminder to stretch at three?"],
          );
          answers.set(cards[0]!.id, 0);
          yield* TestClock.adjust("1 minute");
          // The yes is a liked on her ask's row; the sense after reads it back into the gate.
          yield* beat();
          const [liked] = yield* record.query({ kind: "pulse", limit: 1 });
          assert.strictEqual(liked?.outcome, "liked");
          yield* TestClock.adjust("1 minute");
          const after = yield* beat();
          assert.deepStrictEqual(after.state.awaiting, []);
          assert.isAbove(after.state.learned.sessions ?? 0, 0);
        }),
    );
  },
);

it("says a reminder is late when it came due while her brain was down", () => {
  const due = Date.parse("2026-11-20T09:00:00Z");
  assert.strictEqual(
    dueText("call the bank", due, due + 60_000, "Asia/Karachi"),
    "Due: call the bank",
  );
  assert.strictEqual(
    dueText("call the bank", due, due + 3 * 3_600_000, "Asia/Karachi"),
    "Due at 14:00, late because Tessaya was offline then: call the bank",
  );
});

it.effect(
  "raises a Tessel gone from its hub for 15 minutes once, and never one asleep as he asked",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOON);
      const at = (minutesAgo: number) =>
        DateTime.formatIso(DateTime.makeUnsafe(NOON - minutesAgo * 60_000));
      const device = (deviceId: string, minutesAgo: number, asleep = false) => ({
        deviceId,
        kind: "r1",
        name: deviceId,
        firmware: null,
        via: "mqtt" as const,
        online: false,
        lastSeenAt: at(minutesAgo),
        version: null,
        items: [],
        values: [],
        ...(asleep ? { asleep: true } : {}),
      });
      const registry = Layer.mock(DeviceRegistry)({
        list: Effect.succeed([
          device("Tessel", 20),
          device("Dock", 5),
          device("Nap", 60, true),
          device("Tuft", 8 * 24 * 60),
        ]),
        value: (id) => Effect.succeed(id === "Tessel" ? "Tumble" : null),
      });
      const state = yield* sense(emptyPulseState(NOON - 60_000)).pipe(Effect.provide(registry));
      const offline = state.digest.filter((e) => e.id.startsWith("offline:"));
      assert.deepStrictEqual(
        offline.map((e) => e.text.replace(/\d\d:\d\d/, "HH:MM").replace(/\d+ \w+/, "D Mon")),
        ["Tuft has been offline since D Mon, HH:MM", "Tumble has been offline since HH:MM"],
      );
    }).pipe(Effect.provide(base)),
);

it.effect(
  "his return after a plan he told Freya is Freya's to follow up, not the lead's (REQ-04-101, REQ-07-012)",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOON);
      const souls = Layer.mergeAll(
        Layer.mock(TessayaCast)({
          view: Effect.succeed({
            personas: [
              { id: "tessaya", name: "Tessaya" },
              { id: "companion", name: "Freya" },
            ],
            bodies: [],
          }),
        }),
        Layer.mock(TessayaMood)({
          view: (persona: string | undefined) =>
            Effect.succeed({
              shared:
                persona === "companion"
                  ? [
                      {
                        kind: "plan",
                        text: "they went for a run by the river",
                        at: NOON - 3_600_000,
                      },
                    ]
                  : [],
            } as never),
        }),
        Layer.mock(TessayaPresence)({
          estimate: () =>
            Effect.succeed({
              members: [
                { member: "owner", confidence: 0.9, nearest: { vessel: "tessel-1" }, guest: false },
              ],
            } as never),
        }),
      );
      const state = yield* sense({ ...emptyPulseState(NOON - 60_000), near: { owner: null } }).pipe(
        Effect.provide(souls),
      );
      const back = state.digest.find((e) => e.id.startsWith("presence:owner:"));
      assert.strictEqual(back?.persona, "companion");
      assert.include(
        back?.text ?? "",
        'back after their plan they told Freya: "they went for a run',
      );
    }).pipe(Effect.provide(base)),
);
