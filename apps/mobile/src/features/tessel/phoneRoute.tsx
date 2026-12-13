/**
 * The phone route: this phone plays her replies on its headphones (AirPods too) and lends its mic, near a Tessel chosen
 * in Tessels (apps/server/src/home/PhoneLink.ts); its headset's button starts a talk, her buzz plays on its motor.
 * Away from that Tessel, or with "Reach her on this phone", it is a vessel of its own on her environment's hub.
 */
import { resolveDeviceHubAccess } from "@t3tools/client-runtime/state/deviceHubAccess";
import type { EnvironmentId } from "@t3tools/contracts";
import type { HapticRendering } from "@t3tools/tessaya-shared/haptics";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import * as Device from "expo-device";
import { File, Paths } from "expo-file-system";
import * as Network from "expo-network";
import { useAtomValue } from "@effect/atom-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AppState, Vibration } from "react-native";

import { Haptics } from "../../../modules/t3-haptics";
import { PhoneAudio, type PhoneAudioRoute } from "../../../modules/t3-phone-audio";
import { connectionAtomRuntime } from "../../connection/runtime";
import { holdPhoneAudio } from "../../lib/phoneAudioHold";
import { useServerConfigs } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { environmentSession } from "../../state/session";
import { tessayaEnvironmentIdAtom } from "../../state/tessayaHousehold";
import { useIsSleeve } from "../tessaya/sleeve/useSleeve";
import type { WakeChoices } from "@t3tools/tessaya-shared/wakeWords";
import { herVoice } from "../tessaya/talk/herVoice";
import { loadSleeveWake, type SleeveWake } from "./sleeveWake";

export interface PhoneRouteChoice {
  readonly environmentId: EnvironmentId;
  readonly deviceId: string;
}

const file = () => new File(Paths.document, "tessel-phone-route.json");
const read = (): PhoneRouteChoice | null => {
  try {
    const v = JSON.parse(file().textSync()) as Partial<PhoneRouteChoice> | null;
    return typeof v?.environmentId === "string" && typeof v.deviceId === "string"
      ? { environmentId: v.environmentId as EnvironmentId, deviceId: v.deviceId }
      : null;
  } catch {
    return null;
  }
};
let choice: PhoneRouteChoice | null | undefined;
const listeners = new Set<() => void>();
const current = () => (choice === undefined ? (choice = read()) : choice);

export const setPhoneRoute = (next: PhoneRouteChoice | null) => {
  choice = next;
  try {
    file().write(JSON.stringify(next));
  } catch {
    // Kept for this run only; it is asked again after a restart.
  }
  for (const l of listeners) l();
};

export const usePhoneRoute = () =>
  useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), current);

/** Only on a store build with the native module; older builds show no switch. */
export const phoneRouteAvailable = PhoneAudio !== null;

const accessAtom = Atom.family((environmentId: EnvironmentId) =>
  // Tickets are single use: each attempt is its own family member.
  Atom.family((_attempt: number) =>
    connectionAtomRuntime
      .atom((get) => {
        const prepared = Option.getOrNull(
          get(environmentSession.preparedConnectionValueAtom(environmentId)),
        );
        return prepared === null
          ? Effect.never
          : resolveDeviceHubAccess({ prepared, hubBasePath: "/api/tessel/phone" });
      })
      .pipe(Atom.withLabel(`mobile-tessel-phone-access:${environmentId}`)),
  ),
);

/** Headphones (it may take private replies) when the phone plays on a headset; its own speaker otherwise. */
const kindOf = (r: PhoneAudioRoute) =>
  r.output.startsWith("bluetooth") || r.output === "wired" ? "headphones" : "speaker";

/** The same install id the phone registers with in Tessels. */
const installId =
  `${Device.modelName ?? ""}${Device.deviceName ?? ""}`.replace(/[^\w.-]/g, "").slice(0, 60) ||
  "phone";
const phoneName = Device.deviceName ?? Device.modelName ?? "Phone";

/** The server's words only; anything else is ignored. */
const parse = (
  text: string,
): {
  t?: string;
  on?: boolean;
  r?: HapticRendering;
  ev?: string;
  call?: string;
  from?: string;
  mood?: string;
  gesture?: string;
} => {
  try {
    return JSON.parse(text) as { t?: string };
  } catch {
    return {};
  }
};

const decode = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

/** Whether the phone's link to her is open now, for Talk to show; false on builds without the native module. */
let linked = false;
const linkListeners = new Set<() => void>();
const setLinked = (next: boolean) => {
  if (next === linked) return;
  linked = next;
  for (const l of linkListeners) l();
};
// a message up this phone's own route; null while no link is open
let sendNow: ((m: object) => void) | null = null;
/** Starts a hands-free talk on this phone's route (her room loop opens the mic); false when no link is open. */
export const phoneTalk = (): boolean => phoneSend({ t: "talk" });
/** A moment of her phone body for her nervous system (PhoneLink `motion` / `placement`); false when no link is open. */
export const phoneSend = (m: object): boolean => {
  if (sendNow === null) return false;
  sendNow(m);
  return true;
};

