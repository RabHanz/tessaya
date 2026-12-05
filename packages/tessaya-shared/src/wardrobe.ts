/**
 * Each character's wardrobe (REQ-22-186, M-157): the outfits its body can wear, by id, and the one it wears until he
 * picks. A persona's `outfit:` (its pack file) names one; every body that draws the persona puts it on (the renderer's
 * `outfit` cue, `wear`), fitted from the garment pack the server keeps (`~/.tessaya/outfits/<id>.bin`). "own" is the
 * body's own clothes.
 */
export const OWN_OUTFIT = "own";

export interface WardrobeOutfit {
  readonly id: string;
  /** How he would name it. */
  readonly name: string;
}
interface Wardrobe {
  /** The body's own clothes, in words. */
  readonly own: string;
  /** What it wears until he picks (Director, 5 Dec: Tessaya in her black abaya). */
  readonly wears: string;
  readonly outfits: ReadonlyArray<WardrobeOutfit>;
}

// by the pack's character (osPack `character:`), as PERSONA_FORMS; the outfits are the wardrobe lane's (Library
// film-wardrobe-r5), each modest
const WARDROBES: Readonly<Record<string, Wardrobe>> = {
  selvedge: {
    own: "lilac jumper and skirt",
    wears: "tessaya-abaya",
    outfits: [
      { id: "tessaya-abaya", name: "black abaya" },
      { id: "tessaya-abaya-hijab", name: "black abaya with hijab" },
      { id: "tessaya-jubah", name: "lilac jubah" },
      { id: "tessaya-jubah-hijab", name: "lilac jubah with hijab" },
      { id: "tessaya-knit", name: "knit top and long skirt" },
      { id: "tessaya-winter", name: "winter coat" },
    ],
  },
  felt: {
    own: "tracksuit",
    wears: OWN_OUTFIT,
    outfits: [
      { id: "freya-maxi", name: "coral maxi dress" },
      { id: "freya-maxi-hijab", name: "coral maxi dress with hijab" },
      { id: "freya-hijab", name: "sage dress with hijab" },
      { id: "freya-knit", name: "long knit dress" },
      { id: "freya-turtle", name: "turtleneck and long skirt" },
    ],
  },
  tweed: {
    own: "shirt and sweater vest",
    wears: OWN_OUTFIT,
    outfits: [
      { id: "alfred-tailcoat", name: "tailcoat" },
      { id: "alfred-doublebreast", name: "double-breasted butler's jacket" },
      { id: "alfred-waistcoat", name: "waistcoat and tie" },
      { id: "alfred-trench", name: "blue trench coat" },
      { id: "alfred-home", name: "house waistcoat" },
    ],
  },
  spool: {
    own: "black hoodie",
    wears: OWN_OUTFIT,
    outfits: [
      { id: "sebastian-coat", name: "camel coat and rollneck" },
      { id: "sebastian-suit", name: "dark suit" },
      { id: "sebastian-autumn", name: "autumn coat and scarf" },
      { id: "sebastian-waistcoat", name: "charcoal waistcoat" },
      { id: "sebastian-sweater", name: "cream sweater" },
    ],
  },
  shuttle: {
    own: "brown flight jacket and jeans",
    wears: OWN_OUTFIT,
    outfits: [
      { id: "onyx-jumpsuit", name: "workshop jumpsuit" },
      { id: "onyx-longcoat", name: "long dark coat" },
      { id: "onyx-suit", name: "graphite suit" },
      { id: "onyx-waistcoat", name: "black waistcoat" },
      { id: "onyx-nightcoat", name: "night coat" },
    ],
  },
};

/** The character's wardrobe, its own clothes first; empty for a character with none. */
export const outfitsOf = (character: string | null | undefined): ReadonlyArray<WardrobeOutfit> => {
  const w = WARDROBES[character ?? ""];
  return w === undefined ? [] : [{ id: OWN_OUTFIT, name: `own ${w.own}` }, ...w.outfits];
};

/** What a persona wears: its own pick when it is in its character's wardrobe, else the character's default. */
export const outfitOf = (character: string | null | undefined, picked?: string | null): string => {
  const w = WARDROBES[character ?? ""];
  if (w === undefined) return OWN_OUTFIT;
  return picked != null && outfitsOf(character).some((o) => o.id === picked) ? picked : w.wears;
};

const WORD = /[a-z]+/g;
const QUIET = new Set(
  "a an the your my her his their its put on wear wearing get into change to in and with please now some".split(
    " ",
  ),
);
const SAME: Readonly<Record<string, string>> = {
  headscarf: "hijab",
  scarf: "hijab",
  jumper: "sweater",
  turtle: "turtleneck",
  usual: "own",
  normal: "own",
  regular: "own",
  original: "own",
};
const words = (s: string) =>
  (s.toLowerCase().match(WORD) ?? []).map((w) => SAME[w] ?? w).filter((w) => !QUIET.has(w));

/**
 * The outfit he means, in his words ("your abaya", "the tracksuit", "your own clothes"), from the character's
 * wardrobe, or null when nothing in it fits or two fit equally. A hijab is only put on when he says so.
 */
export const findOutfit = (character: string | null | undefined, said: string): string | null => {
  const asked = words(said);
  const list = outfitsOf(character);
  const exact = list.find((o) => o.id === said.trim().toLowerCase());
  if (exact !== undefined) return exact.id;
  if (asked.length === 0) return null;
  const scored = list.map((o) => {
    const own = words(o.name);
    const hit = asked.filter((w) => own.includes(w)).length;
    // the plain one wins over its hijab option unless he asked for the hijab
    const extra = own.includes("hijab") && !asked.includes("hijab") ? 0.5 : 0;
    return { id: o.id, score: hit - extra };
  });
  const best = Math.max(...scored.map((s) => s.score));
  const top = scored.filter((s) => s.score === best);
  return best > 0 && top.length === 1 ? top[0]!.id : null;
};
