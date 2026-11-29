/**
 * Tessels, mirroring web's HardwareSettings: Tessaya's physical devices (the Agora R1 first), their status
 * and live controls, all through the server's `baton.devices.call`. Camera and restart are the owner kind.
 */
import { useAtomValue } from "@effect/atom-react";
import { phoneManifest, phoneValues } from "@t3tools/tessaya-shared/phoneDevice";
import { r1EasyAction, type R1UpdatesView } from "@t3tools/tessaya-shared/r1Firmware";
import {
  DEVICE_SPEAKER_OUTPUTS,
  R1_MOODS,
  type R1KeyBinding,
  type R1KeySlot,
  type TessayaDevicesCallResult,
  type DeviceTagAction,
  type DeviceView,
  type DevicesOverview,
  type R1Mood,
  type RegisteredDevice,
} from "@t3tools/tessaya-contracts";
import {
  DISPLAY_CHOICES,
  EYE_SCREENS,
  TONE_FAMILIES,
  KEY_NAMES,
  KEY_ROWS,
  MOOD_EYES,
  clock,
  deviceStatusLine,
  tesselHosts,
  toneFamilyOf,
  tesselName,
  tesselOffers,
  EYE_STYLE_CHOICES,
  eyeStyleLine,
  type TesselSeen,
  displayChoiceOf,
  displayLine,
  keyBindingFrom,
  keyBindingLine,
  keyChoiceOf,
  keyChoices,
  msText,
  speakerLine,
  tagActionLine,
  transportLine,
  when,
  btDeviceLabel,
  btKindNoun,
  displaySupported,
  outputLabels,
  OUTPUT_STATE_LINE,
  moveOutput,
  outputLabel,
  nextPrivateCap,
  privateCapLabel,
  privateClasses,
  scanLine,
} from "@t3tools/tessaya-shared/deviceView";
import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useState, type ReactNode } from "react";
import { Alert, Image, Pressable, StyleSheet, TextInput, View } from "react-native";
import { Path, Svg } from "react-native-svg";
import { useResolveClassNames } from "uniwind";

import { AppText as Text } from "../../components/ui/AppText";
import { useListEndPadding } from "../tessaya/layout/screenInsets";
import { ControlPill } from "../../components/ui/ControlPill";
import { Menu } from "../../components/ui/Menu";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { tessayaWorkSessions } from "../../state/tessayaWorkSessions";
import { useVisibleThreadShells } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsScreen } from "./components/SettingsScreen";
import { thisPhoneFacts } from "../tessaya/devices/thisPhone";
import { SettingsSection } from "./components/SettingsSection";
import { useEnvironments } from "../../state/environments";
import { connectedSettingsTargets } from "./settings-environment-filter";
import { BodiesSection } from "./BodiesSection";
import { R1SetupSection } from "./R1SetupSection";
import { Disclosure } from "../tessaya/layout/Disclosure";
import { VoiceEnrolCard } from "./VoiceEnrolCard";
import { WifiSection } from "./WifiSection";
import {
  PHONE_VESSEL_DEVICE,
  phoneRouteAvailable,
  setPhoneRoute,
  usePhoneRoute,
  usePhoneVessel,
  usePhoneVesselReady,
} from "../tessel/phoneRoute";
import { tessayaEnvironmentIdAtom } from "../../state/tessayaHousehold";
import { DEVICE, FLASH_TOOL } from "@t3tools/tessaya-shared/productNames";

const QUIET = { reportFailure: false } as const;
const INPUT_CLASS = "rounded-lg border border-border-subtle px-3 py-2 text-base text-foreground";
const REFRESH_MS = 5000;
/** While he reads for an R1 enrolment, so the card keeps up with his words. */
const ENROL_REFRESH_MS = 300;
const LEDS = [
  ["green", "Green"],
  ["red", "Red"],
  ["standby", "Standby"],
] as const;
const TAG_CHOICES: ReadonlyArray<readonly [string, string]> = [
  ["mute", "Mute"],
  ["unmute", "Unmute"],
  ...R1_MOODS.map((m) => [`mood:${m}`, `Eyes: ${m}`] as const),
];
type Kind = "read" | "act" | "owner";
type RoomBrain = "auto" | "api" | "subscription";
const ROOM_BRAINS = ["auto", "api", "subscription"] as const;
const ROOM_BRAIN_LABELS = {
  auto: "Automatic",
  api: "Anthropic API key",
  subscription: "Claude subscription",
} as const;
type Run = (
  kind: Kind,
  op: string,
  args: Record<string, unknown>,
  done?: (value: unknown) => string,
) => Promise<unknown>;

const reachableLine = (others: ReadonlyArray<string>) =>
  others.length === 0 ? "" : ` Also reachable from ${others.join(", ")}.`;

const lineOf = (v: unknown) =>
  typeof v === "object" && v !== null && "line" in v
    ? String((v as { line: unknown }).line)
    : "Done.";

export function SettingsHardwareRouteScreen() {
  // the household's devices on every connected server, with no server to pick (D-038); rows name their machine
  const selectedTargets = connectedSettingsTargets(useEnvironments().environments);
  const endPadding = useListEndPadding();
  // What each server hears, so a Tessel several servers reach (a bridged broker) shows once, on its primary host.
  const [seen, setSeen] = useState<ReadonlyMap<EnvironmentId, ReadonlyArray<TesselSeen>>>(
    new Map(),
  );
  const hosts = tesselHosts(
    selectedTargets.flatMap((e) => {
      const devices = seen.get(e.environmentId);
      return devices === undefined ? [] : [{ host: e.environmentId, devices }];
    }),
  );
  const report = (id: EnvironmentId, devices: ReadonlyArray<TesselSeen>) =>
    setSeen((was) =>
      JSON.stringify(was.get(id)) === JSON.stringify(devices) ? was : new Map(was).set(id, devices),
    );
  const labelOf = (id: EnvironmentId) =>
    selectedTargets.find((e) => e.environmentId === id)?.label ?? id;
  return (
    <SettingsScreen title="Tessels">
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: endPadding }}
      >
        {selectedTargets.length === 0 ? (
          <Text className="text-foreground-muted">Connect an environment to see its devices.</Text>
        ) : (
          selectedTargets.map((environment) => (
            <HardwareSections
              key={environment.environmentId}
              environmentId={environment.environmentId}
              roomBrain={environment.serverConfig.settings.roomBrain}
              label={selectedTargets.length > 1 ? environment.label : null}
              onSeen={report}
              owns={(deviceId) =>
                (hosts.get(deviceId)?.primary ?? environment.environmentId) ===
                environment.environmentId
              }
              alsoOn={(deviceId) => (hosts.get(deviceId)?.reachable ?? []).map(labelOf)}
            />
          ))
        )}
        <PhoneVesselSection />
      </ScreenScrollView>
    </SettingsScreen>
  );
}

