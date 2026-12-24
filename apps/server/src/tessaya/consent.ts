// @effect-diagnostics globalJsonInEffect:off
import {
  type Grant,
  grantHolds,
  grantOf,
  liveKeys,
  withScopedGrant,
} from "@t3tools/tessaya-shared/consent";
import { OWNER_MEMBER_ID } from "@t3tools/tessaya-shared/household";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as PeerLinks from "../peer/PeerLinks.ts";
import { brainOn, makeBrainLink } from "./BrainHost.ts";
import { TessayaDesktopSettings } from "./TessayaDesktopSettings.ts";

/**
 * Whether a turn is him for a standing yes: his voice verified (Voice ID's session hold counts), or typed on a device he
 * signed in (desktop, phone, web) with no voice on it. A guest's or an unverified voice, an agent and a job are not.
 */
export const hisOwnTurn = (origin: {
  readonly kind: string;
  readonly hisVoice?: boolean | undefined;
  readonly speaker?: unknown;
  readonly member?: string | null | undefined;
}): boolean =>
  origin.hisVoice === true ||
  (origin.speaker == null &&
    origin.member === OWNER_MEMBER_ID &&
    (origin.kind === "desktop" || origin.kind === "phone" || origin.kind === "web"));

export const CONSENT_KEY = "tessaya.alwaysAllowed";
const GrantRecord = Schema.Struct({
  key: Schema.String,
  member: Schema.String,
  device: Schema.optionalKey(Schema.String),
  persona: Schema.optionalKey(Schema.String),
  until: Schema.optionalKey(Schema.Number),
});
const decodeGrants = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.Union([Schema.String, GrantRecord]))),
);

/** The standing yeses kept on this server's own database; empty with no database. */
const grantsHere = Effect.gen(function* () {
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  if (Option.isNone(sql)) return [] as ReadonlyArray<Grant>;
  const rows = yield* sql.value<{
    value: string;
  }>`SELECT value FROM fabric_settings WHERE key = ${CONSENT_KEY}`.pipe(Effect.orDie);
  return rows[0] === undefined
    ? []
    : Option.getOrElse(decodeGrants(rows[0].value), () => []).map(grantOf);
});

const writeGrants = Effect.fn("Consent.write")(function* (grants: ReadonlyArray<Grant>) {
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  if (Option.isSome(sql))
    yield* sql.value`INSERT INTO fabric_settings (key, value) VALUES (${CONSENT_KEY}, ${JSON.stringify(grants)}) ON CONFLICT (key) DO UPDATE SET value = excluded.value`.pipe(
      Effect.orDie,
    );
});

/** A worker's act on the standing yeses, applied on her brain (BrainReceive "consent"). */
export const ConsentAct = Schema.Union([
  Schema.Struct({ a: Schema.Literal("read") }),
  Schema.Struct({
    a: Schema.Literal("set"),
    key: Schema.String,
    allow: Schema.Boolean,
    scope: Schema.optionalKey(
      Schema.Struct({
        member: Schema.optionalKey(Schema.String),
        device: Schema.optionalKey(Schema.String),
        persona: Schema.optionalKey(Schema.String),
        until: Schema.optionalKey(Schema.Number),
      }),
    ),
  }),
  // a worker's own copy from before the one home (21 Nov): joined to the brain's once, nothing dropped
  Schema.Struct({ a: Schema.Literal("merge"), grants: Schema.Array(GrantRecord) }),
]);
export type ConsentAct = typeof ConsentAct.Type;
const decodeAnswer = Schema.decodeUnknownOption(Schema.Array(GrantRecord));

/** On the brain: one worker's act; the scoped grants after. */
export const consentAtBrain = Effect.fn("Consent.atBrain")(function* (act: ConsentAct) {
  if (act.a === "read") return yield* grantsHere;
  const before = yield* grantsHere;
  const after =
    act.a === "merge"
      ? act.grants.reduce((all, g) => withScopedGrant(all, grantOf(g), true), [...before])
      : withScopedGrant(before, { member: OWNER_MEMBER_ID, ...act.scope, key: act.key }, act.allow);
  yield* writeGrants(after);
  return after;
});

