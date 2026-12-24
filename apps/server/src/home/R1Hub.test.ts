import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { it } from "@effect/vitest";
import {
  connectMqtt,
  connectPacket,
  createDecoder,
  DISCONNECT,
  packet,
  parsePublish,
  publishOnce,
  publishPacket,
  subscribePacket,
} from "@t3tools/tessaya-shared/mqtt";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import type * as NetAddress from "effect/net/NetAddress";
import { expect } from "vite-plus/test";

import type { R1Device } from "./HomeAssistantService.ts";
import {
  deviceCaller,
  deviceGrant,
  deviceSetting,
  makeHub,
  makeLoginGuard,
  R1Hub,
  runHubSocket,
  serveTcp,
  tcpBind,
  type HubGrant,
} from "./R1Hub.ts";
import type * as NodeNet from "node:net";

const KEY = "k".repeat(32);
const logins: Record<string, HubGrant> = {
  [`r1-a:${KEY}`]: { kind: "device", id: "r1-a" },
  [`r1-b:${KEY}`]: { kind: "device", id: "r1-b" },
  "tessaya-bus:bus": { kind: "bus" },
};
const hubForTest = () => makeHub((user, pass) => Effect.succeed(logins[`${user}:${pass}`] ?? null));

/** One fake socket on the hub: what it was sent, decoded, and whether the hub closed it. */
const socketOn = (hub: ReturnType<typeof hubForTest>) => {
  const decode = createDecoder();
  const got: Array<{
    type: number;
    topic?: string;
    payload?: string;
    retain?: boolean;
    body: Buffer;
  }> = [];
  let closed = false;
  const session = hub.open({
    send: (bytes) => {
      for (const p of decode(Buffer.from(bytes)))
        got.push(
          p.type === 3
            ? {
                type: 3,
                topic: parsePublish(p).topic,
                payload: parsePublish(p).payload.toString("utf8"),
                retain: (p.flags & 1) === 1,
                body: p.body,
              }
            : { type: p.type, body: p.body },
        );
    },
    close: () => {
      closed = true;
    },
  });
  const send = (bytes: Uint8Array) => session.receive(bytes);
  const publishes = () => got.filter((g) => g.type === 3).map((g) => `${g.topic}=${g.payload}`);
  return { session, send, got, publishes, closed: () => closed };
};

const will = (clientId: string, user: string, pass: string, topic: string) =>
  packet(
    0x10,
    Buffer.concat([
      Buffer.from([0, 4, 0x4d, 0x51, 0x54, 0x54, 4, 0xc2 | 0x04 | 0x20, 0, 60]),
      ...[clientId, topic, "0", user, pass].map((s) => {
        const b = Buffer.from(s);
        return Buffer.concat([Buffer.from([b.length >> 8, b.length & 0xff]), b]);
      }),
    ]),
  );

it.effect(
  "refuses a wrong key with CONNACK 5 and closes, and lets the device in with its own",
  () =>
    Effect.gen(function* () {
      const hub = hubForTest();
      const wrong = socketOn(hub);
      yield* wrong.send(
        connectPacket({ clientId: "r1-a", user: "r1-a", pass: "nope", keepAliveS: 60 }),
      );
      expect([...wrong.got[0]!.body]).toEqual([0, 5]);
      expect(wrong.closed()).toBe(true);
      const right = socketOn(hub);
      yield* right.send(
        connectPacket({ clientId: "r1-a", user: "r1-a", pass: KEY, keepAliveS: 60 }),
      );
      expect([...right.got[0]!.body]).toEqual([0, 0]);
      expect(right.closed()).toBe(false);
      // Nothing before CONNECT: a PUBLISH first closes the socket.
      const early = socketOn(hub);
      yield* early.send(publishPacket("freya/r1/r1-a/state/online", Buffer.from("1")));
      expect(early.closed()).toBe(true);
    }),
);

