/* oxlint-disable t3code/no-low-value-comments -- Baton file predating upstream's rule (D82) */
// @effect-diagnostics nodeBuiltinImport:off
/**
 * Handlers for `TessayaRpcGroup` (the `fabric.*` methods). Mounted in `ws.ts` beside upstream's
 * handlers by `vendor-patches/t3code/0002-server-hooks.patch`; the domain lives in the services,
 * and this file only routes. Everything that touches upstream's engine goes through `TessayaEngine`.
 *
 * The services arrive through `TessayaRuntime`, a reference with a null default, so building the
 * routes needs nothing Baton-specific: upstream's own ws tests compile and run unchanged, and a
 * server without Baton's layer answers `fabric.*` with a defect naming why.
 */
import { ActionLog } from "../provenance/ActionLog.ts";
import { PersonaOps } from "./PersonaOps.ts";
import { TessayaMargin } from "./TessayaMargin.ts";
import { TessayaInterview } from "./TessayaInterview.ts";
import { activityList, activityWhy } from "../provenance/activity.ts";
import { teamBoard } from "./TessayaTeamBoard.ts";
import { readGrants, setGrant } from "./consent.ts";
import { pronunciations } from "./Pronunciations.ts";
import { voiceIdGate, voiceLearning } from "./VoiceIdGate.ts";
import { scratchpad } from "./TessayaScratchpad.ts";
import * as TessayaDatabase from "./TessayaDatabase.ts";
import {
  BATON_ACCOUNT_WS_METHODS,
  BATON_ACCOUNTS_WS_METHODS,
  BATON_ADOPTED_WS_METHODS,
  BATON_JOB_WS_METHODS,
  BATON_HANDOFF_WS_METHODS,
  BATON_INTENT_WS_METHODS,
  BATON_LIVE_WS_METHODS,
  BATON_COMMITMENT_WS_METHODS,
  BATON_UPCOMING_WS_METHODS,
  BATON_CONSENT_WS_METHODS,
  BATON_SCRATCHPAD_WS_METHODS,
  BATON_PHONE_WS_METHODS,
  BatonPhoneError,
  BATON_CLOUD_WS_METHODS,
  BATON_HOME_WS_METHODS,
  BATON_DEVICES_WS_METHODS,
  BATON_LEARN_WS_METHODS,
  BATON_PERSONA_OPS_WS_METHODS,
  BATON_PHONE_PAIRING_WS_METHODS,
  BATON_CAST_WS_METHODS,
  CastError,
  BATON_VOICE_WS_METHODS,
  BATON_SESSIONS_WS_METHODS,
  BATON_WEAVE_WS_METHODS,
  BATON_MEMORY_WS_METHODS,
  BATON_ORCHESTRATION_WS_METHODS,
  BATON_RECORD_WS_METHODS,
  TESSAYA_ACTIVITY_WS_METHODS,
  TESSAYA_DOOR_WS_METHODS,
  TESSAYA_HOUSEHOLD_WS_METHODS,
  BATON_BRAIN_WS_METHODS,
  BATON_PERSONAS_WS_METHODS,
  BATON_PULSE_WS_METHODS,
  BATON_PROMPT_LAB_WS_METHODS,
  BATON_DICTATION_WS_METHODS,
  BATON_DESKTOP_SETTINGS_WS_METHODS,
  BATON_WATCH_WS_METHODS,
  BATON_HEALTH_WS_METHODS,
  BATON_REPORTS_WS_METHODS,
  BATON_WS_METHODS,
  TessayaJobPlacementError,
  TessayaRpcGroup,
  type TessayaJobHandoffInput,
  instancesWeekly,
  isProviderAvailable,
  OrchestrationFiringNotFoundError,
  ProviderDriverKind,
  WorkSessionHandoffRefusedError,
  type WorkSessionHandoffInput,
  tessayaSpelling,
  type TessayaSpelling,
  TessayaMemoryEditInput,
  type TessayaMemoryQuery,
} from "@t3tools/tessaya-contracts";
import { TessayaDoor } from "./TessayaDoor.ts";
import { fleetForOutside } from "@t3tools/tessaya-shared/fleetForOutside";
import { tessayaProjectKey, handoffTarget } from "@t3tools/tessaya-shared/jobPlacement";
import { workAccount } from "@t3tools/tessaya-shared/tessayaProjects";
import { watchFleet } from "@t3tools/tessaya-shared/watch";
import { DictationCleanupError, type ModelSelection, ProviderInstanceId } from "@t3tools/contracts";
import * as NodePath from "node:path";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type * as RpcGroup from "effect/rpc/RpcGroup";

import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { AccountPoolService } from "./AccountPoolService.ts";
import { TessayaAccounts } from "./TessayaAccounts.ts";
import { liveSwitchRefusal } from "@t3tools/tessaya-shared/accounts";
import { AccountRotationPolicy } from "./AccountRotationPolicy.ts";
import { AdoptedSessionService } from "./AdoptedSessionService.ts";
import { TessayaEngine } from "./TessayaEngine.ts";
import { BrainUsage, brainUsageReport, recordDesktopUsage } from "./BrainUsage.ts";
import { personasList } from "./OperatingSystemPack.ts";
import { changePersona } from "./PersonaChanges.ts";
import { PromptLab } from "./PromptLab.ts";
import { VesselHands } from "./VesselHands.ts";
import { TessayaComms } from "./TessayaComms.ts";
import * as ServerConfig from "../config.ts";
import { TessayaJobService } from "./TessayaJobService.ts";
import { importFolder } from "./TessayaMemoryImport.ts";
import { pullAction, searchHistory } from "./TessayaMemoryPull.ts";
import { TessayaMemoryLearning } from "./TessayaMemoryLearning.ts";
import { SessionMember, TessayaTurn, type TurnEnvelope } from "./TessayaTurn.ts";
import { HouseholdCaller, TessayaHousehold, answerCardAsCaller } from "./TessayaHousehold.ts";
import { TessayaWeaveService } from "./TessayaWeaveService.ts";
import { TessayaCloudService } from "./TessayaCloudService.ts";
import { TessayaSessionCatalogService } from "./TessayaSessionCatalogService.ts";
import { TessayaPhoneInbox, phoneCall } from "./TessayaPhoneInbox.ts";
import { TessayaCommitmentService } from "./TessayaCommitmentService.ts";
import { TessayaUpcoming } from "./TessayaUpcoming.ts";
import { TessayaRecordService } from "./TessayaRecordService.ts";
import { TessayaDesktopSettings } from "./TessayaDesktopSettings.ts";
import { DictationCleanupApi } from "../speech/DictationCleanupApi.ts";
import { asking, TessayaMemoryService, MemoryViewer } from "./TessayaMemoryService.ts";
import { TessayaPrivateMemoryService } from "./TessayaPrivateMemoryService.ts";
import { TessayaMemorySync } from "./TessayaMemorySync.ts";
import * as JobFlow from "./TessayaJobFlow.ts";
import { readPack } from "./OperatingSystemPack.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import * as FleetQuery from "./FleetQuery.ts";
import * as PhonePairing from "./PhonePairing.ts";
import * as HouseholdDevices from "./HouseholdDevices.ts";
import { TessayaCast } from "./TessayaCast.ts";
import { bodyHolderLine } from "./TessayaBody.ts";
import { OWNER_MEMBER_ID } from "@t3tools/tessaya-shared/household";
import { herdrSendOrQueue } from "./HerdrSend.ts";
import { TessayaSessionsAcross } from "./TessayaSessionsAcross.ts";
import { TessayaIntentService } from "./IntentService.ts";
import {
  defaultEffortOf,
  liveAdopt,
  liveAttach,
  liveEffort,
  liveLimit,
  liveSetAccount,
  switchOwnDirSessions,
  liveSetModel,
} from "./LiveActions.ts";
import { setModelResumingStopped } from "@t3tools/tessaya-shared/liveModel";
import { TessayaOrchestrationReactor } from "./OrchestrationReactor.ts";
import { OrchestrationRuleService } from "./OrchestrationRuleService.ts";
import { ThreadAccountMoves } from "./ThreadAccountMoves.ts";
import { WorkSessionService, workSessionStream } from "./WorkSessionService.ts";
import { HomeAssistantService } from "../home/HomeAssistantService.ts";
import { R1Brain } from "../home/R1Brain.ts";
import { TessayaOneShot } from "./TessayaOneShot.ts";
import { homeActorOf, serveHomeCall } from "../home/HomeCalls.ts";
import { HomeDevices } from "../home/HomeDevices.ts";
import { R1Hub } from "../home/R1Hub.ts";
import { R1Pairing } from "../home/R1Pairing.ts";
import { R1Reach } from "../home/R1Reach.ts";
import { DeviceSync } from "../home/DeviceSync.ts";
import { R1Updates } from "../home/R1Updates.ts";
import { R1Loop } from "../home/R1Loop.ts";
import * as TessayaHealth from "./TessayaHealth.ts";
import { ProblemReports } from "./ProblemReports.ts";
import { DeviceRegistry } from "../home/DeviceRegistry.ts";
import { VoiceArbiter } from "../home/VoiceArbiter.ts";
import { DeviceTriggers } from "../home/DeviceTriggers.ts";
import { devicesActorOf, serveSettingsDevicesCall } from "../home/HomeDeviceCalls.ts";
import { TessayaVocabulary } from "./TessayaVocabulary.ts";
import { TessayaVoiceLibrary, serveVoiceCall } from "./TessayaVoiceLibrary.ts";
import { serveLearnCall } from "./TessayaLearn.ts";
import * as Pulse from "./TessayaPulse.ts";

