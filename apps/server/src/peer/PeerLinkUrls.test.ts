import { NodeHttpServer } from "@effect/platform-node";
import { ExecutionEnvironmentDescriptor } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import {
  FetchHttpClient,
  HttpClient,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import { DirectEndpoints } from "../environment/DirectEndpoints.ts";
import * as PeerLinks from "./PeerLinks.ts";
import { descriptorOf, layerLinkingEnvironment, servePeer } from "./PeerLinks.testkit.ts";
import * as PeerLinkUrls from "./PeerLinkUrls.ts";

const laptop = descriptorOf("environment-laptop", "Laptop");
const box = descriptorOf("environment-box", "Box", { linkEndpoints: true });
const impostor = descriptorOf("environment-impostor", "Impostor");
const encodeDescriptor = Schema.encodeSync(Schema.fromJsonString(ExecutionEnvironmentDescriptor));

/** The linking environment, with upkeep in line after every answer and retirement at once unless overridden. */
const makeA = (
  policy: Partial<Context.Service.Shape<typeof PeerLinkUrls.PeerLinkUrlPolicy>> = {},
) =>
  layerLinkingEnvironment(laptop).pipe(
    Layer.provide(
      Layer.succeed(PeerLinkUrls.PeerLinkUrlPolicy, {
        upkeepEvery: Duration.zero,
        retireAfter: Duration.zero,
        failingHeadStart: Duration.seconds(2),
        inline: true,
        ...policy,
      }),
    ),
    Layer.build,
    Effect.map((context) => Context.get(context, PeerLinks.PeerLinks)),
  );

/** Box, advertising `advertised` to its link as its own clients' addresses. */
const serveBox = Effect.gen(function* () {
  const advertised = yield* Ref.make<ReadonlyArray<string>>([]);
  const peer = yield* servePeer(
    box,
    Layer.empty,
    PeerLinkUrls.routes.pipe(
      Layer.provide(
        Layer.mock(DirectEndpoints)({
          resolve: () =>
            Ref.get(advertised).pipe(
              Effect.map((urls) =>
                urls.map((url) => ({ kind: "tailnet" as const, httpBaseUrl: `${url}/` })),
              ),
            ),
        }),
      ),
    ),
  );
  return { ...peer, advertised };
});

/** Another address: answers as `answering` while it is set, otherwise 503. Counts every request and keeps bearers. */
const serveAddress = (initial: ExecutionEnvironmentDescriptor | null) =>
  Effect.gen(function* () {
    const answering = yield* Ref.make(initial);
    const requests = yield* Ref.make(0);
    const bearers = yield* Ref.make<ReadonlyArray<string>>([]);
    const server = yield* Layer.build(Layer.fresh(NodeHttpServer.layerTest));
    const url = yield* Effect.gen(function* () {
      yield* HttpServer.serve(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          yield* Ref.update(requests, (count) => count + 1);
          const bearer = request.headers.authorization;
          if (bearer !== undefined) yield* Ref.update(bearers, (seen) => [...seen, bearer]);
          const current = yield* Ref.get(answering);
          return current === null || !request.url.startsWith("/.well-known/t3/environment")
            ? HttpServerResponse.empty({ status: 503 })
            : HttpServerResponse.text(encodeDescriptor(current), {
                contentType: "application/json",
              });
        }),
      ).pipe(Layer.build);
      const address = (yield* HttpServer.HttpServer).address;
      if (address._tag === "UnixPathAddress") return yield* Effect.die("expected a TCP address");
      return `http://127.0.0.1:${address.port}`;
    }).pipe(Effect.provideContext(server));
    return { url, answering, requests, bearers };
  });

const linkAt = (
  links: PeerLinks.PeerLinks["Service"],
  b: Effect.Success<typeof serveBox>,
  alternateUrls: ReadonlyArray<string> = [],
) =>
  b.auth
    .issuePairingCredential()
    .pipe(
      Effect.flatMap((pairing) =>
        links.link({ url: b.url, alternateUrls, pairingCode: pairing.credential, access: "auto" }),
      ),
    );

const urlsOf = (links: PeerLinks.PeerLinks["Service"]) =>
  links.get(box.environmentId).pipe(Effect.map((link) => Option.getOrThrow(link).urls));

