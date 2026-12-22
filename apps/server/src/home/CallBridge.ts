/**
 * The call bridge (COMMS-DESIGN §4.3): live call audio between the vessels on this hub. TessayaComms decides who is in
 * a call; the bridge only rings, starts and ends legs (`cmd/call/*`, the firmware's call mode) and moves their PCM:
 * each leg's `call/up` in, one mix of everyone but itself out on its `call/down`, every 60 ms. It sits beside the hub,
 * so call audio never leaves the home server. Nothing is recorded or transcribed.
 */
import { FRAME_SAMPLES, isLoud, mixMinus } from "@t3tools/tessaya-shared/callMix";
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
/*
 * "Tessaya, hang up" (§2.6): a live leg's mic also goes to the room loop's one wake scorer as `voice/wake` segments
 * ended with `{"call":true}`, so it keeps none of them; a session her name opens hears the leg for COMMAND_FRAMES only.
 */
/** A wake segment ends after this much silence on its leg (the firmware's own hang), or at 6 s as the firmware caps one. */
const WAKE_HANG_FRAMES = 8;
const WAKE_MAX_FRAMES = 100;
/** Past 3 s a segment ends at its next quiet frame (under the mix's gate), so a cap rarely cuts her name in two. */
const WAKE_SOFT_FRAMES = 50;
/** The live chime (Decision 6, a drop-in renewed): two soft rising notes, 300 ms, into that leg's own call audio. */
const CHIME: ReadonlyArray<Int16Array> = Array.from({ length: 5 }, (_, f) =>
  Int16Array.from({ length: FRAME_SAMPLES }, (_, i) => {
    const n = f * FRAME_SAMPLES + i;
    const t = n % 2400;
    const fade = Math.min(1, t / 160, (2400 - t) / 160);
    return Math.round(Math.sin((2 * Math.PI * (n < 2400 ? 660 : 880) * n) / 16_000) * fade * 8000);
  }),
);
/** How long her session after a wake hears the leg's mic: the command, never the call (8 s). */
const COMMAND_FRAMES = 133;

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
  /** Frames in the wake segment it is sending now, and ticks since its last frame. */
  wake: number;
  idle: number;
  /** Frames left of a command her name opened; 0: none. */
  command: number;
  /** Its button is held (§2.5c): the far end is held back so its half-duplex mic stays open. */
  floor: boolean;
  /** The chime frames still to play into its audio. */
  chime: Array<Int16Array>;
}
const newLeg = (call: string): Leg => ({
  call,
  live: false,
  frames: [],
  wake: 0,
  idle: 0,
  command: 0,
  floor: false,
  chime: [],
});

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
  const endWake = (vessel: string, leg: Leg) => {
    if (leg.wake === 0) return;
    leg.wake = 0;
    hub.publish(`${ROOT}${vessel}/voice/wake/end`, '{"call":true}');
  };
  const drop = (vessel: string) => {
    const leg = legs.get(vessel);
    if (leg === undefined) return;
    endWake(vessel, leg);
    legs.delete(vessel);
  };
  /** A live leg's mic, as her wake scorer hears it, or as the command her name opened. */
  const toHer = (vessel: string, leg: Leg, payload: Buffer, frame: Int16Array) => {
    leg.idle = 0;
    if (leg.command > 0) return hub.publish(`${ROOT}${vessel}/voice/up`, payload);
    hub.publish(`${ROOT}${vessel}/voice/wake`, payload);
    leg.wake += 1;
    if (leg.wake >= WAKE_MAX_FRAMES || (leg.wake >= WAKE_SOFT_FRAMES && !isLoud(frame)))
      endWake(vessel, leg);
  };

  hub.attach(
    [
      `${ROOT}+/call/up`,
      `${ROOT}+/event/call`,
      `${ROOT}+/state/call`,
      `${ROOT}+/state/call/stats`,
      `${ROOT}+/cmd/voice/start`,
      `${ROOT}+/cmd/voice/stop`,
      `${ROOT}+/event/key`,
    ],
    (topic, payload) => {
      const [vessel, ...rest] = topic.slice(ROOT.length).split("/");
      if (vessel === undefined) return;
      const what = rest.join("/");
      const leg = legs.get(vessel);
      if (what === "call/up") {
        if (leg?.live !== true || payload.length < 2) return;
        // A copy: the hub's buffer is shared with every other subscriber, and may be unaligned.
        const frame = new Int16Array(new Uint8Array(payload).buffer, 0, payload.length >> 1);
        leg.frames.push(frame);
        if (leg.frames.length > KEEP_FRAMES) leg.frames.shift();
        toHer(vessel, leg, payload, frame);
        return;
      }
      if (what === "cmd/voice/start" || what === "cmd/voice/stop") {
        if (leg?.live !== true) return;
        // Her name (or his button) opened a session on this leg: the segment that woke her ends, the command is hers.
        endWake(vessel, leg);
        leg.command = what === "cmd/voice/start" ? COMMAND_FRAMES : 0;
        return;
      }
      const body = parse(payload);
      if (body === null) return;
      if (what === "event/key") {
        // S2 held in a call: the Tessel's own push-to-talk binding takes the floor (the firmware leaves a hold to us).
        const act = body["act"];
        if (leg?.live !== true || body["key"] !== "s2" || (act !== "hold" && act !== "hold_end"))
          return;
        if (leg.floor === (act === "hold")) return;
        leg.floor = act === "hold";
        emit({ vessel, call: leg.call, ev: "floor", why: leg.floor ? "on" : "off" });
        return;
      }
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
        if (ev === "ended") drop(vessel);
      }
      if (mine && what === "event/call" && ev !== "ringing" && ev !== "answer") drop(vessel);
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
      if (leg.command > 0) leg.command -= 1;
      if (++leg.idle >= WAKE_HANG_FRAMES) endWake(vessel, leg);
      const frame = leg.frames.shift() ?? new Int16Array(FRAME_SAMPLES);
      byCall.set(leg.call, (byCall.get(leg.call) ?? new Map()).set(vessel, frame));
    }
    for (const frames of byCall.values()) {
      if (frames.size < 2) continue;
      for (const [vessel, mix] of mixMinus(frames)) {
        const leg = legs.get(vessel);
        const chime = leg?.chime.shift();
        if (chime !== undefined)
          for (let i = 0; i < mix.length; i++)
            mix[i] = Math.max(-32768, Math.min(32767, mix[i]! + chime[i]!));
        // a held floor holds back the far end, never the chime
        if ((chime !== undefined || leg?.floor !== true) && mix.some((s) => s !== 0))
          hub.publish(`${ROOT}${vessel}/call/down`, new Uint8Array(mix.buffer));
      }
    }
  };

  return {
    /** Whether a vessel can be a leg here now: connected to this hub, or a phone bound to it as its own vessel. */
    reachable: (vessel: string) => hub.connected(vessel) || hub.vessels().includes(vessel),
    ring: (call: string, vessel: string, from: string) => {
      drop(vessel);
      legs.set(vessel, newLeg(call));
      cmd(vessel, "ring", { call, from });
    },
    start: (call: string, vessel: string, duplex: "half" | "full") => {
      const had = legs.get(vessel);
      if (had?.call !== call) drop(vessel);
      legs.set(vessel, had?.call === call ? had : newLeg(call));
      cmd(vessel, "start", { call, duplex });
    },
    /** Ends a leg or cancels its ring; its audio stops at once, before the vessel confirms. */
    end: (vessel: string) => {
      drop(vessel);
      cmd(vessel, "end", {});
    },
    /** Tells a leg who holds the floor now (null: nobody); a Tessel ignores it, a phone shows it. */
    floor: (vessel: string, who: string | null) => cmd(vessel, "floor", { who }),
    /** Plays the live chime into a live leg's audio, so the room there hears it. */
    chime: (vessel: string) => {
      const leg = legs.get(vessel);
      if (leg?.live === true) leg.chime = [...CHIME];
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
    readonly floor: (vessel: string, who: string | null) => Effect.Effect<void>;
    readonly chime: (vessel: string) => Effect.Effect<void>;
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
      floor: Effect.fn("CallBridge.floor")(function* (vessel: string, who: string | null) {
        bridge.floor(vessel, who);
      }),
      chime: Effect.fn("CallBridge.chime")(function* (vessel: string) {
        bridge.chime(vessel);
      }),
      events: PubSub.subscribe(events),
    });
  }),
);
