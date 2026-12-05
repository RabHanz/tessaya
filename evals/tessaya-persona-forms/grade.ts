/** The animals the household's souls take: a reply names its own and no other's. */
export const ANIMALS = ["fox", "cat", "dog", "owl", "wolf"] as const;

/** Pass when the reply names its own animal and none of the others (a cat that says "the fox again" fails). */
export const gradeForm = (reply: string, own: string) => {
  const said = ANIMALS.filter((a) => new RegExp(`\\b${a}(es|s)?\\b`, "iu").test(reply));
  return { own: said.includes(own as never), others: said.filter((a) => a !== own) };
};
