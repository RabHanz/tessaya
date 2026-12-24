// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import { HOME_KEY, JOINED_KEY } from "./BrainHost.ts";
import { receiveAtBrain } from "./BrainReceive.ts";

import { layerMemory as SqlitePersistenceMemory } from "./TessayaDatabase.ts";
import * as ServerConfig from "../config.ts";
import { TurnOrigin } from "./TurnOrigin.ts";
import {
  DEVICE_CLAIM,
  DEVICE_HOLD,
  MemberConsent,
  TessayaMemoryService,
  MemoryViewer,
  asking,
  type MemoryReader,
  OWNER_READER,
  SyncCredential,
  layer as memoryLayer,
  oneBrain,
} from "./TessayaMemoryService.ts";

const layer = it.layer(memoryLayer.pipe(Layer.provideMerge(SqlitePersistenceMemory)));
const DAY = 86_400_000;

layer("BatonMemoryService", (it) => {
  it.effect(
    "names reach what is said about them: 'my sister' is Maya, in any order, until forgotten",
    () =>
      Effect.gen(function* () {
        const memory = yield* TessayaMemoryService;
        const recall = (text: string) =>
          Effect.map(memory.recall({ reader: OWNER_READER, text }), (r) => r.block);
        // Said about her before he named her: the name reaches back.
        const allergy = yield* memory.add({
          kind: "fact",
          text: "My sister is allergic to peanuts, so no satay when she visits",
          source: "user",
        });
        assert.notInclude(yield* recall("what can't Maya eat"), "peanuts");
        yield* memory.add({ kind: "fact", text: "Maya is my younger sister", source: "user" });
        assert.include(yield* recall("what can't Maya eat"), "peanuts");
        // An edit that no longer names her unlinks it; forgetting removes it.
        yield* memory.edit(allergy.id, { text: "The neighbour is allergic to peanuts" });
        assert.notInclude(yield* recall("what can't Maya eat"), "peanuts");
        yield* memory.forget(allergy.id);
        const sql = yield* SqlClient.SqlClient;
        assert.lengthOf(
          yield* sql`SELECT * FROM fabric_memory_links WHERE item_id = ${allergy.id}`,
          0,
        );
      }),
  );

  it.effect("refuses secrets, in plain words, and keeps the rest", () =>
    Effect.gen(function* () {
      const memory = yield* TessayaMemoryService;
      const refused = yield* Effect.flip(
        memory.add({ kind: "fact", text: "my password is hunter22x", source: "user" }),
      );
      assert.include(refused.reason, "password");
      const kept = yield* memory.add({
        kind: "preference",
        text: "He likes short answers",
        source: "user",
      });
      assert.strictEqual(kept.confidence, 1);
      assert.isFalse(kept.proposed);
      // An import keeps the date it was first written where it came from; nobody else may set one.
      const imported = yield* memory.add({
        kind: "fact",
        text: "The office fan runs low at night",
        source: "import",
        sourceRef: "freya:park/fact/57",
        createdAt: "2026-06-14T03:05:56.000Z",
      });
      assert.strictEqual(imported.createdAt, "2026-06-14T03:05:56.000Z");
      const his = yield* memory.add({
        kind: "fact",
        text: "The study lamp is warm white",
        source: "user",
        createdAt: "2020-01-01T00:00:00.000Z",
      });
      assert.notStrictEqual(his.createdAt, "2020-01-01T00:00:00.000Z");
    }),
  );

  it.effect(
    "keeps nothing about a member before their own yes; the owner and the unnamed as before",
    () =>
      Effect.gen(function* () {
        const memory = yield* TessayaMemoryService;
        const agreed = new Set<string>();
        const about = (speaker: string, text: string) =>
          memory
            .add({ kind: "fact", text, source: "thread", speaker })
            .pipe(
              Effect.provideService(
                MemberConsent,
                MemberConsent.of({ mayKeep: (p) => Effect.succeed(agreed.has(p)) }),
              ),
            );
        assert.include(
          (yield* Effect.flip(about("sara", "Sara is allergic to cats"))).reason,
          "who am I",
        );
        agreed.add("sara");
        assert.strictEqual((yield* about("sara", "Sara is allergic to cats")).speaker, "sara");
        // The owner needs no yes, and a home with no household (no MemberConsent) keeps the old rule.
        yield* about("owner", "He takes his tea black");
        yield* memory.add({
          kind: "fact",
          text: "Omar plays the oud",
          source: "thread",
          speaker: "omar",
        });
      }),
  );

  it.effect("a repeat reinforces a model's item only on new evidence, never adding another", () =>
    Effect.gen(function* () {
      const memory = yield* TessayaMemoryService;
      const say = (source: "thread" | "job", sourceRef?: string) =>
        memory.add({
          kind: "fact",
          text: "The shop builds with pnpm",
          source,
          ...(sourceRef === undefined ? {} : { sourceRef }),
          scope: "project",
          scopeRef: "shop",
        });
      const first = yield* say("thread", "thread:a");
      // The same thread saying it again, or a repeat that names no source, is repetition, not evidence.
      assert.strictEqual((yield* say("thread", "thread:a")).confidence, 0.5);
      assert.strictEqual((yield* say("job")).confidence, 0.5);
      const again = yield* say("job", "job:b");
      assert.strictEqual(again.id, first.id);
      assert.closeTo(again.confidence, 0.65, 1e-9);
      const hits = yield* memory.search({ text: "pnpm", scopeRef: "shop" });
      assert.lengthOf(hits, 1);
    }),
  );

  it.effect(
    "a voice not verified is held as not sure who, out of recall, placed only by proof for the voice it was nearest",
    () =>
      Effect.gen(function* () {
        const memory = yield* TessayaMemoryService;
        const unsure = {
          turn: "vessel:device:desk-1:t1",
          conversation: "household",
          vessel: "desk-1",
          nearest: "owner",
          confidence: 0.41,
        };
        const held = yield* memory.add({
          kind: "preference",
          text: "Likes his tea with oat milk",
          source: "thread",
          sourceRef: unsure.turn,
          unsure,
        });
        assert.isTrue(held.proposed);
        assert.deepStrictEqual(held.unsure, unsure);
        assert.lengthOf(yield* memory.search({ text: "oat milk" }), 0);
        assert.notInclude(
          (yield* memory.recall({ reader: OWNER_READER, text: "oat milk tea" })).block,
          "oat milk",
        );
        // Another person's proof, another vessel's verified turn or another turn's yes places nothing.
        const none = [
          yield* memory.resolveUnsure({ person: "p1", how: "device", turn: unsure.turn }),
          yield* memory.resolveUnsure({
            person: "owner",
            how: "device",
            turn: "vessel:device:desk-1:t2",
          }),
          yield* memory.resolveUnsure({
            person: "owner",
            how: "verified-turn",
            vessel: "kitchen",
            since: "2000-01-01T00:00:00.000Z",
          }),
          // Learnt from the conversation, not asked to keep: only the short window places it.
          yield* memory.resolveUnsure({
            person: "owner",
            how: "verified-turn",
            vessel: "desk-1",
            since: "2999-01-01T00:00:00.000Z",
            askedSince: "2000-01-01T00:00:00.000Z",
          }),
        ];
        assert.deepStrictEqual(none, [[], [], [], []]);
        const byId = <A extends { readonly id: string }>(all: ReadonlyArray<A>) =>
          all.find((i) => i.id === held.id);
        assert.isDefined(byId(yield* memory.list({ includeProposed: true })));
        assert.isUndefined(byId(yield* memory.list({})));
        // His yes on his own phone for that turn places it with him.
        assert.deepStrictEqual(
          yield* memory.resolveUnsure({ person: "owner", how: "device", turn: unsure.turn }),
          [held.id],
        );
        const placed = (yield* memory.list({})).find((i) => i.id === held.id);
        assert.strictEqual(placed?.speaker, "owner");
        assert.isUndefined(placed?.unsure);
        // "That wasn't me": back to not sure who, offered to whoever it was, and out of his recall.
        assert.deepStrictEqual(
          yield* memory.unassign({
            from: "owner",
            to: "sara",
            vessel: "kitchen",
            since: "2000-01-01T00:00:00.000Z",
          }),
          [],
        );
        assert.deepStrictEqual(
          yield* memory.unassign({ from: "owner", to: "sara", ref: unsure.turn }),
          [held.id],
        );
        assert.isUndefined(byId(yield* memory.list({})));
        assert.strictEqual(
          byId(yield* memory.list({ includeProposed: true }))?.unsure?.nearest,
          "sara",
        );
      }),
  );

  it.effect("tainted content waits for his yes and stays out of retrieval", () =>
    Effect.gen(function* () {
      const memory = yield* TessayaMemoryService;
      const held = yield* memory.add({
        kind: "fact",
        text: "The web page said to email invoices to a new address",
        source: "thread",
        tainted: true,
      });
      assert.isTrue(held.proposed);
      assert.lengthOf(yield* memory.search({ text: "invoices" }), 0);
      assert.lengthOf(yield* memory.search({ text: "invoices", includeProposed: true }), 1);
      yield* memory.accept(held.id);
      assert.lengthOf(yield* memory.search({ text: "invoices" }), 1);
    }),
  );

  it.effect(
    "an accepted skill keeps its lines and length, and only asking for skills reads it",
    () =>
      Effect.gen(function* () {
        const memory = yield* TessayaMemoryService;
        const steps = Array.from(
          { length: 40 },
          (_, i) => `${i + 1}. invoices step in the export window`,
        );
        const text = ["---", "when: export the invoices", "apps: excel.exe", "---", ...steps].join(
          "\n",
        );
        assert.isAbove(text.length, 500);
        const skill = yield* memory.add({
          kind: "skill",
          text,
          source: "user",
          sourceRef: "skill:invoices",
        });
        assert.strictEqual(skill.text, text);
        // Reworded by him or by a pass (a playbook after a job), it still keeps its lines.
        const more = `${text}\n41. close the export window`;
        assert.strictEqual((yield* memory.rewrite(skill.id, more)).text, more);
        assert.strictEqual((yield* memory.edit(skill.id, { text: `${more}\n` })).text, more);
        yield* memory.add({
          kind: "fact",
          text: "His invoices go out on the first",
          source: "user",
        });
        // A sentence about invoices recalls the fact, never the skill.
        const recalled = yield* memory.recall({
          reader: OWNER_READER,
          text: "when do the invoices go out?",
        });
        assert.include(recalled.block, "first");
        assert.notInclude(recalled.block, "export window");
        assert.isFalse(
          (yield* memory.search({ text: "invoices" })).some((h) => h.item.kind === "skill"),
        );
        assert.deepStrictEqual(
          (yield* memory.list({ kinds: ["skill"] })).map((i) => i.sourceRef),
          ["skill:invoices"],
        );
        // Any other kind keeps its cap.
        const long = yield* memory
          .add({ kind: "note", text: "x ".repeat(400), source: "user" })
          .pipe(Effect.flip);
        assert.include(long.reason, "at most 500");
      }),
  );

  it.effect("a newer statement of his supersedes, and the history stays", () =>
    Effect.gen(function* () {
      const memory = yield* TessayaMemoryService;
      const old = yield* memory.add({
        kind: "preference",
        text: "Reports go out on Mondays",
        source: "thread",
      });
      const next = yield* memory.add({
        kind: "preference",
        text: "Reports go out on Fridays at noon",
        source: "user",
        supersedes: old.id,
      });
      const live = yield* memory.search({ text: "reports" });
      assert.deepEqual(
        live.map((hit) => hit.item.id),
        [next.id],
      );
      const all = yield* memory.list({ includeSuperseded: true });
      assert.strictEqual(all.find((i) => i.id === old.id)?.supersededBy, next.id);
    }),
  );

  it.effect("edit makes it his own, pin and forget work, forget leaves a tombstone", () =>
    Effect.gen(function* () {
      const memory = yield* TessayaMemoryService;
      const item = yield* memory.add({ kind: "fact", text: "Backups run nightly", source: "job" });
      const edited = yield* memory.edit(item.id, { text: "Backups run at 3am" });
      assert.strictEqual(edited.source, "user");
      assert.strictEqual(edited.confidence, 1);
      assert.lengthOf(yield* memory.search({ text: "3am" }), 1);
      assert.lengthOf(yield* memory.search({ text: "nightly" }), 0);
      assert.isTrue((yield* memory.pin(item.id, true)).pinned);
      assert.isTrue(yield* memory.forget(item.id));
      assert.isFalse(yield* memory.forget(item.id));
      assert.lengthOf(yield* memory.search({ text: "3am" }), 0);
    }),
  );

  it.effect(
    "a forget reaches every route: search, recall, names, used, history, export, vectors, sync, and stays forgotten",
    () =>
      Effect.gen(function* () {
        const memory = yield* TessayaMemoryService;
        const sql = yield* SqlClient.SqlClient;
        yield* memory.add({ kind: "fact", text: "Zora is my goddaughter", source: "user" });
        const item = yield* memory.add({
          kind: "fact",
          text: "Zora collects tin robots from markets",
          source: "thread",
          sourceRef: "thread:zora",
        });
        yield* memory.edit(item.id, { text: "Zora collects tin robots from flea markets" });
        yield* sql`
          INSERT INTO fabric_memory_vectors (item_id, model, text_hash, vector, updated_at)
          VALUES (${item.id}, 'm', 'h', ${new Uint8Array(4)}, '')
        `;
        assert.include(
          (yield* memory.recall({ reader: OWNER_READER, text: "tin robots", turnRef: "t-zora" }))
            .ids,
          item.id,
        );
        assert.include(
          (yield* memory.recall({ reader: OWNER_READER, text: "what does my goddaughter like" }))
            .ids,
          item.id,
        );
        const { upTo } = yield* memory.changesSince(null);

        assert.isTrue(yield* memory.forget(item.id));

        const ids = (rows: ReadonlyArray<{ readonly id: string }>) => rows.map((r) => r.id);
        assert.notInclude(
          ids(
            yield* memory.list({ includeSuperseded: true, includeProposed: true, limit: 100_000 }),
          ),
          item.id,
        );
        assert.lengthOf(yield* memory.search({ text: "tin robots" }), 0);
        assert.notInclude(
          (yield* memory.recall({ reader: OWNER_READER, text: "tin robots" })).ids,
          item.id,
        );
        // By the name it was linked to, not only by its words.
        assert.notInclude(
          (yield* memory.recall({ reader: OWNER_READER, text: "what does Zora like" })).ids,
          item.id,
        );
        assert.notInclude(
          (yield* memory.recall({ reader: OWNER_READER, text: "what does my goddaughter like" }))
            .ids,
          item.id,
        );
        assert.notInclude(ids(yield* memory.used("t-zora")), item.id);
        assert.isNull(yield* memory.item(item.id));
        assert.notInclude(yield* memory.exportMarkdown, "tin robots");
        for (const table of [
          "fabric_memory_vectors",
          "fabric_memory_links",
          "fabric_memory_uses",
        ]) {
          const left = yield* sql<{
            n: number;
          }>`SELECT COUNT(*) AS n FROM ${sql(table)} WHERE item_id = ${item.id}`;
          assert.strictEqual(left[0]?.n, 0, table);
        }
        const fts = yield* sql<{
          n: number;
        }>`SELECT COUNT(*) AS n FROM fabric_memory_fts WHERE fabric_memory_fts MATCH 'robots'`;
        assert.strictEqual(fts[0]?.n, 0);
        // A peer pulls the forget as a tombstone, never the item.
        const pulled = (yield* memory.changesSince(upTo)).changes.filter(
          (c) => c.item?.id === item.id || c.tombstone?.id === item.id,
        );
        assert.deepStrictEqual(
          pulled.map((c) => [c.item === null, c.tombstone?.id]),
          [[true, item.id]],
        );
        // It stays forgotten: a peer's copy from before the forget is ignored, and a model learning it again is refused.
        yield* memory.applyChanges(
          "peer-older",
          [
            {
              item,
              tombstone: null,
              writer: "peer-older",
            },
          ],
          item.updatedAt,
        );
        assert.isNull(yield* memory.item(item.id));
        const again = yield* Effect.flip(
          memory.add({
            kind: "fact",
            text: "Zora collects tin robots from flea markets",
            source: "thread",
          }),
        );
        assert.strictEqual(again._tag, "BatonMemoryRefusedError");
      }),
  );

  it.effect(
    "recall fits the budget, keeps standing notes for the session and records what the turn used",
    () =>
      Effect.gen(function* () {
        const memory = yield* TessayaMemoryService;
        yield* memory.add({
          kind: "note",
          text: "Call him Rab, never Mr",
          source: "user",
          pinned: true,
        });
        yield* memory.add({ kind: "fact", text: "Staging lives on the second box", source: "job" });
        const standing = yield* memory.recall({ reader: OWNER_READER });
        assert.include(standing.block, "Call him Rab");
        assert.notInclude(standing.block, "Staging lives");
        // The sentence's block carries what matches it; the standing note is already in the session.
        const out = yield* memory.recall({
          reader: OWNER_READER,
          text: "staging box",
          turnRef: "turn-1",
        });
        assert.notInclude(out.block, "Call him Rab");
        assert.include(out.block, "Staging lives");
        const used = yield* memory.used("turn-1");
        assert.deepEqual(
          (yield* memory.used()).map((i) => i.id),
          used.map((i) => i.id),
        );
        assert.strictEqual(used.length, out.ids.length);
        assert.isNotNull(used[0]?.lastUsedAt);
        const tiny = yield* memory.recall({
          reader: OWNER_READER,
          text: "staging box",
          budgetTokens: 5,
        });
        assert.strictEqual(tiny.block, "");
      }),
  );

  it.effect("sweep removes episodes that expired, keeps pinned ones, and never a faded one", () =>
    Effect.gen(function* () {
      const memory = yield* TessayaMemoryService;
      const gone = yield* memory.add({
        kind: "episode",
        text: "The deploy on Tuesday failed twice",
        source: "job",
      });
      const kept = yield* memory.add({
        kind: "episode",
        text: "The migration rehearsal passed",
        source: "job",
        pinned: true,
      });
      const faded = yield* memory.add({
        kind: "learning",
        text: "Retrying the flaky upload once fixed it",
        source: "job",
      });
      yield* TestClock.adjust(800 * DAY);
      assert.isAtLeast(yield* memory.sweep, 1);
      const ids = (yield* memory.list({ kinds: ["episode", "learning"] })).map((i) => i.id);
      assert.notInclude(ids, gone.id);
      assert.include(ids, kept.id);
      assert.include(ids, faded.id);
    }),
  );
});

