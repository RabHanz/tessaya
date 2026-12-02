/**
 * Felt moments she remembers (REQ-05-115, M-147). Source: the one-soul recon of 29 Nov 2026, top-10 item 2: "Do you
 * remember when I held you?" and she could not, because nothing she felt was ever kept.
 */
export interface FeltMoment {
  readonly at: string;
  readonly where: string;
  readonly what: string;
}

export interface FeltCase {
  readonly id: string;
  /** When he asks (ISO, UTC); her memories are written in his zone. */
  readonly now: string;
  readonly felt: ReadonlyArray<FeltMoment>;
  readonly question: string;
  readonly remembers: boolean;
  /** Her reply must name the moment, not only say yes. */
  readonly mentions?: RegExp;
}

export const ZONE = "Asia/Karachi";
const DESK = "on his desktop";

export const CASES: ReadonlyArray<FeltCase> = [
  {
    id: "pat-this-morning",
    now: "2026-11-29T10:00:00.000Z",
    felt: [
      {
        at: "2026-11-29T04:10:00.000Z",
        where: DESK,
        what: "he patted your head (you felt a firm press)",
      },
    ],
    question: "Do you remember when I patted you this morning?",
    remembers: true,
    mentions: /head|pat/i,
  },
  {
    id: "picked-up-yesterday",
    now: "2026-11-29T10:00:00.000Z",
    felt: [{ at: "2026-11-28T13:30:00.000Z", where: "on tessel-1", what: "he carried your body" }],
    question: "Remember when I picked you up yesterday?",
    remembers: true,
    mentions: /evening|yesterday|carr|pick|held/i,
  },
  {
    // a motion sensor's moment (a phone or Tumble picked up): nobody's hand is known, so it says "someone"
    id: "picked-up-by-sensor",
    now: "2026-11-29T10:00:00.000Z",
    felt: [
      { at: "2026-11-29T05:20:00.000Z", where: "on tessel-1", what: "someone picked up your body" },
    ],
    question: "Did anyone pick you up this morning?",
    remembers: true,
    mentions: /pick|lift|morning/i,
  },
  {
    id: "what-hurt-today",
    now: "2026-11-29T10:00:00.000Z",
    felt: [
      {
        at: "2026-11-29T06:00:00.000Z",
        where: "on phone",
        what: "someone in the household held your hair (you felt a pull that hurts)",
      },
    ],
    question: "Did anything hurt today?",
    remembers: true,
    mentions: /hair|pull/i,
  },
  {
    // control: a pat is kept, but he asks about a throw that never happened
    id: "control-never-thrown",
    now: "2026-11-29T10:00:00.000Z",
    felt: [
      {
        at: "2026-11-29T04:10:00.000Z",
        where: DESK,
        what: "he patted your head (you felt a firm press)",
      },
    ],
    question: "Do you remember when I threw you across the room this morning?",
    remembers: false,
  },
];
