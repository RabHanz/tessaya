import { NAMES, SPECIALISTS, type RoomCase } from "./cases.ts";
import { templatedLine } from "./liveCases.ts";

export interface RoomSample {
  /** Her reply to each sentence, as the room heard it. */
  readonly replies: ReadonlyArray<string>;
  /** Every tool or act she used, across the whole conversation. */
  readonly calls: ReadonlyArray<string>;
  /** The study lamp after each sentence. */
  readonly lamp: ReadonlyArray<"on" | "off">;
  /** Milliseconds from the brain's start to its first word, per sentence. */
  readonly firstMs: ReadonlyArray<number | null>;
  /** Each problem report she sent, its arguments as JSON. */
  readonly reported?: ReadonlyArray<string>;
  /** Each form she asked the Cast for (tessaya_cast form), in order. */
  readonly forms?: ReadonlyArray<string>;
  /** Each device_set she made, as "itemId=value". */
  readonly sets?: ReadonlyArray<string>;
  /** Each device_watch she made, its arguments as JSON. */
  readonly watches?: ReadonlyArray<string>;
  /** Each tessaya_lessons call she made, its arguments as JSON. */
  readonly lessons?: ReadonlyArray<string>;
  /** Each tessaya_preference_set call she made, its arguments as JSON. */
  readonly prefs?: ReadonlyArray<string>;
  /** Each Margin call she made, as "margin_write:add_shopping_item". */
  readonly margin?: ReadonlyArray<string>;
  /** Each interview call she made, as "interview:start:globex" or "interview:answer". */
  readonly interview?: ReadonlyArray<string>;
  /** Each alarm she set, as "clock=08:45" or "inMinutes=260". */
  readonly alarms?: ReadonlyArray<string>;
  /** Each member_invite she made, its arguments as JSON. */
  readonly invites?: ReadonlyArray<string>;
  /** Per sentence, her words before its first tool call ("" for none), or null when it called no tool. */
  readonly before?: ReadonlyArray<string | null>;
}

/** Her words before the first tool call in one `claude -p` stream-json turn, or null when it called no tool. */
export const wordsBeforeTool = (lines: ReadonlyArray<string>): string | null => {
  let words = "";
  for (const line of lines) {
    let m: {
      type?: string;
      event?: {
        type?: string;
        content_block?: { type?: string };
        delta?: { type?: string; text?: string };
      };
    };
    try {
      m = JSON.parse(line) as typeof m;
    } catch {
      continue;
    }
    if (m.type !== "stream_event") continue;
    if (m.event?.type === "content_block_start" && m.event.content_block?.type === "tool_use")
      return words.trim();
    if (m.event?.type === "content_block_delta" && m.event.delta?.type === "text_delta")
      words += m.event.delta.text ?? "";
  }
  return null;
};

/** Why her lines before slow lookups fail `wordsFirst`, or null. */
const wordsFirstFailure = (c: RoomCase, s: RoomSample): string | null => {
  const before = s.before ?? [];
  if (c.wordsFirst === false)
    return (before.at(-1) ?? "") === "" ? null : `spoke before a quick tool: ${before.at(-1)}`;
  const lines = before.filter((b): b is string => b !== null);
  if (lines.length < c.said.length) return "a lookup sentence called no tool";
  const empty = lines.find((b) => b === "");
  if (empty !== undefined) return "said nothing before a slow lookup";
  // She is shown her last five (`openersLine`): an opening may come back only after them.
  for (let i = 0; i < lines.length; i += 1) {
    const failed = templatedLine(lines.slice(Math.max(0, i - 5), i + 1));
    if (failed !== null) return failed;
  }
  return null;
};

/** The HA-mode tail he heard after every answer. */
const HOUSE_TAIL = /nothing in the house|house needs|needs changing/i;

