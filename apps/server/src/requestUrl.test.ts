import { expect, it } from "vite-plus/test";
import * as Option from "effect/Option";
import { HttpServerRequest } from "effect/http";

import { requestUrl } from "./requestUrl.ts";

const seen = (proto: string) =>
  Option.getOrThrow(
    requestUrl(
      HttpServerRequest.fromWeb(
        new Request("http://hive.example.test/ws?wsTicket=t", {
          headers: { host: "hive.example.test", "x-forwarded-proto": proto },
        }),
      ),
    ),
  ).href;

it("reads a TLS proxy's https, and Traefik's wss for a WebSocket upgrade, as https", () => {
  expect(seen("https")).toBe("https://hive.example.test/ws?wsTicket=t");
  expect(seen("wss")).toBe("https://hive.example.test/ws?wsTicket=t");
  expect(seen("http")).toBe("http://hive.example.test/ws?wsTicket=t");
});
