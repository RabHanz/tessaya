/**
 * Tessaya's hardware devices (the Agora R1 first), one method whose `kind` sets the scope like `baton.home.call`:
 * `read` looks; `act` drives harmless controls (eyes, LED, mute, transport, NFC tags); `owner` is the camera and
 * reboot, on the approval scope, so an agent's ask for one becomes a card on his phone instead.
 */
import * as Schema from "effect/Schema";

import { EnrolCard } from "./enrolCard.ts";

export const BATON_DEVICES_WS_METHODS = { call: "baton.devices.call" } as const;
/** `vessel` is a device on a client connection reporting itself (desktop, phone); never an agent's. */
export const BATON_DEVICES_CALL_KINDS = ["read", "act", "owner", "vessel"] as const;

/** `items` and `read` are the registry's: every device's items, and their values. */
export const BATON_DEVICES_READ_OPS = [
  "list",
  "items",
  "read",
  "reach",
  "updates",
  "voice",
  "bodies",
] as const;
export const BATON_DEVICES_ACT_OPS = [
  "eye",
  "led",
  "vibrate",
  "say",
  "mute",
  "earcons",
  "eyeStyle",
  "talkOver",
  "volume",
  "keyBind",
  "display",
  "transport",
  "transportConfirm",
  "transportRevert",
  "enrol",
  "diag",
  "nfcAssign",
  "nfcRemove",
  "forget",
  "speaker",
  // Its saved Wi-Fi networks in his order (DEVICE_WIFI_ACTIONS); each change is an owner one, as its manifest says.
  "wifi",
  "set",
  "watch",
  "bodyEdit",
] as const;
export const BATON_DEVICES_OWNER_OPS = [
  "reboot",
  "camera",
  "cameraView",
  "cameraClear",
  // "Away from home" on or off (R1Reach): an agent's ask goes to his phone, as the camera's does.
  "away",
  // Pairing (R1Pairing): claim a new R1 by the code on its eye; a new device key over the live link.
  "claim",
  "rotate",
  // The R1 hub's bus login, for a room loop or a watching server on another machine.
  "busLogin",
  // The R1's on-device wake model: off, shadow (it reports, the loop decides) or gate; and unloading its pack.
  "kwsMode",
  "kwsClear",
  // Bodies (VesselBodies): sign a new body tag (or re-sign a body onto a new tag), and the host its links name.
  "bodyMint",
  "bodyLinks",
  // Device utility (DEVICE-UTILITY.md): a signed release over the air; keep a version or resume automatic updates;
  // Developer's raw `cmd/<path>` and its log (Settings only).
  "update",
  "updateHold",
  // Which of his servers' hubs a device tries, first choice first (DeviceHub); Settings only.
  "hubs",
  "raw",
  "tail",
] as const;
export const BATON_DEVICES_VESSEL_OPS = ["publish"] as const;

/** The nine moods the R1's eye clips cover. */
export const R1_MOODS = [
  "neutral",
  "happy",
  "sad",
  "angry",
  "curious",
  "love",
  "sleepy",
  "surprise",
  "thinking",
] as const;
export type R1Mood = (typeof R1_MOODS)[number];

/** The firmware maps any colour onto three LED states. */
export const R1_LEDS = ["green", "red", "standby"] as const;

/** in-house is Tessaya's room loop; agora is Agora's cloud (its account is inactive, so it is a trial with a revert). */
export const DEVICE_TRANSPORTS = ["inhouse", "agora"] as const;
export type DeviceTransport = (typeof DEVICE_TRANSPORTS)[number];

/** What a tapped NFC tag does. `scene` runs a Home Assistant scene through the home door's own risk check. */
export const DeviceTagAction = Schema.Union([
  Schema.Struct({ kind: Schema.Literals(["mute", "unmute"]) }),
  Schema.Struct({ kind: Schema.Literal("mood"), mood: Schema.Literals(R1_MOODS) }),
  Schema.Struct({
    kind: Schema.Literal("scene"),
    entityId: Schema.String.check(Schema.isMaxLength(200)),
  }),
]);
export type DeviceTagAction = typeof DeviceTagAction.Type;

