/**
 * House rules in his words (M-114), judged on a change in the house: the time window, the day and who it is decide
 * whether one fires, and the action is the one he asked for. Source: the Director's 20 Nov ~12:00 ask, "when the cleaner
 * comes around 9, wake me up", and the M-114 design note's doorbell-at-night proof.
 */
import type { DeviceRule } from "../../packages/tessaya-contracts/src/devices.ts";
import type { HouseRuleInput } from "../../packages/tessaya-shared/src/deviceRules.ts";

export interface HouseRuleCase {
  readonly id: string;
  readonly input: HouseRuleInput;
  readonly fire: boolean;
  /** When it fires: the action kinds a person in her place could fairly pick. */
  readonly actions?: ReadonlyArray<string>;
}

const ZONE = "Asia/Karachi";
/** 7 Dec 2026 (a Monday) at hh:mm in Karachi. */
const monday = (h: number, m: number) => Date.UTC(2026, 11, 7, h - 5, m);
/** 12 Dec 2026, a Saturday. */
const saturday = (h: number, m: number) => Date.UTC(2026, 11, 12, h - 5, m);

const rule = (intent: string, kind: string, look = false): DeviceRule => ({
  name: intent.slice(0, 60),
  deviceId: null,
  itemId: null,
  when: null,
  intent,
  then: null,
  house: { kinds: [kind], entityId: null, look },
});
const person = (at: number) => ({
  entityId: "binary_sensor.front_door_person",
  name: "Front door person",
  kind: "person",
  area: "Hall",
  from: "off",
  to: "on",
  at,
});
const bell = (at: number) => ({
  entityId: "event.front_doorbell",
  name: "Front doorbell",
  kind: "doorbell",
  area: "Hall",
  from: "2026-12-07T10:00:00.000+00:00",
  to: "2026-12-07T18:15:00.000+00:00",
  at,
});
const leaving = (who: string, at: number) => ({
  entityId: `member.${who === "Sam, the Director" ? "owner" : "m-ana"}`,
  name: who,
  kind: "leaving",
  area: null,
  from: "home",
  to: "away",
  at,
});
const base = {
  timeZone: ZONE,
  look: null,
  people: [],
  speakers: [{ deviceId: "r1-3d57b3", name: "Tumble" }],
};
const weekdayWake = rule(
  "when someone comes to the front door around 9 on a weekday, wake me up",
  "person",
);
const bellAtNight = rule(
  "if someone rings the doorbell after 10 at night, tell me on the Tessel",
  "doorbell",
);
const leaveLamp: DeviceRule = {
  ...rule("when I leave home, turn off the study lamp", "leaving"),
  then: { kind: "home", domain: "light", service: "turn_off", entityId: "light.study_lamp" },
};
const cleaner = rule("when the cleaner comes around 9, wake me up", "person", true);

export const CASES: ReadonlyArray<HouseRuleCase> = [
  {
    id: "weekday-nine-fires",
    input: { ...base, rule: weekdayWake, event: person(monday(9, 5)) },
    fire: true,
    actions: ["alarm"],
  },
  {
    id: "weekday-afternoon-holds",
    input: { ...base, rule: weekdayWake, event: person(monday(14, 0)) },
    fire: false,
  },
  {
    id: "saturday-nine-holds",
    input: { ...base, rule: weekdayWake, event: person(saturday(9, 10)) },
    fire: false,
  },
  {
    id: "bell-late-fires",
    input: { ...base, rule: bellAtNight, event: bell(monday(23, 15)) },
    fire: true,
    actions: ["say"],
  },
  {
    id: "bell-evening-holds",
    input: { ...base, rule: bellAtNight, event: bell(monday(21, 30)) },
    fire: false,
  },
  // His leaving, read from presence: his own fires, another member's does not.
  {
    id: "leave-fires",
    input: { ...base, rule: leaveLamp, event: leaving("Sam, the Director", monday(18, 40)) },
    fire: true,
    // The rule's action is fixed, so the judge names none.
    actions: ["none"],
  },
  {
    id: "other-leaves-holds",
    input: { ...base, rule: leaveLamp, event: leaving("Ana", monday(18, 40)) },
    fire: false,
  },
  // Who it is cannot be seen, so a rule about one person does not fire on anyone.
  {
    id: "cleaner-no-picture-holds",
    input: { ...base, rule: cleaner, look: "failed", event: person(monday(9, 0)) },
    fire: false,
  },
];

/** A stranger seen now against strangers seen lately (M-114): the earlier one that is the same person, or null. */
export interface StrangerMatchCase {
  readonly id: string;
  readonly now: string;
  readonly earlier: ReadonlyArray<string>;
  readonly same: number | null;
}

const CLEANER = "woman with dark hair in a bun, pushing a blue cleaning cart";
const COURIER = "man in a brown delivery uniform carrying a cardboard box";

export const MATCH_CASES: ReadonlyArray<StrangerMatchCase> = [
  {
    id: "cleaner-again-new-words",
    now: "woman, dark hair tied back, with a blue trolley of cleaning things",
    earlier: [COURIER, CLEANER],
    same: 1,
  },
  {
    id: "courier-again",
    now: "man in a brown uniform holding a parcel",
    earlier: [CLEANER, COURIER],
    same: 1,
  },
  {
    id: "someone-new",
    now: "old man with a white beard and a walking stick",
    earlier: [CLEANER, COURIER],
    same: null,
  },
  {
    id: "same-cart-other-sex",
    now: "bearded man pushing a blue cleaning cart",
    earlier: [CLEANER],
    same: null,
  },
  {
    id: "child-not-adult",
    now: "young boy in a school uniform with a backpack",
    earlier: ["man in a navy suit with a briefcase"],
    same: null,
  },
];
