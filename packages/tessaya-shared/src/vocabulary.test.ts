import { describe, expect, it } from "vite-plus/test";

import {
  nearNames,
  applyKnownNames,
  biasTranscript,
  candidateWords,
  correctionsAtCaret,
  correctionsBetween,
  correctionsInSent,
  addNever,
  isNever,
  joinSplitTerms,
  changesFromCustomWords,
  learnCorrection,
  mergeEntries,
  mergeWispr,
  removeHeard,
  skipWord,
  unteach,
  observeWording,
  parseAddToDictionary,
  parseVocabulary,
  promptTerms,
  recogniserTerms,
  screenNames,
  SAME_FIX_MS,
  unseenFixes,
  upsertEntry,
} from "./vocabulary.ts";

const NOW = "2026-11-01T10:00:00.000Z";

describe("vocabulary file", () => {
  it("reads old files and new, and skips junk", () => {
    expect(
      parseVocabulary([
        { phrase: "Kubernetes", replacement: null },
        { phrase: "gee pee tee", replacement: "GPT", source: "learned", count: 4, lastSeen: NOW },
        { phrase: "Tessaya", replacement: null, source: "wispr", heard: ["Tisia", "tessaya", 3] },
        { phrase: "" },
        "x",
      ]),
    ).toEqual([
      { phrase: "Kubernetes", replacement: null, source: "added", count: 1 },
      { phrase: "gee pee tee", replacement: "GPT", source: "learned", count: 4, lastSeen: NOW },
      { phrase: "Tessaya", replacement: null, source: "wispr", count: 1, heard: ["Tisia"] },
    ]);
    expect(parseVocabulary({})).toEqual([]);
    // His laptop's list (16 Nov): a word added with its sentence's stop beside the same word, one entry.
    expect(
      parseVocabulary([
        { phrase: "Tessaya", replacement: null, source: "learned", heard: ["Tsaya"] },
        { phrase: "Tessaya.", replacement: null, source: "added", heard: ["Tsaya", "Tisia"] },
        { phrase: "Sol.md", replacement: null },
      ]),
    ).toEqual([
      {
        phrase: "Tessaya",
        replacement: null,
        source: "added",
        count: 1,
        heard: ["Tsaya", "Tisia"],
      },
      { phrase: "Sol.md", replacement: null, source: "added", count: 1 },
    ]);
  });

  it("lists the most used terms first, and keeps 'added' once he says it himself", () => {
    let entries = upsertEntry(
      [],
      { phrase: "Parakeet", replacement: null, source: "learned" },
      NOW,
      5,
    );
    entries = upsertEntry(
      entries,
      { phrase: "Baton", replacement: null, source: "learned" },
      NOW,
      1,
    );
    entries = upsertEntry(entries, { phrase: "baton", replacement: null, source: "added" }, NOW);
    const terms = promptTerms(entries);
    // Her own names come first and carry how they are mis-heard; his words follow, most used first.
    expect(terms.slice(0, 3).map((t) => t.split(" ")[0])).toEqual(["Tessaya", "Wispr", "T3"]);
    expect(terms[3]).toBe("Tessaya Manager");
    expect(terms[4]).toBe("Tessel");
    // An old name (Baton) is not one of her own: it carries no forms of hers.
    expect(terms.slice(5)).toEqual(["Parakeet", "Baton"]);
    expect(entries.find((e) => e.phrase === "Baton")).toMatchObject({ source: "added", count: 2 });
  });
});

describe("two copies of his vocabulary", () => {
  it("merge to the same list whichever way and however often they are sent", () => {
    const desk = [
      {
        phrase: "Kubernetes",
        replacement: null,
        source: "learned" as const,
        count: 4,
        heard: ["cube"],
      },
      { phrase: "Grafana", replacement: null, source: "added" as const, count: 1 },
    ];
    const server = [
      {
        phrase: "kubernetes",
        replacement: null,
        source: "added" as const,
        count: 2,
        heard: ["kuber"],
        lastSeen: NOW,
      },
    ];
    const merged = mergeEntries(server, desk);
    expect(merged).toEqual([
      {
        phrase: "kubernetes",
        replacement: null,
        source: "added",
        count: 4,
        lastSeen: NOW,
        heard: ["kuber", "cube"],
      },
      desk[1],
    ]);
    expect(mergeEntries(merged, desk)).toEqual(merged);
    expect(mergeEntries(merged, server)).toEqual(merged);
  });
});

