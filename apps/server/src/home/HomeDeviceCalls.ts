/**
 * The `baton.devices.call` door: decodes one op's arguments, calls one service method, and answers ok with a value
 * or not ok with a sentence. The RPC handler and the MCP tools both come through here.
 */
import {
  BATON_DEVICES_ACT_OPS,
  DEVICE_DISPLAY_SETS,
  DEVICE_SPEAKER_ACTIONS,
  DEVICE_SPEAKER_OUTPUTS,
  DEVICE_WIFI_ACTIONS,
  OUTPUT_CLASSES,
  BATON_DEVICES_OWNER_OPS,
  BATON_DEVICES_READ_OPS,
  DeviceWatchInput,
  DevicePublish,
  DEVICE_TRANSPORTS,
  DeviceTagAction,
  VESSEL_BODY_TYPES,
  R1_KEY_SLOTS,
  R1KeyBinding,
  R1_EYE_STYLES,
  R1_LEDS,
  R1_MOODS,
  TessayaPreferenceKey,
  type R1KeySlot,
  TessayaDevicesCallInput,
  type DevicesOverview,
  type DeviceView,
  TessayaDevicesCallResult,
} from "@t3tools/tessaya-contracts";
import type { PeerLinkSummary } from "@t3tools/contracts";
import { itemsView, readView } from "@t3tools/tessaya-shared/deviceItems";
import { HERE_ITEM, HERE_SIGNALS } from "@t3tools/tessaya-shared/phoneDevice";
import type { R1UpdatesView } from "@t3tools/tessaya-shared/r1Firmware";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { HomeDevices, MAC, type DeviceActor, type DeviceCommand } from "./HomeDevices.ts";
import { DeviceRefusedError, DeviceRegistry } from "./DeviceRegistry.ts";
import { HouseholdCaller, TessayaHousehold } from "../tessaya/TessayaHousehold.ts";
import { SessionMember } from "../tessaya/TessayaTurn.ts";
import { noteHere, type HereSignal } from "../tessaya/TessayaPresence.ts";
import { DeviceTriggers } from "./DeviceTriggers.ts";
import { R1_HUB_PATH, R1Hub } from "./R1Hub.ts";
import { R1Pairing } from "./R1Pairing.ts";
import { R1Reach } from "./R1Reach.ts";
import { R1Loop } from "./R1Loop.ts";
import { R1Updates } from "./R1Updates.ts";
import { VesselBodies } from "./VesselBodies.ts";
import { DEVICE } from "@t3tools/tessaya-shared/productNames";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import { causeNow, traced, withCause } from "../provenance/ActionLog.ts";
import { BRAIN_TOOL } from "../tessaya/BrainHost.ts";

const Text = (max: number) => Schema.String.check(Schema.isMaxLength(max));
const Id = Text(60);

type Run = (
  by: DeviceActor,
) => Effect.Effect<unknown, DeviceRefusedError, HomeDevices | DeviceRegistry>;
const op =
  <S extends Schema.Decoder<unknown>>(
    schema: S,
    run: (
      args: S["Type"],
      devices: HomeDevices["Service"],
      by: DeviceActor,
    ) => Effect.Effect<unknown, DeviceRefusedError, DeviceRegistry>,
  ) =>
  (args: unknown): Run | null => {
    const decoded = Schema.decodeUnknownOption(schema)(args);
    return decoded._tag === "None"
      ? null
      : (by) => Effect.flatMap(HomeDevices, (devices) => run(decoded.value, devices, by));
  };
const ById = Schema.Struct({ id: Id });
/** A device command with no fields of its own. */
const plain = (command: DeviceCommand) =>
  op(ById, (a, devices, by) => devices.command(a.id, command, by));

