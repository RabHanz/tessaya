// @effect-diagnostics nodeBuiltinImport:off
import { onAction } from "../provenance/ActionLog.ts";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { dialsOf } from "@t3tools/tessaya-shared/affect";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { VoiceClip, VoiceLibraryView } from "@t3tools/tessaya-contracts";
import { cloneGrant, withGrant } from "@t3tools/tessaya-shared/consent";
import { pronounce } from "@t3tools/tessaya-shared/pronounce";
import { PREVIEW_LINE } from "@t3tools/tessaya-shared/voiceLibrary";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { describe, expect, vi } from "vite-plus/test";

import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { changePersona } from "./PersonaChanges.ts";
import { BrainUsage, type UsageRow } from "./BrainUsage.ts";
import { Consent } from "./consent.ts";
import { TessayaCast } from "./TessayaCast.ts";
import { TessayaExpression } from "./TessayaExpression.ts";
import { TessayaMood } from "./TessayaMood.ts";
import { layerMemory as SqlitePersistenceMemory } from "./TessayaDatabase.ts";
import {
  layer as memoryLayer,
  MemoryViewer,
  OWNER_READER,
  TessayaMemoryService,
} from "./TessayaMemoryService.ts";
import * as TessayaVoiceLibrary from "./TessayaVoiceLibrary.ts";
import { integratedLufs, VOICE_LUFS } from "@t3tools/tessaya-voice/loudness";
import { readWav, writeWav } from "./voiceClip.ts";

const memorySecrets = () => {
  const kept = new Map<string, Uint8Array>();
  return Layer.succeed(
    ServerSecretStore,
    ServerSecretStore.of({
      get: (name) => Effect.sync(() => Option.fromNullishOr(kept.get(name))),
      set: (name, value) => Effect.sync(() => void kept.set(name, value)),
      create: (name, value) => Effect.sync(() => void kept.set(name, value)),
      getOrCreateRandom: () => Effect.succeed(new Uint8Array()),
      remove: (name) => Effect.sync(() => void kept.delete(name)),
    }),
  );
};

/** The one consent store, in memory: what cloning records and what speaking in a clone checks. */
const memoryConsent = (keys: Array<string>) =>
  Layer.succeed(
    Consent,
    Consent.of({
      read: Effect.sync(() => [...keys]),
      set: (key, allow) =>
        Effect.sync(() => {
          const next = withGrant(keys, key, allow);
          keys.splice(0, keys.length, ...next);
          return next;
        }),
      holds: (key) => Effect.sync(() => keys.includes(key)),
    }),
  );

const withLibrary = <A, E>(
  body: (
    userdata: string,
  ) => Effect.Effect<A, E, TessayaVoiceLibrary.TessayaVoiceLibrary | ServerConfig.ServerConfig>,
  grants: Array<string> = [],
  rows: Array<UsageRow> = [],
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const base = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-voice-library-" });
    const { stateDir } = yield* ServerConfig.ServerConfig.pipe(
      Effect.provide(ServerConfig.layerTest(process.cwd(), base)),
    );
    return yield* body(stateDir).pipe(
      Effect.provide(
        TessayaVoiceLibrary.layer.pipe(
          Layer.provideMerge(ServerConfig.layerTest(process.cwd(), base)),
          Layer.provide(memorySecrets()),
          Layer.provide(memoryConsent(grants)),
          Layer.provide(
            Layer.mock(BrainUsage)({ record: (row) => Effect.sync(() => void rows.push(row)) }),
          ),
        ),
      ),
    );
  }).pipe(Effect.scoped);

const call = (kind: "read" | "act" | "owner", op: string, args: Record<string, unknown> = {}) =>
  TessayaVoiceLibrary.serveVoiceCall({ kind, op, args });

