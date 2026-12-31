import type { ToolHost } from "../agent/tessayaTools.ts";

export interface KeyboardAt {
  readonly window: number;
  readonly label: string;
}

/** Her own input is over by then, and a window it opened has usually come forward. */
const SETTLE_MS = 200;
const QUIET_MS = 100;

const HELD =
  "The person at the computer is in another window, so nothing was done there and the keyboard stays theirs. Tell them so in one short sentence and stop; do not bring your window forward.";

/**
 * The window she works in: the one she last looked at, clicked a text box in, typed in or brought forward. Typing goes
 * there or nowhere. Another window in front is put behind only when nobody touched the mouse or keyboard since hers
 * was last known, so it threw itself there; in every other case it is the owner's, and it stays.
 */
export const createWorkWindow = (input: {
  readonly now: () => Promise<KeyboardAt | null>;
  /** Gives a window the keyboard; it is read again afterwards, so the answer is not trusted. */
  readonly bring: (window: number) => Promise<unknown>;
  /** Since the last key, click or move of anybody's, hers too; null when it cannot be read. */
  readonly idleMs: () => Promise<number | null>;
  readonly clock: () => number;
  readonly wait: (ms: number) => Promise<unknown>;
  readonly note?: (why: "brought back" | "could not" | "the owner's") => void;
}) => {
  let hers: KeyboardAt | null = null;
  /** Her last act may have opened another window, so another one in front can be right. */
  let opened = false;
  let held = false;
  /** Hers came back to the front and she has not read it since. */
  let unread = false;
  /** From when on nobody touched anything; null when that is not known. */
  let quietFrom: number | null = null;
  let marking: Promise<void> = Promise.resolve();
  let marks = 0;

  const lastTouch = async () => {
    const idle = await input.idleMs().catch(() => null);
    return idle === null ? null : input.clock() - idle;
  };
  const mark = () => {
    const mine = ++marks;
    quietFrom = null;
    marking = (async () => {
      await input.wait(SETTLE_MS);
      const at = input.clock();
      const touch = await lastTouch();
      const seen = await input.now();
      if (mine !== marks || touch === null || touch > at - QUIET_MS) return;
      if (opened || seen?.window === hers?.window) quietFrom = at;
    })().catch(() => undefined);
  };
  const untouched = async () => {
    await marking;
    const touch = await lastTouch();
    return quietFrom !== null && touch !== null && touch < quietFrom - QUIET_MS / 2;
  };
  const same = (seen: KeyboardAt | null) => hers === null || seen?.window === hers.window;
  /** Whether what is in front is the owner's doing, or could be. */
  const theirs = async (seen: KeyboardAt | null): Promise<boolean> => {
    if (same(seen)) {
      if (held) unread = true;
      return (held = false);
    }
    if (held || opened || (await untouched())) return held;
    held = true;
    input.note?.("the owner's");
    return true;
  };

  return {
    /** She typed in it, clicked a text box in it or brought it forward. */
    is: (at: KeyboardAt | null) => {
      if (held) return;
      hers = at;
      opened = false;
      mark();
    },
    /** She read it: from here it is hers, unless the owner is the one who went there. */
    looked: async (at: KeyboardAt | null) => {
      if (await theirs(at)) return;
      hers = at;
      opened = false;
      unread = false;
      mark();
    },
    /** A key or click of hers that may open a dialog or a program. */
    acted: () => {
      opened = true;
      mark();
    },
    reset: () => {
      hers = null;
      opened = held = unread = false;
      quietFrom = null;
      marks += 1;
    },
    /** Why she must leave the owner's window alone; null when there is none in front. `titled`: only one a title finds. */
    theirs: async (titled?: string): Promise<string | null> => {
      const seen = await input.now();
      if (!(await theirs(seen))) return null;
      return titled === undefined || seen?.label.toLowerCase().includes(titled.toLowerCase()) !== false
        ? HELD
        : null;
    },
    /** Where the keyboard is, after hers was brought back if another window threw itself in front. */
    back: async (): Promise<KeyboardAt | null> => {
      const seen = await input.now();
      if ((await theirs(seen)) || opened || hers === null || same(seen)) return seen;
      const mine = hers.window;
      await input.bring(mine).catch(() => undefined);
      const after = await input.now();
      const done = after?.window === mine;
      unread ||= done;
      input.note?.(done ? "brought back" : "could not");
      mark();
      return after;
    },
    /** Null to send the keys. `enters`: an Enter is among them, which never goes into a window she has not read since it came back. */
    refusal: async (seen: KeyboardAt | null, enters: boolean): Promise<string | null> => {
      if (held) return HELD;
      if (same(seen))
        return enters && unread
          ? "Your window had lost the keyboard and has it again. Read ui_tree first, then press Enter if the field is still right."
          : null;
      if (!opened)
        return "Another window took the keyboard and yours could not be brought back, so nothing was typed. Read ui_tree before anything else.";
      return (await untouched())
        ? null
        : "Another window came to the front, and it may be the owner's own doing. Read ui_tree first, then type if it is the right one.";
    },
  };
};

type Hands = Pick<
  ToolHost,
  "click" | "clickElement" | "type" | "press" | "scroll" | "drag" | "waitFor" | "focusWindow"
>;

/** Every act of hers that goes by a name or a place, each only while the window it would reach is not the owner's. */
export const keepToOwnWindow = <H extends Hands>(
  host: H,
  work: ReturnType<typeof createWorkWindow>,
): H => {
  const must = (why: string | null) => {
    if (why !== null) throw new Error(why);
  };
  /** For what lands under the pointer or wherever a title matches: nothing is brought forward for it. */
  const notTheirs = async () => must(await work.theirs());
  /** For what goes by the window with the keyboard: hers comes back first. */
  const inHers = async (enters: boolean) => must(await work.refusal(await work.back(), enters));
  const focusWindow = host.focusWindow;
  return {
    ...host,
    click: async (a) => (await notTheirs(), host.click(a)),
    drag: async (a) => (await notTheirs(), host.drag(a)),
    scroll: async (n) => (await notTheirs(), host.scroll(n)),
    // Reads only, yet "it is there" said of the owner's window would send the next key on its way.
    waitFor: async (...a) => (await notTheirs(), host.waitFor(...a)),
    clickElement: async (...a) => (await inHers(false), host.clickElement(...a)),
    press: async (keys, window) => (
      await inHers(keys.some((k) => /^(enter|return)$/i.test(k))), host.press(keys, window)
    ),
    type: async (text, window) => {
      if (window === undefined) await inHers(/[\r\n]/.test(text));
      else must(await work.theirs(window));
      return host.type(text, window);
    },
    ...(focusWindow === undefined
      ? {}
      : { focusWindow: async (title: string) => (await notTheirs(), focusWindow(title)) }),
  };
};
