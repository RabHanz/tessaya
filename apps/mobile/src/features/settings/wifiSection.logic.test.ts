import { expect, it } from "vite-plus/test";

import { wifiHeldOn } from "./wifiSection.logic";

const hub = (id: string, label: string, current: boolean) => ({ id, label, urls: [], current });

it("names the server a Tessel is on when this one never hears her networks", () => {
  const d = { hubs: [hub("env-hive", "hive", false), hub("env-onnyx", "onnyx", true)] };
  expect(wifiHeldOn(d, "env-hive")).toBe("onnyx");
  expect(wifiHeldOn(d, "env-onnyx")).toBeNull();
  expect(wifiHeldOn({}, "env-hive")).toBeNull();
});
