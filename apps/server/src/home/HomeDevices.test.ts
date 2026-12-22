import { assert, it } from "@effect/vitest";
import type { R1KeyBinding, R1KeySlot } from "@t3tools/tessaya-contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { layerMemory as TessayaDatabaseMemory } from "../tessaya/TessayaDatabase.ts";
import { TessayaPhoneInbox, layer as inboxLayer } from "../tessaya/TessayaPhoneInbox.ts";
import { layer as recordLayer } from "../tessaya/TessayaRecordService.ts";
import { DeviceRegistry, layer as registryLayer } from "./DeviceRegistry.ts";
import { HomeAssistantService, type R1Device } from "./HomeAssistantService.ts";
import { serveDevicesCall } from "./HomeDeviceCalls.ts";
import { TessayaCast } from "../tessaya/TessayaCast.ts";
import { TessayaMood } from "../tessaya/TessayaMood.ts";
import * as HomeDevices from "./HomeDevices.ts";
import { onAction } from "../provenance/ActionLog.ts";
import { R1Hub } from "./R1Hub.ts";
import { R1Reach } from "./R1Reach.ts";
import { VesselBodies, layer as VesselBodiesLayer } from "./VesselBodies.ts";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";

import { VoiceForgets, layer as VoiceForgetsLayer } from "../tessaya/VoiceForgets.ts";
import { layer as presenceLayer, peopleHere } from "../tessaya/TessayaPresence.ts";
import { PersonaLayers, type LayerSignal } from "../tessaya/PersonaLayers.ts";
import { OWNER_MEMBER_ID } from "@t3tools/tessaya-shared/household";
import { Consent } from "../tessaya/consent.ts";
import { TurnOrigin } from "../tessaya/TurnOrigin.ts";
import {
  MemberPreferences,
  layer as MemberPreferencesLayer,
} from "../tessaya/MemberPreferences.ts";
import { StepUps, layer as StepUpsLayer } from "./StepUps.ts";
import * as SqlClient from "effect/sql/SqlClient";

const ID = "r1-3d57b3";
const root = `freya/r1/${ID}`;

/** `hub`: the device is on this server's own hub, linked to it while `connected` says so. */
const setup = (hub?: { connected: () => boolean }, extra: Layer.Layer<never> = Layer.empty) => {
  const sent: Array<{ topic: string; payload: unknown; retain?: boolean }> = [];
  const scenes: Array<unknown> = [];
  let record: R1Device | null = {
    deviceKey: "k".repeat(30),
    mqttUrl: hub === undefined ? "mqtt://broker.local:1883" : null,
    mqttUser: "tessaya",
    mqttPass: "pw",
    deviceId: ID,
  };
  const broker = Layer.succeed(HomeDevices.HomeDeviceBroker, {
    connect: () =>
      Effect.succeed({
        publish: (topic: string, payload: string, retain?: boolean) =>
          void sent.push({
            topic: topic.replace(`${root}/`, ""),
            payload: payload === "" ? "" : JSON.parse(payload),
            ...(retain === true ? { retain } : {}),
          }),
        connected: () => true,
        close: () => {},
      }),
  });
  const home = Layer.mock(HomeAssistantService)({
    devices: Effect.sync(() => (record === null ? [] : [record])),
    putDevice: (d) =>
      Effect.sync(() => {
        record = d;
        return { configured: true };
      }),
    removeDevice: () =>
      Effect.sync(() => {
        record = null;
        return { configured: false };
      }),
    call: (request) =>
      Effect.sync(() => {
        scenes.push(request.target);
        return { status: "done", id: "x", line: "done", undoId: null, states: [] };
      }),
  });
  let away = false;
  let offered = false;
  const reachStatus = () => ({
    away,
    offered,
    tunnel: true,
    endpoints: { broker: [], proxy: "" },
    line: away ? "Away on." : "Home only.",
  });
  const reach = Layer.mock(R1Reach)({
    hubs: () => Effect.succeed([]),
    status: Effect.sync(reachStatus),
    setAway: (on) =>
      Effect.sync(() => {
        away = on;
        offered = true;
        return reachStatus();
      }),
  });
  const layer = HomeDevices.layer.pipe(
    Layer.provideMerge(bodiesLayer),
    Layer.provideMerge(Layer.mergeAll(broker, home, inboxLayer, recordLayer, registryLayer, reach)),
    Layer.provideMerge(
      hub === undefined
        ? Layer.empty
        : Layer.succeed(R1Hub, {
            connected: () => hub.connected(),
            tapVoice: () => {},
          } as unknown as R1Hub["Service"]),
    ),
    Layer.provideMerge(TessayaDatabaseMemory),
    Layer.provideMerge(extra),
  );
  const topics = () => sent.map((s) => s.topic);
  return { sent, scenes, topics, layer, record: () => record, away: () => away };
};

const bodiesLayer = VesselBodiesLayer.pipe(
  Layer.provide(
    Layer.mock(ServerSecretStore)({
      getOrCreateRandom: () => Effect.succeed(new Uint8Array(32).fill(7)),
    }),
  ),
);

const me = { who: "the Director", surface: "settings" } as const;
const agent = { who: "an agent in T3", surface: "agent" } as const;

it("folds the firmware's topics into a device, keeping only the times of a voice turn", () => {
  const devices = new Map<string, HomeDevices.Heard>();
  const fold = (topic: string, payload: string, at = 1000) =>
    HomeDevices.applyMessage(devices, `${root}/${topic}`, payload, at);
  assert.include(fold("state/online", "1"), { id: ID, cameOnline: true, tag: null });
  assert.isFalse(fold("state/online", "1")!.cameOnline);
  // The firmware's older topics become its manifest's items for the registry.
  assert.deepStrictEqual(fold("state/battery", "71")!.items, [
    { itemId: "power.battery_pct", value: 71 },
  ]);
  assert.deepStrictEqual(fold("state/wifi", '{"rssi":-61,"quality":"good"}')!.items, [
    { itemId: "wifi.rssi", value: -61 },
    { itemId: "wifi.quality", value: "good" },
  ]);
  assert.deepStrictEqual(fold("event/announce", '{"fw_ver":"3.29.10"}')!.items, [
    { itemId: "system.firmware", value: "3.29.10" },
  ]);
  assert.deepStrictEqual(
    fold("state/power", '{"battery_pct":-1,"charging":true,"uptime_ms":23500}')!.items,
    [
      { itemId: "power.charging", value: true },
      { itemId: "system.uptime", value: 24 },
    ],
  );
  assert.deepStrictEqual(fold("state/item/imu.posture", '{"value":"face_down","at":5}')!.items, [
    { itemId: "imu.posture", value: "face_down" },
  ]);
  assert.deepStrictEqual(fold("state/audio/output", '{"out":"onboard","device":""}')!.items, [
    { itemId: "audio.output", value: "speaker" },
    { itemId: "audio.device", value: "" },
  ]);
  assert.deepStrictEqual(fold("state/item/ack", '{"cmd":"item/audio.volume","ok":true}')!.ack, {
    itemId: "audio.volume",
    ok: true,
  });
  fold("state/ota", '{"phase":"failed","rc":-3,"extra":"no space"}');
  assert.include(fold("event/nfc", "04A1B2C3"), { id: ID, cameOnline: false, tag: "04a1b2c3" });
  assert.isNull(fold("event/nfc", "left")!.tag);
  for (const first of [900, 1100, 1000])
    fold(
      "event/voice/metrics",
      JSON.stringify({ asrMs: 120, firstSoundMs: first, text: "unlock the door" }),
    );
  const d = devices.get(ID)!;
  assert.strictEqual(d.ota?.line, "failed (code -3): no space");
  const stages = HomeDevices.stagesOf(d);
  assert.deepStrictEqual(
    stages.find((s) => s.name === "Heard to first sound"),
    {
      name: "Heard to first sound",
      lastMs: 1000,
      p50Ms: 1000,
      samples: 3,
    },
  );
  assert.notInclude(JSON.stringify(d.log), "unlock the door");
  // Each turn's Voice ID and recogniser figures are kept for her health model, stamped when heard, never its words.
  fold(
    "event/voice/metrics",
    JSON.stringify({
      at: "2026-11-18T00:00:00.000Z",
      text: "unlock the door",
      speaker: "owner",
      speakerScore: 0.41,
      lifted: true,
      same: 0.62,
      replay: { verdict: "pass", score: -4.2 },
      recogniser: { host: "voicebox:9000", hedge: "personal" },
    }),
    7_000,
  );
  assert.deepStrictEqual<unknown>(devices.get(ID)!.turns, [
    {
      at: 7_000,
      speaker: "owner",
      speakerScore: 0.41,
      lifted: true,
      same: 0.62,
      replay: { verdict: "pass", score: -4.2 },
      recogniser: { host: "voicebox:9000", hedge: "personal" },
    },
  ]);
  // The room loop's enrolment card is kept for the clients, a malformed one is not, and neither is logged.
  const card = {
    title: "Read these aloud",
    lead: "",
    lines: [{ text: "Hi Tessaya", state: "now", heard: 1, why: null }],
    mic: "Agora R1 (room mic)",
    level: 0.4,
    phase: "reading",
    summary: null,
  };
  const logged = d.log.length;
  fold("event/enrol", JSON.stringify(card));
  fold("event/enrol", JSON.stringify({ ...card, phase: "dancing" }));
  assert.deepStrictEqual<unknown>(devices.get(ID)!.enrol, card);
  assert.strictEqual(devices.get(ID)!.log.length, logged);
  // Her room loop's health report (each minute, retained) is kept for her health model, never logged or "seen";
  // a malformed one is not kept, and a stall is counted.
  const host = { host: "voicebox", at: 5, memAvailMb: 300, memPsiFull10: 29, cores: 4 };
  const report = {
    host,
    services: [],
    wake: { attempts: 3, accepts: 1, since: 1 },
    replay: { line: "", degraded: false },
    brain: { rttMs: 80, failures: [] },
    at: 5,
  };
  const seenBefore = devices.get(ID)!.lastSeen;
  fold("state/voicehost", JSON.stringify(report), 9_000);
  assert.isNull(devices.get(ID)!.voiceHost);
  fold(
    "state/voicehost",
    JSON.stringify({
      ...report,
      host: {
        ...host,
        memTotalMb: 8000,
        swapUsedMb: 900,
        memPsiSome10: 40,
        memPsiFull60: 25,
        cpuPsiSome10: 3,
        load1: 2,
      },
    }),
    9_000,
  );
  assert.strictEqual(devices.get(ID)!.voiceHost?.host.memPsiFull10, 29);
  assert.strictEqual(devices.get(ID)!.log.length, logged);
  assert.strictEqual(devices.get(ID)!.lastSeen, seenBefore);
  // What its loop learnt of his far voice is kept the same way; a malformed report clears it rather than lying.
  const learnt = { roomSamples: 4, farClips: 3, farAt: 9_100, forgotAt: null };
  fold("state/voice/learning", JSON.stringify(learnt), 9_100);
  assert.deepStrictEqual<unknown>(devices.get(ID)!.voiceLearning, learnt);
  fold("state/voice/learning", '{"farClips":"lots"}', 9_200);
  assert.isNull(devices.get(ID)!.voiceLearning);
  assert.strictEqual(devices.get(ID)!.log.length, logged);
  assert.strictEqual(devices.get(ID)!.lastSeen, seenBefore);
  fold("event/audio/stall", "{}", 9_400);
  fold("event/bt/stall", '{"lost":true}', 9_500);
  assert.deepStrictEqual(devices.get(ID)!.stalls, [9_500]);
  fold("state/online", "0");
  assert.isFalse(devices.get(ID)!.online);
  assert.isNull(HomeDevices.applyMessage(devices, "other/topic", "1", 1));
});

