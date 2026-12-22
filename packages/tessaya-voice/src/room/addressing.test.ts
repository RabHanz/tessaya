import { describe, expect, it } from "vite-plus/test";

import {
  askedFor,
  calledName,
  heldBack,
  invitesReply,
  isBackchannel,
  isDismissal,
  isOwnVoice,
  isUnfinished,
  looksComplete,
} from "./addressing.ts";

const NAMES = ["Tessaya", "Freya", "Alfred", "Sebastian"];

describe("whether he was talking to her", () => {
  it("hears her name the way the R1 wrote it on 12 Nov, and nothing in what was not for her", () => {
    const heard = (t: string) => calledName(t, NAMES);
    expect(heard("Seya, can you hear me?")).toBe("Tessaya");
    expect(heard("Casea, can you hear me?")).toBe("Tessaya");
    expect(heard("Say yeah.")).toBe("Tessaya");
    expect(heard("You say ya?")).toBe("Tessaya");
    expect(heard("Tessaya, turn off the lamp.")).toBe("Tessaya");
    expect(heard("Alfred, what broke?")).toBe("Alfred");
    expect(heard("Can I speak to Alfred?")).toBe("Alfred");
    expect(heard("Freya can you remind me at six")).toBe("Freya");
    // How the R1 heard his "Tessaya" on 13 Nov, each of which went unanswered.
    expect(heard("Casey.")).toBe("Tessaya");
    expect(heard("Casey, turn it off.")).toBe("Tessaya");
    expect(heard("Teseya, look for the last five minutes.")).toBe("Tessaya");
    expect(heard("To say uh")).toBe("Tessaya");
    expect(heard("To say uh, can you hear me?")).toBe("Tessaya");
    expect(heard("Can you switch back to Teseah?")).toBe("Tessaya");
    expect(heard("Tessaya, switch to Alfred.")).toBe("Alfred");
    expect(calledName("Tessaya, let me talk to Nova", [...NAMES, "Nova"])).toBe("Nova");
    for (const t of [
      "Did you hear me?",
      "This is a test of Tessa dictation.",
      "Testing without selecting an input box.",
      "I mean turn it back off.",
      "Tessa said she would call me later.",
      "Casey said she would call me later.",
      "I was going to say yeah",
      // 20 Nov, 07:29: talking to Freya, "Tessel" heard as "Tesla" switched him to Tessaya.
      "Can you also decrease your screen brightness on the Tesla?",
      "Can you also decrease your screen brightness on the Tessel?",
      "Tell me something about Alfred.",
    ])
      expect(heard(t)).toBeNull();
    // A call at the end still is one.
    expect(heard("Thanks, Freya.")).toBe("Freya");
    expect(heard("What do you think Alfred?")).toBe("Alfred");
    // Her name as its own sentence, or opening one, in the middle of what was said (13 Dec).
    expect(
      heard("What have you been doing? It's Freya I want. Freya. Can you turn on the lamp?"),
    ).toBe("Freya");
    expect(heard("Tell me again. Alfred, can you check the door?")).toBe("Alfred");
    expect(heard("I spoke to Freya. She said yes.")).toBeNull();
    expect(heard("Is it done? Freya is busy, I think.")).toBeNull();
  });

  it("hears which persona he asked for, as the Tessel misheard his four tries for Tessaya (15 Nov)", () => {
    const names = [...NAMES, "Onyx"];
    for (const [heard, fixed] of [
      ["Get me to say a little bit.", "Get me Tessaya little bit."],
      ["I said get me to say a", "I said get me Tessaya"],
      ["Let's talk to T.", "Let's talk to Tessaya."],
      ["I said get me to say.", "I said get me Tessaya."],
      ["I said get me Teseya.", "I said get me Tessaya."],
    ] as const) {
      expect(calledName(heard, names)).toBe("Tessaya");
      expect(askedFor(heard, names)?.text).toBe(fixed);
    }
    expect(calledName("Get me Sebastian.", names)).toBe("Sebastian");
    expect(calledName("Switch me over to Fraya.", names)).toBe("Freya");
    expect(calledName("Can you put me through to Onix?", names)).toBe("Onyx");
    expect(calledName("Give me Nova.", [...names, "Nova"])).toBe("Nova");
    // His "pass to Alfred, please" on Tumble (17 Nov, 08:54-08:58): three tries, no switch.
    expect(calledName("Pasta Alfred, please.", names)).toBe("Alfred");
    expect(calledName("Pass to Alfred, please.", names)).toBe("Alfred");
    expect(calledName("Pass it over to Freya.", names)).toBe("Freya");
    // The same resolver as the shared correction, so the room and the server agree on a near spelling.
    expect(askedFor("Switch me back to Alfie.", names)?.text).toBe("Switch me back to Alfred.");
    for (const t of [
      "Get me a coffee.",
      "Give me the time.",
      "Talk to me.",
      "Can you get me to the station?",
      "Switch to the lamp.",
      "Okay then.",
      "Hey you.",
      "Speak to Tim.",
      "Pass the salt.",
      "Pasta for dinner.",
    ])
      expect(askedFor(t, [...names, "Maya"])).toBeNull();
  });

  it("knows when he has sent her away", () => {
    expect(isDismissal("No, dismissed.")).toBe(true);
    expect(isDismissal("Okay, that will be all discussed.")).toBe(true);
    // 15 Nov, 09:11: she answered it and stayed awake.
    expect(isDismissal("Nothing, that would be all.")).toBe(true);
    expect(isDismissal("That'd be all, thanks.")).toBe(true);
    expect(isDismissal("Turn off the lamp.")).toBe(false);
  });

  it("tells a bare 'yeah' from a request, and a reply that waits for his answer from one that does not", () => {
    for (const t of ["Yes.", "Okay.", "Yeah.", " yeah ", "Mm.", "Uh huh."])
      expect(isBackchannel(t)).toBe(true);
    for (const t of ["Movie going here.", "Yes, turn it off.", "Okay, what time is it?"])
      expect(isBackchannel(t)).toBe(false);
    expect(invitesReply("Shall I turn it off?")).toBe(true);
    expect(invitesReply("It isn't linked to this server. You'd need to link it first.")).toBe(true);
    expect(invitesReply("Sorry, I missed that one. Could you say it again?")).toBe(true);
    expect(invitesReply("It's twenty-three minutes past seven.")).toBe(false);
    expect(invitesReply("Good evening.")).toBe(false);
  });

  it("knows her own words coming back through the R1's mic (00:38 to 00:42, 13 Nov), and his", () => {
    // What she said, then what the R1 heard while it played.
    const echoes: Array<[string, string]> = [
      ["Twenty to one.", "twenty to one."],
      [
        "Twenty to one, in the morning. I said that because it's late.",
        "Twenty to one in the morning.",
      ],
      ['I couldn\'t find anything called "scrap" in the house.', "I couldn't find anything."],
      ['Sorry, I searched again and there\'s still nothing called "scrap".', "I searched again."],
      ["I didn't catch that clearly. Could you say the room?", "I didn't catch that clearly."],
      ["No need to apologise. Just tell me the room.", "No need to apologize."],
      ["There's no office stand in the house.", "office stand in the house."],
      ["No, there's nothing called an office stand.", "No, there's nothing called an o"],
      ["Got it, I won't touch anything for that.", "Got it. I won't"],
      ["Okay, I'm listening.", "Okay, I'm listening."],
      ["Hello to you. It's just gone twenty to one.", "Hello to you."],
    ];
    for (const [her, heard] of echoes) expect(isOwnVoice(heard, [her])).toBe(true);
    // Her first clause goes out as its own line: an echo across it and the rest is still hers.
    expect(
      isOwnVoice("It's seven forty here and the sun is up", [
        "It's seven forty here,",
        "and the sun is up.",
      ]),
    ).toBe(true);
    // His own words while she spoke or just after.
    for (const [her, heard] of [
      ["Yes, I can hear you.", "What time is it?"],
      ["Twenty to one.", "What did you say?"],
      ["Okay, I'm listening.", "Turn on the office fan."],
      ["I couldn't find anything called scrap.", "Uh can you turn on the lamp?"],
    ] as const)
      expect(isOwnVoice(heard, [her])).toBe(false);
  });
});

