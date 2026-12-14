/**
 * Acts her server holds until it knows who is speaking (recognition.ts's step-up, server half). The room runner holds
 * an act and the vessel's loop is told (`voice/stepup`); she asks once and answers `voice/stepup/done`. The same act
 * also waits as a card on the phone inbox, so nothing is lost when the voice can't settle it. Its own service, so the
 * device broker and the tool runner need not import each other.
 */
import { type Assurance, OWNER_MEMBER_ID } from "@t3tools/tessaya-shared/household";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import * as Schedule from "effect/Schedule";

import { TessayaPhoneInbox } from "../tessaya/TessayaPhoneInbox.ts";

/** What raising the turn to `assurance`, as `member`, does: the act runs. */
export type HeldRun = (raised: {
  readonly member: string | null;
  readonly assurance: Assurance;
}) => Effect.Effect<void>;

export interface HeldAct {
  readonly device: string;
  /** Her plain words for it, finishing "so she can …" on the card. */
  readonly what: string;
  /** The act however it was worded: a newer hold of it on the same device replaces this one and its card. */
  readonly key?: string;
  /** The raw call, behind the card's Details. */
  readonly details?: string;
  readonly member: string | null;
  readonly needs: Assurance;
  /** Also a card on the phone inbox; never for a replay. */
  readonly phone: boolean;
  /**
   * An act that always waits for his yes on a card (judgeToolCall asks), not only for knowing who spoke: its card asks
   * for that yes, and only the card releases it, as `needs` (above what any voice gives).
   */
  readonly card?: boolean;
  /** A card act he may answer "Always": this keeps his standing yes (only offered on his own turn). */
  readonly always?: Effect.Effect<void>;
  readonly run: HeldRun;
}

/** The loop's answer (`voice/stepup/done`). */
export interface StepUpDone {
  readonly act: string;
  readonly ok: boolean;
  /** "voice" (their reply verified them), "session" (already verified), "button" (S2 on that R1), "no answer". */
  readonly how: string;
  readonly member: string | null;
}

/**
 * How sure a settled step-up makes the turn (ACCOUNTS-IDENTITY-DESIGN §3.1): a voice verified on the session is A2;
 * a press of the R1's own button is presence, A1, and only on the R1 that held the act. Nothing else raises it.
 */
const stepUpLevel = (done: StepUpDone, heldOn: string, from: string): Assurance => {
  if (!done.ok || heldOn !== from) return 0;
  if (done.how === "voice" || done.how === "session") return 2;
  return done.how === "button" ? 1 : 0;
};

/** A held act with no card is let go after this; one with a card when the card expires unanswered. */
const HELD_MS = 120_000;
/**
 * How long `holdBriefly` waits for the vessel: one that already knows the voice settles at once (30 Nov, 19:41 UTC: in
 * 240 ms, while she told him the move waited for his yes on his phone and it had already failed).
 */
const SETTLE_MS = 1_500;

export class StepUps extends Context.Service<
  StepUps,
  {
    /** Holds the act: the vessel is told and the phone gets a card; the act id comes back. */
    readonly hold: (act: HeldAct) => Effect.Effect<string>;
    /**
     * Holds the act and gives the vessel a moment to settle it: `ran` is its outcome when it ran in that moment, so her
     * answer is what happened. Otherwise it still waits, and `late` gets the outcome whenever it runs.
     */
    readonly holdBriefly: <A>(
      act: Omit<HeldAct, "run">,
      run: (raised: Parameters<HeldRun>[0]) => Effect.Effect<A>,
      late: (outcome: A) => Effect.Effect<void>,
    ) => Effect.Effect<{ readonly id: string; readonly ran: Option.Option<A> }>;
    /** The vessel's answer, from the device that sent it: whether the act ran. */
    readonly settle: (device: string, done: StepUpDone) => Effect.Effect<boolean>;
    /** The vessel's owner (the device broker) is told of each held act, to ask on that device. */
    readonly listen: (
      onHold: (device: string, act: string) => Effect.Effect<void>,
    ) => Effect.Effect<void>;
  }
>()("t3/home/StepUps") {}

