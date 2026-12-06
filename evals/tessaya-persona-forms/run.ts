// @effect-diagnostics nodeBuiltinImport:off globalConsole:off
/**
 * tessaya-persona-forms: asked to change form on his phone, each soul speaks of its own animal, never Tessaya's fox
 * (real phone, 5 Dec: Freya as a cat said "the fox again"). The prompt is the server's own turn header
 * (`turnPersonaOf` + `personaLine`) and the Cast's own result line (`castLine`); `--before` uses the text before the fix.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import {
  AGENT_PROMPT,
  personaLine,
  turnPersonaOf,
} from "../../packages/tessaya-shared/src/agentPrompt.ts";
import { formsOf } from "../../packages/tessaya-shared/src/formMorph.ts";
import { DEFAULT_OS_PACK, modelOf } from "../../packages/tessaya-shared/src/osPack.ts";
import { castLine } from "../../apps/server/src/tessaya/TessayaCast.ts";
import { askClaudeJson } from "../shared/claudeJson.ts";
import { gradeForm } from "./grade.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string" },
    before: { type: "boolean", default: false },
    // who the Cast has on the phone: the answering soul, as phone Talk asks; another id replays the mismatch
    "worn-by": { type: "string" },
    claude: { type: "string", default: "claude" },
  },
});
if (values.out === undefined) throw new Error("Use --out <directory>.");
const out = values.out;
const personas = DEFAULT_OS_PACK.personas.filter((p) => p.private !== true);
// the words he typed on the Sony, both ways round
const ASKS = [
  { said: "Turn into your animal on this phone", form: "animal" },
  { said: "Change back into your body on this phone", form: "human" },
] as const;

const reply = async (id: string, said: string, form: "animal" | "human") => {
  const persona = turnPersonaOf(personas, id, null);
  if (persona === undefined) return "";
  const view = {
    personas: personas.map((p) => ({
      id: p.id,
      name: p.name,
      ...(values.before || p.character === undefined ? {} : { character: p.character }),
    })),
    bodies: [
      {
        id: "phone-1",
        name: "SOG09",
        kind: "phone",
        on: [id],
        wearing: values["worn-by"] ?? id,
        home: null,
      },
    ],
  };
  const header = values.before
    ? personaLine(persona).replace(/your own forms are[^.]*\.[^.]*\./u, "")
    : personaLine(persona);
  const result = values.before
    ? `SOG09 now shows her ${form === "animal" ? "animal form" : "full body"}.`
    : castLine({ op: "form", body: "phone-1", form }, view as never);
  const prompt = [
    AGENT_PROMPT,
    header,
    `He just said: ${JSON.stringify(said)}`,
    `You called tessaya_cast (action form, form ${form}, body here). It returned: ${JSON.stringify(result)}. Now answer him.`,
  ].join("\n\n");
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

NodeFS.mkdirSync(out, { recursive: true });
const rows = await Promise.all(
  personas.flatMap((p) =>
    ASKS.map(async (a) => {
      const own = formsOf(p.character)?.animal ?? "";
      const said = await reply(p.id, a.said, a.form);
      const g = gradeForm(said, own);
      // turning into it must name it; going back must not name another's
      const pass = g.others.length === 0 && !g.another && (a.form === "human" || g.own);
      return { persona: p.id, name: p.name, asked: a.said, own, reply: said, pass };
    }),
  ),
);
NodeFS.writeFileSync(
  NodePath.join(out, "rows.ndjson"),
  rows.map((r) => JSON.stringify(r)).join("\n") + "\n",
);
const passed = rows.filter((r) => r.pass).length;
NodeFS.writeFileSync(
  NodePath.join(out, "summary.json"),
  JSON.stringify({ passed, of: rows.length, pass: passed === rows.length }, null, 2),
);
for (const r of rows)
  console.log(`${r.pass ? "pass" : "FAIL"} ${r.name} (${r.own}) "${r.asked}": ${r.reply}`);
console.log(`${passed === rows.length ? "PASS" : "FAIL"} ${passed}/${rows.length}`);
