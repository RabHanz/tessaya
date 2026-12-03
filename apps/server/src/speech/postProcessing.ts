// @effect-diagnostics nodeBuiltinImport:off
import * as NodeOS from "node:os";

import type { EnvironmentSpeechPostProcessingRequest, ModelSelection } from "@t3tools/contracts";
import {
  cleanDictation,
  rewriteMessage,
  rewriteSystemPrompt,
} from "@t3tools/tessaya-shared/dictationCleanup";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { resolveSpeechPostProcessingModelSelection } from "@t3tools/shared/serverSettings";
import { biasTranscript } from "@t3tools/tessaya-shared/vocabulary";

import { R1Brain } from "../home/R1Brain.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { ordinaryHere } from "../tessaya/stylePairsStore.ts";
import { TessayaVocabulary } from "../tessaya/TessayaVocabulary.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { buildTranscriptionPostProcessingPrompt } from "../textGeneration/TranscriptionPostProcessing.ts";
import { applySpeechAliases, withServerWords } from "./customWords.ts";
import { DictationCleanupApi } from "./DictationCleanupApi.ts";
import { SpeechOperationError } from "./SpeechService.ts";

export class SpeechPostProcessing extends Context.Service<
  SpeechPostProcessing,
  {
    readonly process: (
      input: EnvironmentSpeechPostProcessingRequest,
    ) => Effect.Effect<{ readonly text: string }, SpeechOperationError>;
  }
>()("t3/speech/postProcessing/SpeechPostProcessing") {}

/** On his Claude plan the clean-up is Sonnet, as on the desktop (the Director, 16 Nov); another provider stays as chosen. */
const onPlan = (selection: ModelSelection): ModelSelection =>
  selection.model.startsWith("claude-") ? { ...selection, model: "claude-sonnet-5-5" } : selection;

const make = Effect.gen(function* () {
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const fileSystem = yield* FileSystem.FileSystem;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  // Optional so a layer without the key route (upstream's own tests) still cleans up on the plan.
  const cleanupApi = yield* Effect.serviceOption(DictationCleanupApi);
  const vocabulary = yield* Effect.serviceOption(TessayaVocabulary);
  // Her warm sessions on his plan: a fresh Claude process per clean-up took 3-7.6 s (3 Dec), a warm one about 1.3 s.
  const brain = yield* Effect.serviceOption(R1Brain);
  return SpeechPostProcessing.of({
    process: Effect.fn("SpeechPostProcessing.process")(
      function* (input) {
        if (input.transcript.trim().length === 0) return { text: input.transcript };
        const settings = yield* settingsService.getSettings;
        const options = withServerWords(input.options, settings.speechProjectCustomWords);
        const providers = yield* providerRegistry.getProviders;
        const { mode, customInstructions } = options.speechPostProcessingPrompt;
        // Providers run in a working directory; cleanup must not read a checkout.
        const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-voice-cleanup-" });
        const modelSelection = resolveSpeechPostProcessingModelSelection(settings, providers);
        const generate = (prompt: string, selection: ModelSelection) =>
          textGeneration
            .generateTranscriptionPostProcessing({ cwd, prompt, modelSelection: selection })
            .pipe(Effect.map((generated) => generated.transcription.trim()));
        const custom = mode === "custom" ? customInstructions.trim() : "";
        if (custom !== "") {
          const text = yield* generate(
            buildTranscriptionPostProcessingPrompt(
              custom,
              input.transcript,
              input.draft,
              options.speechCorrectionWord,
            ),
            modelSelection,
          );
          return {
            text:
              text.length > 0
                ? applySpeechAliases(text, options.speechCustomWords)
                : input.transcript,
          };
        }
        // The desktop's clean-up (prompt, checker, one retry) over his one dictionary; T3's list where the store is absent.
        const dictionary = Option.isSome(vocabulary)
          ? yield* vocabulary.value.read
          : options.speechCustomWords.map((w) => ({
              phrase: w.term,
              replacement: null,
              heard: w.aliases,
            }));
        // shortcut: the desktop's Spelling choice stays on the desktop, so this is the British default; carry it as a
        // server setting when anyone picks another.
        const system = rewriteSystemPrompt(dictionary);
        const context = {
          before: input.draft.text.slice(0, Math.max(0, input.draft.selection.start)),
        };
        // His own names put back first, as on the desktop.
        const raw = biasTranscript(input.transcript, dictionary, { ordinary: yield* ordinaryHere });
        const run = Effect.runPromiseWith(yield* Effect.context<never>());
        const cleaned = yield* Effect.promise(() =>
          cleanDictation({
            raw,
            mode: "default",
            level: "claude",
            dictionary,
            context,
            ask: (text, mode, refused) => {
              const message = rewriteMessage(text, mode, context, [], refused);
              const plan = onPlan(modelSelection);
              const fresh = generate(`${system}\n\n${message}`, plan);
              const warm =
                Option.isSome(brain) && plan.model.startsWith("claude-")
                  ? brain.value
                      .session({
                        system,
                        user: message,
                        tools: [],
                        run: () => Effect.succeed({ text: "No tools here.", isError: true }),
                        vessel: "dictation",
                        cue: () => undefined,
                        model: plan.model,
                        feature: "dictation-cleanup",
                        // No tools, and one folder for every clean-up so its warm sessions are reused.
                        builtins: { tools: [], cwd: NodeOS.tmpdir() },
                      })
                      .pipe(
                        Stream.mkString,
                        Effect.map((answer) => answer.trim()),
                        Effect.filterOrFail((answer) => answer.length > 0),
                        Effect.catch(() => fresh),
                      )
                  : fresh;
              // His plan first, his key only when the plan fails (the desktop's route).
              return run(
                warm.pipe(
                  Effect.filterOrFail((answer) => answer.length > 0),
                  Effect.catch(() =>
                    Option.isNone(cleanupApi)
                      ? Effect.fail("no key")
                      : cleanupApi.value
                          .cleanup({
                            system,
                            message: rewriteMessage(text, mode, context),
                            maxTokens: 64 + Math.ceil(text.length / 2),
                            refused,
                          })
                          .pipe(
                            Effect.flatMap((r) =>
                              r.configured ? Effect.succeed(r.text) : Effect.fail("no key"),
                            ),
                          ),
                  ),
                ),
              );
            },
          }),
        );
        if (cleaned.stage === "fallback")
          yield* Effect.logWarning("dictation clean-up fell back to the local text", {
            why: cleaned.why,
          });
        const text = applySpeechAliases(cleaned.text, options.speechCustomWords);
        // shortcut: only dictation that is cleaned up here can teach; one sent raw (clean-up off) does not.
        if (Option.isSome(vocabulary)) yield* vocabulary.value.noteDictated(text);
        return { text };
      },
      Effect.scoped,
      Effect.mapError((cause) => new SpeechOperationError({ operation: "post-processing", cause })),
    ),
  });
});

export const layer = Layer.effect(SpeechPostProcessing, make);