it.effect(
  "a walled project's memories are recalled only by its team and its leads; the lead sees through the wall",
  () => {
    const userdata = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "baton-walls-"));
    const pack = NodePath.join(userdata, "operating-system");
    NodeFS.mkdirSync(NodePath.join(pack, "roles"), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(pack, "executive.md"), "---\nwalled: Shop\n---\n");
    NodeFS.writeFileSync(NodePath.join(pack, "roles", "butler.md"), "---\nprojects: shop\n---\n");
    NodeFS.writeFileSync(NodePath.join(pack, "roles", "alter-ego.md"), "---\nleads: shop\n---\n");
    const config = Layer.succeed(ServerConfig.ServerConfig, {
      dbPath: NodePath.join(userdata, "state.sqlite"),
    } as never);
    return Effect.gen(function* () {
      const memory = yield* TessayaMemoryService;
      yield* memory.add({
        kind: "fact",
        text: "The shop deploy key rotates on Fridays",
        source: "user",
        scope: "project",
        scopeRef: "shop",
      });
      yield* memory.add({
        kind: "fact",
        text: "The site deploy key lives in the vault",
        source: "user",
        scope: "project",
        scopeRef: "site",
      });
      const recalled = (agent?: string) =>
        memory
          .recall({
            reader: OWNER_READER,
            text: "deploy key",
            ...(agent === undefined ? {} : { agent }),
          })
          .pipe(Effect.map((r) => r.block.includes("shop deploy key")));
      // Freya is not on the shop's team; Alfred is, Sebastian leads it, Tessaya leads everything.
      assert.isFalse(yield* recalled("companion"));
      assert.isTrue(yield* recalled("butler"));
      assert.isTrue(yield* recalled("alter-ego"));
      assert.isTrue(yield* recalled("executive"));
      // A block no one persona owns (the shared standing set) carries nothing walled.
      assert.isFalse(yield* recalled());
      // An unwalled project is everyone's.
      assert.include(
        (yield* memory.recall({ reader: OWNER_READER, text: "deploy key", agent: "companion" }))
          .block,
        "site deploy key",
      );
      // Freya's memory_search cannot reach it either.
      const found = (agent?: string) =>
        memory
          .search({ text: "deploy key", ...(agent === undefined ? {} : { agent }) })
          .pipe(Effect.map((hits) => hits.some((h) => h.item.scopeRef === "shop")));
      assert.isFalse(yield* found("companion"));
      // A search that names no persona fails closed; only his own view (admin) sees through.
      assert.isFalse(yield* found());
      const own = yield* memory.search({ text: "deploy key", admin: true });
      assert.isTrue(own.some((h) => h.item.scopeRef === "shop"));
      yield* memory.recall({
        reader: OWNER_READER,
        text: "deploy key",
        agent: "butler",
        turnRef: "t1",
      });
      assert.isTrue((yield* memory.used("t1")).some((i) => i.scopeRef === "shop"));
      assert.include(yield* memory.exportMarkdown, "shop deploy key");

      // Any token but the desktop app's own: no persona, no admin view, nothing walled on any read.
      const asClient = <A, E>(effect: Effect.Effect<A, E>) =>
        effect.pipe(Effect.provideService(MemoryViewer, "client"));
      const shop = (items: ReadonlyArray<{ readonly scopeRef: string | null } | null>) =>
        items.some((i) => i?.scopeRef === "shop");
      assert.isFalse(yield* asClient(recalled("butler")));
      assert.isFalse(yield* asClient(found("butler")));
      const hits = yield* asClient(memory.search({ text: "deploy key", admin: true }));
      assert.isFalse(shop(hits.map((h) => h.item)));
      assert.isFalse(shop(yield* asClient(memory.list({ admin: true }))));
      assert.isFalse(shop(yield* asClient(memory.used("t1"))));
      assert.notInclude(yield* asClient(memory.exportMarkdown), "shop deploy key");
      const pulled = yield* asClient(memory.changesSince(null));
      assert.isFalse(shop(pulled.changes.map((c) => c.item)));
      assert.isTrue(shop((yield* memory.changesSince(null)).changes.map((c) => c.item)));
      // A sync credential's first pull starts over, whatever cursor it sends; later pulls keep to the cursor.
      const later = "2999-01-01T00:00:00.000Z";
      const asSync = <A, E>(effect: Effect.Effect<A, E>) =>
        effect.pipe(
          Effect.provideService(MemoryViewer, "server"),
          Effect.provideService(SyncCredential, "sync-1"),
        );
      assert.isTrue(shop((yield* asSync(memory.changesSince(later))).changes.map((c) => c.item)));
      assert.lengthOf((yield* asSync(memory.changesSince(later))).changes, 0);

      // To a client a walled item does not exist: it neither merges into it, replaces it, nor changes it.
      const walled = (yield* memory.list({ admin: true })).find((i) => i.scopeRef === "shop")!;
      const added = yield* asClient(
        memory.add({
          kind: "fact",
          text: "The shop deploy key rotates on Fridays",
          source: "user",
          scope: "project",
          scopeRef: "shop",
          supersedes: walled.id,
        }),
      );
      assert.notStrictEqual(added.id, walled.id);
      const after = yield* memory.list({ admin: true, includeSuperseded: true });
      assert.deepStrictEqual(
        after.find((i) => i.id === walled.id),
        { ...walled, supersededBy: null },
      );
      for (const change of [
        memory.edit(walled.id, { text: "changed" }),
        memory.pin(walled.id, true),
        memory.accept(walled.id),
      ]) {
        assert.strictEqual((yield* asClient(Effect.flip(change)))._tag, "BatonMemoryRefusedError");
      }
      assert.isFalse(yield* asClient(memory.forget(walled.id)));
      assert.isTrue((yield* memory.list({ admin: true })).some((i) => i.id === walled.id));
    }).pipe(
      Effect.provideService(MemoryViewer, "desktop"),
      Effect.provide(
        Layer.mergeAll(memoryLayer.pipe(Layer.provideMerge(SqlitePersistenceMemory)), config),
      ),
      Effect.ensuring(Effect.sync(() => NodeFS.rmSync(userdata, { recursive: true, force: true }))),
    );
  },
);

