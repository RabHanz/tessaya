/**
 * The call bridge (COMMS-DESIGN §4.3): live call audio between the vessels on this hub. TessayaComms decides who is in
 * a call; the bridge only rings, starts and ends legs (`cmd/call/*`, the firmware's call mode) and moves their PCM:
 * each leg's `call/up` in, one mix of everyone but itself out on its `call/down`, every 60 ms. It sits beside the hub,
 * so call audio never leaves the home server. Nothing is recorded or transcribed.
 */
import { FRAME_SAMPLES, mixMinus } from "@t3tools/tessaya-shared/callMix";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";

import { R1Hub, type Hub } from "./R1Hub.ts";

const ROOT = "freya/r1/";
/** A leg's mic frames held at most this many (240 ms); older ones are dropped so nobody is heard late. */
const KEEP_FRAMES = 4;
const FRAME_MS = 60;

/** What a leg's vessel said about its call: `event/call` (ringing, answer, decline, timeout, cancelled, busy), `state/call` (live, ended, muted, unmuted), or its 5 s stats. */
export interface CallEvent {
  readonly vessel: string;
  /** The call id the vessel named; busy names none, so it is the leg's. Null: the vessel is in no call here. */
  readonly call: string | null;
  readonly ev: string;
  readonly why: string | null;
  readonly stats?: {
    readonly rx: number;
    readonly up: number;
    readonly drop: number;
    readonly underruns: number;
  };
}

interface Leg {
  readonly call: string;
  /** Set only by the vessel's own `state/call` live for this call: before it, none of its audio is forwarded (§5.4). */
  live: boolean;
  readonly frames: Array<Int16Array>;
}