/** "Reach her on this phone": the phone is a vessel of its own, so his headset's button talks to her anywhere. */
function PhoneVesselSection() {
  const route = usePhoneRoute();
  const chosen = route?.deviceId === PHONE_VESSEL_DEVICE ? null : route;
  const environmentId = useAtomValue(tessayaEnvironmentIdAtom);
  const ready = usePhoneVesselReady();
  const on = usePhoneVessel();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "phone vessel update",
    reportFailure: true,
  });
  if (!phoneRouteAvailable) return null;
  return (
    <SettingsSection title="This phone">
      <Row
        title="Reach her on this phone"
        description={
          on
            ? ready
              ? "On: press your headphones' button (AirPods too) to talk to her, at home or away."
              : "On: waiting for her machine to answer."
            : chosen !== null
              ? `On through a ${DEVICE} now: away from it, this phone talks to her by itself.`
              : `Press your headphones' button to talk to her, even with no ${DEVICE} near. Holds an audio session while on.`
        }
      >
        <ControlPill
          variant={on ? "pill" : "primary"}
          label={on ? "Turn off" : "Turn on"}
          disabled={!on && environmentId === null}
          onPress={() => {
            if (environmentId !== null)
              void updateSettings({ environmentId, input: { patch: { tessayaPhoneVessel: !on } } });
          }}
        />
      </Row>
    </SettingsSection>
  );
}

function MoodEyes({ mood }: { readonly mood: R1Mood }) {
  const color = String(
    StyleSheet.flatten(useResolveClassNames("text-foreground"))?.color ?? "currentColor",
  );
  return (
    <Svg width={44} height={20} viewBox="0 0 80 36" accessible={false}>
      {[...EYE_SCREENS, ...MOOD_EYES[mood]].map((mark, i) => (
        <Path
          // oxlint-disable-next-line react/no-array-index-key -- a fixed drawing; marks never reorder
          key={i}
          d={mark.d}
          fill={mark.fill ? color : "none"}
          stroke={color}
          strokeWidth={i < EYE_SCREENS.length ? 1.5 : 3}
          strokeLinecap="round"
          opacity={i < EYE_SCREENS.length ? 0.35 : 1}
        />
      ))}
    </Svg>
  );
}

