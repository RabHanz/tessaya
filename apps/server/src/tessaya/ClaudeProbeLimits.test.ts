import {
  accountForInstance,
  setClaudeAccountInstances,
  type TessayaAccount,
} from "@t3tools/tessaya-contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it as effectIt } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";
import { describe, expect, it } from "vite-plus/test";

import {
  accountDisplayName,
  limitsFromAccount,
  withAccount,
  withProbeLimits,
  withProbeUsage,
} from "./ClaudeProbeLimits.ts";
import { makePoolReader } from "./AccountPoolService.ts";

const account = (overrides: Partial<TessayaAccount>): TessayaAccount => ({
  key: "4",
  label: "robin",
  email: null,
  organizationName: null,
  active: false,
  usable: true,
  unusableReason: null,
  headroomPercent: 77,
  windows: [
    { id: "five_hour", label: "5h", usedPercent: 4, resetsAt: "2026-10-30T20:50:00.000Z" },
    { id: "seven_day", label: "7d", usedPercent: 23, resetsAt: null },
    { id: "seven_day_opus", label: "7d (large model)", usedPercent: 10, resetsAt: null },
  ],
  usageCheckedAt: "2026-10-30T17:42:49.000Z",
  ...overrides,
});

setClaudeAccountInstances({
  claudeAgent_robin: "4",
  claudeAgent_optima: "5",
  claudeAgent_sablebox: "6",
});

describe("accountForInstance", () => {
  const pool = [
    account({ active: true }),
    account({ key: "5", label: "optima" }),
    account({ key: "6", label: "sablebox" }),
  ];

  it("gives a token instance its own slot, whoever is active", () => {
    expect(accountForInstance("claudeAgent_optima", pool)?.label).toBe("optima");
    expect(accountForInstance("claudeAgent_sablebox", pool)?.label).toBe("sablebox");
  });

  it("gives the default instance the active account", () => {
    expect(accountForInstance("claudeAgent", pool)?.label).toBe("robin");
  });
});

describe("limitsFromAccount", () => {
  it("keeps the reading's own time and T3's session and weekly windows", () => {
    const limits = limitsFromAccount(account({}));
    expect(limits?.checkedAt).toBe("2026-10-30T17:42:49.000Z");
    expect(limits?.unavailable).toBeUndefined();
    expect(limits?.windows.map((window) => [window.id, window.usedPercent])).toEqual([
      ["five_hour", 4],
      ["seven_day", 23],
    ]);
    expect(limits?.windows[0]?.resetsAt).toBe("2026-10-30T20:50:00.000Z");
    expect(limits?.windows[1]).not.toHaveProperty("resetsAt");
  });

  it("fingerprints the slot alone, so every machine's instance merges into one account", () => {
    expect(limitsFromAccount(account({ key: "5" }))?.credentialFingerprint).toBe("5");
  });

  it("offers nothing rather than an empty reading", () => {
    expect(limitsFromAccount(undefined)).toBeUndefined();
    expect(limitsFromAccount(account({ usageCheckedAt: null }))).toBeUndefined();
    expect(limitsFromAccount(account({ windows: [] }))).toBeUndefined();
  });
});

describe("accountDisplayName", () => {
  it("reads as a name", () => {
    expect(accountDisplayName(account({}))).toBe("Robin");
  });
});

describe("withAccount", () => {
  const provider = { auth: { status: "authenticated", email: "someone@example.com" } };

  it("names the instance and keys it on the account, not the box's login", () => {
    const next = withAccount(
      provider,
      account({ email: "setup-token-4@token.local" }),
    ) as typeof provider & {
      displayName: string;
      usageLimits: { credentialFingerprint: string };
    };
    expect(next.displayName).toBe("Robin");
    expect(next.usageLimits.credentialFingerprint).toBe("4");
    expect(next.auth).toEqual({ status: "authenticated", email: "setup-token-4@token.local" });
  });

  it("changes nothing without a reading", () => {
    expect(withAccount(provider, account({ usageCheckedAt: null }))).toBe(provider);
  });
});

