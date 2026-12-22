/**
 * Requests to an environment's routes outside its HTTP API (Tessaya's body and layer routes), with the session's own
 * credentials: a DPoP proof per request for a paired phone, the bearer token for an older pairing.
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { authorizeEnvironmentRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import { mintMediaTicket } from "@t3tools/client-runtime/state/deviceHubAccess";
import type { HttpMethod } from "effect/http";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { AtomRegistry } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "./atom-registry";
import { environmentSession } from "./session";

type Authorized = Effect.Success<ReturnType<typeof authorizeEnvironmentRequest>>;

/** One request's URL and credentials; null while the environment is not connected or cannot authorize. */
export function authorizeRequest(
  environmentId: EnvironmentId,
  method: HttpMethod.HttpMethod,
  path: string,
  rejectedAccessToken?: string,
): Promise<Authorized | null> {
  const prepared = appAtomRegistry.get(
    environmentSession.preparedConnectionValueAtom(environmentId),
  );
  if (Option.isNone(prepared)) return Promise.resolve(null);
  return Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, connectionAtomRuntime).pipe(
      Effect.flatMap((context) =>
        authorizeEnvironmentRequest({
          prepared: prepared.value,
          method,
          path,
          ...(rejectedAccessToken === undefined ? {} : { rejectedAccessToken }),
        }).pipe(Effect.provide(context)),
      ),
      Effect.orElseSucceed(() => null),
    ),
  );
}

/**
 * Sends a request authorized as {@link authorizeRequest}; a DPoP token the route rejects (401) is renewed once.
 * Resolves null when it could not be sent.
 */
export async function environmentFetch(
  environmentId: EnvironmentId,
  path: string,
  init: { readonly method: "GET" | "POST"; readonly body?: string } = { method: "GET" },
): Promise<Response | null> {
  const send = async (rejected?: string) => {
    const auth = await authorizeRequest(environmentId, init.method, path, rejected);
    if (auth === null) return null;
    const response = await fetch(auth.url, {
      method: init.method,
      headers: {
        ...auth.headers,
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      credentials: auth.credentials,
      ...(init.body === undefined ? {} : { body: init.body }),
    }).catch(() => null);
    return { auth, response };
  };
  const first = await send();
  if (first?.response?.status !== 401 || first.auth.accessToken === null)
    return first?.response ?? null;
  return (await send(first.auth.accessToken))?.response ?? null;
}

/** A short-lived media ticket for what can't carry the session's headers (a WebView's first load); null when not connected. */
export function mediaTicket(environmentId: EnvironmentId): Promise<string | null> {
  const prepared = appAtomRegistry.get(
    environmentSession.preparedConnectionValueAtom(environmentId),
  );
  if (Option.isNone(prepared)) return Promise.resolve(null);
  return Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, connectionAtomRuntime).pipe(
      Effect.flatMap((context) =>
        mintMediaTicket(prepared.value).pipe(
          Effect.map((issued) => Redacted.value(issued.ticket)),
          Effect.provide(context),
        ),
      ),
      Effect.orElseSucceed(() => null),
    ),
  );
}
