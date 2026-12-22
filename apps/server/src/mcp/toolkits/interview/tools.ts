/**
 * His mock job interview with the interview coach he connected (TessayaInterview): one tool, its ops the interview's
 * own controls. His answer is the turn's own words, never retyped by the model.
 */
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool } from "effect/ai";

import { INTERVIEW_OPS } from "../../../tessaya/TessayaInterview.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const InterviewTool = Tool.make("interview", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
  success: Schema.Unknown,
  description:
    'His mock job interview, run by the interview coach he connected. "Interview me for <job>", "mock interview", "practise my <job> interview": op start, with `job` as he named it (left out when he names none: the coach takes its first job). While one runs, whatever he says is his answer: op answer, which sends his own words from this turn as he said them, and returns the marks and the interviewer\'s next line. "Pause", "hold on": pause. "Carry on", "go on", "I\'m ready": resume. "Repeat the question", "say that again", "what was the question": repeat. "End the interview", "stop the mock", "that\'s enough": end, which closes it with a short debrief. Say back the `say` it returns word for word and nothing more: never answer for him, hint, or mark him yourself.',
  parameters: Schema.Struct({
    op: Schema.Literals(INTERVIEW_OPS),
    job: Schema.optionalKey(
      Schema.String.annotate({ description: "The job he named, as he said it (start only)." }),
    ),
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true);

export const InterviewTools = [InterviewTool] as const;