/**
 * How long a worker goes on with the brain's last answer while the brain is silent. Of 552 silences measured on the
 * laptop (17 to 24 Dec) half ended within 28 s and 98 % within 5 minutes; after that she asks again.
 */
export const KNOWN_FOR_MS = 5 * 60_000;

/** The brain's last answer, in memory only: a fresh start knows nothing, so it asks. */
const known = new WeakMap<
  object,
  {
    readonly home: string;
    readonly at: number;
    readonly withdrawn: number;
    readonly grants: ReadonlyArray<Grant>;
  }
>();
/** Counts the withdrawals made here: an answer asked for before one never stands in for the brain after it. */
let withdrawn = 0;

/** The brain's last answer while it still counts: recent, from this same brain, nothing withdrawn here since. */
const lastKnown = Effect.gen(function* () {
  const links = yield* Effect.serviceOption(PeerLinks.PeerLinks);
  const last = Option.isNone(links) ? undefined : known.get(links.value);
  if (last === undefined || last.withdrawn !== withdrawn || last.home !== (yield* brainOn))
    return [] as ReadonlyArray<Grant>;
  const age = Math.abs((yield* Clock.currentTimeMillis) - last.at);
  return age <= KNOWN_FOR_MS ? last.grants : [];
});

const decodeQueued = Schema.decodeUnknownOption(Schema.fromJsonString(ConsentAct));
/** Keys withdrawn here that still wait for the brain: its list carries them until then. */
const queuedWithdrawals = Effect.gen(function* () {
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  if (Option.isNone(sql)) return new Set<string>();
  const rows = yield* sql.value<{
    payload: string;
  }>`SELECT payload FROM tessaya_brain_outbox WHERE op = 'consent'`.pipe(Effect.orDie);
  return new Set(
    rows.flatMap((r) => {
      const act = Option.getOrNull(decodeQueued(r.payload));
      return act?.a === "set" && !act.allow ? [act.key] : [];
    }),
  );
});

/**
 * Every standing yes with its scope: one store, on her brain, which every vessel reads (21 Nov: the laptop kept its
 * own, so the desk acted on yeses the brain could not show or revoke). While the brain is silent a worker goes on with
 * the last answer for a few minutes, never more than it allowed; with none, or an old one, it holds none and asks.
 */
export const readScoped = Effect.gen(function* () {
  const home = yield* brainOn;
  if (home === null) return yield* grantsHere;
  const brain = yield* makeBrainLink;
  const kept = yield* grantsHere;
  if (kept.length > 0) {
    yield* brain.sendOrQueue("consent", { a: "merge", grants: kept } satisfies ConsentAct);
    // sent, or queued in order behind it: the brain's copy is the one now
    yield* writeGrants([]);
  }
  const asked = { home, at: yield* Clock.currentTimeMillis, withdrawn };
  const answer = Option.flatMap(
    yield* brain.send("consent", { a: "read" } satisfies ConsentAct),
    decodeAnswer,
  );
  if (Option.isNone(answer) || asked.withdrawn !== withdrawn) return yield* lastKnown;
  const waiting = yield* queuedWithdrawals;
  const grants = answer.value.map(grantOf).filter((g) => !waiting.has(g.key));
  const links = yield* Effect.serviceOption(PeerLinks.PeerLinks);
  if (Option.isSome(links) && (known.get(links.value)?.at ?? -Infinity) <= asked.at)
    known.set(links.value, { ...asked, grants });
  return grants;
});

/** The keys that stand now (Settings, the desktop's copy, the room's checks). */
export const readGrants = Effect.gen(function* () {
  return liveKeys(yield* readScoped, yield* Clock.currentTimeMillis);
});

/** What a grant covers beyond its key: the member (the owner unless named), a device, a persona, an end. */
export type GrantScope = Partial<Omit<Grant, "key">>;

