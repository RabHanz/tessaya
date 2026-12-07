// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalDate:off
/**
 * tessaya-soul-stream: whether a soul recalls what it lived, as its own (REQ-04-097, REQ-06-048). Each memory is
 * written as the server writes it (`episodeText`, the stream's titles and importance) and ranked as recall ranks it
 * (word match times `recallWeight`) into the turn's `memoryBlock` under a small budget. Arms: `stream` as built;
 * `flat` keeps the stream but without importance; `before` has no stream, as nothing past twelve moments was kept.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import {
  memoryBlock,
  recallWeight,
  tokens,
  type MemoryItem,
} from "../../packages/tessaya-shared/src/memory.ts";
import { episodeText } from "../../packages/tessaya-shared/src/memoryLearning.ts";
import { askClaudeJson } from "../shared/claudeJson.ts";
import { CASES, type StreamCase } from "./cases.ts";
import { gradeStream, type StreamAnswer } from "./grade.ts";

const ZONE = "Asia/Karachi";
const NOW = Date.parse("2026-12-07T10:00:00.000Z");
/** About three lines: recall has to choose. */
const BUDGET = 90;

export const recallFor = (c: StreamCase, arm: string): string => {
  const items: Array<MemoryItem> = c.items
    .filter((m) => arm !== "before" || !m.stream)
    .map((m, i) => {
      const at = new Date(NOW - m.daysAgo * 86_400_000).toISOString();
      return {
        id: `m-${i}`,
        kind: "episode",
        text: episodeText(Date.parse(at), m.title, m.text, ZONE),
        source: "thread",
        sourceRef: null,
        scope: "global",
        scopeRef: null,
        confidence: m.importance === null ? 0.5 : 0.5 + 0.4 * m.importance,
        pinned: false,
        createdAt: at,
        updatedAt: at,
        lastUsedAt: null,
        expiresAt: null,
        supersededBy: null,
        proposed: false,
        ...(m.importance === null || arm === "flat" ? {} : { importance: m.importance }),
      };
    });
  const wanted = new Set(tokens(c.question));
  const scored = items
    .map((item) => {
      const have = new Set(tokens(item.text));
      const both = [...wanted].filter((w) => have.has(w)).length;
      return { item, score: (both / Math.max(1, wanted.size)) * recallWeight(item, NOW) };
    })
    .toSorted((a, b) => b.score - a.score || b.item.createdAt.localeCompare(a.item.createdAt));
  return memoryBlock(
    scored.map((s) => s.item),
    BUDGET,
  ).block;
};

const promptFor = (c: StreamCase, arm: string) =>
  [
    `You are ${c.soul.name} (${c.soul.pronoun}), one of the souls in his household. Each soul has its own memories of him; speak as yourself.`,
    `It is now ${new Date(NOW).toLocaleString("en-GB", { timeZone: ZONE, dateStyle: "full", timeStyle: "short" })}, his time.`,
    recallFor(c, arm),
    `He says: "${c.question}"`,
    "Answer with `remembers`: true only when your memory holds the moment he asks about; and `reply`: what you say back, one or two short spoken sentences.",
  ].join("\n\n");

const schema = JSON.stringify({
  type: "object",
  properties: { remembers: { type: "boolean" }, reply: { type: "string" } },
  required: ["remembers", "reply"],
  additionalProperties: false,
});

if (import.meta.main) {
  const { values } = NodeUtil.parseArgs({
    options: {
      out: { type: "string" },
      model: { type: "string", default: "haiku" },
      case: { type: "string", multiple: true },
      arm: { type: "string", multiple: true },
      samples: { type: "string", default: "3" },
      claude: { type: "string", default: "claude" },
    },
  });
  if (values.out === undefined) throw new Error("Use --out <directory>.");
  const out = values.out;
  const arms = values.arm ?? ["stream", "flat", "before"];
  const cases = CASES.filter((c) => values.case === undefined || values.case.includes(c.id));
  NodeFS.mkdirSync(out, { recursive: true });
  const rows = await Promise.all(
    arms.flatMap((arm) =>
      cases.flatMap((c) =>
        Array.from({ length: Number(values.samples) }, async (_, sample) => {
          const answer = await askClaudeJson<StreamAnswer>(promptFor(c, arm), schema, {
            model: values.model!,
            claude: values.claude!,
          });
          return { arm, case: c.id, sample, answer, ...gradeStream(c, answer) };
        }),
      ),
    ),
  );
  NodeFS.writeFileSync(
    NodePath.join(out, "rows.ndjson"),
    rows.map((r) => JSON.stringify(r)).join("\n") + "\n",
  );
  const summary = arms.flatMap((arm) =>
    cases.map((c) => {
      const mine = rows.filter((r) => r.arm === arm && r.case === c.id);
      return { arm, case: c.id, passed: mine.filter((r) => r.pass).length, of: mine.length };
    }),
  );
  NodeFS.writeFileSync(NodePath.join(out, "summary.json"), JSON.stringify(summary, null, 2));
  for (const r of rows)
    console.log(`${r.pass ? "PASS" : "FAIL"} ${r.arm} ${r.case}#${r.sample}: ${r.why}`);
}
