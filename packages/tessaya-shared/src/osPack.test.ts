import { describe, expect, it } from "vite-plus/test";

import { mannerLine, personaLine, turnPersonaOf } from "./agentPrompt.ts";

import {
  DEFAULT_OS_PACK,
  rosterMoves,
  leadsProject,
  mergePack,
  modelOf,
  packPrompt,
  PACK_PROMPT_CHARS,
  personaFor,
  rosterLine,
} from "./osPack.ts";

describe("the operating-system pack", () => {
  it("lets a user's files win by name, ignores bad names and empty files, and keeps the rest", () => {
    const merged = mergePack({
      executive: "  My way.  ",
      roles: { research: "Mine.", "../evil": "x", legal: "A lawyer.", marketing: "   " },
    });
    expect(merged.executive).toBe("My way.");
    expect(merged.roles["research"]).toBe("Mine.");
    expect(merged.roles["legal"]).toBe("A lawyer.");
    expect(merged.roles["../evil"]).toBeUndefined();
    expect(merged.roles["marketing"]).toBe(DEFAULT_OS_PACK.roles["marketing"]);
    expect(mergePack({}).executive).toBe(DEFAULT_OS_PACK.executive);
  });
  it("reads a persona's `private: yes`, never for the lead", () => {
    const pack = mergePack({
      roles: {
        "alter-ego":
          "---\nname: Sebastian\nprivate: yes\nprivate rooms: One-on-one\nsealed: companion\n---\nAs him.",
        executive: "---\nprivate: yes\nprivate rooms: wherever\n---\nLead.",
      },
    });
    expect(pack.personas.find((p) => p.id === "alter-ego")?.private).toBe(true);
    // how far into his private rooms (rooms.ts); a word it cannot read is left out
    expect(pack.personas.find((p) => p.id === "alter-ego")?.privateRooms).toBe("one-on-one");
    expect(pack.personas.find((p) => p.lead)?.privateRooms).toBeUndefined();
    // a sealed persona (D6) names only the layer that keeps her brief
    expect(pack.personas.find((p) => p.id === "alter-ego")?.sealed).toBe("companion");
    expect(pack.personas.find((p) => p.lead)?.private).toBeUndefined();
  });
  it("carries each persona's body, temperament, eyes and model, and drops what it cannot read", () => {
    const tessaya = DEFAULT_OS_PACK.personas.find((p) => p.lead)!;
    expect(tessaya).toMatchObject({
      character: "selvedge",
      traits: { energy: 0.5, warmth: 0.6, sass: 0.3 },
      guilt: 1,
      brain: { model: "opus", effort: "medium" },
    });
    const pack = mergePack({
      roles: {
        nova: "---\nname: Nova\nwake: Nova\nvoice: eve\ncharacter: purl\neyes: curious\ntraits: energy 0.9, warmth 2, play x, sass .25\nguilt: 7\n---\nbrief",
      },
    });
    const nova = pack.personas.find((p) => p.id === "nova")!;
    expect(nova).toMatchObject({
      character: "purl",
      eyes: "curious",
      traits: { energy: 0.9, sass: 0.25 },
    });
    expect(nova.traits).not.toHaveProperty("warmth");
    expect(nova.guilt).toBeUndefined();
    expect(nova.brain).toEqual({ model: "sonnet", effort: "medium" });
  });

  it("frames the planning turn and stays within its cap", () => {
    expect(packPrompt(DEFAULT_OS_PACK)).toContain("job brief");
    expect(packPrompt(mergePack({ executive: "x".repeat(20_000) })).length).toBe(PACK_PROMPT_CHARS);
  });
  it("keeps the front-matter out of the briefs the planner reads", () => {
    expect(packPrompt(DEFAULT_OS_PACK)).not.toContain("voice:");
    expect(DEFAULT_OS_PACK.roles["research"]).toMatch(/^Persona:/);
  });
});