/** Adds one standing yes, or revokes every grant of its key; the live keys after. */
export const setGrant = Effect.fn("Consent.set")(function* (
  key: string,
  allow: boolean,
  scope: GrantScope = {},
) {
  const brain = yield* makeBrainLink;
  // Counted before and after: neither an answer from before this withdrawal nor one from during it stands afterwards.
  const count = Effect.sync(() => {
    if (!allow) withdrawn++;
  });
  const grants = (yield* brain.isBrain)
    ? yield* consentAtBrain({ a: "set", key, allow, scope })
    : yield* count.pipe(
        Effect.andThen(
          brain.sendOrQueue("consent", { a: "set", key, allow, scope } satisfies ConsentAct),
        ),
        Effect.ensuring(count),
        // queued while the brain is away: a new yes waits for it, and after a revoke nothing stands here meanwhile
        Effect.flatMap((answer) =>
          Option.match(Option.flatMap(answer, decodeAnswer), {
            onNone: () => lastKnown,
            onSome: (gs) => Effect.succeed(gs.map(grantOf)),
          }),
        ),
      );
  // The desktop's held settings sync carries the list, so a revoke made elsewhere reaches its copy now.
  const desk = yield* Effect.serviceOption(TessayaDesktopSettings);
  if (Option.isSome(desk)) yield* desk.value.nudge;
  return liveKeys(grants, yield* Clock.currentTimeMillis);
});

/** Who a turn is for a grant: his own turn (hisOwnTurn) is the owner's at A2; any other, its member at its level. */
export const grantWho = (origin: {
  readonly kind: string;
  readonly id?: string;
  readonly hisVoice?: boolean | undefined;
  readonly speaker?: unknown;
  readonly member?: string | null | undefined;
  readonly assurance?: number | undefined;
  readonly tainted?: boolean | undefined;
  readonly persona?: string | null | undefined;
}) => {
  const his = hisOwnTurn(origin);
  return {
    member: his ? OWNER_MEMBER_ID : (origin.member ?? null),
    assurance: his ? Math.max(2, origin.assurance ?? 0) : (origin.assurance ?? 0),
    tainted: origin.tainted === true,
    ...(origin.id === undefined ? {} : { device: origin.id }),
    persona: origin.persona ?? null,
  };
};

/** Whether a granted capability needs no ask on this turn. */
export const holds = Effect.fn("Consent.holds")(function* (
  key: string,
  origin: Parameters<typeof grantWho>[0] | null,
) {
  if (origin === null) return false;
  return grantHolds(yield* readScoped, key, grantWho(origin), yield* Clock.currentTimeMillis);
});

/**
 * His standing yeses on Tessaya's own database, for code that runs where upstream's SqlClient is the ambient one (the
 * room's tool runners): read there, `readGrants` died on "no such table: fabric_settings" and every card act failed.
 */
export class Consent extends Context.Service<
  Consent,
  {
    readonly read: Effect.Effect<ReadonlyArray<string>>;
    readonly set: (
      key: string,
      allow: boolean,
      scope?: GrantScope,
    ) => Effect.Effect<ReadonlyArray<string>>;
    readonly holds: (
      key: string,
      origin: Parameters<typeof grantWho>[0] | null,
    ) => Effect.Effect<boolean>;
  }
>()("t3/tessaya/consent") {}

export const layer = Layer.effect(
  Consent,
  Effect.map(SqlClient.SqlClient, (sql) =>
    Consent.of({
      read: readGrants.pipe(Effect.provideService(SqlClient.SqlClient, sql)),
      set: Effect.fn("Consent.setOnTessaya")(function* (
        key: string,
        allow: boolean,
        scope?: GrantScope,
      ) {
        return yield* Effect.provideService(setGrant(key, allow, scope), SqlClient.SqlClient, sql);
      }),
      holds: Effect.fn("Consent.holdsOnTessaya")(function* (
        key: string,
        origin: Parameters<typeof grantWho>[0] | null,
      ) {
        return yield* Effect.provideService(holds(key, origin), SqlClient.SqlClient, sql);
      }),
    }),
  ),
);
