/**
 * Memory over the wire (D150, docs/baton/MEMORY.md). The same shapes as `MemoryItem` in
 * `@t3tools/tessaya-shared/memory`; the server checks they stay assignable.
 */
import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "@t3tools/contracts";

export const BATON_MEMORY_WS_METHODS = {
  list: "baton.memory.list",
  search: "baton.memory.search",
  add: "baton.memory.add",
  edit: "baton.memory.edit",
  history: "baton.memory.history",
  restore: "baton.memory.restore",
  pin: "baton.memory.pin",
  forget: "baton.memory.forget",
  accept: "baton.memory.accept",
  recall: "baton.memory.recall",
  used: "baton.memory.used",
  export: "baton.memory.export",
  learn: "baton.memory.learn",
  import: "baton.memory.import",
  pull: "baton.memory.pull",
  /** The history index of past work, on the server that holds it (D5): this one, or a paired peer. */
  historySearch: "baton.memory.historySearch",
  syncHello: "baton.memory.syncHello",
  syncPull: "baton.memory.syncPull",
  syncPush: "baton.memory.syncPush",
  /** This server's own sync with its paired peers (GEN-6): the desktop app's session only. */
  syncState: "baton.memory.syncState",
  syncSetEnabled: "baton.memory.syncSetEnabled",
  syncAddPeer: "baton.memory.syncAddPeer",
  syncForget: "baton.memory.syncForget",
  syncRun: "baton.memory.syncRun",
} as const;

export const TessayaMemoryKind = Schema.Literals([
  "note",
  "preference",
  "fact",
  "decision",
  "correction",
  "episode",
  "learning",
  "skill",
  "understanding",
]);
export const TessayaMemorySource = Schema.Literals([
  "user",
  "thread",
  "job",
  "import",
  "sync",
  "felt",
  "reflection",
]);
export const TessayaMemoryScope = Schema.Literals(["global", "project", "person"]);

export const TessayaMemoryItem = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: TessayaMemoryKind,
  text: TrimmedNonEmptyString,
  source: TessayaMemorySource,
  sourceRef: Schema.NullOr(Schema.String),
  scope: TessayaMemoryScope,
  scopeRef: Schema.NullOr(Schema.String),
  confidence: Schema.Number,
  pinned: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  lastUsedAt: Schema.NullOr(IsoDateTime),
  expiresAt: Schema.NullOr(IsoDateTime),
  supersededBy: Schema.NullOr(Schema.String),
  proposed: Schema.Boolean,
  /** The persona it was learned with; with `visibility: persona` only that persona recalls it. */
  persona: Schema.optionalKey(Schema.NullOr(Schema.String)),
  visibility: Schema.optionalKey(Schema.Literals(["household", "persona"])),
  /** The vessel kind that heard it, and the voice that told it. */
  surface: Schema.optionalKey(Schema.NullOr(Schema.String)),
  speaker: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** How much a soul's lived moment weighs, 0 to 1 (REQ-04-097). */
  importance: Schema.optionalKey(Schema.NullOr(Schema.Number)),
});
export type TessayaMemoryItem = typeof TessayaMemoryItem.Type;

export const TessayaMemoryQuery = Schema.Struct({
  text: Schema.optionalKey(Schema.String),
  kinds: Schema.optionalKey(Schema.Array(TessayaMemoryKind)),
  scope: Schema.optionalKey(TessayaMemoryScope),
  scopeRef: Schema.optionalKey(Schema.NullOr(Schema.String)),
  includeSuperseded: Schema.optionalKey(Schema.Boolean),
  includeProposed: Schema.optionalKey(Schema.Boolean),
  limit: Schema.optionalKey(Schema.Number),
  /** The persona asking (its pack id); a walled project's items then only reach its team. */
  agent: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(60))),
  /** His own view: sees walled projects without a persona. Only the desktop app's own session may set it. */
  admin: Schema.optionalKey(Schema.Boolean),
});
export type TessayaMemoryQuery = typeof TessayaMemoryQuery.Type;

export const TessayaMemoryDraft = Schema.Struct({
  kind: TessayaMemoryKind,
  text: Schema.String,
  source: TessayaMemorySource,
  sourceRef: Schema.optionalKey(Schema.NullOr(Schema.String)),
  scope: Schema.optionalKey(TessayaMemoryScope),
  scopeRef: Schema.optionalKey(Schema.NullOr(Schema.String)),
  confidence: Schema.optionalKey(Schema.Number),
  pinned: Schema.optionalKey(Schema.Boolean),
  expiresAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
  tainted: Schema.optionalKey(Schema.Boolean),
  /** The id this one replaces; the old item stays as history. */
  supersedes: Schema.optionalKey(Schema.String),
  /** When an imported item was first written where it came from. Honoured for `source: "import"` only. */
  createdAt: Schema.optionalKey(IsoDateTime),
});
export type TessayaMemoryDraft = typeof TessayaMemoryDraft.Type;

