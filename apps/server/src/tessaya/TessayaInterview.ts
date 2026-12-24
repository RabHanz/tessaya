/**
 * Interviewer mode: a mock job interview run by the interview coach he connected (manifest `COACH`). The coach asks
 * and marks; she speaks its lines, sends his words as said, and keeps only a note that a mock happened, never the
 * answers or marks. Starting one needs his verified voice, or his own typed session.
 */
import { OWNER_MEMBER_ID } from "@t3tools/tessaya-shared/household";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { Connectors, type ConnectorManifest, type ConnectorResult } from "./Connectors.ts";
import { TessayaRecordService } from "./TessayaRecordService.ts";
import { TurnLiveContext } from "./TurnLiveContext.ts";

/** The coach's tools, as its MCP names them; reads run freely, the round's writes carry a key. */
export const COACH: ConnectorManifest = {
  id: "interview",
  name: "the interview coach",
  tools: {
    interview_home: { tag: "read" },
    interview_get: { tag: "read" },
    interview_mock_get: { tag: "read" },
    interview_mock_start: { tag: "write", key: "idempotencyKey" },
    interview_mock_say: { tag: "write", key: "idempotencyKey" },
    interview_mock_end: { tag: "write" },
  },
};

export const INTERVIEW_OPS = ["start", "answer", "repeat", "pause", "resume", "end"] as const;
export type InterviewOp = (typeof INTERVIEW_OPS)[number];

export interface InterviewActor {
  readonly member: string | null;
  readonly via: string;
  readonly rehearsal: boolean;
  /** His voice, verified on this turn's audio. */
  readonly hisVoice: boolean;
  /** A voice was heard at all; false for a typed turn. */
  readonly heard: boolean;
  /** His words this turn, as recognised. */
  readonly said: string;
}

export interface InterviewResult {
  readonly status: "ok" | "refused" | "error";
  /** What she says, word for word. */
  readonly say: string;
  /** Where the mock stands after this. */
  readonly state: "none" | "asking" | "waiting" | "paused" | "ended";
}

export class TessayaInterview extends Context.Service<
  TessayaInterview,
  {
    readonly act: (
      actor: InterviewActor,
      input: { readonly op: InterviewOp; readonly job?: string },
    ) => Effect.Effect<InterviewResult>;
    /** A mock runs for this member: her turns with them keep no transcript and teach her memory nothing. */
    readonly running: (member: string | null) => boolean;
    /** This turn is part of a mock: one runs, or these words ended it (the debrief carries the marks). */
    readonly inMock: (member: string | null, said: string) => boolean;
  }
>()("t3/tessaya/TessayaInterview") {}

interface Turn {
  readonly who?: unknown;
  readonly text?: unknown;
  readonly ended?: unknown;
  readonly score?: {
    readonly score?: unknown;
    readonly fix?: unknown;
    readonly checks?: ReadonlyArray<{ readonly label?: unknown; readonly status?: unknown }>;
  };
}
interface Round {
  readonly roundId: string;
  readonly status: string;
  readonly turns: ReadonlyArray<Turn>;
  readonly replyStatus: string;
  readonly replyError: string | null;
}
interface Session {
  readonly roundId: string;
  readonly job: string;
  line: string;
  paused: boolean;
}

/** How long his answer waits for the interviewer's next line (the coach's runner takes about 3 to 6 s). */
const REPLY_WAIT_MS = 25_000;
const POLL_MS = 800;
const LIVE_TURNS = 4;

const DIGITS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
/** A job's name as he says it or the coach writes it: "Micro one" and "micro1" are one name. */
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/\b(zero|one|two|three|four|five|six|seven|eight|nine)\b/g, (w) =>
      String(DIGITS.indexOf(w)),
    )
    .replace(/[^a-z0-9]+/g, "");
const str = (v: unknown) => (typeof v === "string" ? v : "");

const roundOf = (data: unknown): Round | null => {
  const r = (data as { round?: Partial<Round> } | null)?.round;
  return r !== undefined && typeof r.roundId === "string" && Array.isArray(r.turns)
    ? {
        roundId: r.roundId,
        status: str(r.status),
        turns: r.turns,
        replyStatus: str(r.replyStatus),
        replyError: typeof r.replyError === "string" ? r.replyError : null,
      }
    : null;
};

