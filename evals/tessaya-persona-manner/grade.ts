/** Whether a reply can be told apart: the judge picked the persona who said it. Names are hidden from the judge. */
export const hideNames = (reply: string, names: ReadonlyArray<string>): string =>
  names.reduce((text, name) => text.replace(new RegExp(`\\b${name}\\b`, "giu"), "___"), reply);

export interface Pick {
  readonly persona: string;
  readonly picked: string | null;
}

/** Pass when the judge named the right persona for at least `need` of the replies. */
export const gradeManner = (picks: ReadonlyArray<Pick>, need: number) => {
  const right = picks.filter((p) => p.picked === p.persona).length;
  return { right, of: picks.length, pass: right >= need };
};
