import type { TessayaPersona } from "@t3tools/tessaya-contracts";
import { bodyOf, cueFor, momentOf, type MoodFace } from "@t3tools/tessaya-shared/companion";
import { makeVoiceLevels } from "@t3tools/tessaya-shared/voiceLevel";
import type { TurnPhase } from "@t3tools/tessaya-shared/voiceTurn";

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

/** A WAV clip's sound: where its samples start, how many bytes of them, and how many play a second. */
const wavData = (base64: string) => {
  const bytes = Uint8Array.from(atob(base64.slice(0, 4_096)), (c) => c.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") return null;
  let byteRate = 0;
  let bits = 0;
  for (let at = 12; at + 8 <= bytes.length;) {
    const size = view.getUint32(at + 4, true);
    if (tag(at) === "fmt " && at + 24 <= bytes.length) {
      byteRate = view.getUint32(at + 16, true);
      bits = view.getUint16(at + 22, true);
    }
    // the data chunk's own size can be a streaming placeholder: the clip's real length counts then
    if (tag(at) === "data") {
      const from = at + 8;
      const real = Math.floor((base64.replace(/=+$/, "").length * 3) / 4) - from;
      return byteRate > 0 ? { from, size: Math.min(size, real), byteRate, bits } : null;
    }
    at += 8 + size + (size % 2);
  }
  return null;
};

/** How long a WAV clip plays, so her mouth moves for as long as her voice. */
export const wavMs = (base64: string): number | null => {
  const wav = wavData(base64);
  return wav === null ? null : (1000 * wav.size) / wav.byteRate;
};

/** Her level at each moment of a 16-bit WAV clip (ms from its start), for her mouth; null for a clip it can't read. */
export const wavLevels = (base64: string): ((ms: number) => number) | null => {
  const wav = wavData(base64);
  if (wav === null || wav.bits !== 16) return null;
  const sound = atob(base64);
  const pcm = new Uint8Array(wav.size - (wav.size % 2));
  for (let i = 0; i < pcm.length; i++) pcm[i] = sound.charCodeAt(wav.from + i);
  const levels = makeVoiceLevels(wav.byteRate / 2);
  levels.push(pcm, 0);
  return (ms) => levels.at(ms) ?? 0;
};

/** Whose body her stage draws: this soul's own character and traits, no drawn hands, as on the desk (Director, 2 Dec). */
export const stageSoul = (persona: TessayaPersona) => ({
  type: "persona",
  body: bodyOf([persona], persona.name),
  hands: "none",
});

/** Her face on her stage at this phase: what is happening, or her own mood (with what it has her hold) at rest and as she speaks. */
export const stageMoment = (phase: TurnPhase, mood: MoodFace | null) => {
  const moment = momentOf(phase);
  const cue = moment === null ? null : cueFor(moment, "calm", mood);
  return cue === null ? null : { type: "moment", cue };
};
