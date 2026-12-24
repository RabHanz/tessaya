import { jobMoments, type JobSnapshot } from "@t3tools/tessaya-shared/companion";
import type { PropState } from "@t3tools/tessaya-shared/expressionMap";

import type { DesktopMascot } from "./desktopMascot.ts";

/** A soul's mood as the spine answers a body that asks for its face (the voice door's `mood` read). */
export interface FeltMood {
  readonly label: string;
  readonly intensity: number;
  readonly props?: PropState;
  readonly brows?: boolean;
}

export const feltOf = (answer: unknown): FeltMood | null => {
  const v = (answer as { readonly value?: Readonly<Record<string, unknown>> | null } | null)?.value;
  if (typeof v?.["label"] !== "string" || typeof v["intensity"] !== "number") return null;
  return {
    label: v["label"],
    intensity: v["intensity"],
    ...(typeof v["props"] === "object" && v["props"] !== null
      ? { props: v["props"] as PropState }
      : {}),
    ...(typeof v["brows"] === "boolean" ? { brows: v["brows"] } : {}),
  };
};

/** One body on the desk wears its own soul's mood: the lead and each of the others by this same read. */
export const wearMood = async (
  body: Pick<DesktopMascot, "mood">,
  read: () => Promise<unknown>,
): Promise<FeltMood | null> => {
  const felt = feltOf(await read());
  if (felt !== null) body.mood(felt.label, felt.intensity, felt.props);
  return felt;
};

/** A job that finished, failed or waits for the owner shows on the soul who led it (`bodyOf` falls back to hers). */
export const reactToJobs = (
  prev: ReadonlyArray<JobSnapshot> | null,
  next: ReadonlyArray<JobSnapshot>,
  bodyOf: (lead: string | undefined) => Pick<DesktopMascot, "react">,
): void => {
  for (const { moment, lead } of jobMoments(prev, next)) bodyOf(lead).react(moment);
};