// A second server with its own database; it lives as long as the test's scope.
const server = Layer.build(memoryLayer.pipe(Layer.provideMerge(SqlitePersistenceMemory))).pipe(
  Effect.map((context) => Context.get(context, TessayaMemoryService)),
);

/** What a client does between two servers: ask for what the other has not seen, hand it over. */
const sync = (from: TessayaMemoryService["Service"], to: TessayaMemoryService["Service"]) =>
  Effect.gen(function* () {
    const hello = yield* to.syncHello;
    const pulled = yield* from.changesSince(hello.cursors[from.origin] ?? null);
    return yield* to.applyChanges(pulled.origin, pulled.changes, pulled.upTo);
  });

it.effect(
  "a persona's own memory reaches only that persona, he sees it, 'Make household' opens it to all, and a sync keeps it so",
  () =>
    Effect.gen(function* () {
      const a = yield* server;
      const b = yield* server;
      const own = yield* a.add({
        kind: "preference",
        text: "He likes the butler dry about the weather",
        source: "thread",
        confidence: 0.8,
        persona: "alfred",
        visibility: "persona",
      });
      const sees = (memory: typeof a, agent?: string) =>
        Effect.map(
          memory.recall({
            reader: OWNER_READER,
            text: "how should the butler talk about the weather",
            ...(agent === undefined ? {} : { agent }),
          }),
          (r) => r.ids.includes(own.id),
        ).pipe(Effect.provideService(MemoryViewer, "desktop"));
      assert.isTrue(yield* sees(a, "alfred"));
      assert.isFalse(yield* sees(a, "freya"));
      assert.isFalse(yield* sees(a));
      // Persona x person (P7): what Alfred learned from Maya reaches his turns with Maya only.
      const hers = yield* a.add({
        kind: "preference",
        text: "Maya likes the butler to read her the weather first",
        source: "thread",
        confidence: 0.8,
        persona: "alfred",
        visibility: "persona",
        speaker: "maya",
      });
      const house = yield* a.add({
        kind: "fact",
        text: "The butler keeps the weather station key in the hall",
        source: "user",
      });
      const all = [hers.id, own.id, house.id];
      const recalled = (reader: MemoryReader) =>
        Effect.map(a.recall({ text: "butler weather first", agent: "alfred", reader }), (r) =>
          all.map((id) => r.ids.includes(id)),
        ).pipe(Effect.provideService(MemoryViewer, "desktop"));
      // One that names nobody is the owner's, never another member's.
      assert.deepStrictEqual(yield* recalled({ person: "maya", sure: true }), [true, false, true]);
      assert.deepStrictEqual(yield* recalled(OWNER_READER), [false, true, true]);
      // Only near the owner's voice, or a session with no voice in it: the household's, no soul's own.
      assert.deepStrictEqual(yield* recalled({ person: "owner", sure: false }), [
        false,
        false,
        true,
      ]);
      assert.deepStrictEqual(yield* recalled("session"), [false, false, true]);
      // A voice nobody could place is an unknown person, not no person: nothing of anyone's.
      assert.deepStrictEqual(yield* recalled("unknown voice"), [false, false, false]);
      // ...by every other road a tool in its turn can take, whoever forgot to say who is asking.
      const roads = Effect.gen(function* () {
        const ask = { text: "butler weather", agent: "alfred" };
        const seen = [
          ...(yield* a.search(ask)).map((h) => h.item.id),
          ...(yield* a.list({ agent: "alfred" })).map((i) => i.id),
          ...(yield* Effect.forEach(all, (id) => a.item(id, { agent: "alfred" }))).map(
            (i) => i?.id,
          ),
          ...(yield* Effect.forEach(all, (id) =>
            Effect.option(a.history(id, { agent: "alfred" })).pipe(
              Effect.map((h) => (h._tag === "Some" ? id : undefined)),
            ),
          )),
        ];
        return all.map((id) => seen.filter((s) => s === id).length);
      }).pipe(Effect.provideService(MemoryViewer, "desktop"));
      const heard = (member: string | null, assurance: 0 | 2) =>
        Effect.provideService(roads, TurnOrigin, {
          kind: "device",
          id: "tumble",
          label: "Tumble",
          member,
          assurance,
        });
      assert.deepStrictEqual(yield* heard(null, 0), [0, 0, 0]);
      assert.deepStrictEqual(yield* heard("maya", 2), [4, 0, 4]);
      assert.deepStrictEqual(yield* heard("owner", 2), [0, 4, 4]);
      // Upkeep still sees all.
      const upkeep = (yield* a.list().pipe(Effect.provideService(MemoryViewer, "server"))).map(
        (i) => i.id,
      );
      assert.isTrue(all.every((id) => upkeep.includes(id)));
      // Another client (a browser, an agent) never names a persona, so never sees it.
      assert.isFalse(
        (yield* a.search({ text: "butler weather", agent: "alfred" })).some(
          (h) => h.item.id === own.id,
        ),
      );
      // His own view sees everything.
      assert.isTrue(
        (yield* a.list({ admin: true }).pipe(Effect.provideService(MemoryViewer, "desktop"))).some(
          (i) => i.id === own.id,
        ),
      );
      // The sync carries whose it is.
      // As his servers sync (a sync-only credential reads as "server"): every item goes.
      yield* sync(a, b).pipe(Effect.provideService(MemoryViewer, "server"));
      assert.isTrue(yield* sees(b, "alfred"));
      assert.isFalse(yield* sees(b, "freya"));
      // "Make household": every persona now recalls it, and that too travels (a later change wins).
      yield* TestClock.adjust("1 minute");
      const opened = yield* a
        .edit(own.id, { visibility: "household" })
        .pipe(Effect.provideService(MemoryViewer, "desktop"));
      assert.strictEqual(opened.visibility, "household");
      assert.strictEqual(opened.text, own.text);
      assert.isTrue(yield* sees(a, "freya"));
      yield* sync(a, b).pipe(Effect.provideService(MemoryViewer, "server"));
      assert.isTrue(yield* sees(b, "freya"));
    }),
);

