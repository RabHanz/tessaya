import type { EnvironmentId, ExecutionEnvironmentDescriptor } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import {
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { DirectEndpoints } from "../environment/DirectEndpoints.ts";
import { emitAction } from "../provenance/ActionLog.ts";
import * as ServerSettings from "../serverSettings.ts";

/**
 * Tessaya (REQ-02-079): a peer link's addresses follow its peer. An address that fails while
 * another of the link answers joins later races late, so it costs no request while a sibling
 * answers; one that keeps failing for `retireAfter` is retired. An address the peer advertises,
 * or a retired one, is adopted once it answers as the same environment.
 */
export const PEER_LINK_ENDPOINTS_ROUTE = "/api/peer-link/endpoints";

const Advertised = Schema.Struct({ urls: Schema.Array(Schema.String) });
const encodeUrls = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
const ADVERTISED_TIMEOUT = Duration.seconds(10);
const NO_STORE = { "cache-control": "no-store" };

export const PeerLinkUrlPolicy = Context.Reference<{
  /** How often a link in use checks its addresses and what its peer advertises. */
  readonly upkeepEvery: Duration.Duration;
  /** How long an address fails while another answers before the link drops it. */
  readonly retireAfter: Duration.Duration;
  readonly failingHeadStart: Duration.Duration;
  /** Runs each upkeep before the call that started it returns, instead of in the background. Tests only. */
  readonly inline: boolean;
}>("t3/peer/PeerLinkUrls/Policy", {
  defaultValue: () => ({
    upkeepEvery: Duration.minutes(30),
    retireAfter: Duration.hours(24),
    failingHeadStart: Duration.seconds(2),
    inline: false,
  }),
});

const refusal = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status, headers: NO_STORE });

/** What this environment advertises to its own clients, for an environment linked to it: its link's session only. */
export const routes = Layer.unwrap(
  Effect.gen(function* () {
    // Taken as the routes are built: a handler only sees what every request's context holds.
    const direct = yield* DirectEndpoints;
    return HttpRouter.add(
      "GET",
      PEER_LINK_ENDPOINTS_ROUTE,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        if (request.headers.origin !== undefined) return refusal(403, "origin_not_allowed");
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const client = yield* auth.authenticateMcpClient(request).pipe(Effect.option);
        if (Option.isNone(client)) return refusal(401, "unauthorized");
        if (!client.value.peerLink) return refusal(403, "not_a_link_session");
        const settings = yield* ServerSettings.ServerSettingsService;
        const enabled = yield* settings.getSettings.pipe(
          Effect.map((current) => current.linkedEnvironmentsEnabled),
          Effect.orElseSucceed(() => false),
        );
        if (!enabled) return refusal(403, "linked_environments_off");
        const endpoints = yield* direct.resolve();
        return HttpServerResponse.jsonUnsafe(
          { urls: endpoints.map((endpoint) => endpoint.httpBaseUrl) },
          { headers: NO_STORE },
        );
      }),
    );
  }),
);

/**
 * Per link, per address: since when it fails while another answers, and when it was retired.
 * Small and rarely written, so it is kept like the door's names: one record in the secret store.
 */
const HEALTH_SECRET = "peer-link-url-health";
const UrlHealth = Schema.Struct({
  failingSince: Schema.String,
  retiredAt: Schema.NullOr(Schema.String),
});
type UrlHealth = typeof UrlHealth.Type;
const HealthRecord = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Record(Schema.String, UrlHealth)),
);
const decodeHealth = Schema.decodeUnknownEffect(HealthRecord);
const encodeHealth = Schema.encodeEffect(HealthRecord);

export interface PeerLinkUrlDeps {
  /** The peer at `url`, when it answers there as `environmentId`. */
  readonly answersAs: (
    url: string,
    environmentId: EnvironmentId,
  ) => Effect.Effect<Option.Option<ExecutionEnvironmentDescriptor>>;
  /** `url` as an origin the link's token may go to, if it may. */
  readonly usableOrigin: (url: string) => Effect.Effect<Option.Option<string>>;
  /** The unexpired stored link, with its addresses exactly as stored and its token. */
  readonly linkOf: (environmentId: EnvironmentId) => Effect.Effect<
    Option.Option<{
      readonly label: string;
      readonly urls: ReadonlyArray<string>;
      readonly urlsJson: string;
      readonly token: string;
    }>
  >;
  /** A client that follows no redirect: the token goes only to an address that answered as the peer. */
  readonly httpClient: HttpClient.HttpClient;
}

