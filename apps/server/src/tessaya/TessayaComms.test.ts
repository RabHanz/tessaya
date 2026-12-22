import { assert, it } from "@effect/vitest";
import type { MemberRole } from "@t3tools/tessaya-shared/household";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as TestClock from "effect/testing/TestClock";

import { layerMemory as SqlitePersistenceMemory } from "./TessayaDatabase.ts";
import { TessayaRecordService, layer as recordLayer } from "./TessayaRecordService.ts";
import { TessayaComms, layer as commsLayer } from "./TessayaComms.ts";
import { HouseholdCaller, TessayaHousehold } from "./TessayaHousehold.ts";
import { CallBridge } from "../home/CallBridge.ts";
import { DeviceRegistry } from "../home/DeviceRegistry.ts";
import { HomeDevices } from "../home/HomeDevices.ts";
import { TessayaTurn, TurnOrigin } from "./TessayaTurn.ts";

/** A pretend house: an R1 in the kitchen and the owner's desktop, which takes notes; what each was sent. */
const house = () => {
  const said: Array<{ id: string; op: string; text?: string }> = [];
  const written: Array<{ id: string; value: unknown }> = [];
  const device = (
    deviceId: string,
    kind: string,
    items: ReadonlyArray<string> = [],
    member?: string,
  ) => ({
    deviceId,
    kind,
    name: deviceId,
    firmware: null,
    via: kind === "r1" ? ("mqtt" as const) : ("client" as const),
    ...(member === undefined ? {} : { member }),
    online: true,
    lastSeenAt: null,
    version: null,
    items: items.map((id) => ({
      id,
      label: id,
      type: "action",
      access: "write",
      safety: "free" as const,
    })),
    values: [],
  });
  const devices = [
    device("r1-kitchen", "r1"),
    device("desk-1", "desktop", ["comms.note"]),
    device("desk-sara", "desktop", ["comms.note"], "sara"),
  ];
  const registry = DeviceRegistry.of({
    list: Effect.succeed(devices),
    get: (id: string) => Effect.succeed(devices.find((d) => d.deviceId === id) ?? null),
    write: (id: string, _item: string, value: unknown) =>
      Effect.sync(() => {
        written.push({ id, value });
        return { status: "sent" as const, line: "" };
      }),
  } as never);
  const homeDevices = HomeDevices.of({
    command: (id: string, c: { op: string; text?: string }) =>
      Effect.sync(() => {
        said.push({ id, op: c.op, ...(c.text === undefined ? {} : { text: c.text }) });
        return { status: "done" as const, line: "" };
      }),
  } as never);
  const inHouse = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(DeviceRegistry, registry),
      Effect.provideService(HomeDevices, homeDevices),
    );
  return { said, written, inHouse };
};

/** A house whose Tessels take calls (`call.state`), and Sara's two own devices; what the bridge was told. */
const callHouse = () => {
  const said: Array<{ id: string; text?: string }> = [];
  const bridged: Array<string> = [];
  const device = (deviceId: string, member?: string) => ({
    deviceId,
    kind: member === undefined ? "r1" : "phone",
    name: deviceId,
    firmware: null,
    via: member === undefined ? ("mqtt" as const) : ("client" as const),
    ...(member === undefined ? {} : { member }),
    online: true,
    lastSeenAt: null,
    version: null,
    items: [
      { id: "call.state", label: "Call", type: "enum", access: "read", safety: "free" as const },
    ],
    values: [],
  });
  const devices = [
    device("office"),
    device("kitchen"),
    device("nursery"),
    device("sara-a", "sara"),
    device("sara-b", "sara"),
  ];
  const registry = DeviceRegistry.of({
    list: Effect.succeed(devices),
    get: (id: string) => Effect.succeed(devices.find((d) => d.deviceId === id) ?? null),
  } as never);
  const homeDevices = HomeDevices.of({
    command: (id: string, c: { op: string; text?: string }) =>
      Effect.sync(() => {
        if (c.op === "say") said.push({ id, ...(c.text === undefined ? {} : { text: c.text }) });
        return { status: "done" as const, line: "" };
      }),
  } as never);
  const bridge = CallBridge.of({
    reachable: () => true,
    ring: (_call, vessel) => Effect.sync(() => void bridged.push(`ring ${vessel}`)),
    start: (_call, vessel) => Effect.sync(() => void bridged.push(`start ${vessel}`)),
    end: (vessel) => Effect.sync(() => void bridged.push(`end ${vessel}`)),
    floor: (vessel, who) => Effect.sync(() => void bridged.push(`floor ${vessel} ${who}`)),
    chime: (vessel) => Effect.sync(() => void bridged.push(`chime ${vessel}`)),
    events: Effect.die("not in tests"),
  });
  const inHouse = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(DeviceRegistry, registry),
      Effect.provideService(HomeDevices, homeDevices),
      Effect.provideService(CallBridge, bridge),
    );
  const event = (vessel: string, call: string, ev: string, why: string | null = null) =>
    Effect.flatMap(TessayaComms, (c) => c.callEvent({ vessel, call, ev, why })).pipe(inHouse);
  return { said, bridged, inHouse, event };
};

