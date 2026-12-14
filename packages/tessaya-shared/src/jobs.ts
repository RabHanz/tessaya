/**
 * The rules of a job (D145), pure: which group it is in, what its permissions say in words, whether
 * a cap has been reached, whether a public message needs his yes, and which account the worker uses.
 */
import {
  DEFAULT_JOB_LIMITS,
  type TessayaJob,
  type TessayaJobGrant,
  type TessayaJobGroup,
  type TessayaJobLeadMove,
  type TessayaJobLimits,
  type TessayaJobPermissions,
  type TessayaJobTool,
  type TessayaGrantKind,
  type TessayaJobPhase,
  type TessayaJobRevision,
  type TessayaPlanLease,
  type TessayaSessionState,
  type WorkSessionSynopsis,
} from "@t3tools/tessaya-contracts";

import type { LineEvent } from "./expression.ts";
import { keyOfRow } from "./patterns.ts";

/** running, needs him, done or failed: from the work session's state and whether it was settled. */
export const jobGroup = (state: TessayaSessionState, settled: boolean): TessayaJobGroup => {
  if (state === "failed") return "failed";
  if (state === "needs_approval" || state === "needs_input" || state === "limited")
    return "needs_you";
  if (settled || state === "done_unseen") return "done";
  return "running";
};

/** The group on the Jobs page: a job waiting for his OK is one that needs him, whatever its thread's state. */
export const jobGroupFor = (
  state: TessayaSessionState,
  settled: boolean,
  phase: TessayaJobPhase,
): TessayaJobGroup =>
  phase === "awaiting_agreement"
    ? "needs_you"
    : phase === "drafting_plan" &&
        state !== "failed" &&
        state !== "needs_input" &&
        state !== "needs_approval"
      ? "running"
      : jobGroup(state, settled);

const TOOL_WORDS: Readonly<Record<TessayaJobTool, string>> = {
  read: "read files",
  edit: "change files",
  shell: "run commands",
  web: "use the web",
  sessions: "message other sessions",
};

const list = (items: ReadonlyArray<string>): string =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

const duration = (minutes: number): string =>
  minutes % 60 === 0 && minutes >= 60
    ? `${minutes / 60} hour${minutes === 60 ? "" : "s"}`
    : `${minutes} minutes`;