/** Only Claude keeps several accounts behind one config directory today. */
const DEFAULT_ROTATION_DRIVER = ProviderDriverKind.make("claudeAgent");

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

export type TessayaServices =
  | TessayaDoor
  | WorkSessionService
  | AccountPoolService
  | TessayaAccounts
  | AccountRotationPolicy
  | OrchestrationRuleService
  | TessayaOrchestrationReactor
  | TessayaIntentService
  | AdoptedSessionService
  | TessayaEngine
  | TessayaJobService
  | TessayaMemoryService
  | TessayaPrivateMemoryService
  | TessayaMemorySync
  | TessayaCommitmentService
  | TessayaRecordService
  | DictationCleanupApi
  | TessayaDesktopSettings
  | TessayaPhoneInbox
  | TessayaWeaveService
  | TessayaCloudService
  | HomeAssistantService
  | R1Hub
  | R1Reach
  | DeviceSync
  | R1Pairing
  | R1Updates
  | R1Loop
  | HomeDevices
  | DeviceRegistry
  | VoiceArbiter
  | DeviceTriggers
  | R1Brain
  | TessayaVocabulary
  | TessayaVoiceLibrary
  | TessayaOneShot
  | TessayaSessionCatalogService
  | TessayaSessionsAcross
  | TessayaMemoryLearning
  | TessayaTurn
  | BrainUsage
  | VesselHands
  | TessayaHousehold
  | TessayaComms
  | ServerConfig.ServerConfig
  | ScheduledTaskService
  | ThreadAccountMoves
  | TessayaUpcoming
  | ProviderInstanceRegistry.ProviderInstanceRegistry
  | ProviderRegistry.ProviderRegistry
  | PromptLab
  | TessayaCast
  | ProblemReports
  | ActionLog
  | PersonaOps
  | TessayaMargin
  | TessayaInterview;

/** The vessel a memory call comes from: the desktop app's own session, or another client (a browser, the phone page). */
const vesselOf = (viewer: "server" | "desktop" | "client"): TurnEnvelope["vessel"] =>
  viewer === "desktop" ? { kind: "desktop", id: "desktop" } : { kind: "web", id: "client" };

/** Baton's services, or null on a server built without `TessayaServerLayer.services`. */
export const TessayaRuntime = Context.Reference<Context.Context<TessayaServices> | null>(
  "t3/tessaya/TessayaRpcHandlers/TessayaRuntime",
  { defaultValue: () => null },
);

/** Captures Baton's services for the routes; part of `TessayaServerLayer.services`. A `MemoryViewer` provided here would override every caller's. */
export const runtimeLayer = Layer.effect(TessayaRuntime, Effect.context<TessayaServices>()).pipe(
  // Code run here reads her tables at call time (Scratchpad, the brain's address, grants): baton.sqlite, not upstream's.
  Layer.provide(TessayaDatabase.layer),
);

/** The bar People holds for his forgets: him, not an agent's token, signed in (A2), on a turn that read nothing outside. */
const settingsOwner = Effect.map(
  HouseholdCaller,
  (caller) =>
    caller.member === OWNER_MEMBER_ID &&
    caller.service !== true &&
    caller.assurance >= 2 &&
    caller.tainted !== true,
);

/**
 * His own view (`admin`) from a phone or web page he signed in, as the desktop's Memory tab sees it; sealed private items
 * are never here. The desktop's own session keeps its viewer, so a persona's turn there still sees only its own.
 */
const ownView = Effect.fn("fabric.memory.ownView")(function* (query: TessayaMemoryQuery) {
  return query.admin === true && (yield* MemoryViewer) === "client" && (yield* settingsOwner);
});

/** Settings > Memories' list: the owner sees every memory, a persona's own too, on his phone or web; anyone else only theirs. */
export const listFromSettings = Effect.fn("fabric.memory.listFromSettings")(function* (
  query: TessayaMemoryQuery,
) {
  const list = (yield* TessayaMemoryService).list(query);
  return yield* (yield* ownView(query))
    ? list.pipe(Effect.provideService(MemoryViewer, "server"))
    : list;
});

export const searchFromSettings = Effect.fn("fabric.memory.searchFromSettings")(function* (
  query: TessayaMemoryQuery,
) {
  const search = (yield* TessayaMemoryService).search(query);
  return yield* (yield* ownView(query))
    ? search.pipe(Effect.provideService(MemoryViewer, "server"))
    : search;
});

/**
 * Settings > Memory's forget. The owner forgets any of his memories, a persona's own too, from any surface he signed in
 * (phone, web, a remote desktop) into the same bin as `t3 memory unlearn`; anyone else only what they can see.
 */
export const forgetFromSettings = Effect.fn("fabric.memory.forgetFromSettings")(function* (
  id: string,
) {
  const memory = yield* TessayaMemoryService;
  if (!(yield* settingsOwner))
    return yield* memory.forget(id, { kind: "member", id: "settings", certainty: 1 });
  return yield* memory
    .forget(id, { kind: "owner", id: "settings", certainty: 1 })
    .pipe(Effect.provideService(MemoryViewer, "server"));
});

/** Settings > Memory's edit, with forget's bar: the owner rewords a persona's own memory from any surface he signed in. */
export const editFromSettings = Effect.fn("fabric.memory.editFromSettings")(function* (
  input: typeof TessayaMemoryEditInput.Type,
) {
  const edit = (yield* TessayaMemoryService).edit(input.id, input);
  return yield* (yield* settingsOwner)
    ? edit.pipe(Effect.provideService(MemoryViewer, "server"))
    : edit;
});