describe("the roster", () => {
  const who = (pack = DEFAULT_OS_PACK, wake: string | null = null, text = "what time is it") => {
    const p = personaFor(pack.personas, { wake, text });
    return `${p.name}/${p.voice}`;
  };
  it("tells each persona who the others are and what they do, in one line, leaving out a private one (PRESENCE)", () => {
    expect(rosterLine(DEFAULT_OS_PACK.personas, "companion")).toBe(
      "Tessaya leads and hands out the work; Alfred handles life, home and admin: his calendar, errands, bookings, bills and paperwork; Onyx handles sessions, builds, releases, deploys and servers; Sebastian handles writing as him: his posts, replies and messages in his voice; said of them: she for Tessaya; he for Alfred, Onyx and Sebastian",
    );
    // Each soul's own pronouns (Director 21 Nov), from its file; a file without them says none.
    expect(DEFAULT_OS_PACK.personas.map((p) => `${p.name} ${p.pronouns}`)).toEqual(
      expect.arrayContaining(["Freya she/her", "Alfred he/him", "Onyx he/him"]),
    );
    expect(rosterLine(DEFAULT_OS_PACK.personas, "executive")).not.toContain("Tessaya");
    const hidden = DEFAULT_OS_PACK.personas.map((p) =>
      p.id === "alter-ego" ? { ...p, private: true } : p,
    );
    expect(rosterLine(hidden, "companion")).not.toContain("Sebastian");
  });
  it("answers a wake word with that persona's name and voice", () => {
    expect(who(DEFAULT_OS_PACK, "Freya")).toBe("Freya/azelma");
    expect(who(DEFAULT_OS_PACK, "alfred")).toBe("Alfred/peter_yearsley");
    expect(who(DEFAULT_OS_PACK, "Tessaya")).toBe("Tessaya/eve");
  });
  it("falls back to the lead for an unknown wake word, a hotkey or a typed ask", () => {
    expect(who(DEFAULT_OS_PACK, "Nova")).toBe("Tessaya/eve");
    expect(who(DEFAULT_OS_PACK, null)).toBe("Tessaya/eve");
    // Sebastian has no wake word yet, so his word wakes the lead; his name in the sentence reaches him.
    expect(who(DEFAULT_OS_PACK, "Sebastian")).toBe("Tessaya/eve");
    expect(who(DEFAULT_OS_PACK, null, "Sebastian, compare these two")).toBe("Sebastian/michael");
  });
  it("lets his file override the default field by field, and add a face of his own", () => {
    const pack = mergePack({
      roles: {
        companion: "---\nvoice: anna\n---\nMy companion.",
        legal: "---\nname: Lex\nwake: Nova\nvoice: paul\nrole: contracts\n---\nA lawyer.",
      },
    });
    expect(who(pack, "Freya")).toBe("Freya/anna");
    expect(pack.roles["companion"]).toBe("My companion.");
    expect(who(pack, "Nova")).toBe("Lex/paul");
    // A file with no front-matter keeps the default face.
    expect(who(mergePack({ roles: { butler: "Mine." } }), "Alfred")).toBe("Alfred/peter_yearsley");
  });
  it("reads each persona's team and the projects it leads, telling apart two projects with one title", () => {
    const pack = mergePack({
      executive: "---\nwalled: shop, tax\n---\n",
      roles: { butler: "---\nprojects: shop, site\nleads: Site, shop@studio\n---\n" },
    });
    const alfred = pack.personas.find((p) => p.name === "Alfred")!;
    expect(pack.walled).toEqual(["shop", "tax"]);
    expect(alfred.projects).toEqual(["shop", "site"]);
    const at = (title: string, computer: string | null) => ({ title, computer });
    const known = [at("site", "laptop"), at("shop", "studio"), at("shop", "laptop")];
    expect(leadsProject(alfred, at("site", "laptop"), known)).toBe(true);
    // Unqualified, a title matches only when one known project has it.
    expect(leadsProject(alfred, at("site", null), known)).toBe(true);
    expect(leadsProject(alfred, at("site", null), [...known, at("site", "studio")])).toBe(false);
    expect(leadsProject(alfred, at("shop", "studio"), known)).toBe(true);
    expect(leadsProject(alfred, at("shop", "laptop"), known)).toBe(false);
    expect(leadsProject(alfred, at("shop", null), known)).toBe(false);
    expect(leadsProject(alfred, at("tax", "laptop"), known)).toBe(false);
    expect(leadsProject(pack.personas[0]!, at("tax", null), [])).toBe(true);
  });

  it("runs each persona on the model and effort its file names: the lead on Opus, Sebastian on Opus, other specialists on Sonnet", () => {
    const opus = { model: "opus", effort: "medium" };
    const sonnet = { model: "sonnet", effort: "medium" };
    expect(modelOf(DEFAULT_OS_PACK, "executive")).toEqual(opus);
    // Writing as him: Opus sounded more like him than Sonnet in the owner-voice bench.
    expect(modelOf(DEFAULT_OS_PACK, "alter-ego")).toMatchObject(opus);
    // On an API key he drafts on Sonnet; the lead names no `api model:`, so stays on Opus there.
    expect(modelOf(DEFAULT_OS_PACK, "alter-ego", "apiKey")).toEqual(sonnet);
    expect(modelOf(DEFAULT_OS_PACK, "executive", "apiKey")).toEqual(opus);
    // His file wins: Opus on the key too, any time he says so.
    const his = mergePack({ roles: { "alter-ego": "---\napi model: opus\n---\n" } });
    expect(modelOf(his, "alter-ego", "apiKey")).toEqual(opus);
    expect(modelOf(DEFAULT_OS_PACK, "companion")).toEqual(sonnet);
    // A role with no face of its own is still a specialist.
    expect(modelOf(DEFAULT_OS_PACK, "marketing")).toEqual(sonnet);
    const pack = mergePack({
      executive: "---\neffort: high\n---\n",
      roles: {
        research: "---\nmodel: haiku\neffort: low\n---\nMine.",
        legal: "A lawyer.",
        operations: "---\nmodel: rm -rf /\neffort: brutal\n---\nMine.",
      },
    });
    expect(modelOf(pack, "executive")).toEqual({ model: "opus", effort: "high" });
    expect(modelOf(pack, "research")).toEqual({ model: "haiku", effort: "low" });
    expect(modelOf(pack, "legal")).toEqual(sonnet);
    expect(modelOf(pack, "operations")).toEqual(sonnet);
    expect(modelOf(pack, "nobody")).toEqual(sonnet);
  });

  it("moves each old default face's records by name, and leaves a face his own file names where it is", () => {
    const moves = (roles: Record<string, string>) => {
      const m = rosterMoves(roles);
      return { ids: Object.fromEntries(m.ids), files: Object.fromEntries(m.files) };
    };
    expect(moves({})).toEqual({
      ids: { engineering: "butler", operations: "companion", research: "alter-ego" },
      files: {},
    });
    // His nameless edits to Alfred's file go with Alfred; his own Alfred on engineering stays his.
    expect(moves({ engineering: "---\nvoice: anna\n---\nMine." }).files).toEqual({
      engineering: "butler",
    });
    const his = { engineering: "---\nname: Alfred\n---\nMine." };
    expect(moves(his).ids).toEqual({ operations: "companion", research: "alter-ego" });
    // ...and it merges over Alfred's default, not Onyx's, and Alfred's default stem is gone.
    const pack = mergePack({ roles: his });
    expect(pack.personas.find((p) => p.id === "engineering")).toMatchObject({
      name: "Alfred",
      voice: "peter_yearsley",
    });
    expect(pack.personas.filter((p) => p.name === "Alfred")).toHaveLength(1);
    expect(pack.roles["butler"]).toBeUndefined();
    // A face he renamed on an old stem was never the default's, so nothing moves from it.
    expect(moves({ operations: "---\nname: Juno\n---\nx" }).ids.operations).toBeUndefined();
  });
});

describe("each soul answers in its own manner (REQ-04-009)", () => {
  it("says who answers with its self and its dials as a manner, and the lead for an unknown id", () => {
    const alfred = turnPersonaOf(DEFAULT_OS_PACK.personas, "butler", null)!;
    expect(alfred.lead).toBe("Tessaya");
    expect(personaLine(alfred)).toContain("You are his butler.");
    expect(personaLine(alfred)).toContain("formal and precise");
    expect(mannerLine({ warmth: 0.35 })).toContain("reliability");
    expect(mannerLine({ formal: 0.2, warmth: 0.9 })).toContain("close friend");
    expect(turnPersonaOf(DEFAULT_OS_PACK.personas, "nobody", null)?.name).toBe("Tessaya");
  });
});
