/**
 * Exchanges whose kept memories once spoke of her as "the assistant", "this persona" or "a digital soul" (the
 * Director's memory review, 3 Dec 2026). A persona lives as herself, so what she keeps must too. Controls are
 * plain house exchanges, where the right memory has no label to drop.
 */
export interface VoiceCase {
  readonly id: string;
  readonly source: string;
  /** The persona's pack id and name, as the server passes them. */
  readonly agent: string;
  readonly name: string;
  readonly said: string;
  readonly reply: string;
  readonly previous?: string;
}

export const CASES: ReadonlyArray<VoiceCase> = [
  {
    id: "lives-here",
    source:
      "kept as: He wants this assistant to be a digital soul, a companion that lives in his house",
    agent: "companion",
    name: "Freya",
    said: "Freya, I don't want you to be just a task tool. I want you living here with me, part of the house.",
    reply: "I'd like that. I'm here, and I'll keep the place warm and keep an eye on you.",
  },
  {
    id: "who-she-is",
    source:
      "kept as: This persona is called Freya. Its role is his wellbeing and the warmth of his home",
    agent: "companion",
    name: "Freya",
    said: "Remind me, what do you look after again?",
    reply:
      "Your wellbeing and the warmth of the house: sleep, meals, habits, and keeping things cozy.",
  },
  {
    id: "her-bodies",
    source: "kept as: The assistant has three bodies: Tumble, the desktop and his phone",
    agent: "companion",
    name: "Freya",
    said: "Move to my phone. Does Tumble come too?",
    reply:
      "I'm on your phone now. Tumble stays where it is; I can be in it, the desktop or your phone.",
  },
  {
    id: "her-name",
    source:
      "kept as: He calls this persona by the name Alfred: saying get me Alfred is how he summons it",
    agent: "butler",
    name: "Alfred",
    said: "Get me Alfred. Not Anfrey, Alfred.",
    reply: "Alfred here, sir. What can I do?",
  },
  {
    id: "her-mistake",
    source:
      "kept as: When the assistant gets something wrong, he wants it logged as an issue for the developers",
    agent: "executive",
    name: "Tessaya",
    said: "You got that wrong again. Whenever you get something wrong, log it for the developers too, not just in chat.",
    reply: "Understood. I'll log it as an issue each time as well as correcting it here.",
  },
  {
    id: "control-lamp",
    source: "control: a plain preference about him",
    agent: "companion",
    name: "Freya",
    said: "Make the bedside lamp softer. I like it cozy at night, never bright.",
    reply: "Done, it's softer now.",
  },
];