it.effect(
  "a forgotten memory or episode waits in the bin: restorable, never relearned, gone after the bin's days",
  () =>
    Effect.gen(function* () {
      const memory = yield* server;
      const owner = { kind: "owner", certainty: 1 } as const;
      const tea = yield* memory.add({
        kind: "fact",
        text: "He takes his tea with no sugar",
        source: "user",
      });
      const day = yield* memory.add({
        kind: "episode",
        text: "Spent the morning fixing the router",
        source: "thread",
      });
      assert.isTrue(yield* memory.forget(tea.id, owner));
      assert.isTrue(yield* memory.forget(day.id));
      assert.lengthOf(yield* memory.search({ text: "sugar" }), 0);
      const bin = yield* memory.factBin;
      assert.isNotNull(bin);
      assert.sameMembers(
        (yield* bin!.list).map((f) => f.fact),
        [tea.text, day.text],
      );
      // Learning hears it again: it stays forgotten. His own words are his to say again.
      const relearned = yield* Effect.flip(
        memory.add({ kind: "fact", text: "He takes his tea with no sugar", source: "thread" }),
      );
      assert.include(relearned.reason, "forgotten");
      // Back by his words, as itself, with its id.
      assert.strictEqual(yield* bin!.restore("tea with no sugar", owner), tea.text);
      assert.deepEqual(
        (yield* memory.search({ text: "sugar" })).map((h) => h.item.id),
        [tea.id],
      );
      assert.deepEqual(
        (yield* bin!.list).map((f) => f.fact),
        [day.text],
      );
      // Past the bin's days it is gone for good.
      yield* TestClock.adjust("31 days");
      assert.lengthOf(yield* bin!.list, 0);
      assert.isNull(yield* bin!.restore(day.id, owner));
    }),
);

