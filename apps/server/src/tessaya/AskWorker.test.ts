import { it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { expect } from "vite-plus/test";

import { R1Brain, type SessionToolTurn } from "../home/R1Brain.ts";
import { answerAsk, askVessel } from "./AskWorker.ts";
import { TessayaPhoneInbox } from "./TessayaPhoneInbox.ts";
import { TessayaRecordService } from "./TessayaRecordService.ts";
import { TessayaTurn, type TurnEnvelope } from "./TessayaTurn.ts";

const ask = (id: string, source: "phone" | "device", origin: string | null) => ({
  id,
  text: "what's in flight?",
  source,
  origin,
  hisVoice: false,
  persona: null,
  vessel: null,
  status: "taken" as const,
  createdAt: 0,
  expiresAt: 0,
  spoken: null,
  card: null,
  error: null,
});

effectIt.effect(
  "an ask from his phone, the R1 or an agent is answered by the one brain, and an agent's words are outside content",
  () =>
    Effect.gen(function* () {
      expect(askVessel(ask("p1", "phone", null))).toEqual({
        kind: "phone",
        origin: "phone",
        tainted: false,
      });
      expect(askVessel(ask("r1", "device", "R1"))).toMatchObject({ kind: "device", origin: "R1" });
      expect(askVessel(ask("mcp-a-1", "device", null))).toMatchObject({
        kind: "mcp",
        tainted: true,
      });

      const begun: Array<TurnEnvelope> = [];
      const answered: Array<[string, string]> = [];
      const sessions: Array<SessionToolTurn> = [];
      const asked = [
        ask("mcp-a-1", "device", null),
        // His own app's ask: the phone it was typed on is where the turn is, so "this phone" is that one.
        { ...ask("phone-1", "phone", "phone talk"), vessel: "iphone-abc" },
      ];
      yield* Effect.forEach(asked, (one) =>
        answerAsk(one, {
          specs: [],
          run: () => Effect.succeed({ text: "", isError: false }),
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(
              R1Brain,
              R1Brain.of({
                route: Effect.succeed("subscription"),
                subscription: () => Stream.empty,
                converse: () => Stream.empty,
                warm: () => Effect.void,
                session: (t) => (sessions.push(t), Stream.make("Two jobs are running.")),
              }),
            ),
            Layer.mock(TessayaTurn)({
              begin: (turn) =>
                Effect.sync(() => {
                  begun.push(turn);
                  return {
                    block: "",
                    feeling: "",
                    tone: null,
                    ids: [],
                    privateBlock: "",
                    conversation: { key: "household", turns: [] },
                    preferences: {},
                    who: { member: null, name: null },
                    speaker: { member: "owner", assurance: 2 as const, grants: null },
                  };
                }),
              end: () => Effect.succeed(null),
            }),
            Layer.mock(TessayaPhoneInbox)({
              answer: (id, spoken) => Effect.sync(() => (answered.push([id, spoken]), true)),
              fail: () => Effect.succeed(true),
            }),
            Layer.mock(TessayaRecordService)({ append: () => Effect.void as never }),
          ),
        ),
      );
      expect(answered).toEqual([
        ["mcp-a-1", "Two jobs are running."],
        ["phone-1", "Two jobs are running."],
      ]);
      expect(begun[0]).toMatchObject({ vessel: { kind: "mcp" }, tainted: true });
      expect(begun[1]).toMatchObject({ vessel: { kind: "phone", id: "iphone-abc" } });
      expect(begun[1]?.tainted).toBeUndefined();
      // Never Claude Code's file tools for an ask: the words were not his at his own machine.
      expect(sessions[0]!.builtins).toBeUndefined();
    }),
);
