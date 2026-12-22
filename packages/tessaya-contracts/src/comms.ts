/**
 * Comms over the wire (tessaya-ops research/COMMS-DESIGN.md): notes (messages, broadcasts, reactions), receipts, calls
 * with N legs, and drop-in consent. Every request is one `op` to the server's TessayaComms, from a vessel's tools, a
 * client's route or an agent's MCP tool; the server decides who may reach whom from the caller's member and role.
 */
import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "@t3tools/contracts";

import { R1_MOODS } from "./devices.ts";

/**
 * Who a note or call is for: `person:<memberId>`, `room:<room>`, `group:<role or list>` (`group:kids` is the child
 * role), `vessel:<deviceId>`, or `all`. A person is followed to wherever they are; a room or vessel stays put.
 */
export const CommsAddress = Schema.String.check(
  Schema.isPattern(/^(all|(person|room|group|vessel):[^\s:]{1,128})$/),
);
export type CommsAddress = typeof CommsAddress.Type;

export const COMMS_NOTE_KINDS = ["text", "voice", "announce", "reaction"] as const;
export const COMMS_URGENCIES = ["normal", "soon", "urgent"] as const;
/** queued → delivered → played → heard (played where that person was verified present) → read; replied on a reply. */
export const COMMS_RECEIPT_STATES = [
  "queued",
  "delivered",
  "played",
  "heard",
  "read",
  "replied",
] as const;
export const COMMS_CALL_MODES = ["knock", "dropin", "announce-live"] as const;
export const COMMS_CONSENTS = ["allow", "knock", "never"] as const;

/** The note's forms, made once at send time; each vessel shows what its manifest can (COMMS-DESIGN §3). */
export const CommsForms = Schema.Struct({
  glance: Schema.Struct({
    /** One emoji. */
    emoji: Schema.String.check(Schema.isMaxLength(16)),
    /** Four words or fewer. */
    words: Schema.String.check(Schema.isMaxLength(48)),
  }),
  /** What a speaker says aloud ("From Sara: I'm running late"). */
  spoken: Schema.String.check(Schema.isMaxLength(600)),
  mood: Schema.Literals(R1_MOODS),
});
export type CommsForms = typeof CommsForms.Type;

export const CommsNote = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: Schema.Literals(COMMS_NOTE_KINDS),
  /** The sender's member id; null for someone the house could not name ("someone in the kitchen"). */
  from: Schema.NullOr(Schema.String),
  /** How the sender is named, from the server's verdict, never the client's claim. */
  fromLabel: Schema.String,
  /** The vessel it was sent from, if any. */
  fromVessel: Schema.NullOr(Schema.String),
  to: Schema.Array(CommsAddress),
  text: Schema.String,
  forms: CommsForms,
  urgency: Schema.Literals(COMMS_URGENCIES),
  /** Shown on a shared vessel only as its glance and "a message for <name>" until that person's voice is verified. */
  private: Schema.Boolean,
  /** A reaction or reply's note. */
  replyTo: Schema.NullOr(Schema.String),
  /** `voicemail` for a missed call's note. */
  tag: Schema.NullOr(Schema.String),
  /** A voice note's recording, by reference. */
  audio: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  deliverAt: Schema.NullOr(IsoDateTime),
  expiresAt: Schema.NullOr(IsoDateTime),
});
export type CommsNote = typeof CommsNote.Type;

export const CommsReceipt = Schema.Struct({
  noteId: Schema.String,
  /** The recipient member; null for a room or vessel nobody was named on. */
  person: Schema.NullOr(Schema.String),
  /** Where it was delivered or played; null while queued for the person. */
  vessel: Schema.NullOr(Schema.String),
  state: Schema.Literals(COMMS_RECEIPT_STATES),
  at: IsoDateTime,
});
export type CommsReceipt = typeof CommsReceipt.Type;

