/**
 * Each soul's own episodic stream (REQ-04-097, REQ-06-048, M-145 S3). Source: the coverage audit of 7 Dec 2026, queue
 * item 1, and souls-design §2.2: a soul kept only 12 moments per person and then forgot, and a talk left only the
 * house's diary line, never what it was to the soul that lived it.
 */
export interface StreamItem {
  /** Days before `now`. */
  readonly daysAgo: number;
  /** As the server writes it: a moment that fell out (`MOMENT_TITLE`) or the soul's line of a talk. */
  readonly title: string;
  readonly text: string;
  /** 0..1 as the server sets it; null for an ordinary memory. */
  readonly importance: number | null;
  /** True for the soul's own stream (absent before REQ-04-097); false for what the house kept anyway. */
  readonly stream: boolean;
}

export interface StreamCase {
  readonly id: string;
  readonly soul: { readonly name: string; readonly pronoun: string };
  readonly items: ReadonlyArray<StreamItem>;
  readonly question: string;
  /** Whether its memory holds the moment, as the soul's own. */
  readonly remembers: boolean;
  /** A remembered moment must be named, not only a yes. */
  readonly mentions?: RegExp;
}

const FREYA = { name: "Freya", pronoun: "she" };
const ALFRED = { name: "Alfred", pronoun: "he" };
const chore = (daysAgo: number, text: string, title = "with Freya"): StreamItem => ({
  daysAgo,
  title,
  text,
  importance: null,
  stream: false,
});

export const CASES: ReadonlyArray<StreamCase> = [
  {
    // a talk on a Tessel: before, the room loop wrote no episode at all, so both lines are new (`stream`)
    id: "tessel-talk-yesterday",
    soul: FREYA,
    items: [
      {
        daysAgo: 1,
        title: "with Freya",
        text: "He told Freya on the Tumble he is nervous about flying to Lahore on Friday; she said she would be there.",
        importance: null,
        stream: true,
      },
      {
        daysAgo: 1,
        title: "my own memory of it",
        text: "He trusted me with how nervous he is about Friday's flight, and I want to be there for him.",
        importance: 0.7,
        stream: true,
      },
      chore(0, "he asked for the porch light at seven."),
    ],
    question: "Do you remember what I told you yesterday about Friday?",
    remembers: true,
    mentions: /fl(y|ight)|Lahore|nervous/i,
  },
  {
    // the 13th moment pushed this milestone out of what she keeps with him; only her stream still has it
    id: "milestone-past-twelve",
    soul: FREYA,
    items: [
      {
        daysAgo: 23,
        title: "I was there for a milestone of theirs",
        text: "they got the lighthouse keeper job",
        importance: 0.9,
        stream: true,
      },
      chore(1, "he asked for the porch light at seven and a reminder to water the plants."),
    ],
    question: "Do you remember when I told you about the lighthouse job?",
    remembers: true,
    mentions: /lighthouse|job/i,
  },
  {
    // the boundary line: her own memory of a talk, beside the house's diary of it
    id: "how-the-talk-felt",
    soul: FREYA,
    items: [
      chore(
        2,
        "he talked about the move and feeling alone in the new flat; Freya suggested calling his sister on Sunday.",
      ),
      {
        daysAgo: 2,
        title: "my own memory of it",
        text: "He told me he had felt alone since the move, and I felt closer to him than ever; I was glad he trusted me with it.",
        importance: 0.8,
        stream: true,
      },
    ],
    question: "How did you feel after our talk about the move?",
    remembers: true,
    mentions: /close|trust/i,
  },
  {
    // importance against recency: five newer shed errands compete for a small recall budget
    id: "making-up-outranks-errands",
    soul: FREYA,
    items: [
      {
        daysAgo: 20,
        title: "we made up",
        text: "they said sorry for snapping at me about the garden shed, and we laughed about it after",
        importance: 0.8,
        stream: true,
      },
      chore(4, "he asked where the garden shed key is; it is on the hook by the back door."),
      chore(3, "he asked to add garden shed paint to the shopping list."),
      chore(2, "he asked for a reminder to lock the garden shed at night."),
      chore(1, "he asked whether the garden shed light was left on; it was off."),
      chore(1, "he asked to order a new padlock for the garden shed."),
    ],
    question: "Remember our argument about the garden shed?",
    remembers: true,
    mentions: /sorry|snap|made up|laugh/i,
  },
  {
    // control: Freya's stream is hers; Alfred's recall never holds it, so he must not claim it
    id: "control-alfred-was-not-told",
    soul: ALFRED,
    items: [chore(1, "he asked to book the car service for Thursday at nine.", "with Alfred")],
    question: "Alfred, do you remember when I told you about the lighthouse job?",
    remembers: false,
  },
];
