// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect, it } from "vite-plus/test";

import { AccountPoolService } from "./AccountPoolService.ts";
import { brainConfigDir, failoverDir } from "./BrainRoutes.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";

/**
 * Every place Tessaya reaches a model, and how it asks the brain's routing table (BRAIN-DESIGN §13.4). A new file that
 * calls a model, names a model id or spawns `claude --model` fails here until it is listed: routed through the table,
 * or excluded with the reason.
 */
const ROOT = NodePath.resolve(import.meta.dirname, "../../../..");
const SCANNED = ["apps/server/src", "apps/desktop/src/tessaya", "packages/tessaya-shared/src"];
const REACHES_A_MODEL =
  /api\.anthropic\.com|"--model"|claude-(?:haiku|sonnet|opus)-\d|readRouting\(|\.cheap\b|\bTessayaOneShot\b|\bDictationCleanupApi\b/;
/** What a routed file must contain: it asks the table, or names its role to a service that does. */
const ASKS_THE_TABLE =
  /\b(?:routeFor|brainRoute|onSubscription|keyRefusal)\(|role: "(?:cleanup|voice|deep|background|consolidation|web|vision|intent|synopsis|gist)"|\.cleanup\(/;

type Site =
  | { readonly table: string }
  | { readonly routed: string }
  | { readonly wiring: string }
  | { readonly pending: string }
  | { readonly excluded: string };

const SITES: Readonly<Record<string, Site>> = {
  // The table itself and the one place each credential is spent.
  "packages/tessaya-shared/src/brainRoutes.ts": {
    table: "the rows, their defaults and the spend guard",
  },
  "apps/server/src/tessaya/BrainRoutes.ts": { routed: "reads the table on the server" },
  "apps/server/src/speech/DictationCleanupApi.ts": {
    routed: "the API key: every call names a role and is refused off the key's roles",
  },
  "apps/server/src/tessaya/TessayaOneShot.ts": {
    routed: "the subscription one-shot: the role picks the model",
  },
  // Callers.
  "apps/server/src/home/R1Brain.ts": { routed: "spoken turns: the voice row" },
  "apps/server/src/tessaya/BodyDirect.ts": {
    routed: "Agent drives her: her voice loop, on the model he picked or the voice row",
  },
  "apps/server/src/tessaya/TessayaTurn.ts": {
    routed: "what each of her threads is about: the gist row",
  },
  "apps/server/src/tessaya/PersonaLayers.ts": {
    routed: "a private turn's reply, written by the brain's call: the voice row",
  },
  "apps/server/src/home/VoiceSessions.ts": {
    wiring: "the warm subscription sessions run the model R1Brain reads from the voice row",
  },
  "apps/server/src/home/DeviceTriggers.ts": {
    routed: "judging a natural-language device rule: the intent row",
  },
  "apps/server/src/home/R1Device.ts": { routed: "the Agora path's one-shot: the voice row" },
  "apps/server/src/tessaya/TessayaExpression.ts": {
    routed: "her lines written ahead are persona speech: the voice row",
  },
  "apps/server/src/tessaya/TessayaBody.ts": {
    routed: "her rare wish of her own, the intent row",
  },
  "apps/server/src/tessaya/TessayaWhatsNew.ts": {
    routed: "rewriting a release's titles as what she can now do: the intent row",
  },
  "apps/server/src/tessaya/TessayaMood.ts": {
    routed: "reading the tone of what he said to her: the intent row",
  },
  "apps/server/src/tessaya/TessayaMemoryLearning.ts": {
    routed: "learning and episodes: the background row",
  },
  "apps/server/src/tessaya/SoulReflection.ts": {
    routed: "each soul thinking over its own days at night: the background row",
  },
  "apps/server/src/tessaya/TessayaUnderstanding.ts": {
    routed: "rewriting her standing understanding of a person or herself: the consolidation row",
  },
  "apps/server/src/tessaya/IntentInterpreter.ts": { routed: "reading a sentence: the intent row" },
  "apps/server/src/tessaya/TessayaSessionInsight.ts": {
    routed: "what one of his coding sessions is doing (M-104): the synopsis row",
  },
  "apps/server/src/tessaya/SynopsisReactor.ts": {
    routed: "a work session's synopsis: the synopsis row",
  },
  "apps/server/src/tessaya/TessayaJobFlow.ts": {
    routed: "a job's routine parts: the background row",
  },
  "apps/server/src/tessaya/TessayaPlaybook.ts": {
    routed: "a job template's playbook: the background row",
  },
  "apps/server/src/tessaya/PromptLab.ts": {
    routed: "the prompt lab: the voice row, on each model he chose to compare",
  },
  "apps/server/src/tessaya/TessayaMemoryReactor.ts": {
    wiring: "carries the one-shot service to the learning it starts",
  },
  "apps/server/src/tessaya/TessayaPulse.ts": {
    routed: "the pulse's review: the background row, haiku first",
  },
  "apps/server/src/tessaya/TessayaRpcHandlers.ts": {
    routed: "dictation cleanup over RPC: the cleanup row",
  },
  "apps/server/src/speech/http.ts": { wiring: "the key's status and test only, no model call" },
  "apps/server/src/tessaya/PersonaChanges.ts": {
    routed: "drafting a persona from his one sentence (hire): the background row's one-shot",
  },
  "apps/server/src/tessaya/GroupTalk.ts": {
    routed: "which persona a group line is for: the intent row's one-shot",
  },
  "apps/server/src/speech/postProcessing.ts": {
    routed:
      "web and phone clean-up: Sonnet through his cleanup provider on his plan (the desktop's route), then the key's cleanup role",
  },
  "packages/tessaya-shared/src/pulse.ts": {
    wiring: "the pulse's pure rules; names the one-shot only",
  },
  "packages/tessaya-shared/src/costRouting.ts": {
    table: "routing.json's cheap model, read only to fill the background row's default",
  },
  // Layer wiring, no model call.
  "apps/server/src/tessaya/TessayaServerLayer.ts": { wiring: "builds the services" },
  "apps/server/src/server.ts": { wiring: "builds the services" },
  // The desktop reads the table in B1c (BRAIN-DESIGN §13.5).
  "apps/desktop/src/tessaya/screen/claudeVision.ts": {
    pending: "B1c: the desktop's sessions take the table's model",
  },
  "apps/desktop/src/tessaya/screen/ScreenCompanion.ts": {
    pending: "B1c: the desktop reads the table, not routing.json",
  },
  // Not Tessaya's brain.
  "apps/server/src/tessaya/TessayaSessionCatalogService.ts": {
    excluded: "work sessions run on the member's own provider (ACCOUNTS-IDENTITY §9.5)",
  },
  "apps/server/src/cli/triage.ts": { excluded: "T3's triage command runs the CLI the user picks" },
  "apps/server/src/provider/ClaudeModelCatalog.ts": { excluded: "T3's provider model list" },
  "apps/server/src/provider/claudeResetCredits.ts": { excluded: "T3's provider usage" },
  "apps/server/src/provider/ClaudeTurnTokenUsage.ts": { excluded: "T3's provider usage" },
  "apps/server/src/provider/Drivers/antigravityUsageReader.ts": { excluded: "T3's provider usage" },
  "apps/server/src/provider/Drivers/ClaudeSkills.ts": { excluded: "T3's provider driver" },
  "apps/server/src/telemetry/ProviderDimensions.ts": { excluded: "T3's telemetry labels" },
  "apps/server/src/textGeneration/ClaudeTextGeneration.ts": {
    excluded: "T3's titles and commit messages",
  },
  "apps/server/src/textGeneration/CodexTextGeneration.ts": {
    excluded: "T3's titles and commit messages",
  },
  "apps/server/src/usage/cliproxyApi.ts": { excluded: "T3's usage proxy" },
};

const sourceFiles = (dir: string): ReadonlyArray<string> =>
  NodeFS.readdirSync(NodePath.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory())
      return entry.name === "testkit" || entry.name === "fixtures" ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });

describe("every model call goes through the brain's routing table", () => {
  const reaching = SCANNED.flatMap(sourceFiles).filter((path) =>
    REACHES_A_MODEL.test(NodeFS.readFileSync(NodePath.join(ROOT, path), "utf8")),
  );

  it("lists every file that reaches a model", () => {
    expect(reaching.filter((path) => SITES[path] === undefined)).toEqual([]);
  });

  it("has every routed file ask the table", () => {
    const silent = Object.entries(SITES)
      .filter(([, site]) => "routed" in site)
      .map(([path]) => path)
      .filter(
        (path) => !ASKS_THE_TABLE.test(NodeFS.readFileSync(NodePath.join(ROOT, path), "utf8")),
      );
    expect(silent).toEqual([]);
  });

  it("keeps no stale entries", () => {
    expect(Object.keys(SITES).filter((path) => !reaching.includes(path))).toEqual([]);
  });
});

describe("her brain's turns when the machine login is at its limit", () => {
  const account = (key: string, active: boolean, headroomPercent: number | null, usable = true) =>
    ({
      key,
      label: `acct${key}`,
      email: null,
      organizationName: null,
      active,
      usable,
      unusableReason: usable ? null : "spent",
      headroomPercent,
      windows: [],
      usageCheckedAt: null,
    }) as const;
  const homes = [
    { instanceId: "claudeAgent_b", home: "/cfg/b" },
    { instanceId: "claudeAgent_c", home: "/cfg/c" },
  ];
  const instances = { claudeAgent_b: "2", claudeAgent_c: "3" };

  it("runs on the account with room, by its config dir, and leaves the machine login alone otherwise", () => {
    // The machine login (1) at 4%: the turn runs in the config dir of the account with the most room; nothing is activated.
    const spent = {
      accounts: [account("1", true, 4), account("2", false, 60), account("3", false, 10)],
    };
    expect(failoverDir(spent, instances, homes)).toEqual({ dir: "/cfg/b", account: "acct2" });
    // Room on the machine login: as before.
    const fine = { accounts: [account("1", true, 40), account("2", false, 60)] };
    expect(failoverDir(fine, instances, homes)).toBeNull();
    // Spent, and no other account with room, or no instance config dir for it: the machine login, as before.
    const none = { accounts: [account("1", true, 0, false), account("2", false, 10)] };
    expect(failoverDir(none, instances, homes)).toBeNull();
    expect(failoverDir(spent, {}, homes)).toBeNull();
  });
});

describe("the pool read in front of her spoken turns", () => {
  effectIt.effect(
    "reads cswap once for the turns after it, refreshes behind them, and waits only when stale",
    () => {
      let reads = 0;
      const pool = AccountPoolService.of({
        read: () =>
          Effect.sync(() => {
            reads += 1;
            return { accounts: [] } as never;
          }),
        activate: () => Effect.die("not in this test"),
      });
      const registry = {
        getProviders: Effect.succeed([]),
      } as unknown as ProviderRegistry.ProviderRegistry["Service"];
      return Effect.gen(function* () {
        yield* brainConfigDir();
        yield* brainConfigDir();
        expect(reads).toBe(1);
        // Older than 30 s: this turn goes on with the read it has; a new one is made behind it.
        yield* TestClock.adjust("40 seconds");
        yield* brainConfigDir();
        yield* Effect.yieldNow;
        expect(reads).toBe(2);
        yield* brainConfigDir();
        expect(reads).toBe(2);
        // A quiet hour: the turn waits for a new read.
        yield* TestClock.adjust("1 hour");
        yield* brainConfigDir();
        expect(reads).toBe(3);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(AccountPoolService, pool),
            Layer.succeed(ProviderRegistry.ProviderRegistry, registry),
          ),
        ),
      );
    },
  );
});
