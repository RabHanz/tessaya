import { assert, it } from "@effect/vitest";
import type { PhonePrompt } from "@t3tools/tessaya-shared/phoneRelay";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import { TessayaPhoneInbox } from "../tessaya/TessayaPhoneInbox.ts";
import { StepUps, layer } from "./StepUps.ts";

/** A phone that has already answered `answer` to every card, and keeps the cards it was shown and closed. */
const phone = (answer: number | null, shown: Array<PhonePrompt>, closed: Array<string> = []) =>
  Layer.succeed(TessayaPhoneInbox, {
    mirror: (prompt: PhonePrompt) => Effect.sync(() => void shown.push(prompt)),
    promptAnswer: () => Effect.succeed(answer),
    closePrompt: (id: string) => Effect.sync(() => void closed.push(id)),
    cardLife: Effect.succeed(120_000),
  } as unknown as TessayaPhoneInbox["Service"]);

const holdCard = (
  answer: number | null,
  shown: Array<PhonePrompt>,
  told: Array<string>,
  always?: Effect.Effect<void>,
) =>
  Effect.gen(function* () {
    const ran = yield* Deferred.make<number>();
    const stepUps = yield* StepUps;
    yield* stepUps.listen((device) => Effect.sync(() => void told.push(device)));
    const act = yield* stepUps.hold({
      device: "r1-1",
      what: "job schedule",
      member: "owner",
      needs: 3,
      card: true,
      ...(always === undefined ? {} : { always }),
      phone: true,
      run: (raised) => Deferred.succeed(ran, raised.assurance).pipe(Effect.asVoid),
    });
    return { act, ran, stepUps };
  }).pipe(Effect.provide(layer.pipe(Layer.provide(phone(answer, shown)))));

it.effect("a card act asks his phone for a yes, and no voice releases it", () =>
  Effect.gen(function* () {
    const shown: Array<PhonePrompt> = [];
    const told: Array<string> = [];
    const { act, stepUps } = yield* holdCard(null, shown, told);
    // His verified voice on the R1 that asked is A2: not the yes this act waits for.
    assert.isFalse(yield* stepUps.settle("r1-1", { act, ok: true, how: "voice", member: "owner" }));
    assert.deepStrictEqual(told, []);
    assert.strictEqual(shown[0]?.title, "Tessaya wants your yes");
    assert.strictEqual(shown[0]?.needs, "cloud-approve");
  }),
);

it.effect(
  "a newer ask for the same act replaces the older card, in plain words with the call behind Details",
  () => {
    const shown: Array<PhonePrompt> = [];
    const closed: Array<string> = [];
    return Effect.gen(function* () {
      const stepUps = yield* StepUps;
      const hold = (body: string) =>
        stepUps.hold({
          device: "r1-1",
          what: `bring Alfred to ${body}`,
          key: "tessaya_cast:call",
          details: `tessaya cast {"action":"call","body":"${body}"}`,
          member: "owner",
          needs: 2,
          phone: true,
          run: () => Effect.void,
        });
      const first = yield* hold("Tumble");
      const second = yield* hold("the desktop");
      assert.deepStrictEqual(closed, [first]);
      assert.strictEqual(
        shown[1]?.detail,
        "Confirm it's you so she can bring Alfred to the desktop.",
      );
      // A yes for his voice asks Face ID or the PIN on the phone first, whoever holds it.
      assert.strictEqual(shown[1]?.needs, "cloud-approve");
      assert.include(shown[1]?.more ?? "", '"action":"call"');
      // The replaced act is gone; the newest still waits for their voice.
      assert.isFalse(
        yield* stepUps.settle("r1-1", { act: first, ok: true, how: "voice", member: "owner" }),
      );
      assert.isTrue(
        yield* stepUps.settle("r1-1", { act: second, ok: true, how: "voice", member: "owner" }),
      );
    }).pipe(Effect.provide(layer.pipe(Layer.provide(phone(null, shown, closed)))));
  },
);

it.effect("his yes on the card runs the act, as sure as it waited for", () =>
  Effect.gen(function* () {
    const { ran } = yield* holdCard(0, [], []);
    assert.strictEqual(yield* Deferred.await(ran), 3);
  }),
);

it.effect("Always on his card runs the act and keeps his standing yes; no Always without one", () =>
  Effect.gen(function* () {
    const kept = yield* Deferred.make<void>();
    const shown: Array<PhonePrompt> = [];
    const { ran } = yield* holdCard(
      2,
      shown,
      [],
      Deferred.succeed(kept, undefined).pipe(Effect.asVoid),
    );
    assert.deepStrictEqual(shown[0]?.buttons, ["Yes, do it", "No", "Always"]);
    assert.strictEqual(yield* Deferred.await(ran), 3);
    yield* Deferred.await(kept);
    const plain: Array<PhonePrompt> = [];
    yield* holdCard(null, plain, []);
    assert.deepStrictEqual(plain[0]?.buttons, ["Yes, do it", "No"]);
  }),
);

const voiceAct = {
  device: "r1-1",
  what: "move to his phone",
  member: "owner",
  needs: 2,
  phone: true,
} as const;

it.effect(
  "a step-up the vessel settles at once answers with what really happened, not a wait",
  () =>
    Effect.gen(function* () {
      const late: Array<string> = [];
      const stepUps = yield* StepUps;
      // 30 Nov 19:41 UTC: his Tessel knew the voice and settled in 240 ms; the move had failed, yet she said it waited.
      yield* stepUps.listen((device, act) =>
        Effect.forkDetach(
          stepUps.settle(device, { act, ok: true, how: "session", member: "owner" }),
        ),
      );
      const { ran } = yield* stepUps.holdBriefly(
        voiceAct,
        () => Effect.succeed("There is no body called phone."),
        (o) => Effect.sync(() => void late.push(o)),
      );
      assert.deepStrictEqual(ran, Option.some("There is no body called phone."));
      assert.deepStrictEqual(late, []);
    }).pipe(Effect.provide(layer.pipe(Layer.provide(phone(null, []))))),
);

it.effect("a step-up still open after the moment waits, and its outcome comes late", () =>
  Effect.gen(function* () {
    const late: Array<string> = [];
    const stepUps = yield* StepUps;
    const fiber = yield* stepUps
      .holdBriefly(
        voiceAct,
        () => Effect.succeed("moved"),
        (o) => Effect.sync(() => void late.push(o)),
      )
      .pipe(Effect.forkChild({ startImmediately: true }));
    yield* TestClock.adjust("2 seconds");
    const { id, ran } = yield* Fiber.join(fiber);
    assert.isTrue(Option.isNone(ran));
    assert.isTrue(
      yield* stepUps.settle("r1-1", { act: id, ok: true, how: "voice", member: "owner" }),
    );
    assert.deepStrictEqual(late, ["moved"]);
  }).pipe(Effect.provide(layer.pipe(Layer.provide(phone(null, []))))),
);

it.effect("a card act does not wait: only his card releases it", () =>
  Effect.gen(function* () {
    const stepUps = yield* StepUps;
    const { ran } = yield* stepUps.holdBriefly(
      { ...voiceAct, needs: 3, card: true },
      () => Effect.succeed("ran"),
      () => Effect.void,
    );
    assert.isTrue(Option.isNone(ran));
  }).pipe(Effect.provide(layer.pipe(Layer.provide(phone(null, []))))),
);
