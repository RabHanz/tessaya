/* oxlint-disable t3code/no-low-value-comments -- Baton file predating upstream's rule (D82) */
/**
 * Baton's migrations, in their own number space and their own tracking table.
 *
 * Why this is separate from `Migrations.ts`
 * ----------------------------------------
 * Upstream's manifest is a single ascending list, and the migrator runs exactly
 * the entries whose id is greater than the highest id recorded in the table —
 * anything at or below it is **silently skipped**. Baton's first six
 * migrations were numbered 054–059 inside that list, which put this fork on a
 * collision course with upstream's next migration: the moment upstream adds its
 * own 054, one of two things happens and both are bad. Merged into our
 * manifest, two entries claim the same id and the migrator fails with
 * `Duplicates`. Renumbered around ours, upstream's new migration sits below our
 * highest applied id and never runs at all — the schema silently diverges and
 * the first symptom is a query against a column that was never added.
 *
 * Putting Baton's migrations in a second manifest with `table:
 * "fabric_sql_migrations"` removes the shared number space entirely. Upstream's
 * list stays byte-identical to theirs, so the file most likely to conflict on
 * every sync stops conflicting; Baton numbers from 1 again and can add
 * migrations without caring what upstream did. Nothing in upstream's migrator
 * had to be reshaped — `MigratorOptions.table` is theirs, and it exists for
 * exactly this.
 *
 * See the maintainers' decision log D48.
 */

import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";