describe("limitsFromAccount with model limits", () => {
  it("shows a per-model weekly limit such as Fable as its own weekly bar", () => {
    const limits = limitsFromAccount(
      account({
        modelWindows: [{ id: "seven_day_fable", label: "Fable", usedPercent: 31, resetsAt: null }],
      }),
    );
    expect(limits?.windows.map((window) => [window.id, window.label, window.usedPercent])).toEqual([
      ["five_hour", "Session", 4],
      ["seven_day", "Weekly", 23],
      ["seven_day_fable", "Weekly · Fable", 31],
    ]);
  });
});

/** `cswap list --json` as it prints a setup-token slot that has a Fable limit. */
const cswapList = JSON.stringify({
  schemaVersion: 1,
  activeAccountNumber: 4,
  accounts: [
    {
      number: 5,
      alias: "optima",
      usageStatus: "ok",
      usageFetchedAt: "2026-12-09T07:34:13Z",
      usage: {
        sevenDay: { pct: 57, resetsAt: "2026-12-14T13:00:00Z" },
        scoped: [{ name: "Fable", pct: 100, resetsAt: "2026-12-14T13:00:00Z" }],
      },
    },
  ],
});

const cswap = ChildProcessSpawner.make(() =>
  Effect.succeed(
    ChildProcessSpawner.makeHandle({
      pid: ChildProcessSpawner.ProcessId(900_000_004),
      exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
      exitStatus: Effect.succeed({
        _tag: "Exited" as const,
        code: ChildProcessSpawner.ExitCode(0),
      }),
      isRunning: Effect.succeed(false),
      kill: () => Effect.void,
      unref: Effect.succeed(Effect.void),
      stdin: Sink.drain,
      stdout: Stream.succeed(new TextEncoder().encode(cswapList)),
      stderr: Stream.empty,
      all: Stream.empty,
      getInputFd: () => Sink.drain,
      getOutputFd: () => Stream.empty,
    }),
  ),
);

const withCswap = Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, cswap);

describe("a setup-token instance's limits", () => {
  const unsupported = {
    checkedAt: "2026-12-09T07:40:00.000Z",
    windows: [],
    unavailable: { reason: "unsupported" as const },
  };
  const checked: ServerProvider = {
    instanceId: ProviderInstanceId.make("claudeAgent_optima"),
    driver: ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    installed: true,
    version: "2.1.337",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-09T07:40:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: unsupported,
  };

  effectIt.effect("keep a spent model limit out of the account's headroom", () =>
    makePoolReader(cswap)(ProviderDriverKind.make("claudeAgent")).pipe(
      Effect.map((pool) => {
        expect(pool.accounts[0]?.headroomPercent).toBe(43);
        expect(pool.accounts[0]?.modelWindows?.map((window) => window.label)).toEqual(["Fable"]);
      }),
    ),
  );

  effectIt.effect("stay up when a client opens them and the usage-only refresh runs", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const provider = yield* makeManagedServerProvider({
          resolveMaintenance: () => Effect.die("unused"),
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: () => false,
          initialSnapshot: () => Effect.succeed({ ...checked, status: "warning" as const }),
          checkProvider: withProbeLimits("claudeAgent_optima", checked).pipe(withCswap),
          checkUsageLimits: withProbeUsage(
            "claudeAgent_optima",
            Effect.succeed({ usageLimits: unsupported, auth: {} }),
          ).pipe(withCswap),
          refreshOnInterval: false,
        });
        yield* Stream.take(provider.streamChanges, 1).pipe(Stream.runDrain);
        yield* provider.refreshUsage!();
        const limits = (yield* provider.getSnapshot).usageLimits;
        expect(limits?.unavailable).toBeUndefined();
        expect(limits?.windows.map((window) => [window.label, window.usedPercent])).toEqual([
          ["Weekly", 57],
          ["Weekly · Fable", 100],
        ]);
      }),
    ).pipe(Effect.provide(TestProviderHost.layer().pipe(Layer.provideMerge(NodeServices.layer)))),
  );
});
