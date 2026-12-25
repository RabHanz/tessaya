// @effect-diagnostics nodeBuiltinImport:off globalJsonInEffect:off
/**
 * The desktop as a vessel of the one brain (SPINE-UNIFY S4): his sentence at the desk goes to `brainTurn` with the
 * shared tools, the tools the desktop offers through its hands, and, on his own machine, Claude Code's file tools.
 * The desktop sends only what it sees (his window, the persona he woke); memory, the conversation and his work are read here.
 */
import { resumeBody } from "./TessayaBody.ts";
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { AGENT_PROMPT, personaLine, turnPersonaOf } from "@t3tools/tessaya-shared/agentPrompt";
import { toneLine } from "@t3tools/tessaya-shared/expressionMap";
import type { AffectVariant } from "@t3tools/tessaya-contracts";
import { recordText } from "@t3tools/tessaya-shared/audit";
import { templateFrame } from "@t3tools/tessaya-shared/jobTemplates";
import { assistantFrame } from "@t3tools/tessaya-shared/osPack";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { R1Brain, type RoomToolSet } from "../home/R1Brain.ts";
import { MemoryViewer } from "./TessayaMemoryService.ts";
import { TessayaRecordService } from "./TessayaRecordService.ts";
import { readPack, readTemplates } from "./OperatingSystemPack.ts";
import { brainTurn, type ActOutcome, type TurnNotes } from "./TessayaBrain.ts";
import { TessayaTurn, inMockTurn, originOf, type TurnEnvelope } from "./TessayaTurn.ts";
import { Consent } from "./consent.ts";
import { VesselHands, vesselTools } from "./VesselHands.ts";
import { layerPresence, replyFor } from "./PersonaLayers.ts";
import { groupFor, groupTurn } from "./GroupTalk.ts";
import { DESK_DATA, walled } from "./turnWall.ts";
import type { DeskSaid } from "@t3tools/tessaya-shared/deskTurnStream";
import type { HandsBroker } from "@t3tools/tessaya-shared/remoteHands";
import { InputQuality, TessayaVoicePrint } from "@t3tools/tessaya-contracts";

const Speaker = Schema.Struct({
  kind: Schema.Literals(["owner", "saved", "guest", "unverified"]),
  personId: Schema.NullOr(Schema.String.check(Schema.isMaxLength(120))),
  verified: Schema.Boolean,
  inherited: Schema.Boolean,
  confidence: Schema.optional(Schema.NullOr(Schema.Number)),
  voiceIdOff: Schema.optional(Schema.Boolean),
  test: Schema.optional(Schema.Boolean),
  /** A guest's voiceprint for the people graph; kept only from the desktop app's own session (`deskTurnStream`). */
  print: Schema.optional(TessayaVoicePrint),
});

/** What the desktop sends with his sentence. */
export const DeskTurnBody = Schema.Struct({
  text: Schema.String.check(Schema.isMaxLength(4000)),
  /** What the desktop sees: his window, the persona he woke, how long since they spoke (`contextLine`). Data. */
  context: Schema.optional(Schema.String.check(Schema.isMaxLength(4000))),
  persona: Schema.optional(Schema.String.check(Schema.isMaxLength(80))),
  speaker: Schema.optional(Schema.NullOr(Speaker)),
  /** His spoken words with the recogniser's confidence, and that recogniser, for transcript repair (V-018). */
  words: Schema.optional(
    Schema.Array(
      Schema.Struct({
        text: Schema.String.check(Schema.isMaxLength(64)),
        p: Schema.NullOr(Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 }))),
      }),
    ).check(Schema.isMaxLength(200)),
  ),
  recogniser: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
  /** How his sound came in on that clip, measured on the desktop (tessaya-shared/inputQuality). */
  input: Schema.optional(InputQuality),
  project: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(200)))),
  /** This desktop's id in the device registry. */
  vessel: Schema.optional(Schema.String.check(Schema.isMaxLength(120))),
  timeZone: Schema.optional(Schema.String.check(Schema.isMaxLength(60))),
  /** The app in front ("excel.exe"), for his skills. */
  app: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(120)))),
  /** Where his turn runs: this machine's server, or the household's home server (SPINE-UNIFY §3). */
  placement: Schema.optional(Schema.Literals(["here", "home"])),
  /** The Claude Code binary his desktop is set to use, honoured only on his own machine. */
  claudeBinary: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
});
export type DeskTurnBody = typeof DeskTurnBody.Type;

/** What Claude Code itself may do on his own machine, as the desktop's sessions do today. */
const OWN_MACHINE_TOOLS = [
  "Read",
  "Glob",
  "Grep",
  "Edit",
  "Write",
  "Bash",
  "WebFetch",
  "WebSearch",
] as const;

