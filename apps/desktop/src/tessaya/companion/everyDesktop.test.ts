import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  characterPlace,
  type ExStyleApi,
  knownDesktops,
  onEveryDesktop,
  parseCharacterPlace,
  parseDesktopIds,
  placeCharacter,
  resetCharacterPlace,
  setCharacterPlace,
  type VirtualDesktops,
} from "./everyDesktop.ts";

const fakeWindow = (visible: boolean) => {
  const log: Array<string> = [];
  const handle = Buffer.alloc(8);
  handle.writeBigUInt64LE(0x1234n);
  return {
    log,
    win: {
      getNativeWindowHandle: () => handle,
      isDestroyed: () => false,
      isVisible: () => visible,
      hide: () => void log.push("hide"),
      showInactive: () => void log.push("show"),
      setVisibleOnAllWorkspaces: (on: boolean) => void log.push(`workspaces:${on}`),
    },
  };
};

const styles = (start: bigint) => {
  let style = start;
  const seen: Array<bigint> = [];
  const api: ExStyleApi = {
    get: (hwnd) => (seen.push(hwnd), style),
    set: (_hwnd, next) => void (style = next),
  };
  return { api, seen, style: () => style };
};

describe("her windows on every virtual desktop", () => {
  it("on Windows adds the tool-window style to her own window, keeping its other styles, while hidden", async () => {
    const { win, log } = fakeWindow(true);
    const s = styles(0x08000008n);
    await onEveryDesktop(win, async () => s.api);
    expect(s.seen).toEqual([0x1234n]);
    expect(s.style()).toBe(0x08000088n);
    // the shell reads the style as a window shows, so a window already up is shown again under it
    expect(log).toEqual(["workspaces:true", "hide", "show"]);
    // once set, it is left alone
    await onEveryDesktop(win, async () => s.api);
    expect(log).toEqual(["workspaces:true", "hide", "show", "workspaces:true"]);
  });

  it("on Windows sets a hidden window without showing it", async () => {
    const { win, log } = fakeWindow(false);
    const s = styles(0n);
    await onEveryDesktop(win, async () => s.api);
    expect([s.style(), log]).toEqual([0x80n, ["workspaces:true"]]);
  });

  it("elsewhere (no user32 to load) takes only the workspaces setting", async () => {
    const { win, log } = fakeWindow(true);
    await onEveryDesktop(win, () => Promise.reject(new Error("no user32.dll")));
    expect(log).toEqual(["workspaces:true"]);
  });
});

const A = "aa".repeat(16);
const B = "bb".repeat(16);

/** Windows in a box: two desktops, he is on A; a tool window shows on every desktop, a pinned one on its own. */
const windowsBox = () => {
  let style = 0x08000008n;
  let on: string | null = null;
  let shown = true;
  const showListeners: Array<() => void> = [];
  const log: Array<string> = [];
  let markMoved = () => {};
  const moved = new Promise<void>((resolve) => (markMoved = resolve));
  const handle = Buffer.alloc(8);
  handle.writeBigUInt64LE(0x42n);
  const win = {
    getNativeWindowHandle: () => handle,
    isDestroyed: () => false,
    isVisible: () => shown,
    hide: () => void ((shown = false), log.push("hide")),
    showInactive: () => {
      shown = true;
      log.push("show");
      // the shell puts a non-tool window on the desktop he is on as it shows
      if ((style & 0x80n) === 0n && on === null) on = A;
      showListeners.forEach((l) => l());
    },
    setVisibleOnAllWorkspaces: (all: boolean) => void log.push(`workspaces:${all}`),
    on: (_event: "show", listener: () => void) => void showListeners.push(listener),
  };
  const styles: ExStyleApi = {
    get: () => style,
    set: (_hwnd, next) => {
      style = next;
      if ((next & 0x80n) !== 0n) on = null;
    },
  };
  const desktops: VirtualDesktops = {
    ids: async () => [A, B],
    of: () => on,
    move: (_hwnd, id) => (log.push(`move:${id.slice(0, 2)}`), (on = id), markMoved(), true),
  };
  return {
    win,
    log,
    moved,
    seam: { load: async () => styles, desktops: async () => desktops },
    where: () => (on === null ? "every" : on.slice(0, 2)),
    tool: () => (style & 0x80n) !== 0n,
    setShown: (v: boolean) => void (shown = v),
  };
};

describe("her character on one desktop or every one", () => {
  beforeEach(() => resetCharacterPlace());

  it("follows him by default, as before", async () => {
    const box = windowsBox();
    await placeCharacter(box.win, box.seam);
    expect([characterPlace(), box.where(), box.tool()]).toEqual(["follow", "every", true]);
  });

  it("stays on his desktop on 'here', saved as that desktop's number, and comes back on 'follow'", async () => {
    const box = windowsBox();
    await placeCharacter(box.win, box.seam);
    expect(await setCharacterPlace("here", box.seam)).toBe("1");
    expect([box.where(), box.tool(), knownDesktops()]).toEqual(["aa", false, 2]);
    expect(await setCharacterPlace("follow", box.seam)).toBe("follow");
    expect([box.where(), box.tool()]).toEqual(["every", true]);
  });

  it("goes to desktop N and stays there; a window created later goes there too", async () => {
    const box = windowsBox();
    await placeCharacter(box.win, box.seam);
    expect(await setCharacterPlace("2", box.seam)).toBe("2");
    expect([box.where(), box.tool()]).toEqual(["bb", false]);
    expect(box.log).toContain("move:bb");
    const later = windowsBox();
    await placeCharacter(later.win, later.seam);
    expect(later.where()).toBe("bb");
  });

  it("sends a window hidden at the time once it shows", async () => {
    const box = windowsBox();
    box.setShown(false);
    await placeCharacter(box.win, box.seam);
    await setCharacterPlace("2", box.seam);
    expect(box.log).not.toContain("move:bb");
    box.win.showInactive();
    await box.moved;
    expect(box.where()).toBe("bb");
  });

  it("a desktop that no longer exists leaves her pinned where she is", async () => {
    const box = windowsBox();
    await placeCharacter(box.win, box.seam);
    expect(await setCharacterPlace("5", box.seam)).toBe("5");
    expect([box.where(), box.log.some((l) => l.startsWith("move"))]).toEqual(["aa", false]);
  });

  it("elsewhere (no user32) 'here' turns the workspaces setting off after on, landing her on his space", async () => {
    const box = windowsBox();
    const seam = {
      load: () => Promise.reject(new Error("no user32.dll")),
      desktops: () => Promise.reject(new Error("no user32.dll")),
    };
    await placeCharacter(box.win, seam);
    box.log.length = 0;
    expect(await setCharacterPlace("here", seam)).toBe("here");
    expect(box.log).toEqual(["workspaces:true", "workspaces:false"]);
    expect(knownDesktops()).toBe(0);
  });

  it("reads saved places and Explorer's desktop list", () => {
    expect(["follow", "here", "3", "0", "x", 2, null].map(parseCharacterPlace)).toEqual([
      "follow",
      "here",
      "3",
      "follow",
      "follow",
      "follow",
      "follow",
    ]);
    const out = `\r\nHKEY_CURRENT_USER\\...\\VirtualDesktops\r\n    VirtualDesktopIDs    REG_BINARY    ${A.toUpperCase()}${B}\r\n`;
    expect(parseDesktopIds(out)).toEqual([A, B]);
    expect(parseDesktopIds("ERROR: not found")).toEqual([]);
  });
});