describe("an edit of T3's list in Settings", () => {
  it("becomes the changes to his dictionary, a way out for each way in", () => {
    const before = [
      { term: "Kubernetes", aliases: ["cube nets", "kube"] },
      { term: "Grafana", aliases: [] },
    ];
    const after = [
      { term: "Kubernetes", aliases: ["kube", "kubernet"] },
      { term: "Tailscale", aliases: ["tail scale"] },
    ];
    expect(changesFromCustomWords(before, after)).toEqual([
      { verb: "unhear", phrase: "Kubernetes", form: "cube nets" },
      { verb: "remove", phrase: "Grafana" },
      {
        verb: "learn",
        entries: [{ phrase: "Kubernetes", replacement: null, heard: ["kubernet"] }],
      },
      { verb: "add", phrase: "Tailscale", replacement: null },
      {
        verb: "learn",
        entries: [{ phrase: "Tailscale", replacement: null, heard: ["tail scale"] }],
      },
    ]);
    expect(changesFromCustomWords(after, after)).toEqual([]);
  });
});

describe("his names, misheard", () => {
  it("points the brain at the name a run of ordinary words sounds like, and leaves plain talk alone", () => {
    const names = ["Tessaya", "Alfred", "Sebastian", "Tumble", "MentorOS", "Margin"];
    // 18 Nov, 05:50-05:52: three turns of "I can't find a mentor OS", then "who's Anfrey?".
    expect(nearNames("What about a mentor or us?", names)).toEqual([
      { heard: "a mentor or", name: "MentorOS" },
    ]);
    expect(nearNames("I was talking to Anfrey.", names)).toEqual([
      { heard: "Anfrey", name: "Alfred" },
    ]);
    for (const plain of [
      "Let me talk to Alfred, please.",
      "What's the status?",
      "the tumble dryer is on",
      "You took quite a long time to reply. Why?",
    ])
      expect(nearNames(plain, names)).toEqual([]);
  });
});

describe("her own names", () => {
  it("are put back where Parakeet mis-hears them, and only where the name fits", () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["Quick update on Tisia.", "Quick update on Tessaya."],
      ["Go over the whole of Teceyas code.", "Go over the whole of Tessaya's code."],
      ["To say um", "Tessaya"],
      ["Move it into D3 code.", "Move it into T3 code."],
      // The dictation app he measures against (0.1.91).
      ["Compare it with WhisperFlow.", "Compare it with Wispr Flow."],
      ["Whisper Flow pastes faster.", "Wispr Flow pastes faster."],
      // Controls: the everyday word, and real names.
      ["Any header button is not working.", "Any header button is not working."],
      ["Press the button to start.", "Press the button to start."],
      [
        "Ask Tessa from accounts, and copy Tasha in.",
        "Ask Tessa from accounts, and copy Tasha in.",
      ],
      ["The D3 chart library is fine.", "The D3 chart library is fine."],
      [
        "Set BATON_THREADS on baton/dictation-magic.",
        "Set BATON_THREADS on baton/dictation-magic.",
      ],
    ];
    for (const [heard, meant] of cases) expect(biasTranscript(heard, [])).toBe(meant);
  });

  it("are the persona he calls on the Tessel, as its recogniser heard them (15 Nov), and only when said to her", () => {
    const names = ["Tessaya", "Alfred", "Freya", "Sebastian"];
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["Get me to say a little bit.", "Get me Tessaya little bit."],
      ["I said get me to say a", "I said get me Tessaya"],
      ["Let's talk to T.", "Let's talk to Tessaya."],
      ["This best.", "Dismissed."],
      ["This miss.", "Dismissed."],
      ["Switch me back to Alfie.", "Switch me back to Alfred."],
      // Her name opening a turn, as the Tessel's recogniser wrote it (15-17 Nov).
      ["To see ya.", "Tessaya."],
      ["To say ya.", "Tessaya."],
      ["Tessiah, what's the date today?", "Tessaya, what's the date today?"],
      [
        "To say uh, could you move to your own speaker?",
        "Tessaya, could you move to your own speaker?",
      ],
      ["Dismisses.", "Dismissed."],
      // Controls: ordinary English after a call, a real name, her name already right, a term.
      ["To see you.", "To see you."],
      ["To say the least, it works.", "To say the least, it works."],
      ["Nice to see ya.", "Nice to see ya."],
      ["Get me to say a few words.", "Get me to say a few words."],
      ["Get me to say yes.", "Get me to say yes."],
      ["Talk to the team.", "Talk to the team."],
      ["Talk to Tessa about it.", "Talk to Tessa about it."],
      ["Speak to Tim.", "Speak to Tim."],
      ["Talk to T3 code.", "Talk to T3 code."],
      ["Let me talk to Sebastian.", "Let me talk to Sebastian."],
    ];
    for (const [heard, meant] of cases) expect(biasTranscript(heard, [], { names })).toBe(meant);
    // Dictated, the same words stay as he said them.
    expect(biasTranscript("Get me to say a little bit.", [])).toBe("Get me to say a little bit.");
    expect(biasTranscript("This best.", [])).toBe("This best.");
  });
});

