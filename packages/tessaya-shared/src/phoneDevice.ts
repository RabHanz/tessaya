/**
 * The phone as one of Tessaya's vessels (R1-P13), a stub: what it can say about itself today without new native
 * modules (its model and system, and whether it has motion sensors). Battery, charging and location join when
 * expo-battery and expo-location are added; the registry takes the new items with no server change.
 */
import type { DeviceManifest } from "@t3tools/tessaya-contracts";
import { BODY_FORM_ITEM } from "./cast.ts";

export interface PhoneFacts {
  readonly installId: string;
  readonly model: string | null;
  readonly os: string | null;
  readonly motion: boolean;
  /** The app's version and the over-the-air update it runs, for the brain's fleet check (M-146). */
  readonly app?: { readonly version: string | null; readonly update: string | null };
  /** It is her Sleeve: a body of hers, which feels and can act for him (M-158, REQ-25-168). */
  readonly sleeve?: boolean;
  /** His private layer answers on this server, so the Sleeve can open it (M-133). */
  readonly private?: boolean;
  /** Her Sleeve's own settings (REQ-25-096), when it is one. */
  readonly settings?: { readonly awake: boolean; readonly quiet: boolean };
}

/**
 * What a phone body lets her feel and do. Everything she does hands off to him (he presses call or send) or is her own
 * presence; nothing here acts unseen. Hers only while it is her Sleeve, where its act runner lives.
 */
const SLEEVE_ITEMS: DeviceManifest["items"] = [
  {
    id: "imu.moments",
    label: "Handled",
    type: "string",
    access: "event",
    safety: "free",
    report: "on-change",
    group: "sensors",
    description:
      "being picked up, raised to him, shaken or put face down (moments only, never the sensor stream)",
  },
  {
    id: "skin.screen",
    label: "Touch",
    type: "string",
    access: "event",
    safety: "free",
    report: "on-change",
    group: "sensors",
    description: "his fingers on her on the screen: where, how hard, over how much skin",
  },
  {
    id: "phone.call",
    label: "Call",
    type: "string",
    access: "write",
    safety: "confirm",
    report: "on-change",
    group: "phone",
    description: "opens a call to a number on his phone; he presses call",
  },
  {
    id: "phone.message",
    label: "Text",
    type: "string",
    access: "write",
    safety: "confirm",
    report: "on-change",
    group: "phone",
    description: "a text to send, as 'number: message'; it opens on his phone and he presses send",
  },
  {
    id: "phone.share",
    label: "Share",
    type: "string",
    access: "write",
    safety: "confirm",
    report: "on-change",
    group: "phone",
    description: "opens his share sheet with this text, for any app he picks",
  },
  {
    id: "phone.notify",
    label: "Notify",
    type: "string",
    access: "write",
    safety: "free",
    report: "on-change",
    group: "phone",
    description:
      "a notification on his lock screen, for when he is not looking at her (needs him to have let the app notify him)",
  },
  {
    id: "phone.stage",
    label: "Show on her screen",
    type: "string",
    access: "write",
    safety: "free",
    report: "on-change",
    group: "phone",
    description:
      "holds up a live thing beside her on his phone's screen, whenever he asks to see one there (\"show me my timer\"): set it this turn, with no need to read it first, rather than only saying what it reads or offering to. 'timer' (his running timer, counting down), 'today' (the rest of today from Coming up), or 'note: <text>', 'weather: <what it is like>', 'music: <what is playing>', 'call: <who>' from what your tools read; 'clear' puts away the one she holds as soon as he says so (\"put that away\")",
  },
];

