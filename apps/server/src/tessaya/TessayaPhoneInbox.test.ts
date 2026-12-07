import {
  ASK_LEASE_MS,
  ASK_TTL_MS,
  BAR_ASK_TTL_MS,
  BAR_NOT_CONNECTED,
  CONNECTED_MS,
  PROMPT_EXPIRED,
  PROMPT_TTL_MS,
} from "@t3tools/tessaya-shared/phoneRelay";
import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { OrchestratorMcpFailure } from "@t3tools/contracts";

import * as PeerLinks from "../peer/PeerLinks.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import { HOME_KEY } from "./BrainHost.ts";
import { CurrentPersona, layer as CurrentPersonaLayer } from "./CurrentPersona.ts";
import { receiveAtBrain } from "./BrainReceive.ts";
import { TessayaPresence, layer as TessayaPresenceLayer } from "./TessayaPresence.ts";
import { layerMemory as SqlitePersistenceMemory } from "./TessayaDatabase.ts";
import { TessayaRecordService, layer as TessayaRecordLayer } from "./TessayaRecordService.ts";
import {
  AskOwner,
  AskSource,
  TessayaPhoneInbox,
  answerCard,
  layer as inboxLayer,
  phoneCall,
} from "./TessayaPhoneInbox.ts";

const layer = it.layer(inboxLayer.pipe(Layer.provideMerge(SqlitePersistenceMemory)));