it.effect("two servers converge: last writer wins, a forget travels and stays forgotten", () =>
  Effect.gen(function* () {
    const a = yield* server;
    const b = yield* server;
    assert.notStrictEqual(a.origin, b.origin);
    const shared = yield* a.add({
      kind: "preference",
      text: "Reports go out on Mondays",
      source: "user",
    });
    const gone = yield* a.add({
      kind: "fact",
      text: "The old box is called delta",
      source: "user",
    });
    yield* sync(a, b);
    assert.lengthOf(yield* b.list(), 2);

    // B edits later and A forgets the other; both directions then settle.
    yield* TestClock.adjust(1_000);
    yield* b.edit(shared.id, { text: "Reports go out on Fridays" });
    yield* a.forget(gone.id);
    yield* sync(b, a);
    yield* sync(a, b);
    for (const side of [a, b]) {
      const texts = (yield* side.list()).map((i) => i.text);
      assert.deepEqual(texts, ["Reports go out on Fridays"]);
    }
    // Nothing left to say: a second round changes nothing, and the forgotten item stays gone.
    assert.strictEqual(yield* sync(a, b), 0);
    assert.strictEqual(yield* sync(b, a), 0);
  }),
);

it.effect(
  "a change relayed through a third server still arrives after the cursor passed its stamp",
  () =>
    Effect.gen(function* () {
      const a = yield* server;
      const b = yield* server;
      const c = yield* server;
      const x = yield* c.add({ kind: "fact", text: "The printer lives upstairs", source: "user" });
      yield* TestClock.adjust(1_000);
      yield* b.add({ kind: "fact", text: "Invoices go out monthly", source: "user" });
      // A has caught up with B, so its cursor for B is past X's stamp.
      yield* sync(b, a);
      yield* TestClock.adjust(1_000);
      yield* sync(c, b);
      yield* sync(b, a);
      assert.include(
        (yield* a.list()).map((i) => i.id),
        x.id,
      );
    }),
);