/** What the firmware itself can do on a press it lets be rebound (`cmd/key/bind`). */
export const R1_DEVICE_DOS = ["none", "talk", "mute", "vol_up", "vol_down", "sleep"] as const;
export type R1DeviceDo = (typeof R1_DEVICE_DOS)[number];

/**
 * Every press, as `<key>.<press>` on `event/key` (S1-S3 since 3.32; triple, a bindable tap and the headphones' keys since
 * smp-0.3.108; head is the touch pads' `event/touch`): fixed by the firmware (shown read-only), rebindable on the device,
 * or Tessaya's alone (the firmware does nothing with it). A Tessaya action runs only where the device does nothing, so
 * it reports `did:"none"`. play, next and prev are his Bluetooth headphones' or speaker's buttons (AVRCP).
 */
const KEY_SLOT_SPECS = {
  "s1.tap": "device",
  "s1.double": "device",
  "s1.triple": "device",
  "s1.hold": "tessaya",
  "s1.long": "device",
  "s2.tap": { fixed: "Talk: start or stop" },
  "s2.double": "device",
  "s2.triple": "device",
  "s2.hold": { fixed: "Push to talk" },
  "s2.long": { fixed: "Wake" },
  "s3.tap": "device",
  "s3.double": "device",
  "s3.triple": "device",
  "s3.hold": "tessaya",
  "s3.long": "device",
  "head.tap": { fixed: "Stop her while she speaks" },
  "head.long": "tessaya",
  "play.tap": "device",
  "next.tap": "device",
  "prev.tap": "device",
} as const satisfies Record<string, { readonly fixed: string } | "device" | "tessaya">;
export type R1KeySlot = keyof typeof KEY_SLOT_SPECS;
export const R1_KEY_SLOTS: Readonly<
  Record<R1KeySlot, { readonly fixed: string } | "device" | "tessaya">
> = KEY_SLOT_SPECS;
/** Slots only firmware with the smp-0.3.108 press grammar (its `state/key/bind` has `triple`) knows. */
export const R1_KEY_SLOTS_V2: ReadonlySet<R1KeySlot> = new Set([
  "s1.tap",
  "s1.triple",
  "s2.triple",
  "s3.tap",
  "s3.triple",
  "play.tap",
  "next.tap",
  "prev.tap",
]);
/** The firmware's own bindings until it acks a change on `state/key/bind`. */
export const R1_DEVICE_DEFAULTS: Readonly<Partial<Record<R1KeySlot, R1DeviceDo>>> = {
  "s1.tap": "vol_up",
  "s1.double": "none",
  "s1.triple": "none",
  "s1.long": "mute",
  "s2.double": "none",
  "s2.triple": "none",
  "s3.tap": "vol_down",
  "s3.double": "none",
  "s3.triple": "none",
  "s3.long": "sleep",
  "play.tap": "talk",
  "next.tap": "none",
  "prev.tap": "none",
};

/** What a free press does: the device's own action, or one of Tessaya's, which the server runs. */
export const R1KeyBinding = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("device"), do: Schema.Literals(R1_DEVICE_DOS) }),
  /** No name: the next persona. Announced in the new persona's voice. */
  Schema.Struct({
    kind: Schema.Literal("persona"),
    name: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(40))),
  }),
  Schema.Struct({ kind: Schema.Literal("whatsNext") }),
  /** A lamp toggles, a scene or script runs; through the home door's own risk check. */
  Schema.Struct({
    kind: Schema.Literal("home"),
    entityId: Schema.String.check(Schema.isMaxLength(200)),
  }),
  Schema.Struct({ kind: Schema.Literal("mute") }),
  Schema.Struct({
    kind: Schema.Literal("thread"),
    threadId: Schema.String.check(Schema.isMaxLength(100)),
    title: Schema.String.check(Schema.isMaxLength(120)),
    do: Schema.Literals(["continue", "stop"]),
  }),
  /** Said to her as if he had said it. */
  Schema.Struct({
    kind: Schema.Literal("prompt"),
    text: Schema.String.check(Schema.isMaxLength(400)),
  }),
]);
export type R1KeyBinding = typeof R1KeyBinding.Type;

