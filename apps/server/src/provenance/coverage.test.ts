// @effect-diagnostics nodeBuiltinImport:off - the gate reads the wiring as source, the only way to see a bypass.
/**
 * The provenance coverage gate (B-046), like the voice-parity gate: a new tool, RPC, device command, job or Tessel
 * event must reach the action log without anyone remembering to add a line. Each check pins the one choke point
 * that does it, so a new path around it fails here.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import {
  BATON_DEVICES_WS_METHODS,
  BATON_RECORD_WS_METHODS,
  TessayaRpcGroup,
} from "@t3tools/tessaya-contracts";
import { ORCHESTRATION_V2_WS_METHODS, WsRpcGroup } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { describe, expect, it } from "vite-plus/test";

import { RpcInstrumentation } from "../observability/RpcInstrumentation.ts";
import { layerMemory } from "../tessaya/TessayaDatabase.ts";
import { ActionLog, layer as actionLogLayer } from "./ActionLog.ts";
import { isToolPoll, toolOpOf } from "./polls.ts";
import { repeatedFault, roomActionOf } from "./roomActions.ts";
import { rpcActionLayer, rpcChangesState } from "./rpcActions.ts";

const src = (file: string) =>
  NodeFS.readFileSync(NodePath.join(import.meta.dirname, "..", file), "utf8");

describe("every action reaches the log", () => {
  it("every MCP tool is registered through the wrapper that records it", () => {
    const mcp = src("mcp/McpHttpServer.ts");
    // The only two registration paths, both through withToolSpans, which records each call as tool.call.
    expect(mcp).toMatch(
      /withToolAnalytics\(\s*withToolResultCapture\(\s*withToolSpans\(\s*withClientInput\(\s*withAdvertisedSchemas/,
    );
    expect(mcp).toContain(
      "Layer.effectDiscard(withToolAnalytics(withToolResultCapture(withToolSpans(register))))",
    );
    expect(mcp).toMatch(/kind: "tool\.call"/);
    // The one way past it is a linked server's named poll.
    expect(mcp.match(/isToolPoll\(/g)).toHaveLength(1);
    expect(mcp).toContain("isToolPoll(name, payload, caller?.client?.linked === true)");
    // No toolkit registers anywhere else.
    for (const file of NodeFS.readdirSync(NodePath.join(import.meta.dirname, ".."), {
      recursive: true,
    })) {
      const name = String(file);
      if (!name.endsWith(".ts") || name.endsWith(".test.ts") || name.endsWith("McpHttpServer.ts"))
        continue;
      const text = src(name);
      expect(text.includes("McpServer.registerToolkit") || text.includes(".addTool("), name).toBe(
        false,
      );
    }
  });

  it("every client RPC goes through the middleware that records the ones that change something", () => {
    const ws = src("ws.ts");
    expect(ws).toContain("rpcActionLayer(session)");
    expect(ws).not.toContain("rpcInstrumentationLayer");
    // Every method is classified; a mutation is never mistaken for a read by a missing scope.
    const tags = [...WsRpcGroup.requests.keys(), ...TessayaRpcGroup.requests.keys()];
    expect(tags.length).toBeGreaterThan(50);
    expect(rpcChangesState(ORCHESTRATION_V2_WS_METHODS.dispatchCommand)).toBe(true);
    expect(rpcChangesState(BATON_RECORD_WS_METHODS.list)).toBe(false);
    expect(rpcChangesState(BATON_DEVICES_WS_METHODS.call)).toBe(true);
    expect(rpcChangesState("a.method.nobody.mapped")).toBe(true);
  });

  it("a linked server's polls are not actions; its changes, and anything not known to only ask, are (24 Dec)", () => {
    const brain = (op: string, payload: unknown) =>
      isToolPoll("tessaya_brain", { op, payload }, true);
    const polls: ReadonlyArray<readonly [string, unknown]> = [
      ["actions", { rows: [] }],
      ["fingerprint", { id: "x" }],
      ["moodView", { p: null, m: null, z: null }],
      ["voiceLearning", {}],
      ["voiceIdGate", {}],
      ["pronounce", {}],
      ["vocabulary", { change: null }],
      ["consent", { a: "read" }],
      ["householdSettings", { a: "read" }],
      ["preferences", { a: "rows", member: null }],
      ["threads", { a: "list", persona: null }],
      ["memory", { m: "list", args: [], viewer: "server" }],
      ["cast", { a: "view" }],
      ["cast", { a: "desks", server: "s", desks: [] }],
      ["cast", { a: "call", input: { op: "view" }, verified: false, visitOk: false }],
      ["inbox", { op: "pending", args: {} }],
      ["inbox", { op: "desk", args: { op: "take", args: {} } }],
    ];
    const acts: ReadonlyArray<readonly [string, unknown]> = [
      ["voiceIdGate", { set: {} }],
      ["pronounce", { word: "Freya", sayAs: "Fray-uh" }],
      ["vocabulary", { change: { verb: "learn", entries: [] } }],
      ["vocabulary", { change: null, pairs: [{}] }],
      ["consent", { a: "set", key: "k", allow: false }],
      ["consent", { a: "merge", grants: [] }],
      ["householdSettings", { a: "set", patch: {} }],
      ["preferences", { a: "set", member: "m", key: "k", value: null }],
      ["threads", { a: "said", lines: [] }],
      ["memory", { m: "forget", args: ["id"], viewer: "server" }],
      ["cast", { a: "call", input: { op: "sendHome" }, verified: true, visitOk: true }],
      ["inbox", { op: "answerPrompt", args: { id: "i", index: 0 } }],
      ["inbox", { op: "desk", args: { op: "answer", args: {} } }],
      ["mood", { e: { kind: "praise" } }],
      ["privatePepper", {}],
      // Queued while the brain was away: always a change.
      ["outbox", { id: "1", op: "consent", payload: { a: "read" } }],
      // A shape or an op this doesn't know.
      ["consent", null],
      ["voiceIdGate", "off"],
      ["constructor", {}],
    ];
    expect(polls.filter(([op, payload]) => !brain(op, payload))).toEqual([]);
    expect(acts.filter(([op, payload]) => brain(op, payload))).toEqual([]);

    const peer = (op: string) => isToolPoll("household_peer", { input: { op } }, true);
    expect([peer("list"), peer("voices"), peer("invite"), peer("remove")]).toEqual([
      true,
      true,
      false,
      false,
    ]);
    // Asked by a model or an outside agent it is that agent's act, refused or not.
    expect(isToolPoll("tessaya_fleet", {}, true)).toBe(true);
    expect(isToolPoll("tessaya_fleet", {}, false)).toBe(false);
    expect(isToolPoll("tessaya_brain", { op: "consent", payload: { a: "read" } }, false)).toBe(
      false,
    );
    expect(isToolPoll("home_do", { op: "list" }, true)).toBe(false);
    // What is recorded says which change it was, and no other tool's arguments are kept.
    expect(toolOpOf("tessaya_brain", { op: "mood", payload: {} })).toEqual({
      data: { op: "mood" },
    });
    expect(toolOpOf("home_do", { op: "unlock" })).toEqual({});
  });

  it("a client's polls leave no row, and the same method doing something does", async () => {
    const calls: ReadonlyArray<readonly [string, unknown]> = [
      ["baton.desktopSettings.get", {}],
      ["baton.desktopSettings.set", {}],
      ["baton.sessions.kept", { sessionId: "s" }],
      ["tessaya.sessions.kept", { sessionId: "s", retryId: "r" }],
      ["baton.sessions.autoresume", { action: "status" }],
      ["baton.sessions.autoresume", { action: "off" }],
    ];
    const recorded = await Effect.runPromise(
      Effect.gen(function* () {
        const instrument = yield* RpcInstrumentation;
        for (const [tag, payload] of calls)
          yield* instrument(Effect.void as never, { rpc: { _tag: tag }, payload } as never);
        const log = yield* ActionLog;
        yield* log.flush;
        return (yield* log.list({ since: 0, kindPrefix: "rpc", limit: 20 })).map((e) => e.subject);
      }).pipe(
        Effect.provide(
          Layer.merge(
            rpcActionLayer({ subject: "owner", sessionId: "s1" } as never),
            actionLogLayer.pipe(Layer.provide(layerMemory)),
          ),
        ),
        Effect.scoped,
      ) as Effect.Effect<ReadonlyArray<string | null>>,
    );
    expect([...recorded].sort()).toEqual([
      "baton.desktopSettings.set",
      "baton.sessions.autoresume",
      "tessaya.sessions.kept",
    ]);
  });

  it("device commands, model calls, Record rows (jobs, schedules, the pulse) and outcomes emit at their one door", () => {
    expect(src("home/HomeDevices.ts")).toMatch(/kind: "device\.cmd"/);
    expect(src("tessaya/BrainUsage.ts")).toMatch(/kind: "model\.call"/);
    expect(src("tessaya/TessayaRecordService.ts")).toMatch(/kind: `record\.\$\{entry\.kind\}`/);
    expect(src("tessaya/TessayaPlaybook.ts")).toMatch(/kind: "outcome\.job"/);
    expect(src("home/HomeDevices.ts")).toContain("roomActionOf(result.id, tail, payload)");
  });

  it("a fault the Tessel already reported is not recorded again when a reconnect replays it", () => {
    const seen = new Map<string, string>();
    const fault = JSON.stringify({ core: "ap", pc: "022f948e" });
    expect(repeatedFault(seen, "t1", "event/wake/fault", fault)).toBe(false);
    expect(repeatedFault(seen, "t1", "event/wake/fault", fault)).toBe(true);
    expect(repeatedFault(seen, "t2", "event/wake/fault", fault)).toBe(false);
    expect(
      repeatedFault(seen, "t1", "event/wake/fault", JSON.stringify({ core: "ap", pc: "1" })),
    ).toBe(false);
    expect(repeatedFault(seen, "t1", "event/key", "{}")).toBe(false);
  });

  it("Tessel and room-loop events become actions, and what he said never does", () => {
    const metrics = JSON.stringify({
      device: "t1",
      turn: 3,
      reason: "endpoint",
      text: "my bank pin is four four",
      speaker: "owner",
      speakerScore: 0.93,
      verified: false,
      host: "tessel-host",
      voiceIdMs: 120,
    });
    const action = roomActionOf("t1", "event/voice/metrics", metrics);
    // The verdict her brain acted on and the loop's host, so a turn is findable whichever host served it (G-30).
    expect(action).toMatchObject({
      kind: "room.voice_id",
      actor: { kind: "owner", certainty: 0.93 },
      outcome: "owner",
      data: { verified: false, host: "tessel-host" },
    });
    expect(JSON.stringify(action)).not.toContain("bank");
    expect(roomActionOf("t1", "event/button", JSON.stringify({ b: 1, long: true }))?.kind).toBe(
      "room.button",
    );
    expect(
      roomActionOf(
        "t1",
        "event/test/playback",
        JSON.stringify({ open: true, run: "osp replay 1" }),
      ),
    ).toMatchObject({ actor: { kind: "system" }, outcome: "open", data: { run: "osp replay 1" } });
    expect(
      roomActionOf(
        "t1",
        "event/wake/boot",
        JSON.stringify({ reason: 1, why: "a voice start or stop" }),
      )?.data,
    ).toMatchObject({ why: "a voice start or stop" });
    // A reset's power at its end, and who set the heap's low-water: one level of numbers and short enums is kept.
    const boot = roomActionOf(
      "t1",
      "event/wake/boot",
      JSON.stringify({
        reason: 0,
        ram: true,
        prev: { up_s: 540, bat_mv: 3612, spk: 1, note: "a b c" },
      }),
    )?.data;
    expect(boot).toMatchObject({ ram: true, prev: { up_s: 540, bat_mv: 3612, spk: 1 } });
    expect(JSON.stringify(boot)).not.toContain("a b c");
    expect(
      roomActionOf(
        "t1",
        "event/wake/stats",
        JSON.stringify({ heap: 51504, low: { task: "wdrv_thread", size: 32 } }),
      )?.data,
    ).toMatchObject({ low: { task: "wdrv_thread", size: 32 } });
    // the loop's remote reset of a wedged link is the loop's act, not the Tessel's
    expect(
      roomActionOf("t1", "event/link/dead", JSON.stringify({ silent_s: 180, try: 1, arp: true })),
    ).toMatchObject({
      kind: "room.link.dead",
      actor: { kind: "system", id: "room-loop" },
      data: { silent_s: 180, try: 1 },
    });
    expect(roomActionOf("t1", "event/enrol", "{}")).toBeNull();
    expect(roomActionOf("t1", "state/battery", "80")).toBeNull();
    expect(roomActionOf("t1", "state/online", "0")?.outcome).toBe("offline");
  });

  it("a tool call by voice, and the desktop's own acts and Settings saves, take the same doors", () => {
    // The room and the desk run the shared toolkit without MCP's wrapper, so the runner traces its own changes.
    expect(src("home/R1Tools.ts")).toMatch(/traced\(\{\s*kind: "tool\.call"/);
    expect(src("tessaya/TessayaRoutes.ts")).toContain('if (calledAs === "action")');
    const desktop = (file: string) => src(`../../desktop/src/tessaya/${file}`);
    expect(desktop("agent/tessayaTools.ts")).toContain("withActed(t, acted)");
    expect(desktop("screen/ScreenCompanion.ts")).toMatch(/acted: \(tool, outcome, ms, look\) =>/);
    for (const file of ["screen/ScreenCompanion.ts", "voice/DesktopTessayaVoice.ts"])
      expect(desktop(file), file).toMatch(/const save = [^\n]+\n\s+settingsSaved\(/);
  });
});