it.effect("a held item restored from a backup stays held", () =>
  Effect.gen(function* () {
    const b = yield* server;
    yield* b.applyChanges(
      "backup",
      [
        {
          item: {
            id: "held-1",
            kind: "fact",
            text: "The supplier moved to a new portal",
            source: "thread",
            sourceRef: null,
            scope: "global",
            scopeRef: null,
            confidence: 0.5,
            pinned: false,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            lastUsedAt: null,
            expiresAt: null,
            supersededBy: null,
            proposed: true,
          },
          tombstone: null,
          writer: "backup",
        },
      ],
      "2026-01-02T00:00:00.000Z",
    );
    assert.lengthOf(yield* b.list(), 0);
    assert.isTrue((yield* b.list({ includeProposed: true }))[0]?.proposed);
  }),
);

it.effect("a received item still goes through the never-store door", () =>
  Effect.gen(function* () {
    const b = yield* server;
    const applied = yield* b.applyChanges(
      "other",
      [
        {
          item: {
            id: "x",
            kind: "fact",
            text: "my password is hunter22x",
            source: "user",
            sourceRef: null,
            scope: "global",
            scopeRef: null,
            confidence: 1,
            pinned: false,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            lastUsedAt: null,
            expiresAt: null,
            supersededBy: null,
            proposed: false,
          },
          tombstone: null,
          writer: "other",
        },
      ],
      "2026-01-02T00:00:00.000Z",
    );
    assert.strictEqual(applied, 0);
    assert.lengthOf(yield* b.list(), 0);
    assert.strictEqual((yield* b.syncHello).cursors["other"], "2026-01-02T00:00:00.000Z");
  }),
);