const OPS: Readonly<Record<string, (args: unknown) => Run | null>> = {
  list: op(Schema.Struct({}), (_, devices) => devices.overview),
  items: op(Schema.Struct({}), () =>
    Effect.map(
      Effect.flatMap(DeviceRegistry, (r) => r.list),
      (all) => ({ devices: itemsView(all) }),
    ),
  ),
  read: op(
    Schema.Struct({
      id: Id,
      items: Schema.optionalKey(Schema.Array(Text(80)).check(Schema.isMaxLength(50))),
    }),
    (a) =>
      Effect.gen(function* () {
        const d = yield* Effect.flatMap(DeviceRegistry, (r) => r.get(a.id));
        if (d === null)
          return yield* new DeviceRefusedError({ why: `No device called ${a.id} is known here.` });
        return readView(d, a.items, yield* Clock.currentTimeMillis);
      }),
  ),
  watch: op(DeviceWatchInput, (a, _devices, by) =>
    Effect.flatMap(Effect.serviceOption(DeviceTriggers), (t) =>
      t._tag === "Some"
        ? t.value.watch(a, by)
        : Effect.fail(
            new DeviceRefusedError({ why: "Rules on devices do not run on this server." }),
          ),
    ),
  ),
  set: op(
    Schema.Struct({
      id: Id,
      itemId: Text(80),
      value: Schema.optionalKey(Schema.Unknown),
      confirmed: Schema.optionalKey(Schema.Boolean),
    }),
    (a, devices, by) =>
      devices.command(
        a.id,
        {
          op: "item",
          itemId: a.itemId,
          value: a.value ?? null,
          ...(a.confirmed === undefined ? {} : { confirmed: a.confirmed }),
        },
        by,
      ),
  ),
  eye: op(
    Schema.Struct({
      id: Id,
      mood: Schema.Literals(R1_MOODS),
      holdMs: Schema.optionalKey(Schema.Number),
    }),
    (a, devices, by) =>
      devices.command(
        a.id,
        { op: "eye", mood: a.mood, ...(a.holdMs === undefined ? {} : { holdMs: a.holdMs }) },
        by,
      ),
  ),
  led: op(Schema.Struct({ id: Id, color: Schema.Literals(R1_LEDS) }), (a, devices, by) =>
    devices.command(a.id, { op: "led", color: a.color }, by),
  ),
  vibrate: op(Schema.Struct({ id: Id, ms: Schema.optionalKey(Schema.Number) }), (a, devices, by) =>
    devices.command(a.id, { op: "vibrate", ms: a.ms ?? 120 }, by),
  ),
  say: op(Schema.Struct({ id: Id, text: Text(400) }), (a, devices, by) =>
    devices.command(a.id, { op: "say", text: a.text }, by),
  ),
  mute: op(Schema.Struct({ id: Id, muted: Schema.Boolean }), (a, devices, by) =>
    devices.command(a.id, { op: "mute", muted: a.muted }, by),
  ),
  earcons: op(Schema.Struct({ id: Id, on: Schema.Boolean }), (a, devices, by) =>
    devices.command(a.id, { op: "earcons", on: a.on }, by),
  ),
  eyeStyle: op(Schema.Struct({ id: Id, style: Schema.Literals(R1_EYE_STYLES) }), (a, devices, by) =>
    devices.command(a.id, { op: "eyeStyle", style: a.style }, by),
  ),
  talkOver: op(Schema.Struct({ id: Id, open: Schema.Boolean }), (a, devices, by) =>
    devices.command(a.id, { op: "talkOver", open: a.open }, by),
  ),
  volume: op(
    Schema.Struct({
      id: Id,
      to: Schema.Union([
        Schema.Literals(["up", "down", "max", "default"]),
        Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
      ]),
    }),
    (a, devices, by) => devices.command(a.id, { op: "volume", to: a.to }, by),
  ),
  keyBind: op(
    Schema.Struct({
      id: Id,
      slot: Schema.Literals(Object.keys(R1_KEY_SLOTS) as Array<R1KeySlot>),
      bind: R1KeyBinding,
    }),
    (a, devices, by) => devices.command(a.id, { op: "keyBind", slot: a.slot, bind: a.bind }, by),
  ),
  display: op(
    Schema.Struct({ id: Id, set: Schema.Literals(DEVICE_DISPLAY_SETS) }),
    (a, devices, by) => devices.command(a.id, { op: "display", set: a.set }, by),
  ),
  transport: op(
    Schema.Struct({ id: Id, transport: Schema.Literals(DEVICE_TRANSPORTS) }),
    (a, devices, by) => devices.command(a.id, { op: "transport", transport: a.transport }, by),
  ),
  transportConfirm: plain({ op: "transportConfirm" }),
  transportRevert: plain({ op: "transportRevert" }),
  enrol: op(
    Schema.Struct({ id: Id, cancel: Schema.optionalKey(Schema.Boolean) }),
    (a, devices, by) => devices.command(a.id, { op: "enrol", cancel: a.cancel === true }, by),
  ),
  diag: plain({ op: "diag" }),
  forget: plain({ op: "forget" }),
  speaker: op(
    Schema.Struct({
      id: Id,
      action: Schema.Literals(DEVICE_SPEAKER_ACTIONS),
      mac: Schema.optionalKey(Schema.String.check(Schema.isPattern(MAC))),
      name: Schema.optionalKey(Text(32)),
      output: Schema.optionalKey(Schema.Literals(DEVICE_SPEAKER_OUTPUTS)),
      /** `order`: her own speaker ("speaker") and Bluetooth addresses, first choice first; `inputs`: her mic ("mic") and addresses. */
      order: Schema.optionalKey(
        Schema.Array(Schema.String.check(Schema.isMaxLength(17))).check(Schema.isMaxLength(16)),
      ),
      /** `classes`: the output (`target`, "speaker" or an address) and what it may play, with a private level. */
      target: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(17))),
      classes: Schema.optionalKey(Schema.Array(Schema.Literals(OUTPUT_CLASSES))),
      privateCap: Schema.optionalKey(
        Schema.NullOr(Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 100 }))),
      ),
    }),
    (a, devices, by) => devices.command(a.id, { op: "speaker", ...a }, by),
  ),
  wifi: op(
    Schema.Struct({
      id: Id,
      action: Schema.Literals(DEVICE_WIFI_ACTIONS),
      ssid: Schema.optionalKey(Text(64)),
      order: Schema.optionalKey(Schema.Array(Text(64)).check(Schema.isMaxLength(8))),
      /** `add` only, from Settings: sent to the device alone, never logged. */
      password: Schema.optionalKey(Text(63)),
      hotspot: Schema.optionalKey(Schema.Boolean),
      backup: Schema.optionalKey(Schema.Boolean),
      line: Schema.optionalKey(Text(8)),
    }),
    (a, devices, by) => devices.command(a.id, { op: "wifi", ...a }, by),
  ),
  hubs: op(
    Schema.Struct({ id: Id, order: Schema.Array(Text(80)).check(Schema.isMaxLength(8)) }),
    (a, devices, by) => devices.command(a.id, { op: "hubs", order: a.order }, by),
  ),
  reboot: plain({ op: "reboot" }),
  update: op(
    Schema.Struct({ id: Id, version: Schema.optionalKey(Schema.NullOr(Text(30))) }),
    (a, devices, by) => devices.command(a.id, { op: "update", version: a.version ?? null }, by),
  ),
  updateHold: op(Schema.Struct({ id: Id, version: Schema.NullOr(Text(30)) }), (a, _devices, by) =>
    by.surface !== "settings"
      ? Effect.fail(new DeviceRefusedError({ why: "Updates are kept or resumed in Tessels." }))
      : Effect.flatMap(Effect.serviceOption(R1Updates), (updates) =>
          Option.isNone(updates)
            ? Effect.fail(
                new DeviceRefusedError({ why: `This server does not run the ${DEVICE} hub.` }),
              )
            : Effect.map(updates.value.hold(a.id, a.version), (line) => ({ status: "done", line })),
        ),
  ),
  raw: op(
    Schema.Struct({
      id: Id,
      path: Schema.String.check(Schema.isPattern(/^[a-z0-9_]+(?:\/[a-z0-9_]+){0,4}$/)),
      payload: Schema.Record(Schema.String, Schema.Unknown),
    }),
    (a, devices, by) => devices.command(a.id, { op: "raw", path: a.path, payload: a.payload }, by),
  ),
  tail: op(Schema.Struct({ id: Id, since: Schema.Number }), (a, devices, by) =>
    by.surface !== "settings"
      ? Effect.fail(new DeviceRefusedError({ why: "The device log is shown only in Tessels." }))
      : devices.tail(a.id, a.since),
  ),
  kwsMode: op(
    Schema.Struct({ id: Id, mode: Schema.Literals(["off", "shadow", "gate"]) }),
    (a, devices, by) => devices.command(a.id, { op: "kws", mode: a.mode }, by),
  ),
  kwsClear: plain({ op: "kwsClear" }),
  camera: plain({ op: "camera" }),
  nfcAssign: op(
    Schema.Struct({
      uid: Schema.String.check(Schema.isPattern(/^[0-9a-fA-F:]{4,40}$/)),
      label: Text(60),
      action: DeviceTagAction,
    }),
    (a, devices) => devices.assignTag(a.uid, a.label, a.action),
  ),
  nfcRemove: op(Schema.Struct({ uid: Text(40) }), (a, devices) => devices.removeTag(a.uid)),
  cameraView: op(ById, (a, devices) => devices.cameraView(a.id)),
  cameraClear: op(ById, (a, devices) => devices.cameraClear(a.id)),
  away: op(Schema.Struct({ id: Id, enabled: Schema.Boolean }), (a, devices, by) =>
    devices.command(a.id, { op: "away", on: a.enabled }, by),
  ),
  reach: op(Schema.Struct({}), () =>
    Effect.flatMap(Effect.serviceOption(R1Reach), (reach) =>
      Option.isNone(reach)
        ? Effect.fail(
            new DeviceRefusedError({ why: `This server does not run the ${DEVICE} hub.` }),
          )
        : reach.value.status,
    ),
  ),
  updates: op(Schema.Struct({}), () =>
    Effect.flatMap(Effect.serviceOption(R1Updates), (updates) =>
      Option.isNone(updates)
        ? Effect.succeed<R1UpdatesView>({ pinned: null, releases: [], devices: [] })
        : updates.value.view,
    ),
  ),
  voice: op(Schema.Struct({}), () =>
    Effect.flatMap(Effect.serviceOption(R1Loop), (loop) =>
      Option.isNone(loop) ? Effect.succeed(null) : loop.value.status,
    ),
  ),
  claim: op(Schema.Struct({ deviceId: Id, oneTimeKey: Text(32) }), (a) =>
    Effect.flatMap(Effect.serviceOption(R1Pairing), (pairing) =>
      Option.isNone(pairing)
        ? Effect.fail(
            new DeviceRefusedError({ why: `This server does not run the ${DEVICE} hub.` }),
          )
        : pairing.value.claim(a),
    ),
  ),
  rotate: op(Schema.Struct({ id: Id, confirmed: Schema.optionalKey(Schema.Boolean) }), (a) =>
    Effect.flatMap(Effect.serviceOption(R1Pairing), (pairing) =>
      Option.isNone(pairing)
        ? Effect.fail(
            new DeviceRefusedError({ why: `This server does not run the ${DEVICE} hub.` }),
          )
        : pairing.value.rotate(a.id, a.confirmed === true),
    ),
  ),
  bodies: op(Schema.Struct({}), () => bodies((b) => b.view)),
  bodyMint: op(
    Schema.Struct({
      uid: Schema.String.check(Schema.isPattern(/^[0-9a-fA-F:]{8,40}$/)),
      type: Schema.Literals(VESSEL_BODY_TYPES),
      name: Text(60),
      room: Schema.optionalKey(Schema.NullOr(Text(60))),
      bodyId: Schema.optionalKey(Text(20)),
      madeFor: Schema.optionalKey(Schema.NullOr(Text(60))),
    }),
    (a) => bodies((b) => b.mint(a)),
  ),
  bodyEdit: op(
    Schema.Struct({
      bodyId: Text(20),
      name: Schema.optionalKey(Text(60)),
      room: Schema.optionalKey(Schema.NullOr(Text(60))),
      retired: Schema.optionalKey(Schema.Boolean),
      resetValues: Schema.optionalKey(Schema.Boolean),
    }),
    (a) => bodies((b) => b.edit(a)),
  ),
  bodyLinks: op(Schema.Struct({ host: Schema.NullOr(Text(253)) }), (a) =>
    bodies((b) => b.setLinksHost(a.host)),
  ),
  busLogin: op(Schema.Struct({}), () =>
    Effect.flatMap(Effect.serviceOption(R1Hub), (hub) =>
      Option.isNone(hub)
        ? Effect.fail(new DeviceRefusedError({ why: `This server has no ${DEVICE} hub.` }))
        : Effect.map(hub.value.busLogin, (login) => ({ ...login, path: R1_HUB_PATH })),
    ),
  ),
};