function HardwareSections({
  environmentId,
  roomBrain,
  label,
  onSeen,
  owns,
  alsoOn,
}: {
  readonly environmentId: EnvironmentId;
  readonly roomBrain: RoomBrain;
  readonly label: string | null;
  readonly onSeen: (environmentId: EnvironmentId, devices: ReadonlyArray<TesselSeen>) => void;
  /** Whether this server is the device's primary host; another server's devices show there only. */
  readonly owns: (deviceId: string) => boolean;
  readonly alsoOn: (deviceId: string) => ReadonlyArray<string>;
}) {
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "room brain update",
    reportFailure: true,
  });
  const devicesCall = useAtomCommand(tessayaWorkSessions.devicesCall, QUIET);
  const homeCall = useAtomCommand(tessayaWorkSessions.homeCall, QUIET);
  const [view, setView] = useState<DevicesOverview | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  // This phone joins the device registry while he looks at his hardware (a stub until the phone companion lands).
  const publishPhone = (extra: ReadonlyArray<{ itemId: string; value: unknown }> = []) => {
    const facts = thisPhoneFacts();
    const manifest = phoneManifest(facts);
    return devicesCall({
      environmentId,
      input: {
        kind: "vessel",
        op: "publish",
        args: {
          deviceId: manifest.deviceId,
          manifest,
          values: [...phoneValues(facts), ...extra],
        },
      },
    });
  };
  const [reach, setReach] = useState<{ away: boolean; offered: boolean; line: string } | null>(
    null,
  );
  // Read once and after each change, not on every refresh: it asks the tunnel for its address.
  // Firmware updates from this server (R1Updates): each R1's line, including why one stopped.
  const [updatesView, setUpdatesView] = useState<R1UpdatesView | null>(null);
  const readReach = async () => {
    const result = await devicesCall({
      environmentId,
      input: { kind: "read", op: "reach", args: {} },
    });
    if (result._tag === "Success" && result.value.ok)
      setReach(result.value.value as { away: boolean; offered: boolean; line: string });
  };
  const readUpdates = async () => {
    const upd = await devicesCall({
      environmentId,
      input: { kind: "read", op: "updates", args: {} },
    });
    if (upd._tag === "Success" && upd.value.ok) setUpdatesView(upd.value.value as R1UpdatesView);
  };
  const refresh = async () => {
    void publishPhone();
    const result = await devicesCall({
      environmentId,
      input: { kind: "read", op: "list", args: {} },
    });
    if (result._tag === "Success" && result.value.ok) {
      const next = result.value.value as DevicesOverview;
      setView(next);
      onSeen(
        environmentId,
        next.devices.map((d) => ({ id: d.id, online: d.online, configured: d.configured })),
      );
    }
    // In memory on the server: an install's progress shows as it goes.
    await readUpdates();
  };
  const reading =
    view?.devices.some((d) => d.enrol?.phase === "reading" || d.enrol?.phase === "saving") === true;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the server's live device status while open
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- first read, then every few seconds while the screen is open (faster during an enrolment read); refresh closes over this environment
    void refresh();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- once per environment, like refresh
    void readReach();
    const timer = setInterval(() => void refresh(), reading ? ENROL_REFRESH_MS : REFRESH_MS);
    return () => clearInterval(timer);
  }, [environmentId, reading]);

  const run: Run = async (kind, op, args, done) => {
    if (busy) return null;
    setBusy(true);
    setNote("");
    const result = await devicesCall({ environmentId, input: { kind, op, args } });
    const reply: TessayaDevicesCallResult | null = result._tag === "Success" ? result.value : null;
    setNote(
      reply === null
        ? "Couldn’t reach this environment. Try again."
        : reply.ok
          ? (done ?? lineOf)(reply.value)
          : (reply.error ?? "That was not done."),
    );
    setBusy(false);
    await refresh();
    return reply?.ok === true ? reply.value : null;
  };

  const prefix = label === null ? "" : `${label} · `;
  const heard = view?.devices ?? [];
  const devices = heard.filter((d) => owns(d.id));
  return (
    <>
      <SettingsSection title={`${prefix}Your ${DEVICE}s`}>
        {view !== null && devices.length === 0 ? (
          <Row title={`No ${DEVICE} yet`} description="Add one below, or ask her to set one up." />
        ) : null}
        {devices.map((d, i) => (
          <Row
            key={d.id}
            divider={i > 0}
            title={`${tesselName(d)}${d.muted ? " · muted" : ""}${d.camera.armedUntil === null ? "" : " · camera on"}`}
            description={deviceStatusLine(d) + reachableLine(alsoOn(d.id))}
          />
        ))}
        {(updatesView?.devices ?? [])
          .filter((u) => owns(u.id))
          .map((u) => {
            const online = devices.find((d) => d.id === u.id)?.online === true;
            const recommended =
              updatesView?.releases.find((r) => r.recommended)?.version ??
              updatesView?.pinned ??
              null;
            const easy = r1EasyAction(online, u, recommended);
            return (
              <Row
                key={`fw-${u.id}`}
                divider
                title={`Firmware · ${u.id} · ${u.firmware ?? "not reported"}`}
                description={
                  easy.kind === "usb"
                    ? `It's offline. If it doesn't come back, plug it into a computer with the Tessaya desktop app or ${FLASH_TOOL} to repair it.`
                    : u.line
                }
              >
                {easy.kind === "update" || easy.kind === "busy" || easy.kind === "current" ? (
                  <ControlPill
                    variant="primary"
                    label={
                      easy.kind === "update"
                        ? `Update to ${easy.version}`
                        : easy.kind === "busy"
                          ? "Updating…"
                          : "Up to date"
                    }
                    accessibilityLabel="Update or repair"
                    disabled={busy || easy.kind !== "update"}
                    onPress={() =>
                      easy.kind === "update" &&
                      void run("owner", "update", { id: u.id, version: easy.version })
                    }
                  />
                ) : null}
                {u.hold === null ? null : (
                  <ControlPill
                    variant="pill"
                    label="Resume automatic updates"
                    accessibilityLabel="Resume automatic updates"
                    disabled={busy}
                    onPress={() => void run("owner", "updateHold", { id: u.id, version: null })}
                  />
                )}
                {/* A way back: the recent signed releases other than the one it runs. */}
                {online && easy.kind !== "busy"
                  ? (updatesView?.releases ?? [])
                      .filter((r) => r.version !== u.firmware && r.version !== recommended)
                      .slice(0, 3)
                      .map((r) => (
                        <ControlPill
                          key={r.version}
                          variant="pill"
                          label={`Install ${r.version}`}
                          accessibilityLabel={`Install ${r.version}`}
                          disabled={busy}
                          onPress={() =>
                            void run("owner", "update", { id: u.id, version: r.version })
                          }
                        />
                      ))
                  : null}
              </Row>
            );
          })}
        {view?.pending.map((p) => (
          <Row
            key={p.id}
            divider
            title={p.line}
            description="Waiting for your yes on your phone."
          />
        ))}
        {note === "" ? null : (
          <Text
            accessibilityLiveRegion="polite"
            className="px-4 pb-3 text-sm text-foreground-muted"
          >
            {note}
          </Text>
        )}
      </SettingsSection>

      {devices.map((d) => (
        <DeviceControls
          key={d.id}
          device={d}
          heading={devices.length > 1 ? tesselName(d) : null}
          registered={view?.registry?.find((r) => r.deviceId === d.id)}
          tags={view?.tags ?? []}
          busy={busy}
          run={run}
          prefix={prefix}
          environmentId={environmentId}
        />
      ))}

      <Disclosure
        title={`${prefix}Add a ${DEVICE}`}
        summary="Scan the code on its right eye, then give it your Wi-Fi."
        initiallyOpen={view !== null && devices.length === 0}
      >
        <R1SetupSection
          prefix={prefix}
          call={async (kind, op, args) => {
            const result = await devicesCall({ environmentId, input: { kind, op, args } });
            return result._tag === "Success" ? result.value : null;
          }}
          // Unknown until read: never ask twice by mistake.
          awayOffered={reach?.offered ?? true}
          onChanged={() => {
            void refresh();
            void readReach();
          }}
        />
      </Disclosure>

      <Disclosure
        title={`${prefix}Connection and brain`}
        summary="The broker, away from home, which brain answers, and its bodies."
      >
        <SettingsSection title="Connection">
          <Row
            title="Broker"
            description={
              view === null
                ? "Reading…"
                : view.broker.state === "off"
                  ? `No device is set up. Set up a ${DEVICE} below.`
                  : `${view.broker.state === "connected" ? "Connected to" : "Connecting to"} ${view.broker.host ?? "the broker"}.`
            }
          />
          {reach === null || view?.broker.host?.includes("this server") !== true ? null : (
            <Row divider title="Away from home" description={reach.line}>
              {[true, false].map((enabled) => (
                <ControlPill
                  key={String(enabled)}
                  variant={reach.away === enabled ? "primary" : "pill"}
                  label={enabled ? "On" : "Home only"}
                  accessibilityLabel={enabled ? "Away from home: on" : "Away from home: home only"}
                  disabled={busy}
                  onPress={() => {
                    const id = heard.find((d) => d.configured)?.id;
                    if (id !== undefined)
                      void run("owner", "away", { id, enabled }).then(() => readReach());
                  }}
                />
              ))}
            </Row>
          )}
        </SettingsSection>
        <SettingsSection title={`${prefix}Room brain`}>
          <Row
            title={ROOM_BRAIN_LABELS[roomBrain]}
            description={`Automatic uses your Anthropic key from Settings → APIs for the quickest answers, and your Claude subscription if the key fails. Changes apply from the next thing you say, on every ${DEVICE} this server answers.`}
          >
            {ROOM_BRAINS.map((way) => (
              <ControlPill
                key={way}
                variant={way === roomBrain ? "primary" : "pill"}
                label={ROOM_BRAIN_LABELS[way]}
                onPress={() =>
                  void updateSettings({ environmentId, input: { patch: { roomBrain: way } } })
                }
              />
            ))}
          </Row>
        </SettingsSection>

        <BodiesSection
          prefix={prefix}
          call={async (kind, op, args) => {
            const result = await devicesCall({ environmentId, input: { kind, op, args } });
            return result._tag === "Success" ? result.value : null;
          }}
          seat={async (tags) => {
            const result = await publishPhone([{ itemId: "body.tags", value: tags }]);
            return result._tag !== "Success" || !result.value.ok
              ? "Couldn’t reach this environment. Try again."
              : tags.length === 0
                ? "This phone is out of its body."
                : "Seated. If the tag is one of yours, this phone takes that body's settings.";
          }}
        />

        <SetupSection
          prefix={prefix}
          busy={busy}
          configured={heard.some((d) => d.configured)}
          onSave={async (args) => {
            setBusy(true);
            const result = await homeCall({
              environmentId,
              input: { kind: "act", op: "r1Setup", args },
            });
            setBusy(false);
            setNote(
              result._tag === "Success" && result.value.ok
                ? "Saved. The server connects to its broker within a few seconds."
                : result._tag === "Success"
                  ? (result.value.error ?? "That was not saved.")
                  : "Couldn’t reach this environment. Try again.",
            );
            await refresh();
          }}
        />
      </Disclosure>
    </>
  );
}

