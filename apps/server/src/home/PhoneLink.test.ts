import { assert, expect, it } from "@effect/vitest";
import { phoneDeviceId } from "@t3tools/tessaya-shared/phoneDevice";
import * as Effect from "effect/Effect";
import * as Socket from "effect/socket/Socket";

import {
  makeMicBuffer,
  makePhoneVessel,
  nearBy,
  parsePhoneText,
  runPhoneSocket,
} from "./PhoneLink.ts";
import { makeCallBridge } from "./CallBridge.ts";
import { makeHub } from "./R1Hub.ts";

it("is near only on the R1's own network", () => {
  const cases: Array<[string | null, string | null, string | null, boolean]> = [
    // R1's address, phone's Wi-Fi address, phone's address as the server sees it
    ["192.168.10.40", "192.168.10.23", "198.51.100.7", true],
    ["::ffff:192.168.10.40", "192.168.10.23", null, true],
    ["192.168.10.40", "192.168.1.23", "198.51.100.7", false],
    ["203.0.113.9", null, "203.0.113.9", true],
    ["203.0.113.9", "10.0.0.4", "198.51.100.1", false],
    [null, "192.168.10.23", "192.168.10.23", false],
  ];
  for (const [r1, ip, remote, want] of cases)
    assert.strictEqual(nearBy(r1, { ip, remote }), want, JSON.stringify({ r1, ip, remote }));
});

it("feeds the R1's frames from the phone's mic, silence when dry, never more than it keeps", () => {
  const mic = makeMicBuffer(10);
  mic.push(new Uint8Array([1, 2, 3, 4]));
  assert.deepStrictEqual([...mic.take(6)], [1, 2, 3, 4, 0, 0]);
  mic.push(new Uint8Array(400).fill(5));
  mic.push(new Uint8Array(4).fill(6));
  // 10 ms is 320 bytes: the oldest went.
  const got = mic.take(400);
  assert.deepStrictEqual([got[0], got[315], got[316], got[319], got[320]], [5, 5, 6, 6, 0]);
});

it("reads the phone's route, its motor and its button, as data", () => {
  assert.deepStrictEqual(
    parsePhoneText(
      '{"t":"route","kind":"headphones","name":"AirPods","ip":"1.2.3.4","haptic":{"kind":"core-haptics"},"gain":1.2}',
    ),
    {
      kind: "headphones",
      name: "AirPods",
      ip: "1.2.3.4",
      haptic: { kind: "core-haptics" },
      gain: 1.2,
    },
  );
  assert.deepStrictEqual(
    parsePhoneText(
      '{"t":"route","kind":"rocket","haptic":{"kind":"android","primitives":["CLICK","BOOM"],"amplitude":true},"gain":9}',
    ),
    {
      kind: "speaker",
      name: null,
      ip: null,
      haptic: { kind: "android", primitives: ["CLICK"], amplitude: true },
      gain: 2,
    },
  );
  assert.deepStrictEqual(parsePhoneText('{"t":"route","haptic":{"kind":"erm"}}'), {
    kind: "speaker",
    name: null,
    ip: null,
    haptic: null,
    gain: 1,
  });
  assert.strictEqual(parsePhoneText('{"t":"talk"}'), "talk");
  // its body's moments, in a Tessel's words; anything else of that kind is dropped
  assert.deepStrictEqual(parsePhoneText('{"t":"motion","kind":"lift"}'), {
    tail: "event/motion",
    body: '{"kind":"lift","conf":1,"intensity":60}',
  });
  assert.deepStrictEqual(parsePhoneText('{"t":"placement","placement":"face_down"}'), {
    tail: "state/placement",
    body: '{"placement":"face_down"}',
  });
  assert.isNull(parsePhoneText('{"t":"motion","kind":"teleport"}'));
  assert.isNull(parsePhoneText('{"t":"placement","placement":"moon"}'));
  assert.isNull(parsePhoneText("nope"));
});

it("is a vessel of its own with no Tessel near: a talk opens a session, its mic goes up in frames, her voice plays", () => {
  const up: Array<string> = [];
  const phone: Array<string> = [];
  let deliver: (tail: string, payload: Buffer) => void = () => undefined;
  let binds = 0;
  const v = makePhoneVessel({
    bind: (d) => {
      binds += 1;
      deliver = d;
      return {
        publish: (tail, p) => up.push(`${tail}:${p.length}`),
        close: () => up.push("closed"),
      };
    },
    play: (pcm) => phone.push(`play:${pcm.length}`),
    flush: () => phone.push("flush"),
    listen: (on) => phone.push(`listen:${on}`),
    call: () => undefined,
  });
  // Not bound (a Tessel near): its button is the Tessel's, and its mic goes nowhere.
  assert.isFalse(v.talk());
  v.mic(new Uint8Array(4000));
  v.set(true);
  v.set(true);
  assert.strictEqual(binds, 1);
  // No session open: nothing of his goes up.
  v.mic(new Uint8Array(4000));
  assert.isTrue(v.talk());
  v.mic(new Uint8Array(1000));
  v.mic(new Uint8Array(3000));
  deliver("voice/down", Buffer.alloc(640));
  deliver("voice/ctl", Buffer.from('{"ev":"flush"}'));
  deliver("cmd/voice/stop", Buffer.from("{}"));
  v.mic(new Uint8Array(4000));
  // The loop opens a session itself (a notice): he may answer it.
  deliver("cmd/voice/start", Buffer.from("{}"));
  // its body's moment goes onto the hub as a Tessel's would
  v.moment({ tail: "event/motion", body: '{"kind":"lift","conf":1,"intensity":60}' });
  v.set(false);
  // let go (a Tessel near): its moments are that Tessel's business, nothing goes up
  v.moment({ tail: "state/placement", body: '{"placement":"desk"}' });
  assert.deepStrictEqual(up, [
    "cmd/voice/start:2",
    "voice/up:1920",
    "voice/up:1920",
    "event/motion:39",
    "closed",
  ]);
  assert.deepStrictEqual(phone, [
    "listen:true",
    "play:640",
    "flush",
    "listen:false",
    "listen:true",
    "listen:false",
  ]);
});

