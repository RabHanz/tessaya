import * as Option from "effect/Option";
import { HttpServerRequest } from "effect/http";

/**
 * `HttpServerRequest.toURL` that honors `X-Forwarded-Proto: https` (or `wss`). Effect 4.1
 * stopped reading it, but TLS-terminating proxies in front of the server
 * (Tailscale Serve, tunnels) rely on it for OAuth, DPoP and pairing URLs.
 */
export const requestUrl = (request: HttpServerRequest.HttpServerRequest): Option.Option<URL> =>
  HttpServerRequest.toURL(
    // Traefik names a TLS WebSocket upgrade "wss" (29 Nov: every phone socket through the door failed DPoP).
    ["https", "wss"].includes(request.headers["x-forwarded-proto"] ?? "") &&
      request.protocol !== "https"
      ? request.modify({ protocol: "https" })
      : request,
  );