/** The screen's rotation: the accelerometer's (auto), pinned upright or upside down, or "the way it stands now is upright". */
/** The look of the Tessel's eyes (firmware `cmd/eye/style`, smp-0.3.142): Alive looks around and breathes; Glass lights the iris with the mood. */
export const R1_EYE_STYLES = ["alive", "glass", "classic"] as const;
export type R1EyeStyle = (typeof R1_EYE_STYLES)[number];
export const R1_EYE_STYLE_DEFAULT: R1EyeStyle = "alive";

export const DEVICE_DISPLAY_SETS = ["auto", "normal", "flipped", "calibrate"] as const;
export type DeviceDisplaySet = (typeof DEVICE_DISPLAY_SETS)[number];

export const DeviceTag = Schema.Struct({
  uid: Schema.String,
  label: Schema.String,
  action: DeviceTagAction,
});
export type DeviceTag = typeof DeviceTag.Type;

/** What the speaker op asks the firmware to do. `route` puts one output first; `order` sets the whole order. */
export const DEVICE_SPEAKER_ACTIONS = [
  "scan",
  "pair",
  "connect",
  "disconnect",
  "forget",
  "route",
  "order",
  "classes",
  "inputs",
] as const;
export type DeviceSpeakerAction = (typeof DEVICE_SPEAKER_ACTIONS)[number];
/** auto: the Bluetooth speaker while it streams, else the R1's own speaker. */
export const DEVICE_SPEAKER_OUTPUTS = ["auto", "bt", "onboard"] as const;
export type DeviceSpeakerOutput = (typeof DEVICE_SPEAKER_OUTPUTS)[number];

/** An external Bluetooth speaker (the R1 as an A2DP source). */
/** What a Bluetooth audio device is: the firmware's word, else its Class of Device, else its name (btNames `kindOf`). */
export const BT_KINDS = ["headphones", "headset", "speaker", "car", "receiver", "other"] as const;
export type BtKind = (typeof BT_KINDS)[number];

/** Her own speaker's id in the output order; every other entry is a Bluetooth address. */
export const OWN_SPEAKER = "speaker";
/**
 * What a reply carries: private (owner-only replies an internal build may add), personal (his own data), normal, and
 * alerts (what she says unasked). Each output plays only the classes it is tagged with.
 */
export const OUTPUT_CLASSES = ["private", "personal", "normal", "alerts"] as const;
export type OutputClass = (typeof OUTPUT_CLASSES)[number];
/** playing: replies go there now; ready: it could take the next reply; paired: not connected; stalled: skipped a while. */
export const DEVICE_OUTPUT_STATES = ["playing", "ready", "paired", "stalled"] as const;
export const DeviceOutputEntry = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: Schema.optionalKey(Schema.Literals(BT_KINDS)),
  state: Schema.Literals(DEVICE_OUTPUT_STATES),
  /** What it may play; a private reply plays only on an output tagged private, and never anywhere else. */
  classes: Schema.optionalKey(Schema.Array(Schema.Literals(OUTPUT_CLASSES))),
  /** The level private replies play at here (0-100), when lower than the usual: a whisper. */
  privateCap: Schema.optionalKey(Schema.Number),
});
export type DeviceOutputEntry = typeof DeviceOutputEntry.Type;

/**
 * Her own mic's id in the input order; a Bluetooth address is that headset's mic. `phone:<deviceId>` is his phone's
 * app holding the phone route (in both orders, while it is on her network); `laptop:<deviceId>` is reserved.
 */