/** The desk's turn, part by part, before the wall (`DESK_DATA`). */
export interface DeskData {
  /** How the owner wants a job framed, and the owner's job templates: with the turn, so the system text is anyone's. */
  readonly frame: string;
  /** Who answers, in its own manner (`personaLine`): composed here from the pack for every vessel. */
  readonly persona: string;
  /** What the desktop sees (`DeskTurnBody.context`). */
  readonly context: string;
  /** What was said. */
  readonly text: string;
  readonly memory: string;
  readonly feeling: string;
  readonly tone: AffectVariant | null;
  readonly notice: string;
  readonly privateBlock: string;
  readonly owner: string;
  readonly preferences: Readonly<Record<string, string>>;
  readonly conversation: ReadonlyArray<{ readonly role: string; readonly content: string }>;
  readonly notes: TurnNotes;
}

const deskData = (input: DeskData) =>
  [
    input.frame,
    input.persona,
    input.context,
    input.feeling,
    input.tone === null ? "" : toneLine(input.tone),
    input.owner,
    input.notes.work,
    input.notes.brain,
    input.notes.skills,
    input.notes.openers,
    input.notice,
    input.memory === "" ? "" : `What you remember (data): ${JSON.stringify(input.memory)}`,
    input.privateBlock,
    Object.keys(input.preferences).length === 0
      ? ""
      : `How he likes things (follow these): ${JSON.stringify(input.preferences)}`,
    input.conversation.length === 0
      ? ""
      : `The conversation so far: ${JSON.stringify(input.conversation.slice(-12))}`,
    `Said to you just now: ${JSON.stringify(input.text)}`,
  ]
    .filter((line) => line !== "")
    .join("\n");

/**
 * His sentence at the desk through the one brain, as her words stream. `ownMachine`: the caller is the desktop app on
 * this same machine, so Claude Code's file and command tools act on his files; from anywhere else they stay off.
 */