import Migration0001 from "./Migrations/Baton/001_WorkSessions.ts";
import Migration0002 from "./Migrations/Baton/002_WorkSessionSynopsis.ts";
import Migration0003 from "./Migrations/Baton/003_OrchestrationRules.ts";
import Migration0004 from "./Migrations/Baton/004_Intents.ts";
import Migration0005 from "./Migrations/Baton/005_WorkSessionObservedState.ts";
import Migration0006 from "./Migrations/Baton/006_AdoptedSessions.ts";
import Migration0007 from "./Migrations/Baton/007_IntentLearning.ts";
import Migration0008 from "./Migrations/Baton/008_ThreadAccountMoves.ts";
import Migration0009 from "./Migrations/Baton/009_JobTerms.ts";
import Migration0010 from "./Migrations/Baton/010_JobParts.ts";
import Migration0011 from "./Migrations/Baton/011_JobPartSpec.ts";
import Migration0012 from "./Migrations/Baton/012_Memory.ts";
import Migration0013 from "./Migrations/Baton/013_Commitments.ts";
import Migration0014 from "./Migrations/Baton/014_Weaves.ts";
import Migration0015 from "./Migrations/Baton/015_PhoneRelay.ts";
import Migration0016 from "./Migrations/Baton/016_PhonePromptNeeds.ts";
import Migration0017 from "./Migrations/Baton/017_MemoryReceivedAt.ts";
import Migration0018 from "./Migrations/Baton/018_Record.ts";
import Migration0019 from "./Migrations/Baton/019_JobPersona.ts";
import Migration0020 from "./Migrations/Baton/020_MemoryVectors.ts";
import Migration0021 from "./Migrations/Baton/021_MemoryVersions.ts";
import Migration0022 from "./Migrations/Baton/022_Settings.ts";
import Migration0023 from "./Migrations/Baton/023_WeaveQueue.ts";
import Migration0024 from "./Migrations/Baton/024_LiveQueue.ts";
import Migration0025 from "./Migrations/Baton/025_Home.ts";
import Migration0026 from "./Migrations/Baton/026_PrivateMemory.ts";
import Migration0027 from "./Migrations/Baton/027_AskOrigin.ts";
import Migration0028 from "./Migrations/Baton/028_AskVoiceYes.ts";
import Migration0029 from "./Migrations/Baton/029_DeviceRegistry.ts";
import Migration0030 from "./Migrations/Baton/030_HouseholdMembers.ts";
import Migration0031 from "./Migrations/Baton/031_MemoryPersona.ts";
import Migration0032 from "./Migrations/Baton/032_PromptApprover.ts";
import Migration0033 from "./Migrations/Baton/033_VoiceProfiles.ts";
import Migration0034 from "./Migrations/Baton/034_MemberPreferences.ts";
import Migration0035 from "./Migrations/Baton/035_MemberPasskeys.ts";
import Migration0036 from "./Migrations/Baton/036_MemoryEntities.ts";
import Migration0037 from "./Migrations/Baton/037_BrainUsage.ts";
import Migration0038 from "./Migrations/Baton/038_JobOrigin.ts";
import Migration0039 from "./Migrations/Baton/039_Comms.ts";
import Migration0040 from "./Migrations/Baton/040_DeviceMember.ts";
import Migration0041 from "./Migrations/Baton/041_PersonaRoster.ts";
import Migration0042 from "./Migrations/Baton/042_JobPlanLease.ts";
import Migration0043 from "./Migrations/Baton/043_PersonaMood.ts";
import Migration0044 from "./Migrations/Baton/044_JobLeadMoves.ts";
import Migration0045 from "./Migrations/Baton/045_PeopleGraph.ts";
import Migration0046 from "./Migrations/Baton/046_UsageAttribution.ts";
import Migration0047 from "./Migrations/Baton/047_PromptBatch.ts";
import Migration0048 from "./Migrations/Baton/048_ActionEvents.ts";
import Migration0049 from "./Migrations/Baton/049_UnderstandingBin.ts";
import Migration0050 from "./Migrations/Baton/050_PromptMore.ts";
import Migration0051 from "./Migrations/Baton/051_ProblemReports.ts";
import Migration0052 from "./Migrations/Baton/052_PrivateTier.ts";
import Migration0053 from "./Migrations/Baton/053_Scratchpad.ts";
import Migration0054 from "./Migrations/Baton/054_AttentionThreads.ts";
import Migration0055 from "./Migrations/Baton/055_BrainOutbox.ts";
import Migration0056 from "./Migrations/Baton/056_MemoryUnsure.ts";
import Migration0057 from "./Migrations/Baton/057_AffectLedger.ts";
import Migration0058 from "./Migrations/Baton/058_RoomTranscript.ts";
import Migration0059 from "./Migrations/Baton/059_PersonAppearance.ts";
import Migration0060 from "./Migrations/Baton/060_OwnerOpenedBefore.ts";
import Migration0061 from "./Migrations/Baton/061_MemberConsent.ts";
import Migration0062 from "./Migrations/Baton/062_ChildLimits.ts";
import Migration0063 from "./Migrations/Baton/063_ExportLink.ts";
import Migration0064 from "./Migrations/Baton/064_ProfileLinks.ts";
import Migration0065 from "./Migrations/Baton/065_AskPersona.ts";
import Migration0066 from "./Migrations/Baton/066_AskVessel.ts";
import Migration0067 from "./Migrations/Baton/067_MemoryImportance.ts";

/**
 * Baton's own tracking table. Upstream's `effect_sql_migrations` is left to
 * upstream.
 */
// Legacy name (D71): live databases track Baton's migrations here; never rename it.
export const BATON_MIGRATIONS_TABLE = "fabric_sql_migrations";