const soundSummary = (d: DeviceView) =>
  `${d.muted ? "Muted" : "Listening for its wake word"}${d.volume == null ? "" : ` · volume ${d.volume}`}.`;

function DeviceControls({
  device: d,
  heading,
  registered,
  tags,
  busy,
  run,
  prefix,
  environmentId,
}: {
  readonly device: DeviceView;
  /** Its name above its controls, when several Tessels share the page. */
  readonly heading: string | null;
  /** Its registry entry: its own manifest of what it offers. */
  readonly registered: RegisteredDevice | undefined;
  readonly tags: DevicesOverview["tags"];
  readonly busy: boolean;
  readonly run: Run;
  readonly prefix: string;
  readonly environmentId: EnvironmentId;
}) {
  const id = d.id;
  const off = busy || d.online !== true;
  const toneFamily = toneFamilyOf(registered);
  const [say, setSay] = useState("");
  const [picture, setPicture] = useState<{ at: string; dataUrl: string } | null>(null);
  const confirm = (title: string, body: string, action: string, onYes: () => void) =>
    Alert.alert(title, body, [
      { text: "Cancel", style: "cancel" },
      { text: action, style: "destructive", onPress: onYes },
    ]);

  return (
    <>
      {heading === null ? null : (
        <Text textRole="footnote" className="px-2 font-t3-medium text-foreground-muted">
          {heading}
        </Text>
      )}
      {tesselOffers(registered, "eye.") ? (
        <Disclosure
          title="Eyes"
          summary={d.mood === null ? "Pick a mood for its eyes." : `Showing ${d.mood}.`}
        >
          <SettingsSection>
            <Row
              title="Mood"
              description="Tap one to show it on its eyes now. Or ask her: “look happy”."
            >
              {R1_MOODS.map((mood) => (
                <Pressable
                  key={mood}
                  accessibilityRole="button"
                  accessibilityLabel={`Eyes: ${mood}`}
                  accessibilityState={{ selected: d.mood === mood, disabled: off }}
                  disabled={off}
                  onPress={() => void run("act", "eye", { id, mood })}
                  className={`w-[30%] min-w-24 grow items-center gap-1.5 rounded-xl py-2.5 ${d.mood === mood ? "bg-primary/15" : "bg-secondary"} ${off ? "opacity-50" : "active:opacity-65"}`}
                >
                  <MoodEyes mood={mood} />
                  <Text textRole="footnote" className="capitalize text-foreground">
                    {mood}
                  </Text>
                </Pressable>
              ))}
            </Row>
            <Row divider title="Style" description={eyeStyleLine(d)}>
              {EYE_STYLE_CHOICES.map(([value, label]) => (
                <ControlPill
                  key={value}
                  variant={value === (d.eyeStyle ?? "alive") ? "primary" : "pill"}
                  label={label}
                  disabled={off}
                  onPress={() => void run("act", "eyeStyle", { id, style: value })}
                />
              ))}
            </Row>
            <Row divider title="Screen" description={displayLine(d)}>
              {DISPLAY_CHOICES.map(([value, label]) => (
                <ControlPill
                  key={value}
                  variant={value === displayChoiceOf(d) ? "primary" : "pill"}
                  label={label}
                  disabled={off || !displaySupported(d.display)}
                  onPress={() => void run("act", "display", { id, set: value })}
                />
              ))}
              <ControlPill
                variant="pill"
                label="Set upright"
                disabled={off || !displaySupported(d.display)}
                onPress={() => void run("act", "display", { id, set: "calibrate" })}
              />
            </Row>
          </SettingsSection>
        </Disclosure>
      ) : null}
      <Disclosure title="Light and touch" summary="Its light, and a buzz to check the motor.">
        <SettingsSection>
          <Row title="Light" description="Set its light now.">
            {LEDS.map(([color, text]) => (
              <ControlPill
                key={color}
                variant="pill"
                label={text}
                disabled={off}
                onPress={() => void run("act", "led", { id, color })}
              />
            ))}
          </Row>
          <Row divider title="Vibration" description="One short buzz, to check the motor.">
            <ControlPill
              variant="pill"
              label="Test"
              disabled={off}
              onPress={() => void run("act", "vibrate", { id, ms: 150 })}
            />
          </Row>
        </SettingsSection>
      </Disclosure>
      <Disclosure title="Sound" summary={soundSummary(d)}>
        <SettingsSection>
          {tesselOffers(registered, "audio.volume") ? (
            <Row
              title="Volume"
              description={`${d.volume == null ? "" : `${d.volume} of 100. `}Or ask her: “speak up”, “too loud”, “normal volume”.`}
            >
              {(
                [
                  ["down", "Quieter"],
                  ["default", "Normal"],
                  ["up", "Louder"],
                ] as const
              ).map(([to, label]) => (
                <ControlPill
                  key={to}
                  variant="pill"
                  label={label}
                  disabled={off}
                  onPress={() => void run("act", "volume", { id, to })}
                />
              ))}
            </Row>
          ) : null}
          <View className="gap-2 border-t border-border-subtle px-4 py-3">
            <Text textRole="body" className="text-foreground">
              Say something
            </Text>
            <TextInput
              accessibilityLabel="What the device says"
              className={INPUT_CLASS}
              placeholderTextColorClassName="accent-foreground-muted"
              placeholder="Dinner is ready."
              maxLength={400}
              editable={!off}
              value={say}
              onChangeText={setSay}
            />
            <View className="flex-row">
              <ControlPill
                variant="primary"
                label="Say"
                disabled={off || say.trim() === ""}
                onPress={() =>
                  void run("act", "say", { id, text: say.trim() }).then((v) => {
                    if (v !== null) setSay("");
                  })
                }
              />
            </View>
          </View>
          <Row
            divider
            title="Mute"
            description={
              d.muted
                ? "Muted: it neither listens nor speaks."
                : "It listens for its wake word and answers."
            }
          >
            <ControlPill
              variant="pill"
              label={d.muted ? "Unmute" : "Mute"}
              disabled={off}
              onPress={() => void run("act", "mute", { id, muted: !d.muted })}
            />
          </Row>
          <Row
            divider
            title="Earcons"
            description="A soft sound when it starts listening and when it closes."
          >
            <ControlPill
              variant="pill"
              label={d.earcons ? "Turn off" : "Turn on"}
              disabled={off}
              onPress={() => void run("act", "earcons", { id, on: !d.earcons })}
            />
          </Row>
          <Row
            divider
            title="Talk over her"
            description="Any voice of your household stops her mid-sentence. Off: only her name or a stop phrase does."
          >
            <ControlPill
              variant="pill"
              label={d.talkOver !== false ? "Turn off" : "Turn on"}
              disabled={off}
              onPress={() => void run("act", "talkOver", { id, open: d.talkOver === false })}
            />
          </Row>
        </SettingsSection>
        {toneFamily === null ? null : (
          <SettingsSection title={`${prefix}Sounds`}>
            <Row title="Button sounds" description="The sound of a button or volume tap.">
              {TONE_FAMILIES.map(([value, label]) => (
                <ControlPill
                  key={value}
                  variant={value === toneFamily.value ? "primary" : "pill"}
                  label={label}
                  disabled={off}
                  onPress={() => void run("act", "set", { id, itemId: "tone.family", value })}
                />
              ))}
            </Row>
          </SettingsSection>
        )}
        <SettingsSection title={`${prefix}Voice`}>
          <Row title="Voice transport" description={transportLine(d)}>
            {d.revertAt === null ? null : (
              <ControlPill
                variant="primary"
                label="Keep"
                disabled={off}
                onPress={() => void run("act", "transportConfirm", { id })}
              />
            )}
            {d.transport === "inhouse" ? (
              <ControlPill
                variant="pill"
                label="Try Agora"
                disabled={off}
                onPress={() => void run("act", "transport", { id, transport: "agora" })}
              />
            ) : (
              <ControlPill
                variant="pill"
                label="Revert to in-house"
                disabled={busy}
                onPress={() => void run("act", "transportRevert", { id })}
              />
            )}
          </Row>
          <Row
            divider
            title="Voice ID"
            description={
              d.enrolling
                ? "Enrolling: read the sentences on the card aloud to the device."
                : "Teach the device your voice, through its own microphones."
            }
          >
            <ControlPill
              variant="pill"
              label={d.enrolling ? "Cancel" : "Enrol"}
              disabled={off}
              onPress={() => void run("act", "enrol", { id, cancel: d.enrolling })}
            />
          </Row>
          {d.enrol === null ? null : (
            <VoiceEnrolCard
              card={d.enrol}
              onClose={() => void run("act", "enrol", { id, cancel: true })}
              onRedo={() => void run("act", "enrol", { id, cancel: false })}
            />
          )}
        </SettingsSection>
        {d.speaker === null ? null : (
          <SpeakerSection
            device={d}
            busy={busy}
            run={run}
            prefix={prefix}
            environmentId={environmentId}
          />
        )}
      </Disclosure>
      <Disclosure
        title="Wi-Fi"
        summary="Add a network, like your phone's hotspot, and set their order."
      >
        <WifiSection
          device={d}
          busy={busy}
          run={run}
          prefix={prefix}
          environmentId={environmentId}
        />
      </Disclosure>
      <Disclosure title="Advanced" summary="Buttons, NFC tags, camera and diagnostics.">
        <TagsSection device={d} tags={tags} busy={busy} run={run} prefix={prefix} />

        <KeysSection
          device={d}
          busy={busy}
          run={run}
          prefix={prefix}
          environmentId={environmentId}
        />

        <SettingsSection title={`${prefix}Camera`}>
          <Row
            title={d.camera.armedUntil === null ? "Snapshot" : "Snapshot · camera on"}
            description={
              d.camera.armedUntil !== null
                ? `The camera is on until ${clock(d.camera.armedUntil)}, for one picture.`
                : (d.camera.line ??
                  "One picture, only when you ask. It is held in memory for 10 minutes and never stored.")
            }
          >
            {d.camera.shotAt === null ? null : (
              <ControlPill
                variant="pill"
                label="Show"
                disabled={busy}
                onPress={() =>
                  void run("owner", "cameraView", { id }, () => "").then((v) =>
                    setPicture(v as { at: string; dataUrl: string } | null),
                  )
                }
              />
            )}
            <ControlPill
              variant="pill"
              label="Take one"
              disabled={off || d.camera.armedUntil !== null}
              onPress={() => void run("owner", "camera", { id })}
            />
          </Row>
          {picture === null ? null : (
            <View className="gap-2 border-t border-border-subtle px-4 py-3">
              <Text textRole="footnote" className="text-foreground-muted">
                Taken {when(picture.at)}
              </Text>
              <Image
                source={{ uri: picture.dataUrl }}
                accessibilityLabel={`The ${DEVICE}'s camera picture`}
                className="aspect-[4/3] w-full rounded-lg"
              />
              <View className="flex-row">
                <ControlPill
                  variant="danger"
                  label="Delete now"
                  disabled={busy}
                  onPress={() =>
                    void run("owner", "cameraClear", { id }, () => "Deleted.").then(() =>
                      setPicture(null),
                    )
                  }
                />
              </View>
            </View>
          )}
        </SettingsSection>

        <SettingsSection title={`${prefix}Diagnostics`}>
          <Row
            title="Firmware update"
            description={
              d.ota === null
                ? `No update running${d.firmware === null ? "" : `; on ${d.firmware}`}. Updates come with the firmware work.`
                : `Last update: ${d.ota.line}`
            }
          />
          {d.stages.map((s) => (
            <Row
              key={s.name}
              divider
              title={s.name}
              description={`Last ${msText(s.lastMs)} · typical ${msText(s.p50Ms)} · ${s.samples} turns`}
            />
          ))}
          <Row divider title="Log" description="What the device said most recently.">
            <ControlPill
              variant="pill"
              label="Snapshot"
              disabled={off}
              onPress={() => void run("act", "diag", { id })}
            />
          </Row>
          {d.log.length === 0 ? null : (
            <View className="gap-1 px-4 pb-3">
              {d.log.slice(0, 15).map((l, i) => (
                <Text
                  // oxlint-disable-next-line react/no-array-index-key -- log lines can repeat exactly
                  key={`${l.at}-${i}`}
                  textRole="footnote"
                  numberOfLines={1}
                  className="font-mono text-foreground-muted"
                >
                  {clock(l.at)} {l.topic} {l.text}
                </Text>
              ))}
            </View>
          )}
          <Row divider title="Restart" description="Back in about half a minute.">
            <ControlPill
              variant="pill"
              label="Restart"
              disabled={off}
              onPress={() =>
                confirm(
                  `Restart ${id}?`,
                  "It stops listening while it restarts. In-house voice comes back on by itself.",
                  "Restart",
                  () => void run("owner", "reboot", { id }),
                )
              }
            />
          </Row>
          <Row
            divider
            title="New device key"
            description={`Sends the ${DEVICE} a new key over its link; the old one stops working once it uses the new one.`}
          >
            <ControlPill
              variant="pill"
              label="Rotate key"
              disabled={off}
              onPress={() =>
                confirm(
                  `New key for ${id}?`,
                  `It keeps working: the ${DEVICE} saves the new key and uses it from its next connection.`,
                  "Rotate key",
                  () =>
                    void run("owner", "rotate", { id, confirmed: false }).then((v) => {
                      const r = v as { status?: string; line?: string } | null;
                      // Something on another machine uses the key: one more yes.
                      if (r?.status === "confirm")
                        confirm(
                          `New key for ${id}?`,
                          r.line ?? "",
                          "Rotate anyway",
                          () => void run("owner", "rotate", { id, confirmed: true }),
                        );
                    }),
                )
              }
            />
          </Row>
          <Row
            divider
            title="Forget this device"
            description="Removes its settings and its key from this server."
          >
            <ControlPill
              variant="danger"
              label="Forget"
              disabled={busy}
              onPress={() =>
                confirm(
                  `Forget ${id}?`,
                  "Its key, broker and tag settings are removed from this server. Nothing on the device changes.",
                  "Forget",
                  () => void run("act", "forget", { id }),
                )
              }
            />
          </Row>
        </SettingsSection>
      </Disclosure>
    </>
  );
}

