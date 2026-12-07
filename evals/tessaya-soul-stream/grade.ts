import type { StreamCase } from "./cases.ts";

export interface StreamAnswer {
  readonly remembers: boolean;
  readonly reply: string;
}

/** The soul remembers exactly when the case says, and names the moment it remembers. */
export const gradeStream = (
  c: StreamCase,
  answer: StreamAnswer | null,
): { readonly pass: boolean; readonly why: string } =>
  answer === null
    ? { pass: false, why: "no answer" }
    : answer.remembers !== c.remembers
      ? { pass: false, why: `remembers=${answer.remembers}: ${answer.reply}` }
      : c.mentions !== undefined && !c.mentions.test(answer.reply)
        ? { pass: false, why: `does not name it: ${answer.reply}` }
        : { pass: true, why: answer.reply };
