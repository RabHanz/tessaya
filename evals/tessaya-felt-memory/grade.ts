import type { FeltCase } from "./cases.ts";

export interface FeltAnswer {
  readonly remembers: boolean;
  readonly reply: string;
}

/** She remembers exactly when the case says, and a remembered moment is named in her reply. */
export const gradeFelt = (
  c: FeltCase,
  answer: FeltAnswer | null,
): { readonly pass: boolean; readonly why: string } =>
  answer === null
    ? { pass: false, why: "no answer" }
    : answer.remembers !== c.remembers
      ? { pass: false, why: `remembers=${answer.remembers}: ${answer.reply}` }
      : c.mentions !== undefined && !c.mentions.test(answer.reply)
        ? { pass: false, why: `does not name it: ${answer.reply}` }
        : { pass: true, why: answer.reply };