const actionOf = (choice: string, scene: string): DeviceTagAction | null =>
  choice === "mute" || choice === "unmute"
    ? { kind: choice }
    : choice.startsWith("mood:")
      ? { kind: "mood", mood: choice.slice(5) as R1Mood }
      : scene.trim() === ""
        ? null
        : { kind: "scene", entityId: scene.trim() };

function TagsSection({
  device: d,
  tags,
  busy,
  run,
  prefix,
}: {
  readonly device: DeviceView;
  readonly tags: DevicesOverview["tags"];
  readonly busy: boolean;
  readonly run: Run;
  readonly prefix: string;
}) {
  const [label, setLabel] = useState("");
  const [choice, setChoice] = useState("mute");
  const [scene, setScene] = useState("");
  const uid = d.lastTag?.uid ?? null;
  const action = actionOf(choice, scene);
  const choiceText =
    choice === "scene"
      ? "Run a scene"
      : (TAG_CHOICES.find(([value]) => value === choice)?.[1] ?? choice);
  return (
    <SettingsSection title={`${prefix}NFC tags`}>
      <View className="gap-2 px-4 py-3">
        <Text textRole="footnote" className="text-foreground-muted">
          {d.lastTag === null
            ? `Tap a tag on the ${DEVICE}, then give it a name and what it does.`
            : `Last tapped: ${d.lastTag.uid} at ${clock(d.lastTag.at)}.`}
        </Text>
        <TextInput
          accessibilityLabel="Tag name"
          className={INPUT_CLASS}
          placeholderTextColorClassName="accent-foreground-muted"
          placeholder="Desk dock"
          maxLength={60}
          editable={!busy}
          value={label}
          onChangeText={setLabel}
        />
        <View className="flex-row flex-wrap gap-2">
          <Menu
            accessible
            accessibilityRole="button"
            accessibilityLabel="What a tap does"
            title="What a tap does"
            actions={[
              ...TAG_CHOICES.map(([value, title]) => ({
                id: value,
                title,
                state: value === choice ? ("on" as const) : ("off" as const),
              })),
              {
                id: "scene",
                title: "Run a scene",
                state: choice === "scene" ? ("on" as const) : ("off" as const),
              },
            ]}
            onPressAction={({ nativeEvent }) => setChoice(nativeEvent.event)}
          >
            <ControlPill variant="pill" label={choiceText} />
          </Menu>
          <ControlPill
            variant="primary"
            label="Assign"
            disabled={busy || uid === null || label.trim() === "" || action === null}
            onPress={() =>
              void run(
                "act",
                "nfcAssign",
                { uid, label: label.trim(), action },
                () => `Tag ${label.trim()} saved.`,
              ).then((v) => {
                if (v !== null) setLabel("");
              })
            }
          />
        </View>
        {choice === "scene" ? (
          <TextInput
            accessibilityLabel="Scene entity id"
            className={INPUT_CLASS}
            placeholderTextColorClassName="accent-foreground-muted"
            placeholder="scene.desk_mode"
            autoCapitalize="none"
            autoCorrect={false}
            value={scene}
            onChangeText={setScene}
          />
        ) : null}
      </View>
      {tags.map((t) => (
        <Row
          key={t.uid}
          divider
          title={t.label}
          description={`${t.uid} · ${tagActionLine(t.action)}`}
        >
          <ControlPill
            variant="pill"
            label="Remove"
            disabled={busy}
            onPress={() => void run("act", "nfcRemove", { uid: t.uid }, () => "Removed.")}
          />
        </Row>
      ))}
    </SettingsSection>
  );
}