export const CommsLeg = Schema.Struct({
  vessel: Schema.String,
  /** The vessel's name, as the registry holds it. */
  name: Schema.optionalKey(Schema.String),
  /** Who answered there, when the house knows. */
  person: Schema.NullOr(Schema.String),
  state: Schema.Literals(["ringing", "live", "left"]),
  muted: Schema.Boolean,
  joinedAt: Schema.NullOr(IsoDateTime),
  leftAt: Schema.NullOr(IsoDateTime),
});
export type CommsLeg = typeof CommsLeg.Type;

/** A call is a room with N legs; two people talking is N = 2. */
export const CommsCall = Schema.Struct({
  id: TrimmedNonEmptyString,
  mode: Schema.Literals(COMMS_CALL_MODES),
  host: Schema.NullOr(Schema.String),
  hostLabel: Schema.String,
  to: Schema.Array(CommsAddress),
  legs: Schema.Array(CommsLeg),
  startedAt: IsoDateTime,
  endedAt: Schema.NullOr(IsoDateTime),
  endReason: Schema.NullOr(Schema.String),
});
export type CommsCall = typeof CommsCall.Type;

/** May `caller` drop in on `target` (a `vessel:` or `person:`)? Knock is the default everywhere (Decision 1). */
export const CommsConsent = Schema.Struct({
  target: CommsAddress,
  caller: Schema.String,
  state: Schema.Literals(COMMS_CONSENTS),
  setBy: Schema.String,
  since: IsoDateTime,
});
export type CommsConsent = typeof CommsConsent.Type;

/** Quiet hours, as local times in a zone: "22:00" to "07:00" spans midnight. */
export const CommsQuietHours = Schema.Struct({
  from: Schema.String.check(Schema.isPattern(/^([01]\d|2[0-3]):[0-5]\d$/)),
  to: Schema.String.check(Schema.isPattern(/^([01]\d|2[0-3]):[0-5]\d$/)),
  timeZone: Schema.String.check(Schema.isMaxLength(64)),
});
export type CommsQuietHours = typeof CommsQuietHours.Type;

export const CommsSettings = Schema.Struct({
  enabled: Schema.Boolean,
  quietHours: Schema.NullOr(CommsQuietHours),
  /** The caller's own do-not-disturb end, if on; "on" until they turn it off. */
  dndUntil: Schema.NullOr(Schema.Union([IsoDateTime, Schema.Literal("on")])),
});
export type CommsSettings = typeof CommsSettings.Type;

/** An emergency the owner defined (§8.7): what it says, who may set it off, and whether children's vessels get it. */
export const CommsEmergencyKind = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[a-z0-9-]{1,40}$/)),
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(60)),
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(300)),
  who: Schema.Literals(["any", "adults", "owner"]),
  children: Schema.Boolean,
  /** An automation (Home Assistant's smoke alarm through an agent token) may set it off. */
  automations: Schema.Boolean,
});
export type CommsEmergencyKind = typeof CommsEmergencyKind.Type;

/** The emergency sounding now, and who has not said okay. */
export const CommsEmergency = Schema.Struct({
  kind: Schema.String,
  label: Schema.String,
  by: Schema.String,
  startedAt: IsoDateTime,
  pending: Schema.Array(Schema.String),
  acked: Schema.Array(Schema.String),
});
export type CommsEmergency = typeof CommsEmergency.Type;

const Vessel = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,60}$/));

const op = <const O extends string, F extends Schema.Struct.Fields>(name: O, fields: F) =>
  Schema.Struct({ op: Schema.Literal(name), ...fields });

