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
import { forgetFromSettings } from "./TessayaRpcHandlers.ts";

const layer = it.layer(memoryLayer.pipe(Layer.provideMerge(SqlitePersistenceMemory)));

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
});
