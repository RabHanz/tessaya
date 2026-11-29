import { expect, it } from "vite-plus/test";

import { wifiHeldOn } from "./wifiSection.logic";

const hub = (id: string, label: string, current: boolean) => ({ id, label, urls: [], current });

it("names the server a Tessel is on when this one never hears her networks", () => {
  const d = { hubs: [hub("env-studio", "studio", false), hub("env-home", "home", true)] };
  expect(wifiHeldOn(d, "env-studio")).toBe("home");
  expect(wifiHeldOn(d, "env-home")).toBeNull();
  expect(wifiHeldOn({}, "env-studio")).toBeNull();
});
