import { msg } from "gt-react-native";

import { m } from "../../i18n/messages";
import {
  AuthOrchestrationOperateScope,
  type CloudSpeechModelId,
  type CloudSpeechProvider,
  type EnvironmentId,
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  type VoiceTranscriptionDestination,
} from "@t3tools/contracts";
import {
  cleanupDraftContext,
  getEnvironmentSpeechModels,
  getCloudSpeechKeys,
  getCloudSpeechModels,
  requireCloudSpeechKey,
  transcribeCloudPcm,
  getEnvironmentSpeechStatus,
  getEnvironmentSpeechStreamUrl,
  postProcessEnvironmentTranscript,
  transcribeEnvironmentPcm,
  VoiceTranscriptionError,
  type VoiceDraftSnapshot,
} from "@t3tools/client-runtime/voice-input";
import { FetchHttpClient, type HttpClient } from "effect/http";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { effectiveSpeechLanguage } from "@t3tools/shared/speech";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Atom, AsyncResult, AtomRegistry } from "effect/reactivity";
import { requireOptionalNativeModule } from "expo";
import { fetch as expoFetch } from "expo/fetch";

import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import { environmentSession, sessionHasScope } from "../../state/session";
import { tessayaEnvironmentIdAtom } from "../../state/tessayaHousehold";
import { connectionAtomRuntime } from "../../connection/runtime";
import { uuidv4 } from "../../lib/uuid";
import { createEnvironmentTranscriber } from "./environmentTranscriber";
import { liveRecording, streamLiveCapture } from "./liveCapture";
import { readVoiceGrant, writeVoiceGrant, type VoiceGrant } from "./voiceGrantStorage";

const storedGrant = Atom.make(Effect.promise(readVoiceGrant)).pipe(Atom.keepAlive);
const choice = Atom.make<VoiceGrant | null | undefined>(undefined).pipe(Atom.keepAlive);
export const voiceGrantAtom = Atom.make((get) => {
  const chosen = get(choice);
  if (chosen !== undefined) return chosen;
  return AsyncResult.getOrElse(get(storedGrant), () => null);
});

let choiceRevision = 0;

type CloudDestination = Extract<VoiceTranscriptionDestination, { kind: "cloud" }>;
/** OpenRouter has no default model, so a cloud choice without one is no choice at all. */
function cloudVoiceDestination(
  environmentId: EnvironmentId,
  provider: CloudSpeechProvider,
  model?: CloudSpeechModelId,
): CloudDestination | null {
  if (provider === "openrouter")
    return model ? { kind: "cloud", environmentId, provider, model } : null;
  return { kind: "cloud", environmentId, provider };
}

export function chooseVoiceDestination(
  environmentId: EnvironmentId | null,
  provider?: CloudSpeechProvider,
  model?: CloudSpeechModelId,
) {
  choiceRevision++;
  // A failed change must not leave the old destination armed in this session.
  appAtomRegistry.set(choice, null);
  const destination: VoiceTranscriptionDestination | null =
    environmentId === null
      ? null
      : provider
        ? cloudVoiceDestination(environmentId, provider, model)
        : { kind: "environment", environmentId };
  const grant: VoiceGrant | null = destination && { id: uuidv4(), destination };
  writeVoiceGrant(grant);
  appAtomRegistry.set(choice, grant);
}

export function pendingCloudVoiceChoice(
  id: EnvironmentId,
  provider: CloudSpeechProvider,
  model?: CloudSpeechModelId,
) {
  const revision = ++choiceRevision;
  return () => {
    if (revision === choiceRevision) chooseVoiceDestination(id, provider, model);
  };
}

const native = requireOptionalNativeModule<{
  decodeRecording?: (uri: string) => Promise<Uint8Array>;
}>("T3VoiceTranscription");
export const hasEnvironmentVoiceCapture = typeof native?.decodeRecording === "function";

