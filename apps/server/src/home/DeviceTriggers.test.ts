import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { TessayaAlarms } from "../tessaya/TessayaAlarms.ts";
import { layerMemory as TessayaDatabaseMemory } from "../tessaya/TessayaDatabase.ts";
import { TessayaOneShot } from "../tessaya/TessayaOneShot.ts";
import { appearances } from "../tessaya/TessayaPeople.ts";
import { TessayaPhoneInbox, layer as inboxLayer } from "../tessaya/TessayaPhoneInbox.ts";
import { TessayaPresence } from "../tessaya/TessayaPresence.ts";
import { layer as recordLayer } from "../tessaya/TessayaRecordService.ts";
import { TurnLiveContext, layer as liveLayer } from "../tessaya/TurnLiveContext.ts";
import { DeviceRegistry, layer as registryLayer } from "./DeviceRegistry.ts";
import { DeviceTriggers, layer as triggersLayer } from "./DeviceTriggers.ts";
import { HomeAssistantService, type HouseEvent } from "./HomeAssistantService.ts";
import * as HomeDevices from "./HomeDevices.ts";

const PHONE = "phone-pixel";
const R1 = "r1-3d57b3";
const me = { who: "Tessaya via R1", surface: "assistant" } as const;

/** Who is home, as the one presence estimate has it; a test changes it and publishes on `changed`. */
const presenceNow = { home: true, changed: null as PubSub.PubSub<void> | null };
const presenceLayer = Layer.effect(
  TessayaPresence,
  Effect.map(PubSub.unbounded<void>(), (changed) => {
    presenceNow.changed = changed;
    return TessayaPresence.of({
      note: () => Effect.void,
      forget: () => Effect.void,
      estimate: () =>
        Effect.sync(() => ({
          now: 0,
          occupied: new Map(),
          members: [
            {
              member: "owner",
              guest: false,
              confidence: presenceNow.home ? 0.5 : 0,
              nearest: null,
              lastSeen: null,
              evidence: presenceNow.home
                ? [{ source: "lan", vessel: null, minutesAgo: 0, strength: 0.5 }]
                : [],
            },
          ],
        })),
      changes: Stream.fromPubSub(changed),
    });
  }),
);

/** The house's change stream the fake house publishes, for a test to feed. */
class HouseFeed extends Context.Service<HouseFeed, PubSub.PubSub<HouseEvent>>()(
  "t3/home/DeviceTriggers.test/HouseFeed",
) {}

const setup = (
  judge: (prompt: string, images: ReadonlyArray<unknown>) => unknown = () => ({
    fire: false,
    action: null,
  }),
  /** Holds the model's answer to a prompt until it settles, as a slow real model does. */
  wait: (prompt: string) => Effect.Effect<void> = () => Effect.void,
) => {
  const commands: Array<{ id: string; command: unknown }> = [];
  const rung: Array<{ at?: number; say?: string | null }> = [];
  const looks: Array<string | null> = [];
  const devices = Layer.mock(HomeDevices.HomeDevices)({
    command: (id, command) =>
      Effect.sync(() => {
        commands.push({ id, command });
        return { status: "done" as const, line: "done" };
      }),
  });
  const oneShot = Layer.mock(TessayaOneShot)({
    run: ({ prompt, outputSchema, images }) =>
      wait(prompt).pipe(
        Effect.map(() =>
          Schema.decodeUnknownSync(outputSchema as never)(judge(prompt, images ?? [])),
        ),
      ) as never,
  });
  const home = Layer.unwrap(
    Effect.map(HouseFeed, (house) =>
      Layer.mock(HomeAssistantService)({
        events: PubSub.subscribe(house),
        timeZone: Effect.succeed("Asia/Karachi"),
        snapshot: (camera) =>
          Effect.sync(() => {
            looks.push(camera);
            return {
              camera: camera ?? "",
              name: "Front door",
              mediaType: "image/jpeg",
              data: "AAAA",
            };
          }),
      }),
    ),
  );
  const alarms = Layer.mock(TessayaAlarms)({
    set: (input) =>
      Effect.sync(() => {
        rung.push(input);
        return { id: "alarm-1", line: "Ringing now." };
      }),
  });
  const layer = triggersLayer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        registryLayer,
        devices,
        oneShot,
        inboxLayer,
        recordLayer,
        liveLayer,
        home,
        alarms,
        presenceLayer,
      ),
    ),
    Layer.provideMerge(TessayaDatabaseMemory),
    Layer.provideMerge(Layer.effect(HouseFeed, PubSub.unbounded<HouseEvent>())),
  );
  return { commands, rung, looks, layer };
};

