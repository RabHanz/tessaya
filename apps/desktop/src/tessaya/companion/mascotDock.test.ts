import { describe, expect, it } from "vite-plus/test";

import {
  FOOT_SHARE,
  dropAt,
  isPoke,
  stroke,
  deskHover,
  answersNow,
  type Strokes,
  edgesFor,
  followFocus,
  followWindow,
  landing,
  pathBetween,
  standAt,
  walkToward,
  wanderTo,
  type DisplayArea,
  bodyWithin,
  stageBodyCss,
  windowAround,
} from "./mascotDock.ts";

const SIZE = 150;
// Two screens side by side: 1920×1080 with a 48 px taskbar, and 1280×720 to its right with none.
const DISPLAYS: ReadonlyArray<DisplayArea> = [
  {
    id: 1,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 0, width: 1920, height: 1032 },
  },
  {
    id: 2,
    bounds: { x: 1920, y: 0, width: 1280, height: 720 },
    workArea: { x: 1920, y: 0, width: 1280, height: 720 },
  },
];

describe("walkToward", () => {
  const edge = { kind: "floor", x1: 0, x2: 1920, y: 1032, display: 1 } as const;
  it("goes a short way toward the owner and stops clear of the cursor", () => {
    expect(walkToward(edge, 1_000, 200, SIZE)).toBe(840);
    expect(walkToward(edge, 1_000, 1_900, SIZE)).toBe(1_160);
    expect(walkToward(edge, 1_000, 1_320, SIZE)).toBe(1_095);
  });
  it("stays where she is when the cursor is near, or her edge ends", () => {
    expect(walkToward(edge, 1_000, 1_200, SIZE)).toBeNull();
    expect(walkToward({ ...edge, x2: 1_060 }, 1_000, 1_900, SIZE)).toBeNull();
    expect(walkToward({ ...edge, x1: 990 }, 1_000, 100, SIZE)).toBeNull();
  });
});

describe("edgesFor", () => {
  it("offers the top of his window when there is room above it, and every screen's floor", () => {
    const edges = edgesFor({
      displays: DISPLAYS,
      window: { x: 200, y: 300, width: 900, height: 600 },
      size: SIZE,
    });
    expect(edges).toEqual([
      { kind: "window", x1: 200, x2: 1100, y: 300, display: 1 },
      { kind: "floor", x1: 0, x2: 1920, y: 1032, display: 1 },
      { kind: "floor", x1: 1920, x2: 3200, y: 720, display: 2 },
    ]);
  });

  it("skips a maximised window, one too narrow, and clips one hanging off its screen", () => {
    const maximised = edgesFor({
      displays: DISPLAYS,
      window: { x: 0, y: 0, width: 1920, height: 1032 },
      size: SIZE,
    });
    expect(maximised.every((e) => e.kind === "floor")).toBe(true);
    const narrow = edgesFor({
      displays: DISPLAYS,
      window: { x: 500, y: 400, width: 150, height: 300 },
      size: SIZE,
    });
    expect(narrow.every((e) => e.kind === "floor")).toBe(true);
    const off = edgesFor({
      displays: DISPLAYS,
      window: { x: 1500, y: 400, width: 600, height: 300 },
      size: SIZE,
    });
    expect(off[0]).toEqual({ kind: "window", x1: 1500, x2: 1920, y: 400, display: 1 });
  });
});

describe("landing", () => {
  const edges = edgesFor({
    displays: DISPLAYS,
    window: { x: 200, y: 300, width: 900, height: 600 },
    size: SIZE,
  });

  it("drops onto the first edge under her feet", () => {
    expect(landing(edges, 600, 100).kind).toBe("window");
    expect(landing(edges, 600, 400)).toMatchObject({ kind: "floor", display: 1 });
    expect(landing(edges, 1500, 100)).toMatchObject({ kind: "floor", display: 1 });
  });

  it("lands on the screen she was dropped on, and on the nearest screen when dropped between them", () => {
    expect(landing(edges, 2500, 100)).toMatchObject({ kind: "floor", display: 2 });
    expect(landing(edges, 2500, 900)).toMatchObject({ kind: "floor", display: 2 });
    expect(landing(edges, 4000, 100)).toMatchObject({ kind: "floor", display: 2 });
  });
});