const voiceConnections = (capability: "voiceTranscription" | "cloudVoiceTranscription") =>
  Atom.family((id: EnvironmentId) =>
    Atom.make((get) => {
      const environment = get(environmentPresentations.presentationAtom(id));
      if (
        !hasEnvironmentVoiceCapture ||
        environment?.connection.phase !== "connected" ||
        !environment.serverConfig?.environment.capabilities[capability] ||
        !sessionHasScope(
          get(environmentSession.sessionStateAtom(id)),
          AuthOrchestrationOperateScope,
        )
      )
        return null;
      return Option.getOrNull(get(environmentSession.preparedConnectionValueAtom(id)));
    }),
  );
export const voiceConnectionAtom = voiceConnections("voiceTranscription");
export const cloudVoiceConnectionAtom = voiceConnections("cloudVoiceTranscription");

// React Native's XMLHttpRequest fetch follows redirects. Expo's native transport honors redirect: "error".
export function runSpeech<A, E>(
  effect: Effect.Effect<A, E, HttpClient.HttpClient>,
  signal?: AbortSignal,
  canSend: () => boolean = () => true,
) {
  return Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, connectionAtomRuntime).pipe(
      Effect.flatMap((context) =>
        effect.pipe(
          Effect.provideService(FetchHttpClient.Fetch, async (url, options) => {
            if (signal?.aborted || !canSend())
              throw new VoiceTranscriptionError({
                code: "cancelled",
                message: m(msg("Your transcription choice changed.")),
              });
            return expoFetch(url, { ...options, redirect: "error" });
          }),
          Effect.provide(context),
        ),
      ),
    ),
    { signal },
  );
}
function environmentTranscriber(
  prepared: PreparedConnection,
  canSend: () => boolean,
  cloud?: CloudDestination,
) {
  const provider = cloud?.provider;
  const model = cloud?.provider === "openrouter" ? cloud.model : undefined;
  return createEnvironmentTranscriber({
    canSend,
    prepare: async (signal) => {
      if (provider) {
        await runSpeech(requireCloudSpeechKey(prepared, provider), signal, canSend);
        return "auto";
      }
      const status = await runSpeech(getEnvironmentSpeechStatus(prepared), signal, canSend);
      if (!status.supported)
        throw new VoiceTranscriptionError({ code: "unavailable", message: status.reason });
      if (status.state === "missing-model")
        throw new VoiceTranscriptionError({
          code: "unavailable",
          message: m(
            msg(
              "Install a transcription model for this environment in Settings → Voice, then try again.",
            ),
          ),
        });
      return status.languages
        ? effectiveSpeechLanguage(
            {
              languages: status.languages,
              supportsLanguageDetection: status.supportsLanguageDetection ?? false,
            },
            "auto",
          )
        : "auto";
    },
    decode: (uri) => {
      const live = liveRecording(uri);
      if (live) return Promise.resolve(live);
      if (!native?.decodeRecording)
        throw new VoiceTranscriptionError({
          code: "unavailable",
          message: m(msg("Update T3 Code to transcribe on an environment.")),
        });
      return native.decodeRecording(uri);
    },
    // The server's own speech stream (as web uses it); a cloud provider has none, so it uploads after.
    ...(provider
      ? {}
      : {
          stream: (signal: AbortSignal) =>
            streamLiveCapture({
              url: () => runSpeech(getEnvironmentSpeechStreamUrl(prepared), signal, canSend),
              signal,
              canSend,
            }),
        }),
    upload: async (pcm, signal) =>
      (
        await runSpeech(
          provider
            ? transcribeCloudPcm(
                prepared,
                provider,
                pcm,
                DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
                canSend,
                model,
              )
            : transcribeEnvironmentPcm(
                prepared,
                pcm,
                DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
                canSend,
              ),
          signal,
          canSend,
        )
      ).text,
  });
}

const speechAtom = <A, E>(
  id: EnvironmentId,
  read: (prepared: PreparedConnection) => Effect.Effect<A, E, HttpClient.HttpClient>,
  connectionAtom = voiceConnectionAtom,
) =>
  Atom.make((get) => {
    const prepared = get(connectionAtom(id));
    return prepared
      ? Effect.tryPromise({
          try: (signal) => runSpeech(read(prepared), signal),
          catch: (cause) =>
            new VoiceTranscriptionError({
              code: "unavailable",
              message: cause instanceof Error ? cause.message : String(cause),
            }),
        })
      : Effect.succeed(null);
  });