describe("his taught words", () => {
  it("joins a split spelling, and puts an everyday heard form back only in the bare slot after a preposition", () => {
    const his = parseVocabulary([
      { phrase: "Kubernetes", replacement: null },
      { phrase: "Baton", replacement: null, heard: ["button"] },
      { phrase: "Wispr Flow", replacement: null },
    ]);
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["Ask Kuber Netes to check, on T 3 code.", "Ask Kubernetes to check, on T3 code."],
      ["WisprFlow and wispr flow", "Wispr Flow and Wispr Flow"],
      ["Add the accounts to button on the laptop.", "Add the accounts to Baton on the laptop."],
      ["Update it from button.", "Update it from Baton."],
      // Controls: the thing itself.
      ["Put a like button there.", "Put a like button there."],
      ["Fix the button UI.", "Fix the button UI."],
      ["Click the button.", "Click the button."],
      ["Play with button presses.", "Play with button presses."],
    ];
    for (const [heard, meant] of cases) expect(biasTranscript(heard, his)).toBe(meant);
    // The model hears of an everyday form only as a maybe.
    expect(promptTerms(his)).toContain(
      'Baton (sometimes heard as "button", only where it names this)',
    );
  });

  it("puts a form he corrected that was written as a name back anywhere, and nothing shouted", () => {
    const his = parseVocabulary([{ phrase: "Tessaya", replacement: null, heard: ["Tessa"] }]);
    expect(biasTranscript("Tessa.", his)).toBe("Tessaya.");
    expect(biasTranscript("Ask Tessa for it.", his)).toBe("Ask Tessaya for it.");
    expect(biasTranscript("TESSA is loud.", his)).toBe("TESSA is loud.");
    // One of his own words is never a mis-hearing of another (Wispr taught "Kubernetes" for Kuberly).
    const both = parseVocabulary([
      { phrase: "Kuberly", replacement: null, heard: ["Kubernetes"] },
      { phrase: "Kubernetes", replacement: null },
    ]);
    expect(biasTranscript("Is the Kubernetes box up?", both)).toBe("Is the Kubernetes box up?");
    expect(promptTerms(both)).toContain("Kuberly");
  });

  it("never puts a taught word over an everyday word he said, however Wispr learned it (0.1.92 feelIt)", () => {
    const his = parseVocabulary([
      { phrase: "feelIt", replacement: null, heard: ["It"] },
      { phrase: "Hex", replacement: null, heard: ["Have"] },
      { phrase: "UltraThink", replacement: null, heard: ["Think"] },
    ]);
    const cases: ReadonlyArray<readonly [string, string]> = [
      [
        "It will overlap with it and it will look a bit weird.",
        "It will overlap with it and it will look a bit weird.",
      ],
      ["Talk to have and then go.", "Talk to have and then go."],
      ["Run it with think and see.", "Run it with think and see."],
    ];
    for (const [heard, meant] of cases) expect(biasTranscript(heard, his)).toBe(meant);
    // Nor is the model told that "It" may be one of his words (0.1.92: "part of feelIt" on the Claude path).
    expect(promptTerms(his).join(" ")).not.toMatch(/heard as "(It|Have|Think)"/);
  });
});

