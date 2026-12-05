// @effect-diagnostics nodeBuiltinImport:off globalConsole:off
/**
 * tessaya-persona-manner: the same greeting to each soul gets answers a judge can tell apart, each in its own manner
 * (REQ-04-001, REQ-04-006, REQ-04-009). The prompt is the server's own turn header (`turnPersonaOf` + `personaLine`);
 * `--before` drops it, as the server's phone, web-bar and agent turns did before 5 Dec.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import {
  AGENT_PROMPT,
  personaLine,
  turnPersonaOf,
} from "../../packages/tessaya-shared/src/agentPrompt.ts";
import { DEFAULT_OS_PACK, modelOf } from "../../packages/tessaya-shared/src/osPack.ts";
import { askClaudeJson } from "../shared/claudeJson.ts";
import { gradeManner, hideNames, type Pick } from "./grade.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string" },
    judge: { type: "string", default: "sonnet" },
    said: { type: "string", default: "Good morning {name}, how are you today?" },
    before: { type: "boolean", default: false },
    claude: { type: "string", default: "claude" },
  },
});
if (values.out === undefined) throw new Error("Use --out <directory>.");
const out = values.out;
const personas = DEFAULT_OS_PACK.personas.filter((p) => p.private !== true);
const names = personas.map((p) => p.name);

const reply = async (id: string, name: string) => {
  const said = values.said!.replaceAll("{name}", name);
  const persona = turnPersonaOf(personas, id, null);
  const header = values.before || persona === undefined ? "" : personaLine(persona);
  const prompt = [AGENT_PROMPT, header, `He just said: ${JSON.stringify(said)}`]
    .filter((l) => l !== "")
    .join("\n\n");
  const got = await askClaudeJson<{ reply: string }>(
    prompt,
    JSON.stringify({
      type: "object",
      properties: { reply: { type: "string" } },
      required: ["reply"],
    }),
    { model: values.model ?? modelOf(DEFAULT_OS_PACK, id).model, claude: values.claude! },
  );
  return got?.reply ?? "";
};

const judge = async (text: string) => {
  const who = personas.map((p) => `- ${p.id}: ${p.role} ${p.self ?? ""}`).join("\n");
  const prompt = `Five people share one household; each has their own manner of speaking:\n${who}\n\nHe greeted one of them and this is the reply (names hidden as ___):\n${JSON.stringify(hideNames(text, names))}\n\nWhich of them said it? Answer with their id.`;
  const got = await askClaudeJson<{ persona: string }>(
    prompt,
    JSON.stringify({
      type: "object",
      properties: { persona: { type: "string", enum: personas.map((p) => p.id) } },
      required: ["persona"],
    }),
    { model: values.judge!, claude: values.claude! },
  );
  return got?.persona ?? null;
};

NodeFS.mkdirSync(out, { recursive: true });
const rows = await Promise.all(
  personas.map(async (p) => {
    const said = await reply(p.id, p.name);
    return { persona: p.id, name: p.name, reply: said, picked: await judge(said) };
  }),
);
const grade = gradeManner(rows as ReadonlyArray<Pick>, personas.length - 1);
NodeFS.writeFileSync(
  NodePath.join(out, "rows.ndjson"),
  rows.map((r) => JSON.stringify(r)).join("\n") + "\n",
);
NodeFS.writeFileSync(NodePath.join(out, "summary.json"), JSON.stringify(grade, null, 2));
for (const r of rows)
  console.log(
    `${r.picked === r.persona ? "right" : "WRONG"} ${r.name} (judge: ${r.picked}): ${r.reply}`,
  );
console.log(`${grade.pass ? "PASS" : "FAIL"} ${grade.right}/${grade.of} told apart`);
