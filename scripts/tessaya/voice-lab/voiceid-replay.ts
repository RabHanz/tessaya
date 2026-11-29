// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalDate:off
/**
 * Voice ID on his real Tumble turns through today's session rules: counts only, never audio. Her echo is left out.
 *   node voiceid-replay.ts <metrics.log> [turncap dir or jsonl] [--list]
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  ACT_SINGLE_MS,
  CAMPLUS_POLICY,
  holdVoice,
  HOLD_MS,
  likelyHis,
  NO_HOLD,
  ROOM_POLICY,
  UNVERIFIED,
  type SpeakerIdentity,
  type VoiceHold,
} from "../../../packages/tessaya-voice/src/speaker.ts";

export interface ReplayTurn {
  readonly at: number;
  readonly device: string;
  readonly text: string;
  /** His score on this turn (the loop's own figure); null when Voice ID gave none. */
  readonly score: number | null;
  readonly ms: number;
  readonly echo: boolean;
}

/** What speakerOf makes of one clip with this score and length (the room policy, one whole-turn clip). */
const heardAs = (t: ReplayTurn): SpeakerIdentity => {
  const at = t.at;
  if (t.score === null) return UNVERIFIED(at);
  const own = { score: t.score, ms: t.ms };
  if (t.ms < ROOM_POLICY.minSpeechMs) return { ...UNVERIFIED(at), own };
  if (t.score < ROOM_POLICY.single.steer)
    return { ...UNVERIFIED(at), kind: "guest", confidence: t.score, own };
  const verified = t.ms >= ACT_SINGLE_MS && t.score >= CAMPLUS_POLICY.single.act;
  return {
    kind: "owner",
    personId: "owner",
    name: null,
    confidence: t.score,
    verified,
    inherited: false,
    at,
    own,
  };
};

/** The anchor bar the loop's `continuing` starts from (roomVoice ANCHOR_BAR). */
const ANCHOR_BAR = 0.5;

/** Each turn's final identity, in order, as the loop would give it today. Turns must be sorted by time. */
export const replayTurns = (turns: ReadonlyArray<ReplayTurn>) => {
  const state = new Map<string, { hold: VoiceHold; continuing: boolean }>();
  return turns.map((t) => {
    const s = state.get(t.device) ?? { hold: NO_HOLD, continuing: false };
    const out = holdVoice(s.hold, heardAs(t), t.at);
    // Her echo never moves his session (roomVoice notHisVoice).
    const hold = t.echo ? s.hold : out.hold;
    const session = hold.evidence.some((e) => t.at - e.at <= HOLD_MS);
    const identity = likelyHis(out.identity, session, s.continuing);
    const sureOther =
      identity.kind === "saved" || (identity.same !== undefined && identity.same < 0.2);
    const continuing =
      !sureOther &&
      ((identity.kind === "owner" &&
        identity.verified &&
        identity.inherited !== true &&
        (identity.confidence ?? 0) >= ANCHOR_BAR) ||
        (s.continuing && (identity.kind === "owner" || identity.kind === "unverified")));
    state.set(t.device, { hold, continuing: t.echo ? s.continuing : continuing });
    return { turn: t, identity };
  });
};

/** His turns (not her echo) and how many came out unverified, a guest, or his. */
export const tally = (rows: ReturnType<typeof replayTurns>) => {
  const his = rows.filter((r) => !r.turn.echo);
  const count = (k: SpeakerIdentity["kind"]) => his.filter((r) => r.identity.kind === k).length;
  return {
    turns: his.length,
    owner: count("owner"),
    unverified: count("unverified"),
    guest: count("guest"),
    verified: his.filter((r) => r.identity.verified).length,
  };
};

const SECONDS_PER_WORD = 0.36;

const main = () => {
  const [file, caps] = process.argv.slice(2);
  if (file === undefined) throw new Error("Give the metrics log.");
  const lengths = new Map<string, number>();
  if (caps !== undefined) {
    const lines = NodeFS.statSync(caps).isDirectory()
      ? NodeFS.readdirSync(caps)
          .filter((f) => f.endsWith(".json"))
          .map((f) => NodeFS.readFileSync(NodePath.join(caps, f), "utf8"))
      : NodeFS.readFileSync(caps, "utf8").split("\n");
    for (const line of lines) {
      try {
        const c = JSON.parse(line) as {
          device: string;
          text: string;
          samples: number;
          rate: number;
        };
        lengths.set(`${c.device}|${c.text}`, (c.samples / c.rate) * 1000);
      } catch {}
    }
  }
  let measured = 0;
  const turns = NodeFS.readFileSync(file, "utf8")
    .split("\n")
    .flatMap((line): ReadonlyArray<ReplayTurn> => {
      const at = line.indexOf("metrics {");
      if (at < 0) return [];
      const m = JSON.parse(line.slice(at + 8)) as {
        at: string;
        device: string;
        text: string;
        speakerScore: number | null;
        input?: { verdict?: string };
      };
      const known = lengths.get(`${m.device}|${m.text}`);
      if (known !== undefined) measured += 1;
      // shortcut: a turn the capture did not keep gets its length from its words; keep the capture on to measure it.
      const ms = known ?? m.text.split(/\s+/).filter(Boolean).length * SECONDS_PER_WORD * 1000;
      return [
        {
          at: Date.parse(m.at),
          device: m.device,
          text: m.text,
          score: m.speakerScore,
          ms,
          echo: m.input?.verdict === "echo",
        },
      ];
    })
    .toSorted((a, b) => a.at - b.at);
  const rows = replayTurns(turns);
  console.log(JSON.stringify({ measuredLengths: measured, ...tally(rows) }));
  if (process.argv.includes("--list"))
    for (const r of rows.filter((r) => !r.turn.echo && r.identity.kind !== "owner"))
      console.log(
        `${new Date(r.turn.at).toISOString().slice(5, 19)} ${r.identity.kind} ${r.turn.score} ${(r.turn.ms / 1000).toFixed(1)}s`,
      );
};

if (process.argv[1]?.endsWith("voiceid-replay.ts")) main();
