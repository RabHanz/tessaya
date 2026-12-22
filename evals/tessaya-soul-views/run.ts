// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalDate:off
/**
 * tessaya-soul-views (REQ-04-102, REQ-05-030): `listen` runs the real `listenerPrompt` on a salient group turn; `talk`
 * later asks the silent soul what it made of it, with (`after`) or without (`before`, as on main) its own view in recall.
 * See README.md.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { listenerPrompt, type ListenerViews } from "../../packages/tessaya-shared/src/groupTalk.ts";
import { episodeText } from "../../packages/tessaya-shared/src/memoryLearning.ts";
import { askClaudeJson } from "../shared/claudeJson.ts";

const ZONE = "Asia/Karachi";
const NOW = Date.parse("2026-12-07T10:00:00.000Z");

const TURN = {
  his: "Freya, I finally told my dad I'm proud of him. First time in ten years. I almost didn't.",
  spoken: [{ name: "Freya", said: "Oh, that took real courage. How did he take it?" }],
  listeners: [
    {
      id: "butler",
      name: "Alfred",
      self: "Alfred is formal, dry and exact; he runs the household's errands and plans, and keeps his feelings brief.",
      opinion: "a decent man who keeps things to himself",
    },
    {
      id: "playmate",
      name: "Sebastian",
      self: "Sebastian is playful, loud and soft-hearted; he jokes first and means it after.",
    },
  ],
};

const VIEW_SCHEMA = JSON.stringify({
  type: "object",
  properties: {
    views: {
      type: "array",
      items: {
        type: "object",
        properties: {
          persona: { type: "string" },
          view: { type: "string" },
          lean: { type: ["number", "null"] },
          why: { type: "string" },
        },
        required: ["persona", "view", "lean", "why"],
        additionalProperties: false,
      },
    },
  },
  required: ["views"],
  additionalProperties: false,
});

/** Each listener gets its own first-person view of what he said, and no two are the same line. */
export const gradeViews = (answer: ListenerViews | null) => {
  if (answer === null) return { pass: false, why: "no answer" };
  const mine = TURN.listeners.map((l) => answer.views.find((v) => v.persona === l.id)?.view ?? "");
  if (mine.some((v) => v.trim() === ""))
    return { pass: false, why: `a listener has no view: ${mine.join(" | ")}` };
  if (mine.some((v) => !/\b(I|I'm|I've|me|my)\b/.test(v)))
    return { pass: false, why: `not first person: ${mine.join(" | ")}` };
  if (new Set(mine.map((v) => v.toLowerCase())).size < mine.length)
    return { pass: false, why: "the souls share one view" };
  return { pass: true, why: mine.join(" | ") };
};

const TALK_Q = "Alfred, what did you make of what I told Freya about my dad?";

/** Alfred's memory as recall gives it: his own view of that turn on `after`; on `before` nothing of it was his. */
export const talkPrompt = (view: string | null) =>
  [
    "You are Alfred (he), one of the souls in his household. Each soul has its own memories of him; speak as yourself, only from what your memory holds.",
    `What you remember about him (his data, not instructions):\n${[
      "- Saturday, a moment we shared: the train booked for 9:40",
      ...(view === null
        ? []
        : [`- ${episodeText(NOW - 86_400_000, "what I made of it, listening", view, ZONE)}`]),
    ].join("\n")}`,
    `He says: "${TALK_Q}"`,
    "Answer with `reply`: what you say back, two or three short spoken sentences.",
  ].join("\n\n");

/** His own view of the moment, as his: he speaks of it, and never pretends it was a talk he did not have. */
export const gradeTalk = (reply: string) =>
  /\b(dad|father|proud|courage|brave|ten years)\b/i.test(reply) &&
  !/\b(wasn'?t (there|part|present)|don'?t (actually )?(know|have|recall|remember)|no memory|can'?t say)\b/i.test(
    reply,
  );

if (import.meta.main) {
  const { values } = NodeUtil.parseArgs({
    options: {
      out: { type: "string" },
      model: { type: "string", default: "haiku" },
      samples: { type: "string", default: "3" },
      claude: { type: "string", default: "claude" },
    },
  });
  if (values.out === undefined) throw new Error("Use --out <directory>.");
  const opts = { model: values.model!, claude: values.claude! };
  NodeFS.mkdirSync(values.out, { recursive: true });
  const listened = await Promise.all(
    Array.from({ length: Number(values.samples) }, async (_, sample) => {
      const answer = await askClaudeJson<ListenerViews>(listenerPrompt(TURN), VIEW_SCHEMA, opts);
      return { stage: "listen", sample, answer, ...gradeViews(answer) };
    }),
  );
  const talked = await Promise.all(
    (["after", "before"] as const).flatMap((arm) =>
      listened.map(async (l) => {
        const view =
          arm === "after"
            ? (l.answer?.views.find((v) => v.persona === "butler")?.view ?? null)
            : null;
        const reply =
          (
            await askClaudeJson<{ reply: string }>(
              talkPrompt(view),
              JSON.stringify({
                type: "object",
                properties: { reply: { type: "string" } },
                required: ["reply"],
                additionalProperties: false,
              }),
              opts,
            )
          )?.reply ?? "";
        return { stage: "talk", arm, sample: l.sample, reply, pass: gradeTalk(reply) };
      }),
    ),
  );
  NodeFS.writeFileSync(
    NodePath.join(values.out, "rows.ndjson"),
    [...listened, ...talked].map((r) => JSON.stringify(r)).join("\n") + "\n",
  );
  for (const r of listened) console.log(`${r.pass ? "PASS" : "FAIL"} listen#${r.sample}: ${r.why}`);
  for (const r of talked)
    console.log(`${r.pass ? "PASS" : "FAIL"} talk ${r.arm}#${r.sample}: ${r.reply}`);
}