layer("BatonPhoneInbox", (it) => {
  it.effect(
    "a waiting take is answered the moment an ask arrives, and gives up after its time (13 Nov)",
    () =>
      Effect.gen(function* () {
        const inbox = yield* TessayaPhoneInbox;
        while ((yield* inbox.take) !== null);
        const waiting = yield* phoneCall({ op: "take", args: { waitMs: 10_000 } }).pipe(
          Effect.forkChild,
        );
        yield* inbox.post({ id: "client-wait-0001", text: "what is on my screen" });
        const taken = (yield* Fiber.join(waiting)).value as { id: string } | null;
        assert.strictEqual(taken?.id, "client-wait-0001");
        const idle = yield* phoneCall({ op: "take", args: { waitMs: 10_000 } }).pipe(
          Effect.forkChild,
        );
        yield* TestClock.adjust("10 seconds");
        assert.isNull((yield* Fiber.join(idle)).value);
      }),
  );

  it.effect("queues in order, marks the source, and a repeat of the same client id asks once", () =>
    Effect.gen(function* () {
      const inbox = yield* TessayaPhoneInbox;
      const first = yield* inbox
        .post({ id: "client-aaaa-0001", text: "  what needs me " })
        .pipe(Effect.provideService(AskSource, "phone"));
      assert.isTrue(first.ok);
      if (!first.ok) return;
      assert.strictEqual(first.ask.source, "phone");
      assert.strictEqual(first.ask.text, "what needs me");
      assert.isTrue((yield* inbox.post({ id: "client-aaaa-0001", text: "something else" })).ok);
      assert.strictEqual((yield* inbox.get("client-aaaa-0001"))?.text, "what needs me");
      // Nobody said whose words these are: a device's, never his.
      yield* inbox.post({ id: "client-aaaa-0002", text: "second", origin: "R1" });
      const firstTaken = yield* inbox.take;
      assert.strictEqual(firstTaken?.id, "client-aaaa-0001");
      assert.strictEqual(firstTaken?.origin, "phone");
      const second = yield* inbox.take;
      assert.strictEqual(second?.id, "client-aaaa-0002");
      assert.strictEqual(second?.source, "device");
      // The device he said it to travels with it (his R1 asking his laptop, 13 Nov).
      assert.strictEqual(second?.origin, "R1");
      assert.isNull(yield* inbox.get("web-dddd-0001"));
      // Earlier cases leave asks in the shared queue; taking them counts the desktop as connected.
      while ((yield* inbox.take) !== null);
    }),
  );

  it.effect("refuses an empty, huge or id-less ask in words", () =>
    Effect.gen(function* () {
      const inbox = yield* TessayaPhoneInbox;
      assert.deepEqual(yield* inbox.post({ id: "client-bbbb-0001", text: "   " }), {
        ok: false,
        why: "Say something.",
      });
      assert.isFalse((yield* inbox.post({ id: "client-bbbb-0001", text: "x".repeat(2001) })).ok);
      assert.isFalse((yield* inbox.post({ id: "bad id!", text: "hello" })).ok);
    }),
  );

  it.effect("answers only what was taken, once, and the phone reads the answer", () =>
    Effect.gen(function* () {
      const inbox = yield* TessayaPhoneInbox;
      yield* inbox.post({ id: "client-cccc-0001", text: "stop the job" });
      assert.isFalse(yield* inbox.answer("client-cccc-0001", "Stopped.", "Stopped the job."));
      yield* inbox.take;
      assert.isTrue(yield* inbox.answer("client-cccc-0001", "Stopped.", "Stopped the job."));
      assert.isFalse(yield* inbox.answer("client-cccc-0001", "again", "again"));
      const got = yield* inbox.get("client-cccc-0001");
      assert.strictEqual(got?.status, "answered");
      assert.strictEqual(got?.card, "Stopped the job.");
    }),
  );

  it.effect(
    "an ask waits while the desktop is away, then expires; a taken one the desktop stops renewing is dropped, never run twice",
    () =>
      Effect.gen(function* () {
        const inbox = yield* TessayaPhoneInbox;
        // Earlier tests in this file took asks at clock zero.
        yield* TestClock.adjust(CONNECTED_MS + 1);
        assert.isFalse(yield* inbox.connected);
        yield* inbox.post({ id: "client-dddd-0001", text: "wait for me" });
        yield* TestClock.adjust(ASK_TTL_MS - 1000);
        assert.strictEqual((yield* inbox.get("client-dddd-0001"))?.status, "queued");
        yield* TestClock.adjust(2000);
        assert.strictEqual((yield* inbox.get("client-dddd-0001"))?.status, "expired");
        assert.isNull(yield* inbox.get("web-dddd-0001"));
        // Earlier cases leave asks in the shared queue; taking them counts the desktop as connected.
        while ((yield* inbox.take) !== null);

        yield* inbox.post({ id: "client-dddd-0002", text: "lease" });
        assert.strictEqual((yield* inbox.take)?.id, "client-dddd-0002");
        assert.isTrue(yield* inbox.connected);
        yield* TestClock.adjust(CONNECTED_MS + 1);
        assert.isFalse(yield* inbox.connected);
        // A phone ask keeps its day-long deadline, but a lapsed lease means the desktop left mid-turn.
        yield* TestClock.adjust(ASK_LEASE_MS);
        assert.strictEqual((yield* inbox.get("client-dddd-0002"))?.status, "expired");
        assert.isNull(yield* inbox.take);
      }),
  );

  it.effect(
    "a question the desktop mirrors can be answered once from the phone, and the desktop sees it",
    () =>
      Effect.gen(function* () {
        const inbox = yield* TessayaPhoneInbox;
        yield* inbox.mirror({
          id: "prompt-1",
          title: "Run it?",
          detail: "Click Save in Notes",
          buttons: ["Go ahead", "Not now"],
          yes: 0,
          cancel: 1,
        });
        const [shown] = yield* inbox.pending;
        assert.strictEqual(shown?.detail, "Click Save in Notes");
        assert.isNull(yield* inbox.promptAnswer("prompt-1"));
        assert.isFalse(yield* inbox.answerPrompt("prompt-1", 5));
        assert.isTrue(yield* inbox.answerPrompt("prompt-1", 0));
        assert.isFalse(yield* inbox.answerPrompt("prompt-1", 1));
        assert.strictEqual(yield* inbox.promptAnswer("prompt-1"), 0);
        assert.lengthOf(yield* inbox.pending, 0);
      }),
  );

  it.effect(
    "an ask the desktop keeps renewing is neither taken twice nor expired, and is dropped once it stops",
    () =>
      Effect.gen(function* () {
        const inbox = yield* TessayaPhoneInbox;
        while ((yield* inbox.take) !== null);
        yield* inbox.post({ id: "long-aaaa-0001", text: "check every job", ttlMs: 60_000 });
        assert.strictEqual((yield* inbox.take)?.id, "long-aaaa-0001");
        for (let minute = 0; minute < 8; minute += 1) {
          yield* TestClock.adjust(60_000);
          yield* inbox.renew("long-aaaa-0001");
        }
        // Earlier cases' asks come back as their leases run out; this one never does while renewed.
        for (let next = yield* inbox.take; next !== null; next = yield* inbox.take)
          assert.notStrictEqual(next.id, "long-aaaa-0001");
        assert.strictEqual((yield* inbox.get("long-aaaa-0001"))?.status, "taken");
        // Once it stops renewing, its deadline passes too: it is dropped, never run a second time.
        yield* TestClock.adjust(ASK_LEASE_MS + 1);
        assert.strictEqual((yield* inbox.get("long-aaaa-0001"))?.status, "expired");
      }),
  );

  it.effect("a card nobody answers for half an hour expires, and answering it then says so", () =>
    Effect.gen(function* () {
      const inbox = yield* TessayaPhoneInbox;
      yield* inbox.mirror({
        id: "prompt-2",
        title: "t",
        detail: "d",
        buttons: ["a", "b"],
        yes: 0,
        cancel: 1,
      });
      // "Always allow" acts like yes, so a guest can't pick it either.
      yield* inbox.mirror({
        id: "prompt-3",
        title: "t",
        detail: "d",
        buttons: ["Yes, do it", "Always allow", "No"],
        yes: 0,
        cancel: 2,
      });
      const guest = {
        member: "g1",
        role: "guest" as const,
        name: "G",
        assurance: 3,
        via: "a phone",
      };
      assert.strictEqual(yield* answerCard("prompt-3", 1, guest), "A guest can't say yes to this.");
      assert.isTrue(yield* answerCard("prompt-3", 2, guest));
      // 16 Nov: two minutes was too short; he tapped and nothing came through.
      yield* TestClock.adjust(10 * 60_000);
      assert.lengthOf(yield* inbox.pending, 1);
      yield* TestClock.adjust(PROMPT_TTL_MS);
      assert.lengthOf(yield* inbox.pending, 0);
      assert.isFalse(yield* inbox.answerPrompt("prompt-2", 0));
      const him = {
        member: "owner",
        role: "owner" as const,
        name: "Him",
        assurance: 3,
        via: "his phone",
      };
      assert.strictEqual(yield* answerCard("prompt-2", 0, him), PROMPT_EXPIRED);
      assert.strictEqual(yield* answerCard("prompt-2", 1, him), PROMPT_EXPIRED);
      // An answered question is kept for its reader, then deleted: the table does not grow forever.
      yield* inbox.mirror({
        id: "prompt-3",
        title: "t",
        detail: "d",
        buttons: ["a"],
        yes: 0,
        cancel: 0,
      });
      assert.isTrue(yield* inbox.answerPrompt("prompt-3", 0));
      assert.strictEqual(yield* inbox.promptAnswer("prompt-3"), 0);
      yield* TestClock.adjust(PROMPT_TTL_MS + 3_600_001);
      yield* inbox.pending;
      assert.isNull(yield* inbox.promptAnswer("prompt-3"));
    }),
  );

  it.effect(
    "keeps up to eight answers for the cloud card and answers the last one by its index",
    () =>
      Effect.gen(function* () {
        const inbox = yield* TessayaPhoneInbox;
        const buttons = ["A", "B", "C", "D", "E", "F", "Deny", "Decide later"];
        yield* inbox.mirror({
          id: "prompt-8",
          title: "Cloud task waiting",
          detail: "d",
          buttons,
          yes: 0,
          cancel: 7,
        });
        const [shown] = yield* inbox.pending;
        assert.deepStrictEqual(shown?.buttons, buttons);
        assert.isTrue(yield* inbox.answerPrompt("prompt-8", 7));
        assert.strictEqual(yield* inbox.promptAnswer("prompt-8"), 7);
      }),
  );
  it.effect("a client's ask never claims his verified voice; only the gated MCP ask may", () =>
    Effect.gen(function* () {
      const inbox = yield* TessayaPhoneInbox;
      while ((yield* inbox.take) !== null);
      yield* phoneCall({
        op: "ask",
        args: { id: "client-1", text: "open my notes", hisVoice: true },
      });
      assert.isFalse((yield* inbox.get("client-1"))?.hisVoice);
    }),
  );

  it.effect(
    "only the MCP toolkit asks as an agent, and agents asking together get three in all",
    () =>
      Effect.gen(function* () {
        const inbox = yield* TessayaPhoneInbox;
        while ((yield* inbox.take) !== null);
        const ask = (id: string, owner: string | null) =>
          phoneCall({ op: "ask", args: { id, text: "stop job 3", owner: "a1" } }).pipe(
            Effect.provideService(AskOwner, owner),
            Effect.flip,
            Effect.as("refused"),
            Effect.catch((value) => Effect.succeed(value)),
          );
        // A client may not post an agent's id, nor name an owner through its arguments.
        assert.strictEqual(yield* ask("mcp-a1-0001", null), "refused");
        assert.isNull(yield* inbox.get("mcp-a1-0001"));
        // An agent may post only its own ids.
        assert.strictEqual(yield* ask("mcp-a2-0001", "a1"), "refused");

        const results = yield* Effect.forEach(
          ["b1", "b2", "b3", "b4", "b5"],
          (owner) =>
            phoneCall({ op: "ask", args: { id: `mcp-${owner}-0001`, text: "x" } }).pipe(
              Effect.provideService(AskOwner, owner),
            ),
          { concurrency: "unbounded" },
        );
        assert.strictEqual(
          results.filter((r) => (r.value as { ok?: boolean }).ok === true).length,
          3,
        );
      }),
  );

  it.effect(
    "keeps only the named fields of the desktop's account of itself, and refuses an oversized one",
    () =>
      Effect.gen(function* () {
        const inbox = yield* TessayaPhoneInbox;
        yield* inbox.take;
        const state = {
          settings: {
            output: "spoken",
            captureApproval: "ask",
            actWithoutAsking: false,
            socialOn: true,
            browserChrome: false,
            remoteHands: false,
            assistantModel: "auto",
            assistantEffort: "auto",
            claudeBinary: "/home/ann/claude",
          },
          voice: {
            enabled: true,
            voice: "anna",
            recognition: "cloud",
            cloudProvider: "openai",
            cloudModel: null,
            cloudApiKey: "sk-live-abc123",
            languages: ["en"],
            wakeWords: ["freya"],
            dictationCleanup: "claude",
          },
          personas: [],
          skills: [],
          diagnostics: {
            appVersion: "1.2.3",
            brain: "opus",
            voiceEngine: "kokoro",
            recognition: "cloud",
            environments: [],
            errors: [],
          },
          vault: ["github-token"],
        };
        yield* phoneCall({ op: "state", args: { state } });
        const got = (yield* phoneCall({ op: "stateGet", args: {} })).value;
        const text = JSON.stringify(got);
        for (const secret of ["sk-live-abc123", "/home/ann/claude", "github-token"])
          assert.notInclude(text, secret);
        assert.include(text, '"recognition":"cloud"');

        const huge = {
          ...state,
          personas: [{ id: "x", name: "x", role: "y".repeat(70_000), lead: false }],
        };
        const refused = yield* phoneCall({ op: "state", args: { state: huge } }).pipe(
          Effect.flip,
          Effect.map((e) => e._tag),
        );
        assert.strictEqual(refused, "BatonPhoneError");
      }),
  );

  it.effect(
    "the web intent bar asks the lead only while a desktop is there, and its ask expires in minutes",
    () =>
      Effect.gen(function* () {
        const inbox = yield* TessayaPhoneInbox;
        const ask = (id: string, text: string) => phoneCall({ op: "ask", args: { id, text } });
        // No desktop has asked for work lately: nothing is queued to run later unannounced.
        yield* TestClock.adjust(CONNECTED_MS + 1);
        assert.deepEqual((yield* ask("web-dddd-0001", "plan my week")).value, {
          ok: false,
          line: BAR_NOT_CONNECTED,
        });
        assert.isNull(yield* inbox.get("web-dddd-0001"));
        // Earlier cases leave asks in the shared queue; taking them counts the desktop as connected.
        while ((yield* inbox.take) !== null);

        assert.include((yield* ask("web-dddd-0002", "plan my week")).value, {
          ok: true,
          status: "queued",
        });
        assert.strictEqual((yield* inbox.take)?.id, "web-dddd-0002");
        yield* inbox.answer("web-dddd-0002", "Done.", "Three things this week.");
        assert.deepEqual(
          (yield* phoneCall({ op: "askGet", args: { id: "web-dddd-0002" } })).value,
          {
            status: "answered",
            line: "Three things this week.",
          },
        );

        yield* ask("web-dddd-0003", "and next week");
        yield* TestClock.adjust(BAR_ASK_TTL_MS + 1);
        assert.include((yield* phoneCall({ op: "askGet", args: { id: "web-dddd-0003" } })).value, {
          status: "expired",
        });
        assert.deepEqual((yield* ask("web-dddd-0004", " ")).value, {
          ok: false,
          line: BAR_NOT_CONNECTED,
        });
      }),
  );

  it.effect(
    "with the desktop away, her own brain takes the phone's ask for the soul he picked, and no desktop counts as back",
    () =>
      Effect.gen(function* () {
        const inbox = yield* TessayaPhoneInbox;
        yield* TestClock.adjust(CONNECTED_MS + 1);
        while ((yield* inbox.brainTake) !== null);
        assert.isFalse(yield* inbox.connected);
        // 5 Dec: "Hey Alfred, you there?" from the phone was refused because no desktop was open.
        yield* inbox.brainListening;
        assert.include(
          (yield* phoneCall({
            op: "ask",
            args: {
              id: "phone-aaaa-0001",
              text: "Hey Alfred, you there?",
              persona: "alfred",
              vessel: "iphone-abc",
            },
          })).value,
          { ok: true, status: "queued" },
        );
        const taken = yield* inbox.brainTake;
        assert.include(taken, { id: "phone-aaaa-0001", persona: "alfred", vessel: "iphone-abc" });
        yield* inbox.brainRenew("phone-aaaa-0001");
        assert.isFalse(yield* inbox.connected);
      }),
  );
});