it.effect("a voice tap takes her reply from the R1 alone and swaps its mic frames", () =>
  Effect.gen(function* () {
    const hub = hubForTest();
    const a = socketOn(hub);
    const bus = socketOn(hub);
    yield* a.send(connectPacket({ clientId: "r1-a", user: "r1-a", pass: KEY, keepAliveS: 60 }));
    yield* bus.send(
      connectPacket({ clientId: "loop", user: "tessaya-bus", pass: "bus", keepAliveS: 30 }),
    );
    yield* a.send(subscribePacket(1, ["freya/r1/r1-a/voice/down"]));
    yield* bus.send(subscribePacket(1, ["freya/r1/+/voice/#"]));
    const phone: Array<string> = [];
    hub.tapVoice("r1-a", {
      down: (p) => phone.push(p.toString("utf8")),
      ctl: (p) => phone.push(`ctl:${p.toString("utf8")}`),
      up: (p) => Buffer.from(`phone-${p.toString("utf8")}`),
    });
    yield* bus.send(publishPacket("freya/r1/r1-a/voice/down", Buffer.from("hi")));
    yield* a.send(publishPacket("freya/r1/r1-a/voice/up", Buffer.from("mic")));
    // Her flush on barge-in reaches the phone as well as the Tessel.
    yield* bus.send(publishPacket("freya/r1/r1-a/voice/ctl", Buffer.from("flush")));
    expect(phone).toEqual(["hi", "ctl:flush"]);
    expect(a.publishes()).toEqual([]);
    // Every other listener still hears her reply.
    expect(bus.publishes()).toEqual([
      "freya/r1/r1-a/voice/down=hi",
      "freya/r1/r1-a/voice/up=phone-mic",
      "freya/r1/r1-a/voice/ctl=flush",
    ]);
    hub.tapVoice("r1-a", null);
    yield* bus.send(publishPacket("freya/r1/r1-a/voice/down", Buffer.from("back")));
    expect(a.publishes()).toEqual(["freya/r1/r1-a/voice/down=back"]);
  }),
);

it.effect(
  "a socketless vessel is a device to the loop: it hears its own topics and its mic reaches the bus",
  () =>
    Effect.gen(function* () {
      const hub = hubForTest();
      const bus = socketOn(hub);
      yield* bus.send(
        connectPacket({ clientId: "loop", user: "tessaya-bus", pass: "bus", keepAliveS: 30 }),
      );
      yield* bus.send(subscribePacket(1, ["freya/r1/+/voice/#", "freya/r1/+/cmd/voice/start"]));
      const heard: Array<string> = [];
      const v = hub.vessel("phone-p1", (tail, p) => heard.push(`${tail}=${p.toString("utf8")}`));
      expect(hub.vessels()).toEqual(["phone-p1"]);
      v.publish("cmd/voice/start", "{}");
      v.publish("voice/up", "mic");
      yield* bus.send(publishPacket("freya/r1/phone-p1/voice/down", Buffer.from("hi")));
      yield* bus.send(publishPacket("freya/r1/r1-a/voice/down", Buffer.from("not mine")));
      // Its own publishes are not echoed back to it; the loop hears them as a Tessel's.
      expect(heard).toEqual(["voice/down=hi"]);
      expect(bus.publishes()).toEqual([
        "freya/r1/phone-p1/cmd/voice/start={}",
        "freya/r1/phone-p1/voice/up=mic",
        "freya/r1/phone-p1/voice/down=hi",
        "freya/r1/r1-a/voice/down=not mine",
      ]);
      // A rebind of the same phone replaces the first; closing the stale one leaves the new one bound.
      const again = hub.vessel("phone-p1", (tail) => heard.push(`again:${tail}`));
      v.close();
      expect(hub.vessels()).toEqual(["phone-p1"]);
      yield* bus.send(publishPacket("freya/r1/phone-p1/voice/down", Buffer.from("x")));
      expect(heard.at(-1)).toBe("again:voice/down");
      again.close();
      expect(hub.vessels()).toEqual([]);
    }),
);

