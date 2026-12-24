import { it as effectIt } from "@effect/vitest";
import { diagnose } from "@t3tools/tessaya-shared/health";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect, it } from "vite-plus/test";

import { DeviceRegistry } from "../home/DeviceRegistry.ts";
import { HomeDevices } from "../home/HomeDevices.ts";
import { loginMismatch, snapshot } from "./TessayaHealth.ts";

const account = (active: boolean, headroomPercent: number) =>
  ({
    key: active ? "6" : "5",
    label: active ? "acct6" : "acct5",
    email: null,
    organizationName: null,
    active,
    usable: true,
    unusableReason: null,
    headroomPercent,
    windows: [],
    usageCheckedAt: null,
  }) as const;

describe("her login against the active account", () => {
  it("raises a spent login while the active account has room, and nothing when they agree", () => {
    const pool = { accounts: [account(true, 97), account(false, 0)] };
    // 21 Nov: ~/.claude held a spent login while the active account had 97% left.
    expect(loginMismatch({ until: "Nov 23, 6pm" }, pool)?.note).toContain(
      "the machine login is not that account",
    );
    // The active account is spent too: her answer is true, nothing to raise.
    expect(loginMismatch({ until: "Nov 23" }, { accounts: [account(true, 3)] })).toBeNull();
    // Nothing spent lately: nothing to compare.
    expect(loginMismatch(null, pool)).toBeNull();
  });
});

effectIt.effect(
  "names the Tessel that is gone and since when, though its own flag still says online",
  () =>
    Effect.gen(function* () {
      const now = 1_797_800_000_000;
      yield* TestClock.setTime(now);
      const devices = (online: boolean | null, heardOnline: boolean) => {
        const registered = {
          deviceId: "r1-1",
          online: heardOnline,
          lastSeenAt: DateTime.formatIso(DateTime.makeUnsafe(now - 8 * 86_400_000)),
        };
        return Layer.mergeAll(
          Layer.mock(HomeDevices)({
            overview: Effect.succeed({
              devices: [
                { id: "r1-1", name: "Tessel (r1-1)", configured: true, online, rssi: null },
              ],
              registry: [registered],
            } as never),
            heardHealth: Effect.succeed([]),
          }),
          Layer.mock(DeviceRegistry)({
            list: Effect.succeed([]),
            value: (_, item) => Effect.succeed(item === "body.current" ? "Tumble" : null),
          }),
        );
      };
      for (const online of [true, null])
        expect(
          diagnose(yield* snapshot().pipe(Effect.provide(devices(online, false)))).findings.filter(
            (f) => /^(loop|offline):/.test(f.key),
          ),
        ).toMatchObject([{ key: "offline:r1-1", says: "Tumble has been offline for 8 days" }]);
      // On, and its loop silent: the loop's fault, as before.
      expect(
        diagnose(yield* snapshot().pipe(Effect.provide(devices(true, true)))).findings.map(
          (f) => f.key,
        ),
      ).toContain("loop:r1-1");
    }),
);