describe("his sentence left unfinished, and what a log keeps", () => {
  it("knows a line he paused in (13 Nov) from a finished one", () => {
    for (const t of [
      "Is it possible to",
      "So each one needs to",
      "Pages because",
      "My TikTok shop etcetera and much much more. Like the",
      "Can you turn on the.",
      "And how much would you say you have acquainted yourself about",
      "I think you should",
    ])
      expect(isUnfinished(t), t).toBe(true);
    for (const t of [
      "Turn it off now.",
      "Turn it on",
      "What time is it?",
      "Thank you",
      "I don't want that",
      "Is it possible to?",
      // A modal after its subject, with his full stop, ends the clause (18 Nov, 00:16: she waited 2 s for more).
      "feeling and behaving and any tools that might not be working as they should.",
      "Yeah, do that if you can.",
    ])
      expect(isUnfinished(t), t).toBe(false);
  });

  it("reads a whole question or request with or without its full stop, for an early start", () => {
    for (const t of [
      "What time is it",
      "Turn on the office fan",
      "Is the desk lamp on?",
      "Okay, thanks.",
    ])
      expect(looksComplete(t), t).toBe(true);
    for (const t of ["Is it possible to", "Turn on the", "So each one", "Okay", ""])
      expect(looksComplete(t), t).toBe(false);
  });

  it("logs a line that was not for her by length and hash, never its words", () => {
    expect(heldBack("For example, why is it all shared context")).toMatch(
      /^8 words, #[0-9a-f]{8}$/,
    );
    expect(heldBack("one")).toMatch(/^1 word, #/);
    expect(heldBack("a b")).not.toBe(heldBack("a c"));
  });
});
