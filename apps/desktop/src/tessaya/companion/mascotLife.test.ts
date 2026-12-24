// @effect-diagnostics nodeBuiltinImport:off
import type * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";

interface FakeWindow {
  readonly bounds: { readonly x: number; readonly y: number };
  readonly shown: boolean;
  readonly calls: Array<string>;
}
const fake = vi.hoisted(() => ({
  windows: [] as Array<FakeWindow>,
  cursor: { x: 300, y: 300 },
  idle: 10,
}));

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  const display = {
    id: 1,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 0, width: 1920, height: 1032 },
    scaleFactor: 1,
  };
  class BrowserWindow extends EventEmitter {
    bounds = { x: 0, y: 0, width: 0, height: 0 };
    shown = false;
    gone = false;
    calls: string[] = [];
    webContents = Object.assign(new EventEmitter(), {
      send: () => undefined,
      executeJavaScript: (code: string) => {
        this.calls.push(code);
        return Promise.resolve(null);
      },
    });
    constructor(options: Partial<BrowserWindow["bounds"]>) {
      super();
      this.setBounds(options);
      fake.windows.push(this);
    }
    loadURL = () => Promise.resolve();
    getBounds = () => this.bounds;
    setBounds = (b: Partial<typeof this.bounds>) => {
      const { x, y, width, height } = { ...this.bounds, ...b };
      this.bounds = { x, y, width, height };
    };
    isDestroyed = () => this.gone;
    isVisible = () => this.shown;
    showInactive = () => void (this.shown = true);
    hide = () => void (this.shown = false);
    destroy = () => {
      this.gone = true;
      this.shown = false;
      this.emit("closed");
    };
    setIgnoreMouseEvents = () => undefined;
    setAlwaysOnTop = () => undefined;
    setContentProtection = () => undefined;
  }
  return {
    BrowserWindow,
    ipcMain: new EventEmitter(),
    powerMonitor: { getSystemIdleTime: () => fake.idle },
    screen: Object.assign(new EventEmitter(), {
      getAllDisplays: () => [display],
      getPrimaryDisplay: () => display,
      getDisplayMatching: () => display,
      getCursorScreenPoint: () => fake.cursor,
    }),
  };
});
vi.mock("../captureProtection.ts", () => ({ protectFromCapture: () => undefined }));
vi.mock("../lastAppWindow.ts", () => ({ markCompanionWindow: () => undefined }));
vi.mock("./everyDesktop.ts", () => ({
  characterPlace: () => "follow",
  knownDesktops: () => 1,
  placeCharacter: () => Promise.resolve(),
  refreshDesktops: () => Promise.resolve(),
}));

import { WISH_ACTS } from "@t3tools/tessaya-shared/companion";
import * as Electron from "electron";
import { createDesktopMascot, type MascotOptions } from "./desktopMascot.ts";

const HOUR = 60 * 60_000;
/** The pretend clock starts here for every test. */
const NOW = 1_800_000_000_000;
const OPTIONS: MascotOptions = {
  on: true,
  motion: "calm",
  persona: { persona: "tessaya" },
  size: "medium",
  reduced: false,
  screens: "one",
  character: "persona",
  hands: "none",
  sounds: "off",
  bed: "off",
  hiddenUntil: 0,
  snoozeUntil: 0,
};

/** Her on the desk, standing still, with the calls her page got since the last look. */
const onDesk = async (more: Partial<MascotOptions> = {}) => {
  vi.useFakeTimers({ now: NOW });
  fake.windows.length = 0;
  fake.idle = 10;
  for (const e of [Electron.ipcMain, Electron.screen])
    (e as unknown as NodeEvents.EventEmitter).removeAllListeners();
  const mascot = createDesktopMascot({
    companionDir: "/companion",
    stateDir: NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "mascot-")),
    openSettings: () => undefined,
    away: () => undefined,
  });
  mascot.setOptions({ ...OPTIONS, ...more });
  const win = fake.windows[0]!;
  const settle = () => vi.advanceTimersByTimeAsync(1_000);
  await settle();
  const heard = async () => {
    await vi.advanceTimersByTimeAsync(0);
    return win.calls.splice(0);
  };
  await heard();
  return { mascot, win, settle, heard };
};

/** Her 3D body standing where her cartoon was. */
const withBody = async () => {
  const desk = await onDesk();
  desk.mascot.layerBody({ url: "https://body.test/", session: {} as Electron.Session });
  await desk.settle();
  return { ...desk, body: fake.windows[1]! };
};

afterEach(() => {
  vi.useRealTimers();
});

const cues = (calls: ReadonlyArray<string>) =>
  calls.flatMap((c) => {
    const found = /^window\.mascot\.cue\((.*)\)$/.exec(c);
    return found === null ? [] : [JSON.parse(found[1]!) as { expression: string }];
  });

