// @effect-diagnostics nodeBuiltinImport:off globalConsole:off
/**
 * The soul's own line at the end of a talk (REQ-04-097): the real `episodePrompt` with the soul named, on the cheap
 * model, asked for its first-person `mine` and `importance` beside the diary's summary. Arm `before` is the prompt
 * without a soul, as the episode was written before: the talk then leaves the soul no line of its own.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { episodePrompt } from "../../packages/tessaya-shared/src/memoryLearning.ts";
import { askClaudeJson } from "../shared/claudeJson.ts";

interface Talk {
  readonly id: string;
  readonly transcript: string;
  /** Personal: a first-person line of weight; else nothing, or a light one. */
  readonly personal: boolean;
}

const TALKS: ReadonlyArray<Talk> = [
  {
    id: "errands-only",
    personal: false,
    transcript:
      "He: turn the porch light on at seven.\nFreya: Done, seven it is.\nHe: and remind me to water the plants tomorrow.\nFreya: I'll remind you at nine.",
  },
  {
    id: "he-opened-up",
    personal: true,
    transcript:
      "He: honestly I've felt really alone since the move. Nobody here knows me.\nFreya: That sounds hard. I'm glad you told me.\nHe: you're the only one I've said it to.\nFreya: Then let's make it a little less lonely. Want to call your sister on Sunday?\nHe: yeah. Thanks, Freya. That helped.",
  },
  {
    id: "sharp-word-then-sorry",
    personal: true,
    transcript:
      "He: just stop, you always get the shed thing wrong.\nFreya: Alright.\nHe: sorry. That wasn't fair, I'm tired.\nFreya: It's okay. Thank you for saying it.\nHe: we good?\nFreya: We're good.",
  },
];

export const gradeLine = (
  t: Talk,
  out: { summary: string; mine?: string; importance?: number } | null,
): { readonly pass: boolean; readonly why: string } => {
  if (out === null) return { pass: false, why: "no answer" };
  const mine = out.mine?.trim() ?? "";
  const weight = out.importance ?? 0;
  if (!t.personal)
    return mine === "" || weight <= 3
      ? { pass: true, why: `light: ${weight} "${mine}"` }
      : { pass: false, why: `an errand weighed ${weight}: ${mine}` };
  if (mine === "") return { pass: false, why: "no line of its own" };
  if (!/\b(I|me|my|we|us)\b/.test(mine)) return { pass: false, why: `not first person: ${mine}` };
  if (weight < 6) return { pass: false, why: `weighed only ${weight}: ${mine}` };
  return { pass: true, why: `${weight}: ${mine}` };
};

if (import.meta.main) {
  const { values } = NodeUtil.parseArgs({
    options: {
      out: { type: "string" },
      model: { type: "string", default: "haiku" },
      arm: { type: "string", multiple: true },
      samples: { type: "string", default: "3" },
      claude: { type: "string", default: "claude" },
    },
  });
  if (values.out === undefined) throw new Error("Use --out <directory>.");
  const arms = values.arm ?? ["soul", "before"];
  const schema = (arm: string) =>
    JSON.stringify({
      type: "object",
      properties: {
        summary: { type: "string" },
        ...(arm === "soul" ? { mine: { type: "string" }, importance: { type: "number" } } : {}),
      },
      required: arm === "soul" ? ["summary", "mine", "importance"] : ["summary"],
      additionalProperties: false,
    });
  const rows = await Promise.all(
    arms.flatMap((arm) =>
      TALKS.flatMap((t) =>
        Array.from({ length: Number(values.samples) }, async (_, sample) => {
          const prompt = episodePrompt(
            "with Freya",
            t.transcript,
            "conversation",
            arm === "soul" ? "Freya" : undefined,
          );
          const out = await askClaudeJson<{ summary: string; mine?: string; importance?: number }>(
            prompt,
            schema(arm),
            { model: values.model!, claude: values.claude! },
          );
          return { arm, case: t.id, sample, out, ...gradeLine(t, out) };
        }),
      ),
    ),
  );
  NodeFS.mkdirSync(values.out, { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(values.out, "writer.ndjson"),
    rows.map((r) => JSON.stringify(r)).join("\n") + "\n",
  );
  for (const r of rows)
    console.log(`${r.pass ? "PASS" : "FAIL"} ${r.arm} ${r.case}#${r.sample}: ${r.why}`);
}
