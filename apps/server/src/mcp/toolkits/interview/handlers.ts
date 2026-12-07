/** The interview tool's handler: thin; TessayaInterview runs the mock, as the turn's member and with his words. */
import { memberOfSpeaker, OWNER_MEMBER_ID } from "@t3tools/tessaya-shared/household";
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { TessayaRuntime } from "../../../tessaya/TessayaRpcHandlers.ts";
import {
  TessayaInterview,
  type InterviewActor,
  type InterviewOp,
} from "../../../tessaya/TessayaInterview.ts";
import { TurnOrigin } from "../../../tessaya/TessayaTurn.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";

const unavailable = new OrchestratorMcpFailure({
  code: "orchestration_error",
  message: "The interview coach is not available on this server.",
});

const actorNow = Effect.gen(function* () {
  const origin = yield* TurnOrigin;
  // An agent outside a turn is nobody's voice: a mock interview is his alone.
  if (origin === null) return null;
  return {
    member:
      origin.member !== undefined
        ? origin.member
        : origin.speaker != null
          ? memberOfSpeaker(origin.speaker)
          : OWNER_MEMBER_ID,
    via: origin.label,
    rehearsal: origin.rehearsal === true,
    hisVoice: origin.hisVoice === true,
    heard: origin.speaker != null,
    said: origin.said ?? "",
  } satisfies InterviewActor;
});

export const make = Effect.gen(function* () {
  const context = yield* TessayaRuntime;
  return {
    interview: McpToolAccess.writes((input: { readonly op: InterviewOp; readonly job?: string }) =>
      Effect.gen(function* () {
        if (context === null) return yield* unavailable;
        const actor = yield* actorNow;
        if (actor === null)
          return {
            status: "refused",
            say: "A mock interview is his own, by voice or his own app.",
          };
        return yield* Effect.flatMap(TessayaInterview, (i) => i.act(actor, input)).pipe(
          Effect.provideContext(context),
        );
      }),
    ),
  };
});