export const TessayaMemoryItemResult = Schema.Struct({ item: TessayaMemoryItem });
export const TessayaMemoryListResult = Schema.Struct({ items: Schema.Array(TessayaMemoryItem) });
export const TessayaMemorySearchResult = Schema.Struct({
  hits: Schema.Array(Schema.Struct({ item: TessayaMemoryItem, score: Schema.Number })),
});
export const TessayaMemoryEditInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  text: Schema.optionalKey(Schema.String),
  kind: Schema.optionalKey(TessayaMemoryKind),
  /** "Make household": every persona may recall it; "persona" keeps it to the persona it was learned with. */
  visibility: Schema.optionalKey(Schema.Literals(["household", "persona"])),
});
/** One earlier wording of an item (KIRO-4), kept when it changed. */
export const TessayaMemoryVersion = Schema.Struct({
  version: Schema.Number,
  text: Schema.String,
  kind: TessayaMemoryKind,
  at: Schema.String,
  by: Schema.Literals(["him", "consolidate", "rewrite", "sync", "import"]),
  why: Schema.String,
});
/** `agent` and `admin` as for a list: the desktop's own view, or a persona's walled one. */
export const TessayaMemoryHistoryInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  agent: Schema.optionalKey(Schema.String),
  admin: Schema.optionalKey(Schema.Boolean),
});
export const TessayaMemoryHistoryResult = Schema.Struct({
  versions: Schema.Array(TessayaMemoryVersion),
});
/** An earlier wording back as a new version; the history is never rewritten. */
export const TessayaMemoryRestoreInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  version: Schema.Number,
});
export const TessayaMemoryPinInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  pinned: Schema.Boolean,
});
export const TessayaMemoryRefInput = Schema.Struct({ id: TrimmedNonEmptyString });
export const TessayaMemoryForgetResult = Schema.Struct({ forgotten: Schema.Boolean });
export const TessayaMemoryRecallInput = Schema.Struct({
  text: Schema.optionalKey(Schema.String),
  scopeRef: Schema.optionalKey(Schema.NullOr(Schema.String)),
  budgetTokens: Schema.optionalKey(Schema.Number),
  /** The turn the memories are for, so "what did you use?" has an answer. */
  turnRef: Schema.optionalKey(Schema.String),
  /** The persona the block is for (its pack id). Without one, nothing from a walled project comes back. */
  agent: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(60))),
  /** His IANA zone, so "yesterday" is his day. */
  timeZone: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
});
export const TessayaMemoryRecallResult = Schema.Struct({
  block: Schema.String,
  ids: Schema.Array(Schema.String),
});
/** No `turnRef` means the most recent turn that used any memory. */
export const TessayaMemoryUsedInput = Schema.Struct({
  turnRef: Schema.optionalKey(TrimmedNonEmptyString),
});
export const TessayaMemoryExportResult = Schema.Struct({ markdown: Schema.String });

/** Said in plain words to him: "that looks like a password, so I did not keep it". */
export class BatonMemoryRefusedError extends Schema.TaggedError<BatonMemoryRefusedError>()(
  "BatonMemoryRefusedError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

/** After a turn: what he said and what came back, for the extractor (D150). Dictation is never sent. */
/** Who spoke, as voice ID judged the turn; the private stores' gate reads the same shape. */
export const TessayaTurnSpeaker = Schema.Struct({
  kind: Schema.Literals(["owner", "saved", "guest", "unverified"]),
  personId: Schema.NullOr(Schema.String),
  verified: Schema.Boolean,
  inherited: Schema.Boolean,
  /** Unverified only because the vessel has no Voice ID to run: the one unverified voice that teaches his store. */
  voiceIdOff: Schema.optionalKey(Schema.Boolean),
});
export const TessayaMemoryLearnInput = Schema.Struct({
  said: Schema.String,
  reply: Schema.String,
  /** The turn read something from outside, so nothing from it is kept without his yes. */
  tainted: Schema.Boolean,
  project: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** A conversation episode's `conversation:<persona id>:<first>-<last turn>` (the server checks it); else the turn. */
  turnRef: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(128))),
  /** The exchange before, so "yes, do that from now on" has a referent. */
  previous: Schema.optionalKey(Schema.String),
  /** The persona whose turn it was (its pack id). */
  agent: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(60))),
  /** "conversation": `said` is a persona's turns since its last episode, kept as one episode (MEM-18). */
  origin: Schema.optionalKey(Schema.Literal("conversation")),
  /** When it happened (ISO): a conversation episode is dated from its last turn. */
  at: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(40))),
  /** His IANA zone, kept for the episodes the server writes on its own. */
  timeZone: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
  /** Said to her (the turn pipeline's envelope); absent counts as said to her. */
  addressed: Schema.optionalKey(Schema.Boolean),
  /** Who spoke, by voice; null or absent for a typed turn in his own window. */
  speaker: Schema.optionalKey(Schema.NullOr(TessayaTurnSpeaker)),
});
export const TessayaMemoryLearnResult = Schema.Struct({
  stored: Schema.Number,
  held: Schema.Number,
  /** A conversation episode: "kept" or "skip" moves the desktop past those turns; "retry" sends them again. */
  episode: Schema.optionalKey(Schema.Literals(["kept", "skip", "retry"])),
});

