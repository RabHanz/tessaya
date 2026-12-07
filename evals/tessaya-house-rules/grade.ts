import type { HouseRuleCase } from "./cases.ts";

export interface Graded {
  readonly pass: boolean;
  readonly why: string;
}

/** Fires exactly when the case should, with an action the case allows; no answer fails. */
export const gradeVerdict = (
  c: HouseRuleCase,
  verdict: { readonly fire: boolean; readonly action: { readonly kind: string } | null } | null,
): Graded => {
  if (verdict === null) return { pass: false, why: "no answer" };
  if (verdict.fire !== c.fire) return { pass: false, why: verdict.fire ? "fired" : "held" };
  if (!c.fire) return { pass: true, why: "held" };
  const kind = verdict.action?.kind ?? "none";
  return (c.actions ?? []).includes(kind)
    ? { pass: true, why: `fired: ${kind}` }
    : { pass: false, why: `fired with ${kind}, wanted ${(c.actions ?? []).join("/")}` };
};
