/**
 * Approvals: her cards waiting for his yes, the same ones her desktop window shows, answered here in place. A risky yes
 * asks for his Face ID or PIN first (her brain checks it), and each answered or lapsed card keeps its outcome on screen.
 */
import { useAtomValue } from "@effect/atom-react";
import type { PhonePrompt } from "@t3tools/tessaya-shared/phoneRelay";
import * as Haptics from "expo-haptics";
import { T, useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { RefreshControl } from "../../../components/ui/RefreshControl";
import { ScreenScrollView } from "../../../components/ui/ScreenScrollView";
import { tessayaEnvironmentIdAtom } from "../../../state/tessayaHousehold";
import { tessayaWorkSessions } from "../../../state/tessayaWorkSessions";
import { useAtomCommand } from "../../../state/use-atom-command";
import { SettingsScreen } from "../../settings/components/SettingsScreen";
import { useListEndPadding } from "../layout/screenInsets";
import { UnlockSheet } from "../lock/UnlockSheet";
import {
  refreshApprovalCards,
  setApprovalsOnScreen,
  settleCard,
  useApprovals,
} from "./approvalCards";
import {
  minutesLeft,
  needsStepUp,
  otherButtons,
  outcomeOf,
  type CardOutcome,
} from "./approvals.logic";

export function ApprovalsRouteScreen() {
  const gt = useGT();
  const environmentId = useAtomValue(tessayaEnvironmentIdAtom);
  const mayAnswer = useAtomValue(tessayaWorkSessions.phoneCall.permissionAtom(environmentId));
  const call = useAtomCommand(tessayaWorkSessions.phoneCall, { reportFailure: false });
  const { cards, at, settled } = useApprovals();
  const endPadding = useListEndPadding();
  const [busy, setBusy] = useState<string | null>(null);
  const [notes, setNotes] = useState<Readonly<Record<string, string>>>({});
  const [stepping, setStepping] = useState<{ card: PhonePrompt; index: number } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the card feed this screen is open, so it does not notify too
  useEffect(() => {
    setApprovalsOnScreen(true);
    refreshApprovalCards();
    return () => setApprovalsOnScreen(false);
  }, []);

  const answer = async (card: PhonePrompt, index: number) => {
    if (environmentId === null) return;
    setBusy(card.id);
    const r = await call({
      environmentId,
      input: { op: "cardAnswer", args: { id: card.id, index } },
    });
    setBusy(null);
    if (r._tag !== "Success") {
      setNotes((n) => ({ ...n, [card.id]: gt("Her brain can't be reached. Try again.") }));
      return;
    }
    const outcome = outcomeOf(card, index, r.value.value);
    if (outcome.kind === "refused") {
      setNotes((n) => ({ ...n, [card.id]: outcome.line }));
      return;
    }
    if (outcome.kind === "approved")
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    settleCard(card, outcome);
  };
  const press = (card: PhonePrompt, index: number) => {
    if (busy !== null) return;
    if (needsStepUp(card, index)) setStepping({ card, index });
    else void answer(card, index);
  };

  return (
    <SettingsScreen title={gt("Approvals")}>
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-4 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: endPadding }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              refreshApprovalCards();
              setTimeout(() => setRefreshing(false), 600);
            }}
          />
        }
      >
        {environmentId === null ? (
          <Text className="text-foreground-muted">
            <T>Pair a computer to see what waits for your yes.</T>
          </Text>
        ) : !mayAnswer ? (
          <Text className="text-foreground-muted">
            <T>This phone is paired for viewing only, so it can't answer her.</T>
          </Text>
        ) : cards.length === 0 ? (
          <View className="items-center gap-2 py-16">
            <SymbolView
              name="checkmark.circle.fill"
              size={34}
              tintColorClassName="accent-icon-muted"
            />
            <Text textRole="body" className="font-t3-medium text-foreground">
              <T>Nothing is waiting for your yes</T>
            </Text>
            <Text className="max-w-72 text-center text-sm text-foreground-muted">
              <T>When she needs you, it shows here and at the top of every screen.</T>
            </Text>
          </View>
        ) : (
          cards.map((card) => (
            <WaitingCard
              key={card.id}
              card={card}
              now={at}
              busy={busy === card.id}
              locked={busy !== null}
              note={notes[card.id] ?? null}
              onPress={(index) => press(card, index)}
            />
          ))
        )}
        {settled.length === 0 ? null : (
          <View className="gap-2 pt-2">
            <Text textRole="footnote" className="px-1 uppercase text-foreground-muted">
              <T>Just now</T>
            </Text>
            {settled.map(({ card, outcome }) => (
              <SettledRow key={card.id} card={card} outcome={outcome} />
            ))}
          </View>
        )}
      </ScreenScrollView>
      {stepping === null ? null : (
        <UnlockSheet
          title={gt("Confirm it's you")}
          detail={stepping.card.detail}
          onCancel={() => setStepping(null)}
          onUnlocked={() => {
            const { card, index } = stepping;
            setStepping(null);
            void answer(card, index);
          }}
        />
      )}
    </SettingsScreen>
  );
}