it.effect(
  "a card's answer names who gave it and how sure, on the card and in the Record (identity I-2)",
  () =>
    Effect.gen(function* () {
      const inbox = yield* TessayaPhoneInbox;
      yield* inbox.mirror({
        id: "prompt-who",
        title: "Add Maya as an adult",
        detail: "",
        buttons: ["Yes", "No"],
        yes: 0,
        cancel: 1,
      });
      yield* inbox.answerPrompt("prompt-who", 0, {
        member: "sara",
        name: "Sara",
        assurance: 3,
        via: "her phone",
      });
      const rows = yield* (yield* TessayaRecordService).query({ limit: 5 });
      assert.isTrue(
        JSON.stringify(rows).includes("Approved by Sara (A3, her phone)"),
        JSON.stringify(rows).slice(0, 400),
      );
    }).pipe(
      Effect.provide(
        inboxLayer.pipe(
          Layer.provideMerge(TessayaRecordLayer),
          Layer.provideMerge(SqlitePersistenceMemory),
        ),
      ),
    ),
);

it.effect(
  "a batch card answers each change through its own card and Record row; deny answers none yes; review shows each",
  () =>
    Effect.gen(function* () {
      const inbox = yield* TessayaPhoneInbox;
      const item = (id: string, needs?: "cloud-approve") => ({
        id,
        title: "Change a setting",
        detail: id,
        buttons: ["Yes, change it", "No"],
        yes: 0,
        cancel: 1,
        ...(needs === undefined ? {} : { needs }),
      });
      const batch = (id: string) =>
        inbox.mirrorBatch({
          id,
          title: "Change 2 settings",
          detail: "1. a\n2. b",
          items: [item(`${id}-a`, "cloud-approve"), item(`${id}-b`)],
        });
      const by = { member: "owner", name: "Him", assurance: 3 as const, via: "his phone" };

      yield* batch("batch-yes");
      // One card while it waits, at its strictest item's tier.
      assert.deepStrictEqual(
        (yield* inbox.pending).map((p) => [p.id, p.needs]),
        [["batch-yes", "cloud-approve"]],
      );
      assert.strictEqual((yield* inbox.pendingBatch)?.id, "batch-yes");
      assert.isTrue(yield* inbox.answerPrompt("batch-yes", 0, by));
      assert.strictEqual(yield* inbox.promptAnswer("batch-yes-a"), 0);
      assert.strictEqual(yield* inbox.promptAnswer("batch-yes-b"), 0);
      const record = JSON.stringify(yield* (yield* TessayaRecordService).query({ limit: 10 }));
      for (const ref of ["batch-yes-a", "batch-yes-b"]) assert.include(record, `"ref":"${ref}"`);

      yield* batch("batch-no");
      assert.isTrue(yield* inbox.answerPrompt("batch-no", 2, by));
      assert.strictEqual(yield* inbox.promptAnswer("batch-no-a"), 1);
      assert.strictEqual(yield* inbox.promptAnswer("batch-no-b"), 1);

      yield* batch("batch-each");
      assert.isTrue(yield* inbox.answerPrompt("batch-each", 1, by));
      assert.deepStrictEqual(
        (yield* inbox.pending).map((p) => p.id),
        ["batch-each-a", "batch-each-b"],
      );
      assert.isNull(yield* inbox.pendingBatch);
      assert.isTrue(yield* inbox.answerPrompt("batch-each-b", 0, by));
      assert.isNull(yield* inbox.promptAnswer("batch-each-a"));
    }).pipe(
      Effect.provide(
        inboxLayer.pipe(
          Layer.provideMerge(TessayaRecordLayer),
          Layer.provideMerge(SqlitePersistenceMemory),
        ),
      ),
    ),
);

