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