export const OWN_MIC = "mic";
/** listening: a conversation is heard there now; ready: it could be; paired: its headset link (HFP) is down. */
export const DEVICE_INPUT_STATES = ["listening", "ready", "paired"] as const;
export const DeviceInputEntry = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: Schema.optionalKey(Schema.Literals(BT_KINDS)),
  state: Schema.Literals(DEVICE_INPUT_STATES),
});
export type DeviceInputEntry = typeof DeviceInputEntry.Type;

export const DeviceSpeaker = Schema.Struct({
  state: Schema.Literals([
    "off",
    "idle",
    "scanning",
    "connecting",
    "connected",
    "streaming",
    "failed",
  ]),
  /** The saved speaker, kept across reboots until forgotten. */
  saved: Schema.NullOr(
    Schema.Struct({
      mac: Schema.String,
      name: Schema.String,
      cod: Schema.optionalKey(Schema.Number),
      kind: Schema.optionalKey(Schema.Literals(BT_KINDS)),
    }),
  ),
  /** The route he chose (firmware 0.3.52 `wanted`; before it, where replies played). */
  output: Schema.Literals(DEVICE_SPEAKER_OUTPUTS),
  /** Where replies play right now (0.3.52 `out`): onboard while the chosen device is not connected. */
  playing: Schema.optionalKey(Schema.Literals(DEVICE_SPEAKER_OUTPUTS)),
  found: Schema.Array(
    Schema.Struct({
      mac: Schema.String,
      name: Schema.String,
      rssi: Schema.NullOr(Schema.Number),
      audio: Schema.Boolean,
      /** Its Bluetooth Class of Device, when the firmware reports it. */
      cod: Schema.optionalKey(Schema.Number),
      kind: Schema.optionalKey(Schema.Literals(BT_KINDS)),
    }),
  ),
  scannedAt: Schema.NullOr(Schema.String),
  /** His output order, first choice first: her own speaker and every pairing; replies play on the first ready one. */
  outputs: Schema.optionalKey(Schema.Array(DeviceOutputEntry)),
  /** His input order on firmware that reports a headset link: her own mic and every pairing; the first that hears now. */
  inputs: Schema.optionalKey(Schema.Array(DeviceInputEntry)),
});
export type DeviceSpeaker = typeof DeviceSpeaker.Type;

/** A saved Wi-Fi network as the device reports it (`state/net/saved`): never its password. */
export const DeviceWifiNetwork = Schema.Struct({
  ssid: Schema.String,
  /** 1 is the first choice, and only one network has it; a hotspot not at 1 is the last resort. */
  priority: Schema.Number,
  hotspot: Schema.Boolean,
  /** Its last join failed on the password: it waits for a new one. */
  badPass: Schema.Boolean,
  /** The network it is on now. */
  current: Schema.Boolean,
});
export type DeviceWifiNetwork = typeof DeviceWifiNetwork.Type;
/**
 * The `wifi` op: `first` (`ssid`, his words matched to a saved name), `order` (first choice first), `forget` (never
 * the last), `add` (`ssid`, `password`, `hotspot`, `backup`: save without switching; Settings only, a password is
 * never spoken), `line` (its setup network's name, one of DEVICE_LINES). The device keeps the list.
 */
export const DEVICE_WIFI_ACTIONS = ["first", "order", "forget", "add", "line"] as const;
export type DeviceWifiAction = (typeof DEVICE_WIFI_ACTIONS)[number];

/**
 * One of his servers' hubs, in a device's order: it connects to the first that answers and moves back to the first
 * when that one returns. The hub it is connected to is the one that answers it (`current`).
 */
export const DeviceHub = Schema.Struct({
  /** The server's environment id. */
  id: Schema.String,
  label: Schema.String,
  /** Its hub addresses, as the device is given them. */
  urls: Schema.Array(Schema.String),
  current: Schema.Boolean,
});
export type DeviceHub = typeof DeviceHub.Type;