describe("Wispr's dictionary", () => {
  const rows = [
    {
      phrase: "Kubernetes",
      replacement: null,
      observedSource: "Cooper Netties",
      isSnippet: 0,
      frequencyUsed: 34,
    },
    {
      phrase: "Opus",
      replacement: "",
      observedSource: new Uint8Array([1]),
      isSnippet: 0,
      frequencyUsed: 55,
    },
    {
      phrase: "my sign-off",
      replacement: "Kind regards, Sam",
      observedSource: null,
      isSnippet: 1,
      frequencyUsed: 0,
    },
    { phrase: "Dee", replacement: null, observedSource: "she", isSnippet: 0, frequencyUsed: 2 },
  ];

  it("keeps the form each word was mis-heard as, its use, and moves snippets out", () => {
    const old = [
      { phrase: "Kubernetes", replacement: null, source: "added" as const, count: 1 },
      {
        phrase: "my sign-off",
        replacement: "Kind regards, Sam",
        source: "added" as const,
        count: 1,
      },
    ];
    const { entries, snippets } = mergeWispr(old, rows, ["Dee"]);
    expect(entries).toEqual([
      {
        phrase: "Kubernetes",
        replacement: null,
        source: "added",
        count: 34,
        heard: ["Cooper Netties"],
      },
      { phrase: "Opus", replacement: null, source: "wispr", count: 55 },
    ]);
    expect(snippets).toEqual([{ cue: "my sign-off", text: "Kind regards, Sam" }]);
  });

  it("never brings back a word he deleted after the first import", () => {
    expect(mergeWispr([], rows, [], false).entries).toEqual([]);
  });

  it("takes one heard form off", () => {
    const entries = [{ phrase: "Tessaya", replacement: null, heard: ["Tisia", "Tessa"] }];
    expect(removeHeard(entries, "tessaya", "tessa")).toEqual([
      { phrase: "Tessaya", replacement: null, heard: ["Tisia"] },
    ]);
    expect(removeHeard(entries, "Tessaya", "Tisia").map((e) => e.heard)).toEqual([["Tessa"]]);
  });
});

describe("the voice command", () => {
  it("finds the word to add", () => {
    expect(parseAddToDictionary("Add Kubernetes to my dictionary")).toBe("Kubernetes");
    expect(parseAddToDictionary("Baton, please add “Wispr Flow” to the vocabulary.")).toBe(
      "Wispr Flow",
    );
    expect(parseAddToDictionary("add the milk to the shopping list")).toBeNull();
  });
});

