/**
 * What the servers and the desktop ask each other every few seconds to stay alike is not an action: it changes nothing,
 * and 40,000 such rows a day buried the real ones. Only the reads and heartbeats named here are left out of the action
 * log; anything else, a shape this doesn't know included, is recorded.
 */
import {
  BATON_DESKTOP_SETTINGS_WS_METHODS,
  BATON_METHOD_OF,
  BATON_SESSIONS_WS_METHODS,
} from "@t3tools/tessaya-contracts";

import { BRAIN_TOOL, type BrainOp } from "../tessaya/BrainHost.ts";

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? (value as Readonly<Record<string, unknown>>)[key]
    : undefined;
const empty = (value: unknown) =>
  typeof value === "object" && value !== null && Object.keys(value).length === 0;

const INBOX_READS: ReadonlySet<unknown> = new Set(["pending", "expiredBatch", "promptAnswer"]);
/** A desktop's own calls: waiting for an ask, and saying how it is. What it does with one (`answer`, `fail`) counts. */
const DESK_POLLS: ReadonlySet<unknown> = new Set(["take", "renew", "state", "stateGet"]);

/** Each op's reads and heartbeats, by the payload a worker sends (BrainReceive has the shapes). */
const BRAIN_POLLS: Readonly<Partial<Record<BrainOp, (payload: unknown) => boolean>>> = {
  // Its rows are the record themselves.
  actions: () => true,
  fingerprint: () => true,
  moodView: () => true,
  voiceLearning: () => true,
  voiceIdGate: empty,
  pronounce: empty,
  vocabulary: (p) => field(p, "change") === null && field(p, "pairs") === undefined,
  consent: (p) => field(p, "a") === "read",
  householdSettings: (p) => field(p, "a") === "read",
  preferences: (p) => field(p, "a") === "rows",
  threads: (p) => field(p, "a") === "list",
  memory: (p) => field(p, "m") === "list",
  cast: (p) =>
    field(p, "a") === "view" ||
    field(p, "a") === "desks" ||
    (field(p, "a") === "call" && field(field(p, "input"), "op") === "view"),
  inbox: (p) =>
    INBOX_READS.has(field(p, "op")) ||
    (field(p, "op") === "desk" && DESK_POLLS.has(field(field(p, "args"), "op"))),
};

/** A one-method call's op ("invite" on `baton.household.call`): a name, never an argument. */
export const opOf = (payload: unknown): { readonly data?: { readonly op: string } } => {
  const op = field(payload, "op");
  return typeof op === "string" && /^[A-Za-z][\w.-]{0,39}$/.test(op) ? { data: { op } } : {};
};

/** Which change a server sent her brain; every other tool's arguments stay out, as they carry prompts. */
export const toolOpOf = (tool: string, args: unknown) => (tool === BRAIN_TOOL ? opOf(args) : {});

/** An MCP call from another of the home's servers (`linked`) that only asks. Anyone else's call is always an action. */
export const isToolPoll = (tool: string, args: unknown, linked: boolean): boolean => {
  if (!linked) return false;
  if (tool === "tessaya_fleet") return true;
  if (tool === "household_peer") {
    const op = field(field(args, "input"), "op");
    return op === "list" || op === "voices";
  }
  if (tool !== BRAIN_TOOL) return false;
  const op = String(field(args, "op"));
  return Object.hasOwn(BRAIN_POLLS, op)
    ? (BRAIN_POLLS[op as BrainOp]?.(field(args, "payload")) ?? false)
    : false;
};

/** A client call that only asks, on a method whose scope also lets it act. */
export const isRpcPoll = (method: string, payload: unknown): boolean => {
  switch (BATON_METHOD_OF.get(method) ?? method) {
    case BATON_DESKTOP_SETTINGS_WS_METHODS.get:
      return true;
    case BATON_SESSIONS_WS_METHODS.kept:
      return field(payload, "retryId") === undefined;
    case BATON_SESSIONS_WS_METHODS.autoResume:
      return field(payload, "action") === "status";
    default:
      return false;
  }
};
