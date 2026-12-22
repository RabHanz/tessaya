/**
 * One Connectors service on the brain (PRD §29): manifests of tools tagged read, write or destructive (else fail closed),
 * one secret per member `connector-<id>-<member>`, one MCP connection per app and member. Writes carry a key and a
 * reason; a replay's write never leaves; every call is a Record row, except a poll (REQ-29-025): a read repeating the
 * last one on that connection within a minute, with the same outcome.
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import * as Clock from "effect/Clock";
import * as Schema from "effect/Schema";

import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { PersonaOpsConnection } from "./PersonaOpsMcpClient.ts";
import { TessayaHousehold } from "./TessayaHousehold.ts";
import { TessayaRecordService } from "./TessayaRecordService.ts";

export type ConnectorTag = "read" | "write" | "destructive";

export interface ConnectorManifest {
  /** Lower case; the secret's name and the Record's kind. */
  readonly id: string;
  /** What she calls it aloud. */
  readonly name: string;
  /** Its MCP endpoint, when the credential names none. */
  readonly url?: string;
  /** Each tool it may call, and the argument a write's idempotency key goes in, when it takes one. */
  readonly tools: Readonly<Record<string, { readonly tag: ConnectorTag; readonly key?: string }>>;
}

/** A credential as the app hands it over; a field this does not know fails closed. */
const Credential = Schema.Struct({
  token: Schema.NonEmptyString,
  url: Schema.optionalKey(Schema.String),
  /** The header that names the worker it acts as, for an app that has workers. */
  workerHeader: Schema.optionalKey(Schema.String),
  workerId: Schema.optionalKey(Schema.String),
  /** The order to take its items in when he names none. */
  order: Schema.optionalKey(Schema.Array(Schema.String)),
});
type Credential = typeof Credential.Type;
const decodeCredential = Schema.decodeUnknownOption(Schema.fromJsonString(Credential), {
  onExcessProperty: "error",
});

const POLL_WINDOW_MS = 60_000;
const encodeArgs = Schema.encodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

/** The secret holding a member's credential for an app. */
export const connectorSecret = (id: string, member: string) => `connector-${id}-${member}`;

/** The secret's text as a credential: JSON when it opens with a brace, else the token itself (The Margin's). */
export const credentialOf = (text: string): Credential | null => {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  return trimmed.startsWith("{") ? Option.getOrNull(decodeCredential(trimmed)) : { token: trimmed };
};

export interface ConnectorActor {
  /** The turn's member; null for nobody known, who reaches no app. */
  readonly member: string | null;
  /** The vessel's label, for the Record. */
  readonly via: string;
  readonly rehearsal: boolean;
}

export interface ConnectorCall {
  readonly connector: string;
  readonly tool: string;
  readonly args: Readonly<Record<string, unknown>>;
  /** Why, in plain words: required for a write. */
  readonly reason?: string;
  /** The turn's own key, so a doubled call in one turn makes one thing; one is made when absent. */
  readonly key?: string;
}

export interface ConnectorResult {
  readonly status: "ok" | "refused" | "error";
  readonly line: string;
  readonly data?: unknown;
}

export class Connectors extends Context.Service<
  Connectors,
  {
    readonly call: (actor: ConnectorActor, call: ConnectorCall) => Effect.Effect<ConnectorResult>;
    /** The app's own settings in the member's credential (its `order`), or null when not connected. */
    readonly settings: (
      connector: string,
      member: string,
    ) => Effect.Effect<{ readonly order: ReadonlyArray<string> } | null>;
    /** The reverse state (REQ-29-024): the credential deleted, the connection closed, a Record row. */
    readonly remove: (connector: string, member: string) => Effect.Effect<boolean>;
  }
>()("t3/tessaya/Connectors") {}