/** Bodies run where the device hub does. */
const bodies = <A>(f: (b: VesselBodies["Service"]) => Effect.Effect<A, DeviceRefusedError>) =>
  Effect.flatMap(Effect.serviceOption(VesselBodies), (b) =>
    Option.isNone(b)
      ? Effect.fail(new DeviceRefusedError({ why: "Bodies don't run on this server." }))
      : f(b.value),
  );

export type DevicesCallKind = TessayaDevicesCallInput["kind"];

const decodePublish = Schema.decodeUnknownOption(DevicePublish);

/** A desktop or phone reporting itself: its manifest and values in, the writes waiting for it out. */
const servePublish = Effect.fn("DeviceCalls.publish")(function* (args: unknown) {
  const decoded = decodePublish(args);
  if (decoded._tag === "None")
    return {
      ok: false,
      error: "The device report is not in the expected shape.",
    } satisfies TessayaDevicesCallResult;
  const p = decoded.value;
  const registry = yield* DeviceRegistry;
  if (p.manifest !== undefined) {
    if (p.manifest.deviceId !== p.deviceId)
      return {
        ok: false,
        error: "The manifest is for another device.",
      } satisfies TessayaDevicesCallResult;
    const refused = yield* registry.publish("client", p.manifest);
    if (refused !== null) return { ok: false, error: refused } satisfies TessayaDevicesCallResult;
  }
  const here = p.values?.find((v) => v.itemId === HERE_ITEM)?.value;
  yield* registry.report(
    "client",
    p.deviceId,
    (p.values ?? []).filter((v) => v.itemId !== HERE_ITEM),
  );
  // Whose it is: the member of the session that reported it (a member's own phone or desktop), for comms.
  const member = yield* SessionMember;
  if (member !== null) yield* registry.claim(p.deviceId, member);
  // Their own vessel saying where they are (B-043): the app in front, or home and away with location on.
  if (member !== null && (HERE_SIGNALS as ReadonlyArray<unknown>).includes(here))
    yield* noteHere(member, here as HereSignal, p.deviceId);
  const writes = yield* registry.take(p.deviceId, p.acks ?? [], p.waitMs ?? 0);
  return { ok: true, value: { writes } } satisfies TessayaDevicesCallResult;
});