it.effect("keeps a device to its own topics, and gives the bus and the server every R1's", () =>
  Effect.gen(function* () {
    const hub = hubForTest();
    const server: Array<string> = [];
    const link = hub.attach(["freya/r1/+/state/#"], (t, p) => server.push(`${t}=${p}`));
    const a = socketOn(hub);
    const b = socketOn(hub);
    const bus = socketOn(hub);
    yield* a.send(connectPacket({ clientId: "r1-a", user: "r1-a", pass: KEY, keepAliveS: 60 }));
    yield* b.send(connectPacket({ clientId: "r1-b", user: "r1-b", pass: KEY, keepAliveS: 60 }));
    yield* bus.send(
      connectPacket({ clientId: "loop", user: "tessaya-bus", pass: "bus", keepAliveS: 30 }),
    );
    yield* a.send(
      subscribePacket(1, ["freya/r1/r1-a/cmd/#", "freya/r1/r1-b/state/#", "freya/r1/+/state/#"]),
    );
    expect([...a.got.at(-1)!.body]).toEqual([0, 1, 0, 0x80, 0x80]);
    yield* bus.send(subscribePacket(1, ["freya/r1/+/state/#"]));
    expect([...bus.got.at(-1)!.body]).toEqual([0, 1, 0]);
    // A room loop is a bus client hearing the R1s' voice; a device or the server's own link is not one.
    expect(hub.busHears("freya/r1/x/voice/up")).toEqual([]);
    yield* bus.send(subscribePacket(2, ["freya/r1/+/voice/up"]));
    expect(hub.busHears("freya/r1/x/voice/up")).toEqual(["loop"]);
    // r1-b's publish under r1-a's prefix is dropped; its own reaches the bus and the server, not r1-a.
    yield* b.send(publishPacket("freya/r1/r1-a/state/online", Buffer.from("x")));
    yield* b.send(publishPacket("freya/r1/r1-b/state/online", Buffer.from("1")));
    expect(bus.publishes()).toEqual(["freya/r1/r1-b/state/online=1"]);
    expect(server).toEqual(["freya/r1/r1-b/state/online=1"]);
    expect(a.publishes()).toEqual([]);
    // The server and the bus can command a device.
    link.publish("freya/r1/r1-a/cmd/eye/set", "{}");
    yield* bus.send(publishPacket("freya/r1/r1-a/cmd/led", Buffer.from("red")));
    expect(a.publishes()).toEqual(["freya/r1/r1-a/cmd/eye/set={}", "freya/r1/r1-a/cmd/led=red"]);
    // A QoS 1 publish (some firmware topics) is acknowledged with its packet id.
    const qos1 = publishPacket("freya/r1/r1-b/state/battery", Buffer.from("80"));
    const withId = Buffer.concat([
      Buffer.from([0x32, qos1[1]! + 2]),
      qos1.subarray(2, 31),
      Buffer.from([0, 7]),
      qos1.subarray(31),
    ]);
    yield* b.send(withId);
    expect([...b.got.at(-1)!.body]).toEqual([0, 7]);
    expect(server.at(-1)).toBe("freya/r1/r1-b/state/battery=80");
    yield* a.send(Buffer.from([0xc0, 0]));
    expect(a.got.at(-1)!.type).toBe(13);
  }),
);

it.effect("a relay's word that a Tessel is online ends with the relay (16 Dec)", () =>
  Effect.gen(function* () {
    const hub = hubForTest();
    const online = "freya/r1/r1-a/state/online";
    const heard: Array<string> = [];
    hub.attach(["freya/r1/+/state/online"], (t, p) => heard.push(`${t.split("/")[2]}=${p}`));
    const relay = Effect.fn(function* (clientId: string) {
      const s = socketOn(hub);
      yield* s.send(connectPacket({ clientId, user: "tessaya-bus", pass: "bus", keepAliveS: 30 }));
      yield* s.send(publishPacket(online, Buffer.from("1"), true));
      yield* s.send(publishPacket("freya/r1/r1-b/state/online", Buffer.from("0"), true));
      return s;
    });
    const first = yield* relay("relay-1");
    // Its host dies: no goodbye, no will. The Tessel it spoke for is offline, retained for a later listener.
    first.session.gone();
    expect(heard).toEqual(["r1-a=1", "r1-b=0", "r1-a=0"]);
    const later: Array<string> = [];
    hub.attach([online], (_, p) => later.push(p.toString("utf8")));
    expect(later).toEqual(["0"]);
    // Back under a new name before the old socket is given up: the old one's end changes nothing.
    const second = yield* relay("relay-2");
    yield* relay("relay-3");
    second.session.gone();
    expect(later.at(-1)).toBe("1");
    // Once the Tessel speaks for itself here, a relay's end is not its own.
    const relayed = yield* relay("relay-4");
    const a = socketOn(hub);
    yield* a.send(connectPacket({ clientId: "r1-a", user: "r1-a", pass: KEY, keepAliveS: 60 }));
    yield* a.send(publishPacket(online, Buffer.from("1"), true));
    relayed.session.gone();
    expect(later.at(-1)).toBe("1");
  }),
);

