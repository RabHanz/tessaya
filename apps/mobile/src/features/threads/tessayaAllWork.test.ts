import { RunId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { runFoldsToOpen } from "./tessayaAllWork.logic";

const run = (id: string) => RunId.make(id);
const fold = (id: string) => ({ type: "run-fold", runId: run(id) });

it("opens every shut group, older ones that load later too, but not one shut by hand", () => {
  const rows = [fold("a"), { type: "message" }, fold("b"), fold("c")];
  expect(runFoldsToOpen(rows, new Set(), new Set([run("b")]))).toEqual([run("a"), run("c")]);

  const opened = new Set([run("a"), run("c")]);
  expect(runFoldsToOpen(rows, opened, new Set([run("b")]))).toEqual([]);
  expect(runFoldsToOpen([fold("older"), ...rows], opened, new Set([run("b")]))).toEqual([
    run("older"),
  ]);
});
