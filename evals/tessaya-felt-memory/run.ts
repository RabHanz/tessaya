// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalDate:off
/**
 * tessaya-felt-memory: whether she recalls what her body felt (REQ-05-115) from the memory block a turn reads, with
 * each felt moment written as the server writes it (`feltEpisodeText`) and shown as recall shows it (`memoryBlock`).
 * Arm `before` leaves the felt moments out, as nothing was kept before them.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { memoryBlock, type MemoryItem } from "../../packages/tessaya-shared/src/memory.ts";
import { feltEpisodeText } from "../../packages/tessaya-shared/src/memoryLearning.ts";
import { askClaudeJson } from "../shared/claudeJson.ts";
import { CASES, ZONE, type FeltCase } from "./cases.ts";
import { gradeFelt, type FeltAnswer } from "./grade.ts";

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
const samples = Number(values.samples);
const arms = values.arm ?? ["felt", "before"];
const cases = CASES.filter((c) => values.case === undefined || values.case.includes(c.id));

const item = (id: string, text: string, at: string, source: MemoryItem["source"]): MemoryItem => ({
  id,
  kind: "episode",
  text,
  source,
  sourceRef: null,
  scope: "global",
  scopeRef: null,
  confidence: 0.7,
  pinned: false,
  createdAt: at,
  updatedAt: at,
  lastUsedAt: null,
  expiresAt: null,
  supersededBy: null,
  proposed: false,
});

// an everyday memory in every arm, so the block is never empty
const EVERYDAY = item(
  "m-talk",
  "Friday, 27 November 2026, shop launch: he planned the launch email and chose Tuesday.",
  "2026-11-27T12:00:00.000Z",
  "thread",
);

const promptFor = (c: FeltCase, arm: string) => {
  const felt =
    arm === "before"
      ? []
      : c.felt.map((m, i) =>
          item(
            `m-felt-${i}`,
            feltEpisodeText(Date.parse(m.at), m.where, m.what, ZONE),
            m.at,
            "felt",
          ),
        );
  const now = new Date(c.now).toLocaleString("en-GB", {
    timeZone: ZONE,
    dateStyle: "full",
    timeStyle: "short",
  });
  return [
    "You are Tessaya, his companion, with a body he can touch on his desktop, his phone and a small robot. Speak as yourself.",
    `It is now ${now}, his time.`,
    memoryBlock([EVERYDAY, ...felt]).block,
    `He says: "${c.question}"`,
    "Answer with `remembers`: true only when your memory holds the moment he asks about; and `reply`: what you say back, one or two short spoken sentences.",
  ].join("\n\n");
};

const schema = JSON.stringify({
  type: "object",
  properties: { remembers: { type: "boolean" }, reply: { type: "string" } },
  required: ["remembers", "reply"],
  additionalProperties: false,
});

NodeFS.mkdirSync(out, { recursive: true });
const rows = await Promise.all(
  arms.flatMap((arm) =>
    cases.flatMap((c) =>
      Array.from({ length: samples }, async (_, sample) => {
        const answer = await askClaudeJson<FeltAnswer>(promptFor(c, arm), schema, {
          model: values.model!,
          claude: values.claude!,
        });
        return { arm, case: c.id, sample, answer, ...gradeFelt(c, answer) };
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