it.effect(
  "hands retained messages to a later subscriber, and publishes the will only on a drop",
  () =>
    Effect.gen(function* () {
      const hub = hubForTest();
      const a = socketOn(hub);
      yield* a.send(will("r1-a", "r1-a", KEY, "freya/r1/r1-a/state/online"));
      yield* a.send(publishPacket("freya/r1/r1-a/state/online", Buffer.from("1"), true));
      const later: Array<string> = [];
      hub.attach(["freya/r1/+/state/online"], (t, p) => later.push(`${t}=${p}`));
      expect(later).toEqual(["freya/r1/r1-a/state/online=1"]);
      // The same client id again: the old socket is closed and its will dropped, so the device stays online.
      const again = socketOn(hub);
      yield* again.send(will("r1-a", "r1-a", KEY, "freya/r1/r1-a/state/online"));
      expect(a.closed()).toBe(true);
      a.session.gone();
      expect(later).toEqual(["freya/r1/r1-a/state/online=1"]);
      // A drop without DISCONNECT publishes the will, retained.
      again.session.gone();
      expect(later.at(-1)).toBe("freya/r1/r1-a/state/online=0");
      const bus = socketOn(hub);
      yield* bus.send(
        connectPacket({ clientId: "w", user: "tessaya-bus", pass: "bus", keepAliveS: 30 }),
      );
      yield* bus.send(subscribePacket(2, ["freya/r1/r1-a/state/online"]));
      expect(bus.got.filter((g) => g.type === 3).map((g) => [g.payload, g.retain])).toEqual([
        ["0", true],
      ]);
      // A goodbye first: no will.
      const polite = socketOn(hub);
      yield* polite.send(will("r1-b", "r1-b", KEY, "freya/r1/r1-b/state/online"));
      yield* polite.send(DISCONNECT);
      polite.session.gone();
      expect(later.some((l) => l.startsWith("freya/r1/r1-b"))).toBe(false);
    }),
);

it.effect(
  "never echoes a bridge's own messages back to it, and keeps retained ones retained for it",
  () =>
    Effect.gen(function* () {
      const hub = hubForTest();
      const bridge = socketOn(hub);
      // mosquitto's try_private: protocol level 0x84, MQTT 3.1.1 from a bridge.
      const login = connectPacket({
        clientId: "mosq",
        user: "tessaya-bus",
        pass: "bus",
        keepAliveS: 60,
      });
      login[8] = 0x84;
      yield* bridge.send(login);
      expect([...bridge.got[0]!.body]).toEqual([0, 0]);
      yield* bridge.send(subscribePacket(1, ["freya/r1/#"]));
      const server: Array<string> = [];
      hub.attach(["freya/r1/#"], (t) => server.push(t));
      yield* bridge.send(publishPacket("freya/r1/r1-a/state/online", Buffer.from("1")));
      expect(server).toEqual(["freya/r1/r1-a/state/online"]);
      expect(bridge.publishes()).toEqual([]);
      // Everyone else's messages still reach it.
      hub.publish("freya/r1/r1-a/cmd/led", "red");
      expect(bridge.publishes()).toEqual(["freya/r1/r1-a/cmd/led=red"]);
      // A retained message stays retained on the way to the bridge, so the other broker's copy is current; a plain
      // client hears it live with the flag off, as MQTT says.
      const bus = socketOn(hub);
      yield* bus.send(
        connectPacket({ clientId: "w", user: "tessaya-bus", pass: "bus", keepAliveS: 30 }),
      );
      yield* bus.send(subscribePacket(2, ["freya/r1/#"]));
      const r1 = socketOn(hub);
      yield* r1.send(connectPacket({ clientId: "r1-a", user: "r1-a", pass: KEY, keepAliveS: 60 }));
      yield* r1.send(publishPacket("freya/r1/r1-a/state/caps", Buffer.from("new"), true));
      expect(bridge.got.at(-1)).toMatchObject({ topic: "freya/r1/r1-a/state/caps", retain: true });
      expect(bus.got.at(-1)).toMatchObject({ topic: "freya/r1/r1-a/state/caps", retain: false });
    }),
);