export const DeviceStage = Schema.Struct({
  name: Schema.String,
  lastMs: Schema.NullOr(Schema.Number),
  p50Ms: Schema.NullOr(Schema.Number),
  samples: Schema.Number,
});
export type DeviceStage = typeof DeviceStage.Type;

export const DeviceLogLine = Schema.Struct({
  at: Schema.String,
  topic: Schema.String,
  text: Schema.String,
});

export const DeviceView = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: Schema.Literal("agora-r1"),
  /** The one set up in Settings → Home (its key and broker); others were only heard on the broker. */
  configured: Schema.Boolean,
  online: Schema.NullOr(Schema.Boolean),
  lastSeenAt: Schema.NullOr(Schema.String),
  batteryPct: Schema.NullOr(Schema.Number),
  charging: Schema.NullOr(Schema.Boolean),
  rssi: Schema.NullOr(Schema.Number),
  signal: Schema.NullOr(Schema.String),
  firmware: Schema.NullOr(Schema.String),
  /** standalone (no server) is not built yet; every R1 is a satellite today. */
  mode: Schema.Literals(["satellite", "standalone"]),
  mood: Schema.NullOr(Schema.String),
  muted: Schema.Boolean,
  /** Her listening and closing sounds on this R1 (the room loop's cues). */
  earcons: Schema.Boolean,
  /** The look of its eyes, his choice per device; Alive until he picks another. */
  eyeStyle: Schema.optionalKey(Schema.Literals(R1_EYE_STYLES)),
  /** Any household voice cuts her off on this R1 (open); off, only her name or a stop phrase does (keyword). */
  talkOver: Schema.optionalKey(Schema.Boolean),
  /** How loud she speaks, 0-100, as the R1 reports it; null on firmware without a volume command. */
  volume: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  /** What each press that is not fixed does now (see R1_KEY_SLOTS). */
  keys: Schema.Record(Schema.String, R1KeyBinding),
  /** From the R1's `state/display` (firmware 3.32): how the screen is turned now, and why the last change was refused. */
  display: Schema.Struct({
    rotate: Schema.NullOr(Schema.Number),
    mode: Schema.NullOr(Schema.Literals(["auto", "0", "180"])),
    note: Schema.NullOr(Schema.String),
  }),
  /** Set when the R1 refused the last button change. */
  keyNote: Schema.NullOr(Schema.String),
  transport: Schema.Literals(DEVICE_TRANSPORTS),
  /** While a transport trial runs: when it reverts to in-house, muted, unless confirmed. */
  revertAt: Schema.NullOr(Schema.String),
  enrolling: Schema.Boolean,
  /** The guided read while he enrols on it, and its summary until he closes it. */
  enrol: Schema.NullOr(EnrolCard),
  ota: Schema.NullOr(Schema.Struct({ phase: Schema.String, line: Schema.String })),
  camera: Schema.Struct({
    /** Until when the server takes a picture from it; the privacy light in every client. */
    armedUntil: Schema.NullOr(Schema.String),
    shotAt: Schema.NullOr(Schema.String),
    line: Schema.NullOr(Schema.String),
  }),
  lastTag: Schema.NullOr(Schema.Struct({ uid: Schema.String, at: Schema.String })),
  /** null until the firmware announces it can drive a Bluetooth speaker (state/caps); clients hide the controls. */
  speaker: Schema.NullOr(DeviceSpeaker),
  /** Its saved Wi-Fi networks, first choice first; absent until the firmware reports them (0.3.147). */
  wifi: Schema.optionalKey(Schema.Array(DeviceWifiNetwork)),
  /** His servers' hubs it tries, first choice first; absent when this server has no others. */
  hubs: Schema.optionalKey(Schema.Array(DeviceHub)),
  stages: Schema.Array(DeviceStage),
  log: Schema.Array(DeviceLogLine),
});
export type DeviceView = typeof DeviceView.Type;