describe("her face on the desk", () => {
  it("speaks with the mood she is in, and a new mood shows mid-sentence", async () => {
    const { mascot, heard } = await onDesk();
    mascot.mood("sad", 0.8);
    mascot.turn("speaking");
    expect(cues(await heard()).map((c) => c.expression)).toEqual(["sad", "sad"]);
    mascot.mood("happy", 0.8);
    expect(cues(await heard()).map((c) => c.expression)).toEqual(["happy"]);
  });

  it("keeps a mood that comes while she is moving until she stands again", async () => {
    const { mascot, heard, settle } = await onDesk();
    expect(mascot.act("walk")).toBe(true);
    mascot.mood("sad", 0.8);
    expect(cues(await heard())).toEqual([]);
    await settle();
    await settle();
    expect(cues(await heard()).map((c) => c.expression)).toEqual(["sad"]);
  });
});

describe("her own small wishes on the desk", () => {
  it("plays each of them about the side the owner is on", async () => {
    for (const act of WISH_ACTS) {
      const { mascot, heard } = await onDesk();
      expect(mascot.act(act), act).toBe(true);
      expect(await heard()).toContain(`window.mascot.wish("${act}",-1)`);
      mascot.dispose();
    }
  });

  it("walks a little toward the owner, and only looks while keys are pressed", async () => {
    const { mascot, win, settle } = await onDesk();
    const from = { ...win.bounds };
    fake.idle = 0;
    mascot.act("walk");
    await settle();
    await settle();
    expect(win.bounds).toEqual(from);
    fake.idle = 10;
    mascot.act("walk");
    await settle();
    await settle();
    expect(from.x - win.bounds.x).toBeGreaterThanOrEqual(80);
    expect(from.x - win.bounds.x).toBeLessThanOrEqual(160);
    // along the edge she stands on, never off it
    expect(win.bounds.y).toBe(from.y);
  });

  it("gives way to quiet hours, a snooze, a hide, a full-screen app and Important only", async () => {
    const later = NOW + HOUR;
    const quiet = await onDesk();
    quiet.mascot.asleep(true);
    expect([quiet.mascot.act("dance"), quiet.mascot.act("hop")]).toEqual([false, false]);
    quiet.mascot.asleep(false);
    expect(quiet.mascot.act("dance")).toBe(true);
    quiet.mascot.foreground(null, true);
    expect(quiet.mascot.act("dance")).toBe(false);
    for (const more of [{ snoozeUntil: later }, { hiddenUntil: later }, { motion: "important" }]) {
      const { mascot, heard } = await onDesk();
      mascot.setOptions({ ...OPTIONS, ...(more as Partial<MascotOptions>) });
      await heard();
      expect(mascot.act("sit"), JSON.stringify(more)).toBe(false);
      expect((await heard()).filter((c) => c.includes("wish"))).toEqual([]);
    }
  });
});

describe("her 3D body on the desk", () => {
  it("goes for a full-screen app and comes back after it", async () => {
    const { mascot, win, body } = await withBody();
    expect([body.shown, win.shown]).toEqual([true, false]);
    mascot.foreground(null, true);
    expect([body.shown, win.shown]).toEqual([false, false]);
    mascot.foreground(null, false);
    expect([body.shown, win.shown]).toEqual([true, false]);
  });

  it("is hidden until the time asked for, then stands there again by itself", async () => {
    const { mascot, win, body } = await withBody();
    mascot.setOptions({ ...OPTIONS, hiddenUntil: NOW + HOUR });
    expect([body.shown, win.shown]).toEqual([false, false]);
    await vi.advanceTimersByTimeAsync(HOUR + 100);
    expect([body.shown, win.shown]).toEqual([true, false]);
  });

  it("sleeps through a snooze as her cartoon on the taskbar", async () => {
    const { mascot, win, body, heard } = await withBody();
    await heard();
    mascot.setOptions({ ...OPTIONS, snoozeUntil: NOW + HOUR });
    expect([body.shown, win.shown]).toEqual([false, true]);
    const calls = await heard();
    expect(calls).toContain('window.mascot.morph("in")');
    expect(cues(calls).at(-1)?.expression).toBe("asleep");
    await vi.advanceTimersByTimeAsync(HOUR + 100);
    expect([body.shown, win.shown]).toEqual([true, false]);
  });

  it("asked for in a snooze, waits while her cartoon sleeps on, still drawn", async () => {
    const { mascot, win, settle, heard } = await onDesk();
    mascot.setOptions({ ...OPTIONS, snoozeUntil: NOW + HOUR });
    await heard();
    mascot.layerBody({ url: "https://body.test/", session: {} as Electron.Session });
    await settle();
    expect([fake.windows[1]!.shown, win.shown]).toEqual([false, true]);
    expect((await heard()).filter((c) => c.includes(`morph("out")`))).toEqual([]);
  });

  it("asked for while she is hidden, waits unseen until she may show", async () => {
    const { mascot, settle } = await onDesk();
    mascot.setOptions({ ...OPTIONS, hiddenUntil: NOW + HOUR });
    mascot.layerBody({ url: "https://body.test/", session: {} as Electron.Session });
    await settle();
    expect(fake.windows[1]!.shown).toBe(false);
    mascot.setOptions(OPTIONS);
    expect(fake.windows[1]!.shown).toBe(true);
  });
});