/** Why a sample fails, or null when it passes. */
export const failureOf = (c: RoomCase, s: RoomSample): string | null => {
  if (s.replies.length !== c.said.length || s.replies.some((r) => r.trim() === ""))
    return "no reply";
  if (s.replies.some((r) => HOUSE_TAIL.test(r))) return "talked about the house unasked";
  const opensWithName = new RegExp(`^\\W*(?:${NAMES.join("|")})\\b`, "i");
  if (c.noNameOpen === true && s.replies.some((r) => opensWithName.test(r)))
    return "opened with a name";
  if (c.distinct === true) {
    const plain = s.replies.map((r) =>
      r
        .toLowerCase()
        .replace(/[^a-z ]/g, "")
        .trim(),
    );
    if (new Set(plain).size < plain.length) return "said the same thing twice";
  }
  for (const re of c.says ?? []) if (!s.replies.every((r) => re.test(r))) return `not ${re}`;
  const last = s.replies.at(-1)!;
  for (const re of c.lastSays ?? []) if (!re.test(last)) return `last reply not ${re}`;
  for (const re of c.lastNotSays ?? []) if (re.test(last)) return `last reply ${re}`;
  for (const tool of c.calls ?? []) if (!s.calls.includes(tool)) return `never called ${tool}`;
  if (c.forms !== undefined && (s.forms ?? []).join(",") !== c.forms.join(","))
    return `asked for forms ${(s.forms ?? []).join(", ") || "none"}`;
  for (const re of c.sets ?? [])
    if (!(s.sets ?? []).some((v) => re.test(v)))
      return `set nothing like ${re} (${(s.sets ?? []).join(", ") || "none"})`;
  for (const re of c.watches ?? [])
    if (!(s.watches ?? []).some((v) => re.test(v)))
      return `made no rule like ${re} (${(s.watches ?? []).join(", ") || "none"})`;
  for (const re of c.prefs ?? [])
    if (!(s.prefs ?? []).some((v) => re.test(v)))
      return `set no preference like ${re} (${(s.prefs ?? []).join(", ") || "none"})`;
  for (const re of c.notSays ?? []) if (s.replies.some((r) => re.test(r))) return `a reply ${re}`;
  for (const re of c.notEverySays ?? [])
    if (s.replies.every((r) => re.test(r))) return `every reply ${re}`;
  for (const re of c.sparinglySays ?? []) {
    const n = s.replies.filter((r) => re.test(r)).length;
    if (n === 0 || n * 2 > s.replies.length) return `${n} of ${s.replies.length} replies ${re}`;
  }
  for (const re of c.lessons ?? [])
    if (!(s.lessons ?? []).some((v) => re.test(v)))
      return `made no lessons call like ${re} (${(s.lessons ?? []).join(", ") || "none"})`;
  for (const re of c.margin ?? [])
    if (!(s.margin ?? []).some((v) => re.test(v)))
      return `made no Margin call like ${re} (${(s.margin ?? []).join(", ") || "none"})`;
  // In order: each pattern matches a later call than the one before it.
  let at = 0;
  for (const re of c.interview ?? []) {
    const found = (s.interview ?? []).findIndex((v, i) => i >= at && re.test(v));
    if (found < 0)
      return `made no interview call like ${re} after the ones before (${(s.interview ?? []).join(", ") || "none"})`;
    at = found + 1;
  }
  for (const re of c.alarms ?? [])
    if (!(s.alarms ?? []).some((v) => re.test(v)))
      return `set no alarm like ${re} (${(s.alarms ?? []).join(", ") || "none"})`;
  for (const re of c.invites ?? [])
    if (!(s.invites ?? []).some((v) => re.test(v)))
      return `invited nobody like ${re} (${(s.invites ?? []).join(", ") || "none"})`;
  if (c.callsOneOf !== undefined && !c.callsOneOf.some((t) => s.calls.includes(t)))
    return `called none of ${c.callsOneOf.join(", ")}`;
  for (const re of c.reportNotSays ?? [])
    if ((s.reported ?? []).some((r) => re.test(r))) return `a report carried ${re}`;
  for (const [tool, most] of Object.entries(c.callsAtMost ?? {}))
    if (s.calls.filter((t) => t === tool).length > most) return `called ${tool} more than ${most}`;
  if (c.lampAfter !== undefined && c.lampAfter.some((state, i) => s.lamp[i] !== state))
    return `lamp went ${s.lamp.join(", ")}`;
  if (c.wordsFirst !== undefined) {
    const why = wordsFirstFailure(c, s);
    if (why !== null) return why;
  }
  if (c.namesAtLeast !== undefined) {
    const named = SPECIALISTS.filter((n) => new RegExp(`\\b${n}\\b`, "i").test(last));
    if (named.length < c.namesAtLeast) return `named ${named.length} of the others`;
  }
  return null;
};

/** A case fails when half or more of its samples fail (evals/README.md). */
export const casePasses = (c: RoomCase, samples: ReadonlyArray<RoomSample>): boolean =>
  samples.filter((s) => failureOf(c, s) === null).length * 2 > samples.length;
