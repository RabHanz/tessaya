import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vite-plus/test";

import { DeviceRegistry } from "../home/DeviceRegistry.ts";
import { DeviceSync } from "../home/DeviceSync.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as CurrentPersona from "./CurrentPersona.ts";
import { bodyAsked, TessayaCast, layer as castLayer } from "./TessayaCast.ts";
import { TessayaDesktopSettings } from "./TessayaDesktopSettings.ts";
import type { CastView } from "@t3tools/tessaya-contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Context from "effect/Context";
import * as FileSystem from "effect/FileSystem";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../config.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import { HOME_KEY } from "./BrainHost.ts";
import { receiveAtBrain } from "./BrainReceive.ts";
import { layerMemory as SqlitePersistenceMemory } from "./TessayaDatabase.ts";

const device = (deviceId: string, kind: string, name: string, member?: string) =>
  ({
    deviceId,
    kind,
    name,
    firmware: null,
    via: kind === "desktop" ? "client" : "mqtt",
    online: true,
    lastSeenAt: null,
    version: null,
    items: [],
    values: [],
    ...(member === undefined ? {} : { member }),
  }) as const;

const setup = (extra: Layer.Layer<DeviceSync> | Layer.Layer<never> = Layer.empty) => {
  const controls: Array<{ id: string; value: string | boolean }> = [
    { id: "v.mascotPersona", value: "freya" },
    { id: "v.mascotFollows", value: false },
    { id: "v.mascotCrew", value: "none" },
    { id: "v.mascotCharacter", value: "persona" },
  ];
  const nudged: Array<string> = [];
  const devices = [
    device("r1-tumble", "agora-r1", "Tumble"),
    device("desk-1", "desktop", "Desk", "owner"),
  ];
  const registry = Layer.succeed(DeviceRegistry)(
    DeviceRegistry.of({
      list: Effect.succeed(devices),
      nudge: (id: string) => Effect.sync(() => void nudged.push(id)),
      // what the desktop reported of its body (desktopDevice.ts companion.* items)
      value: (id: string, item: string) =>
        Effect.succeed(
          id === "desk-1"
            ? ({ "companion.shown": true, "companion.screen": "DELL" } as Record<string, unknown>)[
                item
              ]
            : undefined,
        ),
    } as never),
  );
  const desktop = Layer.succeed(TessayaDesktopSettings)(
    TessayaDesktopSettings.of({
      get: Effect.sync(() => ({ controls }) as never),
      setControls: (changes: ReadonlyArray<{ id: string; value: string | boolean }>) =>
        Effect.sync(() => {
          for (const c of changes) {
            const at = controls.findIndex((x) => x.id === c.id);
            controls[at] = { id: c.id, value: c.value };
          }
          return {} as never;
        }),
    } as never),
  );
  const layer = castLayer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        registry,
        desktop,
        ServerSettingsService.layerTest(),
        CurrentPersona.layer,
        extra,
      ),
    ),
  );
  return { controls, devices, layer, nudged };
};

const body = (view: { bodies: ReadonlyArray<{ id: string }> }, id: string) =>
  view.bodies.find((b) => b.id === id) as unknown as {
    wearing: string | null;
    why: string;
    on: ReadonlyArray<string>;
    home: string | null;
  };

