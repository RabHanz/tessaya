// @effect-diagnostics nodeBuiltinImport:off globalConsole:off
/**
 * tessaya-memory-voice: whether the memories the extractor proposes after a persona's turn speak of her as herself,
 * never as "the assistant", "this persona" or a kind. The prompt is the server's own (`extractionPrompt`).
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { extractionPrompt } from "../../packages/tessaya-shared/src/memoryLearning.ts";
import { askClaudeJson } from "../shared/claudeJson.ts";
import { CASES, type VoiceCase } from "./cases.ts";
import { gradeVoice, type Kept } from "./grade.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string", default: "haiku" },
    case: { type: "string", multiple: true },
    samples: { type: "string", default: "3" },
    claude: { type: "string", default: "claude" },
  },
});
if (values.out === undefined) throw new Error("Use --out <directory>.");
const out = values.out;
const samples = Number(values.samples);
const cases = CASES.filter((c) => values.case === undefined || values.case.includes(c.id));

const promptFor = (c: VoiceCase) =>
  extractionPrompt(
    {
      origin: "turn",
      said: c.said,
      reply: c.reply,
      sourceRef: null,
      tainted: false,
      project: null,
      agent: c.agent,
      ...(c.previous === undefined ? {} : { previous: c.previous }),
    },
    [],
    c.name,
  );

// The shape the server's `Proposals` asks for, trimmed to what the grade reads.
const schema = JSON.stringify({
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          kind: { type: "string" },
          text: { type: "string" },
          personaOnly: { type: "boolean" },
        },
        required: ["kind", "text"],
      },
    },
  },
  required: ["items"],
});

NodeFS.mkdirSync(out, { recursive: true });
const rows = await Promise.all(
  cases.flatMap((c) =>
    Array.from({ length: samples }, async (_, sample) => {
      const kept = await askClaudeJson<Kept>(promptFor(c), schema, {
        model: values.model!,
        claude: values.claude!,
      });
      return { case: c.id, sample, kept, ...gradeVoice(kept) };
    }),
  ),
);
NodeFS.writeFileSync(
  NodePath.join(out, "rows.ndjson"),
  rows.map((r) => JSON.stringify(r)).join("\n") + "\n",
);
const summary = cases.map((c) => {
  const mine = rows.filter((r) => r.case === c.id);
  return { case: c.id, passed: mine.filter((r) => r.pass).length, of: mine.length };
});
NodeFS.writeFileSync(NodePath.join(out, "summary.json"), JSON.stringify(summary, null, 2));
for (const r of rows) console.log(`${r.pass ? "PASS" : "FAIL"} ${r.case}#${r.sample}: ${r.why}`);