const TIMEOUT = 30_000;

it.live(
  "an address that failed while another answered costs no request while the other answers",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const b = yield* serveBox;
        const dead = yield* serveAddress(null);
        const links = yield* makeA({ upkeepEvery: Duration.hours(1) });
        yield* linkAt(links, b, [dead.url]);

        expect((yield* links.resolve(box.environmentId)).url).toBe(b.url);
        yield* Ref.set(dead.requests, 0);
        for (let call = 0; call < 3; call++) {
          expect((yield* links.resolve(box.environmentId)).url).toBe(b.url);
        }
        expect((yield* links.list).map((link) => link.status)).toEqual(["reachable"]);
        expect(yield* Ref.get(dead.requests)).toBe(0);
        // Not retired yet: it has not failed for a day.
        expect(yield* urlsOf(links)).toEqual([b.url, dead.url]);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
  TIMEOUT,
);

it.live(
  "an address that keeps failing while another answers is retired, and comes back when it answers",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const b = yield* serveBox;
        const dead = yield* serveAddress(null);
        const links = yield* makeA();
        yield* linkAt(links, b, [dead.url]);

        yield* links.resolve(box.environmentId);
        expect(yield* urlsOf(links)).toEqual([b.url, dead.url]);
        yield* links.resolve(box.environmentId);
        expect(yield* urlsOf(links)).toEqual([b.url]);

        yield* Ref.set(dead.answering, box);
        yield* links.resolve(box.environmentId);
        expect(yield* urlsOf(links)).toEqual([b.url, dead.url]);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
  TIMEOUT,
);

it.live(
  "a renamed host is adopted from what the peer advertises, and its old name retires",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const b = yield* serveBox;
        const renamed = yield* serveAddress(box);
        yield* Ref.set(b.advertised, [renamed.url]);
        const links = yield* makeA();
        yield* linkAt(links, b);

        yield* links.resolve(box.environmentId);
        expect(yield* urlsOf(links)).toEqual([b.url, renamed.url]);

        // The old name now leads to another machine.
        yield* Ref.set(b.descriptor, impostor);
        expect((yield* links.resolve(box.environmentId)).url).toBe(renamed.url);
        expect(yield* urlsOf(links)).toEqual([b.url, renamed.url]);
        expect((yield* links.resolve(box.environmentId)).url).toBe(renamed.url);
        expect(yield* urlsOf(links)).toEqual([renamed.url]);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
  TIMEOUT,
);

it.live(
  "an advertised address that answers as another environment is never adopted or sent the token",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const b = yield* serveBox;
        const other = yield* serveAddress(impostor);
        yield* Ref.set(b.advertised, [other.url]);
        const links = yield* makeA();
        yield* linkAt(links, b);

        yield* links.resolve(box.environmentId);
        yield* links.resolve(box.environmentId);
        expect(yield* urlsOf(links)).toEqual([b.url]);
        expect(yield* Ref.get(other.requests)).toBeGreaterThan(0);
        expect(yield* Ref.get(other.bearers)).toEqual([]);

        // Only a link's own session reads what the peer advertises.
        const anonymous = yield* HttpClient.get(
          `${b.url}${PeerLinkUrls.PEER_LINK_ENDPOINTS_ROUTE}`,
        ).pipe(Effect.provide(FetchHttpClient.layer));
        expect(anonymous.status).toBe(401);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
  TIMEOUT,
);

it.live(
  "a link whose every address fails keeps them all, and finds the peer at a failing one again",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const b = yield* serveBox;
        const dead = yield* serveAddress(null);
        const links = yield* makeA();
        yield* linkAt(links, b, [dead.url]);
        yield* links.resolve(box.environmentId);

        yield* Ref.set(b.descriptor, impostor);
        for (let call = 0; call < 2; call++) {
          const failed = yield* links.resolve(box.environmentId).pipe(Effect.flip);
          expect(failed.reason).toBe("unreachable");
          expect(yield* urlsOf(links)).toEqual([b.url, dead.url]);
        }

        yield* Ref.set(dead.answering, box);
        expect((yield* links.resolve(box.environmentId)).url).toBe(dead.url);
        expect(yield* urlsOf(links)).toEqual([b.url, dead.url]);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
  TIMEOUT,
);
