// @effect-diagnostics globalJsonInEffect:off
/**
 * The Margin, his day, lists and reminders (tessaya-ops handoffs/margin-integration-2026-11-28.md), read live over its
 * MCP as one connector (Connectors.ts); nothing is copied here. Writes add and tick only. What The Margin pushes
 * (`announce`) she says on the vessel he is nearest, or leaves as a card on his phone. Every read, write and push is
 * one Record row of kind "margin". Only on the brain, which holds the token.
 */
import { DEFAULT_POLICY } from "@t3tools/tessaya-shared/initiative";
import { inQuietHours, quietHoursOf } from "@t3tools/tessaya-shared/comms";
import { OWNER_MEMBER_ID } from "@t3tools/tessaya-shared/household";
import {
  announceRoute,
  MARGIN_HOUSEHOLD,
  MARGIN_IDEMPOTENT,
  MARGIN_READS,
  MARGIN_WRITES,
  type MarginAnnounceKind,
  type MarginPriority,
} from "@t3tools/tessaya-shared/margin";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { HomeDevices } from "../home/HomeDevices.ts";
import { houseZone, isoIn } from "./houseZone.ts";
import {
  Connectors,
  connectorSecret,
  type ConnectorManifest,
  layerWith as connectorsLayerWith,
} from "./Connectors.ts";
import { readDndUntil, readQuietHours } from "./quietHours.ts";
import { expressOr } from "./TessayaExpression.ts";
import { TessayaPhoneInbox } from "./TessayaPhoneInbox.ts";
import { peopleHere, whereToSay } from "./TessayaPresence.ts";
import { TessayaRecordService } from "./TessayaRecordService.ts";

export const MARGIN_URL = "https://mcp.themarginapp.com/mcp";
/** The owner's Margin token in the brain's secrets (connector-<id>-<member>). */
export const MARGIN_TOKEN_SECRET = connectorSecret("margin", OWNER_MEMBER_ID);
const NAME = "The Margin";
/** A read's answer is cut here: one Margin week can be far longer than a voice turn needs. */
const DATA_MAX_CHARS = 8_000;

/** Who is asking: the turn's member (null: nobody known) and the vessel's label. */
export interface MarginActor {
  readonly member: string | null;
  readonly via: string;
  readonly rehearsal: boolean;
}

export interface MarginResult {
  readonly status: "ok" | "refused" | "error";
  readonly line: string;
  readonly data?: unknown;
}

export interface MarginAnnounce {
  readonly text: string;
  /** ISO time it is due; absent means now. */
  readonly due?: string;
  readonly priority?: MarginPriority;
  readonly kind?: MarginAnnounceKind;
  /** False only for what anyone in the room may hear; private by default. */
  readonly private?: boolean;
  /** The Margin's own id for the item, so a second push of it replaces the first card. */
  readonly id?: string;
}

export interface MarginAnnounceResult {
  readonly status: "spoken" | "carded" | "refused";
  readonly line: string;
}

export class TessayaMargin extends Context.Service<
  TessayaMargin,
  {
    readonly read: (
      actor: MarginActor,
      tool: string,
      args: Readonly<Record<string, unknown>>,
    ) => Effect.Effect<MarginResult>;
    readonly write: (
      actor: MarginActor,
      tool: string,
      args: Readonly<Record<string, unknown>>,
      reason: string,
    ) => Effect.Effect<MarginResult>;
    /** An item The Margin says is due for him: spoken, or a card. */
    readonly announce: (input: MarginAnnounce) => Effect.Effect<MarginAnnounceResult>;
  }
>()("t3/tessaya/TessayaMargin") {}

type Args = Readonly<Record<string, unknown>>;
const READS: ReadonlySet<string> = new Set(MARGIN_READS);
const WRITES: ReadonlySet<string> = new Set(MARGIN_WRITES);

const capped = (data: unknown): unknown => {
  const text = JSON.stringify(data) ?? "null";
  return text.length <= DATA_MAX_CHARS
    ? data
    : { truncated: true, firstPart: text.slice(0, DATA_MAX_CHARS) };
};

/** The Margin as one connector manifest: its reads, and its add-or-tick writes, some keyed (MARGIN_IDEMPOTENT). */
export const marginManifest = (url: string): ConnectorManifest => ({
  id: "margin",
  name: NAME,
  url,
  tools: Object.fromEntries([
    ...MARGIN_READS.map((t) => [t, { tag: "read" as const }]),
    ...MARGIN_WRITES.map((t) => [
      t,
      MARGIN_IDEMPOTENT.has(t)
        ? { tag: "write" as const, key: "idempotency_key" }
        : { tag: "write" as const },
    ]),
  ]),
});

