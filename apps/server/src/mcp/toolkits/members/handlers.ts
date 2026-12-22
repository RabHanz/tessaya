/** The members tools' handlers: thin; TessayaHousehold decides, by who is speaking on this turn. */
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import { bornFromAge, memberOfSpeaker, voiceAssurance } from "@t3tools/tessaya-shared/household";
import { TessayaHouseholdCallInput } from "@t3tools/tessaya-contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { TessayaRuntime } from "../../../tessaya/TessayaRpcHandlers.ts";
import { HouseholdCaller, TessayaHousehold } from "../../../tessaya/TessayaHousehold.ts";
import { TurnOrigin } from "../../../tessaya/TessayaTurn.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";

const decodeInput = Schema.decodeUnknownOption(TessayaHouseholdCallInput);
/** A linked server's caller counts at most this sure: its own desktop session is A3 there, never the root. */
const PEER_MAX_ASSURANCE = 3;

const unavailable = new OrchestratorMcpFailure({
  code: "orchestration_error",
  message: "Members are not available on this server.",
});

type Args = Readonly<Record<string, unknown>>;

export const make = Effect.gen(function* () {
  const context = yield* TessayaRuntime;
  /** A spoken turn is its speaker at their voice's assurance; an agent outside a turn is a service acting for the owner. */
  const run = Effect.fn("MembersMcp.run")(function* (input: TessayaHouseholdCallInput) {
    if (context === null) return yield* unavailable;
    const origin = yield* TurnOrigin;
    const caller =
      origin === null
        ? { member: "owner", service: true, assurance: 0 as const, via: "an agent" }
        : {
            member: origin.member ?? memberOfSpeaker(origin.speaker ?? null),
            assurance: origin.assurance ?? voiceAssurance(origin.speaker ?? null),
            tainted: origin.tainted === true,
            via: `Tessaya via ${origin.label}`,
          };
    return yield* Effect.flatMap(TessayaHousehold, (h) => h.call(input)).pipe(
      Effect.provideService(HouseholdCaller, caller),
      Effect.provideContext(context),
    );
  });
  const id = (input: Args) => String(input["id"] ?? "");
  return {
    members_list: McpToolAccess.reads(() => run({ op: "list" })),
    member_invite: McpToolAccess.writes((input: Args) =>
      Effect.flatMap(Clock.currentTimeMillis, (now) =>
        run({
          op: "invite",
          name: String(input["name"] ?? ""),
          role: input["role"] as "adult",
          // An age said aloud ("she's nine") is her birth date for growing up; a date said wins.
          ...(typeof input["born"] === "string"
            ? { born: input["born"] }
            : typeof input["age"] === "number"
              ? { born: bornFromAge(input["age"], now) }
              : {}),
          ...(typeof input["until"] === "string" ? { until: input["until"] } : {}),
        }),
      ),
    ),
    member_whoami: McpToolAccess.reads(() => run({ op: "whoAmI" })),
    member_limit: McpToolAccess.writes((input: Args) =>
      run({
        op: "setLimit",
        id: id(input),
        limit: input["limit"] === "messages" ? "messages" : "quiet",
        value: typeof input["value"] === "string" && input["value"] !== "" ? input["value"] : null,
      }),
    ),
    member_consent: McpToolAccess.writes((input: Args) =>
      run({ op: "consent", yes: input["yes"] === true }),
    ),
    member_set_role: McpToolAccess.writes((input: Args) =>
      run({ op: "setRole", id: id(input), role: input["role"] as "adult" }),
    ),
    member_remove: McpToolAccess.writes((input: Args) =>
      run({ op: "remove", id: id(input), ...(input["now"] === true ? { now: true } : {}) }),
    ),
    member_restore: McpToolAccess.writes((input: Args) => run({ op: "restore", id: id(input) })),
    member_rename: McpToolAccess.writes((input: Args) =>
      run({ op: "rename", id: id(input), name: String(input["name"] ?? "") }),
    ),
    member_preferences: McpToolAccess.reads((input: Args) =>
      run({ op: "preferences", id: id(input) }),
    ),
    member_preference_set: McpToolAccess.writes((input: Args) =>
      run({
        op: "setPreference",
        id: id(input),
        key: input["key"] as "name",
        value: typeof input["value"] === "string" && input["value"] !== "" ? input["value"] : null,
      }),
    ),
    member_vessel: McpToolAccess.writes((input: Args) =>
      run({
        op: "setVesselMember",
        vessel: String(input["vessel"] ?? ""),
        member: typeof input["id"] === "string" ? input["id"] : null,
      }),
    ),
    household_home_server: McpToolAccess.writes((input: Args) =>
      run({ op: "setHome", on: typeof input["on"] === "string" ? input["on"] : null }),
    ),
    // Only another of this home's servers: a member's data there is gone, so this server's vessels forget their voice.
    household_voice_forget: McpToolAccess.writes(
      (input: Args) =>
        Effect.gen(function* () {
          if (context === null) return yield* unavailable;
          const client = (yield* McpInvocationContext.McpInvocationContext).client;
          if (client?.linked !== true)
            return { ok: false, line: "Only another of this home's servers may ask this." };
          yield* Effect.flatMap(TessayaHousehold, (h) =>
            h.forgetVoiceHere(String(input["member"] ?? "")),
          ).pipe(Effect.provideContext(context));
          return { ok: true, line: "Forgotten here." };
        }),
      { linkedCallers: "allowed" },
    ),
    // Only another of this home's servers, over its link: the caller it carries is believed from a linked server alone.
    household_peer: McpToolAccess.writes(
      (input: Args) =>
        Effect.gen(function* () {
          if (context === null) return yield* unavailable;
          const client = (yield* McpInvocationContext.McpInvocationContext).client;
          if (client?.linked !== true)
            return { status: "refused", line: "Only another of this home's servers may ask this." };
          const request = decodeInput(input["input"]);
          if (Option.isNone(request))
            return { status: "refused", line: "That request is not valid." };
          const level = Number(input["assurance"]);
          return yield* Effect.flatMap(TessayaHousehold, (h) => h.callHere(request.value)).pipe(
            Effect.provideService(HouseholdCaller, {
              member: typeof input["member"] === "string" ? input["member"] : null,
              service: input["service"] === true,
              assurance: (Number.isInteger(level)
                ? Math.max(0, Math.min(level, PEER_MAX_ASSURANCE))
                : 0) as 0 | 1 | 2 | 3,
              tainted: input["tainted"] === true,
              via: `${String(input["via"] ?? "someone").slice(0, 80)} on ${client.label ?? "a linked server"}`,
              heard: input["heard"] === true,
            }),
            Effect.provideContext(context),
          );
        }),
      { linkedCallers: "allowed" },
    ),
  };
});