/**
 * A call on this phone as a leg of the home's call bridge (PhoneLink's call contract). `live` is drawn by PhoneCallBar,
 * and only its drawn live bar opens the mic for the call (COMMS-DESIGN §5.4).
 */
export interface PhoneCall {
  readonly id: string;
  readonly from: string | null;
  readonly state: "ringing" | "live";
  /** Who holds the floor (their button held), shown on the bar; null: nobody. */
  readonly talking?: string | null;
}
let call: PhoneCall | null = null;
/** The live bar is on screen: the mic is the call's. */
let callMicOn = false;
let onCallMic: (() => void) | null = null;
const callListeners = new Set<() => void>();
const setCall = (next: PhoneCall | null) => {
  if (next?.state !== "live") callMicOn = false;
  // It rings until answered, declined or ended, as a Tessel knocks.
  if (next?.state === "ringing" && call?.state !== "ringing")
    Vibration.vibrate([0, 500, 700], true);
  if (next?.state !== "ringing") Vibration.cancel();
  call = next;
  onCallMic?.();
  for (const l of callListeners) l();
};
export const usePhoneCall = () =>
  useSyncExternalStore(
    (l) => (callListeners.add(l), () => void callListeners.delete(l)),
    () => call,
  );
/** His answer on the call screen; the call goes live once its bar is drawn. */
export const answerPhoneCall = () => {
  if (call?.state !== "ringing" || !phoneSend({ t: "call", op: "answer" })) return;
  setCall({ ...call, state: "live" });
};
/** Declines a ring, or hangs up a live call. */
export const endPhoneCall = () => {
  if (call === null) return;
  phoneSend({ t: "call", op: call.state === "ringing" ? "decline" : "hangup" });
  setCall(null);
};
/** The live bar was laid out on screen: only now does the mic open for the call, and the bridge hear it. */
export const phoneCallShown = () => {
  if (call?.state !== "live" || callMicOn) return;
  callMicOn = true;
  onCallMic?.();
  phoneSend({ t: "call", op: "live" });
};

export const usePhoneVesselReady = () =>
  useSyncExternalStore(
    (l) => (linkListeners.add(l), () => void linkListeners.delete(l)),
    () => linked,
  );

/** The choice's `device` for no Tessel: the server makes the phone a vessel of its own. */
export const PHONE_VESSEL_DEVICE = "phone";

/**
 * "Reach her on this phone": her environment's `tessayaPhoneVessel` setting, so he can say it too. With no Tessel chosen
 * the phone holds her route as its own vessel, following her one environment (failing over with it).
 */
export const usePhoneVessel = (): boolean => {
  const environmentId = useAtomValue(tessayaEnvironmentIdAtom);
  const configs = useServerConfigs();
  return environmentId !== null && configs.get(environmentId)?.settings.tessayaPhoneVessel === true;
};

/** Holds the link while a Tessel or this phone itself is chosen; mounted once at the app root. */
export function PhoneRouteHost() {
  const chosen = usePhoneRoute();
  const environmentId = useAtomValue(tessayaEnvironmentIdAtom);
  // a Sleeve is her body: it holds her voice route the way a Tessel does, without the setting, once its audio
  // module puts her on the loudspeaker with no headset (an older build plays her in the earpiece)
  const asked = usePhoneVessel();
  const sleeve = useIsSleeve() && PhoneAudio?.speakerDefault === true;
  const vessel = asked || sleeve;
  const configs = useServerConfigs();
  const choices: WakeChoices =
    (environmentId === null ? undefined : configs.get(environmentId)?.settings.tessayaWakeWords) ??
    {};
  if (PhoneAudio === null) return null;
  // Opt-in: an audio session takes the headset's button from his music, so it is held only when he asked.
  const c =
    chosen !== null && chosen.deviceId !== PHONE_VESSEL_DEVICE
      ? chosen
      : vessel && environmentId !== null
        ? { environmentId, deviceId: PHONE_VESSEL_DEVICE }
        : null;
  // Keyed: another environment or Tessel is a fresh link with fresh tickets.
  return c === null ? null : (
    <PhoneRouteLink
      key={`${c.environmentId}/${c.deviceId}`}
      choice={c}
      // shortcut: a changed wake choice reopens the link (a talk in flight drops); fine while choices change rarely
      wake={sleeve ? JSON.stringify(choices) : null}
    />
  );
}