const unavailable = () => new Error("Tessaya's services are not running on this server.");

/** §6.1 through upstream's provider.switch (D80): same thread, upstream's context handoff. */
const handoff = Effect.fn("fabric.workSession.handoff")(function* (input: WorkSessionHandoffInput) {
  const workSessions = yield* WorkSessionService;
  const engine = yield* TessayaEngine;
  const providerInstances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const workSession = yield* workSessions.get(input.id);
  const refuse = (reason: string) =>
    new WorkSessionHandoffRefusedError({ workSessionId: input.id, reason });
  const threadId = workSession.activeThreadId;
  if (threadId === null) return yield* refuse("no session is running on this work.");
  const from = workSession.providerSessions.find(
    (session) => session.threadId === threadId && session.detachedAt === null,
  );
  const targetId = input.modelSelection.instanceId;
  if (from?.providerInstanceId === targetId) {
    return yield* refuse(
      "the target is the instance already running it; rotate the account in place instead (fabric.account.use).",
    );
  }
  const instance = yield* providerInstances.getInstance(targetId);
  if (instance === undefined || !instance.enabled) {
    return yield* refuse(`provider instance ${targetId} is not configured here.`);
  }
  const snapshot = yield* instance.snapshot.getSnapshot;
  if (!snapshot.installed || !isProviderAvailable(snapshot)) {
    return yield* refuse(`provider instance ${targetId} is not signed in or available.`);
  }
  yield* engine
    .switchProvider({
      tag: "handoff",
      threadId,
      modelSelection: input.modelSelection,
      approved: true,
    })
    .pipe(Effect.mapError((error) => refuse(error.detail)));
  if (input.note !== undefined && input.note.trim().length > 0) {
    yield* engine.sendMessage({ tag: "handoff", threadId, text: input.note });
  }
  yield* workSessions
    .applySynopsis({
      workSessionId: input.id,
      signals: [
        {
          kind: "finding",
          at: yield* nowIso,
          text: `Moved from ${from?.providerInstanceId ?? "no active provider"} to ${instance.driverKind} / ${targetId}.`,
          source: "events",
        },
      ],
    })
    .pipe(Effect.ignoreCause({ log: true }));
  return { workSession: yield* workSessions.get(input.id) };
});

/** A handoff to the worker he named, resolved here so no client has to hold the provider list. */
const handoffTo = Effect.fn("baton.job.handoff")(function* (input: TessayaJobHandoffInput) {
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const target = handoffTarget(input.instance, yield* registry.getProviders);
  if (!target.ok) return yield* new TessayaJobPlacementError({ detail: target.why });
  return yield* handoff({
    id: input.id,
    modelSelection: {
      instanceId: ProviderInstanceId.make(target.value.instanceId),
      model: target.value.model,
    } as ModelSelection,
    ...(input.note === undefined ? {} : { note: input.note }),
  });
});