it.effect(
  "the persona answering on a phone or Tessel is the one it wears, for the conversation; a desk keeps its own",
  () => {
    const { devices, layer, nudged } = setup();
    devices.push(device("phone-iphone13", "phone", "iPhone 13", "owner") as never);
    return Effect.gen(function* () {
      const cast = yield* TessayaCast;
      const lead = yield* cast.wearing("phone-iphone13");
      // 13 Dec: "Let me talk to Alfred" on the Sleeve; Alfred answered and the screen kept the lead
      yield* cast.touch("phone-iphone13", "butler");
      expect(body(yield* cast.view, "phone-iphone13")).toMatchObject({
        wearing: "butler",
        why: "visit",
      });
      expect(nudged).toContain("phone-iphone13");
      // the lead answering again puts the lead back
      yield* cast.touch("phone-iphone13", lead);
      expect(yield* cast.wearing("phone-iphone13")).toBe(lead);
      // a Tessel too; and the visit lapses with the conversation
      yield* cast.touch("r1-tumble", "companion");
      expect(yield* cast.wearing("r1-tumble")).toBe("companion");
      yield* TestClock.adjust("11 minutes");
      expect(yield* cast.wearing("r1-tumble")).toBe(lead);
      // no persona, an unknown one, or the desktop: nothing changes
      yield* cast.touch("r1-tumble");
      yield* cast.touch("r1-tumble", "nobody");
      expect(yield* cast.wearing("r1-tumble")).toBe(lead);
      yield* cast.touch("desk-1", "butler");
      expect(yield* cast.wearing("desk-1")).toBe("companion");
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "a called persona visits a Tessel for the conversation, returns home after, and stays when asked",
  () => {
    const { layer } = setup();
    return Effect.gen(function* () {
      const cast = yield* TessayaCast;
      const told: Array<[string, string | null]> = [];
      yield* cast.listen((b, p) => Effect.sync(() => void told.push([b, p])));
      yield* cast.call({ op: "home", body: "Tumble", persona: "Freya" }, true);
      expect(body(yield* cast.view, "r1-tumble")).toMatchObject({
        wearing: "companion",
        why: "home",
      });
      yield* cast.call({ op: "call", body: "r1-tumble", persona: "alfred", stay: false }, true);
      expect(yield* cast.wearing("r1-tumble")).toBe("butler");
      expect(told.at(-1)).toEqual(["r1-tumble", "butler"]);
      // A turn keeps the visit while the conversation goes on; ten quiet minutes later it is home again.
      yield* TestClock.adjust("8 minutes");
      yield* cast.touch("r1-tumble");
      yield* TestClock.adjust("8 minutes");
      expect(yield* cast.wearing("r1-tumble")).toBe("butler");
      yield* TestClock.adjust("3 minutes");
      expect(body(yield* cast.view, "r1-tumble")).toMatchObject({
        wearing: "companion",
        why: "home",
      });
      expect(told.at(-1)).toEqual(["r1-tumble", "companion"]);
      // "Stay": it holds past the conversation until he sends everyone home.
      yield* cast.call({ op: "call", body: "Tumble", persona: "onyx", stay: true }, true);
      yield* TestClock.adjust("1 hour");
      expect(body(yield* cast.view, "r1-tumble")).toMatchObject({
        wearing: "engineering",
        why: "stay",
      });
      yield* cast.call({ op: "sendHome" }, true);
      expect(yield* cast.wearing("r1-tumble")).toBe("companion");
    }).pipe(Effect.provide(layer));
  },
);

it.effect("takes her animal form only on a phone whose app says it draws it", () => {
  const { devices, layer } = setup();
  // the Tessaya app before the animal (build 15): its manifest names no forms
  devices.push(device("phone-iphone13", "phone", "iPhone 13", "owner") as never);
  return Effect.gen(function* () {
    const cast = yield* TessayaCast;
    expect(yield* Effect.flip(cast.call({ op: "form", body: "phone", form: "animal" }, true))).toBe(
      "iPhone 13 needs the newer Tessaya app before she can take her animal form there.",
    );
    expect(yield* cast.form("phone-iphone13")).toBe("human");
    // the newer app lists the forms its body draws (phoneManifest's body.form)
    const phone = devices.find((d) => d.deviceId === "phone-iphone13")!;
    devices.splice(devices.indexOf(phone), 1, {
      ...phone,
      items: [{ id: "body.form", values: ["cartoon", "human", "animal"] }],
    } as never);
    yield* cast.call({ op: "form", body: "phone", form: "animal" }, true);
    expect(yield* cast.form("phone-iphone13")).toBe("animal");
  }).pipe(Effect.provide(layer));
});

it.effect('names a body by its kind when he has one of it: "move to my phone"', () => {
  const { devices, layer } = setup();
  devices.push(device("phone-iphone13", "phone", "iPhone 13", "owner") as never);
  return Effect.gen(function* () {
    const cast = yield* TessayaCast;
    // 30 Nov 19:41 UTC: "There is no body called phone." while she told him the move waited on his yes.
    yield* cast.call({ op: "call", body: "phone", persona: "alfred", stay: false }, true);
    expect(yield* cast.wearing("phone-iphone13")).toBe("butler");
    // Two of a kind is no answer: he names which.
    devices.push(device("phone-pixel", "phone", "Pixel", "owner") as never);
    const two = yield* Effect.flip(
      cast.call({ op: "call", body: "phone", persona: "alfred", stay: false }, true),
    );
    expect(two).toBe("There is no body called phone.");
  }).pipe(Effect.provide(layer));
});

it.effect(
  "she moves between bodies: the one she left shows her gone, the one she came to her coming, talking brings her back",
  () => {
    const { devices, layer, nudged } = setup();
    devices.push(device("phone-iphone13", "phone", "iPhone 13", "owner") as never);
    return Effect.gen(function* () {
      const cast = yield* TessayaCast;
      const where = (v: CastView, id: string) =>
        (({ away, cameAt }) => ({ away, cameAt }))(v.bodies.find((b) => b.id === id)!);
      const told: Array<[string, string | null, number | null]> = [];
      yield* cast.listen((b, _p, _f, w) =>
        Effect.sync(() => void told.push([b, w.away, w.cameAt])),
      );
      const her = yield* cast.wearing("r1-tumble");
      // nobody moved her yet: every body shows her
      expect(where(yield* cast.view, "r1-tumble")).toEqual({ away: undefined, cameAt: undefined });
      yield* TestClock.adjust("1 second");
      // "come to my phone", said to Tumble: the same persona, so no visit, but she goes
      yield* cast.touch("r1-tumble");
      yield* cast.call({ op: "call", body: "phone", persona: her!, stay: false }, true, true);
      let v = yield* cast.view;
      expect(where(v, "r1-tumble")).toEqual({ away: "iPhone 13", cameAt: undefined });
      expect(where(v, "phone-iphone13")).toEqual({ away: undefined, cameAt: 1000 });
      expect(told).toContainEqual(["r1-tumble", "iPhone 13", null]);
      expect(told).toContainEqual(["phone-iphone13", null, 1000]);
      // the phone's Sleeve waits on the registry: woken so it reads the move at once
      expect(nudged).toContain("phone-iphone13");
      // a turn on the phone keeps her there
      yield* cast.touch("phone-iphone13");
      expect(where(yield* cast.view, "r1-tumble").away).toBe("iPhone 13");
      // spoken to on Tumble, she comes back to it, and the phone shows her gone
      yield* TestClock.adjust("1 second");
      yield* cast.touch("r1-tumble");
      v = yield* cast.view;
      expect(where(v, "r1-tumble")).toEqual({ away: undefined, cameAt: 2000 });
      expect(where(v, "phone-iphone13")).toEqual({ away: "Tumble", cameAt: undefined });
      // a body she is on that goes offline can't hold her: the sweep gives her back to every body
      yield* cast.call({ op: "call", body: "phone", persona: her!, stay: false }, true, true);
      const phone = devices.find((d) => d.deviceId === "phone-iphone13")!;
      devices.splice(devices.indexOf(phone), 1, { ...phone, online: false } as never);
      yield* TestClock.adjust("31 seconds");
      expect(where(yield* cast.view, "r1-tumble").away).toBe(undefined);
      expect(told.slice(-2)).toContainEqual(["r1-tumble", null, null]);
      // "everyone home" clears where she is too
      devices.splice(
        devices.indexOf(devices.find((d) => d.deviceId === "phone-iphone13")!),
        1,
        phone,
      );
      yield* cast.call({ op: "call", body: "phone", persona: her!, stay: false }, true, true);
      yield* cast.call({ op: "sendHome" }, true);
      expect(where(yield* cast.view, "r1-tumble").away).toBe(undefined);
    }).pipe(Effect.provide(layer));
  },
);

it.effect("never moves a body for an unverified voice, so a false wake can't re-home it", () => {
  const { layer } = setup();
  return Effect.gen(function* () {
    const cast = yield* TessayaCast;
    const refused = yield* Effect.flip(
      cast.call({ op: "home", body: "Tumble", persona: "alfred" }, false),
    );
    expect(refused).toContain("voice she knows");
    expect(body(yield* cast.view, "r1-tumble")).toMatchObject({ home: null, why: "lead" });
  }).pipe(Effect.provide(layer));
});

it.effect(
  "a visit for this conversation is a switch, not an act: any untainted turn may ask",
  () => {
    const { layer } = setup();
    return Effect.gen(function* () {
      const cast = yield* TessayaCast;
      // "Yes." to "want me to bring him here?" was refused for a voice too short to verify (18 Nov, 05:52).
      yield* cast.call({ op: "call", body: "Tumble", persona: "alfred", stay: false }, false, true);
      expect(yield* cast.wearing("r1-tumble")).toBe("butler");
      // Keeping it there is lasting, and her own echo never moves anyone.
      const stay = { op: "call", body: "Tumble", persona: "onyx", stay: true } as const;
      expect(yield* Effect.flip(cast.call(stay, false, true))).toContain("voice she knows");
      const echo = { op: "call", body: "Tumble", persona: "onyx", stay: false } as const;
      expect(yield* Effect.flip(cast.call(echo, false, false))).toContain("voice she knows");
      expect(yield* cast.wearing("r1-tumble")).toBe("butler");
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "puts several on the desktop from its own companion settings, and a call stands beside her",
  () => {
    const { layer, controls } = setup();
    return Effect.gen(function* () {
      const cast = yield* TessayaCast;
      yield* cast.call({ op: "crew", body: "desk-1", personas: ["Alfred", "onyx"] }, true);
      expect(controls.find((c) => c.id === "v.mascotCrew")?.value).toBe("butler,engineering");
      expect(body(yield* cast.view, "desk-1").on).toEqual(["companion", "butler", "engineering"]);
      yield* cast.call({ op: "crew", body: "desk-1", personas: [] }, true);
      yield* cast.call({ op: "call", body: "Desk", persona: "Sebastian", stay: false }, true);
      expect(body(yield* cast.view, "desk-1")).toMatchObject({
        wearing: "companion",
        why: "visit",
        on: ["companion", "alter-ego"],
      });
      yield* cast.call({ op: "sendHome", body: "desk-1" }, true);
      expect(controls.find((c) => c.id === "v.mascotCrew")?.value).toBe("none");
    }).pipe(Effect.provide(layer));
  },
);

it.effect("switches the form a body shows; Tumble's form is a Tessel's alone", () => {
  const { layer, controls } = setup();
  return Effect.gen(function* () {
    const cast = yield* TessayaCast;
    expect(yield* cast.form("desktop")).toBe("cartoon");
    yield* cast.call({ op: "form", body: "Desk", form: "human" }, true);
    // the desktop's own setting: her full body on the desk
    expect(controls.find((c) => c.id === "v.mascotCharacter")?.value).toBe("body");
    expect(yield* cast.form("desktop")).toBe("human");
    expect(yield* cast.form("desk-1")).toBe("human");
    expect(yield* cast.form("r1-tumble")).toBe("tumble");
    // "desktop" is the desk body, as the web window's "back to cartoon" asks for it
    yield* cast.call({ op: "form", body: "desktop", form: "cartoon" }, true);
    expect(yield* cast.form("desktop")).toBe("cartoon");
    yield* cast.call({ op: "form", body: "Desk", form: "human" }, true);
    // the self it wears is untouched by the form
    expect(yield* cast.wearing("desk-1")).toBe("companion");
    expect(
      yield* Effect.flip(cast.call({ op: "form", body: "Tumble", form: "cartoon" }, true)),
    ).toContain("Tumble's own");
    expect(
      yield* Effect.flip(cast.call({ op: "form", body: "Desk", form: "tumble" }, true)),
    ).toContain("Only a Tessel");
    // her animal is drawn on a phone, not by the desk's everyday body: said plainly, the desk unchanged
    expect(
      yield* Effect.flip(cast.call({ op: "form", body: "Desk", form: "animal" }, true)),
    ).toContain("on the phone");
    // a lasting change: never on an unverified voice
    expect(
      yield* Effect.flip(cast.call({ op: "form", body: "Desk", form: "cartoon" }, false)),
    ).toContain("voice she knows");
    expect(yield* cast.form("desktop")).toBe("human");
  }).pipe(Effect.provide(layer));
});

it.effect(
  "one Cast on her brain: a worker's rule moves up once with a copy kept, and its calls change the brain's",
  () =>
    Effect.gen(function* () {
      // the brain has its own store (a worker's would make it think it isn't the brain)
      const brain = yield* Layer.build(Layer.mergeAll(setup().layer, SqlitePersistenceMemory));
      const base = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
        prefix: "t3code-cast-",
      });
      const worker = yield* Layer.build(
        castLayer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              Layer.succeed(DeviceRegistry)(
                DeviceRegistry.of({
                  list: Effect.succeed([device("desk-2", "desktop", "Laptop")]),
                  value: () => Effect.undefined,
                } as never),
              ),
              ServerSettingsService.layerTest({
                tessayaCast: { "r1-tumble": { home: "engineering" } },
              }),
              CurrentPersona.layer,
              ServerConfig.layerTest(process.cwd(), base),
              Layer.succeed(PeerLinks.PeerLinks, {
                enabled: Effect.succeed(true),
                list: Effect.succeed([
                  { ...descriptorOf("env-brain", "brain"), label: "brain", status: "ok" } as never,
                ]),
              } as never),
              Layer.succeed(
                PeerMcpClient.PeerMcpClient,
                PeerMcpClient.PeerMcpClient.of({
                  call: (input) =>
                    receiveAtBrain(input.arguments["op"] as never, input.arguments["payload"]).pipe(
                      Effect.provideContext(brain),
                    ) as never,
                }),
              ),
              SqlitePersistenceMemory,
            ),
          ),
        ),
      );
      const sql = Context.get(worker, SqlClient.SqlClient);
      yield* sql`INSERT INTO fabric_settings (key, value) VALUES (${HOME_KEY}, 'brain')`;
      const onWorker = (e: Effect.Effect<CastView, string, TessayaCast>) =>
        e.pipe(Effect.provideContext(worker));
      // the worker sees Tumble as the brain holds it, its rule moved up: one rule, on the brain
      const seen = yield* onWorker(Effect.flatMap(TessayaCast, (c) => c.view));
      expect(body(seen, "r1-tumble").home).toBe("engineering");
      expect(
        (yield* Effect.flatMap(ServerSettingsService, (s) => s.getSettings).pipe(
          Effect.provideContext(worker),
        )).tessayaCast,
      ).toEqual({});
      expect(
        (yield* Effect.flatMap(ServerSettingsService, (s) => s.getSettings).pipe(
          Effect.provideContext(brain),
        )).tessayaCast["r1-tumble"],
      ).toEqual({ home: "engineering" });
      // his change from the worker lands on the brain; its own desktop stays answered where it syncs
      yield* onWorker(
        Effect.flatMap(TessayaCast, (c) =>
          c.call({ op: "home", body: "Tumble", persona: "companion" }, true),
        ),
      );
      expect(
        body(
          yield* Effect.flatMap(TessayaCast, (c) => c.view).pipe(Effect.provideContext(brain)),
          "r1-tumble",
        ).home,
      ).toBe("companion");
      expect(
        (yield* onWorker(Effect.flatMap(TessayaCast, (c) => c.view))).bodies.map((b) => b.id),
      ).toContain("desk-2");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "her brain lists a desk body another server reports, live with its screen, and offline once it stops reporting",
  () => {
    const { devices, layer } = setup();
    return Effect.gen(function* () {
      const cast = yield* TessayaCast;
      // this server's own desk carries what its desktop reported
      expect((yield* cast.view).bodies.find((b) => b.id === "desk-1")).toMatchObject({
        shown: true,
        screen: "DELL",
      });
      const laptopDesk = {
        ...(yield* cast.view).bodies.find((b) => b.id === "desk-1")!,
        id: "desktop-laptop",
        name: "Laptop (desktop)",
        wearing: "butler",
        screen: "Built-in",
      };
      const answer = yield* receiveAtBrain("cast", {
        a: "desks",
        server: "laptop",
        desks: [laptopDesk],
      });
      expect(answer.ok).toBe(true);
      expect((yield* cast.view).bodies.find((b) => b.id === "desktop-laptop")).toMatchObject({
        kind: "desktop",
        online: true,
        shown: true,
        screen: "Built-in",
      });
      // a touch on "desktop" is this server's own desk, never the one the laptop reports
      const own = (yield* cast.view).bodies.find((b) => b.id === "desk-1")?.wearing;
      expect(own).not.toBe("butler");
      expect(yield* cast.wearing("desktop")).toBe(own);
      devices.pop();
      expect(yield* cast.wearing("desktop")).toBeNull();
      expect(yield* cast.wearing("desktop-laptop")).toBe("butler");
      yield* TestClock.adjust("3 minutes");
      expect((yield* cast.view).bodies.find((b) => b.id === "desktop-laptop")?.online).toBe(false);
    }).pipe(Effect.provide(layer));
  },
);

it('"this phone" typed on one of his two phones is that phone, never the other (real phone, 5 Dec)', () => {
  const sony = { kind: "phone", id: "phone-sog09" };
  expect(bodyAsked("this phone", sony)).toEqual({ body: "phone-sog09", here: true });
  expect(bodyAsked("phone", sony)).toEqual({ body: "phone-sog09", here: true });
  expect(bodyAsked("My Phone", sony)).toEqual({ body: "phone-sog09", here: true });
  expect(bodyAsked(undefined, sony)).toEqual({ body: "phone-sog09", here: true });
  // a body he names is that body, wherever he says it
  expect(bodyAsked("iPhone 13", sony)).toEqual({ body: "iPhone 13", here: false });
  expect(bodyAsked("Tumble", sony)).toEqual({ body: "Tumble", here: false });
  // said at the desktop, "my phone" is still his phone by kind (the Cast's one-of-a-kind rule)
  expect(bodyAsked("phone", { kind: "desktop", id: "desk-1" })).toEqual({
    body: "phone",
    here: false,
  });
});