export const voiceSpeechStatusAtom = Atom.family((id: EnvironmentId) =>
  speechAtom(id, getEnvironmentSpeechStatus),
);
export const cloudVoiceKeysAtom = Atom.family((id: EnvironmentId) =>
  speechAtom(id, getCloudSpeechKeys, cloudVoiceConnectionAtom),
);
export const cloudVoiceModelsAtom = Atom.family((id: EnvironmentId | null) =>
  id === null
    ? Atom.make(Effect.succeed(null))
    : speechAtom(id, getCloudSpeechModels, cloudVoiceConnectionAtom),
);
export const voiceSpeechModelsAtom = Atom.family((id: EnvironmentId) =>
  speechAtom(id, (prepared) => getEnvironmentSpeechModels(prepared)),
);
// Fetched once for the model sheet; download progress polls the lighter list above.
export const voiceSpeechBenchmarksAtom = Atom.family((id: EnvironmentId) =>
  speechAtom(id, (prepared) => getEnvironmentSpeechModels(prepared, true)),
);

/** Which recogniser hears him: hers (his model, his words), another environment's, a cloud provider's, or the phone's own. */
export type VoiceEar = "tessaya" | "environment" | "cloud";

// null selects on-device; a grant with no usable transcriber must never fall back.
export const voiceRouteAtom = Atom.make((get) => {
  const grant = get(voiceGrantAtom);
  const registry = get.registry;
  const her = get(tessayaEnvironmentIdAtom);
  if (!grant) {
    // Tessaya: with no choice made, dictation goes to her ear, as her own turns do; the phone's recogniser only while
    // she is out of reach.
    const connection = her === null ? null : get(voiceConnectionAtom(her));
    if (her === null || connection === null) return null;
    return {
      live: true,
      ear: "tessaya" as VoiceEar,
      transcriber: environmentTranscriber(
        connection,
        () =>
          registry.get(voiceGrantAtom) === null &&
          registry.get(voiceConnectionAtom(her)) === connection,
      ),
      postProcess: cleanupOn(get, her, connection),
    };
  }
  const cloud = grant.destination.kind === "cloud" ? grant.destination : undefined;
  const connectionAtom = (cloud ? cloudVoiceConnectionAtom : voiceConnectionAtom)(
    grant.destination.environmentId,
  );
  const connection = get(connectionAtom);
  return {
    // Live words come from the environment's speech stream, which a cloud destination does not have.
    live: !cloud,
    ear: (cloud
      ? "cloud"
      : grant.destination.environmentId === her
        ? "tessaya"
        : "environment") as VoiceEar,
    transcriber:
      connection &&
      environmentTranscriber(
        connection,
        () => registry.get(voiceGrantAtom) === grant && registry.get(connectionAtom) === connection,
        cloud,
      ),
    postProcess: connection && cleanupOn(get, grant.destination.environmentId, connection),
  };
});

/**
 * His one dictation clean-up (Settings → Dictation clean-up), run by the environment that heard him: the desktop's
 * clean-up with his dictionary. Null while it is off there.
 */
function cleanupOn(get: Atom.AtomContext, id: EnvironmentId, prepared: PreparedConnection) {
  const settings = get(environmentPresentations.presentationAtom(id))?.serverConfig?.settings;
  if (settings?.dictationCleanup.enabled !== true) return null;
  return (transcript: string, draft: VoiceDraftSnapshot, signal: AbortSignal) =>
    runSpeech(
      postProcessEnvironmentTranscript(
        prepared,
        transcript,
        cleanupDraftContext(draft),
        {
          speechCustomWords: [],
          speechPostProcessingPrompt: { mode: "default", customInstructions: "" },
        },
        () => !signal.aborted,
      ),
      signal,
    ).then((result) => result.text);
}