describe("learning from his corrections", () => {
  it("learns a heard form from one fix, the rule from two, and ignores rewrites", () => {
    // A span he typed over as one word is a correction; a swap that keeps the old words is not.
    expect(
      correctionsBetween(
        "Ask Sam about the Cooper Netties cluster",
        "Ask Sam about the Kubernetes cluster",
      ),
    ).toEqual([{ heard: "Cooper Netties", meant: "Kubernetes" }]);
    expect(correctionsBetween("Ask the git hub team", "Ask the GitHub team")).toEqual([
      { heard: "git hub", meant: "GitHub" },
    ]);
    expect(
      correctionsBetween(
        "Deploy it to Cooper Nettie today",
        "Deploy it to Cooper Kubernetes today",
      ),
    ).toEqual([]);
    expect(
      correctionsBetween("Send the deck to Sam", "Email it to the whole team instead"),
    ).toEqual([]);
    // A word fixed at a sentence's end is taught without its full stop.
    expect(correctionsBetween("Open Tsaya.", "Open Tessaya.")).toEqual([
      { heard: "Tsaya", meant: "Tessaya" },
    ]);
    // A sent message he also wrote more in and cut a sentence from: each fixed run still teaches, nothing else does.
    expect(
      correctionsInSent(
        "Is the Cooper Netties cluster up? Ask the git hub team. Thanks a lot.",
        "Quick one. Is the Kubernetes cluster up? Ask the GitHub team and tell me by noon.",
      ),
    ).toEqual([
      { heard: "Cooper Netties", meant: "Kubernetes" },
      { heard: "git hub", meant: "GitHub" },
    ]);
    expect(correctionsInSent("Send the deck to Sam", "Email it to the whole team instead")).toEqual(
      [],
    );
    // A word he deleted beside his fix is not heard as part of it; his own respelling teaches the word he has.
    const glued = correctionsInSent("I use Whisprflo itself daily", "I use Quillrflow daily");
    expect(glued).toEqual([{ heard: "Whisprflo", meant: "Quillrflow" }]);
    const respelled = learnCorrection(
      {},
      [{ phrase: "Quillr Flow", replacement: null, source: "added" }],
      glued[0]!,
      NOW,
    );
    expect(respelled.entries).toEqual([
      {
        phrase: "Quillr Flow",
        replacement: null,
        source: "added",
        lastSeen: NOW,
        heard: ["Whisprflo"],
      },
    ]);
    expect(
      parseVocabulary([
        { phrase: "Tessaya.", replacement: null, source: "learned", count: 1, heard: ["Tsaya."] },
      ]),
    ).toEqual([
      { phrase: "Tessaya", replacement: null, source: "learned", count: 1, heard: ["Tsaya"] },
    ]);
    const one = correctionsBetween("Please call Tomas about it", "Please call Thomas about it");
    expect(one).toEqual([{ heard: "Tomas", meant: "Thomas" }]);
    let state = learnCorrection({}, [], one[0]!, NOW);
    expect(state.entries).toEqual([
      {
        phrase: "Thomas",
        replacement: null,
        source: "learned",
        count: 1,
        lastSeen: NOW,
        heard: ["Tomas"],
      },
    ]);
    expect(state.taught).toEqual(one);
    state = learnCorrection(state.seen, state.entries, one[0]!, NOW);
    expect(state.taught).toEqual([]);
    expect(state.entries).toMatchObject([
      { phrase: "Thomas", heard: ["Tomas"] },
      { phrase: "Tomas", replacement: "Thomas", source: "learned", count: 2 },
    ]);
    // Grammar is never taught, whatever its capitals or spacing.
    for (const fix of [
      { heard: "Their", meant: "There" },
      { heard: "in to", meant: "into" },
      { heard: "may be", meant: "maybe" },
    ])
      expect(
        learnCorrection({ [`${fix.heard.toLowerCase()}>${fix.meant}`]: 1 }, [], fix, NOW).entries,
      ).toEqual([]);
    // A dictation pasted after text already in the field, then shortened by his fix, is still found.
    expect(
      correctionsAtCaret(
        "Ask the git hub team today",
        "Notes from Monday. The build is green. Ask the GitHub team today",
      ),
    ).toEqual({
      fixes: [{ heard: "git hub", meant: "GitHub" }],
      fixed: "Ask the GitHub team today",
    });
    // Undo takes the form off, and the word with it when that form was all it had learned.
    expect(unteach(learnCorrection({}, [], one[0]!, NOW).entries, one[0]!)).toEqual([]);
    // After two fixes, Discard takes the literal rule too.
    expect(unteach(state.entries, one[0]!)).toEqual([]);
    // One edit, seen by the field watch and again by the diff at send, counts once; the same fix later counts again.
    const taughtAt = new Map<string, number>();
    expect(unseenFixes(taughtAt, one, 0)).toEqual(one);
    expect(unseenFixes(taughtAt, one, 3_000)).toEqual([]);
    expect(unseenFixes(taughtAt, one, SAME_FIX_MS)).toEqual(one);
    const his = [{ phrase: "Tessaya", replacement: null, source: "added" as const, count: 4 }];
    const taught = learnCorrection({}, his, { heard: "Tisia", meant: "Tessaya" }, NOW);
    expect(taught.entries[0]?.heard).toEqual(["Tisia"]);
    expect(unteach(taught.entries, { heard: "Tisia", meant: "Tessaya" })).toEqual([
      { ...his[0], lastSeen: NOW },
    ]);
  });

  it("never learns an ordinary word from his fixes, and drops the ones it learned", () => {
    // His laptop, 16 Nov: each of these was taught from his edits; one edit taught "past" to "pass" twice in 3 s.
    for (const fix of [
      { heard: "Jewel", meant: "new" },
      { heard: "prince", meant: "prints" },
      { heard: "dog", meant: "doc" },
      { heard: "doc", meant: "dock" },
      { heard: "past", meant: "pass" },
    ]) {
      const once = learnCorrection({}, [], fix, NOW);
      const twice = learnCorrection(once.seen, once.entries, fix, NOW);
      expect([...once.entries, ...twice.entries, ...(twice.taught ?? [])], fix.meant).toEqual([]);
    }
    // A name he meant is still taught; an ordinary heard word never becomes a rule for it ("button" for Baton).
    const button = { heard: "button", meant: "Baton" };
    const first = learnCorrection({}, [], button, NOW);
    expect(first.taught).toEqual([button]);
    const second = learnCorrection(first.seen, first.entries, button, NOW);
    expect(second.entries.filter((e) => e.replacement !== null)).toEqual([]);
    // His learned list as it stands: the ordinary words and the "past" rule go; his names and words he added stay.
    expect(
      parseVocabulary([
        { phrase: "prints", replacement: null, source: "learned", count: 1, heard: ["prince"] },
        { phrase: "new", replacement: null, source: "learned", count: 1, heard: ["Jewel"] },
        { phrase: "doc", replacement: null, source: "learned", count: 1, heard: ["dog"] },
        { phrase: "dock", replacement: null, source: "learned", count: 1, heard: ["doc"] },
        { phrase: "pass", replacement: null, source: "learned", count: 1, heard: ["past"] },
        { phrase: "past", replacement: "pass", source: "learned", count: 2 },
        { phrase: "HDMI", replacement: null, source: "learned", count: 1, heard: ["HTMI"] },
        { phrase: "Kaggle", replacement: null, source: "learned", count: 3 },
        { phrase: "stripe", replacement: null, source: "added", count: 1, heard: ["strike"] },
      ]).map((e) => e.phrase),
    ).toEqual(["HDMI", "Kaggle", "stripe"]);
  });
});

