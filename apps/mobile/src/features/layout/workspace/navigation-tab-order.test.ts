import { describe, expect, it } from "vite-plus/test";
import {
  effectiveHiddenNavigationTabs,
  overflowNavigationTabs,
  visibleNavigationTabs,
} from "./navigation-tab-order";

describe("navigation tab order", () => {
  it("keeps the other shared entry available when its remembered holder is hidden", () => {
    const hidden = effectiveHiddenNavigationTabs(
      ["usage", "pullRequests"],
      "threads",
      "pullRequests",
    );
    // Tessaya's own sections fill the bar (D-038), so the shared entry sits under More.
    expect(visibleNavigationTabs(undefined, hidden)).toEqual([
      "talk",
      "threads",
      "personas",
      "devices",
    ]);
    expect(overflowNavigationTabs(undefined, hidden)).toEqual(["issues"]);
    const activeHidden = effectiveHiddenNavigationTabs(["issues"], "issues", "issues");
    expect(visibleNavigationTabs(undefined, activeHidden)).toEqual([
      "talk",
      "threads",
      "personas",
      "devices",
    ]);
    expect(overflowNavigationTabs(undefined, activeHidden)).toEqual(["pullRequests", "usage"]);
    // Which entries are left under More when both are hidden, and when neither is.
    expect(
      overflowNavigationTabs(
        undefined,
        effectiveHiddenNavigationTabs(["issues", "pullRequests"], "threads", "issues"),
      ),
    ).toEqual(["usage"]);
    expect(
      overflowNavigationTabs(undefined, effectiveHiddenNavigationTabs([], "threads", "issues")),
    ).toEqual(["issues", "usage"]);
  });
});
