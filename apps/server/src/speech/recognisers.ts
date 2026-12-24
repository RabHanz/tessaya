// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off
import * as NodeFS from "node:fs";

import {
  noteTime,
  pickRecogniser,
  turnAcross,
  type RecogniserState,
} from "@t3tools/tessaya-voice/recognisers";
import {
  probeRecogniser,
  recogniserQueue,
  recogniserTurn,
} from "@t3tools/tessaya-voice/recogniserTurn";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

/** Past its time and still busy for this long, a recogniser is stuck, not slow. */
const STUCK_MS = 60_000;

/** What `text` brings within `ms`, else null; it is not stopped. */
const within = (text: Promise<string>, ms: number) =>
  new Promise<string | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    void text.then((words) => {
      clearTimeout(timer);
      resolve(words);
    });
  });

/** The recognisers a `url=tokenfile,...` list names; an entry whose token can't be read is left out. */
const named = (spec: string) =>
  spec
    .split(",")
    .filter((pair) => pair.trim() !== "")
    .flatMap((pair) => {
      const [url = "", file = ""] = pair.split("=").map((part) => part.trim());
      try {
        return [{ url, file, token: NodeFS.readFileSync(file, "utf8").trim() }];
      } catch {
        return [];
      }
    });

/** The same list as this server can use it, for its room loop's `R1_RECOGNIZERS`: that one stops on an unreadable token. */
export const sharedRecognisers = (spec: string) =>
  named(spec)
    .map((r) => `${r.url}=${r.file}`)
    .join(",");

/**
 * His recognisers (`TESSAYA_RECOGNIZERS=url=tokenfile,...`, the room's `R1_RECOGNIZERS` form), for phone and web
 * dictation: each recording goes to the quickest lately, and on to the next when one refuses or fails, as the room's
 * turns do. An empty list leaves dictation on this server's own model.
 */
export const recogniserPool = (spec: string) => {
  const list = named(spec);
  if (list.length === 0) return null;
  // shortcut: no health polling as the room has; a recogniser's speed is learnt from real dictations and the probes.
  let states: RecogniserState[] = list.map((r) => ({ url: r.url, queue: 0, recent: [] }));
  const tokenOf = (url: string) => list.find((r) => r.url === url)!.token;
  const timed = (url: string, ms: number) => {
    states = states.map((s) =>
      s.url === url ? { ...s, recent: noteTime(s.recent, ms, Date.now()) } : s,
    );
  };
  /** The room's own probe on one of them (`keepWarm`). */
  const probe = async (url: string) => {
    const ms = await probeRecogniser(url, tokenOf(url));
    if (ms !== null) timed(url, ms);
  };
  /** One recording across them. */
  const turn = (vocabulary: ReadonlyArray<string>) => {
    let failed = false;
    let on = "";
    const across = turnAcross(
      (tried) => {
        const chosen = pickRecogniser(states.filter((s) => !tried.has(s.url)));
        if (chosen === null) return null;
        on = chosen.url;
        return { url: on, turn: recogniserTurn(on, tokenOf(on), vocabulary) };
      },
      (url, ms, didFail, next) => {
        // A failed one counts as very slow, so later recordings leave it alone.
        timed(url, didFail ? 30_000 : ms);
        failed = didFail && next === null;
      },
      () => performance.now(),
    );
    /** Asked twice: this server's own freeze can cost one health answer. */
    const decoding = async () =>
      ((await recogniserQueue(on, tokenOf(on))) ?? (await recogniserQueue(on, tokenOf(on))) ?? 0) >
      0;
    /**
     * The words of a recording this many seconds long; null once every recogniser failed it, or the one on it has
     * stopped, so the caller decodes it itself. Late but still decoding is waited for: a cold model answers before
     * this server could load its own (about 1 GB, over 20 s).
     */
    const answer = async (seconds: number): Promise<string | null> => {
      const text = across.finish();
      // A whole recording decodes at about a tenth of real time there.
      let heard = await within(text, 4_000 + seconds * 250);
      for (let waited = 0; heard === null && waited < STUCK_MS; waited += 2_000) {
        const busy = await decoding();
        // Not busy can also mean it has just finished: its words are on the way.
        heard = await within(text, busy ? 2_000 : 250);
        if (!busy) break;
      }
      if (heard === null) {
        across.cancel();
        timed(on, 30_000);
      }
      return failed ? null : heard;
    };
    return { feed: across.feed, cancel: across.cancel, onPartial: across.onPartial, answer };
  };
  return { turn, probe, urls: list.map((r) => r.url) };
};

export type RecogniserPool = NonNullable<ReturnType<typeof recogniserPool>>;

/**
 * An idle model is moved out of memory, and the next dictation then took over 20 s (24 Dec). A probe each 5 minutes
 * keeps it in (measured: 0.22 % of one core), at start too, whether or not a Tessel is on for the room's own.
 */
export const keepWarm = (pool: RecogniserPool) =>
  Effect.forEach(
    pool.urls,
    (url) =>
      Effect.promise(() => pool.probe(url)).pipe(
        Effect.repeat(Schedule.spaced("5 minutes")),
        Effect.forkScoped,
      ),
    { discard: true },
  );

/** The recognisers take 16 kHz 16-bit PCM; the server's audio is 16 kHz float. */
export const toInt16 = (pcm: Float32Array) =>
  Int16Array.from(pcm, (x) => Math.max(-32768, Math.min(32767, Math.round(x * 32767))));