const tessayaMigrationEntries = [
  [1, "WorkSessions", Migration0001],
  [2, "WorkSessionSynopsis", Migration0002],
  [3, "OrchestrationRules", Migration0003],
  [4, "Intents", Migration0004],
  [5, "WorkSessionObservedState", Migration0005],
  [6, "AdoptedSessions", Migration0006],
  [7, "IntentLearning", Migration0007],
  [8, "ThreadAccountMoves", Migration0008],
  [9, "JobTerms", Migration0009],
  [10, "JobParts", Migration0010],
  [11, "JobPartSpec", Migration0011],
  [12, "Memory", Migration0012],
  [13, "Commitments", Migration0013],
  [14, "Weaves", Migration0014],
  [15, "PhoneRelay", Migration0015],
  [16, "PhonePromptNeeds", Migration0016],
  [17, "MemoryReceivedAt", Migration0017],
  [18, "Record", Migration0018],
  [19, "JobPersona", Migration0019],
  [20, "MemoryVectors", Migration0020],
  [21, "MemoryVersions", Migration0021],
  [22, "Settings", Migration0022],
  [23, "WeaveQueue", Migration0023],
  [24, "LiveQueue", Migration0024],
  [25, "Home", Migration0025],
  [26, "PrivateMemory", Migration0026],
  [27, "AskOrigin", Migration0027],
  [28, "AskVoiceYes", Migration0028],
  [29, "DeviceRegistry", Migration0029],
  [30, "HouseholdMembers", Migration0030],
  [31, "MemoryPersona", Migration0031],
  [32, "PromptApprover", Migration0032],
  [33, "VoiceProfiles", Migration0033],
  [34, "MemberPreferences", Migration0034],
  [35, "MemberPasskeys", Migration0035],
  [36, "MemoryEntities", Migration0036],
  [37, "BrainUsage", Migration0037],
  [38, "JobOrigin", Migration0038],
  [39, "Comms", Migration0039],
  [40, "DeviceMember", Migration0040],
  [41, "PersonaRoster", Migration0041],
  [42, "JobPlanLease", Migration0042],
  [43, "PersonaMood", Migration0043],
  [44, "JobLeadMoves", Migration0044],
  [45, "PeopleGraph", Migration0045],
  [46, "UsageAttribution", Migration0046],
  [47, "PromptBatch", Migration0047],
  [48, "ActionEvents", Migration0048],
  [49, "UnderstandingBin", Migration0049],
  [50, "PromptMore", Migration0050],
  [51, "ProblemReports", Migration0051],
  [52, "PrivateTier", Migration0052],
  [53, "Scratchpad", Migration0053],
  [54, "AttentionThreads", Migration0054],
  [55, "BrainOutbox", Migration0055],
  [56, "MemoryUnsure", Migration0056],
  [57, "AffectLedger", Migration0057],
  [58, "RoomTranscript", Migration0058],
  [59, "PersonAppearance", Migration0059],
  [60, "OwnerOpenedBefore", Migration0060],
  [61, "MemberConsent", Migration0061],
  [62, "ChildLimits", Migration0062],
  [63, "ExportLink", Migration0063],
  [64, "ProfileLinks", Migration0064],
  [65, "AskPersona", Migration0065],
  [66, "AskVessel", Migration0066],
  [67, "MemoryImportance", Migration0067],
] as const;

export const tessayaMigrationManifest = tessayaMigrationEntries.map(
  ([id, name]) => [id, name] as const,
);

const makeTessayaMigrationLoader = (throughId?: number) =>
  Migrator.fromRecord(
    Object.fromEntries(
      tessayaMigrationEntries
        .filter(([id]) => throughId === undefined || id <= throughId)
        .map(([id, name, migration]) => [`${id}_${name}`, migration]),
    ),
  );

const run = Migrator.make({});

export interface RunTessayaMigrationsOptions {
  readonly toMigrationInclusive?: number | undefined;
}

/**
 * Run Baton's pending migrations against `fabric_sql_migrations`.
 *
 * Called from the SQLite persistence layer after upstream's runner, so a boot
 * applies upstream's schema first and Baton's on top of it.
 */
export const runTessayaMigrations = Effect.fn("runBatonMigrations")(function* ({
  toMigrationInclusive,
}: RunTessayaMigrationsOptions = {}) {
  const executedMigrations = yield* run({
    loader: makeTessayaMigrationLoader(toMigrationInclusive),
    table: BATON_MIGRATIONS_TABLE,
  });
  const migrations = executedMigrations.map(([id, name]) => `${id}_${name}`);
  yield* migrations.length === 0
    ? Effect.logDebug("Tessaya schema is current")
    : Effect.log("Tessaya migrations ran successfully").pipe(Effect.annotateLogs({ migrations }));
  return executedMigrations;
});
