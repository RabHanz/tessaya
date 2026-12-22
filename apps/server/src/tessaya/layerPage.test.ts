import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";
import { HttpServerRequest } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { LAYER_PAGE_COOKIE, LAYER_PAGE_TTL, layerRequestSession } from "./TessayaRoutes.ts";

const authLayer = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-layer-page-test-" })),
);

it.layer(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer))((it) => {
  it.effect(
    "a phone's private page cookie outlives a socket ticket and ends with its session",
    () =>
      Effect.gen(function* () {
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const session = yield* auth.issueSession();
        const page = yield* auth.issueWebSocketTicket(session, {
          use: "media",
          ttl: LAYER_PAGE_TTL,
        });
        const short = yield* auth.issueWebSocketTicket(session, { use: "media" });
        const read = (ticket: string) =>
          layerRequestSession(
            auth,
            HttpServerRequest.fromWeb(
              new Request("http://192.168.1.50:3773/tessaya/layer/companion/chat.js", {
                headers: { cookie: `${LAYER_PAGE_COOKIE}=${ticket}` },
              }),
            ),
          ).pipe(Effect.option);

        yield* TestClock.adjust("6 minutes");
        expect((yield* read(Redacted.value(short.ticket)))._tag).toBe("None");
        const held = yield* read(Redacted.value(page.ticket));
        expect(held._tag === "Some" && held.value.sessionId).toBe(session.sessionId);

        yield* auth.revokeSession(session.sessionId);
        expect((yield* read(Redacted.value(page.ticket)))._tag).toBe("None");
      }).pipe(Effect.provide(authLayer)),
  );
});