const parse = (payload: Buffer): Record<string, unknown> | null => {
  try {
    const v: unknown = JSON.parse(payload.toString("utf8"));
    return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** The bridge over one hub; `emit` hears every vessel's call events. Pure but for the hub: the layer runs `tick`. */
export const makeCallBridge = (
  hub: Pick<Hub, "attach" | "publish" | "connected" | "vessels">,
  emit: (event: CallEvent) => void,
) => {
  const legs = new Map<string, Leg>();
  const cmd = (vessel: string, op: string, body: object) =>
    hub.publish(`${ROOT}${vessel}/cmd/call/${op}`, JSON.stringify(body));

  hub.attach(
    [`${ROOT}+/call/up`, `${ROOT}+/event/call`, `${ROOT}+/state/call`, `${ROOT}+/state/call/stats`],
    (topic, payload) => {
      const [vessel, ...rest] = topic.slice(ROOT.length).split("/");
      if (vessel === undefined) return;
      const what = rest.join("/");
      const leg = legs.get(vessel);
      if (what === "call/up") {
        if (leg?.live !== true || payload.length < 2) return;
        // A copy: the hub's buffer is shared with every other subscriber, and may be unaligned.
        leg.frames.push(new Int16Array(new Uint8Array(payload).buffer, 0, payload.length >> 1));
        if (leg.frames.length > KEEP_FRAMES) leg.frames.shift();
        return;
      }
      const body = parse(payload);
      if (body === null) return;
      const call = typeof body["call"] === "string" && body["call"] !== "" ? body["call"] : null;
      // Another call's word (an old ring timing out) never touches this leg.
      const mine = leg !== undefined && (call === null || call === leg.call);
      if (what === "state/call/stats") {
        if (mine)
          emit({
            vessel,
            call: leg.call,
            ev: "stats",
            why: null,
            stats: {
              rx: num(body["rx"]),
              up: num(body["up"]),
              drop: num(body["drop"]),
              underruns: num(body["underruns"]),
            },
          });
        return;
      }
      const ev = typeof body["ev"] === "string" ? body["ev"] : "";
      if (mine && what === "state/call") {
        if (ev === "live") leg.live = true;
        // Gone or stopped: its audio stops with this frame.
        if (ev === "ended") legs.delete(vessel);
      }
      if (mine && what === "event/call" && ev !== "ringing" && ev !== "answer") legs.delete(vessel);
      emit({
        vessel,
        call: mine ? leg.call : call,
        ev,
        why: typeof body["why"] === "string" ? body["why"] : null,
      });
    },
  );

  /** One frame for every live leg: the mix of the others, sent only while it carries someone, so a half-duplex mic opens in the gaps. */
  const tick = () => {
    const byCall = new Map<string, Map<string, Int16Array>>();
    for (const [vessel, leg] of legs) {
      if (!leg.live) continue;
      const frame = leg.frames.shift() ?? new Int16Array(FRAME_SAMPLES);
      byCall.set(leg.call, (byCall.get(leg.call) ?? new Map()).set(vessel, frame));
    }
    for (const frames of byCall.values()) {
      if (frames.size < 2) continue;
      for (const [vessel, mix] of mixMinus(frames))
        if (mix.some((s) => s !== 0))
          hub.publish(`${ROOT}${vessel}/call/down`, new Uint8Array(mix.buffer));
    }
  };

  return {
    /** Whether a vessel can be a leg here now: connected to this hub, or a phone bound to it as its own vessel. */
    reachable: (vessel: string) => hub.connected(vessel) || hub.vessels().includes(vessel),
    ring: (call: string, vessel: string, from: string) => {
      legs.set(vessel, { call, live: false, frames: [] });
      cmd(vessel, "ring", { call, from });
    },
    start: (call: string, vessel: string, duplex: "half" | "full") => {
      const had = legs.get(vessel);
      legs.set(vessel, had?.call === call ? had : { call, live: false, frames: [] });
      cmd(vessel, "start", { call, duplex });
    },
    /** Ends a leg or cancels its ring; its audio stops at once, before the vessel confirms. */
    end: (vessel: string) => {
      legs.delete(vessel);
      cmd(vessel, "end", {});
    },
    /** Whether any leg is live, so the frame clock may stop. */
    active: () => [...legs.values()].some((l) => l.live),
    tick,
  };
};

export class CallBridge extends Context.Service<
  CallBridge,
  {
    readonly reachable: (vessel: string) => boolean;
    readonly ring: (call: string, vessel: string, from: string) => Effect.Effect<void>;
    readonly start: (call: string, vessel: string, duplex: "half" | "full") => Effect.Effect<void>;
    readonly end: (vessel: string) => Effect.Effect<void>;
    readonly events: Effect.Effect<PubSub.Subscription<CallEvent>, never, Scope.Scope>;
  }
>()("t3/home/CallBridge") {}

export const layer = Layer.effect(
  CallBridge,
  Effect.gen(function* () {
    const hub = yield* R1Hub;
    const scope = yield* Effect.scope;
    const events = yield* PubSub.unbounded<CallEvent>();
    const bridge = makeCallBridge(hub, (e) => void PubSub.publishUnsafe(events, e));
    // The frame clock runs only while a leg is live, and stops itself after.
    let clock: Fiber.Fiber<unknown> | null = null;
    const frames = Effect.sync(bridge.tick).pipe(
      Effect.repeat({ schedule: Schedule.fixed(FRAME_MS), while: () => bridge.active() }),
      Effect.ensuring(Effect.sync(() => void (clock = null))),
    );
    const startClock = Effect.suspend(() =>
      clock !== null
        ? Effect.void
        : Effect.map(Effect.forkIn(frames, scope), (f) => void (clock = f)),
    );
    // A leg turns live on its vessel's word, after `start`: the clock is checked again on every event.
    yield* PubSub.subscribe(events).pipe(
      Effect.flatMap((sub) =>
        Effect.forever(
          Effect.flatMap(PubSub.take(sub), () => (bridge.active() ? startClock : Effect.void)),
        ),
      ),
      Effect.forkScoped,
    );
    return CallBridge.of({
      reachable: bridge.reachable,
      ring: Effect.fn("CallBridge.ring")(function* (call: string, vessel: string, from: string) {
        bridge.ring(call, vessel, from);
      }),
      start: Effect.fn("CallBridge.start")(function* (
        call: string,
        vessel: string,
        duplex: "half" | "full",
      ) {
        bridge.start(call, vessel, duplex);
      }),
      end: Effect.fn("CallBridge.end")(function* (vessel: string) {
        bridge.end(vessel);
      }),
      events: PubSub.subscribe(events),
    });
  }),
);
