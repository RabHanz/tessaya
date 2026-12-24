/**
 * Talk, the phone's first tab (D-038): she fills the screen, the same body the desk and the web draw (one renderer, in
 * a WebView), with her personas as chips and one button to hold while he speaks. Her answer comes from her brain
 * through the household's environment (M-097), is shown, said in that persona's voice and mouthed by her body. The
 * WebView exists only while the tab shows and the app is in front, so a backgrounded phone renders nothing.
 */
import { useAtomValue } from "@effect/atom-react";
import { useIsFocused } from "@react-navigation/native";
import type { TessayaPersona, TessayaVoiceCallResult } from "@t3tools/tessaya-contracts";
import bodyStreamScript from "@t3tools/mobile-body-stream";
import stageStreamScript from "@t3tools/mobile-stage-stream";
import type { TessayaBodyForm } from "@t3tools/contracts";
import { formOf, knownForm } from "@t3tools/tessaya-shared/cast";
import { formsOf, isOwnFormFile } from "@t3tools/tessaya-shared/formMorph";
import { OWN_OUTFIT } from "@t3tools/tessaya-shared/wardrobe";
import { restFaceOf, type MoodFace } from "@t3tools/tessaya-shared/companion";
import { GESTURES, lineCues } from "@t3tools/tessaya-shared/bodyCues";
import { renderFor, VESSELS, type PropState } from "@t3tools/tessaya-shared/expressionMap";
import { LEVEL_FRAME_MS } from "@t3tools/tessaya-shared/voiceLevel";
import { touchOpKind } from "@t3tools/tessaya-shared/touchReaction";
import type { OfferedModel } from "@t3tools/tessaya-shared/playgroundOrder";
import * as Battery from "expo-battery";
import * as Device from "expo-device";
import * as Haptics from "expo-haptics";
import {
  type AudioPlayer,
  createAudioPlayer,
  getRecordingPermissionsAsync,
  requestRecordingPermissionsAsync,
} from "expo-audio";
import { File, Paths } from "expo-file-system";
import { Image } from "expo-image";
import { useEffect, useRef, useState } from "react";
import {
  AppState,
  Linking,
  PanResponder,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import Animated, { FadeIn, FadeOut, LinearTransition } from "react-native-reanimated";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";

import { AppText as Text } from "../../../components/ui/AppText";
import { environmentCatalog } from "../../../connection/catalog";
import { authorizeRequest, environmentFetch } from "../../../state/environmentRequest";
import { usePreparedConnection } from "../../../state/session";
import { tessayaEnvironmentIdAtom } from "../../../state/tessayaHousehold";
import { tessayaWorkSessions } from "../../../state/tessayaWorkSessions";
import { useAtomCommand } from "../../../state/use-atom-command";
import { useVoiceInputController } from "../../voice-input/useVoiceInputController";
import { sentencesOf } from "@t3tools/tessaya-shared/textCommand";
import {
  acquireAudioSession,
  activateAudioSession,
  disposeAudioPlayer,
  releaseAudioSession,
} from "../../../lib/audioSession";
import { duringForegroundHandoff } from "../../../lib/foreground-handoff";
import {
  askOutcome,
  askRefused,
  bodyCacheName,
  pronounsOf,
  stageMoment,
  stageSoul,
  talkPersona,
  wavLevels,
  wavMs,
} from "./talk.logic";
import { lastExchange, mergeLines, talkRows, type TalkLine } from "./talkHistory.logic";
import { dropOf, filesKey, partsOf } from "./largeMessage";
import { herPhaseNow, setHerPhase, useHerPhase } from "../island/herPhase";
import { phoneSoulIs, usePrivateShown } from "../private/privateLayer";
import { useBottomClearance } from "../layout/screenInsets";
import { phoneTalk, usePhoneVesselReady } from "../../tessel/phoneRoute";
import { setSleeveListen } from "../sleeve/sleeveListen";
import { onHerVoice } from "./herVoice";
import { setSleeveStage } from "../sleeve/sleeveStage";
import { thisPhoneManifest } from "../devices/thisPhone";
import { useSleeveCovering } from "../sleeve/useSleeve";
import { SleeveName } from "../sleeve/SleeveChrome";
import { PAPER } from "../layout/woad";
import {
  addFrames,
  batteryDrain,
  type BatteryRead,
  startStretch,
  startTierFor,
  STRETCH_MS,
  stretchSummary,
  tick,
  TICK_MS,
  type Stretch,
} from "./talkCost";

// fetched once into the phone's cache and read back natively: a JS base64 of a large model took minutes (20 Nov)
const keepFile = async (environmentId: Parameters<typeof authorizeRequest>[0], url: string) => {
  const kept = new File(Paths.cache, bodyCacheName(url));
  if (!kept.exists || kept.size === 0) {
    // each download signs its own request (a DPoP proof is single-use)
    const auth = await authorizeRequest(environmentId, "GET", url);
    if (auth === null) return null;
    const got = await File.downloadFileAsync(auth.url, kept, {
      headers: { ...auth.headers },
      idempotent: true,
    }).catch(() => null);
    if (got === null) return null;
  }
  return kept.base64().catch(() => null);
};

const PAGE = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;height:100%;background:transparent;overflow:hidden}</style></head><body><script>${bodyStreamScript}</script></body></html>`;
// her estate in the Sleeve: her character's own stage, the whole screen hers (sleeve/stage-stream.browser.ts)
const STAGE = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,user-scalable=no"></head><body><script>${stageStreamScript}</script></body></html>`;
// set before her page's script runs, so her body is drawn from its first frame at this phone's tier
const TIER_SCRIPT = `window.tessayaTier=${startTierFor(Device.totalMemory, Device.deviceYearClass)};true;`;
const POLL_MS = 1500;
// under the registry's 45 s online window for a client vessel
const VESSEL_BEAT_MS = 30_000;
// her mood drifts with the day: read again this often while she shows, besides after each turn (as on the desk)
const MOOD_READ_MS = 5 * 60_000;
// a held talk button stays held wherever his finger goes; this far up (pt) locks it on
const HOLD_ANYWHERE = { top: 2000, bottom: 2000, left: 2000, right: 2000 };
const LOCK_SLIDE = 64;
const POLLS = 60;

export function TalkRouteScreen() {
  // under a Sleeve the tab draws nothing: the Sleeve's own body is the one on screen
  const covered = useSleeveCovering();
  return <TalkView focused={useIsFocused() && !covered} sleeve={false} away={false} />;
}

/**
 * Talk itself. In Sleeve (M-120) she fills the screen edge to edge, behind the camera hole too; only her last line
 * and the place to hold stay, inside the safe area.
 */
