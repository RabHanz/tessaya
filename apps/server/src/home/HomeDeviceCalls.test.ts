import { it } from "@effect/vitest";
import { EnvironmentId, type PeerLinkSummary } from "@t3tools/contracts";
import type { DeviceView, TessayaDevicesCallInput } from "@t3tools/tessaya-contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { expect } from "vite-plus/test";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import { onAction } from "../provenance/ActionLog.ts";
import { receiveAtBrain } from "../tessaya/BrainReceive.ts";
import { DeviceRegistry } from "./DeviceRegistry.ts";
import { HomeDevices } from "./HomeDevices.ts";
import { serveRelayedDevicesCall, serveSettingsDevicesCall } from "./HomeDeviceCalls.ts";
import { R1Reach } from "./R1Reach.ts";

const at = DateTime.makeUnsafe("2026-11-29T00:00:00.000Z");
const home: PeerLinkSummary = {
  environmentId: EnvironmentId.make("env-home"),
  label: "home",
  urls: ["https://home.example"],
  access: "full-access",
  linkedAt: at,
  expiresAt: at,
  lastReachedAt: null,
  lastError: null,
  status: "reachable",
};
const tumble = (online: boolean) => ({ id: "r1-a1b2c3", online }) as unknown as DeviceView;
const settings = { who: "the Director", surface: "settings" } as const;
const SECRET = "hotspot-pass-8812";

/** studio, with Tumble on home's hub: home answers each relayed call with `answer`. */
const onStudio = (answer: (input: TessayaDevicesCallInput) => unknown, links = [home]) => {
  const sent: Array<unknown> = [];
  const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(
        R1Reach,
        R1Reach.of({
          hubs: () =>
            Effect.succeed([
              { id: "env-studio", label: "studio", urls: [], current: false },
              { id: "env-home", label: "home", urls: [], current: true },
            ]),
        } as never),
      ),
      Effect.provideService(
        ServerEnvironment.ServerEnvironment,
        ServerEnvironment.ServerEnvironment.of({
          getEnvironmentId: Effect.succeed(EnvironmentId.make("env-studio")),
        } as never),
      ),
      Effect.provideService(
        PeerLinks.PeerLinks,
        PeerLinks.PeerLinks.of({ list: Effect.succeed(links) } as never),
      ),
      Effect.provideService(
        PeerMcpClient.PeerMcpClient,
        PeerMcpClient.PeerMcpClient.of({
          call: (input) => {
            sent.push(input.arguments);
            const { payload } = input.arguments as { payload: { input: TessayaDevicesCallInput } };
            return Effect.succeed({ ok: true, value: answer(payload.input) } as never);
          },
        }),
      ),
      // studio's own hub never has her: its door must not be reached for her
      Effect.provideService(HomeDevices, {
        overview: Effect.succeed({ devices: [tumble(false)] }),
        command: () => Effect.die("studio's own hub was sent an act for her"),
      } as never),
      Effect.provideService(DeviceRegistry, {} as never),
    );
  return { sent, provide };
};

it.effect(
  "a Wi-Fi add, reorder and forget on studio are done on home, and studio keeps no password",
  () =>
    Effect.gen(function* () {
      const fake = onStudio(() => ({ ok: true, value: { line: "Saved." } }));
      const seen: Array<string> = [];
      const off = onAction((e) => void seen.push(JSON.stringify(e)));
      const calls: ReadonlyArray<TessayaDevicesCallInput> = [
        {
          kind: "act",
          op: "wifi",
          args: { id: "r1-a1b2c3", action: "add", ssid: "Phone", password: SECRET, hotspot: true },
        },
        { kind: "act", op: "wifi", args: { id: "r1-a1b2c3", action: "order", order: ["Phone"] } },
        { kind: "act", op: "wifi", args: { id: "r1-a1b2c3", action: "forget", ssid: "Phone" } },
      ];
      for (const call of calls)
        expect(yield* fake.provide(serveSettingsDevicesCall(call, settings))).toEqual({
          ok: true,
          value: { line: "Saved." },
        });
      off();
      expect(fake.sent.map((a) => (a as { op: string }).op)).toEqual([
        "devices",
        "devices",
        "devices",
      ]);
      expect(JSON.stringify(fake.sent[0])).toContain(SECRET);
      // one owner event per act, naming where it was done, and nothing of what was typed
      const recorded = seen.filter((e) => e.includes('"device.cmd"'));
      expect(recorded).toHaveLength(3);
      expect(recorded.every((e) => e.includes("home") && e.includes('"owner"'))).toBe(true);
      expect(seen.some((e) => e.includes(SECRET))).toBe(false);
    }),
);

it.effect("studio's Settings list shows Tumble as home sees her", () =>
  Effect.gen(function* () {
    const fake = onStudio(() => ({ ok: true, value: { devices: [tumble(true)] } }));
    const list = yield* fake.provide(
      serveSettingsDevicesCall({ kind: "read", op: "list", args: {} }, settings),
    );
    expect((list.value as { devices: ReadonlyArray<DeviceView> }).devices[0]?.online).toBe(true);
  }),
);

it.effect("nothing goes to a server linked with less than full access", () =>
  Effect.gen(function* () {
    const fake = onStudio(() => ({ ok: true, value: null }), [{ ...home, access: "read-only" }]);
    yield* fake
      .provide(
        serveSettingsDevicesCall(
          { kind: "act", op: "wifi", args: { id: "r1-a1b2c3", action: "forget", ssid: "x" } },
          settings,
        ),
      )
      .pipe(Effect.exit);
    expect(fake.sent).toEqual([]);
  }),
);

it.effect(
  "the hosting server refuses a caller that is not his full-access link, and a vessel call",
  () =>
    Effect.gen(function* () {
      const payload = { input: { kind: "act", op: "wifi", args: { id: "r1-a1b2c3" } } };
      for (const access of [undefined, "read-only", "body-only"])
        expect((yield* receiveAtBrain("devices", payload, access, "stranger")).ok).toBe(false);
      expect(
        (yield* serveRelayedDevicesCall({ input: { kind: "vessel", op: "publish" } }, "studio")).ok,
      ).toBe(false);
    }),
);