const decodeOwnPreference = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({ op: Schema.Literal("preferences"), id: Schema.String }),
    Schema.Struct({
      op: Schema.Literal("setPreference"),
      id: Schema.String,
      key: TessayaPreferenceKey,
      value: Schema.NullOr(Schema.String.check(Schema.isMaxLength(120))),
    }),
  ]),
);

/** The signed-in member's own preferences from their vessel (the phone's presence opt-ins), as the household route. */
const serveOwnPreference = Effect.fn("DeviceCalls.ownPreference")(function* (
  op: string,
  args: Record<string, unknown>,
) {
  const caller = yield* HouseholdCaller;
  const household = yield* Effect.serviceOption(TessayaHousehold);
  const decoded = decodeOwnPreference({ ...args, op, id: caller.member ?? "" });
  if (caller.member === null || Option.isNone(household) || Option.isNone(decoded))
    return {
      ok: false,
      error: "Preferences can't be read here.",
    } satisfies TessayaDevicesCallResult;
  const result = yield* household.value.call(decoded.value);
  return result.status === "refused"
    ? ({ ok: false, error: result.line } satisfies TessayaDevicesCallResult)
    : ({
        ok: true,
        value: { line: result.line, preferences: result.preferences ?? {} },
      } satisfies TessayaDevicesCallResult);
});