const manifests = Effect.gen(function* () {
  const registry = yield* DeviceRegistry;
  yield* registry.publish("client", {
    deviceId: PHONE,
    kind: "phone",
    name: "Phone",
    schema: 1,
    items: [
      {
        id: "power.battery_pct",
        label: "Battery",
        type: "number",
        unit: "%",
        access: "read",
        safety: "free",
      },
    ],
  });
  yield* registry.publish("mqtt", {
    deviceId: R1,
    kind: "r1",
    name: "R1",
    schema: 1,
    items: [
      { id: "imu.posture", label: "Posture", type: "enum", access: "read,event", safety: "free" },
      {
        id: "audio.volume",
        label: "Volume",
        type: "number",
        range: [0, 100],
        access: "read,write",
        safety: "free",
      },
    ],
  });
  return registry;
});

it.effect(
  "warns him once as the phone drops under 15%, and not again until it has gone back up",
  () => {
    const { layer } = setup();
    return Effect.gen(function* () {
      const registry = yield* manifests;
      const triggers = yield* DeviceTriggers;
      const inbox = yield* TessayaPhoneInbox;
      const fired = yield* triggers.fired;
      const saved = yield* triggers.watch(
        {
          rule: {
            name: "Phone battery low",
            deviceId: PHONE,
            itemId: "power.battery_pct",
            when: { op: "<", value: 15 },
            intent: null,
            then: { kind: "notify", text: "Your phone is under 15%." },
          },
          request: "warn me when my phone is under 15%",
        },
        me,
      );
      for (const pct of [40, 14, 12, 50, 9])
        yield* registry.report("client", PHONE, [{ itemId: "power.battery_pct", value: pct }]);
      assert.strictEqual((yield* PubSub.take(fired)).id, saved.id);
      assert.strictEqual((yield* PubSub.take(fired)).id, saved.id);
      const cards = (yield* inbox.pending).filter((p) => p.title === "Tessaya noticed");
      assert.strictEqual(cards.length, 2);
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "judges a rule in his words on the R1's posture change and mutes it through the device's own gate",
  () => {
    const prompts: Array<string> = [];
    const { commands, layer } = setup((prompt) => {
      prompts.push(prompt);
      return prompt.includes("face_down")
        ? {
            fire: true,
            action: { kind: "device_set", deviceId: R1, itemId: "audio.volume", value: 0 },
          }
        : { fire: false, action: null };
    });
    return Effect.gen(function* () {
      const registry = yield* manifests;
      const triggers = yield* DeviceTriggers;
      const fired = yield* triggers.fired;
      yield* triggers.watch(
        {
          rule: {
            name: "Face down is quiet",
            deviceId: R1,
            itemId: "imu.posture",
            when: null,
            intent: "if the R1 is turned face down, mute it",
            then: null,
          },
          request: "if the R1 is turned face down, mute it",
        },
        me,
      );
      yield* registry.report("mqtt", R1, [{ itemId: "imu.posture", value: "face_down" }]);
      assert.include((yield* PubSub.take(fired)).line, "Face down is quiet");
      assert.deepStrictEqual(commands, [
        { id: R1, command: { op: "item", itemId: "audio.volume", value: 0, confirmed: true } },
      ]);
      // His words reach the model quoted, as data.
      assert.include(prompts[0], '"if the R1 is turned face down, mute it"');
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "puts a state that flipped in front of her next two turns, never a first value or a drifting number",
  () => {
    const { layer } = setup();
    return Effect.gen(function* () {
      const registry = yield* manifests;
      const triggers = yield* DeviceTriggers;
      const live = yield* TurnLiveContext;
      const fired = yield* triggers.fired;
      yield* triggers.watch(
        {
          rule: {
            name: "Posture",
            deviceId: R1,
            itemId: "imu.posture",
            when: { op: "changes" },
            intent: null,
            then: { kind: "notify", text: "moved" },
          },
          request: "tell me when it moves",
        },
        me,
      );
      yield* registry.report("mqtt", R1, [
        { itemId: "imu.posture", value: "upright" },
        { itemId: "audio.volume", value: 40 },
      ]);
      yield* registry.report("mqtt", R1, [{ itemId: "audio.volume", value: 60 }]);
      yield* registry.report("mqtt", R1, [{ itemId: "imu.posture", value: "face_down" }]);
      yield* PubSub.take(fired);
      yield* PubSub.take(fired);
      const turn = { vessel: "desk", persona: null, owner: true, spend: true } as const;
      const first = yield* live.take(turn);
      assert.include(first, "R1 reported Posture is now");
      assert.notInclude(first, "Volume");
      assert.include(yield* live.take(turn), "Posture");
      assert.strictEqual(yield* live.take(turn), "");
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "refuses a rule on an item the device does not have, and one with nothing to check",
  () => {
    const { layer } = setup();
    return Effect.gen(function* () {
      yield* manifests;
      const triggers = yield* DeviceTriggers;
      const base = { name: "x", deviceId: PHONE, intent: null, then: null } as const;
      const bad = yield* triggers
        .watch({ rule: { ...base, itemId: "location", when: { op: "changes" } }, request: "x" }, me)
        .pipe(Effect.flip);
      assert.include(bad.why, "has no item location");
      const empty = yield* triggers
        .watch({ rule: { ...base, itemId: null, when: null }, request: "x" }, me)
        .pipe(Effect.flip);
      assert.include(empty.why, "needs a condition");
    }).pipe(Effect.provide(layer));
  },
);

/** 7 Dec 2026 09:05 in Karachi (GMT+5). */
const NINE_ISH = Date.UTC(2026, 11, 7, 4, 5);
const doorPerson = (at: number): HouseEvent => ({
  entityId: "binary_sensor.front_door_person",
  name: "Front door person",
  kind: "person",
  area: "Hall",
  from: "off",
  to: "on",
  at,
  camera: "camera.front_door",
});

it.effect(
  "wakes him when the cleaner comes around 9: his words judged with the house's time and a camera still, once",
  () => {
    const prompts: Array<string> = [];
    const { rung, looks, layer } = setup((prompt, images) => {
      prompts.push(prompt);
      if (prompt.includes("a doorbell")) return { fire: true, action: null, stranger: null };
      return images.length === 1 && prompt.includes("Rosa: short, grey hair, blue apron")
        ? { fire: true, action: { kind: "alarm", say: "Rosa is here." }, stranger: null }
        : { fire: false, action: null, stranger: null };
    });
    return Effect.gen(function* () {
      const triggers = yield* DeviceTriggers;
      const house = yield* HouseFeed;
      const fired = yield* triggers.fired;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO fabric_memory_entities (id, name, aliases_json, updated_at, kind, status, appearance)
        VALUES ('p-rosa', 'Rosa', '[]', '2026-12-07', 'person', 'guest', 'short, grey hair, blue apron')`;
      const saved = yield* triggers.watch(
        {
          rule: {
            name: "Cleaner wakes me",
            deviceId: null,
            itemId: null,
            when: null,
            intent: "when the cleaner comes around 9, wake me up",
            then: null,
            house: { kinds: ["person", "doorbell"], entityId: null, look: true },
          },
          once: true,
          request: "when the cleaner comes around 9, wake me up",
        },
        me,
      );
      // A lock is not a person: never judged.
      yield* PubSub.publish(house, { ...doorPerson(NINE_ISH), kind: "lock", camera: null });
      yield* PubSub.publish(house, doorPerson(NINE_ISH));
      assert.strictEqual((yield* PubSub.take(fired)).id, saved.id);
      assert.deepStrictEqual(
        rung.map((r) => r.say),
        ["Rosa is here."],
      );
      assert.deepStrictEqual(looks, ["camera.front_door"]);
      assert.strictEqual(prompts.length, 1);
      assert.include(prompts[0], '"when the cleaner comes around 9, wake me up"');
      assert.include(prompts[0], "Monday 9:05 am");
      // Once: it is finished, and a second arrival is not judged (the doorbell after it drains the queue).
      const bell = yield* triggers.watch(
        {
          rule: {
            name: "probe",
            deviceId: null,
            itemId: null,
            when: null,
            intent: "x",
            then: null,
            house: { kinds: ["doorbell"], entityId: null },
          },
          request: "x",
        },
        me,
      );
      yield* PubSub.publish(house, doorPerson(NINE_ISH + 60 * 60_000));
      yield* PubSub.publish(house, {
        ...doorPerson(NINE_ISH + 61 * 60_000),
        entityId: "event.doorbell",
        kind: "doorbell",
      });
      assert.strictEqual((yield* PubSub.take(fired)).id, bell.id);
      assert.strictEqual(prompts.length, 2);
    }).pipe(Effect.provide(layer));
  },
);

it.effect("refuses a rule on the house with a coded condition or without his words", () => {
  const { layer } = setup();
  return Effect.gen(function* () {
    const triggers = yield* DeviceTriggers;
    const rule = {
      name: "x",
      deviceId: null,
      itemId: null,
      then: null,
      house: { kinds: ["doorbell"], entityId: null },
    } as const;
    const coded = yield* triggers
      .watch({ rule: { ...rule, when: { op: "changes" }, intent: "ring" }, request: "x" }, me)
      .pipe(Effect.flip);
    assert.include(coded.why, "judged by his words");
    const wordless = yield* triggers
      .watch({ rule: { ...rule, when: null, intent: null }, request: "x" }, me)
      .pipe(Effect.flip);
    assert.include(wordless.why, "needs a condition");
  }).pipe(Effect.provide(layer));
});

it.effect(
  "asks him about a stranger the camera sees again, and keeps only their words, only on his yes",
  () => {
    const matches: Array<string> = [];
    const { layer } = setup((prompt) => {
      if (prompt.includes("Seen lately")) {
        matches.push(prompt);
        return { same: prompt.includes("courier") ? null : 0 };
      }
      return {
        fire: true,
        action: null,
        stranger: prompt.includes("Thursday")
          ? "man in a brown courier uniform"
          : "woman with a blue cleaning cart",
      };
    });
    return Effect.gen(function* () {
      const triggers = yield* DeviceTriggers;
      const house = yield* HouseFeed;
      const inbox = yield* TessayaPhoneInbox;
      const fired = yield* triggers.fired;
      const sql = yield* SqlClient.SqlClient;
      yield* triggers.watch(
        {
          rule: {
            name: "Who comes",
            deviceId: null,
            itemId: null,
            when: null,
            intent: "when someone comes to the door, note it",
            then: null,
            house: { kinds: ["person"], entityId: null, look: true },
          },
          request: "when someone comes to the door, note it",
        },
        me,
      );
      const cards = Effect.map(inbox.pending, (all) =>
        all.filter((p) => p.title === "Someone came back"),
      );
      const people = sql<{ name: string; status: string; appearance: string | null }>`
        SELECT name, status, appearance FROM fabric_memory_entities`;
      // First visit: nothing is asked, nothing is stored, and there is nobody yet to compare with.
      yield* PubSub.publish(house, doorPerson(NINE_ISH));
      yield* PubSub.take(fired);
      assert.lengthOf(yield* cards, 0);
      assert.lengthOf(matches, 0);
      // Next day, the same woman: one card, still nothing stored.
      yield* PubSub.publish(house, doorPerson(NINE_ISH + 86_400_000));
      yield* PubSub.take(fired);
      const asked = yield* cards;
      assert.lengthOf(asked, 1);
      assert.include(asked[0]!.detail, "woman with a blue cleaning cart");
      assert.deepStrictEqual(asked[0]!.buttons, ["Keep", "No"]);
      assert.lengthOf(yield* people, 0);
      // A courier on Thursday is someone else: compared, not asked about.
      yield* PubSub.publish(house, doorPerson(NINE_ISH + 3 * 86_400_000));
      yield* PubSub.take(fired);
      assert.lengthOf(matches, 2);
      assert.lengthOf(yield* cards, 1);
      // He keeps her: a person with no name yet and only the words.
      assert.isTrue(yield* inbox.answerPrompt(asked[0]!.id, 0));
      yield* TestClock.adjust("15 seconds");
      assert.deepStrictEqual(
        (yield* people).map((p) => [p.status, p.appearance]),
        [["unknown", "woman with a blue cleaning cart"]],
      );
      assert.deepStrictEqual(yield* appearances, [
        {
          name: "someone he chose to remember, not named yet",
          appearance: "woman with a blue cleaning cart",
        },
      ]);
    }).pipe(Effect.provide(layer));
  },
);

it.effect("never keeps a stranger he said no to, nor asks about them again", () => {
  const { layer } = setup((prompt) =>
    prompt.includes("Seen lately")
      ? { same: 0 }
      : { fire: true, action: null, stranger: "tall man with a red cap" },
  );
  return Effect.gen(function* () {
    const triggers = yield* DeviceTriggers;
    const house = yield* HouseFeed;
    const inbox = yield* TessayaPhoneInbox;
    const fired = yield* triggers.fired;
    const sql = yield* SqlClient.SqlClient;
    yield* triggers.watch(
      {
        rule: {
          name: "Who comes",
          deviceId: null,
          itemId: null,
          when: null,
          intent: "when someone comes, note it",
          then: null,
          house: { kinds: ["person"], entityId: null, look: true },
        },
        request: "x",
      },
      me,
    );
    for (const day of [0, 1]) {
      yield* PubSub.publish(house, doorPerson(NINE_ISH + day * 86_400_000));
      yield* PubSub.take(fired);
    }
    const [card] = (yield* inbox.pending).filter((p) => p.title === "Someone came back");
    assert.isTrue(yield* inbox.answerPrompt(card!.id, 1));
    yield* TestClock.adjust("15 seconds");
    yield* PubSub.publish(house, doorPerson(NINE_ISH + 2 * 86_400_000));
    yield* PubSub.take(fired);
    assert.lengthOf(
      (yield* inbox.pending).filter((p) => p.title === "Someone came back"),
      0,
    );
    assert.lengthOf(yield* sql`SELECT id FROM fabric_memory_entities`, 0);
  }).pipe(Effect.provide(layer));
});

it.effect("a stranger he said no to is not asked about again after many others are seen", () => {
  const CAP = "tall man with a red cap";
  let seen = 0;
  const { layer } = setup((prompt) => {
    if (prompt.includes("Seen lately")) {
      const lines = prompt.split("\n");
      const now = JSON.parse(lines[1]!.slice(lines[1]!.indexOf(": ") + 2)) as string;
      const earlier = lines.slice(3, -1).map((l) => JSON.parse(l.slice(l.indexOf(" ") + 1)));
      const i = earlier.indexOf(now);
      return { same: i < 0 ? null : i };
    }
    const n = seen++;
    // twice the man in the red cap, then 20 others, then him again
    return { fire: true, action: null, stranger: n < 2 || n >= 22 ? CAP : `stranger number ${n}` };
  });
  return Effect.gen(function* () {
    const triggers = yield* DeviceTriggers;
    const house = yield* HouseFeed;
    const inbox = yield* TessayaPhoneInbox;
    const fired = yield* triggers.fired;
    yield* triggers.watch(
      {
        rule: {
          name: "Who comes",
          deviceId: null,
          itemId: null,
          when: null,
          intent: "when someone comes, note it",
          then: null,
          house: { kinds: ["person"], entityId: null, look: true },
        },
        request: "x",
      },
      me,
    );
    const cards = Effect.map(inbox.pending, (all) =>
      all.filter((p) => p.title === "Someone came back"),
    );
    const comes = (minutes: number) =>
      PubSub.publish(house, doorPerson(NINE_ISH + minutes * 60_000)).pipe(
        Effect.andThen(PubSub.take(fired)),
      );
    yield* comes(0);
    yield* comes(60);
    const [card] = yield* cards;
    assert.isTrue(yield* inbox.answerPrompt(card!.id, 1));
    yield* TestClock.adjust("15 seconds");
    for (let i = 0; i < 20; i++) yield* comes(120 + i);
    yield* comes(200);
    yield* comes(260);
    assert.lengthOf(yield* cards, 0);
  }).pipe(Effect.provide(layer));
});

// "When I leave home, turn off the lamp": his leaving, read from the one presence estimate, is a change a rule waits on.
it.effect(
  "a rule on his leaving fires when the presence estimate has him gone, judged as his leaving",
  () => {
    const prompts: Array<string> = [];
    presenceNow.home = true;
    const { commands, layer } = setup((prompt) => {
      prompts.push(prompt);
      return prompt.includes("a leaving")
        ? { fire: true, action: { kind: "say", deviceId: R1, text: "Lamps off." }, stranger: null }
        : { fire: false, action: null, stranger: null };
    });
    return Effect.gen(function* () {
      yield* manifests;
      const triggers = yield* DeviceTriggers;
      const fired = yield* triggers.fired;
      yield* triggers.watch(
        {
          rule: {
            name: "Leaving",
            deviceId: null,
            itemId: null,
            when: null,
            intent: "when I leave home, turn off the study lamp",
            then: null,
            house: { kinds: ["leaving"], entityId: null },
          },
          request: "when I leave home, turn off the study lamp",
        },
        me,
      );
      // The first reading is where he is, not a change.
      yield* TestClock.adjust("1 minute");
      assert.deepStrictEqual(prompts, []);
      presenceNow.home = false;
      yield* PubSub.publish(presenceNow.changed!, undefined);
      const firing = yield* PubSub.take(fired);
      assert.include(firing.line, "Leaving");
      assert.include(prompts[0], "(member.owner, a leaving) went from home to away");
      assert.lengthOf(commands, 1);
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "keeps the stranger he was shown, even when he answers another card while she compares",
  () => {
    const CART = "woman with a blue cleaning cart";
    const CAP = "tall man with a red cap";
    const WHO: Record<string, string> = {
      Monday: CART,
      Tuesday: CART,
      Wednesday: CAP,
      Thursday: "girl with a green scooter",
      Friday: CAP,
    };
    const comparing = Deferred.makeUnsafe<void>();
    const answer = Deferred.makeUnsafe<void>();
    const compared = (prompt: string) => {
      const lines = prompt.split("\n");
      const now = JSON.parse(lines[1]!.slice(lines[1]!.indexOf(": ") + 2)) as string;
      const earlier = lines
        .slice(3, -1)
        .map((l) => JSON.parse(l.slice(l.indexOf(" ") + 1)) as string);
      return { now, earlier };
    };
    const { layer } = setup(
      (prompt) => {
        if (prompt.includes("Seen lately")) {
          const { now, earlier } = compared(prompt);
          const i = earlier.indexOf(now);
          return { same: i < 0 ? null : i };
        }
        const day = Object.keys(WHO).find((d) => prompt.includes(d)) ?? "Monday";
        return { fire: true, action: null, stranger: WHO[day] };
      },
      // Friday's comparison waits while he answers Monday's card
      (prompt) => {
        if (!prompt.includes("Seen lately")) return Effect.void;
        const { now, earlier } = compared(prompt);
        return now === CAP && earlier.length === 3
          ? Deferred.succeed(comparing, undefined).pipe(Effect.andThen(Deferred.await(answer)))
          : Effect.void;
      },
    );
    return Effect.gen(function* () {
      const triggers = yield* DeviceTriggers;
      const house = yield* HouseFeed;
      const inbox = yield* TessayaPhoneInbox;
      const fired = yield* triggers.fired;
      yield* triggers.watch(
        {
          rule: {
            name: "Who comes",
            deviceId: null,
            itemId: null,
            when: null,
            intent: "when someone comes, note it",
            then: null,
            house: { kinds: ["person"], entityId: null, look: true },
          },
          request: "x",
        },
        me,
      );
      const cards = Effect.map(inbox.pending, (all) =>
        all.filter((p) => p.title === "Someone came back"),
      );
      for (const day of [0, 1, 2, 3]) {
        yield* PubSub.publish(house, doorPerson(NINE_ISH + day * 86_400_000));
        yield* PubSub.take(fired);
      }
      const [first] = yield* cards;
      assert.include(first!.detail, CART);
      // Friday: the man in the red cap again; he keeps Monday's woman while she is still comparing
      yield* PubSub.publish(house, doorPerson(NINE_ISH + 4 * 86_400_000));
      yield* Deferred.await(comparing);
      assert.isTrue(yield* inbox.answerPrompt(first!.id, 0));
      yield* TestClock.adjust("15 seconds");
      yield* Deferred.succeed(answer, undefined);
      yield* PubSub.take(fired);
      const [second] = yield* cards;
      assert.include(second!.detail, CAP);
      assert.isTrue(yield* inbox.answerPrompt(second!.id, 0));
      yield* TestClock.adjust("15 seconds");
      assert.sameMembers(
        (yield* appearances).map((a) => a.appearance),
        [CART, CAP],
      );
    }).pipe(Effect.provide(layer));
  },
);