describe("standAt", () => {
  const floor = { kind: "floor" as const, x1: 0, x2: 1920, y: 1032, display: 1 };

  it("puts her feet on the edge and keeps her on it", () => {
    expect(standAt(floor, 960, SIZE)).toEqual({ x: 885, y: Math.round(1032 - SIZE * FOOT_SHARE) });
    expect(standAt(floor, -500, SIZE).x).toBe(Math.round(SIZE * 0.25 - SIZE / 2));
    expect(standAt(floor, 99_999, SIZE).x).toBe(Math.round(1920 - SIZE * 0.25 - SIZE / 2));
  });

  it("sinks her when snoozed so only the top of her head shows", () => {
    expect(standAt(floor, 960, SIZE, true).y - standAt(floor, 960, SIZE).y).toBe(45);
  });
});

describe("wanderTo", () => {
  const edge = { kind: "window" as const, x1: 200, x2: 1100, y: 300, display: 1 };

  it("goes at least 80 px and stays on the edge", () => {
    for (const r of [0, 0.25, 0.5, 0.75, 0.999]) {
      const to = wanderTo(edge, 600, r)!;
      expect(Math.abs(to - 600)).toBeGreaterThanOrEqual(80);
      expect(to).toBeGreaterThanOrEqual(240);
      expect(to).toBeLessThanOrEqual(1060);
    }
  });

  it("stays put on an edge too short for a walk", () => {
    expect(wanderTo({ ...edge, x1: 500, x2: 700 }, 600, 0.5)).toBeNull();
  });
});

describe("followWindow", () => {
  const sitting = { kind: "window" as const, x1: 200, x2: 1100, y: 300, display: 1 };
  const floor = { kind: "floor" as const, x1: 0, x2: 1920, y: 1032, display: 1 };

  it("rides along when his window moves", () => {
    const moved = { ...sitting, x1: 300, x2: 1200, y: 250 };
    expect(followWindow(sitting, 600, [moved, floor])).toEqual({ edge: moved, x: 700 });
  });

  it("drops when the window closes or another one takes its place", () => {
    expect(followWindow(sitting, 600, [floor])).toBeNull();
    expect(followWindow(sitting, 600, [{ ...sitting, x1: 100, x2: 1500 }, floor])).toBeNull();
  });

  it("leaves her alone on a floor", () => {
    expect(followWindow(floor, 900, [floor])).toEqual({ edge: floor, x: 900 });
  });
});

describe("followFocus", () => {
  const floor = { kind: "floor" as const, x1: 0, x2: 1920, y: 1032, display: 1 };
  const top = { kind: "window" as const, x1: 200, x2: 1100, y: 300, display: 1 };
  const go = (
    current: typeof floor | typeof top,
    edges: ReadonlyArray<typeof floor | typeof top>,
    placed = false,
    still = false,
  ) => followFocus({ current, x: 1500, edges, placed, still });

  it("hops up onto the window he is in, unless he put her down himself or she keeps still", () => {
    expect(go(floor, [top, floor])).toEqual({ edge: top, x: 1040, how: "hop" });
    expect(go(floor, [top, floor], true).how).toBe("stay");
    expect(go(floor, [top, floor], false, true).how).toBe("stay");
  });

  it("rides her window, and moves to the next one or drops when it goes", () => {
    const moved = { ...top, x1: 260, x2: 1160 };
    expect(go(top, [moved, floor])).toMatchObject({ edge: moved, how: "ride" });
    expect(go(top, [top, floor]).how).toBe("stay");
    expect(go(top, [floor])).toMatchObject({ edge: floor, how: "drop" });
    const other = { ...top, x1: 100, x2: 700 };
    expect(go(top, [other, floor])).toMatchObject({ edge: other, how: "hop" });
    expect(go(top, [other, floor], false, true)).toMatchObject({ edge: floor, how: "drop" });
  });
});