it("shows her face as the room loop sets it: her mood and gestures reach the phone's body", () => {
  const phone: Array<unknown> = [];
  let deliver: (tail: string, payload: Buffer) => void = () => undefined;
  const v = makePhoneVessel({
    bind: (d) => {
      deliver = d;
      return { publish: () => undefined, close: () => undefined };
    },
    play: () => undefined,
    flush: () => undefined,
    listen: () => undefined,
    call: () => undefined,
    face: (m) => phone.push(m),
  });
  v.set(true);
  deliver("cmd/eye/set", Buffer.from('{"mood":"happy"}'));
  deliver("cmd/eye/gesture", Buffer.from('{"name":"nod"}'));
  // a look the phone can't show, or none at all, is nothing
  deliver("cmd/eye/set", Buffer.from("{}"));
  deliver("cmd/eye/persona", Buffer.from('{"name":"tessaya"}'));
  assert.deepStrictEqual(phone, [{ mood: "happy" }, { gesture: "nod" }]);
});

it.effect("binds the phone as the body its manifest registers, however its link spells it", () =>
  Effect.gen(function* () {
    const bound: Array<string> = [];
    const socket = Socket.make({
      reader: Effect.succeed({ pull: Effect.never, upgrade: () => Effect.void }),
      writer: Effect.succeed({ write: () => Effect.void, writeAll: () => Effect.void }),
    });
    yield* runPhoneSocket(socket, {
      r1: null,
      phoneId: "iPhone13iPhone",
      name: "iPhone",
      remote: null,
      r1Remote: () => null,
      changed: () => Effect.void,
      talk: () => Effect.void,
      bindVessel: (id) => {
        bound.push(id);
        return { publish: () => undefined, close: () => undefined };
      },
      vesselTalk: () => Effect.void,
    }).pipe(Effect.forkChild);
    yield* Effect.yieldNow;
    assert.deepStrictEqual(bound, [phoneDeviceId("iPhone13iPhone")]);
    assert.deepStrictEqual(bound, ["phone-iphone13iphone"]);
  }),
);

it("is a call leg on the hub's bridge: rings, answers, goes live only on its bar, and its mic is the call's", () => {
  const hub = makeHub(() => Effect.succeed(null));
  const events: Array<string> = [];
  const bridge = makeCallBridge(hub, (e) => void events.push(`${e.vessel}:${e.ev}`));
  const phone = (id: string) => {
    const seen: Array<string> = [];
    const v = makePhoneVessel({
      bind: (deliver) => hub.vessel(id, deliver),
      play: (pcm) => seen.push(`play:${pcm.length}`),
      flush: () => seen.push("flush"),
      listen: (on) => seen.push(`listen:${on}`),
      call: (m) => seen.push(`${m.ev}${m.from === undefined ? "" : `:${m.from}`}`),
    });
    v.set(true);
    return { v, seen };
  };
  const a = phone("phone-a");
  const b = phone("phone-b");
  // a phone bound to the hub is reachable as a leg, though it has no socket of its own there
  expect(bridge.reachable("phone-b")).toBe(true);
  expect(bridge.reachable("phone-c")).toBe(false);
  bridge.start("call-1", "phone-a", "full");
  bridge.ring("call-1", "phone-b", "Omid");
  // nothing of the caller's goes anywhere before its bar is up
  a.v.mic(new Uint8Array(1920).fill(7));
  a.v.callOp("live");
  b.v.callOp("answer");
  b.v.callOp("live");
  const voice = Int16Array.from({ length: 960 }, (_, i) => Math.round(Math.sin(i / 3) * 8000));
  a.v.mic(new Uint8Array(voice.buffer));
  bridge.tick();
  // a ring is busy on a phone already in a call
  const before = events.length;
  hub.publish("freya/r1/phone-b/cmd/call/ring", JSON.stringify({ call: "call-2", from: "Sara" }));
  expect(events.slice(before)).toEqual(["phone-b:busy"]);
  // a Tessel leg holds its button: the phone's bar says who is talking
  hub.publish("freya/r1/phone-b/cmd/call/floor", JSON.stringify({ who: "Kitchen" }));
  b.v.callOp("hangup");
  bridge.tick();
  a.v.set(false);
  expect(events).toEqual([
    "phone-b:ringing",
    "phone-a:live",
    "phone-b:answer",
    "phone-b:live",
    "phone-b:busy",
    "phone-b:ended",
    "phone-a:ended",
  ]);
  // b heard a's voice once (the mix of everyone but itself); a heard nothing (b was silent)
  expect(b.seen).toEqual(["ring:Omid", "play:1920", "floor:Kitchen", "end"]);
  expect(a.seen).toEqual(["start", "end"]);
});