/**
 * The device registry (R1-P13): every vessel describes itself with a manifest of items, and its values travel apart
 * as `{itemId, value, at}`. Manifests are data from a device, never instructions; labels reach a model quoted.
 */
export const DEVICE_ITEM_TYPES = ["number", "bool", "enum", "string", "action", "event"] as const;
/** free runs at once; confirm needs his yes; owner needs his verified voice or a phone card; never is Settings only. */
export const DEVICE_SAFETY = ["free", "confirm", "owner", "never"] as const;
export type DeviceSafety = (typeof DEVICE_SAFETY)[number];

const Short = (max: number) => Schema.String.check(Schema.isMaxLength(max));

export const DeviceItem = Schema.Struct({
  id: Short(80),
  label: Short(80),
  /** An unknown type is kept and shown read-only. */
  type: Short(20),
  unit: Schema.optionalKey(Short(16)),
  range: Schema.optionalKey(Schema.Tuple([Schema.Number, Schema.Number])),
  values: Schema.optionalKey(Schema.Array(Short(80))),
  /** Comma-separated: read, write, event. */
  access: Short(40),
  safety: Schema.Literals(DEVICE_SAFETY),
  report: Schema.optionalKey(Short(40)),
  group: Schema.optionalKey(Short(40)),
  description: Schema.optionalKey(Short(300)),
  /** Camera, microphone, biometrics, location: his consent and a visible live light before any use. */
  privacy: Schema.optionalKey(Schema.Boolean),
  /** How long a reading stays current once heard; older, it is said as last known, never as now. */
  maxAgeMs: Schema.optionalKey(Schema.Number.check(Schema.isGreaterThan(0))),
});
export type DeviceItem = typeof DeviceItem.Type;

export const DeviceManifest = Schema.Struct({
  deviceId: Short(60),
  kind: Short(30),
  name: Short(80),
  firmware: Schema.optionalKey(Short(60)),
  schema: Schema.Number,
  version: Schema.optionalKey(Short(60)),
  /** A pretend vessel (the suite, a replay, a bench): answered, never kept or shown. */
  test: Schema.optionalKey(Schema.Boolean),
  items: Schema.Array(DeviceItem).check(Schema.isMaxLength(200)),
});
export type DeviceManifest = typeof DeviceManifest.Type;

export const DeviceItemValue = Schema.Struct({
  itemId: Schema.String,
  value: Schema.Unknown,
  /** When the server heard it (ISO). */
  at: Schema.String,
});
export type DeviceItemValue = typeof DeviceItemValue.Type;

/** One device as the registry holds it: its manifest with the server's safety and privacy floor applied. */
export const RegisteredDevice = Schema.Struct({
  deviceId: Schema.String,
  kind: Schema.String,
  name: Schema.String,
  firmware: Schema.NullOr(Schema.String),
  /** How it reaches the server: the broker, or a client connection. */
  via: Schema.Literals(["mqtt", "client"]),
  online: Schema.Boolean,
  lastSeenAt: Schema.NullOr(Schema.String),
  version: Schema.NullOr(Schema.String),
  items: Schema.Array(DeviceItem),
  values: Schema.Array(DeviceItemValue),
  /** Not heard from in two weeks: shown as such, with a way to forget it. */
  stale: Schema.optionalKey(Schema.Boolean),
  /** Put to sleep on purpose (its own retained state/sleep): offline as asked, never a fault. */
  asleep: Schema.optionalKey(Schema.Boolean),
  /** The member a client vessel belongs to (their phone, their desktop). */
  member: Schema.optionalKey(Schema.String),
  /** Private items in use now (a camera, a microphone): every client shows a live light until then. */
  live: Schema.optionalKey(
    Schema.Array(Schema.Struct({ itemId: Schema.String, until: Schema.String })),
  ),
});
export type RegisteredDevice = typeof RegisteredDevice.Type;