it.effect(
  "re-arms in-house voice and his mute after each boot, and refuses an offline device",
  () => {
    const { sent, topics, layer } = setup();
    return Effect.gen(function* () {
      const devices = yield* HomeDevices.HomeDevices;
      yield* devices.tick;
      const refused = yield* devices
        .command(ID, { op: "eye", mood: "happy" }, me)
        .pipe(Effect.flip);
      assert.include(refused.why, "offline");
      assert.lengthOf(sent, 0);

      yield* devices.receive(`${root}/state/online`, "1");
      yield* devices.command(ID, { op: "mute", muted: true }, me);
      sent.length = 0;
      yield* TestClock.adjust("20 seconds");
      assert.deepStrictEqual(topics(), [
        "cmd/voice/mode",
        "voice/ctl",
        "cmd/voice/mode",
        "voice/ctl",
        "cmd/voice/mode",
        "voice/ctl",
      ]);
      assert.deepStrictEqual(sent[0]!.payload, { mode: "inhouse" });
      assert.deepStrictEqual(sent[1]!.payload, { ev: "mute" });
      const view = (yield* devices.overview).devices[0]!;
      assert.deepStrictEqual(
        [view.id, view.configured, view.online, view.muted, view.earcons],
        [ID, true, true, true, true],
      );
      // Her cues off for this R1: kept, and retained on the broker so the room loop has it after a restart.
      sent.length = 0;
      yield* devices.command(ID, { op: "earcons", on: false }, me);
      assert.deepStrictEqual(sent, [
        { topic: "cmd/voice/earcons", payload: { on: false }, retain: true },
      ]);
      assert.isFalse((yield* devices.overview).devices[0]!.earcons);
      // Talking over her, kept the same way: his choice in Settings is the one the room loop runs.
      sent.length = 0;
      yield* devices.command(ID, { op: "talkOver", open: false }, me);
      assert.deepStrictEqual(sent, [
        { topic: "cmd/voice/talkover", payload: { mode: "keyword" }, retain: true },
      ]);
      assert.isFalse((yield* devices.overview).devices[0]!.talkOver);
      // The eye style, kept and retained so the Tessel gets it on every reconnect; Alive is the default and not stored.
      assert.strictEqual((yield* devices.overview).devices[0]!.eyeStyle, "alive");
      sent.length = 0;
      yield* devices.command(ID, { op: "eyeStyle", style: "glass" }, me);
      assert.deepStrictEqual(sent, [
        { topic: "cmd/eye/style", payload: { style: "glass" }, retain: true },
      ]);
      assert.strictEqual((yield* devices.overview).devices[0]!.eyeStyle, "glass");
      sent.length = 0;
      yield* devices.receive(`${root}/state/online`, "0");
      yield* devices.receive(`${root}/state/online`, "1");
      assert.deepInclude(sent, {
        topic: "cmd/eye/style",
        payload: { style: "glass" },
        retain: true,
      });
      yield* devices.command(ID, { op: "eyeStyle", style: "alive" }, me);
      assert.strictEqual((yield* devices.overview).devices[0]!.eyeStyle, "alive");
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "goes back to in-house, muted, when a transport trial is not kept, and not when it is",
  () => {
    const { sent, layer } = setup();
    return Effect.gen(function* () {
      const devices = yield* HomeDevices.HomeDevices;
      yield* devices.tick;
      yield* devices.receive(`${root}/state/online`, "1");
      yield* TestClock.adjust("20 seconds");
      sent.length = 0;

      yield* devices.command(ID, { op: "transport", transport: "agora" }, me);
      assert.isNotNull((yield* devices.overview).devices[0]!.revertAt);
      yield* TestClock.adjust("61 seconds");
      yield* devices.tick;
      const after = (yield* devices.overview).devices[0]!;
      assert.deepStrictEqual(
        [after.transport, after.muted, after.revertAt],
        ["inhouse", true, null],
      );
      assert.deepStrictEqual(
        sent.map((s) => s.payload),
        [{ mode: "agora" }, { mode: "inhouse" }, { ev: "mute" }],
      );

      yield* devices.command(ID, { op: "transport", transport: "agora" }, me);
      yield* devices.command(ID, { op: "transportConfirm" }, me);
      yield* TestClock.adjust("61 seconds");
      yield* devices.tick;
      assert.strictEqual((yield* devices.overview).devices[0]!.transport, "agora");
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "asks his phone before an agent's camera picture, and keeps a picture only inside his window",
  () => {
    const { topics, layer } = setup();
    return Effect.gen(function* () {
      const devices = yield* HomeDevices.HomeDevices;
      const inbox = yield* TessayaPhoneInbox;
      yield* devices.tick;
      yield* devices.receive(`${root}/state/online`, "1");
      const jpeg = new Uint8Array([0xff, 0xd8, 0xff]);
      assert.isFalse(yield* devices.acceptShot(ID, jpeg));

      const asked = yield* devices.command(ID, { op: "camera" }, agent);
      assert.strictEqual(asked.status, "asked");
      assert.notInclude(topics(), "cmd/camera/capture");
      const card = (yield* inbox.pending).find((p) =>
        p.title.startsWith("Take one camera picture"),
      );
      assert.strictEqual(card?.needs, "cloud-approve");
      assert.isTrue(yield* inbox.answerPrompt(card!.id, 0));
      yield* devices.tick;
      assert.include(topics(), "cmd/camera/capture");
      assert.isNotNull((yield* devices.overview).devices[0]!.camera.armedUntil);

      assert.isTrue(yield* devices.acceptShot(ID, jpeg));
      assert.isFalse(yield* devices.acceptShot(ID, jpeg));
      assert.include((yield* devices.cameraView(ID))!.dataUrl, "data:image/jpeg;base64,");
      yield* TestClock.adjust("11 minutes");
      yield* devices.tick;
      assert.isNull(yield* devices.cameraView(ID));

      // Her own camera asked in his conversation, his voice not matched: her own sensor, no card (19 Nov 05:05).
      const cardsBefore = (yield* inbox.pending).length;
      const unmatched = yield* devices.command(
        ID,
        { op: "camera" },
        { who: "Tessaya in the room", surface: "assistant" },
      );
      assert.strictEqual(unmatched.status, "done");
      assert.lengthOf(yield* inbox.pending, cardsBefore);
      // His own spoken request at the R1, his voice verified: his yes, through the same gate.
      const shots = () => topics().filter((t) => t.endsWith("cmd/camera/capture")).length;
      const before = shots();
      const his = yield* devices.command(
        ID,
        { op: "camera" },
        { who: "Tessaya in the room", surface: "assistant", approved: true },
      );
      assert.strictEqual(his.status, "done");
      assert.strictEqual(shots(), before + 1);
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  'his "Always allow" on a device card holds in the one grant store: his next ask needs no card',
  () => {
    // B-034: the device gate kept its own yes, so "always allow" never stopped these cards.
    const { topics, layer } = setup();
    const grants: Array<string> = [];
    const consent = Layer.mock(Consent)({
      set: (key, allow) =>
        Effect.sync(() => {
          if (allow) grants.push(key);
          return grants;
        }),
      holds: (key, origin) => Effect.succeed(origin?.hisVoice === true && grants.includes(key)),
    });
    const his = {
      kind: "device" as const,
      id: ID,
      label: "Tessel",
      hisVoice: true,
      member: OWNER_MEMBER_ID,
    };
    return Effect.gen(function* () {
      const devices = yield* HomeDevices.HomeDevices;
      const inbox = yield* TessayaPhoneInbox;
      yield* devices.tick;
      yield* devices.receive(`${root}/state/online`, "1");
      const restarts = () => topics().filter((t) => t.endsWith("cmd/reboot")).length;
      const asked = yield* devices
        .command(ID, { op: "reboot" }, { who: "Tessaya in the room", surface: "assistant" })
        .pipe(Effect.provideService(TurnOrigin, his));
      assert.strictEqual(asked.status, "asked");
      const card = (yield* inbox.pending).find((p) => p.buttons.includes("Always allow"));
      assert.isTrue(yield* inbox.answerPrompt(card!.id, 1));
      yield* devices.tick;
      assert.strictEqual(restarts(), 1);
      const again = yield* devices
        .command(ID, { op: "reboot" }, { who: "Tessaya in the room", surface: "assistant" })
        .pipe(Effect.provideService(TurnOrigin, his));
      assert.strictEqual(again.status, "done");
      assert.strictEqual(restarts(), 2);
      // An agent still asks.
      const agentAsk = yield* devices.command(ID, { op: "reboot" }, agent);
      assert.strictEqual(agentAsk.status, "asked");
    }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(consent))));
  },
);

it.effect("anyone mutes her at once; only the owner's verified voice or yes unmutes her", () => {
  const { topics, layer } = setup();
  return Effect.gen(function* () {
    const devices = yield* HomeDevices.HomeDevices;
    const inbox = yield* TessayaPhoneInbox;
    yield* devices.tick;
    yield* devices.receive(`${root}/state/online`, "1");
    const voice = { who: "Tessaya in the room", surface: "assistant" } as const;
    const ctl = () => topics().filter((t) => t.endsWith("voice/ctl")).length;
    const before = ctl();
    assert.strictEqual(
      (yield* devices.command(ID, { op: "mute", muted: true }, voice)).status,
      "done",
    );
    assert.strictEqual(ctl(), before + 1);
    const cards = (yield* inbox.pending).length;
    assert.strictEqual(
      (yield* devices.command(ID, { op: "mute", muted: false }, voice)).status,
      "asked",
    );
    assert.strictEqual(
      (yield* devices.command(ID, { op: "mute", muted: false }, agent)).status,
      "asked",
    );
    assert.isAbove((yield* inbox.pending).length, cards);
    assert.strictEqual(ctl(), before + 1);
    const owner = { ...voice, approved: true } as const;
    assert.strictEqual(
      (yield* devices.command(ID, { op: "mute", muted: false }, owner)).status,
      "done",
    );
    const button = {
      who: "the Tessel's s1.long button",
      surface: "agent",
      inPerson: true,
    } as const;
    assert.strictEqual(
      (yield* devices.command(ID, { op: "mute", muted: false }, button)).status,
      "done",
    );
  }).pipe(Effect.provide(layer));
});

it.effect("offers away-from-home on his phone when the R1 says it is away from home", () => {
  const { layer, away } = setup();
  return Effect.gen(function* () {
    const devices = yield* HomeDevices.HomeDevices;
    const inbox = yield* TessayaPhoneInbox;
    yield* devices.tick;
    // Back on its first entry: nothing to offer.
    yield* devices.receive(`${root}/event/net/away`, '{"away":false,"endpoint":0}');
    assert.lengthOf(yield* inbox.pending, 0);
    yield* devices.receive(`${root}/event/net/away`, '{"away":true,"endpoint":1}');
    yield* devices.receive(`${root}/event/net/away`, '{"away":true,"endpoint":1}');
    const cards = (yield* inbox.pending).filter((p) => p.title.includes("away from home"));
    assert.lengthOf(cards, 1);
    assert.isFalse(away());
    assert.isTrue(yield* inbox.answerPrompt(cards[0]!.id, 0));
    yield* devices.tick;
    assert.isTrue(away());
    // Settings is his own: no card; the way back is the same door.
    const off = yield* devices.command(ID, { op: "away", on: false }, me);
    assert.deepStrictEqual([off.status, away()], ["done", false]);
  }).pipe(Effect.provide(layer));
});

it.effect("shows the mute the Tessel reports, not only the last one the server sent", () => {
  const { layer } = setup();
  return Effect.gen(function* () {
    const devices = yield* HomeDevices.HomeDevices;
    yield* devices.tick;
    yield* devices.receive(`${root}/state/online`, "1");
    yield* devices.receive(
      `${root}/state/manifest`,
      JSON.stringify({
        deviceId: ID,
        kind: "r1",
        name: "R1",
        firmware: "smp-0.3.192",
        schema: 1,
        version: "m1",
        items: [
          {
            id: "mic.mute",
            label: "Microphone off",
            type: "bool",
            access: "read,write",
            safety: "free",
          },
        ],
      }),
    );
    const muted = () => devices.overview.pipe(Effect.map((o) => o.devices[0]!.muted));
    assert.isFalse(yield* muted());
    // S1 held, or turned face down: the Tessel mutes itself and says so; the server sent nothing.
    yield* devices.receive(`${root}/state/mic`, '{"muted":true,"src":"key"}');
    assert.isTrue(yield* muted());
    // The server's mute, then the owner's key lifts it on the Tessel: the Tessel's word wins.
    yield* devices.command(ID, { op: "mute", muted: true }, me);
    yield* devices.receive(`${root}/state/item/mic.mute`, '{"value":false}');
    assert.isFalse(yield* muted());
  }).pipe(Effect.provide(layer));
});

it.effect(
  "asks about away-from-home once: a no is kept, and the next move between hubs asks nothing",
  () => {
    const { layer, away } = setup();
    return Effect.gen(function* () {
      const devices = yield* HomeDevices.HomeDevices;
      const inbox = yield* TessayaPhoneInbox;
      yield* devices.tick;
      yield* devices.receive(`${root}/event/net/away`, '{"away":true,"endpoint":1}');
      const [card] = (yield* inbox.pending).filter((p) => p.title.includes("away from home"));
      assert.isTrue(yield* inbox.answerPrompt(card!.id, 2));
      yield* devices.tick;
      yield* devices.receive(`${root}/event/net/away`, '{"away":false,"endpoint":0}');
      yield* devices.receive(`${root}/event/net/away`, '{"away":true,"endpoint":1}');
      yield* devices.tick;
      assert.lengthOf(
        (yield* inbox.pending).filter((p) => p.title.includes("away from home")),
        0,
      );
      assert.isFalse(away());
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "runs a tapped tag's action, refuses an owner op on the act kind, and forgets the device",
  () => {
    const { sent, scenes, layer, record } = setup();
    return Effect.gen(function* () {
      const devices = yield* HomeDevices.HomeDevices;
      yield* devices.tick;
      yield* devices.receive(`${root}/state/online`, "1");
      const assign = yield* serveDevicesCall(
        {
          kind: "act",
          op: "nfcAssign",
          args: {
            uid: "04A1",
            label: "Desk dock",
            action: { kind: "scene", entityId: "scene.desk" },
          },
        },
        me,
      );
      assert.isTrue(assign.ok);
      yield* devices.receive(`${root}/event/nfc`, "04a1");
      assert.deepStrictEqual(scenes, [{ entity_id: "scene.desk" }]);

      const wrongKind = yield* serveDevicesCall(
        { kind: "act", op: "reboot", args: { id: ID } },
        me,
      );
      assert.isFalse(wrongKind.ok);
      assert.notInclude(
        sent.map((s) => s.topic),
        "cmd/reboot",
      );

      // Developer's raw command and log: his, from Settings only; never an agent's.
      const raw = { id: ID, path: "imu/stats", payload: { s: 10 } };
      const byAgent = yield* serveDevicesCall({ kind: "owner", op: "raw", args: raw }, agent);
      assert.isFalse(byAgent.ok);
      assert.notInclude(
        sent.map((s) => s.topic),
        "cmd/imu/stats",
      );
      const badPath = { ...raw, path: "../voice/say" };
      assert.isFalse((yield* serveDevicesCall({ kind: "owner", op: "raw", args: badPath }, me)).ok);
      assert.isTrue((yield* serveDevicesCall({ kind: "owner", op: "raw", args: raw }, me)).ok);
      assert.deepStrictEqual(sent.at(-1), { topic: "cmd/imu/stats", payload: { s: 10 } });
      const tail = yield* serveDevicesCall(
        { kind: "owner", op: "tail", args: { id: ID, since: 0 } },
        me,
      );
      assert.include(
        (tail.value as { lines: ReadonlyArray<{ topic: string }> }).lines.map((l) => l.topic),
        "event/nfc",
      );
      assert.isFalse(
        (yield* serveDevicesCall({ kind: "owner", op: "tail", args: { id: ID, since: 0 } }, agent))
          .ok,
      );

      const forgot = yield* serveDevicesCall({ kind: "act", op: "forget", args: { id: ID } }, me);
      assert.isTrue(forgot.ok);
      assert.isNull(record());
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "keeps the speaker controls off until the firmware says it drives one, then sends them and folds what it reports",
  () => {
    const { sent, layer } = setup();
    return Effect.gen(function* () {
      const devices = yield* HomeDevices.HomeDevices;
      yield* devices.tick;
      yield* devices.receive(`${root}/state/online`, "1");
      yield* TestClock.adjust("20 seconds");
      sent.length = 0;
      const pair = {
        kind: "act",
        op: "speaker",
        args: { id: ID, action: "pair", mac: "AA:BB:CC:DD:EE:FF" },
      } as const;

      const early = yield* serveDevicesCall(pair, me);
      assert.isFalse(early.ok);
      assert.include(early.error, "cannot drive a Bluetooth speaker");
      assert.isNull((yield* devices.overview).devices[0]!.speaker);
      assert.lengthOf(sent, 0);

      yield* devices.receive(`${root}/state/caps`, '{"fw":"smp-0.1.0","bt_speaker":true}');
      const badMac = yield* serveDevicesCall(
        { kind: "act", op: "speaker", args: { id: ID, action: "pair", mac: "AA:BB" } },
        me,
      );
      assert.isFalse(badMac.ok);
      assert.isTrue((yield* serveDevicesCall(pair, me)).ok);
      assert.deepStrictEqual(sent, [
        { topic: "cmd/bt/pair", payload: { mac: "AA:BB:CC:DD:EE:FF" } },
      ]);

      yield* devices.receive(
        `${root}/event/bt/devices`,
        '{"devices":[{"mac":"AA:BB:CC:DD:EE:FF","name":"Flip 5","rssi":-58,"audio":true},{"mac":"junk"}]}',
      );
      yield* devices.receive(
        `${root}/state/bt`,
        '{"state":"streaming","mac":"AA:BB:CC:DD:EE:FF","name":"Flip 5","out":"auto","saved":true}',
      );
      const speaker = (yield* devices.overview).devices[0]!.speaker!;
      assert.deepStrictEqual(
        [
          speaker.state,
          speaker.saved,
          speaker.output,
          speaker.found.length,
          speaker.found[0]!.name,
        ],
        [
          "streaming",
          { mac: "AA:BB:CC:DD:EE:FF", name: "Flip 5", kind: "speaker" },
          "auto",
          1,
          "Flip 5",
        ],
      );
      // No name from the firmware: the one it was heard by stays, and its Class of Device says headphones.
      yield* devices.receive(
        `${root}/state/bt`,
        '{"state":"idle","mac":"AA:BB:CC:DD:EE:FF","name":"","cod":2360344,"out":"auto","saved":true}',
      );
      assert.deepStrictEqual((yield* devices.overview).devices[0]!.speaker!.saved, {
        mac: "AA:BB:CC:DD:EE:FF",
        name: "Flip 5",
        cod: 2360344,
        kind: "headphones",
      });

      yield* devices.receive(
        `${root}/state/bt`,
        '{"state":"idle","mac":"","saved":false,"out":"onboard"}',
      );
      const after = (yield* devices.overview).devices[0]!.speaker!;
      assert.deepStrictEqual([after.state, after.saved, after.output], ["idle", null, "onboard"]);

      // Nothing paired: a Bluetooth route has nothing to put first, so nothing is sent.
      sent.length = 0;
      const route = yield* serveDevicesCall(
        { kind: "act", op: "speaker", args: { id: ID, action: "route", output: "bt" } },
        me,
      );
      assert.include(JSON.stringify(route), "Nothing is paired yet");
      assert.deepStrictEqual(sent, []);
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "runs a button's Tessaya action only when the R1 did nothing with the press, and round-trips a rebind",
  () => {
    const { sent, scenes, topics, layer } = setup();
    return Effect.gen(function* () {
      const devices = yield* HomeDevices.HomeDevices;
      yield* devices.tick;
      yield* devices.receive(`${root}/state/online`, "1");
      sent.length = 0;
      const press = (key: string, act: string, did: string, ms = 0) =>
        devices.receive(`${root}/event/key`, JSON.stringify({ key, act, ms, did }));
      const view = () => devices.overview.pipe(Effect.map((o) => o.devices[0]!));

      // S2 double, which he has not changed: the next persona, announced by the room loop.
      yield* press("s2", "double", "none");
      assert.deepStrictEqual(sent, [{ topic: "voice/persona", payload: {} }]);
      // Presses the R1 acted on itself are left alone.
      sent.length = 0;
      yield* press("s1", "long", "muted", 3000);
      yield* press("s2", "tap", "start");
      assert.lengthOf(sent, 0);

      // S1 long to a prompt: the R1 is told to do nothing there, and its ack is kept.
      yield* devices.command(
        ID,
        { op: "keyBind", slot: "s1.long", bind: { kind: "prompt", text: "Read me my day." } },
        me,
      );
      assert.deepStrictEqual(sent, [
        { topic: "cmd/key/bind", payload: { key: "s1", act: "long", do: "none" } },
      ]);
      yield* devices.receive(
        `${root}/state/key/bind`,
        '{"s1":{"double":"none","long":"none"},"s2":{"double":"none"},"s3":{"double":"vol_up","long":"sleep"}}',
      );
      const keys = (yield* view()).keys;
      assert.deepStrictEqual(
        [keys["s1.long"], keys["s3.double"], keys["s2.double"]],
        [
          { kind: "prompt", text: "Read me my day." },
          { kind: "device", do: "vol_up" },
          { kind: "persona" },
        ],
      );
      sent.length = 0;
      yield* press("s1", "long", "none", 3000);
      assert.deepStrictEqual(sent, [{ topic: "voice/ask", payload: { text: "Read me my day." } }]);

      // A hold runs on release, and not when it was held on into a long press.
      yield* devices.command(
        ID,
        { op: "keyBind", slot: "s3.hold", bind: { kind: "home", entityId: "light.desk" } },
        me,
      );
      sent.length = 0;
      yield* press("s3", "hold", "none");
      yield* press("s3", "hold_end", "none", 3500);
      assert.lengthOf(scenes, 0);
      yield* press("s3", "hold_end", "none", 800);
      assert.deepStrictEqual(scenes, [{ entity_id: "light.desk" }]);
      assert.deepStrictEqual(topics(), ["voice/say"]);

      // S2 double back to nothing; a refused rebind is shown; a fixed press cannot be rebound.
      yield* devices.command(
        ID,
        { op: "keyBind", slot: "s2.double", bind: { kind: "device", do: "none" } },
        me,
      );
      sent.length = 0;
      yield* press("s2", "double", "none");
      assert.lengthOf(sent, 0);
      yield* devices.receive(`${root}/state/key/bind`, '{"ok":false}');
      assert.include((yield* view()).keyNote, "refused");
      const fixed = yield* devices
        .command(ID, { op: "keyBind", slot: "s2.tap", bind: { kind: "mute" } }, me)
        .pipe(Effect.flip);
      assert.include(fixed.why, "cannot be changed");
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "keeps a newer Tessel's map in step: Tessaya's presses waited for, triple and headphone presses only once it reports them",
  () => {
    const { sent, layer } = setup();
    return Effect.gen(function* () {
      const devices = yield* HomeDevices.HomeDevices;
      yield* devices.tick;
      yield* devices.receive(`${root}/state/online`, "1");
      sent.length = 0;
      const bind = (slot: R1KeySlot, b: R1KeyBinding) =>
        devices.command(ID, { op: "keyBind", slot, bind: b }, me);

      // Until its map says triple, the newer presses are refused and nothing is saved or sent.
      const old = yield* bind("play.tap", { kind: "whatsNext" }).pipe(Effect.flip);
      assert.include(old.why, "firmware update");
      assert.lengthOf(sent, 0);

      // Its map: S2 double free on the device though Tessaya has it (the next persona), next.tap left to Tessaya
      // with nothing there. Each is put right, so the device waits for S2's double and not for next.
      yield* devices.receive(
        `${root}/state/key/bind`,
        JSON.stringify({
          ok: true,
          s1: { tap: "vol_up", double: "none", triple: "none", long: "mute" },
          s2: { tap: "talk", double: "none", triple: "none", long: "talk" },
          s3: { tap: "vol_down", double: "none", triple: "none", long: "sleep" },
          play: { tap: "talk" },
          next: { tap: "app" },
          prev: { tap: "none" },
        }),
      );
      assert.deepStrictEqual(sent, [
        { topic: "cmd/key/bind", payload: { key: "s2", act: "double", do: "app" } },
        { topic: "cmd/key/bind", payload: { key: "next", act: "tap", do: "none" } },
      ]);

      // A Tessaya action on a device press binds it as "app"; the device's own action by name.
      sent.length = 0;
      yield* bind("play.tap", { kind: "whatsNext" });
      yield* bind("s1.tap", { kind: "device", do: "vol_down" });
      assert.deepStrictEqual(sent, [
        { topic: "cmd/key/bind", payload: { key: "play", act: "tap", do: "app" } },
        { topic: "cmd/key/bind", payload: { key: "s1", act: "tap", do: "vol_down" } },
      ]);
      sent.length = 0;
      yield* devices.receive(
        `${root}/event/key`,
        JSON.stringify({ key: "play", act: "tap", ms: 0, did: "none" }),
      );
      assert.deepStrictEqual(sent, [{ topic: "voice/ask", payload: { text: "What's next?" } }]);

      // A long touch on the head is Tessaya's; a tap is the device's.
      yield* bind("head.long", { kind: "prompt", text: "What time is it?" });
      sent.length = 0;
      const felt: Array<unknown> = [];
      const off = onAction(
        (e) => void (e.kind === "body.felt" && felt.push([e.subject, e.outcome])),
      );
      yield* devices.receive(`${root}/event/touch`, '{"pad":"top","gesture":"tap"}');
      yield* devices.receive(`${root}/event/touch`, '{"pad":"top","gesture":"long"}');
      // a slide across the pads is a stroke, in the words every body uses
      yield* devices.receive(`${root}/event/touch`, '{"pad":"left>top","gesture":"stroke"}');
      off();
      assert.deepStrictEqual(sent, [{ topic: "voice/ask", payload: { text: "What time is it?" } }]);
      // and each is felt on her head, through Tumble's own nerves
      assert.deepStrictEqual(felt, [
        ["head", "pat"],
        ["head", "rest"],
        ["head", "stroke"],
      ]);
      // none of those made a sound (no conversation open: a sound never opens one); in one, her own sound answers it,
      // and the room loop says it only while neither of them is speaking
      sent.length = 0;
      yield* devices.receive(`${root}/event/session/start`, "{}");
      yield* devices.receive(`${root}/event/touch`, '{"pad":"left>top","gesture":"stroke"}');
      const sound = sent.find((s) => s.topic === "voice/say")?.payload as
        | { text: string; ifFree: boolean }
        | undefined;
      assert.isTrue(sound?.ifFree);
      assert.notStrictEqual(sound?.text, "");
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "tells the persona layers when he talks over her on a Tessel, for that Tessel only",
  () => {
    const { layer } = setup();
    const signals: Array<LayerSignal> = [];
    const layers = Layer.succeed(PersonaLayers, {
      all: [
        {
          id: "test",
          onTurn: async () => null,
          signal: (s) => void signals.push(s),
          http: async () => ({ status: 404 }),
        },
      ],
    });
    return Effect.gen(function* () {
      const devices = yield* HomeDevices.HomeDevices;
      yield* devices.tick;
      yield* devices.receive(`${root}/event/voice/metrics`, '{"bargedIn":true}');
      yield* devices.receive(`${root}/event/voice/barge`, "{}");
      assert.deepStrictEqual(signals, [{ kind: "bargeIn", vessel: ID }]);
    }).pipe(Effect.provide(layer.pipe(Layer.provide(layers))));
  },
);

it.effect("turns the R1's screen as asked and shows what it reports back", () => {
  const { sent, layer } = setup();
  return Effect.gen(function* () {
    const devices = yield* HomeDevices.HomeDevices;
    yield* devices.tick;
    yield* devices.receive(`${root}/state/online`, "1");
    sent.length = 0;
    // Firmware that never reported its screen cannot turn it: refused, nothing sent.
    const old = yield* devices.command(ID, { op: "display", set: "flipped" }, me).pipe(Effect.flip);
    assert.include(old.why, "firmware update");
    assert.lengthOf(sent, 0);
    yield* devices.receive(`${root}/state/display`, '{"rotate":0,"mode":"auto"}');
    for (const set of ["auto", "normal", "flipped", "calibrate"] as const)
      yield* devices.command(ID, { op: "display", set }, me);
    assert.deepStrictEqual(
      sent.map((s) => s.payload),
      [{ mode: "auto" }, { deg: 0 }, { deg: 180 }, { mode: "calibrate" }],
    );
    yield* devices.receive(`${root}/state/display`, '{"rotate":180,"mode":"auto"}');
    const view = () => devices.overview.pipe(Effect.map((o) => o.devices[0]!.display));
    assert.deepStrictEqual(yield* view(), { rotate: 180, mode: "auto", note: null });
    yield* devices.receive(`${root}/state/display`, '{"ok":false,"reason":"not standing"}');
    assert.deepStrictEqual(yield* view(), { rotate: 180, mode: "auto", note: "not standing" });
  }).pipe(Effect.provide(layer));
});

it.effect("in a body, his own volume change is kept for that body, and a rule's is not", () => {
  const { layer } = setup();
  return Effect.gen(function* () {
    const devices = yield* HomeDevices.HomeDevices;
    const bodies = yield* VesselBodies;
    yield* devices.tick;
    yield* devices.receive(`${root}/state/online`, "1");
    yield* bodies.setLinksHost("tags.example.com");
    const mint = yield* bodies.mint({ uid: "04a1b2c3d4e5f6", type: "dock", name: "Kitchen dock" });
    yield* devices.receive(
      `${root}/state/item/body.tags`,
      JSON.stringify({ value: [{ uid: "04a1b2c3d4e5f6", url: mint.url }] }),
    );
    yield* bodies.settle(ID);
    const rule = { who: 'rule "night dim"', surface: "assistant" } as const;
    assert.notInclude(
      (yield* devices.command(ID, { op: "volume", to: "down" }, rule)).line,
      "Kept",
    );
    assert.deepStrictEqual((yield* bodies.view).bodies[0]!.values, {});
    assert.include(
      (yield* devices.command(ID, { op: "volume", to: "max" }, me)).line,
      "Kept for the Kitchen dock.",
    );
    assert.deepStrictEqual((yield* bodies.view).bodies[0]!.values, { "audio.volume": 100 });
  }).pipe(Effect.provide(layer));
});

it.effect(
  "sets how loud she speaks on the R1 in steps from the level it reports, and keeps it",
  () => {
    const { sent, layer } = setup();
    return Effect.gen(function* () {
      const devices = yield* HomeDevices.HomeDevices;
      yield* devices.tick;
      yield* devices.receive(`${root}/state/online`, "1");
      sent.length = 0;
      const set = (to: "up" | "down" | "max" | "default") =>
        devices.command(ID, { op: "volume", to }, agent);
      // No report yet: a step starts from the firmware's 0 dB.
      assert.include((yield* set("up")).line, "louder");
      // The firmware's own report wins (his S1/S3 presses change it too).
      yield* devices.receive(`${root}/state/volume`, '{"pct":40}');
      yield* set("down");
      yield* devices.receive(`${root}/state/volume`, '{"pct":25}');
      yield* set("max");
      yield* devices.receive(`${root}/state/volume`, '{"pct":100}');
      assert.strictEqual((yield* set("max")).line, "Already as loud as this device goes.");
      yield* set("default");
      assert.deepStrictEqual(
        sent.map((s) => [s.topic, s.payload]),
        [
          ["cmd/volume", { pct: 86 }],
          ["cmd/volume", { pct: 25 }],
          ["cmd/volume", { pct: 100 }],
          ["cmd/volume", { pct: 100 }],
          ["cmd/volume", { pct: 71 }],
        ],
      );
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "keeps the R1's manifest and values in the registry, shows them, and sends an item write it acknowledges",
  () => {
    const { sent, layer } = setup();
    return Effect.gen(function* () {
      const devices = yield* HomeDevices.HomeDevices;
      const registry = yield* DeviceRegistry;
      yield* devices.tick;
      yield* devices.receive(`${root}/state/online`, "1");
      yield* devices.receive(
        `${root}/state/manifest`,
        JSON.stringify({
          deviceId: ID,
          kind: "r1",
          name: "R1",
          firmware: "smp-0.3.46",
          schema: 1,
          version: "cb7e6b0d",
          items: [
            {
              id: "power.battery_pct",
              label: "Battery",
              type: "number",
              unit: "%",
              range: [0, 100],
              access: "read",
              safety: "free",
            },
            {
              id: "audio.volume",
              label: "Volume",
              type: "number",
              range: [0, 100],
              access: "read,write",
              safety: "free",
            },
            // The device calls its camera free; the server's floor makes it his owner yes.
            {
              id: "camera.capture",
              label: "Camera",
              type: "action",
              access: "write",
              safety: "free",
            },
          ],
        }),
      );
      yield* devices.receive(`${root}/state/power`, '{"battery_pct":64,"charging":false}');
      const r1 = (yield* registry.get(ID))!;
      assert.deepStrictEqual(
        r1.items.map((i) => [i.id, i.safety, i.privacy === true]),
        [
          ["power.battery_pct", "free", false],
          ["audio.volume", "free", false],
          ["camera.capture", "owner", true],
        ],
      );
      const view = (yield* devices.overview).devices[0]!;
      assert.deepStrictEqual([view.batteryPct, view.charging], [64, false]);
      sent.length = 0;
      const write = yield* registry
        .write(ID, "audio.volume", 40)
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* devices.receive(`${root}/state/item/ack`, '{"cmd":"item/audio.volume","ok":true}');
      assert.strictEqual((yield* Fiber.join(write)).status, "done");
      assert.deepStrictEqual(sent, [{ topic: "cmd/item/audio.volume", payload: { value: 40 } }]);
      const refused = yield* registry.write(ID, "audio.volume", 140).pipe(Effect.flip);
      assert.include(refused.why, "from 0 to 100");
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "reads the R1's battery for any vessel's turn and gates each set by its safety class, the camera on his phone",
  () => {
    const { sent, topics, layer } = setup();
    return Effect.gen(function* () {
      const devices = yield* HomeDevices.HomeDevices;
      const inbox = yield* TessayaPhoneInbox;
      const her = { who: "Tessaya via R1", surface: "assistant" } as const;
      yield* devices.tick;
      yield* devices.receive(`${root}/state/online`, "1");
      yield* devices.receive(
        `${root}/state/manifest`,
        JSON.stringify({
          deviceId: ID,
          kind: "r1",
          name: "R1",
          schema: 1,
          items: [
            {
              id: "power.battery_pct",
              label: "Battery",
              type: "number",
              unit: "%",
              range: [0, 100],
              access: "read",
              safety: "free",
              group: "power",
            },
            {
              id: "audio.volume",
              label: "Volume",
              type: "number",
              range: [0, 100],
              access: "read,write",
              safety: "free",
            },
            {
              id: "audio.output",
              label: "Output",
              type: "enum",
              values: ["speaker", "bt", "auto"],
              access: "read,write",
              safety: "confirm",
            },
            {
              id: "camera.capture",
              label: "Camera",
              type: "action",
              access: "write",
              safety: "owner",
              privacy: true,
            },
            {
              id: "eye.style",
              label: "Eyes style",
              type: "enum",
              values: ["classic", "glass", "alive"],
              access: "read,write",
              safety: "free",
            },
          ],
        }),
      );
      yield* devices.receive(`${root}/state/power`, '{"battery_pct":14,"charging":false}');
      const call = (kind: "read" | "act", op: string, args: Record<string, unknown>) =>
        serveDevicesCall({ kind, op, args }, her);
      // device_read: the battery with its words and age.
      const read = (yield* call("read", "read", { id: ID, items: ["power.battery_pct"] })) as {
        value: {
          values: Array<{ item: string; value: unknown; said: string; ageSeconds: number }>;
        };
      };
      assert.deepStrictEqual(read.value.values, [
        { item: "power.battery_pct", label: "Battery", value: 14, said: "14 %", ageSeconds: 0 },
      ] as never);
      // free: at once, as an item write the R1 acknowledges.
      sent.length = 0;
      const ack = yield* devices
        .command(ID, { op: "item", itemId: "audio.volume", value: 30 }, her)
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* devices.receive(`${root}/state/item/ack`, '{"cmd":"item/audio.volume","ok":true}');
      assert.strictEqual((yield* Fiber.join(ack)).line, "Volume on R1 is now 30.");
      // "Make her eyes glassy": the item write takes the Settings path, so the choice is saved and retained.
      sent.length = 0;
      yield* call("act", "set", { id: ID, itemId: "eye.style", value: "glass" });
      assert.deepStrictEqual(sent, [
        { topic: "cmd/eye/style", payload: { style: "glass" }, retain: true },
      ]);
      assert.strictEqual((yield* devices.overview).devices[0]!.eyeStyle, "glass");
      // confirm: she asks him first; his yes in the conversation lets it run.
      const first = yield* devices.command(
        ID,
        { op: "item", itemId: "audio.output", value: "bt" },
        her,
      );
      assert.strictEqual(first.status, "confirm");
      assert.notInclude(topics(), "cmd/item/audio.output");
      const yes = yield* devices
        .command(ID, { op: "item", itemId: "audio.output", value: "bt", confirmed: true }, her)
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* devices.receive(`${root}/state/item/ack`, '{"cmd":"item/audio.output","ok":true}');
      assert.strictEqual((yield* Fiber.join(yes)).status, "done");
      // An agent's confirm item, and anyone's camera, wait for his yes on the phone.
      assert.strictEqual(
        (yield* devices.command(ID, { op: "item", itemId: "audio.output", value: "auto" }, agent))
          .status,
        "asked",
      );
      const asked = yield* call("act", "set", { id: ID, itemId: "camera.capture" });
      assert.deepStrictEqual((asked as { value: { status: string } }).value.status, "asked");
      assert.notInclude(topics(), "cmd/camera/capture");
      const card = (yield* inbox.pending).find((p) => p.more?.includes("camera.capture"));
      assert.strictEqual(card?.needs, "cloud-approve");
      assert.isTrue(yield* inbox.answerPrompt(card!.id, 0));
      yield* devices.tick;
      // His yes: the picture goes through the R1's own window, with the live light on.
      assert.include(topics(), "cmd/camera/capture");
      const r1 = (yield* devices.overview).registry!.find((d) => d.deviceId === ID)!;
      assert.deepStrictEqual(
        r1.live?.map((l) => l.itemId),
        ["camera.capture"],
      );
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "gives every device the household's shared voices, retained one per member, and clears a member who is gone",
  () => {
    const { sent, layer } = setup();
    const profile = (id: string, version: number) => ({
      id,
      name: id,
      kind: "saved" as const,
      model: "m",
      centroid: "AACAPw==",
      samples: 5,
      sources: ["spoken" as const],
      enrolledAt: "2026-11-13T00:00:00Z",
      version,
      updatedAt: "2026-11-13T00:00:00Z",
    });
    return Effect.gen(function* () {
      const devices = yield* HomeDevices.HomeDevices;
      const voices = yield* VoiceForgets;
      yield* devices.tick;
      yield* voices.setProfiles([profile("sara", 1)]);
      // A device that comes online gets every member's voice at once.
      yield* devices.receive(`${root}/state/online`, "1");
      const voiceSends = () => sent.filter((s) => s.topic.startsWith("voice/profile/"));
      assert.deepStrictEqual(
        voiceSends().map((s) => [s.topic, (s.payload as { version: number }).version, s.retain]),
        [["voice/profile/sara", 1, true]],
      );
      sent.length = 0;
      yield* voices.setProfiles([profile("omar", 1)]);
      yield* TestClock.adjust("1 second");
      assert.deepStrictEqual(
        voiceSends().map((s) => [s.topic, s.payload, s.retain]),
        [
          ["voice/profile/omar", profile("omar", 1), true],
          ["voice/profile/sara", "", true],
        ],
      );
    }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(VoiceForgetsLayer))));
  },
);

it.effect(
  "asks the R1 that held an act, runs it on its verified answer or the phone's yes, and never on a press elsewhere",
  () => {
    const { sent, layer } = setup();
    const ran: Array<unknown> = [];
    const held = (member: string | null) => ({
      device: ID,
      what: "settings set",
      member,
      needs: 2 as const,
      phone: true,
      run: (raised: unknown) => Effect.sync(() => void ran.push(raised)),
    });
    return Effect.gen(function* () {
      const devices = yield* HomeDevices.HomeDevices;
      const stepUps = yield* StepUps;
      const inbox = yield* TessayaPhoneInbox;
      yield* devices.tick;
      const act = yield* stepUps.hold(held("owner"));
      assert.deepStrictEqual(
        sent.filter((s) => s.topic === "voice/stepup").map((s) => s.payload),
        [{ act, shared: true }],
      );
      // The act waits as a card on the phone too, so nothing is lost.
      assert.deepStrictEqual(
        (yield* inbox.pending).map((p) => p.id),
        [act],
      );
      const done = (from: string, how: string, ok = true) =>
        devices.receive(
          `freya/r1/${from}/voice/stepup/done`,
          JSON.stringify({ act, ok, how, member: "maya" }),
        );
      // S2 on another R1, S2 on this one (presence is only A1), and a reply that didn't verify: still held.
      yield* done("r1-other", "voice");
      yield* done(ID, "button");
      yield* done(ID, "voice", false);
      assert.deepStrictEqual(ran, []);
      yield* done(ID, "voice");
      assert.deepStrictEqual(ran, [{ member: "maya", assurance: 2 }]);
      assert.deepStrictEqual(yield* inbox.pending, []);
      // Answered once: a later answer finds nothing.
      yield* done(ID, "session");
      assert.strictEqual(ran.length, 1);
      // With no voice answer, the phone's yes runs it.
      const second = yield* stepUps.hold(held("owner"));
      assert.isTrue(yield* inbox.answerPrompt(second, 0));
      yield* TestClock.adjust("2 seconds");
      assert.deepStrictEqual(ran.at(-1), { member: "owner", assurance: 2 });
      // A replay's held act never reaches his phone; its own answer still runs it.
      const replay = yield* stepUps.hold({ ...held("owner"), phone: false });
      assert.deepStrictEqual(yield* inbox.pending, []);
      assert.isTrue(
        yield* stepUps.settle(ID, { act: replay, ok: true, how: "voice", member: null }),
      );
    }).pipe(
      Effect.provide(
        layer.pipe(
          Layer.provideMerge(
            StepUpsLayer.pipe(Layer.provide(inboxLayer), Layer.provide(TessayaDatabaseMemory)),
          ),
        ),
      ),
    );
  },
);

it.effect(
  "gives every device each member's own persona and voice, retained, and clears them when they go",
  () => {
    const { sent, layer } = setup();
    return Effect.gen(function* () {
      const devices = yield* HomeDevices.HomeDevices;
      const prefs = yield* MemberPreferences;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO tessaya_member_preferences (member_id, key, value, updated_at)
        VALUES ('maya', 'persona', 'Freya', 'x'), ('maya', 'units', 'metric', 'x'), ('omar', 'voice', 'eve', 'x')`;
      yield* devices.tick;
      yield* devices.receive(`${root}/state/online`, "1");
      const prefSends = () => sent.filter((s) => s.topic.startsWith("voice/prefs/"));
      assert.deepStrictEqual(
        prefSends().map((s) => [s.topic, s.payload, s.retain]),
        [
          ["voice/prefs/maya", { persona: "Freya" }, true],
          ["voice/prefs/omar", { voice: "eve" }, true],
        ],
      );
      sent.length = 0;
      yield* sql`DELETE FROM tessaya_member_preferences WHERE member_id = 'maya' AND key = 'persona'`;
      yield* prefs.changed("maya");
      assert.deepStrictEqual(
        prefSends().map((s) => [s.topic, s.payload, s.retain]),
        [["voice/prefs/maya", "", true]],
      );
    }).pipe(
      Effect.provide(
        layer.pipe(
          Layer.provideMerge(
            MemberPreferencesLayer.pipe(Layer.provideMerge(TessayaDatabaseMemory)),
          ),
        ),
      ),
    );
  },
);

it.effect(
  "reaches his Bluetooth devices by the names he uses, says the truth of the result, and pairs a new one after a scan",
  () => {
    const { sent, layer } = setup();
    return Effect.gen(function* () {
      const devices = yield* HomeDevices.HomeDevices;
      const registry = yield* DeviceRegistry;
      const him = { who: "Tessaya via R1", surface: "assistant", approved: true } as const;
      yield* devices.tick;
      yield* devices.receive(`${root}/state/online`, "1");
      yield* devices.receive(`${root}/state/caps`, '{"bt_speaker":true}');
      yield* devices.receive(
        `${root}/state/manifest`,
        JSON.stringify({
          deviceId: ID,
          kind: "r1",
          name: "R1",
          schema: 1,
          items: [
            {
              id: "audio.output",
              label: "Output",
              type: "enum",
              values: ["speaker", "bt", "auto"],
              access: "read,write",
              safety: "confirm",
            },
            {
              id: "bt.connect",
              label: "Connect Bluetooth",
              type: "action",
              access: "write",
              safety: "owner",
            },
          ],
        }),
      );
      // The R1's bond (no name of its own) and his laptop's paired list (names by address).
      yield* devices.receive(
        `${root}/state/bt`,
        '{"state":"idle","mac":"E8:07:BF:35:26:5C","name":"","saved":true}',
      );
      yield* registry.publish("client", {
        deviceId: "desktop-pc",
        kind: "desktop",
        name: "PC",
        schema: 1,
        items: [
          {
            id: "bt.paired",
            label: "Paired Bluetooth",
            type: "list",
            access: "read",
            safety: "free",
          },
        ],
      });
      yield* registry.report("client", "desktop-pc", [
        {
          itemId: "bt.paired",
          value: [
            { name: "MINISO-V5", mac: "E8:07:BF:35:26:5C" },
            { name: "WH-1000XM4", mac: "14:C6:00:00:00:01" },
          ],
        },
      ]);
      const say = (value: unknown, by: HomeDevices.DeviceActor = him) =>
        devices.command(ID, { op: "item", itemId: "bt.connect", value }, by);
      const connect = (value: unknown, state: string, mac = "E8:07:BF:35:26:5C") =>
        Effect.gen(function* () {
          sent.length = 0;
          const fiber = yield* say(value).pipe(Effect.forkChild({ startImmediately: true }));
          yield* devices.receive(`${root}/state/bt`, JSON.stringify({ state, mac, saved: true }));
          return yield* Fiber.join(fiber);
        });
      // "Switch to my speakers": the speaker, by its address, and the truth when it connects.
      const ok = yield* connect({ name: "my speakers" }, "connected");
      assert.deepStrictEqual(sent, [
        { topic: "cmd/audio/output", payload: { to: "bt", mac: "E8:07:BF:35:26:5C" } },
      ]);
      assert.strictEqual(ok.line, "Connected to MINISO-V5. I'll play through it.");
      // Taken by another phone: she says so, and how to fix it.
      const busy = yield* connect("the Miniso", "failed");
      assert.include(busy.line, "connected to another phone or laptop: disconnect it there first");
      // His headphones, known only from the laptop's list.
      const phones = yield* connect("my headphones", "connected", "14:C6:00:00:00:01");
      assert.strictEqual(phones.line, "Connected to WH-1000XM4. I'll play through it.");
      // His headphones on it, as headphones: he is by this Tessel (B-043).
      yield* devices.receive(
        `${root}/state/bt`,
        '{"state":"connected","mac":"14:C6:00:00:00:01","name":"WH-1000XM4","kind":"headphones","saved":true}',
      );
      assert.deepInclude((yield* peopleHere(ID))[0], { member: OWNER_MEMBER_ID, guest: false });
      // Nothing by that name: no guess.
      assert.include((yield* say("the kitchen radio")).line, "If it's new, ask me to pair it");
      // "Pair my new JBL": a scan, his cue, then the match from the scan is paired.
      sent.length = 0;
      const pair = yield* say({ name: "new JBL speaker", pair: true });
      assert.include(pair.line, "Put it in pairing mode");
      assert.deepStrictEqual(sent, [{ topic: "cmd/bt/scan", payload: { secs: 12 } }]);
      sent.length = 0;
      yield* devices.receive(
        `${root}/event/bt/devices`,
        JSON.stringify({
          devices: [{ mac: "AA:BB:CC:DD:EE:01", name: "JBL Flip 5", rssi: -50, audio: true }],
        }),
      );
      assert.deepStrictEqual(sent, [
        { topic: "cmd/bt/pair", payload: { mac: "AA:BB:CC:DD:EE:01" } },
      ]);
      yield* devices.receive(
        `${root}/state/bt`,
        '{"state":"connected","mac":"AA:BB:CC:DD:EE:01","saved":true}',
      );
      assert.deepInclude(sent, {
        topic: "voice/say",
        payload: { text: "Connected to JBL Flip 5. I'll play through it." },
      });
      // A speaker took over from his headphones: they no longer place him here.
      assert.deepStrictEqual(yield* peopleHere(ID), []);
      // A rehearsal is answered the same way and sends nothing.
      sent.length = 0;
      const dry = { ...him, dryRun: true } as const;
      assert.strictEqual(
        (yield* say({ name: "the Miniso" }, dry)).line,
        "Connecting to MINISO-V5.",
      );
      assert.include((yield* say({ name: "new one", pair: true }, dry)).line, "pairing mode");
      assert.deepStrictEqual(sent, []);
    }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(presenceLayer))));
  },
);

it.effect(
  "forgets a device when he asks his Tessaya, never for an outside agent, and drops a pretend R1",
  () => {
    const { layer } = setup();
    return Effect.gen(function* () {
      const devices = yield* HomeDevices.HomeDevices;
      const registry = yield* DeviceRegistry;
      yield* devices.tick;
      yield* devices.receive("freya/r1/replay-p5/state/online", "1");
      yield* devices.receive("freya/r1/replay-p5/state/power", '{"battery_pct":40}');
      assert.deepStrictEqual(
        (yield* devices.overview).devices.map((d) => d.id),
        [ID],
      );
      yield* registry.publish("client", {
        deviceId: "phone-old",
        kind: "phone",
        name: "Old phone",
        schema: 1,
        items: [],
      });
      const refused = yield* devices
        .command("phone-old", { op: "forget" }, agent)
        .pipe(Effect.flip);
      assert.include(refused.why, "Only he forgets");
      yield* devices.command(
        "phone-old",
        { op: "forget" },
        { who: "Tessaya via R1", surface: "assistant" },
      );
      assert.isNull(yield* registry.get("phone-old"));
    }).pipe(Effect.provide(layer));
  },
);

it("folds firmware 0.3.52's topics: the route he chose apart from where replies play, mute, the motion sensor", () => {
  const devices = new Map<string, HomeDevices.Heard>();
  const fold = (topic: string, payload: string) =>
    HomeDevices.applyMessage(devices, `${root}/${topic}`, payload, 1000)!.items;
  fold("state/caps", '{"bt_speaker":true}');
  assert.deepStrictEqual(
    fold("state/audio/output", '{"out":"onboard","wanted":"bt","device":""}'),
    [
      { itemId: "audio.output", value: "bt" },
      { itemId: "audio.playing", value: "speaker" },
      { itemId: "audio.device", value: "" },
    ],
  );
  // Before 0.3.52 `out` was the route.
  assert.deepStrictEqual(fold("state/audio/output", '{"out":"auto"}')[0], {
    itemId: "audio.output",
    value: "auto",
  });
  fold(
    "state/bt",
    '{"state":"idle","mac":"E8:07:BF:35:26:5C","saved":true,"out":"onboard","wanted":"bt"}',
  );
  assert.include(devices.get(ID)!.speaker, { output: "bt", playing: "onboard" });
  assert.deepStrictEqual(fold("state/mic", '{"mute":true}'), [{ itemId: "mic.mute", value: true }]);
  assert.deepStrictEqual(
    fold("state/imu/present", '{"present":false,"why":"no answer (SDA high)"}'),
    [{ itemId: "imu.present", value: false }],
  );
  assert.include(devices.get(ID)!.log.at(-1)!.text, "no answer (SDA high)");
  assert.deepStrictEqual(fold("state/voice", '{"ev":"refused","why":"no session","bytes":3200}'), [
    { itemId: "voice.refused", value: "no session" },
  ]);
  // An unreadable battery is unknown, not the last level.
  assert.deepStrictEqual(fold("state/power", '{"battery_pct":null,"charging":false}'), [
    { itemId: "power.battery_pct", value: null },
    { itemId: "power.charging", value: false },
  ]);
});

it.effect("knows his saved devices from the R1's bonds and says when one has forgotten it", () => {
  const { sent, layer } = setup();
  return Effect.gen(function* () {
    const devices = yield* HomeDevices.HomeDevices;
    const him = { who: "Tessaya via R1", surface: "assistant", approved: true } as const;
    yield* devices.tick;
    yield* devices.receive(`${root}/state/online`, "1");
    yield* devices.receive(`${root}/state/caps`, '{"bt_speaker":true}');
    yield* devices.receive(
      `${root}/state/manifest`,
      JSON.stringify({
        deviceId: ID,
        kind: "r1",
        name: "R1",
        schema: 1,
        items: [
          {
            id: "bt.connect",
            label: "Connect Bluetooth",
            type: "action",
            access: "write",
            safety: "owner",
          },
        ],
      }),
    );
    yield* devices.receive(
      `${root}/state/bt/bonds`,
      JSON.stringify({
        devices: [
          {
            mac: "E8:07:BF:35:26:5C",
            name: "MINISO-V5",
            cod: 2360340,
            kind: "speaker",
            connected: true,
          },
          {
            mac: "14:C6:00:00:00:01",
            name: "Galaxy X",
            cod: 2360324,
            kind: "headset",
            connected: false,
          },
        ],
      }),
    );
    sent.length = 0;
    const fiber = yield* devices
      .command(ID, { op: "item", itemId: "bt.connect", value: { name: "my headphones" } }, him)
      .pipe(Effect.forkChild({ startImmediately: true }));
    assert.deepStrictEqual(sent, [
      { topic: "cmd/audio/output", payload: { to: "bt", mac: "14:C6:00:00:00:01" } },
    ]);
    yield* devices.receive(
      `${root}/state/bt`,
      '{"state":"failed","mac":"14:C6:00:00:00:01","reason":"repair-needed","saved":true}',
    );
    assert.include(
      (yield* Fiber.join(fiber)).line,
      "Galaxy X has forgotten me. Put it in pairing mode",
    );
    // He asked to play through it, so it is first in his order now.
    assert.deepStrictEqual(
      (yield* devices.overview).devices[0]!.speaker!.outputs!.map((o) => o.id),
      ["14:C6:00:00:00:01", "speaker", "E8:07:BF:35:26:5C"],
    );
    // 18 Nov, 00:38 GMT+5: a voice not sure enough asked twice in different words; one card, in plain words.
    const inbox = yield* TessayaPhoneInbox;
    const unsure = { who: "Tessaya via Tessel", surface: "assistant" } as const;
    const connect = (name: string, by: HomeDevices.DeviceActor) =>
      devices.command(ID, { op: "item", itemId: "bt.connect", value: { name } }, by);
    assert.strictEqual((yield* connect("Galaxy X", unsure)).status, "asked");
    const first = (yield* inbox.pending)[0]!.id;
    // 00:37-00:45: asked again while it waits, the card he is answering stays, so his yes there still does it.
    const again = yield* connect("my headphones", unsure);
    assert.strictEqual(again.status, "asked");
    assert.include(again.line, "nothing new was sent");
    const cards = yield* inbox.pending;
    assert.lengthOf(cards, 1);
    assert.strictEqual(cards[0]!.id, first);
    assert.strictEqual(cards[0]!.title, "Connect R1 to your Galaxy X?");
    assert.notInclude(cards[0]!.detail, "bt.connect");
    assert.include(cards[0]!.more ?? "", "bt.connect");
    // Connected anyway: the card is no longer wanted.
    yield* devices.receive(
      `${root}/state/bt`,
      '{"state":"connected","mac":"14:C6:00:00:00:01","saved":true}',
    );
    assert.lengthOf(yield* inbox.pending, 0);
    // His own conversation, his own paired speaker: it connects with no card.
    sent.length = 0;
    const own = yield* connect("my speaker", { ...unsure, his: true }).pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    assert.deepStrictEqual(sent, [
      { topic: "cmd/audio/output", payload: { to: "bt", mac: "E8:07:BF:35:26:5C" } },
    ]);
    // A connect just sent is under way: "do it" again sends nothing and asks for no new yes.
    const busy = yield* connect("my speaker", unsure);
    assert.strictEqual(busy.status, "done");
    assert.include(busy.line, "nothing new was sent");
    assert.lengthOf(sent, 1);
    assert.lengthOf(yield* inbox.pending, 0);
    yield* devices.receive(
      `${root}/state/bt`,
      '{"state":"connected","mac":"E8:07:BF:35:26:5C","saved":true}',
    );
    assert.strictEqual((yield* Fiber.join(own)).status, "done");
    assert.lengthOf(yield* inbox.pending, 0);
    // Connected and playing there, live: asked again, she says so; no card.
    const there = yield* connect("my speaker", unsure);
    assert.strictEqual(there.status, "done");
    assert.include(there.line, "plays through it now");
    assert.lengthOf(yield* inbox.pending, 0);
  }).pipe(Effect.provide(layer));
});

it("swaps an R1 mic frame's PCM for the phone's, keeping its header and marking the source", () => {
  const head = Buffer.alloc(16);
  head.writeUInt32LE(7, 0);
  head.writeUInt16LE(1, 12);
  const frame = Buffer.concat([head, Buffer.alloc(1920, 1)]);
  const out = HomeDevices.phoneFrame(frame, {
    kind: "headphones",
    mic: (n) => Buffer.alloc(n, 9),
  });
  assert.strictEqual(out.readUInt32LE(0), 7);
  assert.strictEqual(out.readUInt16LE(12), 1 | 16 | HomeDevices.UP_FLAG_PHONE);
  assert.deepStrictEqual([out.length, out[16], out.at(-1)], [frame.length, 9, 9]);
  const loud = HomeDevices.phoneFrame(frame, { kind: "speaker", mic: (n) => Buffer.alloc(n) });
  assert.strictEqual(loud.readUInt16LE(12), 1 | HomeDevices.UP_FLAG_PHONE);
});

it("routes to the first output in his order that can play now, paging one above her speaker", () => {
  const HP = "AA:00:00:00:00:46";
  const OFFICE = "BB:00:00:00:00:77";
  const cases: Array<[Array<string>, Array<string>, Array<string>, unknown]> = [
    // order, connected, skipped, route
    [["speaker", HP], [HP], [], { to: "speaker" }],
    [[HP, "speaker"], [HP], [], { to: "bt", mac: HP }],
    [[HP, OFFICE, "speaker"], [OFFICE], [], { to: "bt", mac: OFFICE }],
    [[HP, "speaker", OFFICE], [], [], { to: "bt", mac: HP }],
    [[HP, "speaker"], [HP], [HP], { to: "speaker" }],
    [[HP, OFFICE, "speaker"], [HP, OFFICE], [HP], { to: "bt", mac: OFFICE }],
    // His phone plays while its app holds the route; one not linked is never paged.
    [["phone:x", "speaker"], ["phone:x"], [], { to: "phone", id: "phone:x" }],
    [["phone:x", HP, "speaker"], [], [], { to: "bt", mac: HP }],
    [["phone:x", "speaker"], [], [], { to: "speaker" }],
  ];
  for (const [order, connected, skipped, want] of cases)
    assert.deepStrictEqual(
      HomeDevices.routeOf(order, new Set(connected), new Set(skipped)),
      want,
      JSON.stringify({ order, connected, skipped }),
    );
  // Her own speaker first by default; a new pairing goes last; one he forgot drops out but keeps its saved place.
  assert.deepStrictEqual(HomeDevices.outputOrderOf(undefined, [HP]), ["speaker", HP]);
  assert.deepStrictEqual(HomeDevices.outputOrderOf([HP, "speaker"], [HP, OFFICE]), [
    HP,
    "speaker",
    OFFICE,
  ]);
  assert.deepStrictEqual(HomeDevices.outputOrderOf([OFFICE, "speaker", HP], [HP]), ["speaker", HP]);
  // A phone keeps its place while its app is closed.
  assert.deepStrictEqual(HomeDevices.outputOrderOf(["phone:x", "speaker"], []), [
    "phone:x",
    "speaker",
  ]);
  // Inputs: her own mic first by default; a headset hears only while it is the linked device with HFP up.
  assert.deepStrictEqual(HomeDevices.inputOrderOf(undefined, [HP]), ["mic", HP]);
  assert.deepStrictEqual(HomeDevices.inputOrderOf([HP, "mic"], [HP, OFFICE]), [HP, "mic", OFFICE]);
  const inputs: Array<[Array<string>, string | null, boolean, "headset" | "mic"]> = [
    // order, linked, hfp, input
    [["mic", HP], HP, true, "mic"],
    [[HP, "mic"], HP, true, "headset"],
    [[HP, "mic"], HP, false, "mic"],
    [[HP, "mic"], null, true, "mic"],
    [[OFFICE, HP, "mic"], HP, true, "headset"],
  ];
  for (const [order, linked, hfp, want] of inputs)
    assert.strictEqual(HomeDevices.inputOf(order, linked, hfp), want, JSON.stringify(order));
});

it.effect(
  "sends the mic his input order gives, only to firmware that reports the headset link",
  () => {
    const { sent, layer } = setup();
    const HP = "AA:00:00:00:00:46";
    return Effect.gen(function* () {
      const devices = yield* HomeDevices.HomeDevices;
      const her = { who: "Tessaya via R1", surface: "assistant" } as const;
      yield* devices.tick;
      yield* devices.receive(`${root}/state/online`, "1");
      yield* devices.receive(`${root}/state/caps`, '{"bt_speaker":true}');
      yield* devices.receive(
        `${root}/state/bt/bonds`,
        JSON.stringify({ devices: [{ mac: HP, connected: true }] }),
      );
      const inputSends = () => sent.filter((s) => s.topic === "cmd/bt/input");
      // Older firmware: no hfp field, so no cmd/bt/input and no input list.
      yield* devices.receive(
        `${root}/state/bt`,
        JSON.stringify({
          state: "connected",
          mac: HP,
          wanted: "speaker",
          out: "onboard",
          saved: true,
        }),
      );
      assert.deepStrictEqual(inputSends(), []);
      const inputs = () =>
        Effect.map(devices.overview, (o) =>
          o.devices[0]!.speaker!.inputs?.map((x) => `${x.id}:${x.state}`),
        );
      assert.isUndefined(yield* inputs());
      // smp 0.3.151 on her own mic: the default order agrees, nothing to send.
      const bt = (hfp: boolean, input: string) =>
        devices.receive(
          `${root}/state/bt`,
          JSON.stringify({ state: "connected", mac: HP, saved: true, hfp, sco: "off", input }),
        );
      yield* bt(true, "mic");
      assert.deepStrictEqual(inputSends(), []);
      assert.deepStrictEqual(yield* inputs(), ["mic:listening", `${HP}:ready`]);
      // "Listen through my headphones": first at once, and sent.
      const moved = yield* devices.command(
        ID,
        { op: "item", itemId: "audio.input", value: "headset" },
        her,
      );
      assert.strictEqual(moved.status, "done");
      assert.deepStrictEqual(
        inputSends().map((s) => s.payload),
        [{ in: "headset" }],
      );
      yield* bt(true, "headset");
      assert.deepStrictEqual(yield* inputs(), [`${HP}:listening`, "mic:ready"]);
      // The headset link drops: back to her own mic on that report.
      yield* bt(false, "headset");
      assert.deepStrictEqual(inputSends().at(-1)?.payload, { in: "mic" });
      yield* bt(false, "mic");
      // His order from Settings, mic first, is kept for the next link.
      sent.length = 0;
      const order = yield* serveDevicesCall(
        { kind: "act", op: "speaker", args: { id: ID, action: "inputs", order: ["mic", HP] } },
        me,
      );
      assert.isTrue(order.ok);
      yield* bt(true, "mic");
      assert.deepStrictEqual(inputSends(), []);
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "hears him through the headphones he has on with no phrase, and through her own mic once her loop finds theirs poor",
  () => {
    const { sent, layer } = setup();
    const HP = "AA:00:00:00:00:46";
    return Effect.gen(function* () {
      const devices = yield* HomeDevices.HomeDevices;
      const her = { who: "Tessaya via R1", surface: "assistant" } as const;
      yield* devices.tick;
      yield* devices.receive(`${root}/state/online`, "1");
      yield* devices.receive(`${root}/state/caps`, '{"bt_speaker":true}');
      yield* devices.receive(
        `${root}/state/bt/bonds`,
        JSON.stringify({
          devices: [{ mac: HP, name: "TaoTronics", kind: "headphones", connected: true }],
        }),
      );
      const inputSends = () => sent.filter((s) => s.topic === "cmd/bt/input").map((s) => s.payload);
      const bt = (input: string) =>
        devices.receive(
          `${root}/state/bt`,
          JSON.stringify({ state: "connected", mac: HP, saved: true, hfp: true, input }),
        );
      // 18 Nov: he had to say "listen through my headphones". Linked, worn, never chosen otherwise: they hear him.
      yield* bt("mic");
      assert.deepStrictEqual(inputSends().at(-1), { in: "headset" });
      yield* bt("headset");
      // Her loop found their mic starved: her own mic, without a word.
      sent.length = 0;
      yield* devices.receive(`${root}/event/audio/input`, '{"poor":true,"why":"starved"}');
      assert.deepStrictEqual(inputSends(), [{ in: "mic" }]);
      yield* bt("mic");
      assert.deepStrictEqual(inputSends(), [{ in: "mic" }]);
      // His own word puts them back at once.
      yield* devices.command(ID, { op: "item", itemId: "audio.input", value: "headset" }, her);
      assert.deepStrictEqual(inputSends().at(-1), { in: "headset" });
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "keeps her on her own speaker over linked headphones, obeys his order at once, and moves on when a route stalls",
  () => {
    const { sent, layer } = setup();
    const HP = "AA:00:00:00:00:46";
    return Effect.gen(function* () {
      const devices = yield* HomeDevices.HomeDevices;
      const her = { who: "Tessaya via R1", surface: "assistant" } as const;
      yield* devices.tick;
      yield* devices.receive(`${root}/state/online`, "1");
      yield* devices.receive(`${root}/state/caps`, '{"bt_speaker":true}');
      yield* devices.receive(
        `${root}/state/manifest`,
        JSON.stringify({
          deviceId: ID,
          kind: "r1",
          name: "R1",
          schema: 1,
          items: [
            {
              id: "audio.output",
              label: "Output",
              type: "enum",
              values: ["speaker", "bt", "auto"],
              access: "read,write",
              safety: "confirm",
            },
          ],
        }),
      );
      sent.length = 0;
      yield* devices.receive(
        `${root}/state/bt/bonds`,
        JSON.stringify({
          devices: [{ mac: HP, name: "SoundSurge 46", kind: "headphones", connected: true }],
        }),
      );
      // 16 Nov: "auto" with his headphones linked sent her reply to them, unheard. Sent once for both reports.
      yield* devices.receive(
        `${root}/state/bt`,
        JSON.stringify({ state: "streaming", mac: HP, out: "bt", wanted: "auto", saved: true }),
      );
      assert.deepStrictEqual(sent, [{ topic: "cmd/audio/output", payload: { to: "speaker" } }]);
      yield* devices.receive(`${root}/state/audio/output`, '{"out":"onboard","wanted":"speaker"}');
      const outputs = () =>
        Effect.map(devices.overview, (o) =>
          o.devices[0]!.speaker!.outputs!.map((x) => `${x.id}:${x.state}`),
        );
      assert.deepStrictEqual(yield* outputs(), ["speaker:playing", `${HP}:ready`]);

      // His order from Settings, headphones first: routed at once.
      sent.length = 0;
      const order = yield* serveDevicesCall(
        { kind: "act", op: "speaker", args: { id: ID, action: "order", order: [HP, "speaker"] } },
        me,
      );
      assert.isTrue(order.ok);
      assert.deepStrictEqual(sent, [{ topic: "cmd/audio/output", payload: { to: "bt", mac: HP } }]);
      yield* devices.receive(
        `${root}/state/bt`,
        JSON.stringify({ state: "streaming", mac: HP, out: "bt", wanted: "bt", saved: true }),
      );
      assert.deepStrictEqual(yield* outputs(), [`${HP}:playing`, "speaker:ready"]);

      // 18 Nov, 00:38 GMT+5: a quiet mic while she plays on Bluetooth is the shared radio, not a dead output.
      sent.length = 0;
      yield* devices.receive(`${root}/event/audio/stall`, '{"why":"uplink","quietMs":3059}');
      assert.deepStrictEqual(sent, []);
      // The firmware measured the headphones refusing her audio: the next output takes over.
      yield* devices.receive(`${root}/event/bt/stall`, '{"stalls":1,"ms":4100,"lost":true}');
      assert.deepStrictEqual(sent, [{ topic: "cmd/audio/output", payload: { to: "speaker" } }]);
      assert.deepStrictEqual(yield* outputs(), [`${HP}:stalled`, "speaker:ready"]);

      // "Move to your own speaker": done at once, never a second question (it waited 1 min 43 s), and done only once
      // the firmware says it is there (18 Nov: "I'm back on my own speaker" while it played on).
      sent.length = 0;
      const moving = yield* devices
        .command(ID, { op: "item", itemId: "audio.output", value: "speaker" }, her)
        .pipe(Effect.forkChild({ startImmediately: true }));
      assert.deepStrictEqual(sent, [{ topic: "cmd/audio/output", payload: { to: "speaker" } }]);
      yield* devices.receive(`${root}/state/audio/output`, '{"out":"onboard","wanted":"speaker"}');
      const moved = yield* Fiber.join(moving);
      assert.strictEqual(moved.status, "done");
      assert.deepStrictEqual(yield* outputs(), ["speaker:playing", `${HP}:stalled`]);
      // They take her audio again: no longer passed over.
      yield* devices.receive(`${root}/event/bt/stall`, '{"stalls":1,"ms":0,"lost":false}');
      assert.notInclude((yield* outputs()).join(), "stalled");
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "says a switch didn't go through when the Tessel is on another server's hub, or never confirms it moved",
  () => {
    let linked = false;
    const { sent, layer } = setup({ connected: () => linked });
    const HP = "AA:00:00:00:00:46";
    return Effect.gen(function* () {
      const devices = yield* HomeDevices.HomeDevices;
      const her = { who: "Tessaya via Tumble", surface: "assistant" } as const;
      const own = { op: "item", itemId: "audio.output", value: "speaker" } as const;
      yield* devices.tick;
      yield* devices.receive(`${root}/state/online`, "1");
      yield* devices.receive(`${root}/state/caps`, '{"bt_speaker":true}');
      yield* devices.receive(
        `${root}/state/bt`,
        JSON.stringify({ state: "streaming", mac: HP, out: "bt", wanted: "bt", saved: true }),
      );
      // 18 Nov 04:50 GMT+5: Tumble was on another server's hub; this server's publish went nowhere and she said "Done".
      sent.length = 0;
      // Recorded as done elsewhere, not failed: the peer route records what the server with her hub did.
      const outcomes: Array<string> = [];
      const stop = onAction((a) => void (a.kind === "device.cmd" && outcomes.push(a.outcome)));
      const away = yield* serveDevicesCall(
        { kind: "act", op: "set", args: { id: ID, ...own } },
        her,
      );
      stop();
      assert.deepStrictEqual(outcomes, ["elsewhere"]);
      assert.include(away, { ok: false, notLinked: true });
      assert.match(away.error!, /didn't go through/);
      assert.deepStrictEqual(sent, []);

      // Linked here, but the firmware never says it moved: a failure after the deadline, never "done".
      linked = true;
      const unconfirmed = yield* serveDevicesCall(
        { kind: "act", op: "set", args: { id: ID, ...own } },
        her,
      ).pipe(Effect.forkChild({ startImmediately: true }));
      assert.deepStrictEqual(sent, [{ topic: "cmd/audio/output", payload: { to: "speaker" } }]);
      yield* TestClock.adjust("1500 millis");
      const failed = yield* Fiber.join(unconfirmed);
      assert.isFalse(failed.ok);
      assert.notProperty(failed, "notLinked");
      assert.match(failed.error!, /didn't go through/);
    }).pipe(Effect.provide(layer));
  },
);

it("plays a private reply only on an output tagged private, open ones only when he is alone, Bluetooth only with a hold", () => {
  const HP = "AA:00:00:00:00:46";
  const ROOM = "BB:00:00:00:00:77";
  const tags: Record<string, { private: boolean; closed: boolean }> = {
    speaker: { private: false, closed: false },
    [HP]: { private: true, closed: true },
    [ROOM]: { private: true, closed: false },
  };
  const target = (
    order: Array<string>,
    connected: Array<string>,
    skipped: Array<string>,
    alone: boolean,
    hold = true,
    over: Record<string, { private: boolean; closed: boolean }> = {},
  ) =>
    HomeDevices.privateTargetOf(
      order,
      (o) => over[o] ?? tags[o]!,
      new Set(connected),
      new Set(skipped),
      alone,
      hold,
    );
  // Her untagged speaker is never a fallback: nothing connected, the headphones stalled, or no hold in the firmware.
  assert.isNull(target(["speaker", HP], [], [], true));
  assert.isNull(target([HP, "speaker"], [HP], [HP], true));
  assert.isNull(target([HP, "speaker"], [HP], [], true, false));
  // The server itself drops a gone phone's reply, so a phone needs no firmware hold.
  assert.strictEqual(
    target(["phone:x", "speaker"], ["phone:x"], [], false, false, {
      "phone:x": { private: true, closed: true },
    }),
    "phone:x",
  );
  assert.strictEqual(target(["speaker", HP], [HP], [], true), HP);
  // A guest in the room, or a voice not verified: never an open output, even tagged.
  assert.isNull(target([ROOM, "speaker"], [ROOM], [], false));
  assert.strictEqual(target([ROOM, HP], [ROOM, HP], [], false), HP);
  const speakerToo = { speaker: { private: true, closed: false } };
  assert.isNull(target(["speaker", HP], [], [], false, true, speakerToo));
  assert.strictEqual(target(["speaker", HP], [], [], true, true, speakerToo), "speaker");
  assert.deepStrictEqual(HomeDevices.privateTagOf({ name: "your own speaker", private: "also" }), {
    name: "speaker",
    how: "also",
  });
  assert.isNull(HomeDevices.privateTagOf({ name: "my headphones" }));
  assert.deepStrictEqual(HomeDevices.privateTagOf({ name: "my headphones", privateCap: 140 }), {
    name: "my headphones",
    how: null,
    cap: 100,
  });
});

it.effect(
  "holds a private reply no tagged output can play, says it once his headphones connect, and keeps a guest from her speaker",
  () => {
    const { sent, layer } = setup();
    const HP = "AA:00:00:00:00:46";
    return Effect.gen(function* () {
      const devices = yield* HomeDevices.HomeDevices;
      const him = { who: "Tessaya via R1", surface: "assistant", approved: true } as const;
      yield* devices.tick;
      yield* devices.receive(`${root}/state/online`, "1");
      yield* devices.receive(`${root}/state/caps`, '{"bt_speaker":true,"route_hold":true}');
      yield* devices.receive(
        `${root}/state/bt/bonds`,
        JSON.stringify({
          devices: [{ mac: HP, name: "SoundSurge 46", kind: "headphones", connected: false }],
        }),
      );
      yield* devices.receive(`${root}/state/audio/output`, '{"out":"onboard","wanted":"speaker"}');
      sent.length = 0;
      const said = () => sent.filter((s) => s.topic === "voice/say");

      // His headphones are off: held, and nothing is routed anywhere for it.
      assert.strictEqual(yield* devices.routeReply(ID, "private", true), "hold");
      yield* devices.holdPrivate(ID, "the held words");
      assert.deepStrictEqual(sent, []);
      // His phone says one is waiting, never what it says.
      const inbox = yield* TessayaPhoneInbox;
      const card = () =>
        inbox.pending.pipe(Effect.map((p) => p.filter((c) => c.id.startsWith("held-"))));
      const [waiting] = yield* card();
      assert.strictEqual(waiting?.title, "A private reply is waiting");
      assert.notInclude(waiting?.detail ?? "", "held words");

      // They connect: routed there with a hold, and said only once the firmware is on them.
      yield* devices.receive(
        `${root}/state/bt`,
        JSON.stringify({
          state: "connected",
          mac: HP,
          out: "onboard",
          wanted: "speaker",
          saved: true,
        }),
      );
      assert.deepStrictEqual(sent.filter((s) => s.topic === "cmd/audio/output").at(-1)?.payload, {
        to: "bt",
        mac: HP,
        hold: true,
      });
      assert.deepStrictEqual(said(), []);
      yield* devices.receive(`${root}/state/audio/output`, '{"out":"bt","wanted":"bt"}');
      yield* Effect.yieldNow;
      assert.deepStrictEqual(said(), [{ topic: "voice/say", payload: { text: "the held words" } }]);
      assert.deepStrictEqual(yield* card(), []);

      // "You can use your speaker for private too": only while he is alone with her.
      const tagged = yield* devices.command(
        ID,
        { op: "item", itemId: "audio.output", value: { name: "your speaker", private: "also" } },
        him,
      );
      assert.include(tagged.line, "only when you're alone with me");
      // "Keep private replies quiet on your speaker": a cap, the classes kept.
      const capped = yield* devices.command(
        ID,
        { op: "item", itemId: "audio.output", value: { name: "your speaker", privateCap: 30 } },
        him,
      );
      assert.include(capped.line, "30%");
      const speaker = (yield* devices.overview).devices
        .find((d) => d.id === ID)
        ?.speaker?.outputs?.find((o) => o.id === "speaker");
      assert.strictEqual(speaker?.privateCap, 30);
      assert.include(speaker?.classes ?? [], "private");
      yield* devices.receive(
        `${root}/state/bt`,
        JSON.stringify({ state: "idle", mac: HP, out: "onboard", wanted: "speaker", saved: true }),
      );
      yield* devices.receive(`${root}/state/audio/output`, '{"out":"onboard","wanted":"speaker"}');
      // A guest heard: her speaker fills the room, so it is held.
      assert.strictEqual(yield* devices.routeReply(ID, "private", false), "hold");
      assert.strictEqual(yield* devices.routeReply(ID, "private", true), "play");
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "keeps his Wi-Fi order as the Tessel reports it, and changes it from Settings and her voice through one door",
  () => {
    const { sent, layer } = setup();
    const owner = (id: string) => ({
      id,
      label: id,
      type: "action",
      access: "write",
      safety: "owner",
    });
    const nets = (list: ReadonlyArray<Record<string, unknown>>) => JSON.stringify({ nets: list });
    return Effect.gen(function* () {
      const devices = yield* HomeDevices.HomeDevices;
      const verified = { who: "Tessaya via R1", surface: "assistant", approved: true } as const;
      const unverified = { who: "Tessaya via R1", surface: "assistant" } as const;
      yield* devices.tick;
      yield* devices.receive(`${root}/state/online`, "1");
      yield* devices.receive(
        `${root}/state/manifest`,
        JSON.stringify({
          deviceId: ID,
          kind: "r1",
          name: "R1",
          schema: 1,
          items: ["net.add", "net.priority", "net.forget"].map(owner),
        }),
      );
      // Listed in priority order, whatever order the firmware sends them in.
      yield* devices.receive(
        `${root}/state/net/saved`,
        nets([
          { ssid: "Cafe", priority: 3, hotspot: false, bad_pass: false, current: false },
          { ssid: "HomeNet", priority: 1, hotspot: false, bad_pass: false, current: true },
          { ssid: "Pixel 9", priority: 2, hotspot: true, bad_pass: false, current: false },
        ]),
      );
      const order = () =>
        Effect.map(devices.overview, (o) => o.devices[0]!.wifi!.map((n) => n.ssid));
      assert.deepStrictEqual(yield* order(), ["HomeNet", "Pixel 9", "Cafe"]);

      // "Use my hotspot first", his voice verified: the whole order goes, and her words wait for the device's yes.
      sent.length = 0;
      const first = yield* Effect.forkChild(
        devices.command(
          ID,
          { op: "item", itemId: "net.priority", value: { ssid: "my hotspot", priority: 1 } },
          verified,
        ),
        { startImmediately: true },
      );
      assert.deepStrictEqual(sent, [
        { topic: "cmd/net/priority", payload: { ssid: "Pixel 9", priority: 1 } },
        { topic: "cmd/net/priority", payload: { ssid: "HomeNet", priority: 2 } },
        { topic: "cmd/net/priority", payload: { ssid: "Cafe", priority: 3 } },
      ]);
      for (let i = 0; i < 3; i++)
        yield* devices.receive(`${root}/state/net/ack`, '{"op":"priority","ok":true}');
      assert.include(
        (yield* Fiber.join(first)).line,
        "Pixel 9 is the first Wi-Fi now, even at home",
      );

      // Not his verified voice: his phone is asked, and nothing reaches the device.
      sent.length = 0;
      const asked = yield* devices.command(
        ID,
        { op: "item", itemId: "net.forget", value: { ssid: "Cafe" } },
        unverified,
      );
      assert.strictEqual(asked.status, "asked");
      assert.deepStrictEqual(sent, []);

      // A password is never spoken: adding by voice hands off, and nothing is sent.
      const spoken = yield* Effect.flip(
        devices.command(ID, { op: "item", itemId: "net.add", value: { ssid: "Office" } }, verified),
      );
      assert.include(spoken.why, "Tessels → Wi-Fi order");
      assert.deepStrictEqual(sent, []);

      // Settings adds one as a backup; the device refusing a change is said, never claimed done.
      const add = yield* Effect.forkChild(
        serveDevicesCall(
          {
            kind: "act",
            op: "wifi",
            args: { id: ID, action: "add", ssid: "Office", password: "secret123", backup: true },
          },
          me,
        ),
        { startImmediately: true },
      );
      assert.deepStrictEqual(sent, [
        {
          topic: "cmd/net/add",
          payload: { ssid: "Office", pass: "secret123", hotspot: false, use: false },
        },
      ]);
      yield* devices.receive(`${root}/state/net/ack`, '{"op":"add","ok":true}');
      assert.isTrue((yield* Fiber.join(add)).ok);
      const refused = yield* Effect.forkChild(
        serveDevicesCall(
          { kind: "act", op: "wifi", args: { id: ID, action: "forget", ssid: "cafe" } },
          me,
        ),
        { startImmediately: true },
      );
      yield* devices.receive(`${root}/state/net/ack`, '{"op":"forget","ok":false,"error":"busy"}');
      assert.include((yield* Fiber.join(refused)).error ?? "", "said no: busy");

      // The last network it knows stays.
      yield* devices.receive(
        `${root}/state/net/saved`,
        nets([{ ssid: "HomeNet", priority: 1, hotspot: false, bad_pass: false, current: true }]),
      );
      const last = yield* serveDevicesCall(
        { kind: "act", op: "wifi", args: { id: ID, action: "forget", ssid: "HomeNet" } },
        me,
      );
      assert.include(last.error ?? "", "only Wi-Fi");
      // A line is one of the product's, as the phone's pills offer them; any other word is refused.
      const line = yield* serveDevicesCall(
        { kind: "act", op: "wifi", args: { id: ID, action: "line", line: "Robot" } },
        me,
      );
      assert.include(line.error ?? "", "Tumble");
    }).pipe(Effect.provide(layer));
  },
);

it("matches his words to a saved network, and a move to a place keeps the rest in order", () => {
  const n = (ssid: string, hotspot = false) => ({
    ssid,
    priority: 1,
    hotspot,
    badPass: false,
    current: false,
  });
  const nets = [n("HomeNet"), n("Pixel 9", true), n("Cafe Guest")];
  assert.strictEqual(
    (HomeDevices.wifiNamed(nets, "my phone hotspot") as { ssid: string }).ssid,
    "Pixel 9",
  );
  assert.strictEqual((HomeDevices.wifiNamed(nets, "cafe") as { ssid: string }).ssid, "Cafe Guest");
  // Two networks are not the hotspot, so "home" alone does not pick one: she asks.
  assert.include(HomeDevices.wifiNamed(nets, "home wifi") as string, "Which network?");
  assert.deepStrictEqual(
    HomeDevices.wifiItemOf("net.priority", { ssid: "Cafe Guest", priority: 2 }, nets),
    { op: "wifi", action: "order", order: ["HomeNet", "Cafe Guest", "Pixel 9"] },
  );
});

it.effect("answers being moved on the Tessel's eyes, once per handling, at his sensitivity", () => {
  const { sent, layer } = setup();
  return Effect.gen(function* () {
    const devices = yield* HomeDevices.HomeDevices;
    yield* devices.tick;
    yield* devices.receive(`${root}/state/online`, "1");
    // Coming online it is given his thresholds (normal by default).
    assert.deepInclude(sent, {
      topic: "cmd/imu/set",
      payload: { key: "shake_light_min", value: 9000 },
    });
    sent.length = 0;
    const shake = JSON.stringify({
      kind: "shake",
      conf: 0.6,
      intensity: 20,
      in: { session: false },
    });
    yield* devices.receive(`${root}/event/motion`, shake);
    yield* devices.receive(`${root}/event/motion`, shake);
    // Her own words are off here, so the eyes answer, with a giggle buzz; the second shake of one handling stays quiet.
    assert.deepStrictEqual(
      sent.map((s) => [s.topic, (s.payload as { mood?: string }).mood]),
      [
        ["cmd/haptic", undefined],
        ["voice/intent/eye", "putout"],
      ],
    );
    assert.deepStrictEqual(sent[0]?.payload, { p: "giggle", lvl: 2 });
  }).pipe(Effect.provide(layer));
});

it.effect(
  "being handled moves the mood of the persona the Tessel wears, toward the person its face is for",
  () => {
    const noted: Array<[string | undefined, unknown, string | null | undefined]> = [];
    const mood = Layer.mock(TessayaMood)({
      changes: () => Stream.empty,
      atDevice: () => Effect.succeed({ faceFor: "member-sam" } as never),
      note: (persona, event, member) =>
        Effect.sync(() => void noted.push([persona, event, member])),
    });
    const cast = Layer.mock(TessayaCast)({
      listen: () => Effect.void,
      told: () => Effect.succeed(null as never),
      wearing: () => Effect.succeed("alfred"),
      form: () => Effect.succeed("tumble"),
    });
    const { layer } = setup(undefined, Layer.mergeAll(mood, cast));
    return Effect.gen(function* () {
      const devices = yield* HomeDevices.HomeDevices;
      yield* devices.tick;
      yield* devices.receive(`${root}/state/online`, "1");
      const felt: Array<unknown> = [];
      const off = onAction(
        (e) =>
          void (e.kind === "body.felt" && felt.push([e.persona, e.subject, e.outcome, e.actor])),
      );
      yield* devices.receive(
        `${root}/event/motion`,
        JSON.stringify({ kind: "shake", conf: 0.6, intensity: 20, in: { session: false } }),
      );
      off();
      assert.deepStrictEqual(noted, [["alfred", { kind: "handled", how: "shaken" }, "member-sam"]]);
      // and her body felt it, through the one feel(): shaken whole, by the person its face is for
      assert.deepStrictEqual(felt, [
        ["alfred", "body", "shake", { kind: "member", id: "member-sam", certainty: 1 }],
      ]);
    }).pipe(Effect.provide(layer));
  },
);

it.effect("a Tessel picked up with nobody placed near it is felt as nobody's, never his", () => {
  const mood = Layer.mock(TessayaMood)({
    changes: () => Stream.empty,
    atDevice: () => Effect.succeed({ faceFor: "owner", faceAssumed: true } as never),
    note: () => Effect.void,
  });
  const { layer } = setup(undefined, mood);
  return Effect.gen(function* () {
    const devices = yield* HomeDevices.HomeDevices;
    yield* devices.tick;
    yield* devices.receive(`${root}/state/online`, "1");
    const actors: Array<unknown> = [];
    const off = onAction((e) => void (e.kind === "body.felt" && actors.push(e.actor)));
    yield* devices.receive(
      `${root}/event/motion`,
      JSON.stringify({ kind: "shake", conf: 0.6, intensity: 20, in: { session: false } }),
    );
    off();
    assert.deepStrictEqual(actors, [{ kind: "device", id: ID, certainty: 1 }]);
  }).pipe(Effect.provide(layer));
});

it.effect(
  "a talk on a phone vessel (no Tessel near) places him at the phone, not at a Tessel",
  () => {
    const { topics, sent, layer } = setup();
    return Effect.gen(function* () {
      const devices = yield* HomeDevices.HomeDevices;
      yield* devices.tick;
      sent.length = 0;
      const vessel = `${HomeDevices.PHONE_VESSEL}iphone`;
      yield* devices.vesselTalk(vessel, {
        id: `${HomeDevices.PHONE}iphone`,
        name: "iPhone",
        kind: "headphones",
        near: false,
        play: () => {},
        flush: () => {},
        buzz: () => {},
        mic: (bytes) => Buffer.alloc(bytes),
      });
      // The phone's own session opens on the hub (PhoneLink); nothing goes to any Tessel.
      assert.notInclude(topics(), "cmd/voice/start");
      assert.lengthOf(yield* peopleHere(vessel), 1);
      assert.deepStrictEqual(yield* peopleHere(ID), []);
    }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(presenceLayer))));
  },
);

it.effect(
  "starts a talk from a linked phone's headset button only when it is near and the Tessel is not muted",
  () => {
    const { topics, sent, layer } = setup();
    return Effect.gen(function* () {
      const devices = yield* HomeDevices.HomeDevices;
      yield* devices.tick;
      yield* devices.receive(`${root}/state/online`, "1");
      const link = (near: boolean): HomeDevices.PhoneLink => ({
        id: `${HomeDevices.PHONE}iphone`,
        name: "iPhone",
        kind: "headphones",
        near,
        play: () => {},
        flush: () => {},
        buzz: () => {},
        mic: (bytes) => Buffer.alloc(bytes),
      });
      sent.length = 0;
      yield* devices.phoneTalk(ID, link(false));
      assert.notInclude(topics(), "cmd/voice/start");
      yield* devices.phoneTalk(ID, link(true));
      assert.include(topics(), "cmd/voice/start");
      sent.length = 0;
      yield* devices.command(ID, { op: "mute", muted: true }, me);
      yield* devices.phoneTalk(ID, link(true));
      assert.notInclude(topics(), "cmd/voice/start");
    }).pipe(Effect.provide(layer));
  },
);

it("names whose motion sensor felt a handling: a phone's is the phone's, not a Tessel's", () => {
  assert.deepStrictEqual(HomeDevices.motionSensorOf("phone-iphone13iphone"), {
    who: "the phone's motion sensor",
    answered: "her body answered",
  });
  assert.strictEqual(HomeDevices.motionSensorOf("r1-3d57b3").who, "the Tessel's motion sensor");
});