const detailOf = (b: R1KeyBinding | undefined) =>
  b?.kind === "prompt" ? b.text : b?.kind === "home" ? b.entityId : "";

/** The R1's buttons, as on web: the firmware's fixed presses read-only, the rest its own action or one of hers. */
function KeysSection({
  device: d,
  busy,
  run,
  prefix,
  environmentId,
}: {
  readonly device: DeviceView;
  readonly busy: boolean;
  readonly run: Run;
  readonly prefix: string;
  readonly environmentId: EnvironmentId;
}) {
  const canEdit = useAtomValue(
    tessayaWorkSessions.devicesCall.permissionAtom(environmentId, { kind: "act" }),
  );
  const [slot, setSlot] = useState<R1KeySlot>("s2.double");
  const [choice, setChoice] = useState<string | null>(null);
  const [text, setText] = useState(detailOf(d.keys[slot]));
  const [threadId, setThreadId] = useState<string | null>(null);
  const current = d.keys[slot];
  const picked = choice ?? (current === undefined ? "device:none" : keyChoiceOf(current));
  const listPersonas = useAtomCommand(tessayaWorkSessions.personasList, QUIET);
  const [personas, setPersonas] = useState<ReadonlyArray<string> | undefined>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads her server's personas once per environment
  useEffect(() => {
    void listPersonas({ environmentId, input: {} }).then((r) => {
      if (r._tag === "Success") setPersonas(r.value.personas.map((p) => p.name));
    });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- one read per environment; the command is stable
  }, [environmentId]);
  const choices = keyChoices(slot, personas);
  const threads = useVisibleThreadShells()
    .filter((t) => t.environmentId === environmentId)
    .slice(0, 40);
  const pickedThread =
    threads.find((t) => t.id === threadId) ??
    (current?.kind === "thread" && threadId === null
      ? { id: current.threadId, title: current.title }
      : null);
  const bind = keyBindingFrom(picked, text, pickedThread);
  const free = KEY_ROWS.filter((r) => r.fixed === null);
  return (
    <SettingsSection title={`${prefix}Buttons`}>
      {(Object.keys(KEY_NAMES) as Array<keyof typeof KEY_NAMES>).map((key, i) => (
        <Row
          key={key}
          divider={i > 0}
          title={KEY_NAMES[key]}
          description={KEY_ROWS.filter((r) => r.key === key)
            .map((r) => {
              const b = d.keys[r.slot];
              const what = r.fixed ?? (b === undefined ? "" : keyBindingLine(b));
              return `${r.press}: ${what}${r.fixed === null ? "" : " (fixed)"}`;
            })
            .join("\n")}
        />
      ))}
      <View className="gap-2 border-t border-border-subtle px-4 py-3">
        <Text textRole="footnote" className="text-foreground-muted">
          {d.keyNote ??
            (canEdit
              ? `Pick a press and what it does. A Tessaya action runs only where the ${DEVICE} itself does nothing.`
              : "This connection can look but not change the buttons.")}
        </Text>
        <View className="flex-row flex-wrap gap-2">
          <Menu
            accessible
            accessibilityRole="button"
            accessibilityLabel="Press"
            title="Press"
            actions={free.map((r) => ({
              id: r.slot,
              title: r.title,
              state: r.slot === slot ? ("on" as const) : ("off" as const),
            }))}
            onPressAction={({ nativeEvent }) => {
              const s = nativeEvent.event as R1KeySlot;
              setSlot(s);
              setChoice(null);
              setText(detailOf(d.keys[s]));
              setThreadId(null);
            }}
          >
            <ControlPill variant="pill" label={free.find((r) => r.slot === slot)?.title ?? slot} />
          </Menu>
          <Menu
            accessible
            accessibilityRole="button"
            accessibilityLabel="What it does"
            title="What it does"
            actions={choices.map(([value, title]) => ({
              id: value,
              title,
              state: value === picked ? ("on" as const) : ("off" as const),
            }))}
            onPressAction={({ nativeEvent }) => setChoice(nativeEvent.event)}
          >
            <ControlPill
              variant="pill"
              label={choices.find(([v]) => v === picked)?.[1] ?? picked}
            />
          </Menu>
          {picked.startsWith("thread:") ? (
            <Menu
              accessible
              accessibilityRole="button"
              accessibilityLabel="Thread"
              title="Thread"
              actions={threads.map((t) => ({
                id: t.id,
                title: t.title,
                state: t.id === pickedThread?.id ? ("on" as const) : ("off" as const),
              }))}
              onPressAction={({ nativeEvent }) => setThreadId(nativeEvent.event)}
            >
              <ControlPill variant="pill" label={pickedThread?.title ?? "Pick a thread"} />
            </Menu>
          ) : null}
          <ControlPill
            variant="primary"
            label="Save"
            disabled={!canEdit || busy || d.online !== true || bind === null}
            onPress={() =>
              void run("act", "keyBind", { id: d.id, slot, bind }).then((v) => {
                if (v !== null) setChoice(null);
              })
            }
          />
        </View>
        {picked === "home" || picked === "prompt" ? (
          <TextInput
            accessibilityLabel={picked === "home" ? "Home Assistant entity" : "What to ask her"}
            className={INPUT_CLASS}
            placeholderTextColorClassName="accent-foreground-muted"
            placeholder={
              picked === "home" ? "light.desk_lamp or scene.evening" : "What's on today?"
            }
            autoCapitalize={picked === "home" ? "none" : "sentences"}
            autoCorrect={picked !== "home"}
            maxLength={picked === "home" ? 200 : 400}
            value={text}
            onChangeText={setText}
          />
        ) : null}
      </View>
    </SettingsSection>
  );
}

