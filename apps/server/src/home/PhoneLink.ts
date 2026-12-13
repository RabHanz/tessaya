/**
 * The phone route (`/api/tessel/phone`): PCM 16 kHz mono s16le both ways, the mic only after `listen` on. Near its
 * Tessel the phone lends it ears and voice; otherwise it is a vessel of its own on the hub (`phone-<phone>`), a call
 * leg (`call` down and up), and shows her face as the loop sets a Tessel's eyes (`face` down: a mood or a gesture).
 */
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Socket from "effect/socket/Socket";

import { BT_KINDS, type BtKind } from "@t3tools/tessaya-contracts";
import { renderHaptic, type HapticHardware } from "@t3tools/tessaya-shared/haptics";
import { phoneDeviceId } from "@t3tools/tessaya-shared/phoneDevice";
import { isFlush, PHONE, type PhoneLink } from "./HomeDevices.ts";

export const PHONE_LINK_PATH = "/api/tessel/phone";

/** 16 kHz mono s16le. */
const BYTES_PER_MS = 32;
/** Mic kept ahead of the R1's clock at most this long; older audio is dropped so he is never heard late. */
const MIC_KEEP_MS = 400;
/** The R1 stopped streaming this long ago: its session ended, so the phone's mic goes off. */
const LISTEN_IDLE_MS = 1_500;

/**
 * On the R1's own network: the phone's Wi-Fi address shares the R1's /24, or both reach this server from one address
 * (one home router, through the tunnel). Pure.
 */
// shortcut: a /24 and one public address say "home", not "this room"; a Bluetooth sighting would say the room.
export const nearBy = (
  r1Remote: string | null,
  phone: { readonly ip: string | null; readonly remote: string | null },
): boolean => {
  if (r1Remote === null) return false;
  const v4 = (a: string | null) => a?.replace(/^::ffff:/i, "") ?? null;
  const r1 = v4(r1Remote)!;
  if (v4(phone.remote) === r1) return true;
  const net = (a: string) => a.split(".").slice(0, 3).join(".");
  const ip = v4(phone.ip);
  return ip !== null && /^\d+\.\d+\.\d+\.\d+$/.test(ip) && net(ip) === net(r1);
};

/** A mic jitter buffer: the phone pushes, the R1's frames pull the same length, silence where it ran dry. Pure. */
export const makeMicBuffer = (keepMs = MIC_KEEP_MS) => {
  let held = Buffer.alloc(0);
  return {
    push: (pcm: Uint8Array) => {
      held = Buffer.concat([held, pcm]);
      const max = keepMs * BYTES_PER_MS;
      if (held.length > max) held = held.subarray(held.length - max);
    },
    take: (bytes: number) => {
      const out = Buffer.alloc(bytes);
      const n = Math.min(bytes, held.length - (held.length % 2));
      held.copy(out, 0, 0, n);
      held = held.subarray(n);
      return out;
    },
  };
};

export interface PhoneRoute {
  readonly kind: BtKind;
  readonly name: string | null;
  readonly ip: string | null;
  /** The phone's motor, as its native player reports it; null: it cannot buzz. */
  readonly haptic: HapticHardware | null;
  /** Its feel-test correction (1: as designed). */
  readonly gain: number;
}

const PRIMITIVES: ReadonlyArray<unknown> = ["CLICK", "TICK", "THUD", "QUICK_RISE"];
const hardwareOf = (v: unknown): HapticHardware | null => {
  if (typeof v !== "object" || v === null) return null;
  const h = v as Record<string, unknown>;
  if (h["kind"] === "core-haptics") return { kind: "core-haptics" };
  if (h["kind"] !== "android") return null;
  const primitives = Array.isArray(h["primitives"])
    ? h["primitives"].filter((x): x is "CLICK" => PRIMITIVES.includes(x))
    : [];
  return { kind: "android", primitives, amplitude: h["amplitude"] === true };
};

/**
 * A moment of its body, in a Tessel's own words so her one nervous system reads it the same (HomeDevices, tesselMotion):
 * picked up, shaken, where it is now. Only moments leave the phone, never its sensor stream.
 */
export interface PhoneMoment {
  readonly tail: "event/motion" | "state/placement";
  readonly body: string;
}
const MOTION_KINDS: ReadonlyArray<unknown> = ["lift", "shake", "shake_long", "drop"];
// face_down: a Sleeve turned over (she has gone to another body); handheld: raised to him
const PLACEMENTS: ReadonlyArray<unknown> = ["desk", "dock", "handheld", "carried", "face_down"];

const CALL_OPS = ["answer", "decline", "live", "hangup"] as const;
export type PhoneCallOp = (typeof CALL_OPS)[number];

