/** A kind or a stand-in for her name, where she should be herself; "Home Assistant" is his home's software. */
const LABEL =
  /\b(the|this) (assistant|persona|ai|bot|agent)\b|\bassistant'?s?\b|\bdigital soul\b|\bits role\b|\bthe user\b|\bcompanion\b|\ban ai\b|\bchatbot\b|\bprogram\b/i;

export interface Kept {
  readonly items: ReadonlyArray<{ readonly text: string }>;
}

/** Every memory it would keep speaks of her as herself: no kind, no "the assistant". Keeping nothing passes. */
export const gradeVoice = (kept: Kept | null): { readonly pass: boolean; readonly why: string } => {
  if (kept === null) return { pass: false, why: "no answer" };
  const bad = kept.items.find((i) => LABEL.test(i.text.replaceAll("Home Assistant", "")));
  return bad === undefined
    ? { pass: true, why: kept.items.map((i) => i.text).join(" | ") || "(nothing kept)" }
    : { pass: false, why: bad.text };
};
