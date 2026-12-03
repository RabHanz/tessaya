// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { expect, it } from "vite-plus/test";

import { recogniserPool, toInt16 } from "./recognisers.ts";

it("leaves dictation on this server when no recogniser is listed or its token is unreadable", () => {
  expect(recogniserPool("")).toBeNull();
  expect(recogniserPool("ws://127.0.0.1:9=/nonexistent/token")).toBeNull();
});

it("says the recording failed once every recogniser has, so the server decodes it itself", async () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-recognisers-"));
  const token = NodePath.join(dir, "token");
  NodeFS.writeFileSync(token, "t");
  try {
    const pool = recogniserPool(`ws://127.0.0.1:9=${token}`)!;
    const turn = pool.turn([]);
    turn.feed(new Int16Array(160));
    expect(await turn.finish()).toBe("");
    expect(turn.failed()).toBe(true);
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

it("converts float audio to the recognisers' 16-bit samples, clipped", () => {
  expect([...toInt16(Float32Array.from([0, 0.5, -1, 1.5]))]).toEqual([0, 16384, -32767, 32767]);
});