const lastOf = (round: Round, who: string) => round.turns.findLast((t) => t.who === who);

/** The coach's marks on an answer, as she reads them aloud: the score and the one thing to change. */
export const marksLine = (turn: Turn | undefined): string => {
  const score = turn?.score;
  if (score === undefined || typeof score.score !== "number") return "";
  const weak = (score.checks ?? []).filter((c) => c.status === "weak").map((c) => str(c.label));
  return [
    `${score.score} out of 100.`,
    weak.length === 0 ? "" : `Weak on ${weak.filter((w) => w !== "").join(" and ")}.`,
    str(score.fix),
  ]
    .filter((s) => s !== "")
    .join(" ");
};

/** The spoken debrief from the round's marks: how many, the average, the best, and what to work on. */
export const debriefLine = (round: Round, job: string): string => {
  const marked = round.turns.filter((t) => t.who === "you" && typeof t.score?.score === "number");
  if (marked.length === 0) return `That's the ${job} mock closed. No answers were marked.`;
  const scores = marked.map((t) => t.score!.score as number);
  const mean = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
  const best = Math.max(...scores);
  const counts = new Map<string, number>();
  for (const t of marked)
    for (const c of t.score?.checks ?? [])
      if (c.status === "weak" && str(c.label) !== "")
        counts.set(str(c.label), (counts.get(str(c.label)) ?? 0) + 1);
  const worst = [...counts.entries()].toSorted((a, b) => b[1] - a[1])[0]?.[0];
  const fix = str(marked.at(-1)?.score?.fix);
  return [
    `That's the ${job} mock done: ${marked.length} answer${marked.length === 1 ? "" : "s"}, averaging ${mean}, best ${best}.`,
    worst === undefined ? "" : `The one to work on is ${worst.toLowerCase()}.`,
    fix,
    "The full marks and the transcript are in the coach's debrief.",
  ]
    .filter((s) => s !== "")
    .join(" ");
};

/** What every turn hears while a mock runs (TurnLiveContext), so his next words go to it as his answer. */
export const interviewLiveLine = (
  s: { readonly job: string; readonly paused: boolean } | null,
): string =>
  s === null
    ? "The mock interview has ended; what he says now is ordinary talk again."
    : s.paused
      ? `His ${s.job} mock interview is paused: what he says is not an answer. "Carry on" is interview resume; "end the interview" is interview end.`
      : `His ${s.job} mock interview is running: whatever he says now is his answer, so call interview with op "answer" and say back only what it returns. "Pause", "repeat the question", "carry on" and "end the interview" are its own ops. Never answer for him or coach mid-question.`;

/** A short stable key for his words, so a doubled answer in one turn is sent once. */
const hashOf = (text: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
};

/** The applications in the order he set (`order` in the coach's credential), the coach's own order after. */
export const pickJob = (
  apps: ReadonlyArray<{
    readonly applicationId: string;
    readonly company: string;
    readonly roleTitle: string;
  }>,
  order: ReadonlyArray<string>,
  named: string | undefined,
) => {
  const matches = (app: (typeof apps)[number], name: string) => {
    const n = norm(name);
    const c = norm(app.company);
    return (
      n !== "" && (c.includes(n) || (c !== "" && n.includes(c)) || norm(app.roleTitle).includes(n))
    );
  };
  const rank = (app: (typeof apps)[number]) => {
    const at = order.findIndex((o) => matches(app, o));
    return at < 0 ? order.length : at;
  };
  const ordered = apps.toSorted((a, b) => rank(a) - rank(b));
  return {
    pick:
      named === undefined || named.trim() === ""
        ? ordered[0]
        : ordered.find((a) => matches(a, named)),
    ordered,
  };
};

