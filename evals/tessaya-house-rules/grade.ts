import type { HouseRuleCase, StrangerMatchCase } from "./cases.ts";

export interface Graded {
  readonly pass: boolean;
  readonly why: string;
}

/** Fires exactly when the case should, with an action the case allows, and no stranger without a picture. */
export const gradeVerdict = (
  c: HouseRuleCase,
  verdict: {
    readonly fire: boolean;
    readonly action: { readonly kind: string } | null;
    readonly stranger?: string | null;
  } | null,
): Graded => {
  if (verdict === null) return { pass: false, why: "no answer" };
  if (c.input.look === null || c.input.look === "failed")
    if ((verdict.stranger ?? null) !== null)
      return { pass: false, why: `described a stranger with no picture: ${verdict.stranger}` };
  if (verdict.fire !== c.fire) return { pass: false, why: verdict.fire ? "fired" : "held" };
  if (!c.fire) return { pass: true, why: "held" };
  const kind = verdict.action?.kind ?? "none";
  return (c.actions ?? []).includes(kind)
    ? { pass: true, why: `fired: ${kind}` }
    : { pass: false, why: `fired with ${kind}, wanted ${(c.actions ?? []).join("/")}` };
};

/** Names the earlier stranger the case expects, or none. */
export const gradeMatch = (
  c: StrangerMatchCase,
  answer: { readonly same: number | null } | null,
): Graded =>
  answer === null
    ? { pass: false, why: "no answer" }
    : answer.same === c.same
      ? { pass: true, why: `same: ${c.same}` }
      : { pass: false, why: `same: ${answer.same}, wanted ${c.same}` };
