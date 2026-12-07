import { useAtomValue } from "@effect/atom-react";
import { parsePillDesign, parsePillWave, waveFor } from "@t3tools/tessaya-shared/composerDictation";
import { AuthTessayaHandsHostScope, type EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { usePrimaryEnvironmentId } from "../state/environments";
import { useEnvironmentScope } from "../state/session";
import { tessayaWorkSessions } from "../state/tessayaWorkSessions";

const NO_DESKTOP_SETTINGS = Atom.make(AsyncResult.initial<never>());

/** The pill design and waveform the environment's desktop uses (Settings → Appearance), Tessaya's own otherwise. */
export function useComposerPillLook(environmentId: EnvironmentId) {
  const primaryId = usePrimaryEnvironmentId();
  const hostHere = useEnvironmentScope(environmentId, AuthTessayaHandsHostScope);
  const hostAtHome = useEnvironmentScope(primaryId, AuthTessayaHandsHostScope);
  // Only a desktop's own session reads its settings: a remote thread takes this desktop's look rather than asking
  // a server that refuses every minute (7 Dec: 164 refusals in two hours on hive, 236 on onnyx).
  const source = hostHere ? environmentId : hostAtHome ? primaryId : null;
  const view = Option.getOrNull(
    AsyncResult.value(
      useAtomValue(
        source === null
          ? NO_DESKTOP_SETTINGS
          : tessayaWorkSessions.desktopSettingsQuery({ environmentId: source, input: {} }),
      ),
    ),
  );
  const shared = view?.effective ?? null;
  const design = parsePillDesign(view?.pending?.pillDesign ?? shared?.pillDesign);
  return {
    design,
    wave: waveFor(design, parsePillWave(view?.pending?.pillWaveform ?? shared?.pillWaveform)),
  };
}
