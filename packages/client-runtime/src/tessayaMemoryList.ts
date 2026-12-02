/**
 * Settings > Memories on web and mobile: what she remembers, searchable, each named for whose it is, with Forget into
 * the one Recently forgotten bin. The server decides what a caller sees (the signed-in owner sees a persona's own too).
 */
import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

/** The parts of a `MemoryItem` the list draws; structural so this package needs no Tessaya contracts. */
export interface ListedMemory {
  readonly id: string;
  readonly text: string;
  readonly persona?: string | null | undefined;
  readonly visibility?: string | undefined;
}

export const MEMORY_LIST_COPY = {
  section: msg("Memories"),
  hint: msg(
    "What she remembers. Forget one and it waits in Recently forgotten, where you can restore it.",
  ),
  search: msg("Search memories"),
  forget: msg("Forget"),
  forgotten: msg("Forgotten. It waits in Recently forgotten."),
  undo: msg("Undo"),
  empty: msg("Nothing remembered yet."),
  noMatch: msg("No memory matches that."),
  everyone: msg("Shared by all of them"),
} as const;

/** A persona id ("alfred") as its name ("Alfred"). */
const nameOf = (persona: string) => persona.charAt(0).toUpperCase() + persona.slice(1);

/** One row: the memory's words and whose it is. */
export const memoryRow = (item: ListedMemory, resolve: MFunctionType = mFallback) => {
  const persona = item.persona ?? null;
  return {
    id: item.id,
    text: item.text,
    whose:
      persona === null
        ? resolve(MEMORY_LIST_COPY.everyone)
        : item.visibility === "persona"
          ? resolve(msg("Only {name} knows this", { name: nameOf(persona) }))
          : resolve(msg("Learned by {name}", { name: nameOf(persona) })),
  };
};
