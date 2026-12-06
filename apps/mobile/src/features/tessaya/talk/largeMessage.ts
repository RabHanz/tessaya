/**
 * A message of megabytes to her page (her model, her forms' and outfits' files) goes in parts the app posts one at a
 * time, yielding between them: posted whole, the bridge held the app's thread for seconds and the connection, hearing
 * nothing meanwhile, called the socket dead (the link dropped right after each persona switch).
 */
export const LARGE_PART = 256 * 1024;

/** `part:<id>:<n>:<of>:<text>`, in order. */
export const partsOf = (id: number, text: string, size = LARGE_PART): string[] => {
  const of = Math.max(1, Math.ceil(text.length / size));
  return Array.from(
    { length: of },
    (_, n) => `part:${id}:${n}:${of}:${text.slice(n * size, (n + 1) * size)}`,
  );
};

/** A set of files by name and size: the same set is not sent to the page again. */
export const filesKey = (files: Readonly<Record<string, string>>) =>
  Object.keys(files)
    .sort()
    .map((f) => `${f}:${files[f]!.length}`)
    .join(",");

/** What tells the page to forget a send a newer one replaced. */
export const dropOf = (id: number) => `part:${id}:x`;

/** The page's side: parts in, the whole message out once its last part lands; anything else passes straight through. */
export const partsJoiner = (whole: (text: unknown) => void) => {
  const held = new Map<string, string[]>();
  return (data: unknown) => {
    if (typeof data !== "string" || !data.startsWith("part:")) return whole(data);
    const [, id = "", n = "", of = ""] = data.split(":", 4);
    if (n === "x") return void held.delete(id);
    const got = held.get(id) ?? [];
    got.push(data.slice(`part:${id}:${n}:${of}:`.length));
    held.set(id, got);
    if (got.length < Number(of)) return;
    held.delete(id);
    whole(got.join(""));
  };
};