export const serveDevicesCall = Effect.fn("DeviceCalls.serve")(function* (
  input: TessayaDevicesCallInput,
  by: DeviceActor,
) {
  if (input.kind === "vessel")
    return input.op === "publish"
      ? yield* servePublish(input.args ?? {})
      : input.op === "preferences" || input.op === "setPreference"
        ? yield* serveOwnPreference(input.op, input.args ?? {})
        : ({
            ok: false,
            error: "That request is not allowed here.",
          } satisfies TessayaDevicesCallResult);
  const allowed: ReadonlyArray<string> =
    input.kind === "read"
      ? BATON_DEVICES_READ_OPS
      : input.kind === "act"
        ? BATON_DEVICES_ACT_OPS
        : BATON_DEVICES_OWNER_OPS;
  const decode = allowed.includes(input.op) ? OPS[input.op] : undefined;
  if (decode === undefined)
    return {
      ok: false,
      error: "That request is not allowed here.",
    } satisfies TessayaDevicesCallResult;
  const run = decode(input.args ?? {});
  if (run === null)
    return {
      ok: false,
      error: `The arguments for ${input.op} are not right.`,
    } satisfies TessayaDevicesCallResult;
  return yield* run(by).pipe(
    Effect.map((value): TessayaDevicesCallResult => ({ ok: true, value })),
    Effect.catchTags({
      DeviceRefusedError: (e) =>
        Effect.succeed<TessayaDevicesCallResult>({
          ok: false,
          error: e.why,
          ...(e.notLinked === true ? { notLinked: true } : {}),
        }),
    }),
  );
});

