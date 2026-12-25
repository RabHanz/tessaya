// @effect-diagnostics globalDate:off nodeBuiltinImport:off
/**
 * The household's members (ACCOUNTS-IDENTITY-DESIGN I-1). A member's devices are sessions whose subject names them, so
 * revoking a member is a query over sessions T3 already keeps. Admin-class acts need A3, or the owner's yes.
 */
import {
  ADMIN_ASSURANCE,
  askedForYesLine,
  inviteWhat,
  OWNER_MEMBER_ID,
  type Assurance,
  adultOn,
  type ChildLimits,
  HOUSEHOLD_DEFAULTS,
  inQuiet,
  keptAbout,
  manageRefusal,
  memberOfSubject,
  NO_LIMITS,
  quietRange,
  memberSubject,
  type MemberRole,
  type PrincipalRole,
  roleCeiling,
  withinCeiling,
} from "@t3tools/tessaya-shared/household";
import {
  TessayaHouseholdCallResult,
  type TessayaHouseholdCallInput,
  type TessayaHouseholdMember,
  type TessayaProfileLink,
  type TessayaVoiceProfile,
} from "@t3tools/tessaya-contracts";
import {
  mcpClientScopes,
  type AuthClientSession,
  type AuthEnvironmentScope,
} from "@t3tools/contracts";
import * as NodeCrypto from "node:crypto";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import type * as Scope from "effect/Scope";
import * as Random from "effect/Random";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { HttpServerRequest } from "effect/http";

import { EnvironmentAuth } from "../auth/EnvironmentAuth.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { HOME_KEY, JOINED_KEY, makeBrainLink } from "./BrainHost.ts";
import { ownerOpensMemberStores } from "./HouseholdSettings.ts";
import { destroyOf, exportOf, releaseOf } from "./memberData.ts";
import { mergeVoiceProfiles } from "./voiceMerge.ts";
import { DEVICE_CLAIM, TessayaMemoryService } from "./TessayaMemoryService.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import { TessayaPhoneInbox, answerCard } from "./TessayaPhoneInbox.ts";
import { TessayaPrivateMemoryService } from "./TessayaPrivateMemoryService.ts";
import { VoiceForgets } from "./VoiceForgets.ts";
import { MemberPreferences } from "./MemberPreferences.ts";
import { foldSpelling, spellBack } from "@t3tools/tessaya-shared/spelling";
import { presenceReason } from "@t3tools/tessaya-shared/presence";
import { DeviceRegistry } from "../home/DeviceRegistry.ts";
import { noteHere, TessayaPresence } from "./TessayaPresence.ts";
import { TessayaPeople } from "./TessayaPeople.ts";
import {
  keyFromJson,
  keyToJson,
  newChallenge,
  PasskeyError,
  verifyAssertion,
  verifyRegistration,
} from "./passkeys.ts";

/** Who is asking, set by the transport: the member a session or voice acts for, its role if not the member's, and how sure. */
export const HouseholdCaller = Context.Reference<{
  /** Null: nobody known (a guest's voice, an unverified one). */
  readonly member: string | null;
  /** "service" for an agent, token or job acting for its member: it never manages members itself. */
  readonly service?: boolean;
  readonly assurance: Assurance;
  /** The turn read outside content: nothing admin-class is done for it. */
  readonly tainted?: boolean;
  /** How the Record and the owner's ask name who asked ("Tessaya via Tessel", "Sara's phone"). */
  readonly via: string;
  /** The signed-in session it came through: a step-up (PIN, Windows Hello) raises only that session, for a while. */
  readonly session?: string;
  /** The desktop app's own session, the only one that may vouch for Windows Hello. */
  readonly desktop?: boolean;
  /** The page's origin (its `Origin` header): a passkey is for that site. */
  readonly origin?: string;
  /**
   * A vessel's own turn whose device proved itself (a Tessel's key, the desktop app's own session): only it files a
   * voiceprint, so no client or agent can plant a fake voice in the people graph.
   */
  readonly heard?: boolean;
}>("t3/tessaya/TessayaHousehold/HouseholdCaller", {
  defaultValue: () => ({ member: null, assurance: 0, via: "unknown" }),
});

interface Row {
  readonly id: string;
  readonly name: string;
  readonly role: MemberRole;
  readonly machine: number;
  readonly guardians_json: string;
  readonly born: string | null;
  readonly adult_age: number | null;
  readonly created_at: string;
  readonly removed_at: string | null;
  readonly purge_after: string | null;
  readonly consented_at?: string | null;
  readonly limits_json?: string | null;
  readonly export_token?: string | null;
  readonly profile_links_json?: string | null;
}

/** The linked-server tool a forwarded request runs on the home (`household_peer`). */
export const HOUSEHOLD_PEER_TOOL = "household_peer";
/** The linked-server tool that tells a server a member's data was destroyed, so its vessels forget their voice. */
export const VOICE_FORGET_TOOL = "household_voice_forget";
/** Each member's Windows account (`HOST\\user`, lower case) on this server's desktops, for Windows Hello. */
const WINDOWS_KEY = "household.windowsAccounts";
/** A step-up's A3 lasts this long on the session that made it (ACCOUNTS-IDENTITY-DESIGN §3.1). */
export const STEP_UP_MS = 5 * 60_000;
/** How long a server not holding the members keeps the home's answer about who is who. */
const GRANTS_CACHE_MS = 60_000;
const decodeResult = Schema.decodeUnknownOption(TessayaHouseholdCallResult);

/** "Who is around": a device connected now, or within this long. */
const AROUND_MS = 15 * 60_000;
/** How long the owner's approving device has to say yes. */
const ANSWER_WAIT_MS = 10 * 60_000;
const DAY_MS = 86_400_000;

export const MACHINE_WARNING = (name: string) =>
  `${name} will be able to do anything on this computer: every session, terminal, file and provider account here.`;

type Result = TessayaHouseholdCallResult;
// Written only here, from member ids: never malformed.
const guardiansOf = (row: Row): ReadonlyArray<string> =>
  JSON.parse(row.guardians_json) as Array<string>;
// A plain list of strings: a child's guardians, a voice profile's sources.
const guardiansJson = (ids: ReadonlyArray<string>) => JSON.stringify(ids);
// Written only by setLimit: never malformed.
const limitsOf = (row: Row): ChildLimits =>
  row.limits_json == null
    ? NO_LIMITS
    : { ...NO_LIMITS, ...(JSON.parse(row.limits_json) as object) };
const limitsJson = (limits: ChildLimits) => JSON.stringify(limits);
// Written only by linkProfile: never malformed.
const linksOf = (row: Row): ReadonlyArray<TessayaProfileLink> =>
  row.profile_links_json == null
    ? []
    : (JSON.parse(row.profile_links_json) as Array<TessayaProfileLink>);
const linksJson = (links: ReadonlyArray<TessayaProfileLink>) =>
  links.length === 0 ? null : JSON.stringify(links);
const MAX_PROFILE_LINKS = 10;
/** An export link's token is kept only as its hash, so the database alone can't be used to fetch anyone's data. */
const tokenHash = (token: string) => NodeCrypto.createHash("sha256").update(token).digest("hex");
const CLAIM_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
/** A joining device's claim code, as its owner reads it: "ABCD-EFGH". */
const newClaimCode = () => {
  const c = Array.from(
    { length: 8 },
    () => CLAIM_LETTERS[NodeCrypto.randomInt(CLAIM_LETTERS.length)],
  );
  return `${c.slice(0, 4).join("")}-${c.slice(4).join("")}`;
};
/** The code as typed or said: case, spaces and dashes don't matter. */
const claimCode = (typed: string) => typed.toUpperCase().replace(/[^A-Z0-9]/g, "");
const isPasskeyError = Schema.is(PasskeyError);
const accountsJson = (accounts: Readonly<Record<string, string>>) => JSON.stringify(accounts);
/** A passkey ceremony's challenge lasts this long. */
const CHALLENGE_MS = 2 * 60_000;

interface VoiceRow {
  readonly member_id: string;
  readonly model: string;
  readonly name: string;
  readonly kind: "owner" | "saved";
  readonly centroid: string;
  readonly samples: number;
  readonly sources_json: string;
  readonly enrolled_at: string;
  readonly consent_note: string | null;
  readonly version: number;
  readonly updated_at: string;
}
// Written only here, from a decoded profile: never malformed.
const voiceOf = (r: VoiceRow): TessayaVoiceProfile => ({
  id: r.member_id,
  name: r.name,
  kind: r.kind,
  model: r.model,
  centroid: r.centroid,
  samples: r.samples,
  sources: JSON.parse(r.sources_json) as TessayaVoiceProfile["sources"],
  enrolledAt: r.enrolled_at,
  ...(r.consent_note === null ? {} : { consentNote: r.consent_note }),
  version: r.version,
  updatedAt: r.updated_at,
});
const refused = (line: string): Result => ({ status: "refused", line });
const done = (line: string, extra: Omit<Result, "status" | "line"> = {}): Result => ({
  status: "done",
  line,
  ...extra,
});