it.layer(NodeServices.layer)("the voice library a server serves", (it) => {
  it.effect(
    "pins what she wears from the desk into the one setting voice uses, and only a known prop",
    () =>
      withLibrary(() =>
        Effect.gen(function* () {
          expect((yield* call("act", "setProp", { prop: "crown" })).ok).toBe(true);
          expect((yield* (yield* ServerSettingsService).getSettings).tessayaProp).toBe("crown");
          expect((yield* call("act", "setProp", { prop: "jetpack" })).ok).toBe(false);
          expect((yield* call("act", "setProp", { prop: "" })).ok).toBe(true);
          expect((yield* (yield* ServerSettingsService).getSettings).tessayaProp).toBe("");
        }).pipe(Effect.provide(ServerSettingsService.layerTest())),
      ),
  );
  it.effect("records each cloud line the Google key paid for, with its tokens", () => {
    const rows: Array<UsageRow> = [];
    return withLibrary(
      () =>
        Effect.gen(function* () {
          assert.isTrue((yield* call("act", "setGoogleKey", { key: "test-key" })).ok);
          const reply = {
            steps: [{ content: [{ type: "audio", data: Buffer.alloc(100).toString("base64") }] }],
            usage: { total_input_tokens: 12, total_output_tokens: 300 },
          };
          using _fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json(reply));
          assert.isTrue(
            (yield* call("act", "say", { engine: "gemini", voice: "en-gb-advisor-1", text: "Hi." }))
              .ok,
          );
          expect(rows).toEqual([
            expect.objectContaining({
              role: "speech",
              provider: "google",
              billing: "apiKey",
              input: 12,
              output: 300,
              attribution: { feature: "voice-cloud", origin: "user" },
            }),
          ]);
        }),
      [],
      rows,
    );
  });

  it.effect("lists every voice, cloud voices only once a Google key is saved", () =>
    withLibrary(() =>
      Effect.gen(function* () {
        const before = (yield* call("read", "library")).value as VoiceLibraryView;
        assert.strictEqual(before.pocket.length, 27);
        assert.strictEqual(before.cloud, null);
        assert.deepStrictEqual(before.previews, { pocket: false, cloud: false });
        assert.strictEqual(
          before.pocket.find((v) => v.id === "jean")?.licenceLabel,
          "Personal use",
        );
        assert.isTrue((yield* call("act", "setGoogleKey", { key: "  test-key  " })).ok);
        const after = (yield* call("read", "library")).value as VoiceLibraryView;
        assert.strictEqual(after.cloud?.length, 116);
        assert.isTrue(after.previews.cloud);
      }),
    ),
  );

  it.effect(
    "words a vessel's moment through the one expression service, in the persona asked",
    () =>
      withLibrary(() =>
        Effect.gen(function* () {
          const asked: Array<unknown> = [];
          const lines = Layer.succeed(TessayaExpression, {
            express: (event, input) =>
              Effect.sync(() => {
                asked.push([event, input?.persona, input?.facts]);
                return {
                  event,
                  persona: input?.persona ?? "executive",
                  text: "Gently, if you please.",
                  mood: "surprised" as const,
                  gesture: "giggleOnce" as const,
                  intensity: 0.4,
                  priority: "ambient" as const,
                  source: "cache" as const,
                  lineId: "x",
                };
              }),
            ahead: () => Effect.succeed({ on: false, lines: {} }),
            writeAhead: () => Effect.succeed(0),
          });
          const said = yield* call("act", "express", {
            event: "moment.poked",
            persona: "butler",
          }).pipe(Effect.provide(lines));
          // His Home heading's facts reach the wording exactly as the window sent them.
          yield* call("act", "express", {
            event: "home.away",
            persona: "butler",
            facts: { days: "4" },
          }).pipe(Effect.provide(lines));
          assert.deepStrictEqual(asked, [
            ["moment.poked", "butler", undefined],
            ["home.away", "butler", { days: "4" }],
          ]);
          assert.strictEqual((said.value as { text: string }).text, "Gently, if you please.");
          // Not one of her moments, and a server without the service, say nothing.
          assert.isFalse(
            (yield* call("act", "express", { event: "rm -rf" }).pipe(Effect.provide(lines))).ok,
          );
          assert.deepStrictEqual(yield* call("act", "express", { event: "moment.poked" }), {
            ok: true,
            value: null,
          });
        }),
      ),
  );

  it.effect(
    "feels a hand on her desk body through her nerves, keeps it toward him, and answers from her mood",
    () =>
      withLibrary(() =>
        Effect.gen(function* () {
          const notes: Array<unknown> = [];
          const said: Array<unknown> = [];
          let label: "sad" | "happy" = "sad";
          const viewed: Array<string | undefined> = [];
          const mood = Layer.succeed(TessayaMood, {
            view: (persona) =>
              Effect.sync(() => {
                viewed.push(persona);
                return {
                  label,
                  intensity: 0.6,
                  energy: 0.5,
                  awayHours: null,
                  guilt: "off" as const,
                  why: [],
                };
              }),
            note: (_persona, n) => Effect.sync(() => void notes.push(n)),
            hisWords: () => Effect.succeed(false),
            heard: () => Effect.void,
            atDevice: () => Effect.die("not asked"),
            inner: () => Effect.die("not asked"),
            roomView: () => Effect.die("not asked"),
            forget: () => Effect.void,
            reset: () => Effect.void,
            moves: Stream.empty,
            changes: () => Stream.empty,
            reassign: () => Effect.succeed(0),
            refresh: Effect.void,
            facesOn: () => Effect.succeed([]),
          });
          const lines = Layer.succeed(TessayaExpression, {
            express: (event) =>
              Effect.sync(() => {
                said.push(event);
                return {
                  event,
                  persona: "butler",
                  text: "That helps.",
                  mood: "happy" as const,
                  gesture: "leanIn" as const,
                  intensity: 0.4,
                  priority: "ambient" as const,
                  source: "cache" as const,
                  lineId: "x",
                };
              }),
            ahead: () => Effect.succeed({ on: false, lines: {} }),
            writeAhead: () => Effect.succeed(0),
          });
          const stroke = {
            part: "head",
            kind: "stroke",
            pressure: 0.15,
            cmPerS: 5,
            durationMs: 1500,
            persona: "butler",
          };
          const touch = (args: Record<string, unknown>) =>
            call("act", "touch", args).pipe(Effect.provide(Layer.merge(mood, lines)));
          // a body that cannot say her line asks for none: no line is made, and her words' pause is not spent
          const mute = yield* touch({ ...stroke, words: false });
          assert.deepInclude(mute.value as object, { face: "relieved", text: "" });
          assert.deepStrictEqual(said, []);
          // no words: her own sound instead (a giggle, a hum), for the body to say in the wearing soul's voice
          const giggle = mute.value as { sound: string; persona: string };
          assert.notStrictEqual(giggle.sound, "");
          assert.strictEqual(giggle.persona, "butler");
          // sad, a slow stroke on her head is a comfort: she softens into it and says so
          const low = yield* touch(stroke);
          assert.deepInclude(low.value as object, {
            face: "relieved",
            gesture: "sigh",
            tone: "pleasant",
          });
          assert.strictEqual((low.value as { text: string }).text, "That helps.");
          // words came, so no sound of her own as well
          assert.strictEqual((low.value as { sound: string }).sound, "");
          assert.deepStrictEqual(said, ["moment.petted"]);
          // her nerves' tone reached her affect, and his hand counts as him being with her
          assert.deepInclude(notes, { kind: "touched", tone: "pleasant" });
          assert.deepInclude(notes, { kind: "seen" });
          // the same stroke a moment later, glad now: a different face, and no words (they had their turn)
          label = "happy";
          const glad = yield* touch(stroke);
          assert.deepInclude(glad.value as object, { face: "happy", gesture: "leanIn", text: "" });
          // and no sound either: one came a moment ago, and she makes at most one within the gap
          assert.strictEqual((glad.value as { sound: string }).sound, "");
          assert.deepStrictEqual(said, ["moment.petted"]);
          // a finger on her body on the phone takes the same path, felt as that phone's
          const felt: Array<unknown> = [];
          const whose: Array<unknown> = [];
          const off = onAction((e) => {
            if (e.kind !== "body.felt") return;
            felt.push(e.data);
            whose.push(e.persona);
          });
          yield* touch({ ...stroke, kind: "pat", device: "phone-1" });
          // the phone measures the skin under his finger: it reaches her nerves and the record
          yield* touch({ ...stroke, kind: "grab", device: "phone-1", areaCm2: 2.5 });
          // his desk body names no soul and has no speed: the one wearing it feels the contact it measured
          const cast = {
            wearing: (body: string) => Effect.succeed(body === "desktop" ? "freya" : null),
            form: () => Effect.succeed("human" as const),
          } as unknown as TessayaCast["Service"];
          viewed.length = 0;
          const desk = yield* touch({
            part: "head",
            kind: "stroke",
            pressure: 0.3,
            areaCm2: 40,
            durationMs: 900,
          }).pipe(Effect.provideService(TessayaCast, cast));
          assert.isTrue(desk.ok);
          off();
          assert.deepStrictEqual(felt, [
            { vessel: "phone-1", pressure: 0.15, durationMs: 1500 },
            { vessel: "phone-1", pressure: 0.15, durationMs: 1500, areaCm2: 2.5 },
            { vessel: "desktop", pressure: 0.3, durationMs: 900, areaCm2: 40 },
          ]);
          assert.deepStrictEqual(whose, ["butler", "butler", "freya"]);
          assert.deepStrictEqual(viewed, ["freya"]);
          assert.isFalse((yield* touch({ ...stroke, areaCm2: 0 })).ok);
          // not a touch she knows
          assert.isFalse((yield* touch({ ...stroke, kind: "slap" })).ok);
          assert.isFalse((yield* touch({ ...stroke, pressure: 3 })).ok);
        }),
      ),
  );

  it.effect(
    "a touch on the desk body or the phone through the one touch op is a memory of the soul wearing it, recalled in her later turn (REQ-05-115)",
    () =>
      withLibrary(() =>
        Effect.gen(function* () {
          const memory = yield* TessayaMemoryService;
          const cast = {
            wearing: (body: string) => Effect.succeed(body === "desktop" ? "nova" : null),
            form: () => Effect.succeed("human" as const),
          } as unknown as TessayaCast["Service"];
          // the desk body names no soul: the one wearing it keeps it; the phone names hers
          yield* call("act", "touch", { part: "head", kind: "stroke", pressure: 0.3 }).pipe(
            Effect.provideService(TessayaCast, cast),
          );
          yield* call("act", "touch", {
            part: "arm",
            kind: "pat",
            device: "phone-9",
            persona: "iris",
          });
          // a later turn, as DeskTurn reads memory: her own touch is there, not another soul's
          const recall = (agent: string) =>
            memory
              .related({
                reader: OWNER_READER,
                text: "do you remember when I stroked your head?",
                agent,
              })
              .pipe(Effect.provideService(MemoryViewer, "desktop"));
          expect((yield* recall("nova")).map((i) => i.text)).toContainEqual(
            expect.stringMatching(/on his desktop: he stroked your head/),
          );
          expect((yield* recall("iris")).map((i) => i.text)).not.toContainEqual(
            expect.stringMatching(/stroked your head/),
          );
          const phone = yield* memory
            .list({ kinds: ["episode"], admin: true })
            .pipe(Effect.provideService(MemoryViewer, "server"));
          expect(phone.find((i) => i.persona === "iris")).toMatchObject({
            source: "felt",
            surface: "phone-9",
            text: expect.stringMatching(/on phone-9: he patted your arm/),
          });
        }).pipe(Effect.provide(memoryLayer.pipe(Layer.provideMerge(SqlitePersistenceMemory)))),
      ),
  );

  it.effect(
    "tells a vessel a persona's mood to wear at rest, and nothing without the service",
    () =>
      withLibrary(() =>
        Effect.gen(function* () {
          const asked: Array<string | undefined> = [];
          const mood = Layer.succeed(TessayaMood, {
            view: (persona) =>
              Effect.sync(() => {
                asked.push(persona);
                return {
                  label: "proud" as const,
                  intensity: 0.6,
                  energy: 0.5,
                  awayHours: null,
                  guilt: "off" as const,
                  why: [],
                };
              }),
            note: () => Effect.void,
            reassign: () => Effect.succeed(0),
            hisWords: () => Effect.succeed(false),
            heard: () => Effect.void,
            atDevice: () => Effect.die("not asked"),
            inner: () =>
              Effect.succeed({
                general: {
                  label: "neutral" as const,
                  intensity: 0,
                  energy: 0.8,
                  awayHours: null,
                  guilt: "off" as const,
                  why: [],
                },
                people: [],
                dials: dialsOf("butler", 1, undefined),
              }),
            roomView: () => Effect.die("not asked"),
            forget: () => Effect.void,
            reset: () => Effect.void,
            moves: Stream.empty,
            changes: () => Stream.empty,
            refresh: Effect.void,
            facesOn: () => Effect.succeed([]),
          });
          const felt = yield* call("read", "mood", { persona: "butler" }).pipe(
            Effect.provide(mood),
          );
          assert.deepStrictEqual(felt, {
            ok: true,
            value: { label: "proud", intensity: 0.6, people: [] },
          });
          assert.deepStrictEqual(asked, ["butler"]);
          assert.deepStrictEqual(yield* call("read", "mood"), { ok: true, value: null });
        }),
      ),
  );

  it.effect("writes a persona's voices into his own pack file and reads them back", () =>
    withLibrary((userdata) =>
      Effect.gen(function* () {
        assert.isTrue(
          (yield* call("act", "setPersona", {
            persona: "companion",
            engine: "pocket",
            voice: "jane",
          })).ok,
        );
        assert.isTrue(
          (yield* call("act", "setPersona", {
            persona: "companion",
            engine: "gemini",
            voice: "en-gb-assistant-1",
          })).ok,
        );
        const file = NodeFS.readFileSync(
          NodePath.join(userdata, "operating-system", "roles", "companion.md"),
          "utf8",
        );
        expect(file).toMatch(/^voice: jane$/m);
        expect(file).toMatch(/^cloud voice: en-gb-assistant-1$/m);
        const freya = ((yield* call("read", "library")).value as VoiceLibraryView).personas.find(
          (p) => p.name === "Freya",
        );
        assert.deepStrictEqual(
          { voice: freya?.voice, cloud: freya?.cloudVoice, speaks: freya?.speaks },
          { voice: "jane", cloud: "en-gb-assistant-1", speaks: "jane" },
        );
        const refused = yield* call("act", "setPersona", {
          persona: "companion",
          engine: "pocket",
          voice: "nobody",
        });
        assert.deepStrictEqual(refused, { ok: false, error: "That voice is not in the library." });
        assert.isFalse(
          (yield* call("act", "setPersona", { persona: "../x", engine: "pocket", voice: null })).ok,
        );
      }),
    ),
  );

  it.effect(
    "says a soul's live line in its own local voice, with the room loop's Pocket when the library has none",
    () =>
      withLibrary((userdata) =>
        Effect.gen(function* () {
          yield* call("act", "setPersona", {
            persona: "companion",
            engine: "pocket",
            voice: "jane",
          });
          yield* call("act", "setPersona", {
            persona: "companion",
            engine: "gemini",
            voice: "en-gb-assistant-1",
          });
          // no Pocket on this machine yet: refused plainly, and never sent to the cloud voice instead
          using cloud = vi.spyOn(globalThis, "fetch");
          const missing = yield* call("act", "say", { persona: "companion", text: "Hello." });
          assert.isFalse(missing.ok);
          expect(cloud).not.toHaveBeenCalled();
          // the room loop's install (program beside its model) serves the library too
          const pocket = NodePath.join(userdata, "r1-voice", "models", "pocket");
          const english = NodePath.join(pocket, "english");
          NodeFS.mkdirSync(english, { recursive: true });
          for (const f of ["config.yaml", "model.safetensors", "jane.safetensors"])
            NodeFS.writeFileSync(NodePath.join(english, f), "x");
          const samples = Int16Array.from({ length: 2_400 }, (_, i) =>
            Math.round(9_000 * Math.sin(i / 3)),
          );
          NodeFS.writeFileSync(
            NodePath.join(english, "tone.wav"),
            writeWav({ rate: 24_000, samples }),
          );
          const bin = NodePath.join(pocket, "pocket-tts");
          NodeFS.writeFileSync(
            bin,
            `#!/bin/sh\nwhile [ $# -gt 0 ]; do case "$1" in --voice) echo "$2" > voice.txt;; --output-path) cp tone.wav "$2";; esac; shift; done\n`,
          );
          NodeFS.chmodSync(bin, 0o755);
          const said = yield* call("act", "say", { persona: "companion", text: "Hello." });
          assert.isTrue(said.ok);
          expect(NodeFS.readFileSync(NodePath.join(english, "voice.txt"), "utf8").trim()).toBe(
            NodePath.join(english, "jane.safetensors"),
          );
          assert.deepStrictEqual(yield* call("act", "say", { persona: "nobody", text: "Hi." }), {
            ok: false,
            error: "That persona has no voice here.",
          });
        }),
      ),
  );

  it.effect(
    "says every soul's line at the room loop's one loudness, however loud its Pocket voice is",
    () =>
      withLibrary((userdata) =>
        Effect.gen(function* () {
          yield* call("act", "setPersona", {
            persona: "companion",
            engine: "pocket",
            voice: "jane",
          });
          yield* call("act", "setPersona", {
            persona: "butler",
            engine: "pocket",
            voice: "marius",
          });
          const pocket = NodePath.join(userdata, "r1-voice", "models", "pocket");
          const english = NodePath.join(pocket, "english");
          NodeFS.mkdirSync(english, { recursive: true });
          for (const f of [
            "config.yaml",
            "model.safetensors",
            "jane.safetensors",
            "marius.safetensors",
          ])
            NodeFS.writeFileSync(NodePath.join(english, f), "x");
          // a second of speech-like tone per voice, marius 12 dB quieter than jane (as Alfred's was, 13 Nov)
          const tone = (amplitude: number) =>
            writeWav({
              rate: 24_000,
              samples: Int16Array.from({ length: 24_000 }, (_, i) =>
                Math.round(amplitude * Math.sin((2 * Math.PI * 440 * i) / 24_000)),
              ),
            });
          NodeFS.writeFileSync(NodePath.join(english, "jane.wav"), tone(8_000));
          NodeFS.writeFileSync(NodePath.join(english, "marius.wav"), tone(2_000));
          const bin = NodePath.join(pocket, "pocket-tts");
          NodeFS.writeFileSync(
            bin,
            `#!/bin/sh\nwhile [ $# -gt 0 ]; do case "$1" in --voice) v=$(basename "$2" .safetensors);; --output-path) cp "$v.wav" "$2";; esac; shift; done\n`,
          );
          NodeFS.chmodSync(bin, 0o755);
          const lufsOf = (r: { ok: boolean; value?: unknown }) => {
            const pcm = readWav(Buffer.from((r.value as VoiceClip).base64, "base64"))!;
            return integratedLufs(pcm.samples, pcm.rate);
          };
          const freya = lufsOf(yield* call("act", "say", { persona: "companion", text: "Hello." }));
          const alfred = lufsOf(yield* call("act", "say", { persona: "butler", text: "Hello." }));
          expect(Math.abs(freya - VOICE_LUFS)).toBeLessThan(0.5);
          expect(Math.abs(alfred - VOICE_LUFS)).toBeLessThan(0.5);
        }),
      ),
  );

  it.effect("answers a preview from its cache, and says plainly when Pocket is not here", () =>
    withLibrary((userdata) =>
      Effect.gen(function* () {
        const missing = yield* call("read", "preview", { engine: "pocket", voice: "anna" });
        assert.deepStrictEqual(missing, {
          ok: false,
          error: "Tessaya's voice is not installed on this machine.",
        });
        // Once made, a preview comes from the cache: here Pocket is absent and the cached clip still plays.
        const line = pronounce(PREVIEW_LINE);
        const hash = NodeCrypto.createHash("sha256").update(line).digest("hex").slice(0, 10);
        const previews = NodePath.join(userdata, "voice", "previews");
        NodeFS.mkdirSync(previews, { recursive: true });
        NodeFS.writeFileSync(NodePath.join(previews, `pocket-anna-${hash}.wav`), "RIFF-cached");
        const cached = yield* call("read", "preview", { engine: "pocket", voice: "anna" });
        assert.isTrue(cached.ok);
        assert.strictEqual(
          Buffer.from((cached.value as VoiceClip).base64, "base64").toString(),
          "RIFF-cached",
        );
        assert.isFalse((yield* call("read", "preview", { engine: "pocket", voice: "nobody" })).ok);
      }),
    ),
  );

  it.effect("clones only with his consent, from a clean clip, and only by the owner's door", () =>
    withLibrary(() =>
      Effect.gen(function* () {
        const clip = (seconds: number) => {
          const samples = new Int16Array(seconds * 24_000);
          for (let i = 0; i < samples.length; i++)
            samples[i] =
              (i / 24_000) % 0.5 < 0.3 ? Math.round(8_000 * Math.sin(i / 21)) : (i % 7) - 3;
          return Buffer.from(writeWav({ rate: 24_000, samples })).toString("base64");
        };
        const error = (reply: { readonly error?: string }) => reply.error;
        // An act call cannot reach cloning at all.
        assert.isFalse((yield* call("act", "clone", { wav: clip(8), consent: true })).ok);
        expect(error(yield* call("owner", "clone", { wav: clip(8), consent: false }))).toMatch(
          /your voice, or that you have their permission/,
        );
        expect(
          error(yield* call("owner", "clone", { wav: "bm90IGEgd2F2", consent: true })),
        ).toMatch(/16-bit PCM WAV/);
        expect(error(yield* call("owner", "clone", { wav: clip(3), consent: true }))).toMatch(
          /at least 5 seconds/,
        );
        // A good clip on a machine without Pocket says so, and records no consent.
        expect(error(yield* call("owner", "clone", { wav: clip(8), consent: true }))).toMatch(
          /not installed on this machine yet/,
        );
      }),
    ),
  );

  it.effect(
    "speaks in a clone only for the owner and only while his consent stands; routes each engine",
    () => {
      const id = "0b6c1a52-3a0e-4f7e-9d43-5c1a4e1f2b3c";
      const grants: Array<string> = [];
      return withLibrary(
        (userdata) =>
          Effect.gen(function* () {
            const say = (kind: "act" | "owner", args: Record<string, unknown>) =>
              Effect.map(call(kind, "say", { text: "Hello there.", ...args }), (r) => r.error);
            assert.strictEqual(
              yield* say("act", { engine: "clone", voice: id }),
              "Only the owner can speak in a cloned voice.",
            );
            assert.strictEqual(
              yield* say("owner", { engine: "clone", voice: "../../secrets" }),
              "There is no clone by that name.",
            );
            const clones = NodePath.join(userdata, "voice", "clones");
            NodeFS.mkdirSync(clones, { recursive: true });
            NodeFS.writeFileSync(NodePath.join(clones, `${id}.safetensors`), "embedding");
            NodeFS.writeFileSync(
              NodePath.join(clones, `${id}.json`),
              JSON.stringify({ id, name: "Me", createdAt: "2026-11-16T01:00:00.000Z" }),
            );
            assert.strictEqual(
              yield* say("owner", { engine: "clone", voice: id }),
              "The consent for that clone was withdrawn.",
            );
            const library = () =>
              Effect.map(call("read", "library"), (r) => (r.value as VoiceLibraryView).clones);
            assert.deepStrictEqual(yield* library(), []);
            grants.push(cloneGrant(id));
            assert.deepStrictEqual(
              (yield* library())?.map((c) => c.name),
              ["Me"],
            );
            // A clone is a persona's voice like any library voice, chosen by id or by its name.
            assert.isTrue(
              (yield* call("act", "setPersona", {
                persona: "companion",
                engine: "clone",
                voice: id,
              })).ok,
            );
            const view = (yield* call("read", "library")).value as VoiceLibraryView;
            assert.deepStrictEqual(TessayaVoiceLibrary.voiceFor(view, "Freya"), {
              engine: "clone",
              voice: id,
              name: "Freya",
            });
            // A private layer's own line: his named clone, else her local voice, never a cloud one.
            assert.deepStrictEqual(TessayaVoiceLibrary.privateVoice(view, "Freya", id), {
              engine: "clone",
              voice: id,
            });
            const cloudy = {
              ...view,
              clones: [],
              cloud: [],
              personas: view.personas.map((p) => ({ ...p, cloudVoice: "Kore" })),
            };
            assert.strictEqual(TessayaVoiceLibrary.voiceFor(cloudy, "Freya")?.engine, "gemini");
            assert.strictEqual(TessayaVoiceLibrary.privateVoice(cloudy, "Freya")?.engine, "pocket");
            const made = yield* changePersona(
              { op: "create", draft: { name: "Luna", cloneVoice: "me" } },
              { owner: true },
            );
            assert.isTrue(made.ok);
            assert.include(
              NodeFS.readFileSync(
                NodePath.join(userdata, "operating-system", "roles", "luna.md"),
                "utf8",
              ),
              `clone voice: ${id}`,
            );
            // The private layer is his alone; a name is never taken twice.
            const refused = yield* changePersona(
              { op: "create", draft: { name: "Nyx", private: true } },
              { owner: false },
            );
            assert.strictEqual(
              refused.error,
              "Only he can do that, in his own voice or at his keyboard.",
            );
            const twice = yield* changePersona(
              { op: "create", draft: { name: "luna" } },
              { owner: true },
            );
            assert.strictEqual(twice.error, "There is already a persona called luna.");
            assert.isTrue((yield* changePersona({ op: "retire", id: "Luna" }, { owner: true })).ok);
            const bin = yield* changePersona({ op: "bin" }, { owner: true });
            assert.deepStrictEqual(bin.bin, [{ id: "luna", name: "Luna" }]);
            // With consent it goes to Pocket, which this machine lacks.
            assert.strictEqual(
              yield* say("owner", { engine: "clone", voice: id }),
              "Tessaya's voice is not installed here.",
            );
            assert.strictEqual(
              yield* say("act", { engine: "pocket", voice: "anna" }),
              "Tessaya's voice is not installed on this machine.",
            );
            assert.strictEqual(
              yield* say("act", { engine: "pocket", voice: "nobody" }),
              "That voice is not in the library.",
            );
            // No engine is the desktop speaker's cloud voice, as before.
            expect(yield* say("act", { voice: "en-gb-advisor-1" })).toMatch(/Save a Google key/);
            // A recorded tone sits beside it: listed, and served only under this start's key (VOXTA G1).
            NodeFS.writeFileSync(
              NodePath.join(clones, `${id}.affect-tender.safetensors`),
              "tender",
            );
            const saved = (yield* library())![0]!;
            assert.deepStrictEqual(saved.affects, ["tender"]);
            const key = saved.embedding!.split("/").at(-2)!;
            const voices = yield* TessayaVoiceLibrary.TessayaVoiceLibrary;
            const served = (file: string, k = key) =>
              Effect.map(voices.embedding(k, file), (b) => (b === null ? null : String(b)));
            assert.strictEqual(yield* served(`${id}.affect-tender.safetensors`), "tender");
            assert.strictEqual(yield* served(`${id}.safetensors`, "guess"), null);
            assert.strictEqual(yield* served(`../${id}.json`), null);
            assert.strictEqual(
              (yield* call("owner", "recordAffect", { id, affect: "angry", wav: "" })).error,
              "A tone is one of tender, excited, soft, whisper, playful.",
            );
            assert.strictEqual(
              (yield* call("act", "recordAffect", { id, affect: "tender", wav: "" })).error,
              "That is not a voice request.",
            );
            // Deleting the clone removes its files and its consent.
            assert.isTrue((yield* call("owner", "deleteClone", { id })).ok);
            assert.deepStrictEqual(grants, []);
            assert.deepStrictEqual(NodeFS.readdirSync(clones), []);
          }),
        grants,
      );
    },
  );
});

