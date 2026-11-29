import { expect, it } from "vite-plus/test";

import type { connectMqtt } from "@t3tools/tessaya-shared/mqtt";

import { connectBrainBridge } from "./brainBridge.ts";

type Options = Parameters<typeof connectMqtt>[0];

/** Two pretend brokers: what each client was given, and what went out on the brain's hub. */
const rig = () => {
  const clients = new Map<string, Options>();
  const sent: Array<{ topic: string; payload: string; retain: boolean }> = [];
  const connect = ((o: Options) => {
    clients.set(o.url, o);
    return {
      publish: (topic: string, payload: Uint8Array | string, retain?: boolean) =>
        void (
          o.url === "brain" &&
          sent.push({ topic, payload: Buffer.from(payload).toString(), retain: retain === true })
        ),
      connected: () => true,
      close: () => {},
    };
  }) as typeof connectMqtt;
  connectBrainBridge({
    hub: "hub",
    hubLogin: {},
    brain: "brain",
    brainLogin: { user: "bus" },
    clientSuffix: "t",
    here: () => true,
    deliver: () => {},
    log: () => {},
    connect,
  });
  return {
    sent,
    fromHub: (topic: string, payload: string) =>
      clients.get("hub")!.onMessage(topic, Buffer.from(payload)),
    brainReconnects: () => clients.get("brain")!.onConnect?.(),
  };
};

it("gives a restarted brain her retained state again, so her online flag is never lost", () => {
  const r = rig();
  r.fromHub("freya/r1/tumble/state/online", "1");
  r.fromHub("freya/r1/tumble/state/power", '{"charging":true}');
  r.fromHub("freya/r1/tumble/event/wake/kws", "{}");
  r.fromHub("freya/r1/tumble/state/cleared", "x");
  r.fromHub("freya/r1/tumble/state/cleared", "");
  r.sent.length = 0;

  r.brainReconnects();

  expect(r.sent).toEqual([
    { topic: "freya/r1/tumble/state/online", payload: "1", retain: true },
    { topic: "freya/r1/tumble/state/power", payload: '{"charging":true}', retain: true },
  ]);
});

it("replays her latest word, not an earlier one", () => {
  const r = rig();
  r.fromHub("freya/r1/tumble/state/online", "1");
  r.fromHub("freya/r1/tumble/state/online", "0");
  r.sent.length = 0;
  r.brainReconnects();
  expect(r.sent).toEqual([{ topic: "freya/r1/tumble/state/online", payload: "0", retain: true }]);
});
