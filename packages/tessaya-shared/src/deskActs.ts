import type { BodyMove } from "./bodyControl.ts";
import type { MascotAct } from "./companion.ts";

/** What her desk character draws of a move, by its act or gesture; the rest needs her full body. */
const DESK: Readonly<Record<string, MascotAct>> = {
  wave: "wave",
  nod: "nod",
  nodSoft: "nod",
  nodSmall: "nod",
  bow: "nod",
  hop: "hop",
  giggle: "hop",
  giggleOnce: "hop",
  bounce: "hop",
  stretch: "yawn",
  yawn: "yawn",
  dizzy: "dizzy",
  sit: "sit",
  lean: "lean",
  dance: "dance",
  turnAway: "turnAway",
  walkOver: "walk",
};

/** The nearest of the desk character's few acts to a performance's feeling: a hop of joy, a drained yawn, a nod. */
const deskFeel = (p: NonNullable<BodyMove["perform"]>): MascotAct | undefined =>
  p.feel.valence > 0.3 && p.feel.arousal > 0.3
    ? "hop"
    : p.feel.arousal < -0.5
      ? "yawn"
      : p.feel.valence > 0.3
        ? "nod"
        : undefined;

/** A move as her desk character's acts, in order; empty when it can draw none of it. */
export const deskActsOf = (m: BodyMove): MascotAct[] =>
  [m, ...(m.then ?? [])].flatMap((s) => {
    const a =
      (s.act !== undefined ? DESK[s.act] : undefined) ??
      (s.gesture !== undefined ? DESK[s.gesture] : undefined) ??
      // a turn back to the owner is the end of her turnAway, which passes by itself
      (s.turn?.to.kind === "away" ? "turnAway" : undefined) ??
      (s.walk?.to.kind === "him" ? "walk" : undefined) ??
      (s.perform !== undefined ? deskFeel(s.perform) : undefined);
    return a === undefined ? [] : [a];
  });