export class TessayaHousehold extends Context.Service<
  TessayaHousehold,
  {
    /**
     * One request from the window, the phone or a voice tool, as `HouseholdCaller`. On a server whose household lives
     * on a linked server (`setHome`), it is asked there, with the caller.
     */
    readonly call: (input: TessayaHouseholdCallInput) => Effect.Effect<Result>;
    /** The same request answered here, never forwarded: what a linked server's forwarded request runs. */
    readonly callHere: (input: TessayaHouseholdCallInput) => Effect.Effect<Result>;
    /** Runs it as `HouseholdCaller` lifted to A3 while that session's step-up lasts (a card's yes from the phone). */
    readonly lifted: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
    /** A member's role, or null for someone who is not (or no longer) a member. */
    readonly roleOf: (member: string) => Effect.Effect<MemberRole | null>;
    /** What Trust needs of a member: their role and whether they hold the machine grant; null when not a member. */
    readonly grantsOf: (member: string) => Effect.Effect<{
      readonly role: MemberRole;
      readonly machine: boolean;
      readonly name: string;
      /** A child in their quiet hours now: she only talks with them. */
      readonly quietNow?: boolean;
      /** Only these members may they message (a guardian's limit); null: anyone the role allows. */
      readonly messagesTo?: ReadonlyArray<string> | null;
    } | null>;
    /** The linked server holding the household (its label), or null: this one. Also where a desk turn goes (S4c). */
    readonly homeOn: Effect.Effect<string | null>;
    /** Destroys the data of members whose export window ended. */
    readonly purgeDue: Effect.Effect<number>;
    /** A removed member's one-use export link: everything of theirs, once, while their data waits; else None. */
    readonly exportByLink: (
      token: string,
    ) => Effect.Effect<
      Option.Option<Readonly<Record<string, ReadonlyArray<Record<string, unknown>>>>>
    >;
    /** Whether she may keep what is about this person: the owner, or a member who said yes (identity I-4). */
    readonly consented: (person: string) => Effect.Effect<boolean>;
    /** Children whose day has come become adults (identity I-5); their names. */
    readonly growUp: Effect.Effect<ReadonlyArray<string>>;
    /** Each child who just became an adult, with who their guardians were: comms tells them (replays the last few). */
    readonly grownUpdates: Effect.Effect<
      PubSub.Subscription<{
        readonly id: string;
        readonly name: string;
        readonly guardians: ReadonlyArray<string>;
      }>,
      never,
      Scope.Scope
    >;
    /** Another of this home's servers destroyed this member's data: this server's vessels forget their voice too. */
    readonly forgetVoiceHere: (member: string) => Effect.Effect<void>;
    /** On the home: another server's copy of a member's voice, joined to this one; false when it can't be joined. */
    readonly mergeVoice: (profile: TessayaVoiceProfile) => Effect.Effect<boolean>;
    /** Whether this home has the owner's voice enrolled. Not knowing (the home unreachable since the start) is yes. */
    readonly knowsOwnersVoice: Effect.Effect<boolean>;
  }