describe("the preview cache", () => {
  it.effect("makes a clip once, then serves it from disk; a failed make leaves nothing", () =>
    Effect.promise(async () => {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3code-voice-cache-"));
      const file = NodePath.join(dir, "previews", "pocket-anna.wav");
      let made = 0;
      const make = async () => {
        made += 1;
        return Buffer.from("RIFF-one");
      };
      expect((await TessayaVoiceLibrary.cachedClip(file, make)).toString()).toBe("RIFF-one");
      expect((await TessayaVoiceLibrary.cachedClip(file, make)).toString()).toBe("RIFF-one");
      expect(made).toBe(1);
      const other = NodePath.join(dir, "previews", "pocket-eve.wav");
      await expect(
        TessayaVoiceLibrary.cachedClip(other, async () => {
          throw new Error("no");
        }),
      ).rejects.toThrow("no");
      expect(NodeFS.readdirSync(NodePath.join(dir, "previews"))).toEqual(["pocket-anna.wav"]);
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }),
  );

  it.effect("reads Gemini's audio whether it comes as a WAV or as bare PCM", () =>
    Effect.sync(() => {
      const pcm = Buffer.alloc(100);
      const bare = TessayaVoiceLibrary.geminiAudio({
        steps: [{ content: [{ type: "audio", data: pcm.toString("base64") }] }],
      }) as Buffer;
      expect(bare.subarray(0, 4).toString("latin1")).toBe("RIFF");
      expect(bare.readUInt32LE(24)).toBe(24_000);
      expect(bare.length).toBe(144);
      expect(TessayaVoiceLibrary.geminiAudio({ steps: [] })).toBeNull();
    }),
  );
});
