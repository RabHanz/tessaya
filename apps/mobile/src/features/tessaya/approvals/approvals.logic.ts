import { PROMPT_EXPIRED, type PhonePrompt } from "@t3tools/tessaya-shared/phoneRelay";

/** What became of a card he answered here, or one that left the list while he looked. */
export type CardOutcome =
  | { readonly kind: "approved" | "declined" | "expired" | "gone" }
  /** Not taken: the server's reason, and the card still waits. */
  | { readonly kind: "refused"; readonly line: string };

/** A yes to a risky card (one only an approving device answers) asks for his Face ID or PIN first (REQ-25-141). */
export const needsStepUp = (card: PhonePrompt, index: number): boolean =>
  card.needs === "cloud-approve" && index !== card.cancel;

/** The server's reply to `cardAnswer`: true when taken, false when gone, else a line saying why not. */
export const outcomeOf = (card: PhonePrompt, index: number, reply: unknown): CardOutcome => {
  if (reply === true) return { kind: index === card.cancel ? "declined" : "approved" };
  if (reply === PROMPT_EXPIRED) return { kind: "expired" };
  if (typeof reply === "string") return { kind: "refused", line: reply };
  return { kind: "gone" };
};

/** A card that left the list without his answer here: it ran out of time, or was answered somewhere else. */
export const vanishedOutcome = (card: PhonePrompt, now: number): CardOutcome => ({
  kind: card.expiresAt !== undefined && card.expiresAt <= now ? "expired" : "gone",
});

/** Whole minutes left before the card expires, at least 1; null when the server did not say. */
export const minutesLeft = (card: PhonePrompt, now: number): number | null =>
  card.expiresAt === undefined ? null : Math.max(1, Math.ceil((card.expiresAt - now) / 60_000));

/** The buttons other than yes and no ("Always"), in the server's order. */
export const otherButtons = (card: PhonePrompt) =>
  card.buttons.flatMap((label, index) =>
    index === card.yes || index === card.cancel ? [] : [{ label, index }],
  );