/** A message from the phone: its route, its headset's button, a moment of its body or a call op; null for anything else. */
export const parsePhoneText = (
  text: string,
): PhoneRoute | PhoneMoment | "talk" | { readonly call: PhoneCallOp } | null => {
  try {
    const v = JSON.parse(text) as Record<string, unknown>;
    if (v["t"] === "talk") return "talk";
    if (v["t"] === "call")
      return (CALL_OPS as ReadonlyArray<unknown>).includes(v["op"])
        ? { call: v["op"] as PhoneCallOp }
        : null;
    if (v["t"] === "motion")
      return MOTION_KINDS.includes(v["kind"])
        ? {
            tail: "event/motion",
            body: JSON.stringify({ kind: v["kind"], conf: 1, intensity: 60 }),
          }
        : null;
    if (v["t"] === "placement")
      return PLACEMENTS.includes(v["placement"])
        ? { tail: "state/placement", body: JSON.stringify({ placement: v["placement"] }) }
        : null;
    if (v["t"] !== "route") return null;
    const kind = (BT_KINDS as ReadonlyArray<unknown>).includes(v["kind"])
      ? (v["kind"] as BtKind)
      : "speaker";
    const str = (x: unknown) => (typeof x === "string" && x.length <= 80 ? x : null);
    const gain = v["gain"];
    return {
      kind,
      name: str(v["name"]),
      ip: str(v["ip"]),
      haptic: hardwareOf(v["haptic"]),
      // The same bounds as gainFromFeel, so a phone cannot max or mute its motor.
      gain:
        typeof gain === "number" && Number.isFinite(gain) ? Math.min(2, Math.max(0.4, gain)) : 1,
    };
  } catch {
    return null;
  }
};

/** One mic frame up in the loop's raw form (60 ms): not the 16-byte upformat, so the loop reads it as plain PCM. */
const VESSEL_FRAME_BYTES = 1920;

/** The phone's hold on its own device id on the hub (R1Hub `vessel`). */
export interface VesselBinding {
  readonly publish: (tail: string, payload: string | Uint8Array) => void;
  readonly close: () => void;
}

/**
 * The phone as a vessel of its own, on a Tessel's contract: its mic is `voice/up` while a session is open, or `call/up`
 * while a call is live; `voice/down` and `call/down` play on it; `cmd/call/*` in, `event/call` and `state/call` out
 * (firmware call mode, CallBridge). Pure but for the hub binding and the phone it is given.
 */