describe("dropAt", () => {
  // His layout (13 Nov): a landscape screen with a 48 px taskbar, and a portrait one to its right, lower down.
  const HIS: ReadonlyArray<DisplayArea> = [
    {
      id: 1,
      bounds: { x: 0, y: 0, width: 2194, height: 1234 },
      workArea: { x: 0, y: 0, width: 2194, height: 1186 },
    },
    {
      id: 2,
      bounds: { x: 3072, y: 188, width: 864, height: 1536 },
      workArea: { x: 3072, y: 188, width: 864, height: 1488 },
    },
  ];
  const floors = edgesFor({ displays: HIS, window: null, size: 190 });

  it.each([1, 1.25, 1.5])(
    "lands her feet on the floor above the taskbar however much Windows grew her window (scale %s)",
    (scale) => {
      for (const display of HIS) {
        const work = display.workArea;
        // Dropped low over the taskbar, the window reported at her size times the screen's scale.
        const held = {
          x: work.x + 300,
          y: work.y + work.height - 120,
          width: 190 * scale,
          height: 190 * scale,
        };
        const drop = dropAt(floors, held, 190);
        expect(drop.edge).toMatchObject({ kind: "floor", display: display.id });
        expect(drop.spot.width).toBe(190);
        expect(drop.spot.height).toBe(190);
        expect(drop.spot.y + 190 * FOOT_SHARE).toBeCloseTo(work.y + work.height, 0);
        expect(drop.spot.x).toBeGreaterThanOrEqual(work.x - 190 / 4);
        expect(drop.spot.x + 190).toBeLessThanOrEqual(work.x + work.width + 190 / 4);
      }
    },
  );

  it("lands on the top of his window when dropped above it", () => {
    const edges = edgesFor({
      displays: HIS,
      window: { x: 3200, y: 700, width: 600, height: 500 },
      size: 190,
    });
    const drop = dropAt(edges, { x: 3400, y: 400 }, 190);
    expect(drop.edge.kind).toBe("window");
    expect(drop.spot.y + 190 * FOOT_SHARE).toBeCloseTo(700, 0);
  });
});

describe("her window's room", () => {
  it("leaves room on every side for her reach and effects, around the same body box", () => {
    const window = windowAround({ x: 500, y: 900 }, SIZE);
    expect(window).toEqual({ x: 440, y: 840, width: 270, height: 270 });
    // every placement still works in her body's box
    expect(bodyWithin(window, SIZE)).toEqual({ x: 500, y: 900, width: SIZE, height: SIZE });
    // her drawing is exactly her size inside it: the room is padding, never a scale-up
    expect(stageBodyCss(SIZE)).toBe(
      "left:60px;top:60px;right:auto;bottom:auto;width:150px;height:150px",
    );
  });
});

describe("pathBetween", () => {
  it("leaves gently, lands exactly, never passes the target, and eases out", () => {
    const steps = pathBetween({ x: 0, y: 0 }, { x: 600, y: -300 }, 24);
    expect(steps).toHaveLength(24);
    expect(steps.at(-1)).toEqual({ x: 600, y: -300 });
    const xs = [0, ...steps.map((s) => s.x)];
    const moves = xs.slice(1).map((x, i) => x - xs[i]!);
    expect(moves.every((m) => m >= 0)).toBe(true);
    const fastest = Math.max(...moves);
    expect(moves[0]!).toBeLessThan(fastest / 2);
    expect(moves.at(-1)!).toBeLessThan(fastest / 10);
  });
});

describe("poke and pet", () => {
  it("tells a poke (a quick, still press) from a carry", () => {
    const still = [
      { x: 100, y: 100, t: 0 },
      { x: 102, y: 101, t: 100 },
    ];
    expect(isPoke(still, 0, 200)).toBe(true);
    expect(isPoke(still, 0, 600)).toBe(false);
    expect(isPoke([...still, { x: 140, y: 100, t: 150 }], 0, 200)).toBe(false);
  });

  it("counts a pet only from strokes back and forth over her, not one pass across", () => {
    let state: Strokes = { points: [] };
    let petted = false;
    for (const [i, x] of [0, 40, 80, 120, 160, 200, 240].entries()) {
      const r = stroke(state, x, i * 50, 80);
      state = r.state;
      petted ||= r.petted;
    }
    expect(petted).toBe(false);
    state = { points: [] };
    const back = [0, 40, 80, 40, 0, 40, 80, 40, 0];
    for (const [i, x] of back.entries()) {
      const r = stroke(state, x, i * 100, 80);
      state = r.state;
      petted ||= r.petted;
    }
    expect(petted).toBe(true);
  });

  it("feels his hover lightly on the desk only when he turned it on, in full in a private moment", () => {
    expect(deskHover(false, false)).toBe("off");
    expect(deskHover(true, false)).toBe("light");
    expect(deskHover(false, true)).toBe("full");
  });

  it("starts no spoken answer while she speaks or thinks, or within the gap", () => {
    expect(answersNow("idle", false, 10_000, 6_000)).toBe(true);
    expect(answersNow("speaking", false, 10_000, 6_000)).toBe(false);
    expect(answersNow("thinking", false, 10_000, 6_000)).toBe(false);
    expect(answersNow("idle", true, 10_000, 6_000)).toBe(false);
    expect(answersNow("idle", false, 1_000, 6_000)).toBe(false);
  });
});