>()("t3/tessaya/TessayaHousehold") {}

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const auth = yield* EnvironmentAuth;
  const stores = yield* Effect.serviceOption(TessayaPrivateMemoryService);
  const inbox = yield* Effect.serviceOption(TessayaPhoneInbox);
  const links = yield* Effect.serviceOption(PeerLinks.PeerLinks);
  const peerMcp = yield* Effect.serviceOption(PeerMcpClient.PeerMcpClient);
  const people = yield* Effect.serviceOption(TessayaPeople);

  /** The linked server holding the members (its label), or null: this one. */
  const homeOn = Effect.map(
    sql<{ value: string }>`SELECT value FROM fabric_settings WHERE key = ${HOME_KEY}`.pipe(
      Effect.orDie,
    ),
    (rows) => {
      const on = rows[0]?.value;
      return on === undefined || on === "" ? null : on;
    },
  );
  const peerLabels = Option.isNone(links)
    ? Effect.succeed<ReadonlyArray<string>>([])
    : links.value.list.pipe(
        Effect.map((all) => all.filter((l) => l.status !== "expired").map((l) => l.label)),
        Effect.orElseSucceed(() => []),
      );

  /** Asks the home server, as the caller; null when it can't be reached. */
  const askHome = Effect.fn("TessayaHousehold.askHome")(function* (
    on: string,
    input: TessayaHouseholdCallInput,
  ) {
    if (Option.isNone(links) || Option.isNone(peerMcp)) return null;
    const c = yield* HouseholdCaller;
    const link = (yield* links.value.list.pipe(Effect.orElseSucceed(() => []))).find(
      (l) => l.status !== "expired" && l.label === on,
    );
    if (link === undefined) return null;
    const answer = yield* peerMcp.value
      .call({
        environmentId: link.environmentId,
        tool: HOUSEHOLD_PEER_TOOL,
        arguments: {
          input,
          member: c.member,
          service: c.service === true,
          assurance: c.assurance,
          tainted: c.tainted === true,
          via: c.via,
          heard: c.heard === true,
        },
        limits: { runtimeMode: "approval-required", interactionMode: "default" },
        success: Schema.Unknown,
      })
      .pipe(
        Effect.timeout("10 seconds"),
        Effect.option,
        // A peer that breaks rather than answers is as gone as one that never answers.
        Effect.catchCause(() => Effect.succeedNone),
      );
    return Option.isSome(answer) ? Option.getOrNull(decodeResult(answer.value)) : null;
  });
  let grantsCache: {
    readonly at: number;
    readonly members: ReadonlyArray<TessayaHouseholdMember>;
  } | null = null;
  /** Each pending invite's code, kept only in memory and shown only to the owner and admins until it expires. */
  const codes = new Map<string, { readonly code: string; readonly expiresAt: string }>();

  const iso = (ms: number) => new Date(ms).toISOString();
  const rows =
    sql<Row>`SELECT * FROM tessaya_household_members ORDER BY role = 'owner' DESC, created_at`.pipe(
      Effect.orDie,
    );
  const rowOf = (id: string) =>
    Effect.map(sql<Row>`SELECT * FROM tessaya_household_members WHERE id = ${id}`, (r) =>
      Option.fromNullishOr(r[0]),
    ).pipe(Effect.orDie);
  const sessionsOf = (id: string, all: ReadonlyArray<AuthClientSession>) =>
    all.filter((s) => memberOfSubject(s.subject) === id);
  const allSessions = auth.listSessions().pipe(Effect.orDie);

  const roleOf = Effect.fn("TessayaHousehold.roleOf")(function* (member: string) {
    const row = yield* rowOf(member);
    return Option.isSome(row) && row.value.removed_at === null ? row.value.role : null;
  });

  /** A child's limits as they stand now, on the home's clock. */
  const limitsNow = Effect.fn("TessayaHousehold.limitsNow")(function* (
    role: MemberRole,
    limits: ChildLimits,
    guardians: ReadonlyArray<string>,
  ) {
    if (role !== "child") return {};
    const memory = yield* Effect.serviceOption(TessayaMemoryService);
    const zone =
      (Option.isNone(memory) ? null : yield* memory.value.meta("timeZone")) ??
      Intl.DateTimeFormat().resolvedOptions().timeZone;
    const [h, m] = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .format(yield* Clock.currentTimeMillis)
      .split(":")
      .map(Number);
    return {
      quietNow: inQuiet(limits.quiet, (h ?? 0) * 60 + (m ?? 0)),
      messagesTo: limits.messages === "guardians" ? guardians : null,
    };
  });

  const grantsOf = Effect.fn("TessayaHousehold.grantsOf")(function* (member: string) {
    const on = yield* homeOn;
    if (on !== null) {
      const now = yield* Clock.currentTimeMillis;
      if (grantsCache === null || now - grantsCache.at > GRANTS_CACHE_MS) {
        const listed = yield* askHome(on, { op: "list" }).pipe(
          Effect.provideService(HouseholdCaller, {
            member: OWNER_MEMBER_ID,
            service: true,
            assurance: 0,
            via: "another of this home's servers",
          }),
        );
        // An unreachable home names nobody: identity only narrows, so they are treated as a guest until it answers.
        grantsCache = { at: now, members: listed?.members ?? [] };
      }
      const m = grantsCache.members.find((x) => x.id === member && x.state !== "leaving");
      return m === undefined
        ? null
        : {
            role: m.role,
            machine: m.machine,
            name: m.name,
            ...(yield* limitsNow(m.role, m.limits ?? NO_LIMITS, m.guardians)),
          };
    }
    const row = yield* rowOf(member);
    return Option.isSome(row) && row.value.removed_at === null
      ? {
          role: row.value.role,
          machine: row.value.machine === 1,
          name: row.value.name,
          ...(yield* limitsNow(row.value.role, limitsOf(row.value), guardiansOf(row.value))),
        }
      : null;
  });

  const callerRole = Effect.gen(function* () {
    const c = yield* HouseholdCaller;
    if (c.service === true) return "service" as PrincipalRole;
    return c.member === null ? null : yield* roleOf(c.member);
  });

  /** A member's pairing code, capped at their role's ceiling. */
  const pairingFor = Effect.fn("TessayaHousehold.pairingFor")(function* (row: Row) {
    const issued = yield* auth
      .createPairingLink({
        subject: memberSubject(row.id),
        scopes: roleCeiling(row.role, row.machine === 1),
        ttl: Duration.hours(HOUSEHOLD_DEFAULTS.inviteHours),
        label: `${row.name} (${row.role})`,
      })
      .pipe(Effect.orDie);
    const expiresAt = DateTime.formatIso(issued.expiresAt);
    codes.set(row.id, { code: issued.credential, expiresAt });
    return { code: issued.credential, codeExpiresAt: expiresAt };
  });

  /** Ends a member's access: every device whose scopes leave `keep` (all of them when null) and every pending code. */
  const cutAccess = Effect.fn("TessayaHousehold.cutAccess")(function* (
    id: string,
    keep: ReadonlyArray<AuthEnvironmentScope> | null,
  ) {
    for (const s of sessionsOf(id, yield* allSessions))
      if (keep === null || !withinCeiling(s.permissions ?? s.scopes, keep))
        yield* auth.revokeSession(s.sessionId).pipe(Effect.orDie);
    for (const link of yield* auth.listPairingLinks().pipe(Effect.orDie))
      if (link.subject === memberSubject(id))
        if (keep === null || !withinCeiling(link.permissions ?? link.scopes, keep))
          yield* auth.revokePairingLink(link.id).pipe(Effect.orDie);
    if (keep === null) {
      codes.delete(id);
      if (Option.isSome(stores)) yield* stores.value.endLeasesOf(id);
      yield* releaseOf(sql, id);
    }
  });

  const voices = yield* Effect.serviceOption(VoiceForgets);
  const prefs = yield* Effect.serviceOption(MemberPreferences);
  const forgetVoiceHere = (member: string) =>
    Option.isSome(voices) ? voices.value.forget(member) : Effect.void;
  /** Every linked server forgets the member's voice too: its desktop, its devices. A quiet one catches up on its desktop's next check. */
  const forgetOnPeers = Effect.fn("TessayaHousehold.forgetOnPeers")(function* (member: string) {
    if (Option.isNone(links) || Option.isNone(peerMcp)) return;
    const linked = (yield* links.value.list.pipe(Effect.orElseSucceed(() => []))).filter(
      (l) => l.status !== "expired",
    );
    yield* Effect.forEach(
      linked,
      (link) =>
        peerMcp.value
          .call({
            environmentId: link.environmentId,
            tool: VOICE_FORGET_TOOL,
            arguments: { member },
            limits: { runtimeMode: "approval-required", interactionMode: "default" },
            success: Schema.Unknown,
          })
          .pipe(Effect.timeout("10 seconds"), Effect.ignoreCause),
      { concurrency: "unbounded", discard: true },
    );
  });

  /** Every member's shared voice profile, kept here (the home). */
  const voicesHere = Effect.map(
    sql<VoiceRow>`SELECT v.* FROM tessaya_voice_profiles v JOIN tessaya_household_members m ON m.id = v.member_id WHERE m.removed_at IS NULL ORDER BY v.member_id`.pipe(
      Effect.orDie,
    ),
    (rows) => rows.map(voiceOf),
  );
  const writeVoice = (p: Omit<TessayaVoiceProfile, "updatedAt">, name: string, now: string) =>
    sql`INSERT INTO tessaya_voice_profiles ${sql.insert({
      member_id: p.id,
      model: p.model,
      // His member name: a vessel sends a placeholder ("Owner" from the room, "You" from the desktop).
      name,
      kind: p.kind,
      centroid: p.centroid,
      samples: p.samples,
      sources_json: guardiansJson(p.sources),
      enrolled_at: p.enrolledAt,
      consent_note: p.consentNote ?? null,
      version: p.version,
      updated_at: now,
    })} ON CONFLICT (member_id, model) DO UPDATE SET name = excluded.name, kind = excluded.kind, centroid = excluded.centroid, samples = excluded.samples, sources_json = excluded.sources_json, enrolled_at = excluded.enrolled_at, consent_note = excluded.consent_note, version = excluded.version, updated_at = excluded.updated_at`.pipe(
      Effect.orDie,
    );
  /** On the home: another server's copy of a member's voice, joined to the one here with nothing dropped. */
  const mergeVoice = Effect.fn("TessayaHousehold.mergeVoice")(function* (p: TessayaVoiceProfile) {
    const target = yield* rowOf(p.id);
    if (Option.isNone(target) || target.value.removed_at !== null) return false;
    const existing =
      (yield* sql<VoiceRow>`SELECT * FROM tessaya_voice_profiles WHERE member_id = ${p.id} AND model = ${p.model}`.pipe(
        Effect.orDie,
      ))[0];
    const joined =
      existing === undefined ? { ...p, version: 1 } : mergeVoiceProfiles(voiceOf(existing), p);
    if (joined === null) return false;
    if (existing === undefined || joined.version !== existing.version) {
      yield* writeVoice(joined, target.value.name, iso(yield* Clock.currentTimeMillis));
      yield* shareVoices;
    }
    return true;
  });
  /**
   * A worker's own voice rows, from before one home (21 Nov: the laptop's 61 samples): each goes to the home once,
   * queued in order while it is away, then leaves this server, which reads the home's from then on.
   */
  const moveVoicesUp = Effect.gen(function* () {
    if ((yield* homeOn) === null) return;
    const kept = yield* sql<VoiceRow>`SELECT * FROM tessaya_voice_profiles`.pipe(
      Effect.orElseSucceed((): ReadonlyArray<VoiceRow> => []),
    );
    if (kept.length === 0) return;
    const brain = yield* makeBrainLink;
    for (const r of kept) {
      yield* brain.sendOrQueue("voiceMerge", { profile: voiceOf(r) });
      yield* sql`DELETE FROM tessaya_voice_profiles WHERE member_id = ${r.member_id} AND model = ${r.model}`.pipe(
        Effect.ignore,
      );
    }
  }).pipe(Effect.withSpan("TessayaHousehold.moveVoicesUp"));
  /** The voices the home last told this server of, where the members live elsewhere; null until it answered. */
  let toldVoices: ReadonlyArray<TessayaVoiceProfile> | null = null;
  /** Every vessel here gets the profiles: from this server's table, or from the home where the members live elsewhere. */
  const shareVoices = Effect.gen(function* () {
    if (Option.isNone(voices)) return;
    const on = yield* homeOn;
    const list =
      on === null
        ? yield* voicesHere
        : ((yield* askHome(on, { op: "voices" }).pipe(
            Effect.provideService(HouseholdCaller, {
              member: OWNER_MEMBER_ID,
              service: true,
              assurance: 0,
              via: "another of this home's servers",
            }),
          ))?.voices ?? null);
    // An unreachable home leaves every vessel with what it has.
    if (list === null) return;
    toldVoices = list;
    yield* voices.value.setProfiles(list);
  }).pipe(Effect.withSpan("TessayaHousehold.shareVoices"));

  const knowsOwnersVoice = Effect.gen(function* () {
    const here =
      yield* sql`SELECT 1 FROM tessaya_voice_profiles WHERE member_id = ${OWNER_MEMBER_ID} LIMIT 1`;
    if (here.length > 0) return true;
    if ((yield* homeOn) === null) return false;
    return toldVoices === null || toldVoices.some((v) => v.id === OWNER_MEMBER_ID);
  }).pipe(
    Effect.catchCause(() => Effect.succeed(true)),
    Effect.withSpan("TessayaHousehold.knowsOwnersVoice"),
  );

  const purge = Effect.fn("TessayaHousehold.purge")(function* (row: Row) {
    // A guest pass that ran out was never removed: its devices sign out here.
    yield* cutAccess(row.id, null);
    if (Option.isSome(stores)) yield* stores.value.shred(row.id);
    yield* destroyOf(sql, row.id);
    yield* shareVoices;
    // Their voice print is theirs too (design §5.1): every vessel here and on every linked server forgets it.
    yield* forgetVoiceHere(row.id);
    yield* forgetOnPeers(row.id);
  });

  const purgeDue = Effect.gen(function* () {
    const now = iso(yield* Clock.currentTimeMillis);
    let n = 0;
    for (const row of yield* rows)
      if (row.purge_after !== null && row.purge_after <= now) {
        yield* purge(row);
        n++;
      }
    return n;
  });

  /**
   * On the day a child reaches their age (16 unless a guardian set 10 to 25), they become an adult: guardians end, and
   * the owner's copy of their store's key goes unless this home opens every adult's store (choice 1).
   */
  const exportByLink = Effect.fn("TessayaHousehold.exportByLink")(function* (token: string) {
    if (!/^[A-Za-z0-9_-]{32}$/.test(token)) return Option.none();
    const now = iso(yield* Clock.currentTimeMillis);
    const [row] = yield* sql<Row>`
      SELECT * FROM tessaya_household_members
      WHERE export_token = ${tokenHash(token)} AND removed_at IS NOT NULL AND purge_after > ${now}`.pipe(
      Effect.orDie,
    );
    if (row === undefined) return Option.none();
    yield* sql`UPDATE tessaya_household_members SET export_token = NULL WHERE id = ${row.id}`.pipe(
      Effect.orDie,
    );
    return Option.some(yield* exportOf(sql, row.id));
  });

  const consented = Effect.fn("TessayaHousehold.consented")(function* (person: string) {
    const row = yield* rowOf(person);
    return (
      Option.isSome(row) &&
      row.value.removed_at === null &&
      (row.value.role === "owner" || (row.value.consented_at ?? null) !== null)
    );
  });

  const grown = yield* PubSub.unbounded<{
    readonly id: string;
    readonly name: string;
    readonly guardians: ReadonlyArray<string>;
  }>({ replay: 16 });
  const growUp = Effect.gen(function* () {
    const today = iso(yield* Clock.currentTimeMillis).slice(0, 10);
    const opens = yield* ownerOpensMemberStores;
    const names: Array<string> = [];
    for (const row of yield* rows) {
      if (row.role !== "child" || row.removed_at !== null) continue;
      const day = adultOn(row.born, row.adult_age ?? HOUSEHOLD_DEFAULTS.childAdultAge);
      if (day === null || day > today) continue;
      yield* sql`UPDATE tessaya_household_members SET role = 'adult', guardians_json = '[]' WHERE id = ${row.id}`.pipe(
        Effect.orDie,
      );
      if (!opens && Option.isSome(stores)) yield* stores.value.sealFromOwner(row.id);
      yield* Effect.logInfo("household: a child became an adult", { member: row.id });
      yield* PubSub.publish(grown, { id: row.id, name: row.name, guardians: guardiansOf(row) });
      // Their guardian hears it on their phone; the store's rule is said plainly.
      if (Option.isSome(inbox))
        yield* inbox.value.mirror({
          id: `household-grown-${row.id}`,
          title: `${row.name} is an adult in this home today`,
          detail: opens
            ? `${row.name} has no guardians or limits now. As this home is set up, you can still open their private memories; they are told so.`
            : `${row.name} has no guardians or limits now, and their private memories are theirs alone: only their own PIN opens them.`,
          buttons: ["OK"],
          yes: 0,
          cancel: 0,
        });
      names.push(row.name);
    }
    return names;
  });

  const windowsAccounts = Effect.map(
    sql<{ value: string }>`SELECT value FROM fabric_settings WHERE key = ${WINDOWS_KEY}`.pipe(
      Effect.orDie,
    ),
    (rows): Record<string, string> => {
      try {
        const parsed: unknown = JSON.parse(rows[0]?.value ?? "{}");
        return typeof parsed === "object" && parsed !== null
          ? (Object.fromEntries(
              Object.entries(parsed).filter(([, v]) => typeof v === "string"),
            ) as Record<string, string>)
          : {};
      } catch {
        return {};
      }
    },
  );

  const saveWindowsAccounts = (next: Readonly<Record<string, string>>) =>
    sql`INSERT INTO fabric_settings (key, value) VALUES (${WINDOWS_KEY}, ${accountsJson(next)}) ON CONFLICT (key) DO UPDATE SET value = excluded.value`.pipe(
      Effect.orDie,
    );

  const list = Effect.gen(function* () {
    const c = yield* HouseholdCaller;
    const role = yield* callerRole;
    const manager = role === "owner" || role === "admin";
    const sessions = yield* allSessions;
    const windows = yield* windowsAccounts;
    // A code shows only while its pairing is unspent and unexpired.
    const pending = new Set(
      (yield* auth.listPairingLinks().pipe(Effect.orDie)).map((l) => l.subject),
    );
    return (yield* rows).map((row): TessayaHouseholdMember => {
      const mine = sessionsOf(row.id, sessions);
      const code = codes.get(row.id);
      const live = code !== undefined && pending.has(memberSubject(row.id)) ? code : undefined;
      const shown = manager || c.member === row.id;
      return {
        id: row.id,
        name: row.name,
        role: row.role,
        state:
          row.removed_at !== null
            ? "leaving"
            : mine.length === 0 && live !== undefined
              ? "invited"
              : "active",
        machine: row.machine === 1,
        guardians: guardiansOf(row),
        adultAge:
          row.role === "child"
            ? (row.adult_age ?? HOUSEHOLD_DEFAULTS.childAdultAge)
            : row.adult_age,
        born: shown ? row.born : null,
        devices: mine.length,
        connected: mine.some((s) => s.connected),
        inviteCode: manager && live !== undefined ? live.code : null,
        inviteExpiresAt: manager && live !== undefined ? live.expiresAt : null,
        purgeAfter: row.purge_after,
        you: c.member === row.id,
        ...(manager || c.member === row.id ? { windowsAccount: windows[row.id] ?? null } : {}),
        // A limit is seen by everyone in the home, the child included: the way to see it, beside the way out.
        ...(row.role === "child" ? { limits: limitsOf(row) } : {}),
      };
    });
  });

  const home = Effect.gen(function* () {
    const sessions = yield* allSessions;
    const now = yield* Clock.currentTimeMillis;
    const around = (yield* rows).flatMap((row) => {
      if (row.removed_at !== null) return [];
      const mine = sessionsOf(row.id, sessions);
      const connected = mine.filter((s) => s.connected).length;
      const last = Math.max(
        ...mine.map((s) =>
          s.lastConnectedAt === null ? 0 : DateTime.toEpochMillis(s.lastConnectedAt),
        ),
      );
      if (connected === 0 && now - last >= AROUND_MS) return [];
      const minutesAgo = connected > 0 ? 0 : Math.floor((now - last) / 60_000);
      return [{ id: row.id, name: row.name, connected, minutesAgo }];
    });
    // Where each member likely is and why, for Settings (B-043): their devices plus every vessel's signals.
    const store = yield* Effect.serviceOption(TessayaPresence);
    const registry = yield* Effect.serviceOption(DeviceRegistry);
    const names = new Map(
      (Option.isNone(registry) ? [] : yield* registry.value.list).map((d) => [d.deviceId, d.name]),
    );
    const named = new Map(
      (yield* rows).filter((r) => r.removed_at === null).map((r) => [r.id, r.name]),
    );
    const presence = Option.isNone(store)
      ? []
      : (yield* store.value.estimate(
          around.map((d) => ({
            member: d.id,
            source: "device",
            vessel: null,
            at: now - d.minutesAgo * 60_000,
          })),
        )).members.flatMap((p) => {
          const name = named.get(p.member);
          if (name === undefined) return [];
          const where = (v: string | null) => (v === null ? null : (names.get(v) ?? v));
          return [
            {
              id: p.member,
              name,
              confidence: Math.round(p.confidence * 100) / 100,
              nearest:
                p.nearest === null
                  ? null
                  : {
                      name: where(p.nearest.vessel) ?? p.nearest.vessel,
                      confidence: Math.round(p.nearest.confidence * 100) / 100,
                    },
              reasons: p.evidence.map((e) => presenceReason(e, where(e.vessel))),
            },
          ];
        });
    return done(
      around.length === 0
        ? "Nobody's devices are connected right now."
        : `Around now, by their devices: ${around.map((r) => r.name).join(", ")}.`,
      { around, presence },
    );
  });

  /**
   * Runs an admin-class act: refused when the caller's role may not, done now at A3, otherwise sent to the owner's
   * approving device and done on a yes.
   */
  const adminAct = Effect.fn("TessayaHousehold.adminAct")(function* (
    refusal: string | null,
    what: string,
    act: Effect.Effect<Result>,
  ) {
    const c = yield* HouseholdCaller;
    if (refusal !== null) return refused(refusal);
    if (c.tainted === true)
      return refused("Members can't be changed from a turn that read outside content.");
    if (c.assurance >= ADMIN_ASSURANCE) return yield* act;
    if (Option.isNone(inbox))
      return refused(`${what} needs a yes on the owner's device, and nothing here can ask.`);
    const id = `household-${yield* Clock.currentTimeMillis}-${yield* Random.nextIntBetween(0, 1e6)}`;
    yield* inbox.value.mirror({
      id,
      title: "Tessaya wants to change who lives here",
      detail: `${what}. Asked by ${c.via}.`,
      buttons: ["Yes", "No"],
      yes: 0,
      cancel: 1,
      needs: "cloud-approve",
    });
    yield* inbox.value.promptAnswer(id).pipe(
      Effect.repeat({ schedule: Schedule.spaced("2 seconds"), until: (a) => a !== null }),
      Effect.timeoutOption(`${ANSWER_WAIT_MS} millis`),
      Effect.flatMap((answer) => (Option.isSome(answer) && answer.value === 0 ? act : Effect.void)),
      Effect.ignore,
      Effect.forkDetach,
    );
    return { status: "asked", line: askedForYesLine(what) } satisfies Result;
  });

  const target = Effect.fn("TessayaHousehold.target")(function* (id: string) {
    const row = yield* rowOf(id);
    return Option.isSome(row) ? row.value : null;
  });

  /** Sessions a member stepped up on (PIN or Windows Hello): A3 until then, on that session only. */
  const leases = new Map<string, { readonly member: string; readonly until: number }>();
  const withLease = Effect.fn("TessayaHousehold.withLease")(function* <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) {
    const c = yield* HouseholdCaller;
    const lease = c.session === undefined ? undefined : leases.get(c.session);
    const now = yield* Clock.currentTimeMillis;
    if (lease === undefined || lease.member !== c.member || lease.until <= now || c.assurance >= 3)
      return yield* effect;
    return yield* Effect.provideService(effect, HouseholdCaller, { ...c, assurance: 3 });
  });

  /** Each session's one open passkey ceremony: its challenge, what for, and until when. */
  const challenges = new Map<
    string,
    { readonly challenge: string; readonly purpose: "register" | "stepUp"; readonly until: number }
  >();
  const siteOf = (origin: string | undefined) => {
    try {
      return origin === undefined ? null : { origin, rpId: new URL(origin).hostname };
    } catch {
      return null;
    }
  };
  /** The challenge this session asked for, used once. */
  const takeChallenge = Effect.fn("TessayaHousehold.takeChallenge")(function* (
    session: string,
    purpose: "register" | "stepUp",
  ) {
    const open = challenges.get(session);
    challenges.delete(session);
    const now = yield* Clock.currentTimeMillis;
    return open !== undefined && open.purpose === purpose && open.until > now
      ? open.challenge
      : null;
  });
  const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, "base64url"));

  const passkeyStepUp = Effect.fn("TessayaHousehold.passkeyStepUp")(function* (
    member: string,
    session: string,
    origin: string | undefined,
    answer: {
      readonly credentialId: string;
      readonly clientDataJSON: string;
      readonly authenticatorData: string;
      readonly signature: string;
    },
  ) {
    const site = siteOf(origin);
    const challenge = yield* takeChallenge(session, "stepUp");
    if (site === null || challenge === null)
      return "Ask for a fresh passkey request and try again.";
    const rows = yield* sql<{
      public_key_jwk: string;
      alg: number;
      sign_count: number;
      rp_id: string;
    }>`
      SELECT public_key_jwk, alg, sign_count, rp_id FROM tessaya_member_passkeys
      WHERE credential_id = ${answer.credentialId} AND member_id = ${member}
    `.pipe(Effect.orDie);
    const key = rows[0];
    if (key === undefined || key.rp_id !== site.rpId)
      return "That passkey isn't one of yours here.";
    const checked = yield* Effect.try({
      try: () =>
        verifyAssertion(
          {
            clientDataJSON: bytes(answer.clientDataJSON),
            authenticatorData: bytes(answer.authenticatorData),
            signature: bytes(answer.signature),
          },
          { challenge, ...site },
          {
            jwk: keyFromJson(key.public_key_jwk),
            alg: key.alg,
            signCount: key.sign_count,
          },
        ),
      catch: (e) => (isPasskeyError(e) ? e.message : "That passkey's answer is not valid."),
    }).pipe(
      Effect.map((r) => ({ ok: true as const, signCount: r.signCount })),
      Effect.catch((why) => Effect.succeed({ ok: false as const, why })),
    );
    if (!checked.ok) return checked.why;
    const now = iso(yield* Clock.currentTimeMillis);
    yield* sql`UPDATE tessaya_member_passkeys SET sign_count = ${checked.signCount}, last_used_at = ${now} WHERE credential_id = ${answer.credentialId}`.pipe(
      Effect.orDie,
    );
    return null;
  });

  /**
   * A step-up on this session: their PIN typed on their own device, or Windows Hello on a desktop whose Windows account
   * is mapped to exactly one member (on a shared account Hello says only that someone enrolled there is present).
   */
  const stepUp = Effect.fn("TessayaHousehold.stepUp")(function* (input: {
    readonly pin?: string | undefined;
    readonly hello?: string | undefined;
    readonly passkey?:
      | {
          readonly credentialId: string;
          readonly clientDataJSON: string;
          readonly authenticatorData: string;
          readonly signature: string;
        }
      | undefined;
  }) {
    const c = yield* HouseholdCaller;
    if (c.member === null || c.service === true || c.session === undefined)
      return refused("Only a member's own signed-in device can confirm it's them.");
    const now = yield* Clock.currentTimeMillis;
    if (input.hello !== undefined) {
      if (c.desktop !== true)
        return refused("Only Tessaya's desktop app can vouch for Windows Hello.");
      const account = input.hello.toLowerCase();
      const accounts = yield* windowsAccounts;
      const people = (yield* rows).filter((r) => r.removed_at === null && r.machine !== 1);
      // Nobody mapped yet and the owner is the only person here: his desktop's account is his, kept from now on.
      const [only] = people;
      if (
        Object.keys(accounts).length === 0 &&
        people.length === 1 &&
        only?.id === c.member &&
        only.role === "owner"
      )
        yield* saveWindowsAccounts({ [only.id]: account });
      const holders = Object.entries(yield* windowsAccounts)
        .filter(([, a]) => a === account)
        .map(([m]) => m);
      if (holders.length !== 1 || holders[0] !== c.member)
        return refused(
          holders.length > 1
            ? "This Windows account is shared, so Windows Hello can't say which of you it is."
            : "This Windows account isn't set as yours in Household, so Windows Hello can't confirm it's you.",
        );
    } else if (input.passkey !== undefined) {
      const why = yield* passkeyStepUp(c.member, c.session, c.origin, input.passkey);
      if (why !== null) return refused(why);
    } else if (input.pin !== undefined) {
      if (Option.isNone(stores)) return refused("PINs aren't kept on this server.");
      const right = yield* stores.value
        .checkPin(c.member, input.pin)
        .pipe(Effect.catch((e) => Effect.succeed(e.reason)));
      if (right !== true) return refused(right === false ? "That PIN is not right." : right);
    } else return refused("Type your PIN, or use Windows Hello.");
    leases.set(c.session, { member: c.member, until: now + STEP_UP_MS });
    return done("Thanks, that's you. For the next 5 minutes this device can do what needs you.");
  });

  /** A member's own passkeys on their own signed-in device: ask for a challenge, keep a new one, or remove one. */
  const passkeys = Effect.fn("TessayaHousehold.passkeys")(function* (
    input: Extract<
      TessayaHouseholdCallInput,
      { readonly op: "passkeyOptions" | "passkeyRegister" | "passkeyRemove" }
    >,
  ) {
    const c = yield* HouseholdCaller;
    if (c.member === null || c.service === true || c.session === undefined)
      return refused("Only a member's own signed-in device can hold their passkeys.");
    const member = c.member;
    if (input.op === "passkeyRemove") {
      yield* sql`DELETE FROM tessaya_member_passkeys WHERE credential_id = ${input.credentialId} AND member_id = ${member}`.pipe(
        Effect.orDie,
      );
      return done("Removed that passkey.");
    }
    const site = siteOf(c.origin);
    if (site === null) return refused("Passkeys work from Tessaya's page in a browser.");
    if (input.op === "passkeyOptions") {
      const challenge = newChallenge();
      challenges.set(c.session, {
        challenge,
        purpose: input.purpose,
        until: (yield* Clock.currentTimeMillis) + CHALLENGE_MS,
      });
      const keys = yield* sql<{ credential_id: string; label: string }>`
        SELECT credential_id, label FROM tessaya_member_passkeys WHERE member_id = ${member} AND rp_id = ${site.rpId}
      `.pipe(Effect.orDie);
      const row = yield* target(member);
      return done("", {
        passkey: {
          challenge,
          rpId: site.rpId,
          userId: Buffer.from(member).toString("base64url"),
          userName: row?.name ?? member,
          keys: keys.map((k) => ({ id: k.credential_id, label: k.label })),
        },
      });
    }
    const challenge = yield* takeChallenge(c.session, "register");
    if (challenge === null) return refused("Ask for a fresh passkey request and try again.");
    const made = yield* Effect.try({
      try: () =>
        verifyRegistration(
          {
            clientDataJSON: bytes(input.clientDataJSON),
            attestationObject: bytes(input.attestationObject),
          },
          { challenge, ...site },
        ),
      catch: (e) => (isPasskeyError(e) ? e.message : "That passkey's answer is not valid."),
    }).pipe(
      Effect.map((key) => ({ ok: true as const, key })),
      Effect.catch((why) => Effect.succeed({ ok: false as const, why })),
    );
    if (!made.ok) return refused(made.why);
    const label = input.label.trim() === "" ? "Passkey" : input.label.trim();
    yield* sql`
      INSERT INTO tessaya_member_passkeys (credential_id, member_id, rp_id, public_key_jwk, alg, sign_count, label, created_at)
      VALUES (${made.key.credentialId}, ${member}, ${site.rpId}, ${keyToJson(made.key.jwk)}, ${made.key.alg}, ${made.key.signCount}, ${label}, ${iso(yield* Clock.currentTimeMillis)})
      ON CONFLICT (credential_id) DO NOTHING
    `.pipe(Effect.orDie);
    return done(`Added ${label}. It can confirm it's you on this device.`);
  });

  /** Presence and vessels are this server's own (B-043), even when the members live on another. */
  const local = Effect.fn("TessayaHousehold.local")(function* (
    input: Extract<TessayaHouseholdCallInput, { op: "here" | "setVesselMember" }>,
  ) {
    const c = yield* HouseholdCaller;
    const role = yield* callerRole;
    if (c.member === null || role === null || role === "guest")
      return refused("Only members of this home can do that.");
    if (input.op === "setVesselMember") {
      if (role !== "owner" && role !== "admin")
        return refused("Only the owner or an admin can say whose a vessel is.");
      const registry = yield* Effect.serviceOption(DeviceRegistry);
      const owned =
        Option.isSome(registry) && (yield* registry.value.setMember(input.vessel, input.member));
      return owned ? done("Done.") : refused("That's not a room vessel on this server.");
    }
    const why = yield* noteHere(c.member, input.signal, input.vessel ?? null);
    return why === null ? done("") : refused(why);
  });

  const call = Effect.fn("TessayaHousehold.call")(function* (input: TessayaHouseholdCallInput) {
    // A step-up belongs to this server's session; everything else carries the session's lease.
    if (input.op === "stepUp") return yield* stepUp(input);
    if (input.op === "here" || input.op === "setVesselMember") return yield* local(input);
    if (
      input.op === "passkeyOptions" ||
      input.op === "passkeyRegister" ||
      input.op === "passkeyRemove"
    )
      return yield* passkeys(input);
    return yield* withLease(callThere(input));
  });
  const callThere = Effect.fn("TessayaHousehold.callThere")(function* (
    input: TessayaHouseholdCallInput,
  ) {
    const on = input.op === "setHome" ? null : yield* homeOn;
    if (on === null) return yield* callHere(input);
    const there = yield* askHome(on, input);
    grantsCache = null;
    return there ?? refused(`This home's members live on ${on}, which can't be reached right now.`);
  });

  const callHere = Effect.fn("TessayaHousehold.callHere")(function* (
    input: TessayaHouseholdCallInput,
  ) {
    const c = yield* HouseholdCaller;
    const role = yield* callerRole;
    if (input.op === "peopleObserve" && c.heard !== true)
      return refused("Only a vessel's own turn files a voice.");
    // People answers guests too ("I'm Ali", "forget me"): it decides by role itself (HOUSEHOLD-DESIGN §11).
    if (
      input.op === "peopleObserve" ||
      input.op === "peopleList" ||
      input.op === "peopleWho" ||
      input.op === "peopleIntroduce" ||
      input.op === "peopleForgetMe" ||
      input.op === "peopleManage"
    )
      return Option.isNone(people)
        ? refused("People aren't kept on this server.")
        : yield* people.value.call(input, {
            role,
            assurance: c.assurance,
            tainted: c.tainted,
          });
    const whoAmI = Effect.gen(function* () {
      const row = c.member === null || c.service === true ? null : yield* target(c.member);
      const me = row !== null && row.removed_at === null ? row : null;
      const asRole = me?.role ?? "guest";
      const { kept, seenBy } = keptAbout(asRole, yield* ownerOpensMemberStores);
      const sure = c.assurance >= 3 ? "confirmed" : c.assurance === 2 ? "sure" : "fairly sure";
      const links = me === null ? [] : linksOf(me);
      return done(
        me === null
          ? "Your voice didn't match anyone's on this turn, so you're a guest here for now: nothing you say is kept. Voice ID judges each turn afresh, so this says nothing about whether a voice profile exists."
          : `You're ${me.name}, ${asRole === "adult" || asRole === "admin" || asRole === "owner" ? "an" : "a"} ${asRole} here; I'm ${sure} it's you.${
              links.length === 0
                ? ""
                : ` Your profile here is linked to ${links.map((l) => l.home).join(" and ")}; copying your voice or preferences between them is done on your phone.`
            }`,
        {
          you: {
            id: me?.id ?? null,
            name: me?.name ?? null,
            role: asRole,
            assurance: c.assurance,
            kept,
            seenBy,
            consented: (me?.consented_at ?? null) !== null,
            links,
          },
        },
      );
    });
    if (input.op === "whoAmI") return yield* whoAmI;
    // Guests, unknown voices and removed members see nothing of who lives here.
    if (role === null || role === "guest")
      return refused("Only members of this home can see that.");
    yield* purgeDue;
    switch (input.op) {
      case "consent": {
        // Their own yes, in their own voice or on their own device: nobody says it for them.
        if (c.member === null || c.service === true || c.assurance < 2)
          return refused(
            "Only you can say yes to what I keep about you, and I need to be sure it's you.",
          );
        const at = input.yes ? iso(yield* Clock.currentTimeMillis) : null;
        yield* sql`UPDATE tessaya_household_members SET consented_at = ${at} WHERE id = ${c.member}`.pipe(
          Effect.orDie,
        );
        return done(
          input.yes
            ? "Thank you. You can ask me what I keep about you any time, or take this back."
            : "Taken back. Say yes again whenever you're ready.",
        );
      }
      case "claimDevice": {
        // Their own, from their own device, confirmed it's them (A3), with the code only the device's owner was shown.
        if (c.member === null || c.service === true)
          return refused("Only you can bring in your device's memories, from your own device.");
        if (c.assurance < 3 || c.tainted === true)
          return refused("Confirm it's you on this device first, with your PIN or passkey.");
        const memory = yield* Effect.serviceOption(TessayaMemoryService);
        if (Option.isNone(memory)) return refused("Memories aren't kept on this server.");
        const key = `${DEVICE_CLAIM}${tokenHash(claimCode(input.code))}`;
        const device = yield* memory.value.meta(key);
        if (device === null || device === "")
          return refused(
            "That code doesn't match a device waiting here. Check it on the device, or join this home again there for a new one.",
          );
        const placed = yield* memory.value.resolveUnsure({
          person: c.member,
          how: "device",
          heldFrom: device,
        });
        yield* memory.value.setMeta(key, "");
        return done(
          placed.length === 0
            ? "Your device had nothing of its own to bring in."
            : `Brought in ${placed.length} ${placed.length === 1 ? "memory" : "memories"} from your device; each says where it came from.`,
        );
      }
      case "linkProfile":
      case "unlinkProfile":
      case "myVoice": {
        // Hers alone, from her own device, confirmed it's her (A3): by voice she is told to use her phone.
        if (c.member === null || c.service === true)
          return refused("Only you can link your profiles, from your own phone.");
        if (c.assurance < 3 || c.tainted === true)
          return refused(
            "Do that on your phone: it needs you to confirm it's you there, with your PIN or passkey.",
          );
        const me = yield* target(c.member);
        if (me === null) return refused("Only a member of this home links a profile here.");
        if (input.op === "myVoice")
          return done("", { voices: (yield* voicesHere).filter((v) => v.id === me.id) });
        const home = input.home.trim();
        if (home === "") return refused("Say which home it is.");
        const others = linksOf(me).filter((l) => l.home.toLowerCase() !== home.toLowerCase());
        if (input.op === "linkProfile" && others.length >= MAX_PROFILE_LINKS)
          return refused(`You can link up to ${MAX_PROFILE_LINKS} other homes.`);
        const next =
          input.op === "unlinkProfile"
            ? others
            : [
                ...others,
                {
                  home,
                  member: input.member,
                  environmentId: input.environmentId,
                  linkedAt: iso(yield* Clock.currentTimeMillis),
                },
              ];
        yield* sql`UPDATE tessaya_household_members SET profile_links_json = ${linksJson(next)} WHERE id = ${me.id}`.pipe(
          Effect.orDie,
        );
        return done(
          input.op === "linkProfile"
            ? `Linked: you're the same person in ${home}. Your memories stay in each home.`
            : `Unlinked from ${home} here.`,
        );
      }
      case "exportMine": {
        // Their own, from their own device, confirmed it's them (A3): it is everything the home keeps about them.
        if (c.member === null || c.service === true)
          return refused("Only you can export your data, from your own device.");
        if (c.assurance < 3)
          return refused("Confirm it's you on this device first, with your PIN or passkey.");
        return done(
          "Here is everything this home keeps about you, apart from your private memories.",
          {
            export: yield* exportOf(sql, c.member),
          },
        );
      }
      case "list":
        return done("", {
          members: yield* list,
          homeOn: yield* homeOn,
          peers: yield* peerLabels,
          ownerOpensStores: yield* ownerOpensMemberStores,
        });
      case "home":
        return yield* home;
      case "here":
      case "setVesselMember":
        return yield* local(input);
      case "invite": {
        // "Zayd, Z-A-Y-D": kept as spelled, said back once, and taught to her voice.
        const spelled = foldSpelling(input.name.trim());
        const name = spelled.text.slice(0, 60);
        if (name === "") return refused("Say their name.");
        if (
          input.until !== undefined &&
          (input.role !== "guest" || !/^\d{4}-\d{2}-\d{2}$/.test(input.until))
        )
          return refused("Only a guest pass has an end day, given as a date.");
        if (Option.isSome(prefs)) yield* prefs.value.teach(spelled.names);
        const what = inviteWhat(name, input.role);
        return yield* adminAct(
          manageRefusal(role, null, input.role),
          what,
          Effect.gen(function* () {
            const id = `${
              name
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, "-")
                .replace(/^-|-$/g, "") || "member"
            }-${(yield* Random.nextIntBetween(0, 0xffffff)).toString(16)}`;
            const now = iso(yield* Clock.currentTimeMillis);
            const row: Row = {
              id,
              name: name,
              role: input.role,
              machine: 0,
              // A child's guardian is the adult who added them.
              guardians_json: guardiansJson(
                input.role === "child" && c.member !== null ? [c.member] : [],
              ),
              born: input.born ?? null,
              adult_age: input.adultAge ?? null,
              created_at: now,
              removed_at: null,
              // A guest pass ends after its last day: then it and everything of it go, as "remove now".
              purge_after: input.until === undefined ? null : `${input.until}T23:59:59.999Z`,
            };
            yield* sql`INSERT INTO tessaya_household_members ${sql.insert({ ...row })}`.pipe(
              Effect.orDie,
            );
            const pairing = yield* pairingFor(row);
            return done(
              `Added ${name}${input.until === undefined ? "" : ` as a guest until ${input.until}`}.${spellBack(spelled.names)} Their code ${pairing.code} pairs their phone for ${HOUSEHOLD_DEFAULTS.inviteHours} hours; then they enrol their voice.`,
              pairing,
            );
          }),
        );
      }
      case "pair": {
        const row = yield* target(input.id);
        if (row === null || row.removed_at !== null) return refused("No member has that id.");
        const self = c.member === row.id && c.service !== true && c.assurance >= 2;
        const make = Effect.map(pairingFor(row), (p) =>
          done(`A new code for ${row.name}'s device: ${p.code}.`, p),
        );
        return self
          ? yield* make
          : yield* adminAct(
              manageRefusal(role, row.role, null),
              `Pair a new device for ${row.name}`,
              make,
            );
      }
      case "stepUp":
        return yield* stepUp(input);
      case "passkeyOptions":
      case "passkeyRegister":
      case "passkeyRemove":
        return yield* passkeys(input);
      case "setWindowsAccount": {
        const row = yield* target(input.id);
        if (row === null || row.removed_at !== null) return refused("No member has that id.");
        const account = input.account?.trim().toLowerCase() ?? null;
        const save = Effect.gen(function* () {
          const next = { ...(yield* windowsAccounts) };
          if (account === null) delete next[row.id];
          else next[row.id] = account;
          yield* saveWindowsAccounts(next);
          return done(
            account === null
              ? `Windows Hello no longer confirms ${row.name}.`
              : `Windows Hello on ${account} now confirms it's ${row.name}.`,
          );
        });
        // Choosing who Windows Hello proves is admin-class: the owner's yes on their device, or A3 already.
        return yield* adminAct(
          row.role === "owner"
            ? role === "owner"
              ? null
              : "Only the owner chooses what confirms it's the owner."
            : manageRefusal(role, row.role, null),
          account === null
            ? `Stop Windows Hello confirming ${row.name}`
            : `Let Windows Hello on ${account} confirm it's ${row.name}`,
          save,
        );
      }
      case "rename": {
        const row = yield* target(input.id);
        if (row === null || row.removed_at !== null) return refused("No member has that id.");
        const spelled = foldSpelling(input.name.trim());
        const name = spelled.text.slice(0, 60);
        if (name === "") return refused("Say their name.");
        const rename = Effect.gen(function* () {
          if (Option.isSome(prefs)) yield* prefs.value.teach(spelled.names);
          yield* sql`UPDATE tessaya_household_members SET name = ${name} WHERE id = ${row.id}`.pipe(
            Effect.orDie,
          );
          yield* sql`UPDATE tessaya_voice_profiles SET name = ${name} WHERE member_id = ${row.id}`.pipe(
            Effect.orDie,
          );
          yield* shareVoices;
          return done(`${row.name} is now ${name}.${spellBack(spelled.names)}`);
        });
        // Their own name is theirs to change; anyone else's is an admin's.
        const self = c.member === row.id && c.service !== true && c.assurance >= 2;
        return self
          ? yield* rename
          : yield* adminAct(
              manageRefusal(role, row.role, null),
              `Rename ${row.name} to ${name}`,
              rename,
            );
      }
      case "preferences":
      case "setPreference": {
        const row = yield* target(input.id);
        if (row === null || row.removed_at !== null) return refused("No member has that id.");
        if (Option.isNone(prefs)) return refused("Preferences aren't kept on this server.");
        // Each member's own, or the owner's, on a device that is theirs (A2) and a turn that read nothing outside.
        const self = c.member === row.id && c.service !== true;
        if (!self && role !== "owner")
          return refused(
            `Only ${row.name} or the owner can see or change ${row.name}'s preferences.`,
          );
        if (input.op === "preferences")
          return done("", { preferences: yield* prefs.value.of(row.id) });
        if (c.assurance < 2 || c.tainted === true)
          return refused("I need to be sure it's you to change preferences: use your own device.");
        const set = yield* prefs.value.set(row.id, input.key, input.value);
        return done(self ? set.line : `${set.line} (for ${row.name})`, {
          preferences: yield* prefs.value.of(row.id),
        });
      }
      case "setRole": {
        const row = yield* target(input.id);
        if (row === null || row.removed_at !== null) return refused("No member has that id.");
        if (row.role === input.role) return done(`${row.name} is already ${input.role}.`);
        return yield* adminAct(
          manageRefusal(role, row.role, input.role),
          `Make ${row.name} ${input.role === "adult" || input.role === "admin" ? "an" : "a"} ${input.role}`,
          Effect.gen(function* () {
            const machine = row.machine === 1 && input.role !== "child" && input.role !== "guest";
            yield* sql`UPDATE tessaya_household_members SET role = ${input.role}, machine = ${machine ? 1 : 0} WHERE id = ${row.id}`.pipe(
              Effect.orDie,
            );
            // A narrower role takes effect at once: devices holding more than it allows are signed out.
            yield* cutAccess(row.id, roleCeiling(input.role, machine));
            return done(`${row.name} is now ${input.role}.`);
          }),
        );
      }
      case "setLimit": {
        const row = yield* target(input.id);
        if (row === null || row.role !== "child" || row.removed_at !== null)
          return refused("Only a child has limits here.");
        // Their guardian, or the owner or an admin; never the child, and never on a voice we're not sure of.
        const guardian = c.member !== null && guardiansOf(row).includes(c.member);
        if (!guardian && role !== "owner" && role !== "admin")
          return refused(`Only ${row.name}'s guardian sets their limits.`);
        if (c.service === true || c.assurance < 2)
          return refused("I need to be sure it's you to change a child's limits.");
        const value = input.value?.trim() ?? null;
        if (input.limit === "quiet" && value !== null && quietRange(value) === null)
          return refused('Say quiet hours as a start and an end, like "21:00-07:00".');
        if (input.limit === "messages" && value !== null && value !== "guardians")
          return refused('The one message limit is "guardians": only their guardians.');
        const next = { ...limitsOf(row), [input.limit]: value };
        yield* sql`UPDATE tessaya_household_members SET limits_json = ${limitsJson(next)} WHERE id = ${row.id}`.pipe(
          Effect.orDie,
        );
        grantsCache = null;
        const what =
          input.limit === "quiet"
            ? value === null
              ? `${row.name} has no quiet hours now.`
              : `${row.name}'s quiet hours are ${value}: then I only talk with them.`
            : value === null
              ? `${row.name} can message anyone in the home again.`
              : `${row.name} can message only their guardians now.`;
        return done(`${what} Say so again to change it.`);
      }
      case "setAdultAge": {
        const row = yield* target(input.id);
        if (row === null || row.role !== "child")
          return refused("Only a child has an age to grow up at.");
        const guardian = c.member !== null && guardiansOf(row).includes(c.member);
        return yield* adminAct(
          guardian ? null : manageRefusal(role, row.role, null),
          `Set ${row.name} to become an adult at ${input.adultAge}`,
          Effect.as(
            sql`UPDATE tessaya_household_members SET adult_age = ${input.adultAge} WHERE id = ${row.id}`.pipe(
              Effect.orDie,
            ),
            done(`${row.name} becomes an adult at ${input.adultAge}.`),
          ),
        );
      }
      case "remove": {
        const row = yield* target(input.id);
        if (row === null) return refused("No member has that id.");
        if (row.role === "owner") return refused("Nobody can remove the owner.");
        if (row.removed_at !== null && input.now !== true)
          return done(
            `${row.name} is already leaving; their data goes on ${row.purge_after?.slice(0, 10)}.`,
          );
        const remove = Effect.gen(function* () {
          yield* cutAccess(row.id, null);
          const now = yield* Clock.currentTimeMillis;
          if (input.now === true) {
            yield* purge(row);
            return done(`Removed ${row.name} and destroyed their data.`);
          }
          const until = iso(now + HOUSEHOLD_DEFAULTS.exportWindowDays * DAY_MS);
          // Their devices are signed out, so their export goes by a link: one use, until their data goes.
          const token = NodeCrypto.randomBytes(24).toString("base64url");
          yield* sql`UPDATE tessaya_household_members SET removed_at = ${iso(now)}, purge_after = ${until}, export_token = ${tokenHash(token)} WHERE id = ${row.id}`.pipe(
            Effect.orDie,
          );
          return done(
            `${row.name} is signed out everywhere. Their data is kept until ${until.slice(0, 10)}: give them their export link, which works once; then it is destroyed. Restore them before then to undo.`,
            { exportLink: `/tessaya/export/${token}` },
          );
        });
        // Leaving is narrowing for the person themselves: their own device may do it without the owner.
        const self = c.member === row.id && c.service !== true && c.assurance >= 2;
        return self
          ? yield* remove
          : yield* adminAct(manageRefusal(role, row.role, null), `Remove ${row.name}`, remove);
      }
      case "restore": {
        const row = yield* target(input.id);
        if (row === null) return refused("Their data is already gone; add them again.");
        if (row.removed_at === null) return done(`${row.name} hasn't been removed.`);
        return yield* adminAct(
          manageRefusal(role, row.role, null),
          `Restore ${row.name}`,
          Effect.as(
            sql`UPDATE tessaya_household_members SET removed_at = NULL, purge_after = NULL, export_token = NULL WHERE id = ${row.id}`.pipe(
              Effect.orDie,
            ),
            done(`${row.name} is back; they pair their devices again with a new code.`),
          ),
        );
      }
      case "voices": {
        if (role !== "owner" && role !== "admin" && role !== "service")
          return refused("Only the owner or this home's devices read everyone's voice.");
        return done("", { voices: yield* voicesHere });
      }
      case "saveVoice": {
        const p = input.profile;
        const target = yield* rowOf(p.id);
        if (Option.isNone(target) || target.value.removed_at !== null)
          return refused("Only a member of this home has a voice profile here.");
        if ((p.kind === "owner") !== (target.value.role === "owner"))
          return refused("That profile's kind doesn't match the member.");
        // Their own voice, or the owner or an admin enrolling someone sitting with them.
        const may =
          (c.member === p.id && c.service !== true) || role === "owner" || role === "admin";
        if (!may || c.assurance < 2 || c.tainted === true)
          return refused("Only they, the owner or an admin save a member's voice.");
        const now = iso(yield* Clock.currentTimeMillis);
        const existing =
          (yield* sql<VoiceRow>`SELECT * FROM tessaya_voice_profiles WHERE member_id = ${p.id} AND model = ${p.model}`.pipe(
            Effect.orDie,
          ))[0];
        // A copy found on a device stands only when it has more samples; a new enrolment always does.
        if (existing !== undefined && !input.fresh && existing.samples >= p.samples)
          return done(`${target.value.name}'s voice here already has as many samples; kept.`);
        yield* writeVoice({ ...p, version: (existing?.version ?? 0) + 1 }, target.value.name, now);
        yield* shareVoices;
        return done(`Saved ${target.value.name}'s voice for every device in this home.`);
      }
      case "setHome": {
        const on = input.on === null || input.on.trim() === "" ? null : input.on.trim();
        if (on !== null && !(yield* peerLabels).includes(on))
          return refused(`${on} is not a server linked to this one.`);
        return yield* adminAct(
          role === "owner" ? null : "Only the owner chooses where the members live.",
          on === null ? "Make this server her brain" : `Make ${on} her brain`,
          Effect.gen(function* () {
            yield* sql`INSERT INTO fabric_settings (key, value) VALUES (${HOME_KEY}, ${on ?? ""}) ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
            grantsCache = null;
            if (on === null) {
              yield* sql`DELETE FROM fabric_settings WHERE key = ${JOINED_KEY}`;
              return done("This server is her brain: it keeps her members, mood and cards.");
            }
            // What it learned on its own stays here as its offline copy, and goes home only on its owner's claim.
            const code = newClaimCode();
            const mark = `{"codeHash":"${tokenHash(claimCode(code))}","sent":false}`;
            yield* sql`INSERT INTO fabric_settings (key, value) VALUES (${JOINED_KEY}, ${mark}) ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
            return done(
              `${on} is her brain now: this server sends it what it hears and decides nothing itself. What it learned before stays here for when ${on} can't be reached. To bring it into your own memories there, enter ${code} under "Bring in a device's memories" on your own device.`,
              { code },
            );
          }).pipe(Effect.orDie),
        );
      }
      case "machine": {
        const row = yield* target(input.id);
        if (row === null || row.removed_at !== null) return refused("No member has that id.");
        if (row.role === "owner") return done("The owner always has this computer.");
        if (input.on && (row.role === "child" || row.role === "guest"))
          return refused(`A ${row.role} never gets this computer.`);
        const refusal = role === "owner" ? null : "Only the owner gives or takes this computer.";
        if (!input.on)
          // Taking it away is narrowing: no yes needed beyond the owner's own request.
          return refusal !== null
            ? refused(refusal)
            : yield* Effect.gen(function* () {
                yield* sql`UPDATE tessaya_household_members SET machine = 0 WHERE id = ${row.id}`.pipe(
                  Effect.orDie,
                );
                yield* cutAccess(row.id, roleCeiling(row.role, false));
                return done(
                  `${row.name} no longer has this computer; their devices that had it are signed out.`,
                );
              });
        return yield* adminAct(
          refusal,
          `Give ${row.name} this computer. ${MACHINE_WARNING(row.name)}`,
          Effect.gen(function* () {
            yield* sql`UPDATE tessaya_household_members SET machine = 1 WHERE id = ${row.id}`.pipe(
              Effect.orDie,
            );
            const pairing = yield* pairingFor({ ...row, machine: 1 });
            return done(`${row.name} has this computer once they pair with code ${pairing.code}.`, {
              ...pairing,
              warning: MACHINE_WARNING(row.name),
            });
          }),
        );
      }
    }
  });

  yield* Effect.andThen(
    Effect.andThen(purgeDue, growUp),
    Effect.andThen(moveVoicesUp, shareVoices),
  ).pipe(
    Effect.repeat(Schedule.spaced("1 hour")),
    Effect.catchCause(() => Effect.void),
    Effect.forkScoped,
  );

  return TessayaHousehold.of({
    call,
    callHere,
    lifted: withLease,
    homeOn,
    roleOf,
    grantsOf,
    purgeDue,
    growUp,
    grownUpdates: PubSub.subscribe(grown),
    exportByLink,
    consented,
    forgetVoiceHere,
    mergeVoice,
    knowsOwnersVoice,
  });
});