export const make = Effect.fn("PeerLinkUrls.make")(function* (deps: PeerLinkUrlDeps) {
  const sql = yield* SqlClient.SqlClient;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const policy = yield* PeerLinkUrlPolicy;
  const scope = yield* Scope.Scope;
  const lastUpkeep = new Map<string, number>();

  const kept = yield* secrets.get(HEALTH_SECRET).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed({}),
        onSome: (bytes) => decodeHealth(new TextDecoder().decode(bytes)),
      }),
    ),
    Effect.orElseSucceed(() => ({})),
  );
  // This process is the record's only writer: changes apply here at once, then the whole record is saved.
  const health = new Map(
    Object.entries(kept as Record<string, Record<string, UrlHealth>>).map(
      ([environmentId, urls]) => [environmentId, new Map(Object.entries(urls))] as const,
    ),
  );
  const healthOf = (environmentId: EnvironmentId): ReadonlyMap<string, UrlHealth> =>
    health.get(environmentId) ?? new Map();
  const changeHealth = (
    environmentId: EnvironmentId,
    change: (urls: Map<string, UrlHealth>) => void,
  ) =>
    Effect.suspend(() => {
      const urls = new Map(healthOf(environmentId));
      change(urls);
      if (urls.size === 0) health.delete(environmentId);
      else health.set(environmentId, urls);
      return encodeHealth(
        Object.fromEntries(
          [...health].map(([id, entries]) => [id, Object.fromEntries(entries)] as const),
        ) as Record<string, Record<string, UrlHealth>>,
      ).pipe(
        Effect.flatMap((text) => secrets.set(HEALTH_SECRET, new TextEncoder().encode(text))),
        Effect.ignoreCause({ log: true }),
      );
    });

  /**
   * The first of `urls` that answers as the peer, with what it answered. One that failed while
   * another answered starts `failingHeadStart` late, unless all did, so a peer that moved to it is
   * still found. Fails when none answers.
   */
  const race = Effect.fn("PeerLinkUrls.race")(function* (
    environmentId: EnvironmentId,
    urls: ReadonlyArray<string>,
  ) {
    const failing = new Set(
      [...healthOf(environmentId)].flatMap(([url, entry]) =>
        entry.retiredAt === null ? [url] : [],
      ),
    );
    const late = urls.some((url) => !failing.has(url)) ? failing : new Set<string>();
    const won = yield* Effect.raceAll(
      urls.map((url) => {
        const tried = deps.answersAs(url, environmentId).pipe(
          Effect.flatMap(Effect.fromOption),
          Effect.map((peer) => ({ url, peer })),
        );
        return late.has(url) ? Effect.delay(tried, policy.failingHeadStart) : tried;
      }),
    );
    if (failing.has(won.url)) yield* changeHealth(environmentId, (urls) => urls.delete(won.url));
    return won;
  });

  const advertisedAt = (url: string, token: string) =>
    deps.httpClient
      .execute(
        HttpClientRequest.get(`${url}${PEER_LINK_ENDPOINTS_ROUTE}`).pipe(
          HttpClientRequest.bearerToken(token),
        ),
      )
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(Advertised)),
        Effect.map((advertised) => advertised.urls),
        Effect.timeout(ADVERTISED_TIMEOUT),
        Effect.orElseSucceed((): ReadonlyArray<string> => []),
      );

  const upkeep = Effect.fn("PeerLinkUrls.upkeep")(function* (
    environmentId: EnvironmentId,
    answering: string,
    peer: ExecutionEnvironmentDescriptor,
  ) {
    const stored = yield* deps.linkOf(environmentId);
    if (Option.isNone(stored) || !stored.value.urls.includes(answering)) return;
    const { label, urls, urlsJson, token } = stored.value;
    const now = yield* DateTime.now;
    const before = healthOf(environmentId);
    const answers = (url: string) =>
      deps.answersAs(url, environmentId).pipe(Effect.map(Option.isSome));

    const checked = yield* Effect.forEach(
      urls.filter((url) => url !== answering),
      (url) => answers(url).pipe(Effect.map((ok) => ({ url, ok }))),
      { concurrency: "unbounded" },
    );
    const retireBefore = DateTime.subtractDuration(now, policy.retireAfter);
    const retiring = checked.flatMap(({ url, ok }) => {
      const entry = before.get(url);
      return !ok &&
        entry !== undefined &&
        entry.retiredAt === null &&
        DateTime.isLessThanOrEqualTo(DateTime.makeUnsafe(entry.failingSince), retireBefore)
        ? [url]
        : [];
    });

    // Only a peer that serves the route is sent the token for it.
    const advertisedUrls =
      peer.capabilities.linkEndpoints === true ? yield* advertisedAt(answering, token) : [];
    const advertised = yield* Effect.forEach(advertisedUrls, (url) => deps.usableOrigin(url));
    const candidates = [
      ...new Set([
        ...advertised.flatMap((origin) => (Option.isSome(origin) ? [origin.value] : [])),
        ...[...before].flatMap(([url, entry]) => (entry.retiredAt === null ? [] : [url])),
      ]),
    ].filter((url) => !urls.includes(url));
    const adopting = (yield* Effect.forEach(
      candidates,
      (url) => answers(url).pipe(Effect.map((ok) => (ok ? [url] : []))),
      { concurrency: "unbounded" },
    )).flat();

    const nowIso = DateTime.formatIso(now);
    if (retiring.length > 0 || adopting.length > 0) {
      const next = yield* encodeUrls([
        ...urls.filter((url) => !retiring.includes(url)),
        ...adopting,
      ]);
      const updated = yield* sql`
        UPDATE peer_environment_links SET urls_json = ${next}
        WHERE environment_id = ${environmentId} AND urls_json = ${urlsJson}
        RETURNING environment_id
      `;
      // Linked again meanwhile: that link's addresses were checked as it was made.
      if (updated.length === 0) return;
    }
    yield* changeHealth(environmentId, (entries) => {
      for (const { url, ok } of checked) {
        if (ok) entries.delete(url);
        else if (!entries.has(url)) entries.set(url, { failingSince: nowIso, retiredAt: null });
      }
      for (const url of retiring) {
        const entry = entries.get(url);
        if (entry !== undefined) entries.set(url, { ...entry, retiredAt: nowIso });
      }
      for (const url of adopting) entries.delete(url);
    });

    const actor = { kind: "system", id: "peer-links", certainty: 1 } as const;
    for (const url of retiring) {
      const failingSince = before.get(url)?.failingSince;
      yield* Effect.logInfo("Peer link retired an address that kept failing", {
        label,
        url,
        failingSince,
      });
      yield* emitAction({
        kind: "peer.url.retire",
        actor,
        subject: environmentId,
        outcome: "ok",
        data: { label, url, failingSince, answering },
      });
    }
    for (const url of adopting) {
      const restored = before.get(url)?.retiredAt != null;
      yield* Effect.logInfo("Peer link adopted an address that answers as its peer", {
        label,
        url,
        restored,
      });
      yield* emitAction({
        kind: "peer.url.adopt",
        actor,
        subject: environmentId,
        outcome: "ok",
        data: { label, url, restored },
      });
    }
  });

  /** After `answering` answered as the peer: checks the link's addresses, at most once per `upkeepEvery`. */
  const answered = Effect.fn("PeerLinkUrls.answered")(function* (
    environmentId: EnvironmentId,
    answering: string,
    peer: ExecutionEnvironmentDescriptor,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const last = lastUpkeep.get(environmentId);
    if (last !== undefined && now - last < Duration.toMillis(policy.upkeepEvery)) return;
    lastUpkeep.set(environmentId, now);
    const run = upkeep(environmentId, answering, peer).pipe(
      Effect.catchCause((cause) => Effect.logWarning("Peer link address upkeep failed", { cause })),
    );
    // In the links' own scope, so an upkeep never outlives the service.
    yield* policy.inline ? run : Effect.asVoid(Effect.forkIn(run, scope));
  });

  /** A new or removed link starts over: its addresses were just checked, or are gone. */
  const forget = (environmentId: EnvironmentId) =>
    Effect.sync(() => lastUpkeep.delete(environmentId)).pipe(
      Effect.andThen(
        Effect.suspend(() =>
          health.has(environmentId)
            ? changeHealth(environmentId, (urls) => urls.clear())
            : Effect.void,
        ),
      ),
    );

  return { race, answered, forget };
});