it.effect(
  "lets a device speak the renamed tsy/ root while the server and old clients keep freya/r1/",
  () =>
    Effect.gen(function* () {
      const hub = hubForTest();
      const server: Array<string> = [];
      const link = hub.attach(["freya/r1/+/state/#"], (t, p) => server.push(`${t}=${p}`));
      const a = socketOn(hub);
      const bus = socketOn(hub);
      yield* a.send(will("r1-a", "r1-a", KEY, "tsy/r1-a/state/online"));
      yield* bus.send(
        connectPacket({ clientId: "loop", user: "tessaya-bus", pass: "bus", keepAliveS: 30 }),
      );
      yield* bus.send(subscribePacket(1, ["freya/r1/+/state/#"]));
      yield* a.send(subscribePacket(1, ["tsy/r1-a/cmd/#", "tsy/r1-b/cmd/#"]));
      expect([...a.got.at(-1)!.body]).toEqual([0, 1, 0, 0x80]);
      yield* a.send(publishPacket("tsy/r1-a/state/online", Buffer.from("1")));
      yield* a.send(publishPacket("tsy/r1-b/state/online", Buffer.from("x")));
      expect(server).toEqual(["freya/r1/r1-a/state/online=1"]);
      expect(bus.publishes()).toEqual(["freya/r1/r1-a/state/online=1"]);
      link.publish("freya/r1/r1-a/cmd/eye/set", "{}");
      expect(a.publishes()).toEqual(["tsy/r1-a/cmd/eye/set={}"]);
      a.session.gone();
      expect(server.at(-1)).toBe("freya/r1/r1-a/state/online=0");
    }),
);

it("slows a fast caller and locks out a guesser, per address, so the R1 itself is never locked out", () => {
  const guard = makeLoginGuard();
  for (let i = 0; i < 20; i++) expect(guard.admit("203.0.113.9", 1_000)).toBeNull();
  expect(guard.admit("203.0.113.9", 1_000)).toBe("too-fast");
  // A minute later it may try again.
  expect(guard.admit("203.0.113.9", 62_000)).toBeNull();
  for (let i = 0; i < 9; i++) expect(guard.failed("203.0.113.9", 62_000)).toBe(false);
  expect(guard.failed("203.0.113.9", 62_000)).toBe(true);
  expect(guard.admit("203.0.113.9", 63_000)).toBe("locked");
  // The R1's own address is untouched, and the lock ends after 15 minutes.
  expect(guard.admit("192.168.1.30", 63_000)).toBeNull();
  expect(guard.admit("203.0.113.9", 62_000 + 15 * 60_000 + 1)).toBeNull();
  // A good login clears the count of wrong ones.
  for (let i = 0; i < 9; i++) guard.failed("192.168.1.30", 70_000);
  guard.succeeded("192.168.1.30");
  expect(guard.failed("192.168.1.30", 70_000)).toBe(false);
});

it.effect("refuses even the right key from an address that kept guessing", () =>
  Effect.gen(function* () {
    const hub = hubForTest();
    const from = (remote: string) => {
      let code = -1;
      const session = hub.open({ send: (b) => void (code = b[3]!), close: () => {}, remote });
      return { session, code: () => code };
    };
    for (let i = 0; i < 10; i++) {
      const guess = from("203.0.113.9");
      yield* guess.session.receive(
        connectPacket({ clientId: `g${i}`, user: "r1-a", pass: `guess-${i}`, keepAliveS: 60 }),
      );
    }
    const late = from("203.0.113.9");
    yield* late.session.receive(
      connectPacket({ clientId: "x", user: "r1-a", pass: KEY, keepAliveS: 60 }),
    );
    expect(late.code()).toBe(5);
    const r1 = from("192.168.1.30");
    yield* r1.session.receive(
      connectPacket({ clientId: "r1-a", user: "r1-a", pass: KEY, keepAliveS: 60 }),
    );
    expect(r1.code()).toBe(0);
  }),
);

