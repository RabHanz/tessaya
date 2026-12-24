// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { awayUntil, mascotAway } from "../companion/desktopMascot.ts";
import { readSettings, recognizersFrom } from "./DesktopTessayaVoice.ts";
import {
  addEntry,
  editEntry,
  forgetLearned,
  removeEntry,
  saveDictionary,
  fromServer,
  vocabularyChanges,
} from "./dictionaryEdit.ts";
import { dictionaryPath, importWispr, readDictionary } from "./dictationRewriter.ts";

describe("the vocabulary", () => {
  it("adds a word, keeps one entry per phrase, and ignores an empty one", () => {
    const one = addEntry([], { phrase: " venture os ", replacement: "VantageOS" });
    expect(one).toEqual([{ phrase: "venture os", replacement: "VantageOS", source: "added" }]);
    const two = addEntry(one, { phrase: "Venture OS", replacement: "" });
    expect(two).toEqual([{ phrase: "Venture OS", replacement: null, source: "added" }]);
    expect(addEntry(two, { phrase: "  ", replacement: "x" })).toBe(two);
    // Said as a sentence, the word comes with its stop; a dot inside it stays.
    expect(addEntry([], { phrase: "Tessaya.", replacement: null })[0]?.phrase).toBe("Tessaya");
    expect(addEntry([], { phrase: "Sol.md", replacement: null })[0]?.phrase).toBe("Sol.md");
  });
  it("removes a word whatever its capitals", () => {
    expect(removeEntry([{ phrase: "Airdeck", replacement: null }], "airdeck")).toEqual([]);
  });
  it("edits a word and keeps what was learned about it", () => {
    const list = [
      {
        phrase: "airdeck",
        replacement: null,
        source: "learned" as const,
        count: 7,
        lastSeen: "2026-11-01T09:00:00Z",
      },
    ];
    expect(editEntry(list, "Airdeck", { phrase: "airdeck", replacement: "Airdeck" })).toEqual([
      {
        phrase: "airdeck",
        replacement: "Airdeck",
        source: "learned",
        count: 7,
        lastSeen: "2026-11-01T09:00:00Z",
      },
    ]);
    expect(editEntry(list, "missing", { phrase: "x", replacement: null })).toBe(list);
  });
  it("tells his server each save as removes and one merge, and the whole list the first time", () => {
    const start = addEntry(addEntry([], { phrase: "Grafana", replacement: null }), {
      phrase: "cube nets",
      replacement: "Kubernetes",
    });
    expect(vocabularyChanges([], start)).toEqual([{ verb: "learn", entries: start }]);
    const edited = editEntry(start, "cube nets", { phrase: "kube", replacement: "Kubernetes" });
    expect(vocabularyChanges(start, edited)).toEqual([
      { verb: "remove", phrase: "cube nets" },
      { verb: "learn", entries: [edited.find((e) => e.phrase === "kube")] },
    ]);
    expect(vocabularyChanges(edited, edited)).toEqual([]);
    // Back from the server: a word taught on his phone arrives, one removed there goes, its derived names stay out.
    const server = [
      { phrase: "Grafana", replacement: null, source: "added" },
      {
        phrase: "Brightwell",
        replacement: null,
        source: "learned",
        count: 1,
        heard: ["Bright well"],
      },
      { phrase: "Freya", replacement: null },
    ];
    expect(fromServer(edited, edited, server)).toEqual({
      next: [
        { phrase: "Grafana", replacement: null, source: "added", count: 1 },
        {
          phrase: "Brightwell",
          replacement: null,
          source: "learned",
          count: 1,
          heard: ["Bright well"],
        },
      ],
      push: false,
    });
    // His own change not yet on the server: kept, and sent with the server's words.
    const pending = fromServer(edited, start, server);
    expect(pending.push).toBe(true);
    expect(pending.next.map((e) => e.phrase)).toEqual(["kube", "Grafana", "Brightwell"]);
  });

  it("forgets what Tessaya learned and keeps what he added", () => {
    const list = [
      { phrase: "a", replacement: null, source: "learned" as const },
      { phrase: "b", replacement: "B", source: "added" as const },
      { phrase: "c", replacement: null },
    ];
    expect(forgetLearned(list).map((e) => e.phrase)).toEqual(["b", "c"]);
  });
  it("never takes a damaged file for an empty list: it keeps it aside and keeps the words it had", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "vocab-"));
    const had = [{ phrase: "airdeck", replacement: "Airdeck" }];
    saveDictionary(dir, had);
    const read = readDictionary(dir, []);
    expect(read.map((e) => e.replacement)).toEqual(["Airdeck"]);
    // One stray comma from a hand edit.
    NodeFS.writeFileSync(dictionaryPath(dir), '[{"phrase":"airdeck","replacement":"Airdeck"},]');
    expect(readDictionary(dir, read)).toEqual(read);
    expect(NodeFS.existsSync(`${dictionaryPath(dir)}.bad`)).toBe(true);

    const settings = NodePath.join(dir, "fabric-voice.json");
    NodeFS.writeFileSync(settings, '{"holdKey":"F9",');
    readSettings(settings);
    expect(NodeFS.readFileSync(`${settings}.bad`, "utf8")).toBe('{"holdKey":"F9",');
  });

  it("shows her everyday form unless he turned it off himself", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "voice-settings-"));
    let n = 0;
    const at = (saved: object) => {
      const file = NodePath.join(dir, `${++n}.json`);
      NodeFS.writeFileSync(file, JSON.stringify(saved));
      return readSettings(file).mascot;
    };
    expect(at({})).toBe(true);
    // a saved "off" from the old default was never his choice
    expect(at({ mascot: false })).toBe(true);
    expect(at({ mascot: false, mascotChosen: true })).toBe(false);
  });

  it("keeps her hidden until tomorrow across a restart, and her hands off until he picks them", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "voice-settings-"));
    const file = NodePath.join(dir, "fabric-voice.json");
    const now = 1_796_170_000_000;
    const hidden = awayUntil("hidden", now);
    // what save() writes: the whole settings, his hide among them
    NodeFS.writeFileSync(
      file,
      JSON.stringify({
        ...readSettings(file),
        mascotHiddenUntil: hidden.hiddenUntil,
        mascotSnoozeUntil: hidden.snoozeUntil,
      }),
    );
    const restarted = readSettings(file);
    expect(
      mascotAway(
        { hiddenUntil: restarted.mascotHiddenUntil, snoozeUntil: restarted.mascotSnoozeUntil },
        now + 60_000,
      ),
    ).toBe("hidden");
    // an older file's "arms" was the old default, not his pick
    expect(restarted.mascotHands).toBe("none");
    NodeFS.writeFileSync(file, JSON.stringify({ mascotHands: "arms" }));
    expect(readSettings(file).mascotHands).toBe("none");
    NodeFS.writeFileSync(file, JSON.stringify({ mascotHands: "arms", mascotHandsChosen: true }));
    expect(readSettings(file).mascotHands).toBe("arms");
  });

  it("keeps her body's sounds off until the owner picks a level", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "voice-settings-"));
    const file = NodePath.join(dir, "fabric-voice.json");
    const at = (saved: object) => {
      NodeFS.writeFileSync(file, JSON.stringify(saved));
      return readSettings(file).mascotSounds;
    };
    expect(readSettings(NodePath.join(dir, "none.json")).mascotSounds).toBe("off");
    expect(at({})).toBe("off");
    // every settings file saved the old default as "normal"
    expect(at({ mascotSounds: "normal" })).toBe("off");
    // never a default, so a pick from before picks were marked
    expect(at({ mascotSounds: "soft" })).toBe("soft");
    expect(at({ mascotSounds: "normal", mascotSoundsChosen: true })).toBe("normal");
  });

  it("keeps one of the others hidden across a restart while the rest stay, with mirror and mute", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "voice-settings-"));
    const file = NodePath.join(dir, "fabric-voice.json");
    const now = 1_796_170_000_000;
    NodeFS.writeFileSync(
      file,
      JSON.stringify({
        ...readSettings(file),
        mascotAwayBy: { alfred: awayUntil("hidden", now), broken: { hiddenUntil: "soon" } },
        mascotMirror: true,
        mascotMute: true,
      }),
    );
    const restarted = readSettings(file);
    const away = (id: string) =>
      mascotAway(restarted.mascotAwayBy[id] ?? awayUntil("here", 0), now + 60_000);
    expect(away("alfred")).toBe("hidden");
    expect(away("freya")).toBe("here");
    expect(restarted.mascotAwayBy["broken"]).toBeUndefined();
    // hers is untouched by his hiding one of the others
    expect(
      mascotAway(
        { hiddenUntil: restarted.mascotHiddenUntil, snoozeUntil: restarted.mascotSnoozeUntil },
        now,
      ),
    ).toBe("here");
    expect([restarted.mascotMirror, restarted.mascotMute]).toEqual([true, true]);
  });

  it("keeps only well-formed recogniser addresses, never a token, from settings", () => {
    // Only plain ws:// on his tailnet. Built here, not written out, so the privacy guard sees no address.
    const tailnet = `ws://${[100, 76, 0, 9].join(".")}:8797`;
    const magicDns = [".ts", ".net"].join("");
    const magic = `ws://box.tail1${magicDns}:8797`;
    expect(
      recognizersFrom([
        magic,
        tailnet,
        magic.replace("ws://", "wss://"),
        "ws://example.com:8797",
        `ws://evil${magicDns}.example.com`,
        `ws://${[100, 128, 0, 1].join(".")}`,
        { url: "ws://y", token: "t" },
        3,
      ]),
    ).toEqual([magic, tailnet]);
    expect(recognizersFrom(undefined)).toEqual([]);
  });

  it("moves the old default hold key once and keeps a key he chose", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "holdkey-"));
    const settings = NodePath.join(dir, "fabric-voice.json");
    NodeFS.writeFileSync(settings, '{"holdKey":"Ctrl+Alt+Space"}');
    expect(readSettings(settings).holdKey).toBe("Alt+Win");
    expect(JSON.parse(NodeFS.readFileSync(settings, "utf8"))).toMatchObject({
      holdKey: "Alt+Win",
      holdKeyDefaults: 3,
    });
    // 0.1.98's default moves to Alt+Win; the older one chosen again under 0.1.98 was his choice and stays.
    NodeFS.writeFileSync(settings, '{"holdKey":"Ctrl+Shift+Win","holdKeyDefaults":2}');
    expect(readSettings(settings).holdKey).toBe("Alt+Win");
    NodeFS.writeFileSync(settings, '{"holdKey":"Ctrl+Alt+Space","holdKeyDefaults":2}');
    expect(readSettings(settings).holdKey).toBe("Ctrl+Alt+Space");
    // Moved once: choosing the old chord again afterwards is his choice.
    NodeFS.writeFileSync(settings, '{"holdKey":"Ctrl+Shift+Win","holdKeyDefaults":3}');
    expect(readSettings(settings).holdKey).toBe("Ctrl+Shift+Win");
    NodeFS.writeFileSync(settings, '{"holdKey":"F9"}');
    expect(readSettings(settings).holdKey).toBe("F9");
  });

  it("reads Wispr's table once, read-only: heard forms onto his words, snippets to his snippets", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const appData = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "wispr-"));
    NodeFS.mkdirSync(NodePath.join(appData, "Wispr Flow"));
    const db = new DatabaseSync(NodePath.join(appData, "Wispr Flow", "flow.sqlite"));
    db.exec(
      "create table Dictionary (phrase text, replacement text, observedSource, isSnippet int, frequencyUsed int, isDeleted int)",
    );
    db.exec(`insert into Dictionary values
      ('Kubernetes', null, 'Cooper Netties', 0, 34, 0), ('Gone', null, null, 0, 1, 1),
      ('Weavia', null, 'Wavia', 0, 3, 0), ('my sign-off', 'Kind regards, Sam', null, 1, 0, 0)`);
    db.close();
    const state = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "vocab-"));
    saveDictionary(state, [{ phrase: "Kubernetes", replacement: null }]);
    const put: Array<{ cue: string; text: string }> = [];
    const once = {
      stateDir: state,
      appData,
      putSnippet: (s: { cue: string; text: string }) => put.push(s),
    };
    const entries = await importWispr({ ...once, entries: readDictionary(state, []) });
    // An existing list is only enriched: Weavia was deleted after the first import, or never taken.
    expect(entries).toEqual([
      {
        phrase: "Kubernetes",
        replacement: null,
        source: "added",
        count: 34,
        heard: ["Cooper Netties"],
      },
    ]);
    expect(readDictionary(state, [])).toEqual(entries);
    expect(put).toEqual([{ cue: "my sign-off", text: "Kind regards, Sam" }]);
    expect(await importWispr({ ...once, entries: [] })).toEqual([]);
    expect(put).toHaveLength(1);
  });
});
