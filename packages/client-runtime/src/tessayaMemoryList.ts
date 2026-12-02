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

/** A persona as the one persona list (`personasList`) has it: its id and the name he knows. */
export interface NamedPersona {
  readonly id: string;
  readonly name: string;
}

/** One row: the memory's words and whose it is, named from `personas` (an id no longer there shows as itself). */
export const memoryRow = (
  item: ListedMemory,
  personas: ReadonlyArray<NamedPersona>,
  resolve: MFunctionType = mFallback,
) => {
  const persona = item.persona ?? null;
  // Some older memories carry the persona's name ("freya") where its id belongs.
  const nameOf = (id: string) =>
    personas.find((p) => p.id === id || p.name.toLowerCase() === id.toLowerCase())?.name ?? id;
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
