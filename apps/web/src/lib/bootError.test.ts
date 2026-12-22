import type { DesktopBridge, DesktopCliCommandState } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  type BootErrorEnvironment,
  BootStallError,
  buildErrorReport,
  resolveTriageCommand,
  watchBoot,
} from "./bootError";

const desktopWith = (getState: () => Promise<DesktopCliCommandState>) =>
  ({ cliCommand: { getState } }) as unknown as DesktopBridge;

const notOnPath = (launcherPath: string | null): DesktopCliCommandState => ({
  supported: launcherPath !== null,
  installedPath: null,
  onPath: false,
  launcherPath,
});

describe("resolveTriageCommand", () => {
  it("prefers t3 on PATH, then the desktop launcher", async () => {
    const onPath = { ...notOnPath("/home/me/.t3/bin/t3"), onPath: true };
    await expect(resolveTriageCommand(desktopWith(async () => onPath))).resolves.toBe("t3 triage");
    await expect(
      resolveTriageCommand(desktopWith(async () => notOnPath("/home/me/.t3/bin/t3"))),
    ).resolves.toBe("/home/me/.t3/bin/t3 triage");
  });
});

const environment: BootErrorEnvironment = {
  version: "0.1.3-nightly.20261026.3707",
  channel: "nightly",
  surface: "web",
  platform: "MacIntel",
  userAgent: "Test",
  time: "2026-10-26T00:00:00.000Z",
};

describe("buildErrorReport", () => {
  it("drops hosts and tokens from URLs in the error", () => {
    const error = new TypeError(
      "Failed to fetch dynamically imported module: http://studio.tail1234.ts.net:3773/assets/a.js?pair=SECRET#token=SECRET",
      {
        cause: new Error(
          "ws://studio.tail1234.ts.net:3773/ws?token=SECRET closed, main-a.js?sig=SECRET",
        ),
      },
    );
    error.stack = `TypeError: ${error.message}\n    at http://studio.tail1234.ts.net:3773/src/main.tsx?t=1:10:5`;
    const report = buildErrorReport(error, environment);
    expect(report).not.toContain("SECRET");
    expect(report).not.toContain("tail1234");
    expect(report).toContain("module: /assets/a.js\n    at /src/main.tsx:10:5");
    expect(report).toContain("Caused by: Error: /ws closed, main-a.js");
    expect(report).toContain("Version: 0.1.3-nightly.20261026.3707");
  });
});

describe("watchBoot", () => {
  const never = new Promise<never>(() => {});

  it("reports a stall while the app files or the startup never settle", async () => {
    vi.useFakeTimers();
    try {
      for (const [load, stage] of [
        [() => never, "files"],
        [async () => ({ startup: never }), "startup"],
      ] as const) {
        const onFailure = vi.fn();
        void watchBoot(load, onFailure, 1_000);
        await vi.advanceTimersByTimeAsync(999);
        expect(onFailure).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(onFailure).toHaveBeenCalledWith(new BootStallError({ stage }));
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("stays quiet once started and passes a startup error through", async () => {
    vi.useFakeTimers();
    try {
      const started = vi.fn();
      await watchBoot(async () => ({ startup: Promise.resolve() }), started, 1_000);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(started).not.toHaveBeenCalled();

      const failed = vi.fn();
      const error = new Error("chunk failed");
      await watchBoot(async () => ({ startup: Promise.reject(error) }), failed, 1_000);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(failed.mock.calls).toEqual([[error]]);
    } finally {
      vi.useRealTimers();
    }
  });
});
