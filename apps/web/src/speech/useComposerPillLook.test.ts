import type { EnvironmentId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  primary: null as string | null,
  hosts: new Set<string>(),
  asked: [] as string[],
}));

vi.mock("@effect/atom-react", () => ({ useAtomValue: () => ({ _tag: "Initial" }) }));
vi.mock("../state/environments", () => ({ usePrimaryEnvironmentId: () => state.primary }));
vi.mock("../state/session", () => ({
  useEnvironmentScope: (id: string | null) => id !== null && state.hosts.has(id),
}));
vi.mock("../state/tessayaWorkSessions", () => ({
  tessayaWorkSessions: {
    desktopSettingsQuery: ({ environmentId }: { environmentId: string }) => {
      state.asked.push(environmentId);
      return {};
    },
  },
}));

const { useComposerPillLook } = await import("./useComposerPillLook");
const lookFor = (id: string) => useComposerPillLook(id as EnvironmentId);

describe("useComposerPillLook", () => {
  beforeEach(() => {
    state.primary = "desk";
    state.hosts = new Set(["desk"]);
    state.asked = [];
  });

  it("reads the desktop's own environment for its own threads", () => {
    lookFor("desk");
    expect(state.asked).toEqual(["desk"]);
  });

  it("reads this desktop's look for a remote thread instead of asking the remote server", () => {
    lookFor("hive");
    expect(state.asked).toEqual(["desk"]);
  });

  it("asks nobody where no session holds the desktop's scope (the hosted web app)", () => {
    state.hosts = new Set();
    expect(lookFor("hive").design).toBeDefined();
    expect(state.asked).toEqual([]);
  });
});