export const CommsCallInput = Schema.Union([
  /** A message, a broadcast (`announce`) or a voice note; forms the sender's turn did not make are made by the server. */
  op("send", {
    to: Schema.Array(CommsAddress).check(Schema.isMinLength(1), Schema.isMaxLength(16)),
    kind: Schema.Literals(["text", "voice", "announce"]),
    text: TrimmedNonEmptyString.check(Schema.isMaxLength(2000)),
    forms: Schema.optionalKey(CommsForms),
    urgency: Schema.optionalKey(Schema.Literals(COMMS_URGENCIES)),
    private: Schema.optionalKey(Schema.Boolean),
    replyTo: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
    audio: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
    deliverAt: Schema.optionalKey(IsoDateTime),
  }),
  /** The caller's own notes, newest first. */
  op("inbox", { unreadOnly: Schema.optionalKey(Schema.Boolean) }),
  /** One emoji on someone's note. */
  op("react", {
    noteId: Schema.String.check(Schema.isMaxLength(64)),
    emoji: TrimmedNonEmptyString.check(Schema.isMaxLength(16)),
  }),
  /** Who may drop in on `target`: allow, knock (the default) or never. */
  op("consentSet", {
    target: CommsAddress,
    caller: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
    state: Schema.Literals(COMMS_CONSENTS),
  }),
  /** Every consent the caller set or that protects them. */
  op("consents", {}),
  /** Plays one of the caller's notes where they are, or returns it for their screen; marks it read. */
  op("play", { noteId: Schema.String.check(Schema.isMaxLength(64)) }),
  /** Do not disturb for the caller until a time, until they turn it off ("on"), or off (null). */
  op("dnd", { until: Schema.NullOr(Schema.Union([IsoDateTime, Schema.Literal("on")])) }),
  /** The owner's switches: comms on or off for this home, and the household's quiet hours (null: none). */
  op("settings", {
    enabled: Schema.optionalKey(Schema.Boolean),
    quietHours: Schema.optionalKey(Schema.NullOr(CommsQuietHours)),
  }),
  /** The owner's emergency kinds: set them when given, or read them. */
  op("emergencyKinds", {
    kinds: Schema.optionalKey(Schema.Array(CommsEmergencyKind).check(Schema.isMaxLength(12))),
  }),
  /** Sets off an emergency by its kind's id: every vessel, through quiet hours, until each person says okay. */
  op("emergency", { kind: Schema.String.check(Schema.isMaxLength(40)) }),
  /** The caller says okay to the emergency sounding now. */
  op("emergencyAck", {}),
  /** A false alarm: it stops everywhere. */
  op("emergencyCancel", {}),
  /**
   * A live call (§2.5) from the caller's vessel (`from`, else the one their turn is at) to people, rooms or devices.
   * knock (the default) rings there; dropin goes live at once where consent allows it. While the caller's vessel is in
   * a call, it adds them to that call.
   */
  op("call", {
    to: Schema.Array(CommsAddress).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
    mode: Schema.optionalKey(Schema.Literals(["knock", "dropin"])),
    from: Schema.optionalKey(Vessel),
  }),
  /** Answers the call ringing at `at` (else the turn's vessel). */
  op("answer", { at: Schema.optionalKey(Vessel) }),
  /** Leaves the call at `at` (else the turn's vessel); `call` ends that whole call, for its host or the owner. */
  op("hangup", {
    at: Schema.optionalKey(Vessel),
    call: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
  }),
  /** The calls ringing or live now that the caller is on or started; the owner sees every one. */
  op("calls", {}),
  /** The comms log: a member's own; the owner sees everyone's metadata, never content (Decision 5). */
  op("log", {
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
  }),
]);
export type CommsCallInput = typeof CommsCallInput.Type;

export const CommsCallResult = Schema.Struct({
  /** done: now. held: waits (quiet hours, an asleep vessel). refused: with why. */
  status: Schema.Literals(["done", "held", "refused"]),
  /** What happened, in words she can say. */
  line: Schema.String,
  note: Schema.optionalKey(CommsNote),
  notes: Schema.optionalKey(Schema.Array(CommsNote)),
  receipts: Schema.optionalKey(Schema.Array(CommsReceipt)),
  consents: Schema.optionalKey(Schema.Array(CommsConsent)),
  call: Schema.optionalKey(CommsCall),
  calls: Schema.optionalKey(Schema.Array(CommsCall)),
  settings: Schema.optionalKey(CommsSettings),
  emergency: Schema.optionalKey(Schema.NullOr(CommsEmergency)),
  emergencyKinds: Schema.optionalKey(Schema.Array(CommsEmergencyKind)),
  /** Where a note went, in words: "the kitchen Tessel", "Sara's phone". */
  delivered: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type CommsCallResult = typeof CommsCallResult.Type;