it("accepts an R1 by its device key or the password it had on its own broker, and nothing else", () => {
  const record: R1Device = {
    deviceKey: KEY,
    mqttUrl: null,
    mqttUser: null,
    mqttPass: null,
    deviceId: "r1-a",
    devicePass: "old-broker-pass",
  };
  expect(deviceGrant(record, "r1-a", KEY)).toEqual({ kind: "device", id: "r1-a" });
  expect(deviceGrant(record, "r1-a", "old-broker-pass")).toEqual({ kind: "device", id: "r1-a" });
  expect(deviceGrant(record, "r1-a", "")).toBeNull();
  expect(deviceGrant(record, "r1-b", KEY)).toBeNull();
  expect(deviceGrant({ ...record, devicePass: null }, "r1-a", "old-broker-pass")).toBeNull();
  expect(deviceGrant(null, "r1-a", KEY)).toBeNull();
});

it.effect(
  "takes a device-API caller by its Tessel's key, or this hub's own loop by the bus key",
  () =>
    Effect.gen(function* () {
      const tessel: R1Device = {
        deviceKey: KEY,
        mqttUrl: null,
        mqttUser: null,
        mqttPass: null,
        deviceId: "r1-a",
      };
      const asked = (all: ReadonlyArray<R1Device>, bearer: string) =>
        deviceCaller(
          all,
          HttpServerRequest.fromWeb(
            new Request("http://local/api/devices/tessel/v1/chat/completions", {
              headers: { authorization: `Bearer ${bearer}` },
            }),
          ),
        ).pipe(
          Effect.provideService(R1Hub, {
            busLogin: Effect.succeed({ user: "tessaya-bus", key: "bus" }),
          } as never),
        );
      expect((yield* asked([tessel], KEY))?.deviceId).toBe("r1-a");
      // No Tessel paired: only phone vessels, and the loop calls on the hub's key.
      expect(yield* asked([], "bus")).toEqual({ deviceId: null });
      expect(yield* asked([tessel], "wrong")).toBeNull();
      expect(yield* asked([], "")).toBeNull();
      expect(
        yield* deviceCaller([], HttpServerRequest.fromWeb(new Request("http://local/"))),
      ).toBeNull();
    }),
);

it.live(
  "carries an R1's publish to the room loop over a real WebSocket with the mqtt subprotocol",
  () =>
    Effect.gen(function* () {
      const hub = hubForTest();
      const routes = HttpRouter.add(
        "GET",
        "/api/r1/mqtt",
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const socket = yield* request.upgrade;
          yield* runHubSocket(socket, hub).pipe(Effect.scoped);
          return HttpServerResponse.empty();
        }),
      );
      yield* Layer.build(HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true }));
      const address = (yield* HttpServer.HttpServer).address as NetAddress.InetAddress;
      const url = `ws://127.0.0.1:${address.port}/api/r1/mqtt`;
      yield* Effect.promise(async () => {
        const once = (pass: string) =>
          new Promise<boolean>((resolve) =>
            publishOnce(
              {
                url,
                user: "r1-a",
                pass,
                topic: "freya/r1/r1-a/state/online",
                payload: "1",
                retain: true,
              },
              resolve,
            ),
          );
        expect(await once("wrong")).toBe(false);
        expect(await once(KEY)).toBe(true);
        // Retained, so the loop that logs in afterwards hears it whatever order the sockets reach the hub.
        const heard = Promise.withResolvers<string>();
        const loop = connectMqtt({
          url,
          clientId: "loop",
          user: "tessaya-bus",
          pass: "bus",
          subscribe: ["freya/r1/+/state/online"],
          onMessage: (t, p) => heard.resolve(`${t}=${p.toString("utf8")}`),
          log: () => {},
        });
        try {
          expect(await heard.promise).toBe("freya/r1/r1-a/state/online=1");
        } finally {
          loop.close();
        }
      });
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("reads a device setting by its TESSAYA_TESSEL_ name, else the old TESSAYA_R1_ one", () =>
  Effect.gen(function* () {
    const read = (env: Record<string, string>) =>
      deviceSetting("LOOP").pipe(
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
      );
    expect(yield* read({ TESSAYA_R1_LOOP: "off" })).toBe("off");
    expect(yield* read({ TESSAYA_TESSEL_LOOP: "on", TESSAYA_R1_LOOP: "off" })).toBe("on");
    expect(yield* read({})).toBe("");
  }),
);