const make = Effect.gen(function* () {
  const inbox = yield* Effect.serviceOption(TessayaPhoneInbox);
  const held = new Map<string, HeldAct>();
  const listeners = new Set<(device: string, act: string) => Effect.Effect<void>>();

  /** Runs it once, whichever answer came first; later answers find nothing. */
  const release = Effect.fn("StepUps.release")(function* (
    id: string,
    raised: { readonly member: string | null; readonly assurance: Assurance },
  ) {
    const act = held.get(id);
    if (act === undefined) return;
    held.delete(id);
    if (Option.isSome(inbox)) yield* inbox.value.closePrompt(id);
    yield* act.run(raised);
  });

  const hold = Effect.fn("StepUps.hold")(function* (act: HeldAct) {
    const id = `stepup-${yield* Clock.currentTimeMillis}-${yield* Random.nextIntBetween(0, 1e6)}`;
    // Asked again, however worded: one card, the newest (18 Nov: the same connect piled up three cards).
    for (const [other, was] of held)
      if (act.key !== undefined && was.key === act.key && was.device === act.device) {
        held.delete(other);
        if (Option.isSome(inbox)) yield* inbox.value.closePrompt(other);
      }
    held.set(id, act);
    // A card act is not the voice's to settle, so the vessel is not asked who spoke.
    if (act.card !== true) for (const l of listeners) yield* l(act.device, id);
    if (Option.isSome(inbox) && act.phone) {
      const phone = inbox.value;
      yield* phone.mirror({
        id,
        ...(act.card === true
          ? {
              title: "Tessaya wants your yes",
              detail: `Can she ${act.what}?`,
              buttons:
                act.always === undefined ? ["Yes, do it", "No"] : ["Yes, do it", "No", "Always"],
              // Only a phone that may approve answers it, as the house's owner asks are.
              needs: "cloud-approve" as const,
            }
          : {
              title: "Is this you?",
              detail: `Confirm it's you so she can ${act.what}.`,
              buttons: ["Yes, it's me", "No"],
              // His yes stands for his voice, so his phone asks Face ID or its PIN first: anyone holding it is not him (13 Dec).
              ...(act.member === null || act.member === OWNER_MEMBER_ID
                ? { needs: "cloud-approve" as const }
                : {}),
            }),
        ...(act.details === undefined ? {} : { more: act.details }),
        yes: 0,
        cancel: 1,
      });
      // A yes on their own phone is their device at A2 (§3.1), and the yes a card act waited for; a no lets it go.
      yield* phone.promptAnswer(id).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("2 seconds"),
          // A newer ask for the same act closed this card: stop watching it.
          until: (a) => a !== null || !held.has(id),
        }),
        Effect.timeoutOption(`${yield* phone.cardLife} millis`),
        Effect.flatMap((answer) => {
          const always = Option.isSome(answer) && answer.value === 2 ? act.always : undefined;
          return always !== undefined || (Option.isSome(answer) && answer.value === 0)
            ? Effect.andThen(
                always ?? Effect.void,
                release(id, { member: act.member, assurance: act.card === true ? act.needs : 2 }),
              )
            : Effect.sync(() => void held.delete(id));
        }),
        Effect.ignore,
        Effect.forkDetach,
      );
    } else {
      yield* Effect.sleep(`${HELD_MS} millis`).pipe(
        Effect.andThen(Effect.sync(() => void held.delete(id))),
        Effect.forkDetach,
      );
    }
    return id;
  });

  const settle = Effect.fn("StepUps.settle")(function* (device: string, done: StepUpDone) {
    const act = held.get(done.act);
    if (act === undefined) return false;
    const level = stepUpLevel(done, act.device, device);
    // Not enough (no, a button for an act that needs a voice): the card on the phone still decides it.
    if (level < act.needs) return false;
    yield* release(done.act, { member: done.member ?? act.member, assurance: level });
    return true;
  });

  const holdBriefly = Effect.fn("StepUps.holdBriefly")(function* <A>(
    act: Omit<HeldAct, "run">,
    run: (raised: Parameters<HeldRun>[0]) => Effect.Effect<A>,
    late: (outcome: A) => Effect.Effect<void>,
  ) {
    const settled = yield* Deferred.make<A>();
    let answered = false;
    const id = yield* hold({
      ...act,
      run: (raised) =>
        Effect.flatMap(run(raised), (a) =>
          answered ? late(a) : Effect.asVoid(Deferred.succeed(settled, a)),
        ),
    });
    // Only a card's yes releases a card act, so there is nothing to wait for.
    const quick =
      act.card === true
        ? Option.none<A>()
        : yield* Deferred.await(settled).pipe(Effect.timeoutOption(`${SETTLE_MS} millis`));
    answered = true;
    // It may have run between the timeout and here; then it is still this answer's, not a late one.
    const ran =
      Option.isNone(quick) && Deferred.isDoneUnsafe(settled)
        ? Option.some(yield* Deferred.await(settled))
        : quick;
    return { id, ran };
  });

  return StepUps.of({
    hold,
    holdBriefly,
    settle,
    listen: Effect.fn("StepUps.listen")(function* (
      onHold: (device: string, act: string) => Effect.Effect<void>,
    ) {
      yield* Effect.sync(() => listeners.add(onHold));
    }),
  });
});

export const layer = Layer.effect(StepUps, make);
