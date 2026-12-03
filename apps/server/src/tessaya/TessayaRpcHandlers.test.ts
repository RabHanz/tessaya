import { assert, it } from "@effect/vitest";
import { OWNER_MEMBER_ID, memberOfSubject } from "@t3tools/tessaya-shared/household";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { layerMemory as SqlitePersistenceMemory } from "./TessayaDatabase.ts";
import { HouseholdCaller } from "./TessayaHousehold.ts";
import {
  MemoryViewer,
  TessayaMemoryService,
  layer as memoryLayer,
} from "./TessayaMemoryService.ts";
import {
  editFromSettings,
  forgetFromSettings,
  listFromSettings,
  searchFromSettings,
} from "./TessayaRpcHandlers.ts";

const layer = it.layer(memoryLayer.pipe(Layer.provideMerge(SqlitePersistenceMemory)));

layer("editFromSettings", (it) => {
  it.effect(
    "the owner rewords a persona's own memory from his phone, still walled; a guest can't",
    () =>
      Effect.gen(function* () {
        const memory = yield* TessayaMemoryService;
        const walled = yield* memory
          .add({
            kind: "fact",
            text: "This persona is called Alfred and its role is his errands",
            source: "thread",
            persona: "alfred",
            visibility: "persona",
          })
          .pipe(Effect.provideService(MemoryViewer, "server"));
        const fromPhone = (caller: typeof HouseholdCaller.Service) =>
          editFromSettings({ id: walled.id, text: "I am Alfred. I look after his errands." }).pipe(
            Effect.provideService(MemoryViewer, "client"),
            Effect.provideService(HouseholdCaller, caller),
            Effect.option,
          );

        const guest = memberOfSubject("member:guest-1");
        assert.isTrue(
          (yield* fromPhone({ member: guest, assurance: 2, via: "Ali's phone" }))._tag === "None",
        );
        const edited = yield* fromPhone({
          member: OWNER_MEMBER_ID,
          assurance: 2,
          via: "a paired device",
        });
        assert.strictEqual(
          edited._tag === "Some" ? edited.value.text : null,
          "I am Alfred. I look after his errands.",
        );
        assert.strictEqual(edited._tag === "Some" ? edited.value.visibility : null, "persona");
        assert.strictEqual(edited._tag === "Some" ? edited.value.persona : null, "alfred");
      }),
  );
});

layer("forgetFromSettings", (it) => {
  it.effect(
    "the owner forgets a persona's own memory from his phone, into the bin, and can put it back; a guest can't",
    () =>
      Effect.gen(function* () {
        const memory = yield* TessayaMemoryService;
        const walled = yield* memory
          .add({
            kind: "fact",
            text: "Alfred keeps the umbrella by the side door for him",
            source: "thread",
            persona: "alfred",
            visibility: "persona",
          })
          .pipe(Effect.provideService(MemoryViewer, "server"));
        // A paired phone or web page: a client viewer, no persona, signed in as him (A2).
        const fromPhone = (caller: typeof HouseholdCaller.Service) =>
          forgetFromSettings(walled.id).pipe(
            Effect.provideService(MemoryViewer, "client"),
            Effect.provideService(HouseholdCaller, caller),
          );
        const stillThere = Effect.map(
          memory.list({ admin: true }).pipe(Effect.provideService(MemoryViewer, "server")),
          (items) => items.some((i) => i.id === walled.id),
        );

        const guest = memberOfSubject("member:guest-1");
        assert.isFalse(yield* fromPhone({ member: guest, assurance: 2, via: "Ali's phone" }));
        // An agent's token acts for him but is not him.
        assert.isFalse(
          yield* fromPhone({ member: OWNER_MEMBER_ID, service: true, assurance: 2, via: "agent" }),
        );
        assert.isTrue(yield* stillThere);

        assert.isTrue(
          yield* fromPhone({ member: OWNER_MEMBER_ID, assurance: 2, via: "a paired device" }),
        );
        assert.isFalse(yield* stillThere);
        const bin = yield* memory.factBin;
        assert.isNotNull(bin);
        assert.include(
          (yield* bin!.list).map((f) => f.fact),
          walled.text,
        );

        // The reverse: back as itself, still walled to its persona.
        assert.strictEqual(
          yield* bin!.restore(walled.id, { kind: "owner", certainty: 1 }),
          walled.text,
        );
        const back = (yield* memory
          .list({ admin: true })
          .pipe(Effect.provideService(MemoryViewer, "server"))).find((i) => i.id === walled.id);
        assert.strictEqual(back?.visibility, "persona");
        assert.strictEqual(back?.persona, "alfred");
      }),
  );

  it.effect(
    "the owner sees a persona's own memory in Settings > Memory on his phone, named for its persona; a guest and an agent token don't",
    () =>
      Effect.gen(function* () {
        const memory = yield* TessayaMemoryService;
        const walled = yield* memory
          .add({
            kind: "fact",
            text: "Borin waters the fern on the landing every Tuesday",
            source: "thread",
            persona: "borin",
            visibility: "persona",
          })
          .pipe(Effect.provideService(MemoryViewer, "server"));
        const seenFromPhone = (caller: typeof HouseholdCaller.Service) =>
          Effect.all([
            listFromSettings({ admin: true }),
            searchFromSettings({ text: "fern landing", admin: true }),
          ]).pipe(
            Effect.map(([items, hits]) => ({
              listed: items.find((i) => i.id === walled.id),
              found: hits.some((h) => h.item.id === walled.id),
            })),
            Effect.provideService(MemoryViewer, "client"),
            Effect.provideService(HouseholdCaller, caller),
          );

        const guest = yield* seenFromPhone({
          member: memberOfSubject("member:guest-2"),
          assurance: 2,
          via: "a guest's phone",
        });
        assert.isUndefined(guest.listed);
        assert.isFalse(guest.found);
        const agent = yield* seenFromPhone({
          member: OWNER_MEMBER_ID,
          service: true,
          assurance: 2,
          via: "agent",
        });
        assert.isUndefined(agent.listed);
        assert.isFalse(agent.found);
        const outside = yield* seenFromPhone({
          member: OWNER_MEMBER_ID,
          assurance: 2,
          tainted: true,
          via: "a paired device",
        });
        assert.isUndefined(outside.listed);

        const owner = yield* seenFromPhone({
          member: OWNER_MEMBER_ID,
          assurance: 2,
          via: "a paired device",
        });
        assert.strictEqual(owner.listed?.persona, "borin");
        assert.strictEqual(owner.listed?.visibility, "persona");
        assert.isTrue(owner.found);

        // The desktop's own session naming another persona keeps that persona's wall.
        const otherPersona = yield* listFromSettings({ agent: "tessaya", admin: false }).pipe(
          Effect.provideService(MemoryViewer, "desktop"),
          Effect.provideService(HouseholdCaller, {
            member: OWNER_MEMBER_ID,
            assurance: 2,
            via: "his desktop",
          }),
        );
        assert.isFalse(otherPersona.some((i) => i.id === walled.id));
      }),
  );
});