it.effect("asks past the old cap of twenty wait in the queue instead of being refused", () =>
  Effect.gen(function* () {
    const inbox = yield* TessayaPhoneInbox;
    const ids = Array.from({ length: 25 }, (_, i) => `queue-${String(i).padStart(4, "0")}`);
    for (const id of ids) assert.isTrue((yield* inbox.post({ id, text: "next" })).ok);
    const taken: Array<string> = [];
    for (let next = yield* inbox.take; next !== null; next = yield* inbox.take) taken.push(next.id);
    assert.deepStrictEqual(taken, ids);
  }).pipe(Effect.provide(inboxLayer.pipe(Layer.provideMerge(SqlitePersistenceMemory)))),
);

/** A desktop's account of itself, as small as decodes. */
const DESK_STATE = {
  settings: {
    output: "spoken",
    captureApproval: "ask",
    actWithoutAsking: false,
    socialOn: true,
    browserChrome: false,
    remoteHands: false,
    assistantModel: "auto",
    assistantEffort: "auto",
  },
  voice: {
    enabled: true,
    voice: "anna",
    recognition: "local",
    cloudProvider: "none",
    cloudModel: null,
    languages: ["en"],
    wakeWords: ["tessaya"],
    dictationCleanup: "off",
  },
  personas: [],
  skills: [],
  diagnostics: {
    appVersion: "0.1.188",
    brain: "sonnet",
    voiceEngine: "pocket",
    recognition: "local",
    environments: [],
    errors: [],
  },
};

