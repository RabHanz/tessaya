// @effect-diagnostics nodeBuiltinImport:off globalTimers:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { it as effectIt } from "@effect/vitest";
import { WARM_CLIP } from "@t3tools/tessaya-voice/recogniserTurn";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { keepWarm, recogniserPool, sharedRecognisers, toInt16 } from "./recognisers.ts";

/** A pretend recogniser: how long a turn takes it (null: never), whether it still answers, and what it was sent. */
const recogniser = { decodeMs: 0 as number | null, up: true };
let turns: Array<{ url: string; samples: number }> = [];
let decoding = 0;
class FakeSocket extends EventTarget {
  binaryType = "";
  readonly url: string;
  private samples = 0;
  constructor(url: string) {
    super();
    this.url = url;
    queueMicrotask(() => recogniser.up && this.dispatchEvent(new Event("open")));
  }
  private say(message: object) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) }));
  }
  send(data: string | Uint8Array) {
    if (typeof data !== "string") return void (this.samples += data.byteLength / 2);
    const { cmd } = JSON.parse(data) as { cmd: string };
    if (cmd === "health") queueMicrotask(() => this.say({ ev: "health", queue: decoding }));
    if (cmd === "begin") decoding += 1;
    if (cmd !== "end") return;
    turns.push({ url: this.url, samples: this.samples });
    const text = () => {
      decoding -= 1;
      this.say({ ev: "text", text: "hello" });
    };
    if (recogniser.decodeMs === 0) queueMicrotask(text);
    else if (recogniser.decodeMs !== null) setTimeout(text, recogniser.decodeMs);
  }
  close() {
    this.dispatchEvent(new Event("close"));
  }
}
const poolOf = (urls: ReadonlyArray<string>) => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-recognisers-"));
  const token = NodePath.join(dir, "token");
  NodeFS.writeFileSync(token, "t");
  try {
    return recogniserPool(urls.map((url) => `${url}=${token}`).join(","))!;
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
};
const pretend = (over: Partial<typeof recogniser>) => {
  Object.assign(recogniser, { decodeMs: 0, up: true }, over);
  turns = [];
  decoding = 0;
  vi.stubGlobal("WebSocket", FakeSocket);
};
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("leaves dictation on this server when no recogniser is listed or its token is unreadable", () => {
  expect(recogniserPool("")).toBeNull();
  expect(recogniserPool("ws://127.0.0.1:9=/nonexistent/token")).toBeNull();
  // The room loop stops on an unreadable token, so it is given only the ones that read.
  expect(sharedRecognisers("ws://a=/nonexistent/token, ws://b = /dev/null")).toBe(
    "ws://b=/dev/null",
  );
});

it("says the recording failed once every recogniser has, so the server decodes it itself", async () => {
  const turn = poolOf(["ws://127.0.0.1:9"]).turn([]);
  turn.feed(new Int16Array(160));
  expect(await turn.answer(1)).toBeNull();
});

effectIt.effect(
  "keeps every recogniser warm with the room's clip, at start and each 5 minutes",
  () =>
    Effect.gen(function* () {
      pretend({});
      yield* keepWarm(poolOf(["ws://a", "ws://b"]));
      const probed = (count: number) =>
        Effect.promise(() => vi.waitFor(() => expect(turns).toHaveLength(count)));
      yield* TestClock.adjust(0);
      yield* probed(2);
      expect(turns.map((t) => t.url).toSorted()).toEqual(["ws://a", "ws://b"]);
      expect(turns.map((t) => t.samples)).toEqual([WARM_CLIP.length, WARM_CLIP.length]);
      yield* TestClock.adjust("4 minutes");
      expect(turns).toHaveLength(2);
      yield* TestClock.adjust("1 minute");
      yield* probed(4);
    }).pipe(Effect.scoped),
);

it("waits for a cold recogniser that is still decoding, and gives up on one that is gone or stuck", async () => {
  vi.useFakeTimers();
  /** What a one-second recording had brought after each of these times. */
  const said = async (over: Partial<typeof recogniser>, ...afterMs: ReadonlyArray<number>) => {
    pretend(over);
    const turn = poolOf(["ws://a"]).turn([]);
    turn.feed(new Int16Array(16_000));
    let answer: string | null | undefined;
    void turn.answer(1).then((words) => (answer = words));
    const seen: Array<string | null | undefined> = [];
    let at = 0;
    for (const ms of afterMs) {
      await vi.advanceTimersByTimeAsync(ms - at);
      at = ms;
      seen.push(answer);
    }
    return seen;
  };
  // 24 Dec: 20 s after a quiet spell; the server used to load its own model at 4 s.
  expect(await said({ decodeMs: 20_000 }, 19_000, 21_000)).toEqual([undefined, "hello"]);
  // No health at all is given up within seconds, a stuck one within about a minute.
  expect(await said({ up: false }, 8_000)).toEqual([null]);
  expect(await said({ decodeMs: null }, 60_000, 70_000)).toEqual([undefined, null]);
});

it("converts float audio to the recognisers' 16-bit samples, clipped", () => {
  expect([...toInt16(Float32Array.from([0, 0.5, -1, 1.5]))]).toEqual([0, 16384, -32767, 32767]);
});