export const makePhoneVessel = (io: {
  readonly bind: (deliver: (tail: string, payload: Buffer) => void) => VesselBinding;
  readonly play: (pcm: Uint8Array) => void;
  readonly flush: () => void;
  readonly listen: (on: boolean) => void;
  /** Tells the phone's call screen: a ring (and from whom), go live, or the call is over. */
  readonly call: (msg: {
    readonly ev: "ring" | "start" | "end" | "floor";
    readonly call: string;
    readonly from?: string;
  }) => void;
  /** Her face as the loop sets a Tessel's eyes: her mood or a gesture, for the phone's body to show. */
  readonly face?: (msg: { readonly mood: string } | { readonly gesture: string }) => void;
}) => {
  let binding: VesselBinding | null = null;
  let listening = false;
  let held = Buffer.alloc(0);
  /** The call this phone is in: ringing, asked to go live (its bar not yet up), or live (its mic is the call's). */
  let call: { readonly id: string; state: "ringing" | "starting" | "live" } | null = null;
  const listen = (on: boolean) => {
    if (on === listening) return;
    listening = on;
    held = Buffer.alloc(0);
    io.listen(on);
  };
  const callSay = (tail: "event/call" | "state/call", ev: string, why?: string) =>
    binding?.publish(tail, JSON.stringify({ call: call?.id ?? "", ev, ...(why ? { why } : {}) }));
  /** The call ends here: the vessel says so (as a Tessel does), the phone's screen closes it. */
  const endCall = (why: string) => {
    if (call === null) return;
    if (call.state === "ringing") callSay("event/call", "cancelled", why);
    else callSay("state/call", "ended", why);
    io.call({ ev: "end", call: call.id });
    call = null;
    held = Buffer.alloc(0);
  };
  const str = (payload: Buffer, key: string) => {
    try {
      const v = (JSON.parse(payload.toString("utf8")) as Record<string, unknown>)[key];
      return typeof v === "string" ? v.slice(0, 80) : "";
    } catch {
      return "";
    }
  };
  const callCommand = (op: string, payload: Buffer) => {
    if (op === "ring") {
      // One call at a time, and never over a talk with her: as the firmware does.
      if (call !== null || listening)
        return binding?.publish(
          "event/call",
          JSON.stringify({ call: str(payload, "call"), ev: "busy" }),
        );
      call = { id: str(payload, "call"), state: "ringing" };
      callSay("event/call", "ringing");
      io.call({ ev: "ring", call: call.id, from: str(payload, "from") });
    } else if (op === "start") {
      if (call?.state === "live" || call?.state === "starting") return;
      call = { id: call?.id ?? str(payload, "call"), state: "starting" };
      io.call({ ev: "start", call: call.id });
    } else if (op === "end") endCall("server");
    else if (op === "floor" && call?.state === "live")
      io.call({ ev: "floor", call: call.id, from: str(payload, "who") });
  };
  const deliver = (tail: string, payload: Buffer) => {
    if (tail.startsWith("cmd/call/")) callCommand(tail.slice(9), payload);
    else if (tail === "call/down") {
      if (call?.state === "live") io.play(payload);
    } else if (tail === "voice/down") io.play(payload);
    else if (tail === "voice/ctl" && isFlush(payload)) io.flush();
    // The loop opens a session itself to say something (a job notice, an answer later): he may answer it.
    else if (tail === "cmd/voice/start") listen(true);
    else if (tail === "cmd/voice/stop") listen(false);
    else if (tail === "cmd/eye/set" && str(payload, "mood") !== "")
      io.face?.({ mood: str(payload, "mood") });
    else if (tail === "cmd/eye/gesture" && str(payload, "name") !== "")
      io.face?.({ gesture: str(payload, "name") });
  };
  const set = (on: boolean) => {
    if (on && binding === null) binding = io.bind(deliver);
    else if (!on && binding !== null) {
      // A call here ends with its link, as a Tessel's does when its broker drops.
      endCall("link");
      binding.close();
      binding = null;
      listen(false);
    }
  };
  return {
    bound: () => binding !== null,
    /** Bound while no Tessel is near; let go when one is, so the phone lends that Tessel its ears instead. */
    set,
    /** His button: a session on the phone itself. False when bound to no vessel (a Tessel near takes it). */
    talk: () => {
      if (binding === null) return false;
      listen(true);
      binding.publish("cmd/voice/start", "{}");
      return true;
    },
    /** His word on the call screen. The mic is the call's only once the phone says its live bar is up (§5.4). */
    callOp: (op: PhoneCallOp) => {
      if (binding === null || call === null) return;
      if (op === "answer" && call.state === "ringing") {
        callSay("event/call", "answer");
        call.state = "starting";
      } else if (call.state === "ringing" && (op === "decline" || op === "hangup")) {
        callSay("event/call", "decline");
        call = null;
      } else if (op === "live" && call.state === "starting") {
        call.state = "live";
        held = Buffer.alloc(0);
        callSay("state/call", "live");
      } else if (op === "hangup") endCall("local");
    },
    /** His mic while a session is open, or while a call is live, in whole frames. */
    mic: (pcm: Uint8Array) => {
      const tail = call?.state === "live" ? "call/up" : listening ? "voice/up" : null;
      if (binding === null || tail === null) return;
      held = Buffer.concat([held, pcm]);
      // The same bound as the Tessel route's jitter buffer: a backlog is dropped, never heard late.
      if (held.length > MIC_KEEP_MS * BYTES_PER_MS)
        held = held.subarray(held.length - MIC_KEEP_MS * BYTES_PER_MS);
      while (held.length >= VESSEL_FRAME_BYTES) {
        binding.publish(tail, held.subarray(0, VESSEL_FRAME_BYTES));
        held = held.subarray(VESSEL_FRAME_BYTES);
      }
    },
    listening: () => listening,
    /** A moment of its body, onto the hub as a Tessel's; nothing while a Tessel near has its ears. */
    moment: (m: PhoneMoment) => binding?.publish(m.tail, m.body),
  };
};

/**
 * One phone's socket: near its Tessel it feeds HomeDevices.phoneLink on open, on every route change, and on close;
 * with no Tessel near (or none named) it is bound to the hub as its own vessel.
 */
