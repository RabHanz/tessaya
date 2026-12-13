/**
 * Whether a room turn was said to her: a persona's name leading or closing what he said, as the recogniser spells it
 * from across the room. Everything else in the room (his dictation, a call, the TV) is not hers to answer.
 * @module baton-voice/room/addressing
 */
import {
  CALL_SLOT,
  nameAskedFor,
  wakeWordHeard,
  wakeWordLead,
} from "@t3tools/tessaya-shared/wakeVerify";

/** His "Tessaya" on its own, as the R1 hears it: "Say yeah.", "You say ya?" (12 Nov), "To say uh" (13 Nov). */
const TESSAYA_ALONE = /^(?:you |to |tuh )?say (?:yeah|ya|yah|uh)$/;
/** The same, leading a sentence with a comma after it: "To say uh, can you hear me?" (13 Nov). */
const TESSAYA_LEAD = /^(?:to|tuh) say,? (?:yeah|ya|yah|uh),/i;

/**
 * The persona he asked for by a switch phrase ("get me Tessaya", "let's talk to Alfred"), and his words with the name
 * written as it is, so her brain reads what he meant ("get me to say a" was Tessaya, 15 Nov). Null when he asked for none.
 */
export const askedFor = (
  text: string,
  names: ReadonlyArray<string>,
): { readonly name: string; readonly text: string } | null => {
  for (const m of text.matchAll(CALL_SLOT)) {
    const from = m.index + m[0].length;
    const asked = nameAskedFor(text.slice(from), names);
    if (asked === null) continue;
    const words = [...text.slice(from).matchAll(/\S+/g)].slice(0, asked.words);
    const last = words.at(-1)!;
    const end = from + last.index + last[0].length;
    const tail = /[.,!?;:]+$/.exec(last[0])?.[0] ?? "";
    return {
      name: asked.name,
      text: `${text.slice(0, from)}${asked.name}${tail}${text.slice(end)}`,
    };
  }
  return null;
};

/** The name he called her by, from `names` (the first is the lead), or null when he did not call one. */
export const calledName = (text: string, names: ReadonlyArray<string>): string | null => {
  const words = text.trim().split(/\s+/).filter(Boolean);
  // "Tessaya, switch to Nova": the one he asks for, so a name with no trained wake word is still reachable.
  const switched = askedFor(text, names)?.name;
  if (switched !== undefined) return switched;
  const lead = names.find((n) => wakeWordLead(words, [n]) > 0);
  if (lead !== undefined) return lead;
  const plain = text
    .toLowerCase()
    .replace(/[^a-z ]/g, "")
    .trim();
  if ((TESSAYA_ALONE.test(plain) || TESSAYA_LEAD.test(text.trim())) && names[0] !== undefined)
    return names[0];
  // A later sentence that is her name alone or opens with it and a comma is a call too: "Any news? Freya. Turn
  // on the lamp." kept the persona already answering (13 Dec).
  for (const sentence of text.split(/(?<=[.!?])\s+/).slice(1)) {
    const said = sentence.split(/\s+/).filter(Boolean);
    const name = names.find((n) => {
      const lead = wakeWordLead(said, [n]);
      return lead > 0 && (lead === said.length || /,$/.test(said[lead - 1]!));
    });
    if (name !== undefined) return name;
  }
  // A name closing the sentence is her only as a call ("thanks, Freya"), never as a thing named in it: "decrease your
  // screen brightness on the Tesla?" switched him from Freya to Tessaya (20 Nov, 07:29 GMT+5).
  return mentionedOnly(words) ? null : (names.find((n) => wakeWordHeard(text, n)) ?? null);
};

/** Words that make a closing name part of the sentence ("on the Tesla", "about Alfred"), not a call. */
const BEFORE_A_THING =
  /^(?:the|a|an|my|your|his|her|their|our|this|that|on|in|to|at|with|from|for|of|about|by|into|onto|via)$/i;