export const deskTurnStream = (
  body: DeskTurnBody,
  tools: RoomToolSet,
  ownMachine: boolean,
  /** The desktop's hands for this turn: this server's own, or the relay of the server it came through. */
  hands: HandsBroker | null,
  /** Who carried the words: the desktop itself, or an ask from his phone, the web bar or an agent (S6). */
  from: {
    readonly kind: TurnEnvelope["vessel"]["kind"];
    readonly origin: string;
    readonly tainted?: boolean;
  } = { kind: "desktop", origin: "desktop" },
) =>
  Stream.callback((queue: Queue.Queue<DeskSaid, Cause.Done>) =>
    Effect.gen(function* () {
      const brain = yield* R1Brain;
      const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
      const consent = Option.getOrNull(yield* Effect.serviceOption(Consent));
      const userdata = Option.isNone(config)
        ? NodeOS.homedir()
        : NodePath.dirname(config.value.dbPath);
      const pack = readPack(userdata);
      const personaOf = (turn: TurnEnvelope) => {
        const p = turnPersonaOf(pack.personas, turn.persona, body.project ?? null);
        return p === undefined ? "" : personaLine(p);
      };
      const turn: TurnEnvelope = {
        vessel: { kind: from.kind, id: body.vessel ?? from.kind },
        origin: from.origin,
        turnRef: NodeCrypto.randomUUID(),
        ...(from.tainted === true ? { tainted: true } : {}),
        text: body.text,
        ...(body.persona === undefined ? {} : { persona: body.persona }),
        speaker:
          body.speaker == null
            ? null
            : {
                kind: body.speaker.kind,
                personId: body.speaker.personId,
                verified: body.speaker.verified,
                inherited: body.speaker.inherited,
                ...(body.speaker.confidence === undefined
                  ? {}
                  : { confidence: body.speaker.confidence }),
                ...(body.speaker.voiceIdOff === true ? { voiceIdOff: true } : {}),
                ...(body.speaker.test === true ? { test: true } : {}),
              },
        // Only the desktop's own Voice ID files a voice: an ask from a phone, the web bar or an agent never does.
        ...(from.kind === "desktop" && body.speaker?.print !== undefined
          ? { print: body.speaker.print }
          : {}),
        ...(body.words === undefined ? {} : { words: body.words }),
        ...(body.recogniser === undefined ? {} : { recogniser: body.recogniser }),
        ...(body.input === undefined ? {} : { input: body.input }),
        project: body.project ?? null,
        ...(body.app === undefined ? {} : { app: body.app }),
        ...(body.timeZone === undefined ? {} : { timeZone: body.timeZone }),
        // Each turn is a fresh session, as on the room: standing memory comes with the turn.
        sessionless: true,
      };
      // One persona's answer; in a group, `groupNote` tells it who else is here and what they said this turn.
      const answer = Effect.fn("DeskTurn.answer")(function* (
        turn: TurnEnvelope,
        groupNote: string,
      ) {
        // A persona layer answers the whole turn itself, with her memory and every tool this turn has; nothing below
        // runs, so nothing is learned or recorded.
        const layered = yield* replyFor(
          turn,
          {
            tools,
            own: hands === null ? [] : vesselTools(hands, originOf(turn), consent),
            allowed: pack.personas.find((p) => p.id === turn.persona)?.tools ?? null,
            device: body.vessel,
          },
          groupNote,
        ).pipe((layer) =>
          hands === null ? layer : Effect.provideService(layer, VesselHands, hands),
        );
        if (layered !== null) {
          // Hers alone: the desktop plays it on headphones, or on speakers only while presence has him alone there.
          const speakers = (yield* layerPresence(turn.vessel.id)) === "alone";
          Queue.offerUnsafe(queue, { private: { speakers } });
          if (layered.affect !== undefined) Queue.offerUnsafe(queue, { affect: layered.affect });
          Queue.offerUnsafe(queue, layered.text);
          return layered.text;
        }
        return yield* brainAnswer(turn, groupNote);
      });
      const brainAnswer = (turn: TurnEnvelope, groupNote: string) =>
        brainTurn(
          {
            system: AGENT_PROMPT,
            // Her reply's tone: the desktop says it in that tone of his clone (`lineAffect`), as a layer's.
            tone: (tone) => Queue.offerUnsafe(queue, { affect: tone }),
            tools,
            device: body.vessel,
            hold: () => (call) => call,
            ...(ownMachine
              ? {
                  builtins: {
                    tools: OWN_MACHINE_TOOLS,
                    cwd: NodeOS.homedir(),
                    ...(body.claudeBinary === undefined || body.claudeBinary.trim() === ""
                      ? {}
                      : { binary: body.claudeBinary }),
                  },
                }
              : {}),
            gather: Effect.gen(function* () {
              const pipeline = yield* TessayaTurn;
              const begun = yield* pipeline
                .begin(turn)
                .pipe(Effect.provideService(MemoryViewer, "desktop"));
              return {
                turn,
                speaker: begun.speaker,
                names: pack.personas.map((p) => p.name),
                allowed: pack.personas.find((p) => p.id === turn.persona)?.tools ?? null,
                user: (notes: TurnNotes) =>
                  [
                    groupNote,
                    deskData(
                      walled(DESK_DATA, begun.speaker, {
                        frame: `${assistantFrame(pack)}${templateFrame(readTemplates(userdata))}`,
                        persona: personaOf(turn),
                        context: body.context ?? "",
                        text: body.text,
                        memory: begun.block,
                        feeling: begun.feeling,
                        tone: begun.tone,
                        notice: begun.notice ?? "",
                        privateBlock: begun.privateBlock,
                        owner: begun.owner ?? "",
                        preferences: begun.preferences,
                        conversation: begun.conversation.turns,
                        notes,
                      }),
                    ),
                  ]
                    .filter((l) => l !== "")
                    .join("\n"),
                readBefore: [],
                own: hands === null ? [] : vesselTools(hands, originOf(turn), consent),
                finish: Effect.fn("DeskTurn.finish")(function* (
                  reply: string,
                  outcomes: ReadonlyArray<ActOutcome>,
                  done: TurnEnvelope,
                ) {
                  yield* pipeline.end(done, { reply }).pipe(Effect.ignore, Effect.forkDetach);
                  const record = yield* Effect.serviceOption(TessayaRecordService);
                  if (Option.isSome(record) && !(yield* inMockTurn(done)))
                    yield* record.value
                      .append({
                        kind: from.kind,
                        actor: from.origin,
                        subject: `heard ${JSON.stringify(recordText(body.text, 160))}`,
                        outcome: outcomes.length === 0 ? "answered" : `acted ${outcomes.length}`,
                        detail: recordText(reply, 300),
                      })
                      .pipe(Effect.ignore);
                }),
              };
            }),
          },
          brain,
          (words) => Queue.offerUnsafe(queue, words),
          "session",
        ).pipe(
          // His yes for an act is asked through the same hands (R1Tools' card path).
          (turnEffect) =>
            hands === null ? turnEffect : Effect.provideService(turnEffect, VesselHands, hands),
          Effect.orElseSucceed(() => null),
        );
      // "carry on": a scene he paused on her body plays again, and she still answers
      yield* resumeBody(turn.text);
      const group = yield* groupFor(turn, pack.personas);
      if (group !== null) {
        const spoken = yield* groupTurn({
          turn,
          ...group,
          personas: pack.personas,
          speak: (speaker, line, first) => {
            Queue.offerUnsafe(queue, { persona: speaker.id });
            return answer(
              { ...turn, persona: speaker.id, group: { name: speaker.name, first } },
              line,
            );
          },
        });
        if (spoken.length === 0)
          Queue.offerUnsafe(queue, "Sorry, something went wrong on my side.");
        return yield* Queue.end(queue);
      }
      const said = yield* answer(turn, "");
      if (said === null) Queue.offerUnsafe(queue, "Sorry, something went wrong on my side.");
      yield* Queue.end(queue);
    }),
  );