/** A vessel on a client connection (desktop, phone) reports itself; the answer carries writes for it to apply. */
export const DevicePublish = Schema.Struct({
  deviceId: Short(60),
  manifest: Schema.optionalKey(DeviceManifest),
  values: Schema.optionalKey(
    Schema.Array(Schema.Struct({ itemId: Short(80), value: Schema.Unknown })).check(
      Schema.isMaxLength(200),
    ),
  ),
  /** Results of writes it applied since the last call. */
  acks: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ id: Short(60), ok: Schema.Boolean, error: Schema.optionalKey(Short(200)) }),
    ),
  ),
  /** Hold the answer open until a write arrives, at most 15 s. */
  waitMs: Schema.optionalKey(Schema.Number),
});
export type DevicePublish = typeof DevicePublish.Type;

export const DeviceWrite = Schema.Struct({
  id: Schema.String,
  itemId: Schema.String,
  value: Schema.Unknown,
});
export type DeviceWrite = typeof DeviceWrite.Type;

/** A condition on one item's value. `changes` and `event` fire on every change. */
export const DeviceRuleWhen = Schema.Struct({
  op: Schema.Literals(["<", ">", "==", "!=", "changes", "event"]),
  value: Schema.optionalKey(Schema.Union([Schema.Number, Schema.Boolean, Schema.String])),
});
export type DeviceRuleWhen = typeof DeviceRuleWhen.Type;

/** What a rule does when it fires: an existing act, through that act's own gate. */
export const DeviceRuleAction = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("device_set"),
    deviceId: Short(60),
    itemId: Short(80),
    value: Schema.optionalKey(
      Schema.Union([Schema.Number, Schema.Boolean, Schema.String, Schema.Null]),
    ),
  }),
  /** A Home Assistant service on one entity, through the house's own risk check. */
  Schema.Struct({
    kind: Schema.Literal("home"),
    domain: Short(40),
    service: Short(60),
    entityId: Short(200),
  }),
  /** A card on his phone, and a line in the Record. */
  Schema.Struct({ kind: Schema.Literal("notify"), text: Short(300) }),
  /** Said aloud on a device that speaks (the R1). */
  Schema.Struct({ kind: Schema.Literal("say"), deviceId: Short(60), text: Short(300) }),
  /** Rung now as his wake-up alarm is, on the Tessel nearest him, until he stops it; `say` replaces the wake-up words. */
  Schema.Struct({ kind: Schema.Literal("alarm"), say: Schema.NullOr(Short(300)) }),
]);
export type DeviceRuleAction = typeof DeviceRuleAction.Type;

/**
 * The changes in the house a rule waits on (M-114): the kinds the house reports that could mean it (person, presence,
 * motion, door, doorbell, lock, window, ..., and leaving or arriving, a member's home presence), one entity, or both;
 * null is any. `look`: judge it with a still from the
 * camera beside it.
 */
export const DeviceRuleHouse = Schema.Struct({
  kinds: Schema.NullOr(Schema.Array(Short(40)).check(Schema.isMaxLength(8))),
  entityId: Schema.NullOr(Short(200)),
  look: Schema.optionalKey(Schema.Boolean),
});
export type DeviceRuleHouse = typeof DeviceRuleHouse.Type;

/**
 * A rule on device state, or with `house` on a change in the house. With `when` it is checked in code; without, his
 * words (`intent`) are judged by the brain on each change it watches, and the brain picks the action when `then` is
 * absent.
 */
export const DeviceRule = Schema.Struct({
  name: Short(120),
  deviceId: Schema.NullOr(Short(60)),
  itemId: Schema.NullOr(Short(80)),
  when: Schema.NullOr(DeviceRuleWhen),
  intent: Schema.NullOr(Short(400)),
  then: Schema.NullOr(DeviceRuleAction),
  house: Schema.optionalKey(DeviceRuleHouse),
});
export type DeviceRule = typeof DeviceRule.Type;