/** The handler functions themselves, for the WS group and for the desktop's own direct door (TessayaRoutes). */
export const makeHandlers = Effect.gen(function* () {
  const context = yield* TessayaRuntime;
  const run = <A, E>(effect: Effect.Effect<A, E, TessayaServices>): Effect.Effect<A, E> =>
    context === null ? Effect.die(unavailable()) : Effect.provideContext(effect, context);

  return {
    [BATON_ACCOUNT_WS_METHODS.accountPool]: (input) =>
      run(
        Effect.flatMap(AccountPoolService, (pool) =>
          pool.read(input.driver ?? DEFAULT_ROTATION_DRIVER),
        ),
      ),
    [BATON_ACCOUNT_WS_METHODS.accountUse]: (input) =>
      run(
        Effect.gen(function* () {
          const pool = yield* AccountPoolService;
          const driver = input.driver ?? DEFAULT_ROTATION_DRIVER;
          // Slots differ per machine, so a switch sent to several machines names the login by its address.
          const key =
            input.email === undefined
              ? input.key
              : ((yield* pool.read(driver).pipe(Effect.orElseSucceed(() => null)))?.accounts.find(
                  (account) => account.email?.toLowerCase() === input.email?.toLowerCase(),
                )?.key ?? input.key);
          const used = yield* pool
            .activate({
              driver,
              key,
              reason: input.reason ?? "manual",
              workSessionId: input.workSessionId ?? null,
            })
            .pipe(
              // Already the machine's login: still a success, and its sessions with their own login still move.
              Effect.catchIf(
                (error) =>
                  error._tag === "FabricAccountRotationRefusedError" &&
                  error.reason === "already-active",
                () =>
                  Effect.gen(function* () {
                    const now = yield* pool.read(driver);
                    const active = now.accounts.find((account) => account.key === key) ?? null;
                    return {
                      rotation: {
                        fromKey: key,
                        fromLabel: active?.label ?? null,
                        toKey: key,
                        toLabel: active?.label ?? key,
                        reason: input.reason ?? "manual",
                        workSessionId: input.workSessionId ?? null,
                        toHeadroomPercent: active?.headroomPercent ?? null,
                        rotatedAt: yield* nowIso,
                      },
                      pool: now,
                    };
                  }),
              ),
            );
          // Machine-wide: sessions in their own dirs move too, while they run (shared-login ones follow cswap).
          const sessions = driver === "claudeAgent" ? yield* switchOwnDirSessions(key) : undefined;
          // The default instance's name and limits follow the switch now, not at the next 5-minute check.
          yield* Effect.forkDetach(
            Effect.flatMap(ProviderRegistry.ProviderRegistry, (registry) =>
              registry.refresh(driver),
            ),
          );
          return sessions === undefined ? used : { ...used, sessions };
        }),
      ),
    [BATON_ACCOUNT_WS_METHODS.onLimit]: () =>
      run(Effect.flatMap(AccountRotationPolicy, (policy) => policy.read)).pipe(
        Effect.map((policy) => ({ policy })),
      ),
    [BATON_ACCOUNT_WS_METHODS.weekly]: (input) =>
      run(
        Effect.flatMap(ProviderRegistry.ProviderRegistry, (registry) => registry.getProviders),
      ).pipe(Effect.map((providers) => ({ instances: instancesWeekly(providers, input.driver) }))),
    [BATON_ACCOUNTS_WS_METHODS.list]: () =>
      run(Effect.flatMap(TessayaAccounts, (accounts) => accounts.list)),
    [BATON_ACCOUNT_WS_METHODS.threadKept]: (input) =>
      run(Effect.flatMap(ThreadAccountMoves, (moves) => moves.kept(input.threadId))).pipe(
        Effect.map((keep) => ({ keep })),
      ),
    [BATON_ACCOUNT_WS_METHODS.threadKeep]: (input) =>
      run(Effect.flatMap(ThreadAccountMoves, (moves) => moves.keep(input))).pipe(
        Effect.map((keep) => ({ keep })),
      ),
    [BATON_ACCOUNT_WS_METHODS.setOnLimit]: (input) =>
      run(Effect.flatMap(AccountRotationPolicy, (policy) => policy.set(input.policy))).pipe(
        Effect.map((policy) => ({ policy })),
      ),
    [BATON_WS_METHODS.workSessionList]: (input) =>
      run(
        Effect.flatMap(WorkSessionService, (ws) =>
          Effect.map(ws.list(input), (sessions) => ({ workSessions: sessions })),
        ),
      ),
    [BATON_WS_METHODS.workSessionCreate]: (input) =>
      run(
        Effect.flatMap(WorkSessionService, (ws) =>
          Effect.map(ws.create(input), (workSession) => ({ workSession })),
        ),
      ),
    [BATON_WS_METHODS.workSessionUpdate]: (input) =>
      run(
        Effect.flatMap(WorkSessionService, (ws) =>
          Effect.map(ws.update(input), (workSession) => ({ workSession })),
        ),
      ),
    [BATON_WS_METHODS.workSessionAttachThread]: (input) =>
      run(
        Effect.flatMap(WorkSessionService, (ws) =>
          Effect.map(ws.attachThread(input), (workSession) => ({ workSession })),
        ),
      ),
    [BATON_WS_METHODS.workSessionDetachThread]: (input) =>
      run(
        Effect.flatMap(WorkSessionService, (ws) =>
          Effect.map(ws.detachThread(input), (workSession) => ({ workSession })),
        ),
      ),
    [BATON_WS_METHODS.workSessionStartThread]: (input) =>
      run(
        Effect.gen(function* () {
          const workSessions = yield* WorkSessionService;
          const engine = yield* TessayaEngine;
          const providerInstances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
          const workSession = yield* workSessions.get(input.id);
          // Upstream's launch path, so worktree bootstrap, checkpoints and analytics behave as
          // for a thread started from the sidebar. Defaulting to the work session's own checkout
          // keeps sequential providers on the same branch.
          yield* engine.launchThread({
            tag: "work-session",
            threadId: input.threadId,
            projectId: workSession.projectId,
            title: input.title,
            modelSelection: input.modelSelection,
            runtimeMode: input.runtimeMode,
            interactionMode: input.interactionMode,
            worktreePath: input.worktreePath ?? workSession.primaryWorktreePath,
            branch: input.branch ?? workSession.baseBranch,
            text: "",
          });
          const instance = yield* providerInstances.getInstance(input.modelSelection.instanceId);
          const attached = yield* workSessions.attachThread({
            id: input.id,
            threadId: input.threadId,
            providerInstanceId: input.modelSelection.instanceId,
            providerDriver: instance?.driverKind ?? null,
            origin: "created",
            ...(input.role === undefined ? {} : { role: input.role }),
          });
          return { workSession: attached };
        }),
      ),
    [BATON_HANDOFF_WS_METHODS.workSessionHandoff]: (input) => run(handoff(input)),
    [BATON_LIVE_WS_METHODS.liveAttach]: (input) =>
      run(Effect.flatMap(AdoptedSessionService, (adopted) => liveAttach(adopted, input))),
    [BATON_LIVE_WS_METHODS.liveAdopt]: (input) => liveAdopt(input),
    [BATON_LIVE_WS_METHODS.liveSetAccount]: (input) =>
      run(
        Effect.gen(function* () {
          const refusal = liveSwitchRefusal(
            (yield* (yield* TessayaAccounts).list).accounts,
            input.accountKey,
          );
          if (refusal !== null) return { state: "refused" as const, detail: refusal };
          const accounts = yield* (yield* AccountPoolService)
            .read(ProviderDriverKind.make("claudeAgent"))
            .pipe(
              Effect.map((read) => read.accounts),
              Effect.orElseSucceed(() => []),
            );
          const result = yield* liveSetAccount(input, accounts);
          if (result.state !== "busy") return result;
          yield* (yield* ThreadAccountMoves).queueLive(input.sessionId, {
            accountKey: input.accountKey,
          });
          return { ...result, queued: true, detail: "Switches when this turn ends." };
        }),
      ),
    [BATON_LIVE_WS_METHODS.liveSetModel]: (input) =>
      run(
        Effect.gen(function* () {
          const adopted = yield* AdoptedSessionService;
          const catalog = yield* TessayaSessionCatalogService;
          const claudeModels = (yield* (yield* ProviderRegistry.ProviderRegistry).getProviders)
            .filter((provider) => provider.driver === "claudeAgent")
            .flatMap((provider) => provider.models.map((model) => model.slug));
          const services = yield* Effect.context<never>();
          const result = yield* Effect.promise(() =>
            setModelResumingStopped({
              run: () =>
                Effect.runPromiseWith(services)(liveSetModel(adopted, input, claudeModels)),
              // The same session id, in Herdr; a resume that made no pane did not bring it back.
              resume: async () =>
                (
                  await Effect.runPromiseWith(services)(
                    catalog.resume({ sessionId: input.sessionId }),
                  )
                ).pane !== null,
              // @effect-diagnostics-next-line globalTimers:off
              wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
            }),
          );
          if (result.state !== "busy") return result;
          // A busy session gets it when it goes idle, never typed into a turn or a question on screen.
          yield* (yield* ThreadAccountMoves).queueLive(input.sessionId, {
            ...(input.model === undefined ? {} : { model: input.model }),
            ...(input.effort === undefined ? {} : { effort: input.effort }),
          });
          return { ...result, queued: true, detail: "Applies when this turn ends." };
        }),
      ),
    [BATON_LIVE_WS_METHODS.liveState]: (input) =>
      run(
        Effect.gen(function* () {
          const providers = yield* (yield* ProviderRegistry.ProviderRegistry).getProviders;
          const effort = yield* liveEffort(input.sessionId, (model) =>
            defaultEffortOf(providers, model),
          );
          const { queued, applying, failure } = yield* (yield* ThreadAccountMoves).liveQueued(
            input.sessionId,
          );
          return { effort, queued, applying, failure, limit: yield* liveLimit(input.sessionId) };
        }),
      ),
    [BATON_LIVE_WS_METHODS.liveCancelQueued]: (input) =>
      run(Effect.flatMap(ThreadAccountMoves, (moves) => moves.cancelLive(input.sessionId))).pipe(
        Effect.map((cancelled) => ({ cancelled })),
      ),
    [BATON_SESSIONS_WS_METHODS.across]: (input) =>
      run(Effect.flatMap(TessayaSessionsAcross, (sessions) => sessions.list(input))),
    [BATON_LIVE_WS_METHODS.herdrSend]: (input) =>
      run(
        Effect.flatMap(
          Effect.all([AdoptedSessionService, TessayaWeaveService]),
          ([adopted, weave]) => herdrSendOrQueue(adopted, weave, input),
        ),
      ),
    // Settling a work session settles its threads in upstream too, so T3's own sidebar agrees.
    [BATON_WS_METHODS.workSessionSettle]: (input) =>
      run(
        Effect.gen(function* () {
          const engine = yield* TessayaEngine;
          const workSession = yield* (yield* WorkSessionService).settle(input);
          for (const session of workSession.providerSessions) {
            if (session.detachedAt === null) {
              yield* engine.settleThread({ tag: "work-session", threadId: session.threadId });
            }
          }
          return { workSession };
        }),
      ),
    [BATON_WS_METHODS.workSessionUnsettle]: (input) =>
      run(
        Effect.flatMap(WorkSessionService, (ws) =>
          Effect.map(ws.unsettle(input), (workSession) => ({ workSession })),
        ),
      ),
    [BATON_WS_METHODS.workSessionArchive]: (input) =>
      run(
        Effect.flatMap(WorkSessionService, (ws) =>
          Effect.map(ws.archive(input), (workSession) => ({ workSession })),
        ),
      ),
    [BATON_WS_METHODS.workSessionUnarchive]: (input) =>
      run(
        Effect.flatMap(WorkSessionService, (ws) =>
          Effect.map(ws.unarchive(input), (workSession) => ({ workSession })),
        ),
      ),
    [BATON_WS_METHODS.fleetGet]: (input) =>
      run(
        Effect.gen(function* () {
          const fleet = yield* FleetQuery.getFleet(input);
          if (input.forOutside !== true) return { fleet };
          const projects = yield* Effect.flatMap(TessayaEngine, (engine) => engine.projects);
          const pack = readPack(NodePath.dirname((yield* ServerConfig.ServerConfig).dbPath));
          const titles = new Map(projects.map((project) => [project.id as string, project.title]));
          if (input.forLinked !== true)
            return { fleet: fleetForOutside(fleet, pack, (id) => titles.get(id) ?? null) };
          const byId = new Map(projects.map((project) => [project.id as string, project]));
          const providers = yield* Effect.flatMap(
            ProviderRegistry.ProviderRegistry,
            (registry) => registry.getProviders,
          );
          const labels = new Map(providers.map((p) => [p.instanceId as string, p.displayName]));
          return {
            fleet: fleetForOutside(fleet, pack, (id) => titles.get(id) ?? null, {
              project: (id) => {
                const project = byId.get(id);
                return project === undefined ? null : tessayaProjectKey(project);
              },
              account: (entry) => workAccount(entry, (id) => labels.get(id)),
            }),
          };
        }),
      ),
    // Settings → Health on web, desktop and mobile: the same snapshot and diagnosis as her tool.
    [BATON_HEALTH_WS_METHODS.get]: (input) =>
      run(TessayaHealth.explain(input.symptom ?? "any", { kind: "owner", id: "settings" })),
    // Settings → Health: the reports with their status, and the way back (withdraw, delete).
    [BATON_REPORTS_WS_METHODS.call]: (input) =>
      run(
        Effect.flatMap(ProblemReports, (r) =>
          input.op === "sync"
            ? r.syncSince(input.since ?? 0)
            : input.op === undefined || input.id === undefined
              ? r.view
              : r.call(input.op, input.id),
        ),
      ),
    [BATON_REPORTS_WS_METHODS.feed]: (input) =>
      run(Effect.flatMap(ProblemReports, (r) => r.feed(input))),
    [BATON_WATCH_WS_METHODS.watchGet]: () =>
      run(
        Effect.gen(function* () {
          const fleet = yield* FleetQuery.getFleet({});
          const live = yield* (yield* TessayaSessionCatalogService).watchFindings;
          return {
            findings: [...watchFleet(fleet.entries, yield* Clock.currentTimeMillis), ...live],
          };
        }),
      ),
    [BATON_JOB_WS_METHODS.jobList]: () => run(Effect.map(JobFlow.listJobs(), (jobs) => ({ jobs }))),
    [BATON_JOB_WS_METHODS.jobTeam]: (input) => run(teamBoard(input)),
    [BATON_JOB_WS_METHODS.jobStart]: (input) => run(JobFlow.startJob(input)),
    [BATON_JOB_WS_METHODS.jobPlace]: (input) => run(JobFlow.placeJob(input)),
    [BATON_JOB_WS_METHODS.jobHandoff]: (input) => run(handoffTo(input)),
    [BATON_JOB_WS_METHODS.jobLead]: (input) =>
      run(Effect.map(JobFlow.moveJobLead(input), (terms) => ({ terms }))),
    [BATON_JOB_WS_METHODS.jobAgree]: (input) =>
      run(Effect.map(JobFlow.agreeJob(input.id), (terms) => ({ terms }))),
    [BATON_JOB_WS_METHODS.jobRefine]: (input) =>
      run(Effect.map(JobFlow.refineJob(input), (terms) => ({ terms }))),
    [BATON_JOB_WS_METHODS.jobGrant]: (input) =>
      run(
        Effect.flatMap(TessayaJobService, (jobs) =>
          Effect.map(jobs.grant(input.id, input.channel), (terms) => ({ terms })),
        ),
      ),
    [BATON_JOB_WS_METHODS.jobStop]: (input) =>
      run(Effect.map(JobFlow.stopJob(input.id), (stopped) => ({ stopped }))),
    [BATON_JOB_WS_METHODS.jobSplit]: (input) =>
      run(Effect.map(JobFlow.splitJob(input), (started) => ({ started }))),
    [BATON_JOB_WS_METHODS.jobSchedule]: (input) =>
      run(Effect.map(JobFlow.scheduleJob(input), (terms) => ({ terms }))),
    [BATON_JOB_WS_METHODS.jobRevoke]: (input) =>
      run(
        Effect.flatMap(TessayaJobService, (jobs) =>
          Effect.map(jobs.revoke(input.id, input.channel), (terms) => ({ terms })),
        ),
      ),
    [BATON_WEAVE_WS_METHODS.send]: (input) =>
      run(
        Effect.flatMap(TessayaWeaveService, (weave) =>
          Effect.map(weave.send(input), (record) => ({ weave: record })),
        ),
      ),
    [BATON_WEAVE_WS_METHODS.list]: (input) =>
      run(
        Effect.flatMap(TessayaWeaveService, (weave) =>
          Effect.map(weave.list(input.limit), (items) => ({ items })),
        ),
      ),
    [BATON_WEAVE_WS_METHODS.tick]: () =>
      run(Effect.flatMap(TessayaWeaveService, (weave) => weave.tick)),
    [BATON_SESSIONS_WS_METHODS.list]: (input) =>
      run(Effect.flatMap(TessayaSessionCatalogService, (s) => s.list(input))),
    [BATON_SESSIONS_WS_METHODS.folders]: (input) =>
      run(Effect.flatMap(TessayaSessionCatalogService, (s) => s.folders(input))),
    [BATON_SESSIONS_WS_METHODS.resume]: (input) =>
      run(Effect.flatMap(TessayaSessionCatalogService, (s) => s.resume(input))),
    [BATON_SESSIONS_WS_METHODS.create]: (input) =>
      run(Effect.flatMap(TessayaSessionCatalogService, (s) => s.create(input))),
    [BATON_SESSIONS_WS_METHODS.autoResume]: (input) =>
      run(Effect.flatMap(TessayaSessionCatalogService, (s) => s.watchdog(input))),
    [BATON_SESSIONS_WS_METHODS.retireHandoff]: (input) =>
      run(Effect.flatMap(TessayaSessionCatalogService, (s) => s.retireHandoff(input))),
    [BATON_SESSIONS_WS_METHODS.reattach]: (input) =>
      run(Effect.flatMap(TessayaSessionCatalogService, (s) => s.reattach(input))),
    [BATON_SESSIONS_WS_METHODS.moveIntoTessaya]: (input) =>
      run(Effect.flatMap(TessayaSessionCatalogService, (s) => s.moveIntoTessaya(input))),
    [BATON_SESSIONS_WS_METHODS.openInTerminal]: (input) =>
      run(Effect.flatMap(TessayaSessionCatalogService, (s) => s.openInTerminal(input))),
    [BATON_SESSIONS_WS_METHODS.mainSession]: (input) =>
      run(Effect.flatMap(TessayaSessionCatalogService, (s) => s.mainSession(input))),
    [BATON_SESSIONS_WS_METHODS.sessionDefaults]: () =>
      run(Effect.flatMap(TessayaSessionCatalogService, (s) => s.sessionDefaults)),
    [BATON_SESSIONS_WS_METHODS.inFlight]: () =>
      run(Effect.flatMap(TessayaSessionCatalogService, (s) => s.inFlight())),
    [BATON_SESSIONS_WS_METHODS.waiting]: (input) =>
      run(Effect.flatMap(TessayaSessionCatalogService, (s) => s.waiting(input))),
    [BATON_SESSIONS_WS_METHODS.kept]: (input) =>
      run(Effect.flatMap(TessayaSessionCatalogService, (s) => s.kept(input))),
    [BATON_SESSIONS_WS_METHODS.cleanup]: (input) =>
      run(Effect.flatMap(TessayaSessionCatalogService, (s) => s.cleanup(input))),
    [BATON_SESSIONS_WS_METHODS.send]: (input) =>
      run(Effect.flatMap(TessayaSessionCatalogService, (s) => s.send(input))),
    [BATON_CLOUD_WS_METHODS.read]: (input) =>
      run(Effect.flatMap(TessayaCloudService, (cloud) => cloud.call(input, "read"))),
    [BATON_CLOUD_WS_METHODS.act]: (input) =>
      run(Effect.flatMap(TessayaCloudService, (cloud) => cloud.call(input, "act"))),
    [BATON_CLOUD_WS_METHODS.approve]: (input) =>
      run(Effect.flatMap(TessayaCloudService, (cloud) => cloud.call(input, "approve"))),
    [BATON_HOME_WS_METHODS.call]: (input) => run(serveHomeCall(input, homeActorOf(input))),
    [BATON_DEVICES_WS_METHODS.call]: (input) =>
      run(serveSettingsDevicesCall(input, devicesActorOf(input))),
    [BATON_VOICE_WS_METHODS.call]: (input) => run(serveVoiceCall(input)),
    [BATON_LEARN_WS_METHODS.call]: (input) => run(serveLearnCall(input)),
    [BATON_PERSONA_OPS_WS_METHODS.call]: (input) =>
      run(Effect.flatMap(PersonaOps, (v) => v.call(input))),
    [BATON_PHONE_PAIRING_WS_METHODS.issue]: () => run(PhonePairing.issue()),
    [BATON_PHONE_PAIRING_WS_METHODS.signOut]: () => run(HouseholdDevices.signOutCaller()),
    [BATON_CAST_WS_METHODS.get]: () =>
      Effect.flatMap(SessionMember, (member) =>
        run(
          // the reverse of body focus: he (only he) sees which conversation has her body
          Effect.zipWith(
            Effect.flatMap(TessayaCast, (c) => c.view),
            member === OWNER_MEMBER_ID ? bodyHolderLine() : Effect.succeed(null),
            (view, focus) => (focus === null ? view : { ...view, focus }),
          ),
        ),
      ),
    // A signed-in client with operate scope is his own app: verified for the cast's guard.
    [BATON_CAST_WS_METHODS.call]: (input) =>
      run(
        Effect.flatMap(TessayaCast, (c) =>
          Effect.mapError(c.call(input, true), (reason) => new CastError({ reason })),
        ),
      ),
    [BATON_PHONE_WS_METHODS.call]: (input) =>
      run(
        Effect.flatMap(HouseholdCaller, (caller) => {
          // His desktop answers a card as him at his desk; any other device as its own member (REQ-25-141).
          if (input.op !== "cardAnswer" || caller.desktop === true) return phoneCall(input);
          const { id, index } = input.args;
          return typeof id === "string" && id.length <= 80 && Number.isInteger(index)
            ? Effect.map(answerCardAsCaller(id, index as number), (value) => ({ value }))
            : Effect.fail(new BatonPhoneError({ reason: "That phone call was not understood." }));
        }),
      ),
    [BATON_RECORD_WS_METHODS.list]: (input) =>
      run(
        Effect.flatMap(TessayaRecordService, (record) =>
          Effect.map(record.query(input), (entries) => ({ entries })),
        ),
      ),
    [TESSAYA_ACTIVITY_WS_METHODS.list]: (input) => run(activityList(input)),
    [TESSAYA_ACTIVITY_WS_METHODS.why]: (input) => run(activityWhy(input)),
    [TESSAYA_DOOR_WS_METHODS.names]: () => run(Effect.flatMap(TessayaDoor, (door) => door.names)),
    [TESSAYA_DOOR_WS_METHODS.setName]: (input) =>
      run(
        Effect.flatMap(TessayaDoor, (door) =>
          Effect.zipWith(
            door.setName(input.environmentId, input.name),
            door.names,
            (error, names) => ({
              error,
              names,
            }),
          ),
        ),
      ),
    [TESSAYA_HOUSEHOLD_WS_METHODS.call]: (input) =>
      run(Effect.flatMap(TessayaHousehold, (household) => household.call(input))),
    [BATON_BRAIN_WS_METHODS.usage]: (input) => run(brainUsageReport(input, JobFlow.usageUnits)),
    [BATON_BRAIN_WS_METHODS.record]: (input) => run(recordDesktopUsage(input)),
    [BATON_PERSONAS_WS_METHODS.list]: () => run(personasList),
    [BATON_PERSONAS_WS_METHODS.change]: (input) => run(changePersona(input, { owner: true })),
    [BATON_PROMPT_LAB_WS_METHODS.call]: (input) =>
      run(Effect.flatMap(PromptLab, (lab) => lab.call(input))),
    [BATON_PULSE_WS_METHODS.react]: (input) =>
      run(Effect.map(Pulse.react(input.reaction, input.row), (line) => ({ line }))),
    [BATON_RECORD_WS_METHODS.append]: (input) =>
      run(
        Effect.flatMap(TessayaRecordService, (record) =>
          Effect.as(record.appendFromClient(input), {}),
        ),
      ),
    [BATON_DICTATION_WS_METHODS.cleanupApi]: (input) =>
      run(
        Effect.flatMap(DictationCleanupApi, (api) => api.cleanup(input)).pipe(
          Effect.catchTags({
            ServerSettingsError: () =>
              Effect.fail(new DictationCleanupError({ reason: "unreadable-key" })),
            // shortcut: the wire has no "refused" reason yet; the server log names the role and why.
            BrainRefused: () => Effect.fail(new DictationCleanupError({ reason: "unreachable" })),
          }),
        ),
      ),
    [BATON_DICTATION_WS_METHODS.cleanupUsage]: (input) =>
      run(
        Effect.flatMap(DictationCleanupApi, (api) => api.subscriptionUsed(input)).pipe(
          Effect.as({}),
        ),
      ),
    [BATON_DICTATION_WS_METHODS.cleanupApiStatus]: () =>
      run(
        Effect.flatMap(DictationCleanupApi, (api) => api.configured).pipe(
          Effect.map((configured) => ({ configured })),
          Effect.orElseSucceed(() => ({ configured: false })),
        ),
      ),
    [BATON_DESKTOP_SETTINGS_WS_METHODS.get]: () =>
      run(Effect.flatMap(TessayaDesktopSettings, (settings) => settings.get)),
    [BATON_DESKTOP_SETTINGS_WS_METHODS.set]: (input) =>
      run(Effect.flatMap(TessayaDesktopSettings, (settings) => settings.set(input.patch))),
    [BATON_DESKTOP_SETTINGS_WS_METHODS.sync]: (input) =>
      run(
        Effect.flatMap(TessayaDesktopSettings, (settings) => settings.sync(input)).pipe(
          // His Voice ID switches: what he set on the desktop goes to her brain first, then the brain's come back.
          Effect.flatMap((answer) =>
            voiceIdGate(input.voiceIdGate === undefined ? {} : { set: input.voiceIdGate }).pipe(
              Effect.orElseSucceed(Option.none),
              Effect.map((g) => (Option.isNone(g) ? answer : { ...answer, voiceIdGate: g.value })),
            ),
          ),
          Effect.flatMap((answer) =>
            voiceLearning().pipe(
              Effect.orElseSucceed(Option.none),
              Effect.map((l) =>
                Option.isNone(l) ? answer : { ...answer, voiceLearning: l.value.slice(0, 20) },
              ),
            ),
          ),
          Effect.flatMap((answer) => Effect.map(readGrants, (grants) => ({ ...answer, grants }))),
          // His pronunciations from her brain; left out while it can't be reached, so the desktop keeps its copy.
          Effect.flatMap((answer) =>
            pronunciations().pipe(
              Effect.orElseSucceed(Option.none),
              Effect.map((p) => (Option.isNone(p) ? answer : { ...answer, pronounce: p.value })),
            ),
          ),
        ),
      ),
    [BATON_COMMITMENT_WS_METHODS.list]: () =>
      run(
        Effect.flatMap(TessayaCommitmentService, (commitments) =>
          Effect.map(commitments.list, (items) => ({ items })),
        ),
      ),
    [BATON_COMMITMENT_WS_METHODS.upsert]: (input) =>
      run(
        Effect.flatMap(TessayaCommitmentService, (commitments) =>
          Effect.map(commitments.upsert(input.items), (applied) => ({ applied })),
        ),
      ),
    [BATON_UPCOMING_WS_METHODS.list]: (input) =>
      run(Effect.flatMap(TessayaUpcoming, (upcoming) => upcoming.list(input))),
    // A click on his own screen: Tessaya's own items change at once, his own still ask (the house gate).
    [BATON_UPCOMING_WS_METHODS.change]: (input) =>
      run(
        Effect.flatMap(TessayaUpcoming, (upcoming) =>
          upcoming.change(input, { who: "the Director", surface: "settings" }),
        ),
      ),
    [BATON_CONSENT_WS_METHODS.list]: () => run(Effect.map(readGrants, (keys) => ({ keys }))),
    // Dies when her brain can't be reached, so the desktop keeps what it wrote and sends it again.
    [BATON_SCRATCHPAD_WS_METHODS.call]: (input) =>
      run(
        scratchpad(input).pipe(
          Effect.orDie,
          Effect.flatMap((r) =>
            Option.isSome(r) ? Effect.succeed(r.value) : Effect.die("No Scratchpad reached."),
          ),
        ),
      ),
    [BATON_CONSENT_WS_METHODS.set]: (input) =>
      run(Effect.map(setGrant(input.key, input.allow), (keys) => ({ keys }))),
    [BATON_MEMORY_WS_METHODS.list]: (input) =>
      run(Effect.map(listFromSettings(input), (items) => ({ items }))),
    [BATON_MEMORY_WS_METHODS.search]: (input) =>
      run(Effect.map(searchFromSettings(input), (hits) => ({ hits }))),
    [BATON_MEMORY_WS_METHODS.add]: (input) =>
      run(
        Effect.flatMap(TessayaMemoryService, (memory) =>
          Effect.map(memory.add(input), (item) => ({ item })),
        ),
      ),
    [BATON_MEMORY_WS_METHODS.history]: (input) =>
      run(
        Effect.flatMap(TessayaMemoryService, (memory) =>
          Effect.map(
            memory.history(input.id, { agent: input.agent, admin: input.admin }),
            (versions) => ({ versions }),
          ),
        ),
      ),
    [BATON_MEMORY_WS_METHODS.restore]: (input) =>
      run(
        Effect.flatMap(TessayaMemoryService, (memory) =>
          Effect.map(memory.restore(input.id, input.version), (item) => ({ item })),
        ),
      ),
    [BATON_MEMORY_WS_METHODS.edit]: (input) =>
      run(Effect.map(editFromSettings(input), (item) => ({ item }))),
    [BATON_MEMORY_WS_METHODS.pin]: (input) =>
      run(
        Effect.flatMap(TessayaMemoryService, (memory) =>
          Effect.map(memory.pin(input.id, input.pinned), (item) => ({ item })),
        ),
      ),
    [BATON_MEMORY_WS_METHODS.forget]: (input) =>
      run(Effect.map(forgetFromSettings(input.id), (forgotten) => ({ forgotten }))),
    [BATON_MEMORY_WS_METHODS.accept]: (input) =>
      run(
        Effect.flatMap(TessayaMemoryService, (memory) =>
          Effect.map(memory.accept(input.id), (item) => ({ item })),
        ),
      ),
    [BATON_MEMORY_WS_METHODS.recall]: (input) =>
      run(
        input.text === undefined
          ? // Standing memory for a session's first prompt; a sentence goes through the turn pipeline.
            Effect.flatMap(Effect.all([TessayaMemoryService, asking]), ([memory, reader]) =>
              memory.recall({ ...input, reader }),
            )
          : Effect.flatMap(Effect.all([TessayaTurn, MemoryViewer]), ([turn, viewer]) =>
              Effect.map(
                turn.begin({
                  vessel: vesselOf(viewer),
                  origin: viewer === "desktop" ? "desktop" : "a browser",
                  text: input.text!,
                  persona: input.agent,
                  project: input.scopeRef,
                  timeZone: input.timeZone,
                  turnRef: input.turnRef,
                }),
                // The web's turn reads one block: her feeling leads it, as it did before it had its own line.
                (c) => ({
                  block: [c.feeling, c.block].filter((b) => b !== "").join("\n\n"),
                  ids: c.ids,
                }),
              ),
            ),
      ),
    [BATON_MEMORY_WS_METHODS.used]: (input) =>
      run(
        Effect.flatMap(TessayaMemoryService, (memory) =>
          Effect.map(memory.used(input.turnRef), (items) => ({ items })),
        ),
      ),
    [BATON_MEMORY_WS_METHODS.learn]: (input) =>
      run(
        input.origin === undefined
          ? // A turn: the same pipeline, and the same rules on what may teach, as every vessel.
            Effect.flatMap(Effect.all([TessayaTurn, MemoryViewer]), ([turn, viewer]) =>
              Effect.map(
                turn.end(
                  {
                    vessel: vesselOf(viewer),
                    origin: viewer === "desktop" ? "desktop" : "a browser",
                    text: input.said,
                    persona: input.agent,
                    project: input.project ?? null,
                    timeZone: input.timeZone,
                    turnRef: input.turnRef,
                    tainted: input.tainted,
                    addressed: input.addressed,
                    speaker: input.speaker,
                  },
                  { reply: input.reply, previous: input.previous ?? null },
                ),
                (learned) => learned ?? { stored: 0, held: 0 },
              ),
            )
          : Effect.flatMap(TessayaMemoryLearning, (learning) =>
              learning.learn({
                origin: input.origin ?? "turn",
                said: input.said,
                reply: input.reply,
                sourceRef: input.turnRef ?? null,
                tainted: input.tainted,
                project: input.project ?? null,
                previous: input.previous ?? null,
                ...(input.agent === undefined ? {} : { agent: input.agent }),
                ...(input.at === undefined ? {} : { at: input.at }),
                ...(input.timeZone === undefined ? {} : { timeZone: input.timeZone }),
              }),
            ),
      ),
    [BATON_MEMORY_WS_METHODS.import]: (input) => run(importFolder(input.folder)),
    [BATON_MEMORY_WS_METHODS.pull]: (input) => run(pullAction(input.action)),
    [BATON_MEMORY_WS_METHODS.historySearch]: (input) =>
      run(
        Effect.map(searchHistory(input), (answer) =>
          answer.ok ? { found: true, text: answer.text } : { found: false, text: answer.why },
        ),
      ),
    [BATON_MEMORY_WS_METHODS.syncState]: () =>
      run(Effect.flatMap(TessayaMemorySync, (sync) => sync.state)),
    [BATON_MEMORY_WS_METHODS.syncSetEnabled]: (input) =>
      run(Effect.flatMap(TessayaMemorySync, (sync) => Effect.as(sync.setEnabled(input.on), {}))),
    [BATON_MEMORY_WS_METHODS.syncAddPeer]: (input) =>
      run(Effect.flatMap(TessayaMemorySync, (sync) => Effect.as(sync.addPeer(input), {}))),
    [BATON_MEMORY_WS_METHODS.syncForget]: (input) =>
      run(
        Effect.flatMap(TessayaMemorySync, (sync) =>
          Effect.as(sync.forget(input.environmentId), {}),
        ),
      ),
    [BATON_MEMORY_WS_METHODS.syncRun]: () =>
      run(Effect.flatMap(TessayaMemorySync, (sync) => sync.run)),
    [BATON_MEMORY_WS_METHODS.syncHello]: () =>
      run(Effect.flatMap(TessayaMemoryService, (memory) => memory.syncHello)),
    [BATON_MEMORY_WS_METHODS.syncPull]: (input) =>
      run(Effect.flatMap(TessayaMemoryService, (memory) => memory.changesSince(input.since))),
    [BATON_MEMORY_WS_METHODS.syncPush]: (input) =>
      run(
        Effect.flatMap(TessayaMemoryService, (memory) =>
          Effect.map(memory.applyChanges(input.from, input.changes, input.upTo), (applied) => ({
            applied,
          })),
        ),
      ),
    [BATON_MEMORY_WS_METHODS.export]: () =>
      run(
        Effect.flatMap(TessayaMemoryService, (memory) =>
          Effect.map(memory.exportMarkdown, (markdown) => ({ markdown })),
        ),
      ),
    [BATON_ORCHESTRATION_WS_METHODS.ruleCreate]: (input) =>
      run(
        Effect.flatMap(OrchestrationRuleService, (rules) =>
          Effect.map(rules.create(input), (rule) => ({ rule })),
        ),
      ),
    [BATON_ORCHESTRATION_WS_METHODS.ruleList]: (input) =>
      run(
        Effect.flatMap(OrchestrationRuleService, (rules) =>
          Effect.map(rules.list(input), (listed) => ({ rules: listed })),
        ),
      ),
    [BATON_ORCHESTRATION_WS_METHODS.ruleDisable]: (input) =>
      run(
        Effect.flatMap(OrchestrationRuleService, (rules) =>
          Effect.map(rules.setStatus({ id: input.id, status: "disabled" }), (rule) => ({ rule })),
        ),
      ),
    [BATON_ORCHESTRATION_WS_METHODS.ruleEnable]: (input) =>
      run(
        Effect.flatMap(OrchestrationRuleService, (rules) =>
          Effect.map(rules.setStatus({ id: input.id, status: "enabled" }), (rule) => ({ rule })),
        ),
      ),
    [BATON_ORCHESTRATION_WS_METHODS.ruleConfirm]: (input) =>
      run(
        Effect.gen(function* () {
          const rules = yield* OrchestrationRuleService;
          const firing = yield* rules.getFiring(input.firingId);
          if (firing === null) {
            return yield* new OrchestrationFiringNotFoundError({ firingId: input.firingId });
          }
          // Answering the gate settles that firing either way; a refusal is a completed
          // decision, and rules sequenced behind it stay parked because only `completed`
          // releases them.
          yield* rules.completeFiring({
            firingId: input.firingId,
            outcome: input.confirmed ? "completed" : "skipped",
            producedThreadId: null,
            detail: input.confirmed ? "Confirmed." : "Declined.",
          });
          if (input.confirmed) {
            yield* (yield* TessayaOrchestrationReactor)
              .evaluate({
                workSessionId: firing.workSessionId,
                changedThreadId: null,
                // Not the rule that asked: re-firing it would re-ask in the same second (D29).
                skipRuleId: firing.ruleId,
              })
              .pipe(Effect.ignoreCause({ log: true }));
          }
          const listed = yield* rules.list({
            workSessionId: firing.workSessionId,
            includeDisabled: true,
          });
          return { rules: listed };
        }),
      ),
    [BATON_INTENT_WS_METHODS.intentResolve]: (input) =>
      run(
        Effect.flatMap(TessayaIntentService, (intents) =>
          Effect.map(
            intents.resolve({
              text: input.text,
              focusedWorkSessionId: input.focusedWorkSessionId ?? null,
              // Absent means no: a preview that fires on every pause in typing must not spend a
              // model call each time (D50).
              allowModel: input.allowModel ?? false,
            }),
            (resolution) => ({ resolution }),
          ),
        ),
      ),
    [BATON_INTENT_WS_METHODS.intentRun]: (input) =>
      run(
        Effect.flatMap(TessayaIntentService, (intents) =>
          intents.run({
            text: input.text,
            focusedWorkSessionId: input.focusedWorkSessionId ?? null,
          }),
        ),
      ),
    [BATON_INTENT_WS_METHODS.intentList]: (input) =>
      run(
        Effect.flatMap(TessayaIntentService, (intents) =>
          Effect.map(
            intents.list({
              workSessionId: input.workSessionId ?? null,
              limit: input.limit ?? null,
            }),
            (recorded) => ({ intents: recorded }),
          ),
        ),
      ),
    [BATON_ADOPTED_WS_METHODS.adoptedDiscover]: () =>
      run(Effect.flatMap(AdoptedSessionService, (adopted) => adopted.discover)),
    [BATON_ADOPTED_WS_METHODS.adoptedRegister]: (input) =>
      run(
        Effect.flatMap(AdoptedSessionService, (adopted) =>
          Effect.map(adopted.register(input), (session) => ({ session })),
        ),
      ),
    [BATON_ADOPTED_WS_METHODS.adoptedList]: (input) =>
      run(
        Effect.flatMap(AdoptedSessionService, (adopted) =>
          Effect.map(adopted.list(input), (sessions) => ({ sessions })),
        ),
      ),
    [BATON_ADOPTED_WS_METHODS.adoptedRefresh]: (input) =>
      run(
        Effect.flatMap(AdoptedSessionService, (adopted) =>
          Effect.map(adopted.refresh(input), (session) => ({ session })),
        ),
      ),
    [BATON_ADOPTED_WS_METHODS.adoptedDetach]: (input) =>
      run(
        Effect.flatMap(AdoptedSessionService, (adopted) =>
          Effect.map(adopted.detach(input.id), (session) => ({ session })),
        ),
      ),
    [BATON_ADOPTED_WS_METHODS.adoptedSendInput]: (input) =>
      run(Effect.flatMap(AdoptedSessionService, (adopted) => adopted.sendInput(input))),
    [BATON_ADOPTED_WS_METHODS.adoptedReadOutput]: (input) =>
      run(Effect.flatMap(AdoptedSessionService, (adopted) => adopted.readOutput(input))),
    [BATON_WS_METHODS.subscribeWorkSessions]: () =>
      context === null
        ? Stream.die(unavailable())
        : workSessionStream(Context.get(context, WorkSessionService)),
  } satisfies RpcGroup.HandlersFrom<LegacyRpcs>;
});

type LegacyRpcs = Exclude<
  RpcGroup.Rpcs<typeof TessayaRpcGroup>,
  { readonly _tag: `tessaya.${string}` }
>;

// Rename R1: each tessaya.* alias runs its old-named handler.
const withTessayaAliases = <H extends RpcGroup.HandlersFrom<LegacyRpcs>>(handlers: H) =>
  ({
    ...handlers,
    ...Object.fromEntries(
      Object.entries(handlers).map(([tag, handler]) => [tessayaSpelling(tag), handler]),
    ),
  }) as H & { readonly [K in keyof H & string as TessayaSpelling<K>]: H[K] };

export const make = Effect.flatMap(makeHandlers, (handlers) =>
  TessayaRpcGroup.toHandlers(withTessayaAliases(handlers)),
);