it.effect(
  "one brain: a worker's cards and presence go to her brain, and a card waits on the worker only while the brain is away",
  () =>
    Effect.gen(function* () {
      const brain = yield* Layer.build(
        Layer.mergeAll(inboxLayer, TessayaPresenceLayer, CurrentPersonaLayer).pipe(
          Layer.provideMerge(TessayaRecordLayer),
          Layer.provideMerge(SqlitePersistenceMemory),
        ),
      );
      let brainUp = true;
      const peers = Layer.mergeAll(
        Layer.succeed(PeerLinks.PeerLinks, {
          enabled: Effect.succeed(true),
          list: Effect.succeed([
            { ...descriptorOf("env-studio", "studio"), label: "studio", status: "ok" } as never,
          ]),
        } as never),
        Layer.succeed(
          PeerMcpClient.PeerMcpClient,
          PeerMcpClient.PeerMcpClient.of({
            call: (input) =>
              brainUp
                ? (receiveAtBrain(input.arguments["op"] as never, input.arguments["payload"]).pipe(
                    Effect.provideContext(brain),
                  ) as never)
                : Effect.fail(
                    new OrchestratorMcpFailure({ code: "orchestration_error", message: "away" }),
                  ),
          }),
        ),
      );
      const workerContext = yield* Layer.build(
        Layer.mergeAll(inboxLayer, TessayaPresenceLayer, CurrentPersonaLayer).pipe(
          Layer.provide(peers),
          Layer.provideMerge(TessayaRecordLayer),
          Layer.provideMerge(SqlitePersistenceMemory),
        ),
      );
      const sql = Context.get(workerContext, SqlClient.SqlClient);
      yield* sql`INSERT INTO fabric_settings (key, value) VALUES (${HOME_KEY}, 'studio')`;
      const worker = Context.get(workerContext, TessayaPhoneInbox);
      const atBrain = Context.get(brain, TessayaPhoneInbox);
      const card = (id: string) => ({
        id,
        title: "Is this you?",
        detail: id,
        buttons: ["Yes, it's me", "No"],
        yes: 0,
        cancel: 1,
      });

      yield* worker.mirror(card("stepup-on-worker"));
      assert.deepStrictEqual(
        (yield* atBrain.pending).map((c) => c.id),
        ["stepup-on-worker"],
      );
      assert.deepStrictEqual(
        (yield* worker.pending).map((c) => c.id),
        ["stepup-on-worker"],
      );
      assert.isTrue(yield* atBrain.answerPrompt("stepup-on-worker", 0));
      assert.strictEqual(yield* worker.promptAnswer("stepup-on-worker"), 0);

      yield* Context.get(workerContext, TessayaPresence).note({
        member: "owner",
        source: "voice",
        vessel: "r1-1",
      });
      assert.include(
        JSON.stringify(yield* Context.get(brain, TessayaPresence).estimate()),
        "owner",
      );
      // A group talk started on a worker is the brain's group (17 Nov: a synced group was never applied).
      const group = { members: [{ id: "butler" }, { id: "companion" }], mode: "answer" as const };
      yield* Context.get(workerContext, CurrentPersona).setGroup("person:owner", group);
      assert.deepStrictEqual(
        yield* Context.get(brain, CurrentPersona).group("person:owner"),
        group,
      );

      // The desktop calls its own machine's server (18 Nov): its take and its state reach her brain, where the room's
      // laptop asks wait and "is the desktop connected?" is read.
      const onWorker = (op: string, args: Record<string, unknown> = {}) =>
        phoneCall({ op, args } as never).pipe(Effect.provideContext(workerContext));
      assert.isTrue((yield* atBrain.post({ id: "laptop-ask", text: "what's on my screen?" })).ok);
      const taken = (yield* onWorker("take", { waitMs: 30_000 })).value as { id?: string } | null;
      assert.strictEqual(taken?.id, "laptop-ask");
      yield* onWorker("answer", {
        id: "laptop-ask",
        spoken: "A spreadsheet.",
        card: "A spreadsheet.",
      });
      assert.strictEqual((yield* atBrain.get("laptop-ask"))?.status, "answered");
      yield* onWorker("state", { state: DESK_STATE });
      const seen = (yield* phoneCall({ op: "stateGet", args: {} } as never).pipe(
        Effect.provideContext(brain),
      )).value as { connected: boolean };
      assert.isTrue(seen.connected);
      // Help and the web bar in the desktop's own window ask that same server: the ask waits on the brain, where the
      // desktop takes it, and its answer is read back from there (27 Nov: "No Tessaya desktop is connected").
      const asked = (yield* onWorker("ask", {
        id: "web-help-ask",
        text: "how do I make a snippet?",
      })).value as { ok?: boolean };
      assert.isTrue(asked.ok);
      assert.strictEqual((yield* atBrain.get("web-help-ask"))?.text, "how do I make a snippet?");
      yield* atBrain.take;
      yield* atBrain.answer("web-help-ask", "Say make a snippet.", "Say make a snippet.");
      const read = (yield* onWorker("askGet", { id: "web-help-ask" })).value as { line?: string };
      assert.strictEqual(read.line, "Say make a snippet.");
      // Where her brain on this server answers asks itself (`brain.asks`, his phone's Talk on the laptop's server), the
      // ask stays here for it, and the poll finds it here (28 Nov 02:13: "That was lost").
      yield* worker.setBrainAnswers(true);
      yield* worker.take;
      const kept = (yield* onWorker("ask", { id: "phone-talk-1", text: "hello" })).value as {
        ok?: boolean;
      };
      assert.isTrue(kept.ok);
      assert.strictEqual((yield* worker.get("phone-talk-1"))?.text, "hello");
      const polled = (yield* onWorker("askGet", { id: "phone-talk-1" })).value as {
        status?: string;
      } | null;
      assert.strictEqual(polled?.status, "queued");
      yield* worker.setBrainAnswers(false);

      brainUp = false;
      // Her brain away (B-044): the desktop is answered here, so it still takes what waits on this server.
      assert.isTrue((yield* worker.post({ id: "kept-here", text: "hello" })).ok);
      assert.strictEqual(
        ((yield* onWorker("take")).value as { id?: string } | null)?.id,
        "kept-here",
      );
      yield* worker.mirror(card("asked-while-away"));
      assert.deepStrictEqual(
        (yield* worker.pending).map((c) => c.id),
        ["asked-while-away"],
      );
      assert.isTrue(yield* worker.answerPrompt("asked-while-away", 1));
      assert.strictEqual(yield* worker.promptAnswer("asked-while-away"), 1);

      // A worker is never her brain: an act sent to it is refused, not passed along.
      const refused = yield* receiveAtBrain("presence", { forget: "owner" }).pipe(
        Effect.provideContext(workerContext),
      );
      assert.isFalse(refused.ok);
    }),
);