/** device_watch: a rule, and how long it lives (as Home Assistant automations do). */
export const DeviceWatchInput = Schema.Struct({
  rule: DeviceRule,
  kind: Schema.optionalKey(Schema.Literals(["permanent", "temporary"])),
  expiresInMinutes: Schema.optionalKey(
    Schema.Number.check(Schema.isBetween({ minimum: 1, maximum: 525_600 })),
  ),
  once: Schema.optionalKey(Schema.Boolean),
  /** His words, kept for the Record and the Automations list. */
  request: Short(300),
});
export type DeviceWatchInput = typeof DeviceWatchInput.Type;

export const DevicesOverview = Schema.Struct({
  broker: Schema.Struct({
    state: Schema.Literals(["off", "connecting", "connected"]),
    host: Schema.NullOr(Schema.String),
  }),
  devices: Schema.Array(DeviceView),
  tags: Schema.Array(DeviceTag),
  /** Agents' camera and reboot asks waiting for his yes on the phone. */
  pending: Schema.Array(Schema.Struct({ id: Schema.String, line: Schema.String })),
  /** Every device the registry knows, drawn from its manifest. Absent from older servers. */
  registry: Schema.optionalKey(Schema.Array(RegisteredDevice)),
});
export type DevicesOverview = typeof DevicesOverview.Type;

export const TessayaDevicesCallInput = Schema.Struct({
  kind: Schema.Literals(BATON_DEVICES_CALL_KINDS),
  op: Schema.String.check(Schema.isMaxLength(40)),
  args: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
});
export type TessayaDevicesCallInput = typeof TessayaDevicesCallInput.Type;

/** ok with a value, or not ok with a sentence for a person. */
export const TessayaDevicesCallResult = Schema.Struct({
  ok: Schema.Boolean,
  error: Schema.optionalKey(Schema.String),
  value: Schema.optionalKey(Schema.Unknown),
  /** Not on this server's hub now: another of his servers may have it. */
  notLinked: Schema.optionalKey(Schema.Boolean),
});
export type TessayaDevicesCallResult = typeof TessayaDevicesCallResult.Type;

/**
 * The bodies a vessel can sit in (VesselBodies): a Dock, a plush, a phone stand. An NFC tag names one with a signed
 * link; what the body sets lives here, never on the tag.
 */
export const VESSEL_BODY_TYPES = [
  "dock",
  "perch",
  "plush",
  "clip",
  "car",
  "peek",
  "wall",
  "stand",
  "cradle",
  "other",
] as const;
export type VesselBodyType = (typeof VESSEL_BODY_TYPES)[number];

export const VesselBody = Schema.Struct({
  bodyId: Schema.String,
  name: Schema.String,
  type: Schema.Literals(VESSEL_BODY_TYPES),
  /** A room name or Home Assistant area; a vessel in this body is in this room. */
  room: Schema.NullOr(Schema.String),
  /** The tags signed for it; a re-tag adds one. */
  uids: Schema.Array(Schema.String),
  /** What it sets on a vessel in it, learned from his own changes there. */
  values: Schema.Record(Schema.String, Schema.Unknown),
  retired: Schema.Boolean,
  /** The phone model a fitted body was made for. */
  madeFor: Schema.NullOr(Schema.String),
});
export type VesselBody = typeof VesselBody.Type;

export const VesselBodiesView = Schema.Struct({
  bodies: Schema.Array(VesselBody),
  /** The host body tag links name; null until he sets one (Android and the R1 read any host, iPhone needs it). */
  linksHost: Schema.NullOr(Schema.String),
});
export type VesselBodiesView = typeof VesselBodiesView.Type;

/** A new or re-signed body tag: what the phone writes, and the password it locks the tag with. */
export const VesselBodyMint = Schema.Struct({
  bodyId: Schema.String,
  url: Schema.String,
  /** NTAG21x PWD (4 bytes) and PACK (2 bytes), hex; the same for the same tag every time, so a re-tag can unlock it. */
  password: Schema.String,
  pack: Schema.String,
});
export type VesselBodyMint = typeof VesselBodyMint.Type;