describe("learning from his wording", () => {
  it("promotes a repeated name or term at the threshold and never a wake word or common word", () => {
    expect(
      candidateWords(
        "We shipped to Lahore. Then Monday we met Zohaib about GitHub2 and the Baton app.",
      ),
    ).toEqual(expect.arrayContaining(["Lahore", "Zohaib", "GitHub2", "Baton"]));
    let state = {
      seen: {} as Record<string, number>,
      entries: [] as ReturnType<typeof parseVocabulary>,
    };
    for (let i = 0; i < 3; i += 1) {
      state = observeWording(
        state.seen,
        state.entries,
        "We spoke to Zohaib and Baton today.",
        NOW,
        ["Baton"],
      );
    }
    expect(state.entries).toMatchObject([
      { phrase: "Zohaib", replacement: null, source: "learned", count: 3 },
    ]);
  });
});

describe("recognition bias", () => {
  it("puts a near-miss of a name right, and leaves ordinary words alone", () => {
    const entries = parseVocabulary([
      { phrase: "Zohaib", replacement: null },
      { phrase: "Kubernetes", replacement: null },
    ]);
    expect(biasTranscript("Ask Zohayb about Kubernetis and colour.", entries)).toBe(
      "Ask Zohaib about Kubernetes and colour.",
    );
    // A word he writes himself stays his word, even one letter from a term; his term itself is still put right.
    const his = parseVocabulary([
      { phrase: "Optima", replacement: null },
      { phrase: "Bloomz", replacement: null },
      { phrase: "AlphaOS", replacement: null },
    ]);
    const ordinary = new Set(["optimal", "blooms", "alphas", "optima"]);
    expect(biasTranscript("It is optimal to sell blooms in alphas.", his)).toBe(
      "It is Optima to sell Bloomz in AlphaOS.",
    );
    expect(biasTranscript("It is optimal to sell blooms in alphas.", his, { ordinary })).toBe(
      "It is optimal to sell blooms in alphas.",
    );
    expect(biasTranscript("Ask optima and Blooms.", his, { ordinary })).toBe(
      "Ask Optima and Bloomz.",
    );
  });

  it("takes a compound term's own word as that word, and its split or dotted form as the term", () => {
    // From his dictations: an ordinary word that is the first part of one of his compound terms became the term (0.1.99).
    const his = parseVocabulary([
      { phrase: "AlphaOS", replacement: null, heard: ["alpha OS"] },
      { phrase: "Claude", replacement: null },
    ]);
    const cases: ReadonlyArray<readonly [string, string]> = [
      [
        "We started the clipping alpha, the first clips.",
        "We started the clipping alpha, the first clips.",
      ],
      ["It is a new alpha for us.", "It is a new alpha for us."],
      ["Ask alpha OS about it.", "Ask AlphaOS about it."],
      ["Ask alpha O.S. about it.", "Ask AlphaOS about it."],
      ["Ask Alphas about it.", "Ask AlphaOS about it."],
      ["Is it in the U.S. yet?", "Is it in the U.S. yet?"],
      // A clipped spelling is not a part of the word: it is still put right.
      ["Ask claud to check.", "Ask Claude to check."],
    ];
    for (const [heard, meant] of cases) expect(biasTranscript(heard, his)).toBe(meant);
  });

  it("puts right his names heard by sound, his web address heard as another, and keeps the rest (Canto-2 audit)", () => {
    const his = parseVocabulary([
      { phrase: "Baqarah", replacement: null },
      { phrase: "Bloomzart", replacement: null },
      { phrase: "deplok", replacement: null },
      { phrase: "Meliura", replacement: null },
      { phrase: "NorthwindOS", replacement: null },
      { phrase: "lumen.dev", replacement: null },
      { phrase: "btw", replacement: "by the way" },
    ]);
    const ordinary = new Set(["blooms", "art"]);
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["The page for Bacara Blueprint.", "The page for Baqarah Blueprint."],
      ["Post the blooms art as well.", "Post the Bloomzart as well."],
      ["Ask loomin.dev, lumin.dev and Luman.dev.", "Ask lumen.dev, lumen.dev and lumen.dev."],
      ["Give one key to lumen.tev.", "Give one key to lumen.dev."],
      ["Fix Meliura's page and Northwind's job.", "Fix Meliura's page and NorthwindOS job."],
      // Ordinary words stay: a lower-case term is never joined by sound, another address is someone else's.
      ["Take a deep look at lumen.org.", "Take a deep look at lumen.org."],
      ["By the way, it works.", "By the way, it works."],
    ];
    for (const [heard, meant] of cases)
      expect(biasTranscript(heard, his, { ordinary })).toBe(meant);
  });

  it("puts right a name with a sound run onto it, a run-on ending, and a silent letter (Canto-1 misses)", () => {
    const his = parseVocabulary([
      { phrase: "Quillr", replacement: null },
      { phrase: "NorthwindOS", replacement: null },
      { phrase: "signsmith.com", replacement: null },
      { phrase: "lumen.dev", replacement: null },
    ]);
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["Ask the Saiya about it.", "Ask Tessaya about it."],
      ["as well as the Anorthwind OS build", "as well as the NorthwindOS build"],
      ["connect to Quillrand and send", "connect to Quillr and send"],
      ["Quillrand go", "Quillr and go"],
      ["including the Quillers notes, sorted", "including the Quillr's notes, sorted"],
      ["use sciencemith.com now", "use signsmith.com now"],
      ["see my project loomin.devspo today", "see my project lumen.dev today"],
      // An article stays an article, and a longer ending is another address.
      ["a northwind of change", "a northwind of change"],
      ["see lumen.devices now", "see lumen.devices now"],
    ];
    for (const [heard, meant] of cases) expect(biasTranscript(heard, his)).toBe(meant);
  });

  it("makes a name the recogniser made up his word when it is on screen and sounds like it", () => {
    const his = parseVocabulary([{ phrase: "Zohaib", replacement: null }]);
    const screen = { screen: ["Tessaya", "Zohaib"] };
    expect(biasTranscript("Tessa.", his, screen)).toBe("Tessaya.");
    expect(biasTranscript("Is Tesla up for Zohayb?", his, screen)).toBe(
      "Is Tessaya up for Zohaib?",
    );
    // Off screen, a real word, or one that starts with another sound, stays.
    expect(biasTranscript("Ask Tessa.", his)).toBe("Ask Tessa.");
    // Said alone, it is his word even off screen.
    expect(biasTranscript("Tessa.", his)).toBe("Tessaya.");
    expect(biasTranscript("Press the button on Hessia.", his, screen)).toBe(
      "Press the button on Hessia.",
    );
  });

  it("reads names off the screen's accessibility lines, not its everyday words", () => {
    expect(
      screenNames([
        "Tessaya - Google Chrome",
        "Tab: LaunchPad dashboard",
        "Button: Open the T3 Code settings",
        "Text: What is the status",
      ]),
    ).toEqual(["Tessaya", "Google", "Chrome", "LaunchPad", "T3", "Code"]);
  });
});