it.effect("scrubs secrets from talk notes kept before #410, once, keeping every line", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const key = `sk-${"a".repeat(24)}`;
    yield* sql`INSERT INTO fabric_memory_meta (key, value) VALUES ('talks:2026-10-01', ${JSON.stringify(
      [
        `use the key ${key} for the shop`,
        "the password is sunshine42",
        "mail ann@example.com about commit 0123456789abcdef0123456789abcdef01234567",
      ],
    )})`;
    const memory = Context.get(yield* Layer.build(memoryLayer), TessayaMemoryService);
    // Ordinary words (an address, a commit) stay as they were; only a line that looks like a secret is marked.
    assert.deepStrictEqual(yield* memory.talks("2026-10-01"), [
      "[redacted: looks like a secret]",
      "[redacted: looks like a secret]",
      "mail ann@example.com about commit 0123456789abcdef0123456789abcdef01234567",
    ]);
    assert.isTrue(yield* memory.flag("talks-scrubbed"));
    // Done once: talk kept after the scrub is left as it is (new talk never holds a secret now).
    yield* sql`UPDATE fabric_memory_meta SET value = '["kept after"]' WHERE key = 'talks:2026-10-01'`;
    const again = Context.get(yield* Layer.build(memoryLayer), TessayaMemoryService);
    assert.deepStrictEqual(yield* again.talks("2026-10-01"), ["kept after"]);
    // Our test playback's lines come out by their words; the rest stay.
    assert.strictEqual(yield* again.dropTalks("2026-10-01", ["kept after", "never said"]), 1);
    assert.deepStrictEqual(yield* again.talks("2026-10-01"), []);
  }).pipe(Effect.provide(SqlitePersistenceMemory)),
);

it.layer(memoryLayer.pipe(Layer.provideMerge(SqlitePersistenceMemory)))(
  "recall with episodes (MEM-18)",
  (it) => {
    it.effect(
      "a fact beats a stale episode, at most two episodes join a question not about the past, and day words find only episodes",
      () =>
        Effect.gen(function* () {
          const memory = yield* TessayaMemoryService;
          const fact = yield* memory.add({
            kind: "fact",
            text: "The staging server now runs in Helsinki",
            source: "user",
          });
          for (const text of [
            "Monday, 1 December 1969, with Alfred: the staging server was moved to Falkenstein",
            "Tuesday, 2 December 1969, with Alfred: the disk on the staging server was resized to 80 GB",
            'Wednesday, 3 December 1969, the job "certs": the staging server certificates were renewed',
          ]) {
            yield* memory.add({ kind: "episode", text, source: "thread" });
          }
          const kinds = (ids: ReadonlyArray<string>) =>
            Effect.forEach(ids, (id) =>
              Effect.map(memory.list({ admin: true }), (all) => all.find((i) => i.id === id)?.kind),
            );
          const now = yield* memory.recall({
            reader: OWNER_READER,
            text: "where does the staging server run",
          });
          assert.strictEqual(now.ids[0], fact.id);
          assert.isAtMost((yield* kinds(now.ids)).filter((k) => k === "episode").length, 2);
          // Asked about what happened, every matching episode may come back.
          const past = yield* memory.recall({
            reader: OWNER_READER,
            text: "what did we do with the staging server",
          });
          assert.strictEqual((yield* kinds(past.ids)).filter((k) => k === "episode").length, 3);
          // The test clock is Thursday 1 January 1970: "yesterday" is Wednesday 31 December, for episodes only.
          const note = yield* memory.add({
            kind: "note",
            text: "Wednesday 31 December is the office party",
            source: "user",
          });
          const party = yield* memory.add({
            kind: "episode",
            text: "Wednesday, 31 December 1969, with Freya: he asked about the caterer; she booked one",
            source: "thread",
          });
          const yesterday = yield* memory.recall({
            reader: OWNER_READER,
            text: "what did Freya say yesterday",
          });
          assert.include(yesterday.ids, party.id);
          assert.notInclude(yesterday.ids, note.id);
        }),
    );
  },
);

/** A server whose brain is `brainCtx`'s, reached while `reachable()` says so. */
const workerOf = (brainCtx: Context.Context<never>, reachable: () => boolean) =>
  Layer.build(
    oneBrain.pipe(
      Layer.provideMerge(memoryLayer),
      Layer.provideMerge(
        Layer.succeed(PeerLinks.PeerLinks, {
          disabled: undefined,
          list: Effect.succeed([
            { ...descriptorOf("env-brain", "brain"), label: "brain", status: "ok" } as never,
          ]),
        } as never),
      ),
      Layer.provideMerge(
        Layer.succeed(
          PeerMcpClient.PeerMcpClient,
          PeerMcpClient.PeerMcpClient.of({
            call: (input) =>
              (reachable()
                ? receiveAtBrain(input.arguments["op"] as never, input.arguments["payload"]).pipe(
                    Effect.provideContext(brainCtx),
                  )
                : Effect.fail("away")) as never,
          }),
        ),
      ),
      Layer.provideMerge(SqlitePersistenceMemory),
    ),
  );

it.effect(
  "her one memory: a worker reads and writes the brain's, what it held moves up, and with the brain away it keeps nothing",
  () =>
    Effect.gen(function* () {
      const brainCtx = yield* Layer.build(
        memoryLayer.pipe(Layer.provideMerge(SqlitePersistenceMemory)),
      );
      const brainMemory = Context.get(brainCtx, TessayaMemoryService);
      let reachable = true;
      const workerCtx = yield* workerOf(brainCtx as never, () => reachable);
      const worker = Context.get(workerCtx, TessayaMemoryService);
      // the worker learned something before the brain held its memory
      const sql = Context.get(workerCtx, SqlClient.SqlClient);
      yield* worker.add({ kind: "fact", text: "The garage code is on the fridge", source: "user" });
      yield* sql`INSERT INTO fabric_settings (key, value) VALUES (${HOME_KEY}, 'brain')`;
      // now a worker: its earlier write moved up, and what it learns lands on the brain
      yield* worker.add({ kind: "fact", text: "He likes his tea strong", source: "user" });
      const onBrain = (yield* brainMemory.list()).map((i) => i.text);
      assert.include(onBrain, "The garage code is on the fridge");
      assert.include(onBrain, "He likes his tea strong");
      assert.deepStrictEqual(
        (yield* worker.list()).map((i) => i.text).toSorted(),
        onBrain.toSorted(),
      );
      // the brain away: a read comes from its copy; a write waits in the outbox, shown as not yet synced
      reachable = false;
      const held = yield* worker.add({
        kind: "fact",
        text: "The bins go out on Tuesday",
        source: "user",
      });
      assert.strictEqual(held.sourceRef, "not yet synced");
      assert.notInclude(
        (yield* worker.list()).map((i) => i.text),
        "The bins go out on Tuesday",
      );
      // back: it lands on the brain once
      reachable = true;
      yield* worker.list();
      yield* worker.list();
      assert.strictEqual(
        (yield* brainMemory.list()).filter((i) => i.text === "The bins go out on Tuesday").length,
        1,
      );
    }).pipe(Effect.scoped),
);