function PhoneRouteLink({
  choice: c,
  wake,
}: {
  readonly choice: PhoneRouteChoice;
  /**
   * His wake-word choices (JSON, so a changed choice reloads the words) when this Sleeve listens for them while on
   * screen (iOS gives no mic once locked); null when it does not listen.
   */
  readonly wake: string | null;
}) {
  const [attempt, setAttempt] = useState(0);
  /** Tries refused in a row since the link last opened. */
  const refused = useRef(0);
  const access = useEnvironmentQuery(accessAtom(c.environmentId)(attempt)).data;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds a WebSocket and the phone's audio session
  useEffect(() => {
    const audio = PhoneAudio;
    if (access == null || audio === null) return;
    const release = holdPhoneAudio();
    const query = new URLSearchParams({
      ...access.query,
      device: c.deviceId,
      phone: installId,
      name: phoneName,
    });
    const ws = new WebSocket(`${access.wsBase}?${query.toString()}`);
    ws.binaryType = "arraybuffer";
    let retry: ReturnType<typeof setTimeout> | null = null;
    let started = false;
    let closed = false;
    // her room loop asked for the mic (a talk is open): frames go to her, not to the wake word
    let listening = false;
    let sleeveWake: SleeveWake | null = null;
    let wakeOn = false;
    const syncMic = () => {
      if (started) void audio.setMic(listening || wakeOn || callMicOn).catch(() => undefined);
    };
    onCallMic = syncMic;
    const appSub = AppState.addEventListener("change", (state) => {
      wakeOn = sleeveWake !== null && state === "active";
      sleeveWake?.reset();
      syncMic();
    });
    // a model that fails to load leaves the tap and the headset button as the way in
    if (wake !== null)
      void loadSleeveWake(JSON.parse(wake) as WakeChoices)
        .then((w) => {
          if (closed) return;
          sleeveWake = w;
          wakeOn = AppState.currentState === "active";
          syncMic();
        })
        .catch(() => undefined);
    const sendRoute = (r: PhoneAudioRoute) =>
      void Network.getIpAddressAsync()
        .catch(() => null)
        .then((ip) => {
          if (ws.readyState === WebSocket.OPEN)
            ws.send(
              JSON.stringify({
                t: "route",
                kind: kindOf(r),
                name: r.name,
                ip,
                haptic: Haptics?.hardware() ?? null,
              }),
            );
        });
    const subs = [
      audio.addListener("onRoute", sendRoute),
      audio.addListener("onMic", (e) => {
        const pcm = decode(e.pcm);
        if (ws.readyState !== WebSocket.OPEN) return;
        if (listening || callMicOn || !wakeOn) ws.send(pcm.buffer);
        else if (sleeveWake?.heard(new Int16Array(pcm.buffer)) === true)
          ws.send(JSON.stringify({ t: "talk" }));
      }),
      audio.addListener("onButton", () => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: "talk" }));
      }),
    ];
    ws.onopen = () => {
      setLinked(true);
      sendNow = (m) => ws.send(JSON.stringify(m));
      refused.current = 0;
      void audio
        .start()
        .then((r) => {
          started = true;
          syncMic();
          sendRoute(r);
        })
        .catch(() => ws.close());
    };
    ws.onmessage = (e) => {
      if (typeof e.data !== "string") {
        const pcm = new Uint8Array(e.data as ArrayBuffer);
        // her voice moves her mouth; a call's other end does not
        if (call === null) herVoice.played(pcm);
        return audio.play(pcm);
      }
      const m = parse(e.data);
      if (m.t === "listen") {
        listening = m.on === true;
        if (!listening) sleeveWake?.reset();
        syncMic();
        herVoice.listening(listening);
      }
      // She was interrupted: what the player still holds goes now.
      else if (m.t === "flush") {
        audio.flush();
        herVoice.flushed();
      } else if (m.t === "face" && typeof m.mood === "string") herVoice.face({ mood: m.mood });
      else if (m.t === "face" && typeof m.gesture === "string")
        herVoice.face({ gesture: m.gesture });
      else if (m.t === "haptic" && m.r !== undefined) Haptics?.play(m.r);
      else if (m.t === "call" && typeof m.call === "string") {
        if (m.ev === "ring") setCall({ id: m.call, from: m.from ?? null, state: "ringing" });
        // a drop-in or his own call answered: live at once, its bar drawn before the mic opens
        else if (m.ev === "start") setCall({ id: m.call, from: call?.from ?? null, state: "live" });
        else if (m.ev === "end" && call?.id === m.call) setCall(null);
        else if (m.ev === "floor" && call?.id === m.call)
          setCall({ ...call, talking: m.from === "" ? null : (m.from ?? null) });
      }
    };
    // A dropped link comes back with a fresh ticket; the server routes to her speaker meanwhile.
    // A server that cannot serve it (no room loop yet) refuses each try: waits grow to a minute.
    ws.onclose = () => {
      setLinked(false);
      sendNow = null;
      // the server ended the leg with the link
      setCall(null);
      const wait = Math.min(60_000, 3_000 * 2 ** refused.current++);
      retry = setTimeout(() => setAttempt((n) => n + 1), wait);
    };
    return () => {
      ws.onclose = null;
      appSub.remove();
      closed = true;
      onCallMic = null;
      setCall(null);
      sleeveWake = null;
      wakeOn = false;
      setLinked(false);
      sendNow = null;
      if (retry !== null) clearTimeout(retry);
      for (const s of subs) s.remove();
      ws.close();
      void audio.stop();
      release();
    };
  }, [access, c.deviceId, wake]);
  return null;
}
