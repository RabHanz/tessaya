import { FRAME_SAMPLES } from "@t3tools/tessaya-shared/callMix";
import { describe, expect, it } from "vite-plus/test";

import { makeCallBridge, type CallEvent } from "./CallBridge.ts";

const tone = (hz: number, amp = 0.3) =>
  Int16Array.from({ length: FRAME_SAMPLES }, (_, i) =>
    Math.round(Math.sin((2 * Math.PI * hz * i) / 16_000) * amp * 32767),
  );
const bytes = (f: Int16Array) => Buffer.from(f.buffer);

const fakeHub = () => {
  let deliver: (topic: string, payload: Buffer) => void = () => {};
  const sent: Array<{ topic: string; payload: Buffer }> = [];
  return {
    sent,
    hub: {
      attach: (_filters: ReadonlyArray<string>, on: (t: string, p: Buffer) => void) => {
        deliver = on;
        return { publish: () => {}, connected: () => true, close: () => {} };
      },
      publish: (topic: string, payload: string | Uint8Array) =>
        void sent.push({ topic, payload: Buffer.from(payload) }),
      connected: () => true,
      vessels: () => [],
    },
    from: (vessel: string, tail: string, body: object | Int16Array) =>
      deliver(
        `freya/r1/${vessel}/${tail}`,
        body instanceof Int16Array ? bytes(body) : Buffer.from(JSON.stringify(body)),
      ),
  };
};

const setup = () => {
  const h = fakeHub();
  const events: Array<CallEvent> = [];
  const bridge = makeCallBridge(h.hub, (e) => void events.push(e));
  return {
    ...h,
    events,
    bridge,
    downs: () => h.sent.filter((s) => s.topic.endsWith("/call/down")),
  };
};

/** The room loop's word on a vessel's topic, as the hub delivers it to the bridge. */
const hubSays = (t: ReturnType<typeof setup>, vessel: string, tail: string) =>
  t.from(vessel, tail, {});

