import { describe, expect, it } from "vite-plus/test";

import {
  awayUntil,
  bodyPlaceOf,
  mascotAway,
  outfitChoices,
  WEARABLES,
  nextMorning,
  parseMascotHands,
  drawnShare,
  privateBodyBounds,
  privateWindowBounds,
  veilStep,
  readBodyAsk,
  shapeOnScreen,
} from "./desktopMascot.ts";
import { PROPS } from "@t3tools/tessaya-shared/expressionMap";

// a 1920×1080 screen with a 48 px taskbar along the bottom
const work = { x: 0, y: 0, width: 1920, height: 1032 };

describe("her private body on the desk", () => {
  it("stands full height at her size's share of the screen, bottom-right above the taskbar, not in the mascot's box", () => {
    expect(privateBodyBounds(work, "medium")).toEqual({ x: 1432, y: 568, width: 464, height: 464 });
    expect(privateBodyBounds(work, "huge").height).toBe(774);
    // his private window docks beside her: right of her feet when there is room, else left; foot level with hers
    expect(privateWindowBounds(work, { x: 400, y: 1032 })).toEqual({
      width: 480,
      height: 760,
      x: 588,
      y: 272,
    });
    expect(privateWindowBounds(work, { x: 1700, y: 1032 })).toEqual({
      width: 480,
      height: 760,
      x: 1032,
      y: 272,
    });
    expect(privateWindowBounds(work, null)).toEqual({ width: 480, height: 760 });
  });

  it("goes back where he left her on that display, at his height, and never off it", () => {
    const moved = { x: 300, y: 200, width: 600, height: 600 };
    expect(privateBodyBounds(work, "medium", bodyPlaceOf(work, moved))).toEqual(moved);
    // a new size keeps where he put her and takes the size's height
    expect(privateBodyBounds(work, "small", { right: 1320, bottom: 232 })).toMatchObject({
      height: 310,
      x: 290,
    });
    // a place from a bigger screen is pulled onto this one
    expect(privateBodyBounds(work, "medium", { right: 5000, bottom: -40, height: 3000 })).toEqual({
      x: 0,
      y: 0,
      width: 1032,
      height: 1032,
    });
  });

  it("shapes her window in the screen's pixels, so at 175% her legs and feet are inside it", () => {
    // her page on his laptop: 267 × 534 CSS px in a 468 × 934 px window
    const page = [{ x: 40, y: 20, width: 190, height: 510 }];
    expect(shapeOnScreen(page, 1.75)).toEqual([{ x: 70, y: 35, width: 333, height: 893 }]);
    expect(shapeOnScreen(page, 1)).toEqual(page);
  });

  it("hears only her page's own asks in its title", () => {
    expect(readBodyAsk('tessaya-body:{"shape":[[10.4,20,100,300]]}')).toEqual({
      shape: [{ x: 10, y: 20, width: 100, height: 300 }],
    });
    expect(readBodyAsk('tessaya-body:{"move":[5,-3]}')).toEqual({ move: [5, -3] });
    expect(readBodyAsk('tessaya-body:{"shown":false,"n":3}')).toEqual({ shown: false });
    expect(readBodyAsk('tessaya-body:{"grow":40}')).toEqual({ grow: 40 });
    expect(readBodyAsk('tessaya-body:{"done":true}')).toEqual({ done: true });
    // her full body has her character's right-click menu and is carried the same way
    expect(readBodyAsk('tessaya-body:{"menu":true,"n":4}')).toEqual({ menu: true });
    expect(readBodyAsk('tessaya-body:{"carry":true}')).toEqual({ carry: true });
    expect(readBodyAsk('tessaya-body:{"carry":false}')).toEqual({ carry: false });
    expect(readBodyAsk("Tessaya")).toBeNull();
    expect(readBodyAsk('tessaya-body:{"move":[1e9,0]}')).toBeNull();
    expect(readBodyAsk("tessaya-body:{nope")).toBeNull();
  });
});

describe("drawnShare", () => {
  it("sees her body only where pixels are drawn: an empty window is not her standing there", () => {
    const px = (alphas: ReadonlyArray<number>) =>
      Uint8Array.from(alphas.flatMap((a) => [0, 0, 0, a]));
    expect(drawnShare(px([0, 0, 0, 0]))).toBe(0);
    expect(drawnShare(px([0, 255, 3, 200]))).toBe(0.5);
    expect(drawnShare(new Uint8Array(0))).toBe(0);
  });
});

describe("her snooze and hide", () => {
  // 2 Dec 2026, early morning
  const now = 1_796_170_000_000;

  it("hides her until the next morning and snoozes her for an hour, each ending by itself", () => {
    const hidden = awayUntil("hidden", now);
    expect(hidden.hiddenUntil).toBe(nextMorning(now));
    expect(mascotAway(hidden, now)).toBe("hidden");
    expect(mascotAway(hidden, hidden.hiddenUntil)).toBe("here");
    const snoozed = awayUntil("snoozed", now);
    expect(mascotAway(snoozed, now + 59 * 60_000)).toBe("snoozed");
    expect(mascotAway(snoozed, now + 60 * 60_000)).toBe("here");
  });

  it("lists what she can wear, keeping a held prop pinned by voice", () => {
    expect(outfitChoices("")[0]).toEqual({ value: "", label: "Nothing pinned" });
    expect(outfitChoices("crown").filter((o) => o.value === "crown")).toHaveLength(1);
    expect(outfitChoices("umbrella").at(-1)).toEqual({
      value: "umbrella",
      label: "Holding: umbrella",
    });
    expect(WEARABLES.every((w) => PROPS.includes(w))).toBe(true);
  });

  it("brings her back with Here, whatever she was", () => {
    expect(mascotAway(awayUntil("here", now), now)).toBe("here");
  });

  it("has no hands unless he picks arms or floating hands", () => {
    expect(parseMascotHands(undefined)).toBe("none");
    expect(parseMascotHands("arms")).toBe("arms");
    expect(parseMascotHands("float")).toBe("float");
  });
});

describe("veilStep", () => {
  const url = "http://x/tessaya/layer/companion/mascot?soul=freya";
  it("shows her private body loaded unseen at the open, and makes a new one for another soul or form", () => {
    const warm = { private: true, warm: { url, loaded: true } };
    expect(veilStep(null, { url, private: true, warm: true })).toBe("new");
    expect(veilStep(warm, { url, private: true, warm: true })).toBe("keep");
    expect(veilStep(warm, { url, private: true })).toBe("reveal");
    expect(veilStep({ ...warm, warm: { url, loaded: false } }, { url, private: true })).toBe(
      "revealOnLoad",
    );
    expect(veilStep(warm, { url: `${url}x`, private: true })).toBe("new");
    // her everyday body standing: the open changes it, as before
    expect(veilStep({ private: false, warm: null }, { url, private: true })).toBe("new");
    expect(veilStep({ private: true, warm: null }, { url, private: true })).toBe("keep");
  });
});