/** Sync between servers (D150, MEMORY.md section 6): last writer wins, a tombstone beats an older item. */
export const TessayaMemoryTombstone = Schema.Struct({
  id: TrimmedNonEmptyString,
  deletedAt: IsoDateTime,
  origin: Schema.String,
});
export const TessayaMemoryChange = Schema.Struct({
  item: Schema.NullOr(TessayaMemoryItem),
  tombstone: Schema.NullOr(TessayaMemoryTombstone),
  writer: Schema.String,
});
export type TessayaMemoryChange = typeof TessayaMemoryChange.Type;
export const TessayaMemorySyncHelloResult = Schema.Struct({
  origin: Schema.String,
  /** For each peer server: the newest change of theirs this one has applied. */
  cursors: Schema.Record(Schema.String, Schema.String),
});
export const TessayaMemorySyncPullInput = Schema.Struct({ since: Schema.NullOr(Schema.String) });
export const TessayaMemorySyncPullResult = Schema.Struct({
  origin: Schema.String,
  changes: Schema.Array(TessayaMemoryChange),
  upTo: Schema.String,
});
export const TessayaMemorySyncPushInput = Schema.Struct({
  from: Schema.String,
  changes: Schema.Array(TessayaMemoryChange),
  upTo: Schema.String,
});
export const TessayaMemorySyncPushResult = Schema.Struct({ applied: Schema.Number });

/** A paired peer as the server keeps it, without its credential. */
export const TessayaMemorySyncPeer = Schema.Struct({
  environmentId: Schema.String,
  label: Schema.String,
  expiresAt: Schema.Number,
});
export type TessayaMemorySyncPeer = typeof TessayaMemorySyncPeer.Type;
export const TessayaMemorySyncStateResult = Schema.Struct({
  enabled: Schema.Boolean,
  peers: Schema.Array(TessayaMemorySyncPeer),
});
export const TessayaMemorySyncSetEnabledInput = Schema.Struct({ on: Schema.Boolean });
/** A credential a pairing returned; it only ever goes back to `origin`. */
export const TessayaMemorySyncAddPeerInput = Schema.Struct({
  environmentId: TrimmedNonEmptyString,
  label: Schema.String,
  origin: TrimmedNonEmptyString,
  /** The URL the window reaches it at, with any relay path; absent, the origin itself. */
  baseUrl: Schema.optionalKey(TrimmedNonEmptyString),
  token: TrimmedNonEmptyString,
  expiresAt: Schema.Number,
});
/** A change to this server's sync peers that was refused or could not be made; nothing was written. */
export class TessayaMemorySyncError extends Schema.TaggedError<TessayaMemorySyncError>()(
  "BatonMemorySyncError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}
export const TessayaMemorySyncForgetInput = Schema.Struct({ environmentId: TrimmedNonEmptyString });
export const TessayaMemorySyncRunResult = Schema.Struct({
  servers: Schema.Number,
  applied: Schema.Number,
  refused: Schema.Array(Schema.Struct({ environmentId: Schema.String, label: Schema.String })),
});

/** A folder of markdown learnings on the server's machine, read and never written (MEMORY.md section 7). */
export const TessayaMemoryImportInput = Schema.Struct({ folder: TrimmedNonEmptyString });
export const TessayaMemoryImportResult = Schema.Struct({
  files: Schema.Number,
  added: Schema.Number,
  refused: Schema.Number,
  unchanged: Schema.Number,
});

/** The scheduled pull of learnings from the history index; what it finds is held for his yes (D150). */
export const TessayaMemoryPullInput = Schema.Struct({
  action: Schema.Literals(["status", "enable", "disable", "run"]),
});
export const TessayaMemoryHistorySearchInput = Schema.Struct({
  query: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(300))),
  session: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
  /** His own view, through walls: the desktop app only. */
  admin: Schema.optionalKey(Schema.Boolean),
});
/** `found` is false when no server with the index answered; `text` then says why in plain words. */
export const TessayaMemoryHistorySearchResult = Schema.Struct({
  found: Schema.Boolean,
  text: Schema.String,
});
export const TessayaMemoryPullResult = Schema.Struct({
  enabled: Schema.Boolean,
  found: Schema.Number,
  held: Schema.Number,
  message: Schema.String,
});