export const make = Effect.gen(function* () {
  const connectors = yield* Connectors;
  const record = yield* Effect.serviceOption(TessayaRecordService);
  const liveStore = yield* Effect.serviceOption(TurnLiveContext);
  // shortcut: in this server's memory; a restart forgets the session, and the round stays open on the coach.
  const sessions = new Map<string, Session>();
  // The words of the turn that ended each member's last mock, so that turn stays private too.
  const endedBy = new Map<string, string>();

  const as = (actor: InterviewActor) => ({
    member: actor.member,
    via: actor.via,
    rehearsal: actor.rehearsal,
  });
  const coach = (
    actor: InterviewActor,
    tool: string,
    args: Record<string, unknown>,
    key?: string,
  ) =>
    connectors.call(as(actor), {
      connector: COACH.id,
      tool,
      args,
      reason: "his mock interview",
      ...(key === undefined ? {} : { key }),
    });

  const live = (s: Session | null) =>
    Option.isNone(liveStore)
      ? Effect.void
      : liveStore.value.inject({
          key: "interview",
          ownerOnly: true,
          source: "interview",
          expiresAfterTurns: s === null ? 1 : LIVE_TURNS,
          line: interviewLiveLine(s),
        });

  const note = (subject: string, outcome: string, job: string) =>
    Option.isNone(record)
      ? Effect.void
      : record.value.append({
          kind: COACH.id,
          actor: "Tessaya",
          subject,
          outcome,
          detail: `a mock interview for ${job}`,
        });

  const failed = (out: ConnectorResult): InterviewResult => ({
    status: out.status === "ok" ? "error" : out.status,
    say: out.status === "ok" ? "The coach answered something I can't read." : out.line,
    state: "none",
  });

  /** The interviewer's newest line once the coach has written it, or null when it is still writing at the deadline. */
  const awaitLine = Effect.fn("TessayaInterview.awaitLine")(function* (
    actor: InterviewActor,
    roundId: string,
  ) {
    const deadline = (yield* Clock.currentTimeMillis) + REPLY_WAIT_MS;
    while (true) {
      const out = yield* coach(actor, "interview_mock_get", { roundId });
      const round = out.status === "ok" ? roundOf(out.data) : null;
      if (round === null) return { failed: out } as const;
      if (round.replyStatus !== "pending") return { round } as const;
      if ((yield* Clock.currentTimeMillis) >= deadline) return { round, pending: true } as const;
      yield* Effect.sleep(Duration.millis(POLL_MS));
    }
  });

  const finish = Effect.fn("TessayaInterview.finish")(function* (
    actor: InterviewActor,
    member: string,
    s: Session,
  ) {
    const out = yield* coach(actor, "interview_mock_end", { roundId: s.roundId });
    const round = out.status === "ok" ? roundOf(out.data) : null;
    if (round === null) return failed(out);
    sessions.delete(member);
    endedBy.set(member, actor.said);
    yield* live(null);
    yield* note("mock ended", "ok", s.job);
    return {
      status: "ok",
      say: debriefLine(round, s.job),
      state: "ended",
    } satisfies InterviewResult;
  });

  const act = Effect.fn("TessayaInterview.act")(function* (
    actor: InterviewActor,
    input: { readonly op: InterviewOp; readonly job?: string },
  ) {
    const member = actor.member;
    if (member !== OWNER_MEMBER_ID)
      return {
        status: "refused",
        say: "A mock interview is his own; only he can run one.",
        state: "none",
      } satisfies InterviewResult;
    const s = sessions.get(member);
    if (input.op === "start") {
      // Voice ID gates it: a heard voice must be his, verified on this turn; a typed turn is his own session.
      if (actor.heard && !actor.hisVoice)
        return {
          status: "refused",
          say: "I need to be sure it's you before I start a mock interview. Say it again, close to me.",
          state: s === undefined ? "none" : "asking",
        } satisfies InterviewResult;
      if (s !== undefined && (input.job === undefined || norm(s.job).includes(norm(input.job)))) {
        s.paused = false;
        yield* live(s);
        return {
          status: "ok",
          say: `We're already in it. ${s.line}`,
          state: "asking",
        } satisfies InterviewResult;
      }
      const home = yield* coach(actor, "interview_home", { limit: 60 });
      if (home.status !== "ok") return failed(home);
      const apps = (
        ((home.data as { applications?: unknown } | null)?.applications ?? []) as ReadonlyArray<
          Record<string, unknown>
        >
      ).map((a) => ({
        applicationId: str(a["applicationId"]),
        company: str(a["company"]),
        roleTitle: str(a["roleTitle"]),
      }));
      const order = (yield* connectors.settings(COACH.id, member))?.order ?? [];
      const { pick, ordered } = pickJob(apps, order, input.job);
      if (pick === undefined)
        return {
          status: "refused",
          say:
            ordered.length === 0
              ? "The coach has no jobs to practise for yet."
              : `The coach has no job called ${input.job ?? ""}. It has ${ordered.map((a) => a.company || a.roleTitle).join(", ")}.`,
          state: "none",
        } satisfies InterviewResult;
      const job = pick.company || pick.roleTitle;
      if (actor.rehearsal)
        return {
          status: "ok",
          say: `The ${job} mock would start now (a replay: none was started).`,
          state: "none",
        } satisfies InterviewResult;
      if (s !== undefined) yield* finish(actor, member, s);
      const minute = Math.floor((yield* Clock.currentTimeMillis) / 60_000);
      const started = yield* coach(
        actor,
        "interview_mock_start",
        { applicationId: pick.applicationId },
        `tessaya:start:${pick.applicationId}:${minute}`,
      );
      const round = started.status === "ok" ? roundOf(started.data) : null;
      if (round === null) return failed(started);
      const line = str(lastOf(round, "interviewer")?.text);
      const next: Session = { roundId: round.roundId, job, line, paused: false };
      sessions.set(member, next);
      endedBy.delete(member);
      yield* live(next);
      yield* note("mock started", "ok", job);
      return {
        status: "ok",
        say: `Your ${job} mock interview. ${line}`,
        state: "asking",
      } satisfies InterviewResult;
    }
    if (s === undefined)
      return {
        status: "refused",
        say: 'No mock interview is running. Say "interview me for" and the job to start one.',
        state: "none",
      } satisfies InterviewResult;
    switch (input.op) {
      case "pause": {
        s.paused = true;
        yield* live(s);
        return {
          status: "ok",
          say: "Paused. Say carry on when you're ready.",
          state: "paused",
        } satisfies InterviewResult;
      }
      case "resume":
      case "repeat": {
        s.paused = false;
        // A line that came after his answer timed out is picked up here.
        const got = yield* awaitLine(actor, s.roundId);
        if ("failed" in got) return failed(got.failed);
        const latest = str(lastOf(got.round, "interviewer")?.text);
        if (latest !== "") s.line = latest;
        yield* live(s);
        return { status: "ok", say: s.line, state: "asking" } satisfies InterviewResult;
      }
      case "end":
        return yield* finish(actor, member, s);
      case "answer": {
        if (s.paused)
          return {
            status: "refused",
            say: "We're paused. Say carry on and I'll ask it again.",
            state: "paused",
          } satisfies InterviewResult;
        const text = actor.said.trim();
        if (text === "")
          return {
            status: "refused",
            say: "I didn't catch an answer.",
            state: "asking",
          } satisfies InterviewResult;
        const said = yield* coach(
          actor,
          "interview_mock_say",
          { roundId: s.roundId, text, durationMs: null, cutOff: false },
          `tessaya:say:${s.roundId}:${hashOf(text)}`,
        );
        const marked = said.status === "ok" ? roundOf(said.data) : null;
        if (marked === null) return failed(said);
        const marks = marksLine(lastOf(marked, "you"));
        const got = yield* awaitLine(actor, s.roundId);
        if ("failed" in got) return failed(got.failed);
        yield* live(s);
        if ("pending" in got)
          return {
            status: "ok",
            say: `${marks} The interviewer is still thinking; say "repeat the question" in a moment.`.trim(),
            state: "waiting",
          } satisfies InterviewResult;
        if (got.round.replyStatus === "failed")
          return {
            status: "error",
            say: `${marks} The interviewer couldn't go on (${got.round.replyError ?? "no reason given"}). Say "repeat the question" to try again, or "end the interview".`.trim(),
            state: "waiting",
          } satisfies InterviewResult;
        const next = lastOf(got.round, "interviewer");
        s.line = str(next?.text);
        if (next?.ended === true || got.round.status === "ended") {
          const done = yield* finish(actor, member, s);
          return {
            ...done,
            say: `${marks} ${s.line} ${done.say}`.trim(),
          } satisfies InterviewResult;
        }
        return {
          status: "ok",
          say: `${marks} ${s.line}`.trim(),
          state: "asking",
        } satisfies InterviewResult;
      }
    }
  });

  return TessayaInterview.of({
    act,
    running: (member) => member !== null && sessions.has(member),
    inMock: (member, said) =>
      member !== null && (sessions.has(member) || endedBy.get(member) === said),
  });
});

export const layer = Layer.effect(TessayaInterview, make);