describe("makeCallBridge", () => {
  it("forwards nothing from a leg until it says it is live, and stops within the frame it ends", () => {
    const t = setup();
    t.bridge.start("c1", "kitchen", "half");
    t.bridge.start("c1", "office", "half");
    expect(t.sent.map((s) => s.topic)).toEqual([
      "freya/r1/kitchen/cmd/call/start",
      "freya/r1/office/cmd/call/start",
    ]);
    // The kitchen talks before its light is on: dropped.
    t.from("office", "state/call", { call: "c1", ev: "live" });
    t.from("kitchen", "call/up", tone(300));
    t.bridge.tick();
    expect(t.downs()).toHaveLength(0);
    t.from("kitchen", "state/call", { call: "c1", ev: "live" });
    t.from("kitchen", "call/up", tone(300));
    t.bridge.tick();
    expect(t.downs().map((s) => s.topic)).toEqual(["freya/r1/office/call/down"]);
    // The kitchen hangs up locally: a frame already queued is never sent.
    t.from("kitchen", "call/up", tone(300));
    t.from("kitchen", "state/call", { call: "c1", ev: "ended", why: "local" });
    t.bridge.tick();
    expect(t.downs()).toHaveLength(1);
    expect(t.events.map((e) => e.ev)).toEqual(["live", "live", "ended"]);
  });

  it("never sends a leg its own voice, and sends nothing while only silence is there", () => {
    const t = setup();
    for (const v of ["a", "b", "c"]) {
      t.bridge.start("c1", v, "half");
      t.from(v, "state/call", { call: "c1", ev: "live" });
    }
    t.bridge.tick();
    expect(t.downs()).toHaveLength(0);
    t.from("a", "call/up", tone(440));
    t.bridge.tick();
    expect(
      t
        .downs()
        .map((s) => s.topic.split("/")[2])
        .toSorted(),
    ).toEqual(["b", "c"]);
  });

  it("keeps two calls apart", () => {
    const t = setup();
    for (const [call, v] of [
      ["c1", "a"],
      ["c1", "b"],
      ["c2", "x"],
      ["c2", "y"],
    ] as const) {
      t.bridge.start(call, v, "half");
      t.from(v, "state/call", { call, ev: "live" });
    }
    t.from("a", "call/up", tone(440));
    t.bridge.tick();
    expect(t.downs().map((s) => s.topic)).toEqual(["freya/r1/b/call/down"]);
  });

  it("ignores another call's word, and names the leg's call on a busy", () => {
    const t = setup();
    t.bridge.ring("c2", "a", "Sara");
    t.from("a", "event/call", { call: "old", ev: "timeout" });
    t.from("a", "event/call", { ev: "busy" });
    expect(t.events.map((e) => [e.call, e.ev])).toEqual([
      ["old", "timeout"],
      ["c2", "busy"],
    ]);
    expect(t.sent[0]?.payload.toString()).toBe('{"call":"c2","from":"Sara"}');
  });

  it("lets her wake scorer hear a live leg, then gives her name's session the command and no more", () => {
    const t = setup();
    const toHer = () =>
      t.sent
        .filter((x) => /\/voice\/(wake|wake\/end|up)$/.test(x.topic))
        .map(
          (x) =>
            `${x.topic.split("/").slice(3).join("/")}${x.topic.endsWith("end") ? ` ${x.payload}` : ""}`,
        );
    t.bridge.start("c1", "kitchen", "half");
    t.bridge.start("c1", "office", "half");
    // before its light: nothing to her either
    t.from("kitchen", "call/up", tone(300));
    expect(toHer()).toEqual([]);
    t.from("kitchen", "state/call", { call: "c1", ev: "live" });
    t.from("office", "state/call", { call: "c1", ev: "live" });
    t.from("kitchen", "call/up", tone(300));
    t.from("kitchen", "call/up", tone(300));
    // 8 frames of nothing from the kitchen end its segment, marked as a call's so the loop keeps none of it
    for (let i = 0; i < 8; i += 1) t.bridge.tick();
    expect(toHer()).toEqual(["voice/wake", "voice/wake", 'voice/wake/end {"call":true}']);
    // her name was heard: the loop opens a session there, and the next frames are its mic
    t.from("kitchen", "call/up", tone(300));
    hubSays(t, "kitchen", "cmd/voice/start");
    t.from("kitchen", "call/up", tone(300));
    expect(toHer().slice(3)).toEqual(["voice/wake", 'voice/wake/end {"call":true}', "voice/up"]);
    // at most 8 s of it: then the call's alone, back to the wake scorer
    for (let i = 0; i < 140; i += 1) t.bridge.tick();
    t.from("kitchen", "call/up", tone(300));
    expect(toHer().slice(6)).toEqual(["voice/wake"]);
    // the call ends mid-segment: the segment ends with it
    t.bridge.end("kitchen");
    expect(toHer().slice(7)).toEqual(['voice/wake/end {"call":true}']);
  });

  it("cuts a long wake segment at a quiet frame after 3 s, and always by 6 s", () => {
    const t = setup();
    for (const v of ["a", "b"]) {
      t.bridge.start("c1", v, "half");
      t.from(v, "state/call", { call: "c1", ev: "live" });
    }
    const ends = () => t.sent.filter((x) => x.topic.endsWith("voice/wake/end")).length;
    for (let i = 0; i < 48; i += 1) t.from("a", "call/up", tone(300));
    t.from("a", "call/up", new Int16Array(FRAME_SAMPLES));
    expect(ends()).toBe(0);
    t.from("a", "call/up", new Int16Array(FRAME_SAMPLES));
    expect(ends()).toBe(1);
    for (let i = 0; i < 100; i += 1) t.from("a", "call/up", tone(300));
    expect(ends()).toBe(2);
  });

  it("holds the far end back from a Tessel while its button is held, and says who has the floor", () => {
    const t = setup();
    for (const v of ["kitchen", "office"]) {
      t.bridge.start("c1", v, "half");
      t.from(v, "state/call", { call: "c1", ev: "live" });
    }
    t.from("kitchen", "event/key", { key: "s2", act: "hold", did: "talk" });
    t.from("office", "call/up", tone(440));
    t.from("kitchen", "call/up", tone(300));
    t.bridge.tick();
    // the kitchen talks: the office hears it, the kitchen hears nothing back, so its half-duplex mic stays open
    expect(t.downs().map((s) => s.topic)).toEqual(["freya/r1/office/call/down"]);
    t.from("kitchen", "event/key", { key: "s2", act: "hold_end", did: "talk" });
    t.from("office", "call/up", tone(440));
    t.bridge.tick();
    expect(
      t
        .downs()
        .map((s) => s.topic)
        .at(-1),
    ).toBe("freya/r1/kitchen/call/down");
    // another key, or a key from a vessel in no call, changes nothing
    t.from("kitchen", "event/key", { key: "s1", act: "hold" });
    t.from("hall", "event/key", { key: "s2", act: "hold" });
    expect(t.events.filter((e) => e.ev === "floor").map((e) => `${e.vessel} ${e.why}`)).toEqual([
      "kitchen on",
      "kitchen off",
    ]);
  });

  it("plays the live chime into one leg's audio, even when nobody is talking", () => {
    const t = setup();
    for (const v of ["nursery", "office"]) {
      t.bridge.start("c1", v, "half");
      t.from(v, "state/call", { call: "c1", ev: "live" });
    }
    t.bridge.chime("nursery");
    for (let i = 0; i < 7; i += 1) t.bridge.tick();
    // 300 ms of chime to the nursery alone, then silence again
    expect(t.downs().map((s) => s.topic.split("/")[2])).toEqual(Array(5).fill("nursery"));
  });

  it("ends a leg at once and tells the vessel", () => {
    const t = setup();
    t.bridge.start("c1", "a", "half");
    t.from("a", "state/call", { call: "c1", ev: "live" });
    expect(t.bridge.active()).toBe(true);
    t.bridge.end("a");
    expect(t.bridge.active()).toBe(false);
    expect(t.sent.at(-1)?.topic).toBe("freya/r1/a/cmd/call/end");
  });
});