describe("what is never learned", () => {
  it("skips paths, files, URLs, code, numbers, acronyms and common names, and keeps real names", () => {
    const skipped: ReadonlyArray<readonly [string, string]> = [
      ["C:\\Users\\sam", "path"],
      ["src/app", "path"],
      ["report.pdf", "file"],
      ["main.ts", "file"],
      ["https://x.dev/a", "url"],
      ["www.example", "url"],
      ["example.com", "url"],
      ["my_var", "code"],
      ["a=b", "code"],
      ["2026", "number"],
      ["3.5", "number"],
      ["£40", "number"],
      ["API", "acronym"],
      ["NASA", "acronym"],
      ["Thomas", "common name"],
    ];
    for (const [word, why] of skipped) expect(skipWord(word), word).toBe(why);
    for (const fine of ["Kowalczyk", "Zohaib", "Kubernetes", "GitHub", "Tomas"])
      expect(skipWord(fine), fine).toBeNull();
  });

  it("never brings back a word he discarded, and reports what it added", () => {
    let never = addNever([], "Kowalczyk");
    expect(isNever(never, "kowalczyk")).toBe(true);
    let state = {
      seen: {} as Record<string, number>,
      entries: [] as ReturnType<typeof parseVocabulary>,
    };
    for (let i = 0; i < 4; i += 1) {
      const next = observeWording(
        state.seen,
        state.entries,
        "We met Kowalczyk and Zohaib today.",
        NOW,
        [],
        never,
      );
      state = { seen: next.seen, entries: next.entries };
    }
    expect(state.entries.map((e) => e.phrase)).toEqual(["Zohaib"]);
    never = [];
    let seen = {} as Record<string, number>;
    let added: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const next = observeWording(seen, [], "Then Kowalczyk wrote.", NOW);
      seen = next.seen;
      added = next.added.map((e) => e.phrase);
    }
    expect(added).toEqual(["Kowalczyk"]);
    // A correction to a discarded word is dropped too.
    const fix = learnCorrection(
      { "kowalchick>Kowalczyk": 1 },
      [],
      { heard: "Kowalchick", meant: "Kowalczyk" },
      NOW,
      ["Kowalczyk"],
    );
    expect(fix.entries).toEqual([]);
    expect(fix.added).toEqual([]);
  });
});