const messageOf = (data: unknown): string | null => {
  if (data === null || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  const m = d["message"] ?? d["error"];
  return typeof m === "string" && m !== "" ? m.slice(0, 300) : null;
};

export const make = Effect.fn("Connectors.make")(function* (
  manifests: ReadonlyArray<ConnectorManifest>,
) {
  const secrets = yield* ServerSecretStore;
  const household = yield* Effect.serviceOption(TessayaHousehold);
  const record = yield* Effect.serviceOption(TessayaRecordService);
  const byId = new Map(manifests.map((m) => [m.id, m]));
  const open = new Map<string, PersonaOpsConnection>();
  const lastRead = new Map<string, { readonly read: string; readonly at: number }>();

  const credential = (id: string, member: string) =>
    secrets.get(connectorSecret(id, member)).pipe(
      Effect.map(
        Option.flatMap((b) => Option.fromNullOr(credentialOf(new TextDecoder().decode(b)))),
      ),
      Effect.orElseSucceed(() => Option.none<Credential>()),
    );

  const log = (
    manifest: ConnectorManifest,
    entry: { actor: string; subject: string; outcome: string; ref?: string; detail?: string },
  ) => (Option.isNone(record) ? Effect.void : record.value.append({ kind: manifest.id, ...entry }));

  const call = Effect.fn("Connectors.call")(function* (
    actor: ConnectorActor,
    input: ConnectorCall,
  ) {
    const manifest = byId.get(input.connector);
    if (manifest === undefined)
      return { status: "refused", line: "That app is not one I know." } satisfies ConnectorResult;
    const tool = manifest.tools[input.tool];
    if (tool === undefined)
      return {
        status: "refused",
        line: `${input.tool} is not something I do in ${manifest.name}.`,
      } satisfies ConnectorResult;
    // A destructive act needs a spoken yes no tool here carries yet.
    if (tool.tag === "destructive")
      return {
        status: "refused",
        line: `That changes things in ${manifest.name} for good; it waits for his yes.`,
      } satisfies ConnectorResult;
    if (actor.member === null)
      return {
        status: "refused",
        line: `${manifest.name} is reached for a member of the home; I don't know who is asking.`,
      } satisfies ConnectorResult;
    const home = Option.isSome(household) ? yield* household.value.homeOn : null;
    if (home !== null)
      return {
        status: "error",
        line: `${manifest.name} is reached from her brain (${home}), not this server.`,
      } satisfies ConnectorResult;
    if (tool.tag === "write" && actor.rehearsal)
      return {
        status: "ok",
        line: `Done (a replay: nothing reached ${manifest.name}).`,
      } satisfies ConnectorResult;
    const slot = `${manifest.id}|${actor.member}`;
    let connection = open.get(slot);
    if (connection === undefined) {
      const held = yield* credential(manifest.id, actor.member);
      const url = Option.isSome(held) ? (held.value.url ?? manifest.url) : undefined;
      if (Option.isNone(held) || url === undefined)
        return {
          status: "error",
          line: `${manifest.name} is not connected on this server yet.`,
        } satisfies ConnectorResult;
      connection = new PersonaOpsConnection(
        {
          url,
          name: manifest.name,
          ...(held.value.workerHeader === undefined
            ? {}
            : { workerHeader: held.value.workerHeader }),
        },
        held.value.workerId ?? null,
        held.value.token,
      );
      open.set(slot, connection);
    }
    const key =
      input.key ??
      `tessaya:${(yield* Clock.currentTimeMillis).toString(36)}-${(yield* Random.nextIntBetween(0, 0xffffff)).toString(16)}`;
    const sent: Record<string, unknown> = { ...input.args };
    if (tool.tag === "write" && tool.key !== undefined) sent[tool.key] = key;
    const live = connection;
    const called = yield* Effect.tryPromise({
      try: () => live.callTool(input.tool, sent),
      catch: (e) => (e instanceof Error ? e.message : String(e)),
    }).pipe(Effect.result);
    const outcome = called._tag === "Failure" ? "fail" : called.success.isError ? "refused" : "ok";
    const read =
      tool.tag === "read"
        ? Option.getOrNull(Option.map(encodeArgs(sent), (a) => `${input.tool}|${a}|${outcome}`))
        : null;
    const now = yield* Clock.currentTimeMillis;
    const last = lastRead.get(slot);
    const poll = read !== null && last?.read === read && now - last.at < POLL_WINDOW_MS;
    if (read === null) lastRead.delete(slot);
    else if (!poll) lastRead.set(slot, { read, at: now });
    if (!poll)
      yield* log(manifest, {
        actor: `Tessaya via ${actor.via}`,
        subject: `${tool.tag} ${input.tool}`,
        outcome,
        ref: key,
        ...(input.reason === undefined ? {} : { detail: input.reason }),
      });
    if (called._tag === "Failure") {
      live.close();
      open.delete(slot);
      return { status: "error", line: called.failure } satisfies ConnectorResult;
    }
    if (called.success.isError)
      return {
        status: "refused",
        line: messageOf(called.success.data) ?? `${manifest.name} refused it.`,
        data: called.success.data,
      } satisfies ConnectorResult;
    return {
      status: "ok",
      line: tool.tag === "write" ? "Done." : "Read.",
      data: called.success.data,
    } satisfies ConnectorResult;
  });

  const settings = Effect.fn("Connectors.settings")(function* (id: string, member: string) {
    const held = yield* credential(id, member);
    return Option.isNone(held) ? null : { order: held.value.order ?? [] };
  });

  const remove = Effect.fn("Connectors.remove")(function* (id: string, member: string) {
    const manifest = byId.get(id);
    if (manifest === undefined) return false;
    open.get(`${id}|${member}`)?.close();
    open.delete(`${id}|${member}`);
    const gone = yield* secrets.remove(connectorSecret(id, member)).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    yield* log(manifest, {
      actor: "Tessaya",
      subject: "disconnect",
      outcome: gone ? "removed" : "fail",
    });
    return gone;
  });

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const c of open.values()) c.close();
    }),
  );
  return Connectors.of({ call, settings, remove });
});

export const layerWith = (manifests: ReadonlyArray<ConnectorManifest>) =>
  Layer.effect(Connectors, make(manifests));