/**
 * Who a client call is from: him in Settings → Devices, unless his desktop assistant says so; then camera and reboot
 * ask on his phone even though the desktop's session holds the approval scope.
 */
export const devicesActorOf = (input: TessayaDevicesCallInput): DeviceActor => {
  const args = input.args ?? {};
  return args["surface"] === "assistant"
    ? {
        who: typeof args["who"] === "string" ? args["who"].slice(0, 40) : "his assistant",
        surface: "assistant",
      }
    : { who: "the Director", surface: "settings" };
};

/**
 * The linked server whose hub has this Tessel now (R1Reach's current hub, REQ-26-154), when it is another of his with
 * full access; null when she is here or no such link is known.
 */
const holderOf = Effect.fn("DeviceCalls.holderOf")(function* (id: string) {
  const reach = yield* Effect.serviceOption(R1Reach);
  const env = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
  const links = yield* Effect.serviceOption(PeerLinks.PeerLinks);
  if (Option.isNone(reach) || Option.isNone(env) || Option.isNone(links)) return null;
  const self = yield* env.value.getEnvironmentId;
  const on = (yield* reach.value.hubs(id)).find((h) => h.current);
  if (on === undefined || on.id === self) return null;
  const all = yield* links.value.list.pipe(Effect.orElseSucceed(() => []));
  return (
    all.find(
      (l) => l.environmentId === on.id && l.status !== "expired" && l.access === "full-access",
    ) ?? null
  );
});

const decodeResult = Schema.decodeUnknownOption(TessayaDevicesCallResult);

/** One Settings call done on the server that has the Tessel (tessaya_brain `devices`); null when it did not answer. */
const relay = Effect.fn("DeviceCalls.relay")(function* (
  link: PeerLinkSummary,
  input: TessayaDevicesCallInput,
) {
  const mcp = yield* Effect.serviceOption(PeerMcpClient.PeerMcpClient);
  if (Option.isNone(mcp)) return null;
  const cause = yield* causeNow;
  const answer = yield* mcp.value
    .call({
      environmentId: link.environmentId,
      tool: BRAIN_TOOL,
      arguments: { op: "devices", payload: { input, cause } },
      limits: { runtimeMode: "approval-required", interactionMode: "default" },
      success: Schema.Unknown,
    })
    .pipe(
      Effect.timeout("8 seconds"),
      Effect.option,
      Effect.catchCause(() => Effect.succeedNone),
    );
  if (Option.isNone(answer)) return null;
  const a = answer.value as {
    readonly ok?: unknown;
    readonly value?: unknown;
    readonly line?: unknown;
  };
  if (a?.ok !== true)
    return {
      ok: false,
      error: typeof a?.line === "string" ? a.line : `${link.label} refused it.`,
    } satisfies TessayaDevicesCallResult;
  return Option.getOrNull(decodeResult(a.value));
});

