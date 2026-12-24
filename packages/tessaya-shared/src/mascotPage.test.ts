// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { WISH_ACTS, type WishAct } from "./companion.ts";
import { MASCOT_SCRIPT } from "./mascotPage.ts";

/** Her page with the studio's own tables, and a rig and a sound set that write down what they are asked. */
const page = () => {
  vi.useFakeTimers();
  const log: Array<ReadonlyArray<unknown>> = [];
  const heard: Array<ReadonlyArray<unknown>> = [];
  const told = (into: Array<ReadonlyArray<unknown>>, rest: object = {}) =>
    new Proxy(rest as Record<string, unknown>, {
      get: (own, name) =>
        name in own
          ? own[name as string]
          : (...a: ReadonlyArray<unknown>) => void into.push([name, ...a]),
    });
  const g: Record<string, unknown> = {
    requestAnimationFrame: () => 0,
    mascotIpc: { onLevel: () => undefined, send: () => undefined },
  };
  const context = NodeVM.createContext({
    window: g,
    self: g,
    console,
    performance,
    setTimeout,
    clearTimeout,
    addEventListener: () => undefined,
    document: { getElementById: () => ({ addEventListener: () => undefined, style: {} }) },
  });
  const dir = NodePath.join(__dirname, "../../../apps/web/public/companion");
  for (const file of ["rig.js", "bodies.js"])
    NodeVM.runInContext(NodeFS.readFileSync(NodePath.join(dir, file), "utf8"), context);
  const TCS = g["TCS"] as Record<string, unknown> & { CLIPS: Record<string, unknown> };
  TCS["create"] = () => told(log, { handMode: "none" });
  TCS["SOUND"] = { create: () => told(heard) };
  context["TCS"] = TCS;
  NodeVM.runInContext(MASCOT_SCRIPT, context);
  const mascot = g["mascot"] as {
    init: (o: object) => void;
    cue: (c: object) => void;
    wish: (name: WishAct, side: number) => void;
  };
  mascot.init({ persona: "tessaya", hands: "none" });
  log.length = heard.length = 0;
  return { mascot, log, heard, clips: TCS.CLIPS };
};

afterEach(() => {
  vi.useRealTimers();
});

describe("a small wish of her own", () => {
  it("is drawn with motions the rig has, passes by itself, and is never heard", () => {
    for (const act of WISH_ACTS) {
      const { mascot, log, heard, clips } = page();
      mascot.wish(act, 1);
      const moved = log.filter(([what, first]) => what !== "look" || first !== null);
      expect(moved.length, act).toBeGreaterThan(0);
      for (const [what, name] of log)
        if (what === "play") expect(clips, act).toHaveProperty(name as string);
      vi.advanceTimersByTime(20_000);
      const held = log.filter(([what]) => what === "press").length;
      expect(log.filter(([what]) => what === "release")).toHaveLength(held);
      expect(heard, act).toEqual([]);
    }
  });

  it("gives way at once to what is happening", () => {
    const { mascot, log } = page();
    mascot.wish("turnAway", 1);
    expect(log).toContainEqual(["look", -1, 0.15, 8000]);
    log.length = 0;
    mascot.cue({ expression: "attentive" });
    expect(log[0]).toEqual(["look", null]);
    log.length = 0;
    vi.advanceTimersByTime(20_000);
    expect(log).toEqual([]);
  });
});