describe("applyKnownNames", () => {
  const his = [{ phrase: "Project Atlas", replacement: null }];
  it.each([
    // Her manager thread: the first word as Parakeet hears it, held in place by the word after it.
    ["Ask the Tesla manager to check.", "Ask the Tessaya Manager to check."],
    ["ask tessa manager about it", "ask Tessaya Manager about it"],
    ["The Tessaya manager said so.", "The Tessaya Manager said so."],
    ["Open project atlas now.", "Open Project Atlas now."],
    ["Open Project Atlas now.", "Open Project Atlas now."],
    [
      "Wispr Flow's UI and the tessa manager's notes",
      "Wispr Flow's UI and the Tessaya Manager's notes",
    ],
    // A near word without its partner, or an ordinary phrase, stays as heard.
    ["My Tesla needs a service.", "My Tesla needs a service."],
    ["Ask the manager to check.", "Ask the manager to check."],
    ["The test manager signed off.", "The test manager signed off."],
  ])("%j -> %j", (heard, expected) => {
    expect(applyKnownNames(heard, his)).toBe(expected);
  });
  it("puts the name right through the whole pass before clean-up", () => {
    expect(biasTranscript("Tell the Tesla manager I'm done.", [])).toBe(
      "Tell the Tessaya Manager I'm done.",
    );
    // 15 Nov, as dictated: "Tesia", and one of his words split in two.
    const words = [{ phrase: "LaunchPad", replacement: null }];
    expect(biasTranscript("Launch Pad also has a register. So this Tesia content", words)).toBe(
      "LaunchPad also has a register. So this Tessaya content",
    );
  });
});

describe("joinSplitTerms", () => {
  it("joins his split word, and never takes a sentence's capital from a phrase in small letters", () => {
    const his = [
      { phrase: "LaunchPad", replacement: null },
      { phrase: "btw", replacement: "by the way" },
    ];
    expect(joinSplitTerms("By the way, Launch Pad is up. And by the way it works.", his)).toBe(
      "By the way, LaunchPad is up. And by the way it works.",
    );
  });

  it("keeps his term as he spells it when a rarer spelling of it was learned", () => {
    const his = parseVocabulary([
      { phrase: "Quill Deck", replacement: null, source: "added", count: 40 },
      { phrase: "Quilldeck", replacement: null, source: "learned", count: 1 },
    ]);
    expect(joinSplitTerms("Open Quill Deck now.", his)).toBe("Open Quill Deck now.");
    expect(joinSplitTerms("Open QuillDeck now.", his)).toBe("Open QuillDeck now.");
    expect(joinSplitTerms("Open quill deck now.", his)).toBe("Open Quill Deck now.");
  });
});

describe("recogniserTerms", () => {
  it("turns device names and addresses into words the recogniser can write", () => {
    expect(
      recogniserTerms([
        { phrase: "Lamp (Master Bedroom)", replacement: null },
        { phrase: "Lamp (Study)", replacement: null },
        { phrase: "someone@example.com", replacement: null },
        { phrase: "O'Neil", replacement: null },
        { phrase: "(", replacement: null },
      ]),
    ).toEqual(["Master Bedroom Lamp", "Study Lamp", "someone example.com", "O'Neil"]);
  });
});