const MEMBERS: Readonly<Record<string, { role: MemberRole; name: string }>> = {
  owner: { role: "owner", name: "Omid" },
  sara: { role: "adult", name: "Sara" },
  maya: { role: "child", name: "Maya" },
  gus: { role: "guest", name: "Gus" },
};
const household = Layer.succeed(
  TessayaHousehold,
  TessayaHousehold.of({
    grantsOf: (member: string) =>
      Effect.succeed(
        MEMBERS[member] === undefined
          ? null
          : {
              ...MEMBERS[member],
              machine: false,
              // Maya's guardian set "only her guardians" (identity I-5).
              messagesTo: member === "maya" ? ["owner"] : null,
            },
      ),
    grownUpdates: Effect.flatMap(PubSub.unbounded<never>(), PubSub.subscribe),
    call: () =>
      Effect.succeed({
        status: "done" as const,
        line: "",
        members: Object.entries(MEMBERS).map(([id, m]) => ({ id, ...m, state: "active" })),
      }),
  } as never),
);

const layer = it.layer(
  commsLayer.pipe(
    Layer.provideMerge(household),
    Layer.provideMerge(recordLayer),
    Layer.provideMerge(SqlitePersistenceMemory),
  ),
);

const as =
  (member: string | null) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, HouseholdCaller, {
      member,
      assurance: 2,
      via: "test",
    });

const comms = (member: string | null, input: Parameters<TessayaComms["Service"]["call"]>[0]) =>
  Effect.flatMap(TessayaComms, (c) => c.call(input)).pipe(as(member));
/** Comms is off until the owner turns it on. */
const on = comms("owner", { op: "settings", enabled: true });

const commsRows = Effect.flatMap(TessayaRecordService, (r) => r.query({ kind: "comms" }));