const PRIVATE_ITEM: DeviceManifest["items"][number] = {
  id: "phone.private",
  label: "Private",
  type: "string",
  access: "write",
  safety: "free",
  report: "on-change",
  group: "phone",
  description:
    "'open' asks for his private space on this phone: it opens only after his Face ID or PIN there; 'close' shuts it and you are back on his screen",
};
/** Her Sleeve's own settings, read and changed by voice as in its Settings. */
const SLEEVE_SETTINGS: DeviceManifest["items"] = [
  {
    id: "sleeve.awake",
    label: "Stay awake while charging",
    type: "bool",
    access: "write",
    safety: "free",
    report: "on-change",
    group: "settings",
    description:
      "keeps her screen on while the phone charges (on unless he turns it off); alone it still dims, and goes dark at night",
  },
  {
    id: "sleeve.quiet",
    label: "Quiet notifications",
    type: "bool",
    access: "write",
    safety: "free",
    report: "on-change",
    group: "settings",
    description: "the app's notifications arrive without sound or banner while she is on screen",
  },
];

/** A value in a vessel publish that says where its member is (B-043), noted as presence and never kept as an item. */
export const HERE_ITEM = "presence.here";
export const HERE_SIGNALS = ["foreground", "background", "home", "away"] as const;

export const phoneDeviceId = (installId: string): string =>
  `phone-${
    installId
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "")
      .slice(0, 24) || "unknown"
  }`;

export const phoneManifest = (facts: PhoneFacts): DeviceManifest => ({
  deviceId: phoneDeviceId(facts.installId),
  kind: "phone",
  name: facts.model ?? "Phone",
  schema: 1,
  ...(facts.app?.version == null ? {} : { version: facts.app.version.slice(0, 60) }),
  ...(facts.app?.update == null ? {} : { firmware: `update ${facts.app.update.slice(0, 8)}` }),
  items: [
    // the forms her body here draws and changes between (the Cast's form op reads it)
    {
      id: BODY_FORM_ITEM,
      label: "Her forms",
      type: "enum",
      values: ["cartoon", "human", "animal"],
      access: "read",
      safety: "free",
      group: "body",
      description: "the forms her body on this phone can take",
    },
    {
      id: "system.model",
      label: "Model",
      type: "string",
      access: "read",
      safety: "free",
      report: "on-change",
      group: "system",
      description: "the phone's make and model",
    },
    {
      id: "system.os",
      label: "System",
      type: "string",
      access: "read",
      safety: "free",
      report: "on-change",
      group: "system",
      description: "the phone's operating system and version",
    },
    {
      id: "sensors.motion",
      label: "Motion sensors",
      type: "bool",
      access: "read",
      safety: "free",
      report: "on-change",
      group: "sensors",
      description: "whether the phone has motion sensors Tessaya can use",
    },
    {
      id: "talk.cost",
      label: "Talk tab cost",
      type: "string",
      access: "read",
      safety: "free",
      report: "on-change",
      group: "system",
      description:
        "what her body costs the phone: frames drawn a minute and JS-thread busy share over ten minutes on the Talk tab, and ten in the background (D-038)",
    },
    {
      id: "body.tags",
      label: "Body tags",
      type: "list",
      access: "read",
      safety: "free",
      report: "on-change",
      group: "body",
      description: "the body tag the phone was last seated on, read by its own NFC",
    },
    // a call leg on the home's call bridge (PhoneLink's call contract), as a Tessel in call mode
    {
      id: "call.state",
      label: "Call",
      type: "enum",
      values: ["idle", "ringing", "live"],
      access: "read",
      safety: "free",
      group: "comms",
      description: "whether a call is ringing or live on this phone",
    },
    ...(facts.sleeve === true ? SLEEVE_SETTINGS : []),
    ...(facts.sleeve === true ? SLEEVE_ITEMS : []),
    ...(facts.sleeve === true && facts.private === true ? [PRIVATE_ITEM] : []),
  ],
});

export const phoneValues = (facts: PhoneFacts) => [
  { itemId: "system.model", value: facts.model ?? "unknown" },
  { itemId: "system.os", value: facts.os ?? "unknown" },
  { itemId: "sensors.motion", value: facts.motion },
  ...(facts.sleeve === true && facts.settings !== undefined
    ? [
        { itemId: "sleeve.awake", value: facts.settings.awake },
        { itemId: "sleeve.quiet", value: facts.settings.quiet },
      ]
    : []),
];