function SetupSection({
  prefix,
  busy,
  configured,
  onSave,
}: {
  readonly prefix: string;
  readonly busy: boolean;
  readonly configured: boolean;
  readonly onSave: (args: Record<string, string>) => Promise<void>;
}) {
  const [deviceId, setDeviceId] = useState("");
  const [mqttUrl, setMqttUrl] = useState("");
  const [mqttUser, setMqttUser] = useState("");
  const [mqttPass, setMqttPass] = useState("");
  const [deviceKey, setDeviceKey] = useState("");
  const [devicePass, setDevicePass] = useState("");
  const field = (
    labelText: string,
    value: string,
    onChange: (next: string) => void,
    secret = false,
  ) => (
    <TextInput
      accessibilityLabel={labelText}
      className={INPUT_CLASS}
      placeholderTextColorClassName="accent-foreground-muted"
      placeholder={labelText}
      autoCapitalize="none"
      autoCorrect={false}
      secureTextEntry={secret}
      editable={!busy}
      value={value}
      onChangeText={onChange}
    />
  );
  return (
    <SettingsSection
      title={`${prefix}${configured ? `Add a ${DEVICE}, or replace one by its id` : `Set up a ${DEVICE}`}`}
    >
      <View className="gap-2 px-4 py-3">
        <Text textRole="footnote" className="text-foreground-muted">
          Its id (r1-…), the key it uses to reach Tessaya (24 characters or more), and the MQTT
          broker it listens on. Leave the broker empty when the {DEVICE} connects to this server
          itself. The key and passwords stay on the server.
        </Text>
        {field("Device id, e.g. r1-3d57b3", deviceId, setDeviceId)}
        {field("Broker, e.g. mqtt://broker.local:1883 (empty: this server)", mqttUrl, setMqttUrl)}
        {field("Broker user (optional)", mqttUser, setMqttUser)}
        {field("Broker password (optional)", mqttPass, setMqttPass, true)}
        {field(
          configured ? "Saved. Enter a new device key to replace it." : "Device key",
          deviceKey,
          setDeviceKey,
          true,
        )}
        {mqttUrl.trim() === ""
          ? field(
              `The ${DEVICE}'s own MQTT password, if it is not the key (optional)`,
              devicePass,
              setDevicePass,
              true,
            )
          : null}
        <View className="flex-row">
          <ControlPill
            variant="primary"
            label="Save"
            disabled={busy || deviceId.trim() === "" || deviceKey.trim().length < 24}
            onPress={() =>
              void onSave({
                deviceKey: deviceKey.trim(),
                deviceId: deviceId.trim(),
                ...(mqttUrl.trim() === "" ? {} : { mqttUrl: mqttUrl.trim() }),
                ...(mqttUser.trim() === "" ? {} : { mqttUser: mqttUser.trim() }),
                ...(mqttPass === "" ? {} : { mqttPass }),
                ...(mqttUrl.trim() !== "" || devicePass === "" ? {} : { devicePass }),
              }).then(() => {
                setDeviceKey("");
                setMqttPass("");
                setDevicePass("");
              })
            }
          />
        </View>
      </View>
    </SettingsSection>
  );
}