layer("TessayaComms", (it) => {
  it.effect("sends a note to a person, who sees it in their inbox and nobody else does", () =>
    Effect.gen(function* () {
      yield* on;
      const sent = yield* comms("owner", {
        op: "send",
        to: ["person:sara"],
        kind: "text",
        text: "Running late 🚗",
      });
      assert.strictEqual(sent.status, "done");
      assert.strictEqual(sent.note?.fromLabel, "Omid");
      assert.deepStrictEqual(sent.note?.forms.glance, { emoji: "🚗", words: "Running late" });
      const sara = yield* comms("sara", { op: "inbox" });
      assert.isTrue((sara.notes ?? []).some((n) => n.id === sent.note?.id));
      assert.isFalse(
        ((yield* comms("maya", { op: "inbox" })).notes ?? []).some((n) => n.id === sent.note?.id),
      );
    }),
  );

  it.effect("delivers a group note by role and a note to all to every member but a guest", () =>
    Effect.gen(function* () {
      yield* on;
      yield* comms("owner", { op: "send", to: ["group:kids"], kind: "announce", text: "Dinner" });
      yield* comms("owner", { op: "send", to: ["all"], kind: "announce", text: "Car's here" });
      const texts = (who: string) =>
        Effect.map(comms(who, { op: "inbox" }), (r) =>
          (r.notes ?? []).map((n) => n.text).filter((t) => t === "Dinner" || t === "Car's here"),
        );
      assert.deepStrictEqual(yield* texts("maya"), ["Car's here", "Dinner"]);
      assert.deepStrictEqual(yield* texts("sara"), ["Car's here"]);
      assert.deepStrictEqual(yield* texts("gus"), []);
    }),
  );

  it.effect("refuses a guest's send and keeps a child's urgent from overriding quiet hours", () =>
    Effect.gen(function* () {
      yield* on;
      const guest = yield* comms("gus", { op: "send", to: ["all"], kind: "text", text: "hi" });
      assert.strictEqual(guest.status, "refused");
      const stranger = yield* comms("nobody", {
        op: "send",
        to: ["all"],
        kind: "text",
        text: "hi",
      });
      assert.strictEqual(stranger.status, "refused");
      const child = yield* comms("maya", {
        op: "send",
        to: ["person:owner"],
        kind: "text",
        text: "come now",
        urgency: "urgent",
      });
      assert.strictEqual(child.note?.urgency, "soon");
      // Her guardian's limit: the owner yes, her sister or everyone no.
      for (const to of [["person:sara"], ["all"], ["person:owner", "person:sara"]])
        assert.strictEqual(
          (yield* comms("maya", { op: "send", to, kind: "text", text: "hi" })).status,
          "refused",
        );
    }),
  );

  it.effect("writes exactly one Record row per act, and never the note's words", () =>
    Effect.gen(function* () {
      yield* on;
      const before = (yield* commsRows).length;
      const sent = yield* comms("owner", {
        op: "send",
        to: ["person:sara"],
        kind: "text",
        text: "the secret word is papaya",
        private: true,
      });
      yield* comms("sara", { op: "react", noteId: sent.note!.id, emoji: "❤️" });
      yield* comms("sara", {
        op: "consentSet",
        target: "person:sara",
        caller: "owner",
        state: "allow",
      });
      // Reads are not acts.
      yield* comms("sara", { op: "inbox" });
      yield* comms("sara", { op: "consents" });
      yield* comms("sara", { op: "log" });
      const rows = yield* commsRows;
      assert.strictEqual(rows.length - before, 3);
      assert.isFalse(JSON.stringify(rows).includes("papaya"));
    }),
  );

  it.effect("lets a reaction reach the sender only on a note the reactor can see", () =>
    Effect.gen(function* () {
      yield* on;
      const sent = yield* comms("owner", {
        op: "send",
        to: ["person:sara"],
        kind: "text",
        text: "ok?",
      });
      const hidden = yield* comms("maya", { op: "react", noteId: sent.note!.id, emoji: "👍" });
      assert.strictEqual(hidden.status, "refused");
      const reacted = yield* comms("sara", { op: "react", noteId: sent.note!.id, emoji: "👍" });
      assert.deepStrictEqual(reacted.note?.to, ["person:owner"]);
      assert.strictEqual(reacted.note?.replyTo, sent.note!.id);
    }),
  );

  it.effect(
    "sets drop-in consent only for the person it protects or the owner, with a way back",
    () =>
      Effect.gen(function* () {
        const other = yield* comms("sara", {
          op: "consentSet",
          target: "person:maya",
          caller: "sara",
          state: "allow",
        });
        assert.strictEqual(other.status, "refused");
        const child = yield* comms("maya", {
          op: "consentSet",
          target: "person:maya",
          caller: "sara",
          state: "allow",
        });
        assert.strictEqual(child.status, "refused");
        const room = yield* comms("sara", {
          op: "consentSet",
          target: "room:nursery",
          caller: "sara",
          state: "allow",
        });
        assert.strictEqual(room.status, "refused");
        yield* comms("owner", {
          op: "consentSet",
          target: "room:nursery",
          caller: "sara",
          state: "allow",
        });
        yield* comms("owner", {
          op: "consentSet",
          target: "room:nursery",
          caller: "sara",
          state: "knock",
        });
        const listed = (yield* comms("sara", { op: "consents" })).consents ?? [];
        assert.deepStrictEqual(
          listed.filter((c) => c.target === "room:nursery").map((c) => c.state),
          ["knock"],
        );
      }),
  );

  it.effect("shows the owner everyone's log as metadata only", () =>
    Effect.gen(function* () {
      yield* on;
      yield* comms("sara", { op: "send", to: ["person:maya"], kind: "text", text: "between us" });
      const owner = (yield* comms("owner", { op: "log" })).notes ?? [];
      const theirs = owner.find((n) => n.from === "sara" && n.to.includes("person:maya"));
      assert.isDefined(theirs);
      assert.strictEqual(theirs?.text, "");
      const maya = (yield* comms("maya", { op: "log" })).notes ?? [];
      assert.isTrue(maya.some((n) => n.text === "between us"));
    }),
  );

  it.effect("sends nothing while comms is off, and only the owner turns it on", () =>
    Effect.gen(function* () {
      yield* comms("owner", { op: "settings", enabled: false });
      const off = yield* comms("owner", { op: "send", to: ["all"], kind: "text", text: "hi" });
      assert.strictEqual(off.status, "refused");
      assert.strictEqual(
        (yield* comms("sara", { op: "settings", enabled: true })).status,
        "refused",
      );
      const back = yield* comms("owner", { op: "settings", enabled: true });
      assert.isTrue(back.settings?.enabled);
    }),
  );

  it.effect("plays an announcement on the R1 and puts the card on the owner's desktop", () =>
    Effect.gen(function* () {
      yield* on;
      const h = house();
      const sent = yield* comms("sara", {
        op: "send",
        to: ["all"],
        kind: "announce",
        text: "The car's here",
      }).pipe(h.inHouse);
      assert.deepStrictEqual(sent.delivered, ["r1-kitchen", "desk-1"]);
      assert.deepStrictEqual(
        h.said.map((x) => `${x.id} ${x.op}${x.text === undefined ? "" : ` ${x.text}`}`),
        ["r1-kitchen eye", "r1-kitchen haptic", "r1-kitchen say From Sara: The car's here"],
      );
      assert.deepStrictEqual(
        h.written.map((w) => `${w.id} ${(w.value as { id: string }).id}`),
        [`desk-1 ${sent.note?.id}`],
      );
    }),
  );

  it.effect("sends nothing anywhere for a replay, and says so", () =>
    Effect.gen(function* () {
      yield* on;
      const h = house();
      const sent = yield* comms("sara", {
        op: "send",
        to: ["all"],
        kind: "announce",
        text: "x",
      }).pipe(
        h.inHouse,
        Effect.provideService(TurnOrigin, {
          kind: "device",
          id: "replay-1",
          label: "R1",
          rehearsal: true,
        }),
      );
      assert.match(sent.line, /replay/);
      assert.deepStrictEqual(h.written, []);
      assert.isTrue(h.said.every((x) => x.op === "eye" || x.op === "say"));
      const inbox = yield* comms("owner", { op: "inbox" });
      assert.isFalse((inbox.notes ?? []).some((n) => n.id === sent.note?.id));
    }),
  );

  it.effect("holds a note for someone it can't reach and tells them once when they're back", () =>
    Effect.gen(function* () {
      yield* on;
      const sent = yield* comms("owner", {
        op: "send",
        to: ["person:maya"],
        kind: "text",
        text: "Call me",
      });
      assert.match(sent.line, /waits for Maya/);
      const service = yield* TessayaComms;
      // Earlier tests left notes for Maya too: each sender is counted once, then nothing is told again.
      const told = yield* service.waitingFor("maya", "r1-kitchen");
      assert.isTrue(told.some((w) => w.from === "Omid" && w.count >= 1));
      assert.deepStrictEqual(yield* service.waitingFor("maya", "r1-kitchen"), []);
    }),
  );

  it.effect(
    "shows a private note only as existing to an unsure voice, and plays it to a sure one",
    () =>
      Effect.gen(function* () {
        yield* on;
        const sent = yield* comms("owner", {
          op: "send",
          to: ["person:sara"],
          kind: "text",
          text: "the code is 4321",
          private: true,
        });
        const unsure = yield* Effect.flatMap(TessayaComms, (c) => c.call({ op: "inbox" })).pipe(
          Effect.provideService(HouseholdCaller, { member: "sara", assurance: 1, via: "R1" }),
        );
        const seen = (unsure.notes ?? []).find((n) => n.id === sent.note?.id);
        assert.strictEqual(seen?.text, "");
        const refusedPlay = yield* Effect.flatMap(TessayaComms, (c) =>
          c.call({ op: "play", noteId: sent.note!.id }),
        ).pipe(Effect.provideService(HouseholdCaller, { member: "sara", assurance: 1, via: "R1" }));
        assert.strictEqual(refusedPlay.status, "refused");
        const played = yield* comms("sara", { op: "play", noteId: sent.note!.id });
        assert.match(played.line, /4321/);
      }),
  );

  it.effect("keeps a member's do-not-disturb until it ends, and turns it off", () =>
    Effect.gen(function* () {
      const on1 = yield* comms("sara", { op: "dnd", until: "2099-01-01T00:00:00.000Z" });
      assert.strictEqual(on1.settings?.dndUntil, "2099-01-01T00:00:00.000Z");
      const past = yield* comms("sara", { op: "dnd", until: "1969-12-31T00:00:00.000Z" });
      assert.strictEqual(past.status, "refused");
      yield* comms("sara", { op: "dnd", until: "on" });
      assert.strictEqual((yield* comms("sara", { op: "settings" })).settings?.dndUntil, "on");
      yield* comms("sara", { op: "dnd", until: null });
      assert.isNull((yield* comms("sara", { op: "settings" })).settings?.dndUntil);
    }),
  );

  it.effect(
    "sounds an owner's emergency everywhere through quiet hours until each person says okay",
    () =>
      Effect.gen(function* () {
        const fire = {
          id: "fire",
          label: "Fire",
          text: "Fire: get out now",
          who: "any" as const,
          children: false,
          automations: false,
        };
        assert.strictEqual(
          (yield* comms("sara", { op: "emergencyKinds", kinds: [fire] })).status,
          "refused",
        );
        yield* comms("owner", { op: "emergencyKinds", kinds: [fire] });
        yield* comms("owner", {
          op: "settings",
          quietHours: { from: "00:00", to: "23:59", timeZone: "UTC" },
        });
        assert.strictEqual(
          (yield* comms("gus", { op: "emergency", kind: "fire" })).status,
          "refused",
        );
        const h = house();
        const sounding = yield* comms("maya", { op: "emergency", kind: "fire" }).pipe(h.inHouse);
        assert.strictEqual(sounding.status, "done");
        // Children's vessels are left out of this kind; the adults and the owner must answer.
        assert.deepStrictEqual([...(sounding.emergency?.pending ?? [])].toSorted(), [
          "owner",
          "sara",
        ]);
        const says = () => h.said.filter((x) => x.op === "say").length;
        assert.strictEqual(says(), 1);
        assert.strictEqual(
          (yield* comms("sara", { op: "emergency", kind: "fire" })).status,
          "refused",
        );
        yield* TestClock.adjust("20 seconds");
        assert.strictEqual(says(), 2);
        yield* comms("sara", { op: "emergencyAck" });
        yield* TestClock.adjust("20 seconds");
        assert.strictEqual(says(), 3);
        const last = yield* comms("owner", { op: "emergencyAck" });
        assert.match(last.line, /stopped/);
        yield* TestClock.adjust("1 minute");
        assert.strictEqual(says(), 3);
        // Rate-limited: not again within two minutes.
        assert.strictEqual(
          (yield* comms("owner", { op: "emergency", kind: "fire" })).status,
          "refused",
        );
        yield* comms("owner", { op: "settings", quietHours: null });
      }),
  );

  it.effect(
    "stops everywhere on a false alarm, which a child can't call on someone else's alarm",
    () =>
      Effect.gen(function* () {
        const drill = {
          id: "drill",
          label: "Drill",
          text: "This is a drill",
          who: "adults" as const,
          children: true,
          automations: true,
        };
        yield* comms("owner", { op: "emergencyKinds", kinds: [drill] });
        assert.strictEqual(
          (yield* comms("maya", { op: "emergency", kind: "drill" })).status,
          "refused",
        );
        const h = house();
        // An automation (Home Assistant through an agent token) may set off a kind open to automations.
        const auto = yield* Effect.flatMap(TessayaComms, (c) =>
          c.call({ op: "emergency", kind: "drill" }),
        ).pipe(
          Effect.provideService(HouseholdCaller, {
            member: "owner",
            service: true,
            assurance: 0,
            via: "an agent",
          }),
          h.inHouse,
        );
        assert.strictEqual(auto.status, "done");
        assert.strictEqual((yield* comms("maya", { op: "emergencyCancel" })).status, "refused");
        const stopped = yield* comms("sara", { op: "emergencyCancel" }).pipe(h.inHouse);
        assert.match(stopped.line, /false alarm/);
        const before = h.said.filter((x) => x.op === "say").length;
        yield* TestClock.adjust("1 minute");
        assert.strictEqual(h.said.filter((x) => x.op === "say").length, before);
        assert.isNull((yield* comms("owner", { op: "settings" })).emergency ?? null);
      }),
  );

  it.effect("puts a member's note on their own desktop, never on someone else's", () =>
    Effect.gen(function* () {
      yield* on;
      const h = house();
      const sent = yield* comms("owner", {
        op: "send",
        to: ["person:sara"],
        kind: "text",
        text: "Dinner at eight",
      }).pipe(h.inHouse);
      assert.deepStrictEqual(sent.delivered, ["desk-sara"]);
      assert.deepStrictEqual(
        h.written.map((w) => w.id),
        ["desk-sara"],
      );
    }),
  );

  it.effect(
    "knocks, connects the caller only once someone answers, and ends when one side hangs up",
    () =>
      Effect.gen(function* () {
        yield* on;
        const h = callHouse();
        const rang = yield* comms("owner", {
          op: "call",
          to: ["room:kitchen"],
          from: "office",
        }).pipe(h.inHouse);
        assert.strictEqual(rang.status, "done");
        assert.match(rang.line, /Calling kitchen/);
        // Nobody hears the office until the kitchen picks up.
        assert.deepStrictEqual(h.bridged, ["ring kitchen"]);
        const id = rang.call!.id;
        yield* h.event("kitchen", id, "answer");
        yield* h.event("kitchen", id, "live");
        assert.deepStrictEqual(h.bridged, ["ring kitchen", "start office"]);
        yield* h.event("office", id, "live");
        const live = (yield* comms("owner", { op: "calls" })).calls ?? [];
        assert.deepStrictEqual(
          live.flatMap((c) => c.legs.map((l) => `${l.vessel} ${l.state}`)),
          ["office live", "kitchen live"],
        );
        // The kitchen holds its button to talk: the office is told who has the floor, then that it is free.
        yield* h.event("kitchen", id, "floor", "on");
        yield* h.event("kitchen", id, "floor", "off");
        assert.deepStrictEqual(h.bridged.slice(-2), ["floor office kitchen", "floor office null"]);
        // The kitchen ends it with a long press: the office's leg ends too.
        yield* h.event("kitchen", id, "ended", "local");
        assert.include(h.bridged, "end office");
        assert.deepStrictEqual((yield* comms("owner", { op: "calls" })).calls, []);
        const rows = (yield* commsRows).filter((r) => r.ref === id).map((r) => r.outcome);
        assert.deepStrictEqual(rows, ["ended", "answered", "ringing"]);
      }),
  );

  it.effect("never rings a vessel that is already in a call, so that call goes on", () =>
    Effect.gen(function* () {
      yield* on;
      const h = callHouse();
      yield* comms("owner", { op: "call", to: ["room:kitchen"], from: "office" }).pipe(h.inHouse);
      const second = yield* comms("sara", {
        op: "call",
        to: ["room:kitchen"],
        from: "nursery",
      }).pipe(h.inHouse);
      assert.strictEqual(second.status, "refused");
      assert.match(second.line, /kitchen is on a call/);
      assert.deepStrictEqual(h.bridged, ["ring kitchen"]);
      yield* comms("owner", { op: "hangup", at: "office" }).pipe(h.inHouse);
    }),
  );

  it.effect("stops a ring nobody answers after 30 s and says so where he called from", () =>
    Effect.gen(function* () {
      yield* on;
      const h = callHouse();
      yield* comms("owner", { op: "call", to: ["vessel:kitchen"], from: "office" }).pipe(h.inHouse);
      yield* TestClock.adjust("29 seconds");
      assert.notInclude(h.bridged, "end kitchen");
      yield* TestClock.adjust("2 seconds");
      assert.include(h.bridged, "end kitchen");
      assert.strictEqual(h.said[0]?.id, "office");
      assert.match(h.said[0]?.text ?? "", /kitchen/);
    }),
  );

  it.effect("rings every device a person holds and stops the rest on the first answer", () =>
    Effect.gen(function* () {
      yield* on;
      const h = callHouse();
      const rang = yield* comms("owner", { op: "call", to: ["person:sara"], from: "office" }).pipe(
        h.inHouse,
      );
      assert.deepStrictEqual(h.bridged, ["ring sara-a", "ring sara-b"]);
      yield* h.event("sara-b", rang.call!.id, "answer");
      assert.deepStrictEqual(h.bridged.slice(2), ["end sara-a", "start office"]);
      // The other device declining late changes nothing.
      yield* h.event("sara-a", rang.call!.id, "decline");
      assert.strictEqual((yield* comms("owner", { op: "calls" })).calls?.length, 1);
      yield* h.event("sara-b", rang.call!.id, "ended", "local");
    }),
  );

  it.effect("drops in only where allowed, and a revoke ends the drop-in at once", () =>
    Effect.gen(function* () {
      yield* on;
      const h = callHouse();
      const asked = yield* comms("sara", {
        op: "call",
        to: ["room:nursery"],
        mode: "dropin",
        from: "office",
      }).pipe(h.inHouse);
      assert.strictEqual(asked.status, "refused");
      assert.match(asked.line, /knock instead/);
      assert.deepStrictEqual(h.bridged, []);
      yield* comms("owner", {
        op: "consentSet",
        target: "room:nursery",
        caller: "sara",
        state: "allow",
      });
      const dropped = yield* comms("sara", {
        op: "call",
        to: ["room:nursery"],
        mode: "dropin",
        from: "office",
      }).pipe(h.inHouse);
      assert.strictEqual(dropped.status, "done");
      assert.deepStrictEqual(h.bridged, ["start office", "start nursery"]);
      yield* comms("owner", {
        op: "consentSet",
        target: "room:nursery",
        caller: "sara",
        state: "knock",
      }).pipe(h.inHouse);
      assert.includeMembers(h.bridged, ["end nursery", "end office"]);
      assert.deepStrictEqual((yield* comms("owner", { op: "calls" })).calls, []);
    }),
  );

  it.effect("a revoke ends a drop-in added to a call already under way", () =>
    Effect.gen(function* () {
      yield* on;
      const h = callHouse();
      const rang = yield* comms("sara", { op: "call", to: ["room:kitchen"], from: "office" }).pipe(
        h.inHouse,
      );
      yield* h.event("kitchen", rang.call!.id, "answer");
      yield* h.event("kitchen", rang.call!.id, "live");
      yield* comms("owner", {
        op: "consentSet",
        target: "room:nursery",
        caller: "sara",
        state: "allow",
      });
      const dropped = yield* comms("sara", {
        op: "call",
        to: ["room:nursery"],
        mode: "dropin",
        from: "office",
      }).pipe(h.inHouse);
      assert.strictEqual(dropped.call?.id, rang.call!.id);
      assert.include(h.bridged, "start nursery");
      yield* comms("owner", {
        op: "consentSet",
        target: "room:nursery",
        caller: "sara",
        state: "knock",
      }).pipe(h.inHouse);
      assert.include(h.bridged, "end nursery");
      yield* h.event("kitchen", rang.call!.id, "ended", "local");
    }),
  );

  it.effect("a call that ends while a drop-in is being added starts no leg on it", () =>
    Effect.gen(function* () {
      yield* on;
      const h = callHouse();
      const rang = yield* comms("sara", { op: "call", to: ["room:kitchen"], from: "office" }).pipe(
        h.inHouse,
      );
      yield* h.event("kitchen", rang.call!.id, "answer");
      yield* h.event("kitchen", rang.call!.id, "live");
      yield* comms("owner", {
        op: "consentSet",
        target: "room:nursery",
        caller: "sara",
        state: "allow",
      });
      // the call ends while she is still working out who is home
      const endsMeanwhile = TessayaTurn.of({
        whoIsHome: h.event("kitchen", rang.call!.id, "ended", "local").pipe(Effect.as([])),
      } as never);
      const dropped = yield* comms("sara", {
        op: "call",
        to: ["room:nursery"],
        mode: "dropin",
        from: "office",
      }).pipe(h.inHouse, Effect.provideService(TessayaTurn, endsMeanwhile));
      assert.strictEqual(dropped.status, "refused");
      assert.notInclude(h.bridged, "start nursery");
      assert.deepStrictEqual((yield* comms("owner", { op: "calls" })).calls, []);
    }),
  );

  it.effect("a drop-in joined to a knock call ends at its cap alone; the knock call goes on", () =>
    Effect.gen(function* () {
      yield* on;
      const h = callHouse();
      const rang = yield* comms("owner", {
        op: "call",
        to: ["room:kitchen"],
        from: "office",
      }).pipe(h.inHouse);
      const id = rang.call!.id;
      yield* h.event("kitchen", id, "answer");
      yield* h.event("office", id, "live");
      yield* comms("owner", {
        op: "consentSet",
        target: "room:nursery",
        caller: "owner",
        state: "allow",
      });
      yield* comms("owner", {
        op: "call",
        to: ["room:nursery"],
        mode: "dropin",
        from: "office",
      }).pipe(h.inHouse);
      yield* TestClock.adjust("30 minutes");
      assert.include(h.bridged, "end nursery");
      assert.notInclude(h.bridged, "end kitchen");
      assert.notInclude(h.bridged, "end office");
      const legs = ((yield* comms("owner", { op: "calls" })).calls ?? [])
        .find((c) => c.id === id)
        ?.legs.map((l) => `${l.vessel} ${l.state}`);
      assert.deepStrictEqual(legs, ["office live", "kitchen live", "nursery left"]);
      yield* comms("owner", { op: "hangup", call: id }).pipe(h.inHouse);
      yield* comms("owner", {
        op: "consentSet",
        target: "room:nursery",
        caller: "owner",
        state: "knock",
      });
    }),
  );

  it.effect(
    "renews a drop-in only by asking again, with the chime there, while the OK still holds",
    () =>
      Effect.gen(function* () {
        yield* on;
        const h = callHouse();
        const allow = (state: "allow" | "knock") =>
          comms("owner", { op: "consentSet", target: "room:nursery", caller: "owner", state }).pipe(
            h.inHouse,
          );
        const dropIn = comms("owner", {
          op: "call",
          to: ["room:nursery"],
          mode: "dropin",
          from: "office",
        }).pipe(h.inHouse);
        yield* allow("allow");
        yield* dropIn;
        yield* TestClock.adjust("25 minutes");
        const renewed = yield* dropIn;
        assert.strictEqual(renewed.status, "done");
        assert.match(renewed.line, /30 more minutes/);
        assert.deepStrictEqual(h.bridged, ["start office", "start nursery", "chime nursery"]);
        // past the first cap it goes on; at the renewed one it ends
        yield* TestClock.adjust("29 minutes");
        assert.notInclude(h.bridged, "end nursery");
        yield* TestClock.adjust("2 minutes");
        assert.includeMembers(h.bridged, ["end nursery", "end office"]);
        // once the OK is set back, asking again is a new drop-in, and it is refused
        yield* allow("knock");
        assert.strictEqual((yield* dropIn).status, "refused");
        assert.strictEqual(h.bridged.filter((b) => b === "chime nursery").length, 1);
      }),
  );

  it.effect("ends a drop-in at its 30-minute cap", () =>
    Effect.gen(function* () {
      yield* on;
      const h = callHouse();
      yield* comms("owner", {
        op: "consentSet",
        target: "vessel:kitchen",
        caller: "owner",
        state: "allow",
      });
      yield* comms("owner", {
        op: "call",
        to: ["vessel:kitchen"],
        mode: "dropin",
        from: "office",
      }).pipe(h.inHouse);
      yield* TestClock.adjust("30 minutes");
      assert.includeMembers(h.bridged, ["end kitchen", "end office"]);
    }),
  );

  it.effect(
    "refuses a guest, a never, and a call from nowhere; answers and hangs up by the vessel",
    () =>
      Effect.gen(function* () {
        yield* on;
        const h = callHouse();
        const call = (
          member: string,
          input: Partial<Extract<Parameters<TessayaComms["Service"]["call"]>[0], { op: "call" }>>,
        ) =>
          comms(member, { op: "call", to: ["room:kitchen"], from: "office", ...input }).pipe(
            h.inHouse,
          );
        assert.strictEqual((yield* call("gus", {})).status, "refused");
        assert.match(
          (yield* comms("owner", { op: "call", to: ["room:kitchen"] }).pipe(h.inHouse)).line,
          /from a Tessel/,
        );
        yield* comms("owner", {
          op: "consentSet",
          target: "room:kitchen",
          caller: "sara",
          state: "never",
        });
        assert.strictEqual((yield* call("sara", {})).status, "refused");
        const rang = yield* call("owner", {});
        assert.strictEqual(
          (yield* comms("owner", { op: "answer", at: "office" }).pipe(h.inHouse)).status,
          "refused",
        );
        assert.strictEqual(
          (yield* comms("owner", { op: "answer", at: "kitchen" }).pipe(h.inHouse)).status,
          "done",
        );
        assert.include(h.bridged, "start kitchen");
        yield* comms("owner", { op: "hangup", at: "office" }).pipe(h.inHouse);
        assert.include(h.bridged, "end kitchen");
        // He gave up himself: she doesn't tell him nobody answered.
        assert.deepStrictEqual(h.said, []);
        assert.isUndefined(
          ((yield* comms("owner", { op: "calls" })).calls ?? []).find(
            (c) => c.id === rang.call?.id,
          ),
        );
      }),
  );
  it.effect(
    "a block by name or in another case blocks that member; an unknown caller is refused",
    () =>
      Effect.gen(function* () {
        yield* on;
        const h = callHouse();
        const block = (caller: string) =>
          comms("owner", { op: "consentSet", target: "room:kitchen", caller, state: "never" });
        assert.strictEqual((yield* block("Bob")).status, "refused");
        const byName = yield* block("Sara");
        assert.strictEqual(byName.consents?.[0]?.caller, "sara");
        assert.strictEqual(
          (yield* comms("sara", { op: "call", to: ["room:kitchen"], from: "office" }).pipe(
            h.inHouse,
          )).status,
          "refused",
        );
        yield* comms("owner", {
          op: "consentSet",
          target: "room:kitchen",
          caller: "sara",
          state: "knock",
        });
        yield* block("SARA");
        assert.strictEqual(
          (yield* comms("sara", { op: "call", to: ["room:kitchen"], from: "office" }).pipe(
            h.inHouse,
          )).status,
          "refused",
        );
      }),
  );
});
