/**
 * Her cards waiting for his yes, read from her brain's inbox (`baton.phone.call` "cards", the list his desktop shows).
 * One read for the whole app: the island counts them, Approvals shows them, and a new one is notified.
 */
import { useAtomValue } from "@effect/atom-react";
import { APPROVALS_HREF } from "@t3tools/tessaya-shared/island";
import type { PhonePrompt } from "@t3tools/tessaya-shared/phoneRelay";
import * as Notifications from "expo-notifications";
import { useEffect, useSyncExternalStore } from "react";
import { AppState } from "react-native";

import { tessayaEnvironmentIdAtom } from "../../../state/tessayaHousehold";
import { tessayaWorkSessions } from "../../../state/tessayaWorkSessions";
import { useAtomCommand } from "../../../state/use-atom-command";
import { vanishedOutcome, type CardOutcome } from "./approvals.logic";

/** As often as the phone page reads its list while open. */
const READ_MS = 20_000;

/** What waits, and what this phone saw settle (answered here, or gone while waiting), newest first. */
export interface ApprovalsView {
  readonly cards: ReadonlyArray<PhonePrompt>;
  /** When the list was last read (epoch ms): the clock its "minutes left" count from. */
  readonly at: number;
  readonly settled: ReadonlyArray<{ readonly card: PhonePrompt; readonly outcome: CardOutcome }>;
}
const SETTLED_KEEP = 8;
let view: ApprovalsView = { cards: [], at: 0, settled: [] };
const emit = (next: ApprovalsView) => {
  view = next;
  for (const l of listeners) l();
};
let readNow: () => void = () => undefined;
/** Approvals is on screen: a new card shows there, so it is not notified as well. */
let watching = false;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const useApprovals = () => useSyncExternalStore(subscribe, () => view);
export const useApprovalCards = () => useApprovals().cards;
/** He answered it here: it leaves the list and shows its outcome. A refusal leaves it waiting. */
export const settleCard = (card: PhonePrompt, outcome: CardOutcome) =>
  emit({
    at: view.at,
    cards: outcome.kind === "refused" ? view.cards : view.cards.filter((c) => c.id !== card.id),
    settled:
      outcome.kind === "refused"
        ? view.settled
        : [{ card, outcome }, ...view.settled].slice(0, SETTLED_KEEP),
  });
export const refreshApprovalCards = () => readNow();
export const setApprovalsOnScreen = (on: boolean) => {
  watching = on;
};

const notify = async (card: PhonePrompt) => {
  const allowed = await Notifications.getPermissionsAsync().catch(() => null);
  if (allowed?.granted !== true) return;
  await Notifications.scheduleNotificationAsync({
    content: { title: card.title, body: card.detail, data: { deepLink: APPROVALS_HREF } },
    trigger: null,
  }).catch(() => undefined);
};

/** Keeps the list read while the app is in front; mounted once, with the island. */
export function useApprovalCardsFeed() {
  const environmentId = useAtomValue(tessayaEnvironmentIdAtom);
  const call = useAtomCommand(tessayaWorkSessions.phoneCall, { reportFailure: false });
  const mayAct = useAtomValue(tessayaWorkSessions.phoneCall.permissionAtom(environmentId));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads her brain's inbox while the app is in front
  useEffect(() => {
    if (environmentId === null || !mayAct) return;
    // Cards already waiting at launch show on the island; only ones that arrive later are notified.
    let seen: Set<string> | null = null;
    const read = () =>
      void call({ environmentId, input: { op: "cards", args: {} } }).then((r) => {
        if (r._tag !== "Success" || !Array.isArray(r.value.value)) return;
        const next = r.value.value as ReadonlyArray<PhonePrompt>;
        if (seen !== null && !watching)
          for (const card of next) if (!seen.has(card.id)) void notify(card);
        seen = new Set(next.map((c) => c.id));
        const now = Date.now();
        const gone = view.cards.filter((c) => !next.some((n) => n.id === c.id));
        emit({
          at: now,
          cards: next,
          settled: [
            ...gone.map((card) => ({ card, outcome: vanishedOutcome(card, now) })),
            ...view.settled,
          ].slice(0, SETTLED_KEEP),
        });
      });
    readNow = read;
    read();
    // Also in the background while the system lets it run (Android), so a new card can be notified there.
    const timer = setInterval(read, READ_MS);
    const sub = AppState.addEventListener("change", (s) => s === "active" && read());
    return () => {
      clearInterval(timer);
      sub.remove();
      readNow = () => undefined;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- once per environment; the command is stable
  }, [environmentId, mayAct]);
}
