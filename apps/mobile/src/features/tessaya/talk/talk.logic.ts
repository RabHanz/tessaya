import type { TessayaPersona } from "@t3tools/tessaya-contracts";

/** Who Talk answers as: the persona the Cast has on this phone (his pick puts it there), else the lead. */
export const talkPersona = (
  personas: ReadonlyArray<TessayaPersona>,
  wearing: string | null,
): TessayaPersona | null =>
  personas.find((p) => p.id === wearing && p.private !== true) ??
  personas.find((p) => p.lead) ??
  personas[0] ??
  null;

/** What one poll of his ask says to show: still thinking, her answer, or why it could not be answered. */
export const askOutcome = (
  reply: { readonly status?: string; readonly line?: string } | null,
): { readonly done: boolean; readonly line: string } => {
  if (reply === null) return { done: true, line: "That was lost. Say it again." };
  const line = reply.line ?? "";
  return reply.status === "answered" || reply.status === "failed" || reply.status === "expired"
    ? { done: true, line }
    : { done: false, line };
};

/** Why her brain turned an ask away at once (`{ ok: false, line }`: no desktop to take it; "" when it gave no reason), or null when it was taken. */
export const askRefused = (opened: unknown): string | null => {
  if (typeof opened !== "object" || opened === null || !("ok" in opened) || opened.ok !== false)
    return null;
  return "line" in opened && typeof opened.line === "string" ? opened.line.trim() : "";
};

/** Where a body model is kept on the phone after its first load: one file per model address, so a new one is fetched. */
export const bodyCacheName = (url: string): string =>
  `tessaya-body-${url
    .replace(/^[a-z]+:\/\/[^/]+/i, "")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .slice(-120)}.vrm`;

/** The words for a persona in the phone's own lines, from its pronouns ("he/him"); "she" when it has none. */
export const pronounsOf = (persona: Pick<TessayaPersona, "pronouns"> | null) => {
  const they = persona?.pronouns?.split("/")[0]?.trim().toLowerCase();
  return they === "he"
    ? { them: "him", their: "his" }
    : they === "they"
      ? { them: "them", their: "their" }
      : { them: "her", their: "her" };
};

/** How long a WAV clip plays (its `fmt` byte rate and `data` size), so her mouth moves for as long as her voice. */
export const wavMs = (base64: string): number | null => {
  const bytes = Uint8Array.from(atob(base64.slice(0, 4_096)), (c) => c.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") return null;
  let byteRate = 0;
  for (let at = 12; at + 8 <= bytes.length;) {
    const size = view.getUint32(at + 4, true);
    if (tag(at) === "fmt " && at + 16 <= bytes.length) byteRate = view.getUint32(at + 16, true);
    // the data chunk's own size can be a streaming placeholder: the clip's real length counts then
    if (tag(at) === "data") {
      const real = Math.floor((base64.replace(/=+$/, "").length * 3) / 4) - (at + 8);
      return byteRate > 0 ? (1000 * Math.min(size, real)) / byteRate : null;
    }
    at += 8 + size + (size % 2);
  }
  return null;
};