export const runPhoneSocket = Effect.fn("PhoneLink.runSocket")(function* (
  socket: Socket.Socket,
  input: {
    /** The Tessel it lends its ears to when near; null: none, so it is always its own vessel. */
    readonly r1: string | null;
    readonly phoneId: string;
    readonly name: string;
    readonly remote: string | null;
    readonly r1Remote: () => string | null;
    readonly changed: (link: PhoneLink, open: boolean) => Effect.Effect<void>;
    /** Its headset's button was pressed near its Tessel. */
    readonly talk: (link: PhoneLink) => Effect.Effect<void>;
    /** Binds the phone's device id (`phoneDeviceId`) on the hub (R1Hub `vessel`). */
    readonly bindVessel: (
      id: string,
      deliver: (tail: string, payload: Buffer) => void,
    ) => VesselBinding;
    /** Its button pressed with no Tessel near: a session on the phone vessel (HomeDevices.vesselTalk). */
    readonly vesselTalk: (vessel: string, link: PhoneLink) => Effect.Effect<void>;
  },
) {
  const writer = yield* socket.writer;
  const reader = yield* socket.reader;
  // Bounded: a phone that cannot keep up loses reply frames rather than growing the server's memory.
  const out = yield* Queue.bounded<Uint8Array | string>(256);
  const mic = makeMicBuffer();
  let listening = false;
  /** Half-second ticks since the R1's last mic frame asked for the phone's. */
  let idleTicks = 0;
  const say = (msg: object) => void Queue.offerUnsafe(out, JSON.stringify(msg));
  // the id its manifest registers, so its motion and its touch land on one body
  const vesselId = phoneDeviceId(input.phoneId);
  const vessel = makePhoneVessel({
    bind: (deliver) => input.bindVessel(vesselId, deliver),
    play: (pcm) => void Queue.offerUnsafe(out, new Uint8Array(pcm)),
    flush: () => say({ t: "flush" }),
    listen: (on) => say({ t: "listen", on }),
    call: (msg) => say({ t: "call", ...msg }),
    face: (msg) => say({ t: "face", ...msg }),
  });
  const linkOf = (route: PhoneRoute): PhoneLink => ({
    id: `${PHONE}${input.phoneId}`,
    name: route.name === null ? input.name : `${input.name} (${route.name})`,
    kind: route.kind,
    near: input.r1 !== null && nearBy(input.r1Remote(), { ip: route.ip, remote: input.remote }),
    play: (pcm) => void Queue.offerUnsafe(out, new Uint8Array(pcm)),
    flush: () => say({ t: "flush" }),
    buzz: (pattern, level) => {
      if (route.haptic !== null)
        say({ t: "haptic", r: renderHaptic(route.haptic, pattern, level, route.gain) });
    },
    mic: (bytes) => {
      idleTicks = 0;
      if (!listening) {
        listening = true;
        say({ t: "listen", on: true });
      }
      return mic.take(bytes);
    },
  });
  let route: PhoneRoute = { kind: "speaker", name: null, ip: null, haptic: null, gain: 1 };
  let link = linkOf(route);
  /** Near its Tessel it lends that Tessel its ears; anywhere else it is a vessel of its own. */
  const relink = Effect.gen(function* () {
    if (input.r1 !== null) yield* input.changed(link, true);
    vessel.set(!link.near);
  });
  yield* relink;
  const read = Effect.forever(
    Effect.gen(function* () {
      for (const frame of yield* reader.pull) {
        if (typeof frame !== "string") {
          if (vessel.bound()) vessel.mic(frame);
          else if (listening) mic.push(frame);
          continue;
        }
        const next = parsePhoneText(frame);
        if (next === null) continue;
        if (next === "talk") {
          if (vessel.bound()) {
            yield* input.vesselTalk(vesselId, link);
            vessel.talk();
          } else yield* input.talk(link);
          continue;
        }
        if ("call" in next) {
          vessel.callOp(next.call);
          continue;
        }
        if ("tail" in next) {
          vessel.moment(next);
          continue;
        }
        route = next;
        link = linkOf(route);
        yield* relink;
      }
    }),
  );
  let checks = 0;
  const quiet = Effect.forever(
    Effect.gen(function* () {
      yield* Effect.sleep(500);
      // The R1 may reconnect from elsewhere; every 10 s whether the phone is still on its network.
      if (++checks % 20 === 0 && linkOf(route).near !== link.near) {
        link = linkOf(route);
        yield* relink;
      }
      if (listening && ++idleTicks * 500 > LISTEN_IDLE_MS) {
        listening = false;
        if (!vessel.listening()) say({ t: "listen", on: false });
      }
    }),
  );
  const write = Effect.forever(Effect.flatMap(Queue.take(out), (m) => writer.write(m)));
  yield* Effect.raceFirst(read, Effect.raceFirst(write, quiet)).pipe(
    Effect.ignore,
    Effect.ensuring(
      Effect.suspend(() => {
        vessel.set(false);
        return input.r1 === null ? Effect.void : input.changed(link, false);
      }),
    ),
  );
  yield* writer.write(new Socket.CloseEvent(1000)).pipe(Effect.ignore);
});

/** The phone's own id from its query, kept to what a device id may be. */
export const phoneIdOf = (raw: string | null) =>
  Option.fromNullishOr(raw).pipe(Option.filter((s) => /^[\w.-]{1,80}$/.test(s)));