/** The permissions, limits and grants as the sentence on the job card. */
export const permissionsSummary = (
  permissions: TessayaJobPermissions,
  limits: TessayaJobLimits,
  grants: ReadonlyArray<TessayaJobGrant>,
  lease?: TessayaPlanLease | null,
): string => {
  const where = [...permissions.projects.map((p) => `the ${p} project`), ...permissions.folders];
  const parts = [
    where.length === 0 ? "Works nowhere yet." : `Works in ${list(where)}.`,
    permissions.tools.length === 0
      ? "May not use any tool."
      : `May ${list(permissions.tools.map((t) => TOOL_WORDS[t]))}${permissions.tools.includes("web") ? "" : "; no web"}.`,
    `Stops after ${duration(limits.wallClockMinutes)} or ${limits.workerTurns} turns${limits.dollars === null ? "" : `, or $${limits.dollars} of spend (as far as the worker's own log shows)`}.`,
  ];
  const live = grants.filter((g) => g.revokedAt === null);
  const standing = live
    .filter((g) => g.channel !== "start" && g.channel !== "retry")
    .map((g) => g.channel.replace("_", " "));
  if (live.some((g) => g.channel === "start")) parts.push("Starts without waiting for your OK.");
  if (live.some((g) => g.channel === "retry")) {
    parts.push("Retries a failed worker by itself, within its retry budget.");
  }
  parts.push(
    standing.length === 0
      ? "Asks you before it sends anything public."
      : `May send ${list(standing)} without asking; asks for anything else public.`,
  );
  if (lease != null)
    parts.push(
      `Its agreed plan may ${list(lease.acts)} on ${list([...lease.sites, ...lease.apps])} without asking; anything risky still asks.`,
    );
  return parts.join(" ");
};

/** The job has gone past a cap it was given. Spend only counts when a dollar cap was set. */
export const limitReached = (
  limits: TessayaJobLimits,
  used: { readonly minutes: number; readonly turns: number; readonly dollars?: number },
): "time" | "turns" | "spend" | null =>
  used.minutes >= limits.wallClockMinutes
    ? "time"
    : used.turns >= limits.workerTurns
      ? "turns"
      : limits.dollars !== null && (used.dollars ?? 0) >= limits.dollars
        ? "spend"
        : null;

/** A public message always asks, unless this job holds a standing permission for that channel, not revoked. */
export const outboundDecision = (
  grants: ReadonlyArray<TessayaJobGrant>,
  channel: TessayaGrantKind,
): "ask" | "standing" =>
  grants.some((g) => g.channel === channel && g.revokedAt === null) ? "standing" : "ask";

export const withGrant = (
  grants: ReadonlyArray<TessayaJobGrant>,
  channel: TessayaGrantKind,
  at: string,
): ReadonlyArray<TessayaJobGrant> =>
  outboundDecision(grants, channel) === "standing"
    ? grants
    : [...grants, { channel, grantedAt: at, revokedAt: null }];

/** Revoking keeps the row, as the log of what was allowed and when. */
export const withRevoked = (
  grants: ReadonlyArray<TessayaJobGrant>,
  channel: TessayaGrantKind,
  at: string,
): ReadonlyArray<TessayaJobGrant> =>
  grants.map((g) => (g.channel === channel && g.revokedAt === null ? { ...g, revokedAt: at } : g));

export const jobLimits = (given?: Partial<TessayaJobLimits>): TessayaJobLimits => ({
  ...DEFAULT_JOB_LIMITS,
  ...given,
});

export interface WorkerCandidate {
  readonly key: string;
  readonly usable: boolean;
  /** Each window the account reports; a window it does not report is not in the list. */
  readonly windows: ReadonlyArray<{ readonly usedPercent: number }>;
}

/**
 * The account with the most headroom, by its tightest window. An account that reports no session window
 * (Optima) is judged on the windows it does report, and one that reports none counts as half free.
 */
export const pickWorkerAccount = (candidates: ReadonlyArray<WorkerCandidate>): string | null => {
  const headroom = (c: WorkerCandidate) =>
    c.windows.length === 0 ? 50 : Math.min(...c.windows.map((w) => 100 - w.usedPercent));
  const usable = candidates.filter((c) => c.usable && headroom(c) > 0);
  return (
    [...usable].sort((a, b) => headroom(b) - headroom(a) || a.key.localeCompare(b.key))[0]?.key ??
    null
  );
};

/** Does an edit give the job more than it had: a new folder, project or tool, or a longer leash? */
export const permissionsWiden = (
  before: { readonly permissions: TessayaJobPermissions; readonly limits: TessayaJobLimits },
  after: { readonly permissions: TessayaJobPermissions; readonly limits: TessayaJobLimits },
): boolean => {
  const grew = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
    b.some((x) => !a.includes(x));
  return (
    grew(before.permissions.folders, after.permissions.folders) ||
    grew(before.permissions.projects, after.permissions.projects) ||
    grew(before.permissions.tools, after.permissions.tools) ||
    after.limits.wallClockMinutes > before.limits.wallClockMinutes ||
    after.limits.workerTurns > before.limits.workerTurns ||
    (after.limits.dollars ?? 0) > (before.limits.dollars ?? 0)
  );
};

export interface JobLifecycle {
  readonly phase: TessayaJobPhase;
  readonly revisions: ReadonlyArray<TessayaJobRevision>;
  readonly grants: ReadonlyArray<TessayaJobGrant>;
}

export type JobEvent =
  /** The worker, in plan mode, has written the plan and its questions into the thread. */
  | { readonly type: "plan_ready" }
  /** He, or Baton for him, said something about the job; `widens` when it gives the job more. */
  | { readonly type: "refined"; readonly revision: TessayaJobRevision; readonly widens: boolean }
  /** His explicit agreement: spoken, the button, or a reply in the thread. */
  | { readonly type: "agreed" };

/**
 * Where a job goes (D145): planning, waiting for his OK, running. The worker runs a turn that does the
 * work only in `approved`. His words are always kept. A job with a standing permission to start skips
 * the wait; a refinement that widens what it may do sends even that one back to wait.
 */
export const reduceJob = (state: JobLifecycle, event: JobEvent): JobLifecycle => {
  switch (event.type) {
    case "plan_ready":
      if (state.phase !== "drafting_plan") return state;
      return {
        ...state,
        phase:
          outboundDecision(state.grants, "start") === "standing"
            ? "approved"
            : "awaiting_agreement",
      };
    case "refined": {
      const revisions = [...state.revisions, event.revision];
      if (state.phase === "approved") {
        // Work is under way: more context joins it, and only a wider leash stops it to ask again.
        return { ...state, revisions, phase: event.widens ? "awaiting_agreement" : "approved" };
      }
      return { ...state, revisions, phase: "drafting_plan" };
    }
    case "agreed":
      // Agreeing to a plan that is not written yet starts nothing.
      return state.phase === "awaiting_agreement" ? { ...state, phase: "approved" } : state;
  }
};

/** Whether the worker may take a turn that does the work, rather than planning. */
export const workerMayExecute = (state: JobLifecycle): boolean => state.phase === "approved";

/** The label on the Jobs page for a job that has not started. */
export const phaseLabel = (phase: TessayaJobPhase): string | null =>
  phase === "drafting_plan"
    ? "Writing the plan"
    : phase === "awaiting_agreement"
      ? "Waiting for your OK"
      : null;

const GROUP_WORDS: Readonly<Record<TessayaJobGroup, string>> = {
  running: "running",
  needs_you: "needs him",
  done: "done",
  failed: "failed",
};

/** A persona's ended jobs from its Record lines (newest first): each job counts once, by its latest line. */
export const trackOf = (
  lines: ReadonlyArray<{ readonly ref: string | null; readonly outcome: string }>,
): { readonly done: number; readonly failed: number } => {
  const latest = new Map<string, string>();
  for (const l of lines) if (l.ref !== null && !latest.has(l.ref)) latest.set(l.ref, l.outcome);
  const outcomes = [...latest.values()];
  return {
    done: outcomes.filter((o) => o === GROUP_WORDS.done).length,
    failed: outcomes.filter((o) => o === GROUP_WORDS.failed || o.startsWith("stopped at its"))
      .length,
  };
};

/** A persona's newest Record lines on the team board: its own bookkeeping (her pulse's log) would read as open news. */
export const boardLines = <R extends { readonly kind: string; readonly outcome: string }>(
  rows: ReadonlyArray<R>,
  n = 3,
): ReadonlyArray<R> => rows.filter((r) => keyOfRow(r) !== null).slice(0, n);

/**
 * The team board as an agent reads it, without each member's latest episode: an episode is how a finished talk ended,
 * and its open ends ("still waiting for his yes") were read out as news long after they were settled (14 Dec gate).
 * Agents recall episodes as dated memories; the owner's Now page still shows them.
 */
export const agentBoard = <M extends { readonly episode: unknown }>(board: {
  readonly members: ReadonlyArray<M>;
}) => ({ ...board, members: board.members.map((m) => ({ ...m, episode: null })) });

/** Where a job stands, in the words the Record keeps. */
const jobOutcome = (j: Pick<TessayaJob, "phase" | "group" | "limitReached">): string =>
  j.phase === "drafting_plan" && j.group !== "needs_you"
    ? "writing its plan"
    : j.phase === "awaiting_agreement"
      ? "plan waits for his OK"
      : j.limitReached !== null
        ? `stopped at its ${j.limitReached} limit`
        : GROUP_WORDS[j.group];

/**
 * What a finished job did, in one short line from what its worker reported (its synopsis): the last finding, then the
 * files it changed and its checks. Null when it reported nothing. Pure.
 */
export const jobResult = (
  synopsis: Pick<WorkSessionSynopsis, "recentFindings" | "changedFiles" | "validation"> | null,
): string | null => {
  if (synopsis === null) return null;
  // The worker's own summary first; a recorded event when it wrote none.
  const finding =
    synopsis.recentFindings.findLast((f) => f.source === "model") ?? synopsis.recentFindings.at(-1);
  const files = synopsis.changedFiles.length;
  const passed = synopsis.validation.filter((v) => v.outcome === "passed").length;
  const failed = synopsis.validation.filter((v) => v.outcome === "failed").length;
  const parts = [
    finding === undefined
      ? null
      : finding.text
          .replace(/\s+/g, " ")
          .replace(/[.!]+$/, "")
          .slice(0, 160),
    files === 0 ? null : `${files} file${files === 1 ? "" : "s"} changed`,
    failed > 0
      ? `${failed} check${failed === 1 ? "" : "s"} failed`
      : passed > 0
        ? "checks passed"
        : null,
  ].filter((p): p is string => p !== null);
  return parts.length === 0 ? null : parts.join("; ");
};

/** What is said aloud where a job was asked when its standing changes to this, or null for a change not worth a word. */
export const jobNotice = (
  title: string,
  outcome: string,
  result: string | null = null,
): string | null =>
  outcome === "plan waits for his OK"
    ? `The plan for ${title} is ready in its thread.`
    : outcome === GROUP_WORDS.done
      ? result === null
        ? `${title} is done.`
        : `${title} is done: ${result}.`
      : outcome === GROUP_WORDS.failed
        ? result === null
          ? `${title} failed.`
          : `${title} failed: ${result}.`
        : outcome === GROUP_WORDS.needs_you
          ? `${title} needs you.`
          : outcome.startsWith("stopped at its ")
            ? `${title} ${outcome}.`
            : null;

/** The moment a job's change is, for her own words (`jobNotice` is the plain line), or null for none. */
export const jobMoment = (
  outcome: string,
): { readonly event: LineEvent; readonly facts: Readonly<Record<string, string>> } | null =>
  outcome === "plan waits for his OK"
    ? { event: "job.plan", facts: {} }
    : outcome === GROUP_WORDS.done
      ? { event: "job.done", facts: {} }
      : outcome === GROUP_WORDS.failed
        ? { event: "job.failed", facts: {} }
        : outcome === GROUP_WORDS.needs_you
          ? { event: "job.needs", facts: {} }
          : outcome.startsWith("stopped at its ")
            ? {
                event: "job.stopped",
                facts: { limit: outcome.replace(/^stopped at its | limit$/g, "") },
              }
            : null;

/**
 * The jobs whose standing changed since `seen`, which is updated in place. A job seen for the first
 * time counts: one held up for him seconds after it started is otherwise never said. The server seeds
 * `seen` with the jobs it starts with, so a restart does not announce them again.
 */
export const jobChanges = <
  J extends Pick<TessayaJob, "workSessionId" | "phase" | "group" | "limitReached">,
>(
  jobs: ReadonlyArray<J>,
  seen: Map<string, string>,
): ReadonlyArray<{ readonly job: J; readonly outcome: string }> =>
  jobs.flatMap((job) => {
    const outcome = jobOutcome(job);
    const was = seen.get(job.workSessionId);
    seen.set(job.workSessionId, outcome);
    return was === outcome ? [] : [{ job, outcome }];
  });

/**
 * The first message to a worker thread created in plan mode: his words exactly, then the written
 * permissions, then what to do first. Never his words reworded.
 */
export const workerFirstMessage = (input: {
  readonly verbatim: string;
  readonly permissionsSummary: string;
  /** How to frame the job (the operating-system pack, D148), after his words and before the rest. */
  readonly frame?: string;
  /** What memory recalls for his words, as the assistant's turns get it. */
  readonly memory?: string;
  /** A part of a larger plan that he has already agreed: no planning pause. */
  readonly agreed?: boolean;
}): string =>
  [
    `He asked: ${input.verbatim}`,
    ...(input.frame === undefined || input.frame === "" ? [] : [input.frame]),
    ...(input.memory === undefined || input.memory === "" ? [] : [input.memory]),
    `What you may do: ${input.permissionsSummary}`,
    input.agreed === true
      ? "This is one part of a larger plan he has already agreed. Do it now, inside what you were allowed, and report what changed, the evidence, and what blocks you."
      : "Plan first. Write the plan, and any question you need answered, here in this thread. Do not start the work. He will refine the plan here and tell you when to go.",
  ].join("\n\n");

interface Face {
  readonly id: string;
  readonly name: string;
  readonly role: string;
}

/**
 * Who a lead move goes to: the persona he named (by name or pack id), or with `back` whoever led before the last
 * move. Null with the reason when there is no one.
 */
export const leadTarget = <P extends Face>(
  personas: ReadonlyArray<P>,
  moves: ReadonlyArray<TessayaJobLeadMove>,
  said: { readonly to?: string | undefined; readonly back?: boolean | undefined },
): { readonly ok: true; readonly persona: P } | { readonly ok: false; readonly why: string } => {
  const word =
    said.back === true
      ? moves.findLast((m) => m.declined === undefined)?.from
      : said.to?.trim().toLowerCase();
  if (word === undefined)
    return {
      ok: false,
      why:
        said.back === true
          ? "No one led this job before to give it back to."
          : "Say who should lead it.",
    };
  const persona = personas.find((p) => p.id === word || p.name.toLowerCase() === word);
  return persona === undefined
    ? { ok: false, why: `There is no persona called ${said.to ?? word}. Say who should lead it.` }
    : { ok: true, persona };
};

/** What the new lead is told once: done, what is pending, and the last thing he said about the job. */
export const leadHandoffNote = (input: {
  readonly from: string;
  readonly title: string;
  readonly phase: TessayaJobPhase;
  readonly pendingApprovals: number;
  readonly lastDone: string | null;
  readonly lastSaid: string | null;
}): string => {
  const clip = (t: string) => (t.length <= 160 ? t : `${t.slice(0, 159)}…`);
  const pending = [
    input.phase === "drafting_plan"
      ? "its plan is still being drafted"
      : input.phase === "awaiting_agreement"
        ? "its plan waits for his yes"
        : null,
    input.pendingApprovals > 0
      ? `${input.pendingApprovals} approval${input.pendingApprovals === 1 ? "" : "s"} wait${input.pendingApprovals === 1 ? "s" : ""} for him (they carry over)`
      : null,
  ].filter((p) => p !== null);
  return [
    `${input.from} handed you the job "${input.title}"; its worker carries on as it was.`,
    input.lastDone === null ? null : `Done so far: ${clip(input.lastDone)}`,
    `Pending: ${pending.length === 0 ? "nothing waits on him" : pending.join("; ")}.`,
    input.lastSaid === null ? null : `Last thing he said about it: "${clip(input.lastSaid)}"`,
  ]
    .filter((l) => l !== null)
    .join(" ");
};

/** The worker's one note: who it reports to now and what that lead cares about. */
export const workerLeadNote = (lead: Face): string =>
  `${lead.name} leads this job now (${lead.role.split(";")[0]!.trim().replace(/\.$/, "")}). Carry on with the same plan and permissions; report to ${lead.name}. Nothing else changes, so do not start over.`;

/**
 * The jobs a persona leads, for its own turns, and when to point him at a teammate: only on a real mismatch or
 * blocker, never switching by itself, and never again for a job where he kept it (`kept`, by name). Empty with no jobs.
 */
export const leadFitLine = (
  jobs: ReadonlyArray<{ readonly title: string; readonly kept: ReadonlyArray<string> }>,
): string => {
  if (jobs.length === 0) return "";
  const listed = jobs
    .slice(0, 5)
    .map((j) =>
      j.kept.length === 0
        ? `"${j.title}"`
        : `"${j.title}" (he kept you on it over ${j.kept.join(" and ")}: never suggest a hand-over for it again)`,
    )
    .join("; ");
  return `You lead these jobs: ${listed}. If what he asks about one of them is clearly outside what you do, or you are stuck where a teammate is clearly stronger (tessaya_team_board has each one's strengths and record), say so once, plainly, with the reason, and offer both: hand it to them, or he gives you more to go on and you carry on. Never move it yourself, and never for work you can do. On his yes, tessaya_job_lead moves it. If he says you carry on, call tessaya_job_lead with declined, then treat the job as wholly yours: do what you can, say plainly what you cannot do, and never name that teammate for it again.`;
};