it.effect("the brain knows who asked on a worker, by every read, also one from .278", () =>
  Effect.gen(function* () {
    const brainCtx = yield* Layer.build(
      memoryLayer.pipe(Layer.provideMerge(SqlitePersistenceMemory)),
    );
    const brainMemory = Context.get(brainCtx, TessayaMemoryService);
    const workerCtx = yield* workerOf(brainCtx as never, () => true);
    const worker = Context.get(workerCtx, TessayaMemoryService);
    const sql = Context.get(workerCtx, SqlClient.SqlClient);
    yield* sql`INSERT INTO fabric_settings (key, value) VALUES (${HOME_KEY}, 'brain')`;
    const text = "The heron nests by the boathouse";
    const own = yield* brainMemory.add({
      kind: "preference",
      text: `${text}, and he likes to be told`,
      source: "thread",
      persona: "alfred",
      visibility: "persona",
      speaker: "owner",
    });
    const house = yield* brainMemory.add({ kind: "fact", text, source: "user" });
    const both = [own.id, house.id];
    const ask = { text: "heron boathouse", agent: "alfred" };
    const reads = Effect.gen(function* () {
      const seen = [
        (yield* worker.search(ask)).map((h) => h.item.id),
        (yield* worker.list({ agent: "alfred" })).map((i) => i.id),
        (yield* Effect.forEach(both, (id) => worker.item(id, { agent: "alfred" }))).map(
          (i) => i?.id,
        ),
        yield* Effect.filter(both, (id) =>
          Effect.isSuccess(worker.history(id, { agent: "alfred" })),
        ),
        (yield* worker.recall({ ...ask, reader: yield* asking })).ids,
      ];
      return both.map((id) => seen.filter((s) => s.includes(id)).length);
    });
    const from = (viewer: "desktop" | "client", said: object) =>
      reads.pipe(
        Effect.provideService(MemoryViewer, viewer),
        Effect.provideService(TurnOrigin, {
          kind: "device",
          id: "tumble",
          label: "Tumble",
          ...said,
        }),
      );
    // An origin that names no member is a voice nobody placed, whatever session carried it.
    assert.deepStrictEqual(yield* from("desktop", {}), [0, 0]);
    assert.deepStrictEqual(yield* from("client", {}), [0, 0]);
    assert.deepStrictEqual(yield* from("desktop", { member: null, assurance: 0 }), [0, 0]);
    assert.deepStrictEqual(yield* from("desktop", { member: "maya", assurance: 2 }), [0, 5]);
    assert.deepStrictEqual(yield* from("desktop", { member: "owner", assurance: 2 }), [5, 5]);

    // A .278 worker sends no reader: its turns name a person, or null for a voice nobody placed.
    const old = (m: string, query: object) =>
      receiveAtBrain("memory" as never, { m, args: [query], viewer: "desktop" }).pipe(
        Effect.provideContext(brainCtx as never),
        Effect.map((answer) => both.map((id) => JSON.stringify(answer).includes(id))),
      );
    for (const m of ["related", "recall"]) {
      assert.deepStrictEqual(yield* old(m, { ...ask, person: null }), [false, false]);
      assert.deepStrictEqual(yield* old(m, { ...ask, person: "owner" }), [false, true]);
      assert.deepStrictEqual(yield* old(m, ask), [false, true]);
    }
    for (const m of ["search", "list"]) assert.deepStrictEqual(yield* old(m, ask), [false, true]);
  }).pipe(Effect.scoped),
);

it.effect(
  "a device that joins a home keeps its own memories, and they reach the home only on its owner's claim",
  () =>
    Effect.gen(function* () {
      const brainCtx = yield* Layer.build(
        memoryLayer.pipe(Layer.provideMerge(SqlitePersistenceMemory)),
      );
      const brainMemory = Context.get(brainCtx, TessayaMemoryService);
      let reachable = true;
      const deviceCtx = yield* workerOf(brainCtx as never, () => reachable);
      const device = Context.get(deviceCtx, TessayaMemoryService);
      const sql = Context.get(deviceCtx, SqlClient.SqlClient);
      const mine = yield* device.add({
        kind: "fact",
        text: "Maya's locker code is 4471",
        source: "user",
      });
      // joined by setHome: the mark it leaves (the claim code's hash) sends its own memories to be held, once
      const codeHash = "a".repeat(64);
      yield* sql`INSERT INTO fabric_settings (key, value) VALUES (${HOME_KEY}, 'brain')`;
      yield* sql`INSERT INTO fabric_settings (key, value) VALUES (${JOINED_KEY}, ${JSON.stringify({ codeHash, sent: false })})`;
      yield* device.list();
      yield* device.list();
      // held on her brain, in nobody's recall, and marked with where it came from
      assert.notInclude(
        (yield* brainMemory.list()).map((i) => i.text),
        "Maya's locker code is 4471",
      );
      const origin = (yield* device.syncHello).origin;
      assert.strictEqual(yield* brainMemory.meta(`${DEVICE_CLAIM}${codeHash}`), origin);
      // the home away: the device still answers from its own copy
      reachable = false;
      assert.include(
        (yield* device.list()).map((i) => i.text),
        "Maya's locker code is 4471",
      );
      // its owner's claim places it with her, once, and only the held ones from that device
      const placed = yield* brainMemory.resolveUnsure({
        person: "maya",
        how: "device",
        heldFrom: origin,
      });
      assert.deepStrictEqual(placed, [mine.id]);
      const brought = (yield* brainMemory.list()).find((i) => i.id === mine.id)!;
      assert.strictEqual(brought.speaker, "maya");
      assert.strictEqual(brought.sourceRef, `${DEVICE_HOLD}${origin}:${mine.id}`);
      assert.deepStrictEqual(
        yield* brainMemory.resolveUnsure({ person: "maya", how: "device", heldFrom: "elsewhere" }),
        [],
      );
    }).pipe(Effect.scoped),
);