export function TalkView(props: {
  readonly focused: boolean;
  readonly sleeve: boolean;
  /** Her Sleeve was turned face down: she has gone to her other bodies, and comes back when it is turned up. */
  readonly away: boolean;
  /** Who the Cast has on this body (a Sleeve): she speaks as that persona here unless he picks another. */
  readonly wearing?: string | null;
  /** Her form here as the Cast has it live (a Sleeve hears each change at once); read on show otherwise. */
  readonly form?: TessayaBodyForm | undefined;
}) {
  const environmentId = useAtomValue(tessayaEnvironmentIdAtom);
  // her body is fetched once the environment's session can sign requests
  const connected = usePreparedConnection(environmentId)._tag === "Some";
  const insets = useSafeAreaInsets();
  const { height: screenHeight, width: screenWidth } = useWindowDimensions();
  const { focused, sleeve, away } = props;
  const privateOpen = usePrivateShown();
  // a Sleeve turned on its side (on a stand, charging) is her dock: her on the left, her words on the right
  const dock = sleeve && screenWidth > screenHeight;
  const [active, setActive] = useState(AppState.currentState === "active");
  const [personas, setPersonas] = useState<ReadonlyArray<TessayaPersona>>([]);
  // who the Cast has on this phone, read on show and after each turn (a Sleeve hears it live through `wearing`)
  const [castWearing, setCastWearing] = useState<string | null>(null);
  // his tap on a chip, shown and asked as at once while the Cast takes it (taps during "Reconnecting…" were dropped,
  // and his next words went to the persona still shown; 6 Dec)
  const [picked, setPicked] = useState<string | null>(null);
  // why her voice could not play, shown until her next line plays
  const [voiceNote, setVoiceNote] = useState<string | null>(null);
  // his one conversation with her (M-124): the room transcript a page at a time, then this phone's own exchanges
  const [lines, setLines] = useState<ReadonlyArray<TalkLine>>([]);
  const [earliest, setEarliest] = useState<number | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  // her mood here, the brain's one label for this persona (the Sleeve shows it under her name)
  const [mood, setMood] = useState("neutral");
  // that mood as her cartoon wears it at rest and while she speaks, with what it has her hold
  const [faceNow, setFaceNow] = useState<{ readonly of: string; readonly face: MoodFace | null }>();
  // the microphone, asked for by a tap with its reason first, never as a system prompt in the middle of a hold
  const [mic, setMic] = useState<"unknown" | "ask" | "granted" | "denied">("unknown");
  const [typed, setTyped] = useState("");
  // a machine is paired, though none may be connected this moment (a dropped link is "reconnecting", never "pair one")
  const paired = useAtomValue(environmentCatalog.catalogValueAtom).entries.size > 0;
  // his whole conversation shown over her (he opened it), else only the latest exchange, so she has the screen
  const [historyOpen, setHistoryOpen] = useState(false);
  // she is changing form: the stage is hers alone until she has landed, then his words come back
  const [changingForm, setChangingForm] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the system's microphone permission when she shows, and again on return from Settings
  useEffect(() => {
    if (!active) return;
    void getRecordingPermissionsAsync().then(
      (p) => setMic(p.granted ? "granted" : p.canAskAgain ? "ask" : "denied"),
      () => setMic("ask"),
    );
  }, [active]);
  const allowMic = async () => {
    const p = await duringForegroundHandoff(requestRecordingPermissionsAsync).catch(() => null);
    setMic(p?.granted === true ? "granted" : "denied");
  };
  // she shows as her face at once, until her body has loaded and drawn
  const [bodyShown, setBodyShown] = useState(false);
  // his computer offered this persona no body (its id): her face stays, and says so rather than "on her way"
  const [bodylessFor, setBodylessFor] = useState<string | null>(null);
  // the form she takes on this phone (the Cast, set anywhere or by voice); null until read
  const [readForm, setForm] = useState<TessayaBodyForm | null>(null);
  const form = props.form ?? readForm;
  // the form her body page last stood in (its "formed"), null before it says; she leaves the page for her stage after
  // her body has changed back into her cartoon there, never before
  const [pageForm, setPageForm] = useState<TessayaBodyForm | null>(null);
  // her stage was the last thing drawn here, so her body page starts as her cartoon and changes from it
  const fromStage = useRef(false);
  const [model, setModel] = useState<{
    readonly persona: string;
    readonly character?: string;
    readonly base64: string;
  } | null>(null);
  // its cartoon's and animal's files from the server (file -> bytes), sent to her page after the model
  const [forms, setForms] = useState<Readonly<Record<string, string>> | null>(null);
  // what the persona wears (REQ-22-186) and its garment pack from the server (none for its own clothes)
  const [outfit, setOutfit] = useState<{
    readonly id: string;
    readonly files: Readonly<Record<string, string>>;
  } | null>(null);
  const webView = useRef<WebView<object>>(null);
  // the body shown is a character's public one (`body:`), which wears the persona's outfit
  const publicBody = useRef(false);
  // the hat her body here wears (renderFor for its form), sent only when it changes
  const hat = useRef<string | null>(null);
  const inset = useRef(0);
  // her stage's own height: the panel's share of it (not of the window) is what covers her
  const stage = useRef(0);
  // the panel's height, so her face and its words stay above it
  const [panel, setPanel] = useState(0);
  const bottom = useBottomClearance();
  const listPersonas = useAtomCommand(tessayaWorkSessions.personasList, { reportFailure: false });
  const phoneCall = useAtomCommand(tessayaWorkSessions.phoneCall, { reportFailure: false });
  const voiceCall = useAtomCommand(tessayaWorkSessions.voiceCall, { reportFailure: false });
  const persona = talkPersona(personas, picked ?? props.wearing ?? castWearing);
  const bodyless = persona !== null && bodylessFor === persona.id;
  // never another soul's mood on this one's face
  const moodFace = faceNow !== undefined && faceNow.of === persona?.id ? faceNow.face : null;
  // the private layer opens for the soul he is talking to here
  phoneSoulIs(persona?.id ?? null);
  const drawing = focused && active;
  // in the Sleeve her cartoon lives on the whole screen: when the Cast says so, or no body of hers is offered
  const cartoon =
    sleeve && (bodyless || (form === "cartoon" && pageForm !== "human" && pageForm !== "animal"));
  const castCall = useAtomCommand(tessayaWorkSessions.castCall, { reportFailure: false });
  const phase = useHerPhase();
  // a Sleeve holds her voice route: a tap (or raising it) starts a hands-free talk in her room loop, out loud here
  const linked = usePhoneVesselReady();
  const handsFree = sleeve && linked;
  const devicesCall = useAtomCommand(tessayaWorkSessions.devicesCall, { reportFailure: false });
  const cost = useRef<Stretch | null>(null);
  const awayAt = useRef<number | null>(null);
  // the battery at the start of the stretch on screen, and when she went off it
  const batteryAt = useRef<BatteryRead | null>(null);
  const awayBattery = useRef<BatteryRead | null>(null);
  const manifestNow = thisPhoneManifest;
  /** His finger on her body here, felt by her one nervous system (the desk's own `touch` path); her mood answers. */
  const touched = async (t: {
    part?: unknown;
    kind?: unknown;
    pressure?: unknown;
    cmPerS?: unknown;
    durationMs?: unknown;
    areaCm2?: unknown;
  }) => {
    // carried about her screen is the desk's carry; every other kind as the one touch path reads it
    // shortcut: a grab goes as hold until every server takes "grab" (an older one refuses the touch)
    const kind =
      t.kind === "carry" ? "carry" : typeof t.kind === "string" ? touchOpKind(t.kind) : null;
    if (environmentId === null || persona === null || kind === null || typeof t.part !== "string")
      return;
    const answer = await voiceCall({
      environmentId,
      input: {
        kind: "act",
        op: "touch",
        args: {
          part: t.part,
          kind,
          pressure: typeof t.pressure === "number" ? Math.min(1, Math.max(0, t.pressure)) : 0.4,
          cmPerS: typeof t.cmPerS === "number" ? Math.min(2000, Math.max(0, t.cmPerS)) : 0,
          durationMs:
            typeof t.durationMs === "number" ? Math.min(600_000, Math.max(0, t.durationMs)) : 0,
          ...(typeof t.areaCm2 === "number"
            ? { areaCm2: Math.min(400, Math.max(0.1, t.areaCm2)) }
            : {}),
          persona: persona.id,
          device: manifestNow().deviceId,
        },
      },
    });
    const r =
      answer._tag === "Success"
        ? ((answer.value as TessayaVoiceCallResult).value as {
            face?: unknown;
            gesture?: unknown;
            intensity?: unknown;
            text?: unknown;
            sound?: unknown;
          } | null)
        : null;
    if (typeof r?.face === "string")
      post({
        type: "cue",
        cue: {
          kind: "mood",
          mood: r.face,
          intensity: typeof r.intensity === "number" ? r.intensity : 0.6,
        },
      });
    if (typeof r?.gesture === "string")
      post({ type: "cue", cue: { kind: "gesture", gesture: r.gesture } });
    // her words, else her own sound (a giggle, a hum), aloud only while neither of them is speaking and the ringer is on
    const line = typeof r?.text === "string" && r.text !== "" ? r.text : r?.sound;
    if (typeof line === "string" && line !== "" && herPhaseNow() === "idle")
      void speak(line, false);
  };
  // a cost line not yet taken: one sent while the link was down is sent again with the next beat
  const costOwed = useRef<string | null>(null);
  const publish = () => {
    if (environmentId === null) return;
    const manifest = manifestNow();
    const owed = costOwed.current;
    void devicesCall({
      environmentId,
      input: {
        kind: "vessel",
        op: "publish",
        args: {
          deviceId: manifest.deviceId,
          manifest,
          ...(owed === null ? {} : { values: [{ itemId: "talk.cost", value: owed }] }),
        },
      },
    }).then((r) => {
      if (r._tag === "Success" && costOwed.current === owed) costOwed.current = null;
    });
  };
  const reportCost = (line: string) => {
    costOwed.current = line;
    publish();
  };

  // while she is on screen here this phone is one of her bodies: it keeps calling, so her registry holds it online (a
  // client vessel is online only while it calls; the Talk tab called once in ten minutes and showed offline)
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer tells her brain this body is live while it is drawn
  useEffect(() => {
    if (!drawing || environmentId === null) return;
    publish();
    const timer = setInterval(publish, VESSEL_BEAT_MS);
    return () => clearInterval(timer);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- one beat loop per stretch on screen and environment
  }, [drawing, environmentId]);

  const readBattery = (): Promise<BatteryRead | null> =>
    Promise.all([Battery.getBatteryLevelAsync(), Battery.getBatteryStateAsync()]).then(
      ([level, state]) => ({
        level,
        charging: state === Battery.BatteryState.CHARGING || state === Battery.BatteryState.FULL,
        at: Date.now(),
      }),
      () => null,
    );
  const withBattery = (line: string, from: BatteryRead | null) =>
    void readBattery().then((now) => {
      const drain = batteryDrain(from, now);
      reportCost(drain === null ? line : `${line}, ${drain}`);
    });

  // her cost while she is on screen: frames from the page, busy time from a timer, one report per ten minutes
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer measures the JS thread only while she is drawn
  useEffect(() => {
    if (!drawing) {
      cost.current = null;
      if (awayAt.current === null) {
        awayAt.current = Date.now();
        void readBattery().then((b) => (awayBattery.current = b));
      }
      return;
    }
    // back from ten minutes or more away: her page was closed the whole time, so it drew nothing
    if (awayAt.current !== null && Date.now() - awayAt.current >= STRETCH_MS)
      withBattery(
        `background: 0 frames (her page closed) over ${Math.round((Date.now() - awayAt.current) / 60_000)} min`,
        awayBattery.current,
      );
    awayAt.current = null;
    cost.current = startStretch(Date.now());
    void readBattery().then((b) => (batteryAt.current = b));
    const timer = setInterval(() => {
      if (cost.current === null) return;
      const now = Date.now();
      cost.current = tick(cost.current, now);
      const line = stretchSummary(cost.current, now, "visible");
      if (line !== null) {
        withBattery(line, batteryAt.current);
        cost.current = startStretch(now);
        void readBattery().then((b) => (batteryAt.current = b));
      }
    }, TICK_MS);
    return () => clearInterval(timer);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- restarts only when she starts or stops being drawn
  }, [drawing]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the app going to the background stops her drawing
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => setActive(s === "active"));
    return () => sub.remove();
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the household's personas once per environment
  useEffect(() => {
    if (environmentId === null) return;
    void listPersonas({ environmentId, input: {} }).then((r) => {
      if (r._tag === "Success") setPersonas(r.value.personas.filter((p) => p.private !== true));
    });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- one read per environment; the command is stable
  }, [environmentId]);

  // what this page load has (or is getting) by kind, so a model sent on "ready" and again on load crosses once
  const large = useRef(new Map<string, string>());
  const sends = useRef(0);
  /** Megabytes to her page in parts (largeMessage.ts); a newer send of the same kind stops one still going. */
  const postLarge = async (kind: "model" | "forms" | "outfits", key: string, data: object) => {
    if (large.current.get(kind) === key) return;
    large.current.set(kind, key);
    const id = ++sends.current;
    for (const part of partsOf(id, JSON.stringify(data))) {
      if (large.current.get(kind) !== key) return void webView.current?.postMessage(dropOf(id));
      webView.current?.postMessage(part);
      await new Promise((r) => setTimeout(r, 0));
    }
  };
  const postModel = (m: NonNullable<typeof model>) =>
    void postLarge("model", `${m.persona}:${m.base64.length}`, { type: "model", ...m });
  const postForms = (files: Readonly<Record<string, string>>) =>
    void postLarge("forms", filesKey(files), { type: "forms", files });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the model's bytes once per environment and persona
  useEffect(() => {
    if (environmentId === null || !connected || persona === null) return;
    let cancelled = false;
    void (async () => {
      const hello = ((await environmentFetch(environmentId, "/tessaya/playground/api/hello", {
        method: "POST",
        body: "{}",
      })
        .then((r) => r?.json())
        .catch(() => null)) ?? {}) as {
        models?: ReadonlyArray<OfferedModel>;
        forms?: ReadonlyArray<{ file: string; url: string }>;
      };
      const keep = (url: string) => keepFile(environmentId, url);
      // only this persona's own body (his layer's look of it, else its character's public body): another's would put
      // the wrong person on screen, so none leaves the honest line
      const own = [
        `her:${persona.id}`,
        ...(persona.character ? [`body:${persona.character}`] : []),
      ];
      const offered = hello.models ?? [];
      for (const m of own.flatMap((id) => offered.filter((o) => o.id === id))) {
        if (m.url === undefined) continue;
        const base64 = await keep(m.url);
        if (base64 === null) continue;
        if (cancelled) return;
        const next = {
          persona: persona.id,
          ...(persona.character === undefined ? {} : { character: persona.character }),
          base64,
        };
        publicBody.current = m.id?.startsWith("body:") === true;
        setModel(next);
        // her page may already have said "ready" while the model was still on its way: send it now too
        postModel(next);
        // then its own cartoon's and animal's files, for the ones the page does not carry
        const files: Record<string, string> = {};
        for (const f of (hello.forms ?? []).filter((f) =>
          isOwnFormFile(persona.character, f.file),
        )) {
          const got = await keep(f.url);
          if (got !== null) files[f.file] = got;
        }
        if (cancelled || Object.keys(files).length === 0) return;
        setForms(files);
        postForms(files);
        return;
      }
      if (!cancelled) setBodylessFor(persona.id);
    })();
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- postModel and postForms read only refs
  }, [environmentId, connected, persona]);

  const post = (data: object) => webView.current?.postMessage(JSON.stringify(data));
  const postOutfit = (o: NonNullable<typeof outfit>) => {
    // only a character's public body is dressed; his layer's own look of her stays as he made it
    if (!publicBody.current) return;
    if (Object.keys(o.files).length > 0)
      void postLarge("outfits", filesKey(o.files), { type: "outfits", files: o.files });
    post({ type: "cue", cue: { kind: "outfit", wear: o.id } });
  };
  // the outfit she wears is her persona's, read from the server's roster (her voice may change it: re-read after turns)
  const wears = persona?.outfit ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the outfit's garment pack once per environment and outfit
  useEffect(() => {
    if (environmentId === null || !connected || wears === null || model === null) return;
    let cancelled = false;
    void (async () => {
      if (wears === OWN_OUTFIT) {
        const own = { id: wears, files: {} };
        setOutfit(own);
        postOutfit(own);
        return;
      }
      const hello = ((await environmentFetch(environmentId, "/tessaya/playground/api/hello", {
        method: "POST",
        body: "{}",
      })
        .then((r) => r?.json())
        .catch(() => null)) ?? {}) as { outfits?: ReadonlyArray<{ id: string; url: string }> };
      // a server that keeps no pack for it leaves her in her own clothes
      const offered = hello.outfits?.find((o) => o.id === wears);
      const got = offered === undefined ? null : await keepFile(environmentId, offered.url);
      if (got === null || cancelled) return;
      const next = { id: wears, files: { [wears]: got } };
      setOutfit(next);
      postOutfit(next);
    })();
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- once per outfit and per body shown (only a public one wears it); post reads the page's ref
  }, [environmentId, connected, wears, model]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-reads the roster when she shows and after each turn: what she wears may have changed by voice
  useEffect(() => {
    if (!drawing || environmentId === null || phase !== "idle") return;
    void listPersonas({ environmentId, input: {} }).then((r) => {
      if (r._tag !== "Success") return;
      const next = r.value.personas.filter((p) => p.private !== true);
      setPersonas((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
    });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- one read each time she comes on screen here or a turn ends
  }, [drawing, environmentId, phase]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads who this phone wears and in what form from the Cast when she shows, and after each turn (he may have changed it)
  useEffect(() => {
    if (!drawing || environmentId === null || phase !== "idle") return;
    const id = manifestNow().deviceId;
    void castCall({ environmentId, input: { op: "view" } }).then((r) => {
      if (r._tag !== "Success") return;
      const body = r.value.bodies.find((b) => b.id === id);
      const known = knownForm(body?.form);
      setForm(formOf("phone", known === undefined ? undefined : { form: known }));
      setCastWearing(body?.wearing ?? null);
    });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- one read each time she comes on screen here or a turn ends
  }, [drawing, environmentId, phase]);
  // her body page plays each change of form through the shared morph (tumble is never a phone's)
  const drawnForm = form === null || form === "tumble" ? null : form;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- her body page (a WebView, outside React) changes form when the Cast does
  useEffect(() => {
    if (!cartoon && drawnForm !== null) post({ type: "form", form: drawnForm });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- post writes to the current page
  }, [cartoon, drawnForm]);
  const showMoment = () => {
    const moment = stageMoment(phase, moodFace);
    if (cartoon && moment !== null) post(moment);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- her stage (a WebView, outside React) shows each turn phase and mood on her face
  useEffect(() => {
    showMoment();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- showMoment writes to the current page
  }, [cartoon, phase, moodFace]);

  const readHistory = async (before?: number) => {
    if (environmentId === null) return;
    const got = await voiceCall({
      environmentId,
      input: { kind: "read", op: "conversation", args: before === undefined ? {} : { before } },
    });
    const page =
      got._tag === "Success"
        ? ((got.value as TessayaVoiceCallResult).value as {
            from?: unknown;
            lines?: ReadonlyArray<TalkLine>;
          } | null)
        : null;
    if (page === null || !Array.isArray(page.lines)) return;
    setLines((held) => mergeLines(page.lines ?? [], held));
    if (typeof page.from === "number") setEarliest(page.from);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads his conversation from her brain once per environment
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect, react/exhaustive-effect-dependencies -- the read closes over this environment
    void readHistory();
  }, [environmentId]);
  const said = (role: "them" | "her", text: string) =>
    setLines((held) =>
      mergeLines(held, [
        { at: Date.now(), vessel: manifestNow().deviceId, role, text, private: false, local: true },
      ]),
    );

  /** The brain's one mood for this persona, as every other body reads it; null when unread. */
  const readMood = async () => {
    if (environmentId === null || persona === null) return null;
    const read = await voiceCall({
      environmentId,
      input: {
        kind: "read",
        op: "mood",
        args: { persona: persona.id, device: manifestNow().deviceId },
      },
    });
    const felt =
      read._tag === "Success"
        ? ((read.value as TessayaVoiceCallResult).value as {
            label?: unknown;
            intensity?: unknown;
            props?: PropState;
            brows?: unknown;
          } | null)
        : null;
    if (typeof felt?.label === "string") {
      setMood(felt.label);
      const face = restFaceOf(
        felt.label,
        typeof felt.intensity === "number" ? felt.intensity : 0.4,
        felt.props,
      );
      const next = { of: persona.id, face };
      setFaceNow((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
    }
    return felt;
  };
  const resting = phase === "idle";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the Sleeve shows her mood from her brain as she comes on screen, after each turn and as it drifts
  useEffect(() => {
    if (!sleeve || !drawing || !resting) return;
    // oxlint-disable-next-line react/set-state-in-effect -- her mood arrives later from her brain
    void readMood();
    const beat = setInterval(() => void readMood(), MOOD_READ_MS);
    return () => clearInterval(beat);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- readMood closes over this persona
  }, [sleeve, drawing, resting, environmentId, persona?.id]);

  // her voice now, so a new line, his hold (barge-in) or her leaving the screen stops it at once
  const speech = useRef<{ readonly stop: () => void } | null>(null);
  const hush = () => speech.current?.stop();
  /**
   * Her line out loud in this persona's own voice (the server's one voice library, local Pocket or its clone, as the
   * room loop and the desk speak it), a sentence at a time so she starts while the rest is made. A reply to his voice
   * plays even on silent, as a call would; a typed one only with the ringer on.
   */
  const speak = async (text: string, spoken: boolean) => {
    if (environmentId === null || persona === null || text.trim() === "") return;
    hush();
    let stopped = false;
    let player: AudioPlayer | null = null;
    let ended: (() => void) | null = null;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      if (player !== null) disposeAudioPlayer(player);
      ended?.();
      post({ type: "speak", on: false });
      setHerPhase("idle");
      void releaseAudioSession(session).catch(() => undefined);
      if (speech.current === mine) speech.current = null;
    };
    const mine = { stop };
    speech.current = mine;
    const session = acquireAudioSession("playback", stop);
    // a throw anywhere still lets the line go, so her phase and the audio session never stick
    const say = async () => {
      // her body speaks in the brain's one mood for this persona (as every other body does), neutral if unread
      const felt = await readMood();
      const mood = typeof felt?.label === "string" ? felt.label : "neutral";
      const intensity = typeof felt?.intensity === "number" ? felt.intensity : 0.4;
      const prop = renderFor(VESSELS.body, mood, intensity, felt?.props).prop ?? null;
      if (prop !== hat.current)
        post({
          type: "cue",
          cue:
            prop === null
              ? { kind: "prop", id: "state" }
              : { kind: "prop", id: "state", url: `builtin:${prop}` },
        });
      hat.current = prop;
      if (felt !== null)
        post({
          type: "cue",
          cue: { kind: "brows", dark: typeof felt.brows === "boolean" ? felt.brows : null },
        });
      const clip = (line: string) =>
        voiceCall({
          environmentId,
          input: { kind: "act", op: "say", args: { persona: persona.id, text: line } },
        }).then((r) => {
          const v = r._tag === "Success" ? (r.value as TessayaVoiceCallResult) : null;
          const b64 = (v?.value as { base64?: unknown } | null | undefined)?.base64;
          return typeof b64 === "string"
            ? { base64: b64 }
            : { error: v?.error ?? `${persona.name}'s voice couldn't be reached.` };
        });
      const parts = sentencesOf(text)
        .map((l) => l.trim())
        .filter((l) => l !== "");
      let next = parts.length === 0 ? null : clip(parts[0]!);
      for (let i = 0; i < parts.length && next !== null && !stopped; i++) {
        const got = await next;
        next = i + 1 < parts.length ? clip(parts[i + 1]!) : null;
        if (stopped) break;
        if (got.base64 === undefined) {
          setVoiceNote(got.error);
          break;
        }
        if (!(await activateAudioSession(session, { followSilentSwitch: !spoken }))) break;
        if (stopped) break;
        setVoiceNote(null);
        const file = new File(Paths.cache, `tessaya-talk-${i % 2}.wav`);
        file.write(got.base64, { encoding: "base64" });
        const durationMs = wavMs(got.base64) ?? undefined;
        for (const cue of lineCues({
          persona: persona.id,
          text: parts[i]!,
          mood,
          intensity,
          ...(durationMs === undefined ? {} : { durationMs }),
        }))
          post({ type: "cue", cue });
        setHerPhase("speaking");
        post({ type: "speak", on: true, line: parts[i] });
        const now = createAudioPlayer(file.uri);
        player = now;
        // her stage's mouth opens on the sound itself, where the player is in it; her full body has its own cues above
        const level = cartoon ? wavLevels(got.base64) : null;
        const mouth =
          level === null
            ? undefined
            : setInterval(
                () => post({ type: "level", v: level(now.currentTime * 1000) }),
                LEVEL_FRAME_MS,
              );
        await new Promise<void>((done) => {
          ended = done;
          const sub = now.addListener("playbackStatusUpdate", (status) => {
            if (!status.didJustFinish) return;
            sub.remove();
            done();
          });
          now.play();
        }).finally(() => clearInterval(mouth));
        if (level !== null) post({ type: "level", v: 0 });
        ended = null;
        if (!stopped) disposeAudioPlayer(now);
        player = null;
      }
    };
    await say().finally(stop);
  };

  /** His pick puts that soul on this phone in the Cast (REQ-04-053): her body, voice and words all follow the one Cast. */
  const wear = (id: string) => {
    if (id === persona?.id) return;
    setPicked(id);
    // with the link down the Cast hears it when the link is back (below)
    if (environmentId !== null) void cast(environmentId, id);
  };
  const cast = async (env: NonNullable<typeof environmentId>, id: string) => {
    const settled = () => setPicked((was) => (was === id ? null : was));
    const manifest = manifestNow();
    // the Cast lists the bodies heard lately: this phone says it is here first
    await devicesCall({
      environmentId: env,
      input: {
        kind: "vessel",
        op: "publish",
        args: { deviceId: manifest.deviceId, manifest, values: [] },
      },
    });
    const r = await castCall({
      environmentId: env,
      input: { op: "call", body: manifest.deviceId, persona: id, stay: true },
    });
    if (r._tag !== "Success") {
      settled();
      const name = personas.find((p) => p.id === id)?.name ?? "They";
      return setVoiceNote(`${name} couldn't come to this phone. Try again.`);
    }
    hush();
    setCastWearing(r.value.bodies.find((b) => b.id === manifest.deviceId)?.wearing ?? id);
    settled();
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a pick made while the link was down reaches the Cast once it is back
  useEffect(() => {
    if (environmentId !== null && picked !== null) void cast(environmentId, picked);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- only the link coming back sends a held pick
  }, [environmentId]);

  const ask = async (text: string, spoken: boolean) => {
    if (environmentId === null || text.trim() === "") return;
    said("them", text);
    setPending("…");
    setHerPhase("thinking");
    const id = `phone-${Date.now().toString(36)}`;
    const opened = await phoneCall({
      environmentId,
      input: {
        op: "ask",
        args: {
          id,
          text,
          origin: "phone talk",
          vessel: manifestNow().deviceId,
          ...(persona ? { persona: persona.id } : {}),
        },
      },
    });
    if (opened._tag !== "Success") {
      setHerPhase("idle");
      return setPending(`${persona?.name ?? "She"} couldn't be reached. Try again.`);
    }
    const refused = askRefused(opened.value.value);
    if (refused !== null) {
      setPending(null);
      setHerPhase("idle");
      return said(
        "her",
        refused || `${persona?.name ?? "She"} can't take that right now. Try again in a moment.`,
      );
    }
    for (let i = 0; i < POLLS; i++) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      const got = await phoneCall({ environmentId, input: { op: "askGet", args: { id } } });
      const outcome = askOutcome(
        got._tag === "Success"
          ? (got.value.value as { status?: string; line?: string } | null)
          : null,
      );
      setPending(outcome.line);
      if (outcome.done) {
        setPending(null);
        said("her", outcome.line);
        return void speak(outcome.line, spoken);
      }
    }
    setHerPhase("idle");
  };

  const voice = useVoiceInputController({
    ownerKey: "tessaya-talk",
    label: `Talk to ${persona?.name ?? "her"}`,
    // the tab's Talk and the Sleeve's share this key; only the one on screen claims it
    hidden: !focused,
    readDraftMessage: () => "",
    selection: { start: 0, end: 0 },
    onChangeDraftMessage: (text) => void ask(text, true),
    onChangeSelection: () => undefined,
  });
  const listening = voice.state.phase === "recording";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- his hold, or her going off screen, stops her voice (an audio player outside React)
  useEffect(() => {
    if (listening || !drawing) hush();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- hush reads the current line
  }, [listening, drawing]);
  // his words as he speaks, from the server's live stream; null when this phone uploads after
  const hearing = voice.liveWords
    ? `${voice.liveWords.committed} ${voice.liveWords.tentative}`.trim() || null
    : null;
  // in the Sleeve a tap starts and a second tap sends (no hold), and raising the phone starts it too
  const toggleTalk = () => (listening ? void voice.stop() : voice.start());
  // hold to talk: his finger may wander while he holds (it never cuts him off), and a slide up locks it on so he can let
  // go and use his hands (on her, on the screen); a tap then sends, as a voice note does on iOS
  const [talkLocked, setTalkLocked] = useState(false);
  const holdFrom = useRef<{ y: number; locked: boolean } | null>(null);
  // a lock lasts only while she listens (a talk that ended on its own leaves none)
  const lockedOn = talkLocked && listening;
  const holdIn = () => {
    holdFrom.current = { y: holdFrom.current?.y ?? 0, locked: lockedOn };
    if (!lockedOn) voice.start();
  };
  const holdOut = () => {
    const was = holdFrom.current;
    holdFrom.current = null;
    if (was?.locked === true) {
      setTalkLocked(false);
      return void voice.stop();
    }
    if (!lockedOn) void voice.stop();
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the Sleeve's motion sensor (outside this view) starts her listening
  useEffect(() => {
    if (!sleeve || handsFree) return;
    setSleeveListen(() => {
      if (!listening) voice.start();
    });
    return () => setSleeveListen(null);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- voice.start is the controller's current start
  }, [sleeve, handsFree, listening]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- her stage (a WebView, outside React) plays her leaving this body and coming back
  useEffect(() => {
    if (!sleeve) return;
    // into his private space she morphs out of this form; when it closes she springs back
    post({ type: "morph", dir: away || privateOpen ? "out" : "in" });
    if ((away || privateOpen) && listening) void voice.stop();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- only her going and coming back moves her
  }, [sleeve, away, privateOpen]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- her stage (a WebView, outside React) holds what her brain calls up
  useEffect(() => {
    if (!cartoon || !drawing) return;
    setSleeveStage((card) => post({ type: "stage", card }));
    return () => setSleeveStage(null);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- post writes to the current page
  }, [cartoon, drawing]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- her voice on the phone route (outside React) moves her mouth and face here
  useEffect(() => {
    if (!drawing) return;
    let speaking = false;
    return onHerVoice((e) => {
      if ("mood" in e) {
        // the loop gives a Tessel's eyes this face: her body shows its nearest own
        const mood = renderFor(VESSELS.body, e.mood, 0.6).face ?? e.mood;
        return post({ type: "cue", cue: { kind: "mood", mood, intensity: 0.6 } });
      }
      if ("gesture" in e) {
        if (Object.hasOwn(GESTURES, e.gesture))
          post({ type: "cue", cue: { kind: "gesture", gesture: e.gesture } });
        return;
      }
      if (e.level === null) {
        speaking = false;
        post(cartoon ? { type: "speak", on: false } : { type: "cue", cue: { kind: "silent" } });
        // what the room loop heard and said is in her one transcript: the latest exchange shows under her
        return void readHistory();
      }
      if (!speaking && cartoon) post({ type: "speak", on: true });
      speaking = true;
      post(
        cartoon
          ? { type: "level", v: e.level }
          : { type: "cue", cue: { kind: "level", value: e.level } },
      );
    });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- post and readHistory reach the current page and environment
  }, [drawing, cartoon]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the island (outside this screen) that she is listening
  useEffect(() => {
    if (listening) setHerPhase("listening");
    else setHerPhase(pending === null ? "idle" : "thinking");
  }, [listening, pending]);

  return (
    <View
      className={sleeve ? "flex-1" : "flex-1 bg-screen"}
      style={{ paddingTop: sleeve ? 0 : insets.top }}
    >
      {drawing ? (
        <WebView<object>
          ref={webView}
          // her stage takes its persona once, as it loads: another persona is another stage
          key={cartoon ? `stage:${persona?.id ?? ""}` : "body"}
          source={{ html: cartoon ? STAGE : PAGE }}
          injectedJavaScriptBeforeContentLoaded={TIER_SCRIPT}
          originWhitelist={["*"]}
          scrollEnabled={false}
          bounces={false}
          style={{ flex: 1, backgroundColor: "transparent" }}
          onLayout={(e) => {
            stage.current = e.nativeEvent.layout.height;
            if (dock || panel === 0) return;
            inset.current = panel / stage.current;
            post({ type: "inset", bottom: inset.current, right: 0 });
          }}
          onMessage={(e) => {
            const data = e.nativeEvent.data;
            if (data.includes('"ready"') && cartoon && persona !== null) {
              post(stageSoul(persona));
              showMoment();
            } else if (data.includes('"ready"')) {
              if (model !== null) postModel(model);
              if (forms !== null) postForms(forms);
              if (outfit !== null) postOutfit(outfit);
              if (drawnForm !== null)
                post({
                  type: "form",
                  form: drawnForm,
                  ...(fromStage.current ? { from: "cartoon" } : {}),
                });
              fromStage.current = false;
            }
            const formed = /"formed","form":"(\w+)","done":(true|false)/.exec(data);
            if (formed !== null && drawnForm !== null)
              setPageForm(formed[2] === "true" ? (formed[1] as TessayaBodyForm) : drawnForm);
            if (data.includes('"touch"')) {
              try {
                void touched(JSON.parse(data) as Record<string, unknown>);
              } catch {
                // not one of her page's messages
              }
            }
            if (data.includes('"shown"')) setBodyShown(true);
            const change = /"changing","on":(true|false)/.exec(data);
            if (change !== null) setChangingForm(change[1] === "true");
            const [, frames, tier] = /"frames","n":(\d+)(?:,"tier":(\d+))?/.exec(data) ?? [];
            if (frames !== undefined && cost.current !== null)
              cost.current = addFrames(
                cost.current,
                Number(frames),
                tier === undefined ? undefined : Number(tier),
              );
          }}
          onLoadStart={() => {
            large.current.clear();
            setBodyShown(false);
            setChangingForm(false);
            setPageForm(null);
            fromStage.current = cartoon;
          }}
          onLoadEnd={() => {
            post({ type: "inset", bottom: inset.current });
            if (model !== null && !cartoon) postModel(model);
            if (forms !== null && !cartoon) postForms(forms);
            if (outfit !== null && !cartoon) postOutfit(outfit);
          }}
        />
      ) : (
        <View className="flex-1" />
      )}
      {bodyShown || cartoon ? null : (
        <View
          pointerEvents="none"
          className="absolute inset-x-0 items-center justify-center gap-3 px-8"
          style={{ top: sleeve ? insets.top : 0, bottom: panel }}
        >
          {formsOf(persona?.character)?.cartoon === "tessaya" ? (
            <Image
              source={require("../welcome/face-neutral.webp")}
              style={sleeve ? { width: 195, height: 158 } : { width: 160, height: 160 }}
              contentFit="contain"
              accessibilityIgnoresInvertColors
            />
          ) : (
            // her face is hers alone: another persona waits as its own initial until its body stands
            <View className="size-32 items-center justify-center rounded-full bg-secondary">
              <Text className="text-5xl font-semibold text-foreground">
                {persona?.name.slice(0, 1) ?? ""}
              </Text>
            </View>
          )}
          <Text
            className="text-center text-base text-foreground-muted"
            style={sleeve ? { display: "none" } : undefined}
          >
            {environmentId === null
              ? paired
                ? "Reconnecting to your machine…"
                : "Pair a computer to start talking"
              : bodyless
                ? `${persona?.name ?? "She"} has no body on your computer yet. You can still talk to ${pronounsOf(persona).them}.`
                : `${persona?.name ?? "She"} is on ${pronounsOf(persona).their} way…`}
          </Text>
        </View>
      )}
      {/* the composer rides up with the keyboard (Android drew the keyboard over it, 6 Dec); the tab bar it clears is under the keyboard then */}
      <KeyboardStickyView
        pointerEvents="box-none"
        style={{ position: "absolute", bottom: 0, left: 0, right: 0, top: dock ? 0 : undefined }}
        offset={{ closed: 0, opened: dock ? 0 : bottom }}
      >
        <Animated.View
          layout={LinearTransition.duration(220)}
          className={`absolute bottom-0 gap-3 ${sleeve ? "pt-4" : "pt-2"} ${dock ? "justify-center" : "inset-x-0"} ${sleeve ? "" : "rounded-t-3xl bg-screen"}`}
          style={
            dock
              ? { top: insets.top + 32, right: 0, width: "42%", paddingRight: insets.right + 24 }
              : {
                  paddingBottom: bottom + 12,
                  paddingLeft: insets.left + 20,
                  paddingRight: insets.right + 20,
                }
          }
          // the panel grows with her reply or the keyboard; her framing keeps her face above it
          onLayout={(e) => {
            if (screenHeight === 0) return;
            if (dock) {
              setPanel(0);
              inset.current = 0;
              return post({
                type: "inset",
                bottom: 0,
                right: e.nativeEvent.layout.width / screenWidth,
              });
            }
            setPanel(e.nativeEvent.layout.height);
            inset.current = e.nativeEvent.layout.height / (stage.current || screenHeight);
            post({ type: "inset", bottom: inset.current, right: 0 });
          }}
        >
          {sleeve ? (
            <SleeveName
              name={persona?.name ?? "Tessaya"}
              mood={mood}
              line={
                listening
                  ? (hearing ?? "Listening")
                  : pending === "…"
                    ? "Thinking"
                    : (pending ?? lines.findLast((l) => l.role === "her")?.text ?? null)
              }
            />
          ) : changingForm ? null : (
            // the latest exchange under her by default, so she has the screen; his whole conversation when he opens it.
            // While she changes form it steps away and comes back once she has landed
            <Animated.View entering={FadeIn.duration(200)} exiting={FadeOut.duration(160)}>
              <TalkHandle open={historyOpen} shown={lines.length > 1} onOpen={setHistoryOpen} />
              <TalkHistory
                lines={historyOpen ? lines : lastExchange(lines)}
                pending={pending}
                hearing={hearing}
                maxHeight={screenHeight * (historyOpen ? 0.5 : 0.2)}
                earlier={historyOpen && earliest !== null ? () => void readHistory(earliest) : null}
              />
            </Animated.View>
          )}
          {voiceNote === null ? null : (
            <Text accessibilityLiveRegion="polite" className="text-xs text-foreground-muted">
              {voiceNote}
            </Text>
          )}
          <ScrollView
            style={sleeve ? { display: "none" } : { flexGrow: 0 }}
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerClassName="gap-2"
          >
            {personas.map((p) => (
              <Pressable
                key={p.id}
                accessibilityRole="button"
                accessibilityState={{ selected: p.id === persona?.id }}
                onPress={() => wear(p.id)}
                className={`rounded-full px-3 py-1.5 ${p.id === persona?.id ? "bg-primary" : "bg-secondary"}`}
              >
                <Text
                  className={p.id === persona?.id ? "text-primary-foreground" : "text-foreground"}
                >
                  {p.name}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
          {mic === "ask" && paired ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => void allowMic()}
              className="items-center gap-1 rounded-full bg-secondary py-4"
            >
              <Text className="text-foreground">Let {persona?.name ?? "her"} hear you</Text>
              <Text className="text-xs text-foreground-muted">
                She listens only while you hold the button.
              </Text>
            </Pressable>
          ) : null}
          {mic === "denied" && paired ? (
            <View className="gap-2">
              <View className="flex-row items-center gap-2 rounded-full bg-secondary px-4">
                <TextInput
                  value={typed}
                  onChangeText={setTyped}
                  placeholder={`Type to ${persona?.name ?? "her"}`}
                  returnKeyType="send"
                  onSubmitEditing={() => {
                    // kept while no machine is reached, so a dropped link never loses what he typed
                    if (environmentId === null) return;
                    void ask(typed, false);
                    setTyped("");
                  }}
                  className="flex-1 py-3 text-base text-foreground"
                />
              </View>
              <Pressable accessibilityRole="link" onPress={() => void Linking.openSettings()}>
                <Text className="text-center text-xs text-foreground-muted">
                  Microphone access is off for this app. Turn it on in Settings to talk to{" "}
                  {persona?.name ?? "her"}.
                </Text>
              </Pressable>
            </View>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              handsFree
                ? `Talk to ${persona?.name ?? "her"}`
                : lockedOn
                  ? "Tap to send"
                  : listening
                    ? "Let go to send, or slide up to keep listening"
                    : `Hold to talk to ${persona?.name ?? "her"}`
            }
            style={
              mic === "granted" || mic === "unknown" || environmentId === null
                ? sleeve
                  ? { backgroundColor: "rgba(238,237,228,0.10)" }
                  : undefined
                : { display: "none" }
            }
            disabled={!voice.isAvailable || environmentId === null}
            onPress={handsFree ? () => void phoneTalk() : sleeve ? toggleTalk : undefined}
            onPressIn={sleeve ? undefined : holdIn}
            onPressOut={sleeve ? undefined : holdOut}
            pressRetentionOffset={sleeve ? undefined : HOLD_ANYWHERE}
            onTouchStart={(e) => {
              if (!sleeve) holdFrom.current = { y: e.nativeEvent.pageY, locked: lockedOn };
            }}
            onTouchMove={(e) => {
              const from = holdFrom.current;
              if (sleeve || from === null || lockedOn || !listening) return;
              if (from.y - e.nativeEvent.pageY > LOCK_SLIDE) {
                setTalkLocked(true);
                void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => undefined);
              }
            }}
            className={`items-center rounded-full py-4 ${sleeve ? "" : listening ? "bg-primary" : "bg-secondary"}`}
          >
            <Text
              className={listening ? "text-primary-foreground" : "text-foreground"}
              style={sleeve ? { color: PAPER, opacity: listening ? 1 : 0.7 } : undefined}
            >
              {environmentId === null
                ? paired
                  ? "Reconnecting to your machine…"
                  : "Pair with one of your machines to start talking"
                : handsFree
                  ? "Tap, or pick me up, to talk"
                  : listening
                    ? sleeve || lockedOn
                      ? "Listening… tap to send"
                      : "Listening… let go to send, slide up to lock"
                    : sleeve
                      ? "Tap, or pick me up, to talk"
                      : `Hold to talk to ${persona?.name ?? "her"}`}
            </Text>
          </Pressable>
        </Animated.View>
      </KeyboardStickyView>
    </View>
  );
}

/**
 * The grip on his conversation: a tap or a swipe up opens all of it over her, a tap or a swipe down leaves only the
 * latest exchange (a sheet's own handle on iOS).
 */
function TalkHandle(props: {
  readonly open: boolean;
  readonly shown: boolean;
  /** A state setter (stable across renders: the swipe below is made once). */
  readonly onOpen: (open: boolean) => void;
}) {
  const [swipe] = useState(() =>
    PanResponder.create({
      onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dy) > 8 && Math.abs(g.dy) > Math.abs(g.dx),
      onPanResponderRelease: (_e, g) => {
        if (g.dy < -16) props.onOpen(true);
        else if (g.dy > 16) props.onOpen(false);
      },
    }),
  );
  if (!props.shown && !props.open) return <View className="h-2" />;
  return (
    <Pressable
      {...swipe.panHandlers}
      accessibilityRole="button"
      accessibilityLabel={props.open ? "Show only the latest" : "Show the whole conversation"}
      onPress={() => props.onOpen(!props.open)}
      hitSlop={{ top: 8, bottom: 8, left: 40, right: 40 }}
      className="items-center pb-2 pt-1"
    >
      <View className="h-1 w-9 rounded-full bg-foreground-muted opacity-40" />
    </Pressable>
  );
}

/** His conversation with her, newest at the bottom: her last line is the largest thing here, his last words above it. */
const endReached = (n: {
  readonly contentOffset: { readonly y: number };
  readonly layoutMeasurement: { readonly height: number };
  readonly contentSize: { readonly height: number };
}) => n.contentOffset.y + n.layoutMeasurement.height >= n.contentSize.height - 24;

function TalkHistory(props: {
  readonly lines: ReadonlyArray<TalkLine>;
  readonly pending: string | null;
  /** What he is saying now, before it is sent. */
  readonly hearing: string | null;
  readonly maxHeight: number;
  readonly earlier: (() => void) | null;
}) {
  const scroller = useRef<ScrollViewInstance>(null);
  // follows the newest line unless he has scrolled up to read
  const atEnd = useRef(true);
  const [now] = useState(() => Date.now());
  const rows = talkRows(props.lines, now);
  const lastHer = rows.findLastIndex((r) => r.kind === "line" && r.role === "her");
  // to the end once the content's new size is laid out natively: scrolled in the same pass, Android stopped at the old
  // end and left her newest answer after its first words (real phone, 5 Dec)
  const toEnd = () => {
    scroller.current?.scrollToEnd({ animated: false });
    requestAnimationFrame(() => scroller.current?.scrollToEnd({ animated: false }));
  };
  if (rows.length === 0 && props.pending === null && props.hearing === null) return null;
  return (
    <ScrollView
      ref={scroller}
      style={{ maxHeight: props.maxHeight }}
      contentContainerClassName="gap-2"
      showsVerticalScrollIndicator={false}
      // only his own scrolling moves the mark: a scroll event from the content growing (the newest answer set larger)
      // read as "scrolled up" and left that answer under the persona chips (real phone, 5 Dec)
      onScrollEndDrag={(e) => void (atEnd.current = endReached(e.nativeEvent))}
      onMomentumScrollEnd={(e) => void (atEnd.current = endReached(e.nativeEvent))}
      onContentSizeChange={() => {
        // he just asked: her answer is what he waits for, wherever he had scrolled
        if (props.pending !== null) atEnd.current = true;
        if (atEnd.current) toEnd();
      }}
      onLayout={() => {
        if (atEnd.current) toEnd();
      }}
    >
      {props.earlier === null ? null : (
        <Pressable accessibilityRole="button" onPress={props.earlier} className="py-1">
          <Text className="text-center text-xs text-foreground-muted">Earlier</Text>
        </Pressable>
      )}
      {rows.map((r, i) =>
        r.kind === "day" ? (
          <Text
            key={r.key}
            className="pt-2 text-center text-xs uppercase tracking-wide text-foreground-muted"
          >
            {r.label}
          </Text>
        ) : (
          <View key={r.key} className={r.role === "them" ? "items-end pl-12" : "items-start pr-6"}>
            <Text
              className={
                r.private
                  ? "text-sm italic text-foreground-muted"
                  : r.role === "them"
                    ? "text-sm text-foreground-muted"
                    : i === lastHer && props.pending === null
                      ? "text-xl text-foreground"
                      : "text-base text-foreground"
              }
            >
              {r.text}
            </Text>
          </View>
        ),
      )}
      {props.hearing === null ? null : (
        <View className="items-end pl-12">
          <Text className="text-sm text-foreground-muted">{props.hearing}</Text>
        </View>
      )}
      {props.pending === null ? null : (
        <Text className="text-xl text-foreground">{props.pending}</Text>
      )}
    </ScrollView>
  );
}