it("listens on plain TCP only on loopback or a private address", () => {
  expect(tcpBind("127.0.0.1:1884")).toEqual({ host: "127.0.0.1", port: 1884 });
  expect(tcpBind("192.168.1.20:1884")).toEqual({ host: "192.168.1.20", port: 1884 });
  expect(tcpBind("0.0.0.0:1884")).toBeNull();
  expect(tcpBind("203.0.113.9:1884")).toBeNull();
  expect(tcpBind("127.0.0.1")).toBeNull();
});

it.live("serves the same logins over plain TCP, for a mosquitto bridge or a local loop", () =>
  Effect.gen(function* () {
    const hub = hubForTest();
    const server = yield* serveTcp(hub, { host: "127.0.0.1", port: 0 });
    const url = `mqtt://127.0.0.1:${(server.address() as NodeNet.AddressInfo).port}`;
    const heard = Promise.withResolvers<string>();
    hub.attach(["freya/r1/+/state/online"], (t, p) => heard.resolve(`${t}=${p}`));
    yield* Effect.promise(async () => {
      const once = (pass: string) =>
        new Promise<boolean>((resolve) =>
          publishOnce(
            { url, user: "r1-a", pass, topic: "freya/r1/r1-a/state/online", payload: "1" },
            resolve,
          ),
        );
      expect(await once("wrong")).toBe(false);
      expect(await once(KEY)).toBe(true);
      expect(await heard.promise).toBe("freya/r1/r1-a/state/online=1");
    });
  }).pipe(Effect.scoped),
);

it.effect(
  "with a loop on two hubs, one wake gets one reply: only the hub the device is on hears it, and a stale reply never reaches it",
  () =>
    Effect.gen(function* () {
      const home = hubForTest();
      const standby = hubForTest();
      const loop = (hub: ReturnType<typeof hubForTest>) =>
        Effect.gen(function* () {
          const bus = socketOn(hub);
          yield* bus.send(
            connectPacket({ clientId: "loop", user: "tessaya-bus", pass: "bus", keepAliveS: 30 }),
          );
          yield* bus.send(subscribePacket(1, ["freya/r1/+/voice/up"]));
          return bus;
        });
      const onHome = yield* loop(home);
      const onStandby = yield* loop(standby);
      const device = socketOn(home);
      yield* device.send(
        connectPacket({ clientId: "r1-a", user: "r1-a", pass: KEY, keepAliveS: 60 }),
      );
      yield* device.send(subscribePacket(1, ["freya/r1/r1-a/voice/down"]));
      yield* device.send(publishPacket("freya/r1/r1-a/voice/up", Buffer.from("wake")));
      expect(onHome.publishes()).toEqual(["freya/r1/r1-a/voice/up=wake"]);
      expect(onStandby.publishes()).toEqual([]);
      // Home goes down mid-reply; the device joins the standby hub, and home's last frame dies with its socket.
      device.session.gone();
      const moved = socketOn(standby);
      yield* moved.send(
        connectPacket({ clientId: "r1-a", user: "r1-a", pass: KEY, keepAliveS: 60 }),
      );
      yield* moved.send(subscribePacket(1, ["freya/r1/r1-a/voice/down"]));
      yield* onHome.send(publishPacket("freya/r1/r1-a/voice/down", Buffer.from("stale")));
      yield* moved.send(publishPacket("freya/r1/r1-a/voice/up", Buffer.from("again")));
      yield* onStandby.send(publishPacket("freya/r1/r1-a/voice/down", Buffer.from("reply")));
      expect(onHome.publishes()).toEqual(["freya/r1/r1-a/voice/up=wake"]);
      expect(onStandby.publishes()).toEqual(["freya/r1/r1-a/voice/up=again"]);
      expect(moved.publishes()).toEqual(["freya/r1/r1-a/voice/down=reply"]);
    }),
);