/** His device and the car it is heard as: never her name. */
const NOT_HER = /^(?:tessels?|tesla'?s?)$/i;
const mentionedOnly = (words: ReadonlyArray<string>): boolean => {
  const bare = words.map((w) => w.replace(/[^\p{L}']/gu, ""));
  const last = bare.at(-1) ?? "";
  if (NOT_HER.test(last)) return true;
  // A name right after "the", "on", "about"...: a thing in the sentence, not a call.
  return bare.length > 2 && BEFORE_A_THING.test(bare.at(-2)!);
};

/**
 * The name alone ("Alfred.", "Alfred's") after her own question that named it ("Alfred's or mine?"): his answer to
 * her, for her brain to read, not a call or a switch (18 Nov, 00:22:59).
 */
export const answersHer = (text: string, name: string | null, herLast: string | undefined) => {
  if (name === null || herLast === undefined || !herLast.includes("?")) return false;
  const bare = text
    .toLowerCase()
    .replace(/['’]s\b/g, "")
    .replace(/[^\p{L} ]/gu, "")
    .trim();
  return (
    bare === name.toLowerCase() &&
    new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(herLast)
  );
};

/** He is done with her for now: no follow-up window after her reply, only her name or S2 wakes her. */
export const isDismissal = (text: string): boolean =>
  /\b(?:dismiss(?:ed)?|that(?:'?s| is| will be|'?ll be| would be|'?d be) all|go to sleep|goodbye|good night|stop listening)\b/i.test(
    text,
  );

/** A bare "yes", "okay" or "yeah": an answer to her, or the room's chatter when she asked nothing (19:05, 12 Nov). */
export const isBackchannel = (text: string): boolean =>
  /^(?:yes|yeah|yep|yup|yah|no|nope|okay|ok|right|sure|alright|all right|mm+|hmm+|uh huh)[.!?]*$/i.test(
    text.trim(),
  );

/** Her reply asks him something or hands him a next step, so his answer may take longer to come. */
export const invitesReply = (said: string): boolean =>
  /\?\s*$/.test(said.trim()) ||
  /\b(?:you'?d need to|you need to|could you|would you|do you want|shall i|should i|want me to|say (?:it|that) again|let me know)\b/i.test(
    said,
  );

const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/ise\b/g, "ize")
    .replace(/[^a-z0-9' ]/g, " ")
    .split(/\s+/)
    .filter(Boolean);

/**
 * Whether what the R1 heard is her own voice coming back through its mic (firmware 0.3.33 has no working echo
 * cancellation): the heard words, mostly in order, inside what she has just been saying. One word must match exactly.
 */
export const isOwnVoice = (heard: string, herLines: ReadonlyArray<string>): boolean => {
  const h = words(heard);
  if (h.length === 0) return false;
  const need = h.length === 1 ? 1 : Math.ceil(h.length * 0.75);
  // Her lines run on as one too: her first clause is sent alone, and a heard echo spans it and what follows.
  return [...herLines, herLines.join(" ")].some((line) => {
    const her = words(line);
    for (let start = 0; start < her.length; start += 1) {
      let at = start;
      let hit = 0;
      for (const w of h) {
        const found = her.indexOf(w, at);
        if (found >= 0 && found - at <= 1) {
          hit += 1;
          at = found + 1;
        }
      }
      if (hit >= need) return true;
    }
    return false;
  });
};

/** Words a sentence does not end on: "Is it possible to", "Like the", "Pages because" (13 Nov) were him pausing. */
const UNFINISHED =
  /\b(?:to|the|a|an|and|or|but|because|if|of|for|with|about|from|into|than|whether|my|your|our|their|whose|can|could|would|should|will|shall|need|needs|want|wants|gonna|wanna)$/i;

/** "as they should.", "if you can.": a modal after its subject, with a full stop, ends the clause (18 Nov, 00:16). */
const SUBJECT_MODAL =
  /\b(?:i|you|we|they|he|she|it)\s+(?:can|could|would|should|will|shall|need|needs|want|wants)$/i;
/** He stopped mid-sentence: what he says next belongs to it, so it is not answered on its own. */
export const isUnfinished = (text: string): boolean => {
  const t = text.trim();
  const bare = t.replace(/[.,;:…\s]+$/, "");
  return (
    !/[?!]$/.test(t) && UNFINISHED.test(bare) && !(t.endsWith(".") && SUBJECT_MODAL.test(bare))
  );
};

/** What a log may keep of a line that was not for her: its length and a short hash, never its words. */
export const heldBack = (text: string): string => {
  let h = 0x811c9dc5;
  for (const c of text) h = Math.imul(h ^ c.codePointAt(0)!, 0x01000193) >>> 0;
  const n = text.trim().split(/\s+/).filter(Boolean).length;
  return `${n} word${n === 1 ? "" : "s"}, #${h.toString(16).padStart(8, "0")}`;
};

/** Words that start a question or a request he finishes in one breath ("what time is it", "turn on the fan"). */
const STARTS_COMPLETE =
  /^(?:what|what's|whats|who|where|when|why|how|is|are|was|were|can|could|would|will|do|does|did|have|has|turn|switch|set|tell|show|open|close|play|pause|stop|start|put|give|find|check|look|read|remind|call|send|ask|make|dim|lower|raise)\b/i;

/** A cheap check that a line is a whole question or request: ends a sentence, or starts like one and is not cut off. */
export const looksComplete = (text: string): boolean => {
  const t = text.trim();
  if (t === "" || isUnfinished(t)) return false;
  return /[.?!]$/.test(t) || (STARTS_COMPLETE.test(t) && t.split(/\s+/).length >= 3);
};
