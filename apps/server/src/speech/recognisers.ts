// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeFS from "node:fs";

import {
  noteTime,
  pickRecogniser,
  turnAcross,
  type RecogniserState,
} from "@t3tools/tessaya-voice/recognisers";
import { recogniserTurn } from "@t3tools/tessaya-voice/recogniserTurn";

/**
 * His recognisers (`TESSAYA_RECOGNIZERS=url=tokenfile,...`, the room's `R1_RECOGNIZERS` form), for phone and web
 * dictation: each recording goes to the quickest lately, and on to the next when one refuses or fails, as the room's
 * turns do. Unreadable entries are left out; an empty list leaves dictation on this server's own model.
 */
export const recogniserPool = (spec: string) => {
  const list = spec
    .split(",")
    .filter((pair) => pair.trim() !== "")
    .flatMap((pair) => {
      const [url = "", file = ""] = pair.split("=");
      try {
        return [{ url: url.trim(), token: NodeFS.readFileSync(file.trim(), "utf8").trim() }];
      } catch {
        return [];
      }
    });
  if (list.length === 0) return null;
  // shortcut: no health polling or warm probes as the room has; a recogniser's speed is learnt from real dictations.
  let states: RecogniserState[] = list.map((r) => ({ url: r.url, queue: 0, recent: [] }));
  /** One recording across them; `failed` once every recogniser failed it, so the caller decodes it itself. */
  const turn = (vocabulary: ReadonlyArray<string>) => {
    let failed = false;
    const across = turnAcross(
      (tried) => {
        const chosen = pickRecogniser(states.filter((s) => !tried.has(s.url)));
        if (chosen === null) return null;
        const token = list.find((r) => r.url === chosen.url)!.token;
        return { url: chosen.url, turn: recogniserTurn(chosen.url, token, vocabulary) };
      },
      (url, ms, didFail, next) => {
        // A failed one counts as very slow, so later recordings leave it alone.
        states = states.map((s) =>
          s.url === url
            ? { ...s, recent: noteTime(s.recent, didFail ? 30_000 : ms, Date.now()) }
            : s,
        );
        failed = didFail && next === null;
      },
      () => performance.now(),
    );
    return Object.assign(across, { failed: () => failed });
  };
  return { turn, urls: list.map((r) => r.url) };
};

export type RecogniserPool = NonNullable<ReturnType<typeof recogniserPool>>;

/** The recognisers take 16 kHz 16-bit PCM; the server's audio is 16 kHz float. */
export const toInt16 = (pcm: Float32Array) =>
  Int16Array.from(pcm, (x) => Math.max(-32768, Math.min(32767, Math.round(x * 32767))));