/** His Settings list, with each Tessel another server has shown as that server sees her. */
const withHeldElsewhere = Effect.fn("DeviceCalls.heldElsewhere")(function* (
  here: TessayaDevicesCallResult,
) {
  if (!here.ok) return here;
  const view = here.value as DevicesOverview;
  const asks = new Map<string, { link: PeerLinkSummary; ids: Set<string> }>();
  for (const d of view.devices) {
    if (d.online === true) continue;
    const link = yield* holderOf(d.id);
    if (link === null) continue;
    const ask = asks.get(link.environmentId) ?? { link, ids: new Set<string>() };
    ask.ids.add(d.id);
    asks.set(link.environmentId, ask);
  }
  const theirs = new Map<string, DeviceView>();
  for (const { link, ids } of asks.values()) {
    const got = yield* relay(link, { kind: "read", op: "list", args: {} });
    if (got?.ok !== true) continue;
    for (const d of (got.value as DevicesOverview).devices)
      if (ids.has(d.id) && d.online === true) theirs.set(d.id, d);
  }
  return theirs.size === 0
    ? here
    : { ...here, value: { ...view, devices: view.devices.map((d) => theirs.get(d.id) ?? d) } };
});

/**
 * His Settings, from a phone or desktop paired with any one of his servers: a Tessel on another server's hub shows as
 * that server sees her, and every act on her (Wi-Fi add, order and forget included) is done there, where she hears it.
 */
export const serveSettingsDevicesCall = Effect.fn("DeviceCalls.settings")(function* (
  input: TessayaDevicesCallInput,
  by: DeviceActor,
) {
  const here = serveDevicesCall(input, by);
  if (by.surface !== "settings" || input.kind === "vessel") return yield* here;
  if (input.kind === "read" && input.op === "list") return yield* withHeldElsewhere(yield* here);
  const id = input.args?.["id"];
  const link = typeof id === "string" ? yield* holderOf(id) : null;
  if (link === null) return yield* here;
  const there = relay(link, input).pipe(
    Effect.map(
      (answer): TessayaDevicesCallResult =>
        answer ?? { ok: false, error: `${link.label} didn't answer, so nothing reached it.` },
    ),
  );
  if (input.kind === "read") return yield* there;
  // the act is recorded here and, as caused by this one, on the server that did it; its arguments never are
  return yield* there.pipe(
    traced(
      {
        kind: "device.cmd",
        actor: { kind: "owner", id: by.who, certainty: 0.95 },
        subject: `${input.op} on ${String(id)}`,
        evidence: [{ kind: "device", ref: String(id) }],
        data: { surface: "settings", relayedTo: link.label },
      },
      (exit) =>
        exit._tag === "Success" && !(exit.value as TessayaDevicesCallResult).ok
          ? "fail"
          : undefined,
    ),
  );
});

const RelayedCall = Schema.Struct({
  input: TessayaDevicesCallInput,
  cause: Schema.optionalKey(Schema.Array(Schema.String.check(Schema.isMaxLength(80)))),
});
const decodeRelayed = Schema.decodeUnknownOption(RelayedCall);

/**
 * The hosting end: a Settings call another of his servers relayed (its link's full access is checked by the caller,
 * tessaya_brain). Done as his Settings here, never relayed again, and caused by the act on the server that sent it.
 */
export const serveRelayedDevicesCall = Effect.fn("DeviceCalls.relayed")(function* (
  payload: unknown,
  from: string,
) {
  const call = decodeRelayed(payload);
  if (Option.isNone(call) || call.value.input.kind === "vessel")
    return { ok: false as const, line: "Not a device call." };
  const devices = yield* Effect.serviceOption(HomeDevices);
  const registry = yield* Effect.serviceOption(DeviceRegistry);
  if (Option.isNone(devices) || Option.isNone(registry))
    return { ok: false as const, line: "There are no devices here." };
  const served = serveDevicesCall(call.value.input, {
    who: `the Director via ${from}`.slice(0, 60),
    surface: "settings",
  }).pipe(
    Effect.provideService(HomeDevices, devices.value),
    Effect.provideService(DeviceRegistry, registry.value),
  );
  const cause = call.value.cause?.[0];
  return {
    ok: true as const,
    value: yield* cause === undefined ? served : served.pipe(withCause(cause)),
  };
});