function WaitingCard(props: {
  readonly card: PhonePrompt;
  readonly now: number;
  readonly busy: boolean;
  readonly locked: boolean;
  readonly note: string | null;
  readonly onPress: (index: number) => void;
}) {
  const { card } = props;
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const left = minutesLeft(card, props.now);
  const risky = card.needs === "cloud-approve";
  const others = otherButtons(card);
  return (
    <View className="gap-4 rounded-3xl bg-grouped-card p-5">
      <View className="flex-row items-center gap-2">
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: "#fcd34d" }} />
        <Text
          textRole="footnote"
          className="min-w-0 flex-1 text-foreground-muted"
          numberOfLines={1}
        >
          {card.on === undefined ? card.title : `${card.title} · ${card.on}`}
        </Text>
        {left === null ? null : (
          <Text textRole="footnote" className="text-foreground-muted">
            {gt("{count, plural, one {{count} min left} other {{count} min left}}", {
              count: left,
            })}
          </Text>
        )}
      </View>
      <Text className="text-[22px] leading-7 text-foreground">{card.detail}</Text>
      {card.more === undefined ? null : (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen(!open)}
          className="gap-2 active:opacity-65"
        >
          <View className="flex-row items-center gap-1.5">
            <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
              <T>What it would do</T>
            </Text>
            <SymbolView
              name={open ? "chevron.up" : "chevron.down"}
              size={11}
              tintColorClassName="accent-icon-muted"
            />
          </View>
          {open ? (
            <Text
              selectable
              className="rounded-xl bg-subtle px-3 py-2 font-mono text-xs text-foreground"
            >
              {card.more}
            </Text>
          ) : null}
        </Pressable>
      )}
      {props.note === null ? null : (
        <Text accessibilityLiveRegion="polite" className="text-sm text-danger">
          {props.note}
        </Text>
      )}
      <View className="gap-2.5">
        <Button
          tone="primary"
          fullWidth
          label={card.buttons[card.yes] ?? gt("Yes")}
          icon={risky ? { ios: "faceid", android: "lock" } : undefined}
          accessibilityHint={risky ? gt("Asks for Face ID or your PIN first") : undefined}
          loading={props.busy}
          disabled={props.locked && !props.busy}
          onPress={() => props.onPress(card.yes)}
        />
        <View className="flex-row gap-2.5">
          {[{ label: card.buttons[card.cancel] ?? gt("No"), index: card.cancel }, ...others].map(
            (b) => (
              <View key={b.index} className="flex-1">
                <Button
                  tone="secondary"
                  fullWidth
                  label={b.label}
                  disabled={props.locked}
                  onPress={() => props.onPress(b.index)}
                />
              </View>
            ),
          )}
        </View>
      </View>
    </View>
  );
}

function SettledRow(props: { readonly card: PhonePrompt; readonly outcome: CardOutcome }) {
  const gt = useGT();
  const { kind } = props.outcome;
  const line =
    kind === "approved"
      ? gt("Approved. She's doing it now.")
      : kind === "declined"
        ? gt("Declined. Nothing was done.")
        : kind === "expired"
          ? gt("Expired before an answer. Ask her again if it still matters.")
          : gt("Answered somewhere else.");
  return (
    <View className="flex-row items-center gap-3 rounded-2xl bg-grouped-card px-4 py-3 opacity-80">
      <SymbolView
        name={kind === "approved" ? "checkmark.circle.fill" : "xmark.circle.fill"}
        size={20}
        tintColorClassName={kind === "approved" ? "accent-success" : "accent-icon-muted"}
      />
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="text-[15px] text-foreground" numberOfLines={2}>
          {props.card.detail}
        </Text>
        <Text textRole="footnote" className="text-foreground-muted">
          {line}
        </Text>
      </View>
    </View>
  );
}
