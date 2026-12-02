import type { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { tessayaWorkSessions } from "../../state/tessayaWorkSessions";
import { toastManager } from "../ui/toast";
import { MemoriesSection } from "./MemoriesSettings";

// What the owner's server answers a signed-in phone or web page: a persona's own memory included.
const server = vi.hoisted(() => {
  const live = [
    {
      id: "m1",
      text: "Borin waters the fern on the landing",
      persona: "borin",
      visibility: "persona",
    },
    { id: "m2", text: "He takes his tea without sugar", persona: null, visibility: "shared" },
  ];
  const bin: typeof live = [];
  return { live, bin };
});

vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) => async (call: { input: Record<string, unknown> }) => {
    if (command === tessayaWorkSessions.memoryList)
      return { _tag: "Success", value: { items: [...server.live] } };
    if (command === tessayaWorkSessions.memorySearch)
      return {
        _tag: "Success",
        value: {
          hits: server.live
            .filter((i) => i.text.includes(String(call.input["text"])))
            .map((item) => ({ item, score: 1 })),
        },
      };
    if (command === tessayaWorkSessions.memoryForget) {
      const at = server.live.findIndex((i) => i.id === call.input["id"]);
      if (at >= 0) server.bin.push(...server.live.splice(at, 1));
      return { _tag: "Success", value: { forgotten: at >= 0 } };
    }
    if (command === tessayaWorkSessions.householdCall) {
      const at = server.bin.findIndex((i) => i.id === call.input["id"]);
      if (at >= 0) server.live.push(...server.bin.splice(at, 1));
      return { _tag: "Success", value: { status: "done", line: "" } };
    }
    throw new Error("unexpected command");
  },
}));

describe("MemoriesSection", () => {
  it("shows the owner a persona's own memory, named for her, and forgets and restores it", async () => {
    const added = vi.spyOn(toastManager, "add");
    const onChanged = vi.fn();
    await using screen = await render(
      <MemoriesSection environmentId={"env-1" as EnvironmentId} onChanged={onChanged} />,
    );

    await expect.element(screen.getByText("Borin waters the fern on the landing")).toBeVisible();
    await expect.element(screen.getByText("Only Borin knows this")).toBeVisible();
    await expect.element(screen.getByText("Shared by all of them")).toBeVisible();

    await screen
      .getByRole("button", { name: "Forget: Borin waters the fern on the landing" })
      .click();
    await expect
      .element(screen.getByText("Borin waters the fern on the landing"))
      .not.toBeInTheDocument();
    expect(server.bin.map((i) => i.id)).toEqual(["m1"]);
    expect(onChanged).toHaveBeenCalled();

    const toast = added.mock.calls[0]?.[0];
    expect(toast?.title).toBe("Forgotten. It waits in Recently forgotten.");
    const undo = toast?.actionProps?.onClick as (() => void) | undefined;
    expect(undo).toBeDefined();
    await act(() => undo?.());
    await expect.element(screen.getByText("Borin waters the fern on the landing")).toBeVisible();
    expect(server.bin).toEqual([]);
  });
});