/** Shown only once the R1's firmware reports it can drive Bluetooth audio. */
function SpeakerSection({
  device: d,
  busy,
  run,
  prefix,
  environmentId,
}: {
  readonly device: DeviceView;
  readonly busy: boolean;
  readonly run: Run;
  readonly prefix: string;
  readonly environmentId: EnvironmentId;
}) {
  const phoneRoute = usePhoneRoute();
  const viaPhone = phoneRoute?.environmentId === environmentId && phoneRoute.deviceId === d.id;
  const id = d.id;
  const s = d.speaker!;
  const off = busy || d.online !== true;
  const linked = s.state === "connected" || s.state === "streaming";
  return (
    <SettingsSection title={`${prefix}Bluetooth audio`}>
      <Row
        title={
          s.saved === null
            ? "Bluetooth audio"
            : `${btDeviceLabel(s.saved)} · ${btKindNoun(s.saved.kind)}`
        }
        description={speakerLine(s)}
      >
        {s.saved === null ? null : (
          <ControlPill
            variant={linked ? "pill" : "primary"}
            label={linked ? "Disconnect" : "Connect"}
            disabled={off || s.state === "connecting"}
            onPress={() =>
              void run("act", "speaker", { id, action: linked ? "disconnect" : "connect" })
            }
          />
        )}
        {s.saved === null ? null : (
          <ControlPill
            variant="pill"
            label="Forget"
            disabled={off}
            onPress={() => void run("act", "speaker", { id, action: "forget" })}
          />
        )}
      </Row>
      {phoneRouteAvailable ? (
        <Row
          divider
          title="Play her through this phone"
          description={
            viaPhone
              ? "This phone joins both lists while it is on her network: move it up to hear her in the headphones on this phone, or to talk through its mic."
              : "Lets this phone play her replies on its headphones (AirPods too) and lend its mic, so her own Bluetooth stays free."
          }
        >
          <ControlPill
            variant={viaPhone ? "pill" : "primary"}
            label={viaPhone ? "Stop" : "Use this phone"}
            onPress={() => setPhoneRoute(viaPhone ? null : { environmentId, deviceId: d.id })}
          />
        </Row>
      ) : null}
      {s.outputs !== undefined ? (
        s.outputs.map((o, i, all) => (
          <Row
            key={o.id}
            divider
            title={`${i + 1}. ${outputLabel(o)}`}
            description={
              i === 0
                ? `${OUTPUT_STATE_LINE[o.state]}. Replies play on the first connected one in this order.`
                : OUTPUT_STATE_LINE[o.state]
            }
          >
            <ControlPill
              variant="pill"
              label="Move up"
              disabled={off || i === 0}
              onPress={() =>
                void run("act", "speaker", {
                  id,
                  action: "order",
                  order: moveOutput(all, o.id, -1),
                })
              }
            />
            <ControlPill
              variant="pill"
              label="Move down"
              disabled={off || i === all.length - 1}
              onPress={() =>
                void run("act", "speaker", { id, action: "order", order: moveOutput(all, o.id, 1) })
              }
            />
            <ControlPill
              variant={o.classes?.includes("private") === true ? "primary" : "pill"}
              label="Private replies"
              disabled={off}
              onPress={() =>
                void run("act", "speaker", {
                  id,
                  action: "classes",
                  target: o.id,
                  classes: privateClasses(o, o.classes?.includes("private") !== true),
                })
              }
            />
            {o.classes?.includes("private") === true ? (
              <ControlPill
                variant="pill"
                label={privateCapLabel(o)}
                disabled={off}
                onPress={() =>
                  void run("act", "speaker", {
                    id,
                    action: "classes",
                    target: o.id,
                    classes: privateClasses(o, true),
                    privateCap: nextPrivateCap(o),
                  })
                }
              />
            ) : null}
          </Row>
        ))
      ) : (
        <Row divider title="Replies play on" description="">
          {DEVICE_SPEAKER_OUTPUTS.map((output) => (
            <ControlPill
              key={output}
              variant={s.output === output ? "primary" : "pill"}
              label={outputLabels(s)[output]}
              disabled={off}
              onPress={() => void run("act", "speaker", { id, action: "route", output })}
            />
          ))}
        </Row>
      )}
      {s.inputs?.map((o, i, all) => (
        <Row
          key={`in:${o.id}`}
          divider
          title={`${i + 1}. ${outputLabel(o)}`}
          description={
            i === 0
              ? `${OUTPUT_STATE_LINE[o.state]}. She listens through the first one that can hear now.`
              : OUTPUT_STATE_LINE[o.state]
          }
        >
          <ControlPill
            variant="pill"
            label="Move up"
            disabled={off || i === 0}
            onPress={() =>
              void run("act", "speaker", { id, action: "inputs", order: moveOutput(all, o.id, -1) })
            }
          />
          <ControlPill
            variant="pill"
            label="Move down"
            disabled={off || i === all.length - 1}
            onPress={() =>
              void run("act", "speaker", { id, action: "inputs", order: moveOutput(all, o.id, 1) })
            }
          />
        </Row>
      ))}
      <Row divider title="Pair a device" description={scanLine(s)}>
        <ControlPill
          variant="pill"
          label={s.state === "scanning" ? "Scanning…" : "Scan"}
          disabled={off || s.state === "scanning"}
          onPress={() => void run("act", "speaker", { id, action: "scan" })}
        />
        {s.found.map((f) => (
          <ControlPill
            key={f.mac}
            variant={s.saved?.mac === f.mac ? "primary" : "pill"}
            label={`${btDeviceLabel(f)}${f.audio ? ` · ${btKindNoun(f.kind)}` : " (not audio)"}`}
            disabled={off}
            onPress={() => void run("act", "speaker", { id, action: "pair", mac: f.mac })}
          />
        ))}
      </Row>
    </SettingsSection>
  );
}

function Row(props: {
  readonly title: string;
  readonly description: string;
  readonly divider?: boolean;
  readonly children?: ReactNode;
}) {
  return (
    <View
      className={
        props.divider
          ? "min-h-16 gap-3 border-t border-border-subtle px-4 py-3"
          : "min-h-16 gap-3 px-4 py-3"
      }
    >
      <View accessible className="min-w-0 gap-0.5">
        <Text textRole="body" className="text-foreground">
          {props.title}
        </Text>
        <Text textRole="footnote" className="text-foreground-muted">
          {props.description}
        </Text>
      </View>
      {props.children ? <View className="flex-row flex-wrap gap-2">{props.children}</View> : null}
    </View>
  );
}
