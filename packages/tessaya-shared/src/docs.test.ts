// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";

import { tessayaTargetOf } from "@t3tools/tessaya-contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  DOC_FEATURES,
  DOC_LESSONS,
  FEATURE_PROOFS,
  featuresProvenBy,
  helpAnswer,
  lessonDone,
  parseFeatures,
  searchDocs,
} from "./docs.ts";
import { DOCS_FEATURES_MD, DOCS_LESSONS_MD } from "./docsBundle.data.ts";

const page = (name: string) =>
  NodeFS.readFileSync(new URL(`../../../docs/user/${name}`, import.meta.url), "utf8");

describe("Help docs", () => {
  it("ships the docs/user pages as they are (run scripts/tessaya/docs-bundle.mjs after editing them)", () => {
    expect(DOCS_FEATURES_MD).toBe(page("tessaya-features.md"));
    expect(DOCS_LESSONS_MD).toBe(page("tessaya-lessons.md"));
  });

  it("gives every feature a unique id, a page Tessaya's window opens, and a guide that exists", () => {
    expect(DOC_FEATURES.length).toBeGreaterThan(40);
    expect(new Set(DOC_FEATURES.map((f) => f.id)).size).toBe(DOC_FEATURES.length);
    for (const f of DOC_FEATURES) {
      expect(tessayaTargetOf(f.place), f.id).not.toBeNull();
      expect(f.lead.length, f.id).toBeGreaterThan(0);
      if (f.guide !== null) expect(() => page(f.guide!.split("#")[0]!), f.id).not.toThrow();
    }
  });

  it("names a real feature in every lesson step, each with a phrase to say", () => {
    const ids = new Set(DOC_FEATURES.map((f) => f.id));
    expect(DOC_LESSONS.map((l) => l.id)).toEqual(["first", "tessel", "yours", "home", "work"]);
    for (const step of DOC_LESSONS.flatMap((l) => l.steps)) {
      expect(ids.has(step.feature), step.feature).toBe(true);
      expect(step.say.length).toBeGreaterThan(0);
    }
    // the first lesson: wake, dictation, jobs, approvals; ticked by use, never by an opened page
    expect(lessonDone(DOC_LESSONS[0]!, ["wake", "jobs", "voice"])).toEqual([
      true,
      false,
      true,
      false,
    ]);
  });

  it("ticks a lesson step only when he used its feature, by any vessel", () => {
    for (const step of DOC_LESSONS.flatMap((l) => l.steps))
      expect(FEATURE_PROOFS[step.feature]?.length ?? 0, step.feature).toBeGreaterThan(0);
    const act = (over: Partial<Parameters<typeof featuresProvenBy>[0]>) =>
      featuresProvenBy({
        kind: "tool.call",
        subject: "job_start",
        outcome: "ok",
        actor: { kind: "owner", certainty: 1 },
        evidence: [],
        data: null,
        ...over,
      });
    expect(act({})).toEqual(["jobs"]);
    // an agent's call, a failed one or a rehearsal's pretend desktop is not him
    expect(act({ actor: { kind: "agent", certainty: 1 } })).toEqual([]);
    expect(act({ outcome: "fail" })).toEqual([]);
    expect(act({ evidence: [{ kind: "device", ref: "replay-desktop" }] })).toEqual([]);
    // a one-method RPC proves only by the op it carried
    const household = { kind: "rpc.call", subject: "baton.household.call" };
    expect(act({ ...household, data: { op: "invite" } })).toEqual(["household"]);
    expect(act({ ...household, data: { op: "list" } })).toEqual([]);
    expect(act({ kind: "device.online", subject: "r1-1", outcome: "offline" })).toEqual([]);
    expect(act({ kind: "desk.use", subject: "dictation", outcome: "" })).toEqual(["dictation"]);
  });

  it("keeps the old hardware name out of what people read", () => {
    expect(DOCS_FEATURES_MD + DOCS_LESSONS_MD).not.toMatch(/\bR1\b|rabbit/i);
  });

  it("refuses a feature with an unknown area instead of hiding it", () => {
    expect(() =>
      parseFeatures(
        "## X\n<!-- id: x | status: live | area: nowhere | on: web | for: new -->\nHi\n",
      ),
    ).toThrow(/unknown value/);
  });

  it("finds the feature a question is about, and says when nothing covers it", () => {
    expect(searchDocs(DOC_FEATURES, "how do I insert my address")[0]?.id).toBe("snippets");
    expect(searchDocs(DOC_FEATURES, "pair my phone")[0]?.id).toBe("phone");
    expect(searchDocs(DOC_FEATURES, "wake me up tomorrow")[0]?.id).toBe("alarms");
    expect(helpAnswer("insert my address")).toContain("## Snippets (Live; page: snippets)");
    expect(helpAnswer("quantum knitting")).toMatch(/^Nothing in Tessaya's help covers that/);
  });
});