/**
 * A card answered from a member's own device (the phone app, the phone page): their role, and A3 for a risky yes only
 * while that session's step-up lasts (REQ-25-141). Saying no needs neither.
 */
export const answerCardAsCaller = Effect.fn("TessayaHousehold.answerCardAsCaller")(function* (
  id: string,
  index: number,
) {
  const household = yield* TessayaHousehold;
  return yield* household.lifted(
    Effect.gen(function* () {
      const c = yield* HouseholdCaller;
      const grants = c.member === null ? null : yield* household.grantsOf(c.member);
      return yield* answerCard(id, index, {
        member: c.member,
        role: c.service === true ? "service" : (grants?.role ?? null),
        name: grants?.name ?? c.member ?? "someone",
        assurance: c.assurance,
        via: c.via,
      });
    }),
  );
});

/** The household's home server's link, read now: its label is a setting, its address whatever the link finds. */
export const homeLink = Effect.gen(function* () {
  const household = yield* Effect.serviceOption(TessayaHousehold);
  const peers = yield* Effect.serviceOption(PeerLinks.PeerLinks);
  if (Option.isNone(household) || Option.isNone(peers)) return null;
  const label = yield* household.value.homeOn;
  if (label === null) return null;
  const links = peers.value;
  if (links.disabled !== undefined) return null;
  const link = (yield* links.list.pipe(Effect.orElseSucceed(() => []))).find(
    (l) => l.status !== "expired" && l.label === label,
  );
  return link === undefined
    ? null
    : yield* links.resolve(link.environmentId).pipe(Effect.option, Effect.map(Option.getOrNull));
});

/**
 * The scopes of whoever calls one of the home's HTTP routes: a paired session, or another of his servers with the
 * token `homeLink` sends. That token is the peer link's MCP client session, which plain HTTP auth refuses outside /mcp.
 */
export const homeCallerScopes = (
  auth: EnvironmentAuth["Service"],
  request: HttpServerRequest.HttpServerRequest,
) =>
  auth.authenticateHttpRequest(request).pipe(
    Effect.map((session): ReadonlyArray<string> | null => session.scopes),
    Effect.catch(() =>
      auth
        .authenticateMcpClient(request)
        .pipe(Effect.map((client) => (client.peerLink ? mcpClientScopes(client.access) : null))),
    ),
    Effect.orElseSucceed(() => null),
  );

export const layer = Layer.effect(TessayaHousehold, make);