const make = Effect.gen(function* () {
  const connectors = yield* Connectors;
  const record = yield* Effect.serviceOption(TessayaRecordService);

  const log = (entry: {
    readonly actor: string;
    readonly subject: string;
    readonly outcome: string;
    readonly detail?: string;
    readonly ref?: string;
  }) => (Option.isNone(record) ? Effect.void : record.value.append({ kind: "margin", ...entry }));

  const call = Effect.fn("TessayaMargin.call")(function* (
    actor: MarginActor,
    kind: "read" | "write",
    tool: string,
    args: Readonly<Record<string, unknown>>,
    reason: string | null,
  ) {
    if (!(kind === "read" ? READS : WRITES).has(tool))
      return {
        status: "refused",
        line: `${tool} is not something I do in ${NAME}: I read it, and add or tick things there.`,
      } satisfies MarginResult;
    // His own things there need him; the home's lists are anyone's at home.
    if (!MARGIN_HOUSEHOLD.has(tool) && actor.member !== OWNER_MEMBER_ID)
      return {
        status: "refused",
        line: `That part of ${NAME} is the owner's own; only he can reach it.`,
      } satisfies MarginResult;
    const sent: Record<string, unknown> = { ...args };
    if (tool === "add_shopping_item" && reason !== null) sent["reason"] = reason;
    if (tool === "capture") sent["source"] = `Tessaya via ${actor.via}`;
    // The home's lists are one, kept under the owner's connection whoever adds to them.
    const out = yield* connectors.call(
      { member: OWNER_MEMBER_ID, via: actor.via, rehearsal: actor.rehearsal },
      { connector: "margin", tool, args: sent, ...(reason === null ? {} : { reason }) },
    );
    return out.status === "ok" && kind === "read"
      ? ({ ...out, data: capped(out.data) } satisfies MarginResult)
      : ({ status: out.status, line: out.line } satisfies MarginResult);
  });

  const announce = Effect.fn("TessayaMargin.announce")(function* (input: MarginAnnounce) {
    const text = input.text.replace(/\s+/g, " ").trim().slice(0, 500);
    if (text === "")
      return { status: "refused", line: "Nothing to say." } satisfies MarginAnnounceResult;
    const now = yield* Clock.currentTimeMillis;
    const due = input.due === undefined ? null : Date.parse(input.due);
    const zone = yield* houseZone();
    const quietSpec = (yield* readQuietHours) ?? quietHoursOf(DEFAULT_POLICY.quietHours, zone);
    const quiet = inQuietHours(now, quietSpec) || (yield* readDndUntil(OWNER_MEMBER_ID)) !== null;
    const vessel = yield* whereToSay(OWNER_MEMBER_ID, null, "reminder");
    const others =
      vessel === null
        ? false
        : (yield* peopleHere(vessel)).some((p) => p.member !== OWNER_MEMBER_ID);
    const route = announceRoute({
      priority: input.priority ?? "normal",
      private: input.private !== false,
      dueAt: due !== null && Number.isFinite(due) ? due : null,
      now,
      quiet,
      vessel,
      othersThere: others,
    });
    const devices = yield* Effect.serviceOption(HomeDevices);
    let spoken = false;
    if (route.action === "speak" && Option.isSome(devices)) {
      const line =
        (yield* expressOr("msg.from", {
          facts: { from: `your ${NAME}`, text },
          plain: `From ${NAME}: ${text}`,
        }))?.text.slice(0, 600) ?? `From ${NAME}: ${text}`;
      spoken = yield* devices.value
        .command(route.vessel, { op: "say", text: line }, { who: "Tessaya", surface: "assistant" })
        .pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
    }
    const why = spoken ? null : route.action === "card" ? route.why : "the speaker did not take it";
    if (!spoken) {
      const inbox = yield* Effect.serviceOption(TessayaPhoneInbox);
      const when =
        due !== null && Number.isFinite(due)
          ? ` Due ${isoIn(due, zone).slice(0, 16).replace("T", " ")}.`
          : "";
      if (Option.isSome(inbox))
        yield* inbox.value.mirror({
          id: `margin-${(input.id ?? text).slice(0, 80)}`,
          title: `From ${NAME}`,
          detail: `${text}${when}`,
          buttons: ["OK"],
          yes: 0,
          cancel: 0,
        });
    }
    yield* log({
      actor: NAME,
      subject: `push ${input.kind ?? "reminder"}`,
      outcome: spoken ? "spoken" : "carded",
      ...(input.id === undefined ? {} : { ref: input.id.slice(0, 200) }),
      detail: spoken
        ? `said on ${route.action === "speak" ? route.vessel : ""}`
        : `card: ${why ?? ""}`,
    });
    return spoken
      ? ({ status: "spoken", line: "Said to him." } satisfies MarginAnnounceResult)
      : ({
          status: "carded",
          line: `Left as a card on his phone (${why}).`,
        } satisfies MarginAnnounceResult);
  });

  return TessayaMargin.of({
    read: Effect.fn("TessayaMargin.read")((actor: MarginActor, tool: string, args: Args) =>
      call(actor, "read", tool, args, null),
    ),
    write: Effect.fn("TessayaMargin.write")(
      (actor: MarginActor, tool: string, args: Args, reason: string) =>
        call(actor, "write", tool, args, reason),
    ),
    announce,
  });
});

/** Needs the Connectors service, which holds The Margin's manifest (marginManifest). */
export const layer = Layer.effect(TessayaMargin, make);

/** On its own Connectors, for a test against a mock Margin. */
export const layerWith = (url: string) =>
  layer.pipe(Layer.provide(connectorsLayerWith([marginManifest(url)])));
