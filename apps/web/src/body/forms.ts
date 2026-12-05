/**
 * Her forms as the public renderer carries them: the cartoon skins and animals whose files ship with it (assets/forms,
 * CREDITS.md), the other personas' from the server that keeps them (`serveForms`), and one change between any two forms
 * along the shared route (tessaya-shared formMorph `formSteps`).
 * Every surface that mounts the body plays changes through `changeForm`; a layer may still pass its own files.
 */
import {
  formSteps,
  formsOf,
  type DrawnForm,
  type MorphLook,
} from "@t3tools/tessaya-shared/formMorph";

import FOX_URL from "./assets/forms/fox.glb?url";
import TESSAYA_BIN from "./assets/forms/tessaya.bin?url";
import TESSAYA_FACE from "./assets/forms/tessaya-face.json?url";
import TESSAYA_FACE_PNG from "./assets/forms/tessaya-face.png?url";
import TESSAYA_FRONT from "./assets/forms/tessaya-front.jpg?url";
import TESSAYA_SIDE from "./assets/forms/tessaya-side.jpg?url";
import TESSAYA_SPEC from "./assets/forms/tessaya.json";
import type { CartoonSpec, FormFiles } from "./formMorph";
import type { mountBody } from "./vrmBody";

type Body = ReturnType<typeof mountBody>;

const fileMap =
  (files: Readonly<Record<string, string>>): FormFiles =>
  (file) =>
    files[file] ?? "";

const CARTOONS: Readonly<
  Record<string, { readonly spec: CartoonSpec; readonly files: FormFiles }>
> = {
  tessaya: {
    spec: TESSAYA_SPEC as unknown as CartoonSpec,
    files: fileMap({
      "tessaya.bin": TESSAYA_BIN,
      "tessaya-front.jpg": TESSAYA_FRONT,
      "tessaya-side.jpg": TESSAYA_SIDE,
      "tessaya-face.json": TESSAYA_FACE,
      "tessaya-face.png": TESSAYA_FACE_PNG,
    }),
  },
};

type Animal = {
  readonly url: string;
  readonly height: number;
  readonly clip?: string;
  readonly wings?: boolean;
  readonly hide?: ReadonlyArray<string>;
};
// each animal's own fit (Library film-shapeshift-morph-live); the fox ships here, the others' files a server keeps
const ANIMALS: Readonly<Record<string, Omit<Animal, "url">>> = {
  fox: { height: 0.62, clip: "Survey" },
  cat: { height: 0.46, clip: "idle", hide: ["LOD1"] },
  dog: { height: 0.6, clip: "Idle" },
  owl: { height: 0.6, wings: true },
  wolf: { height: 0.7, clip: "Idle" },
};
const SHIPPED_ANIMALS: Readonly<Record<string, string>> = { fox: FOX_URL };

// the form files a server keeps (its forms dir), handed in by the surface that holds its credentials: file -> address
const served = new Map<string, string>();
const servedSpecs = new Map<string, Promise<CartoonSpec | null>>();
/** Adds a server's form files (file name -> an address this page can read) for the cartoons and animals not shipped. */
export function serveForms(files: Readonly<Record<string, string>>) {
  for (const [file, url] of Object.entries(files)) served.set(file, url);
  servedSpecs.clear();
}
const servedCartoon = (id: string) => {
  const at = served.get(`${id}.json`);
  if (at === undefined) return null;
  let spec = servedSpecs.get(id);
  if (spec === undefined) {
    spec = fetch(at)
      .then((r) => (r.ok ? (r.json() as Promise<CartoonSpec>) : null))
      .catch(() => null);
    servedSpecs.set(id, spec);
  }
  return spec.then((s) =>
    s === null ? null : { spec: s, files: (file: string) => served.get(file) ?? "" },
  );
};

/** The persona's own cartoon and animal (by its `character`) where their files are here; null for one that is not (yet). */
const formsHere = async (character: string | null) => {
  const f = formsOf(character);
  if (f === null) return { cartoon: null, animal: null };
  const fit = ANIMALS[f.animal];
  const url = SHIPPED_ANIMALS[f.animal] ?? served.get(`${f.animal}.glb`);
  return {
    cartoon: CARTOONS[f.cartoon] ?? (await servedCartoon(f.cartoon)),
    animal: fit === undefined || url === undefined ? null : { ...fit, url },
  };
};

/**
 * Changes her from one form straight to another in one continuous change; `instant` lands a change into her cartoon at once (the first
 * form a page stands in). Resolves with the form she stands in: `from` again when a form's files are not here.
 */
export async function changeForm(
  body: Body,
  character: string | null,
  from: DrawnForm,
  to: DrawnForm,
  look: MorphLook = "original",
  instant = false,
): Promise<DrawnForm> {
  const { cartoon, animal } = await formsHere(character);
  const steps = formSteps(from, to);
  const needs = (s: (typeof steps)[number]) =>
    s.kind === "morph"
      ? cartoon === null || (s.with === "animal" && animal === null)
      : animal === null;
  if (steps.some(needs)) return from;
  // an animal's change wears her cartoon's skin plain, so any cartoon here serves when hers is not
  const skin = cartoon ?? CARTOONS["tessaya"]!;
  for (const s of steps) {
    if (s.kind === "morph")
      await body.morph(s.dir, look, {
        base: skin.files,
        spec: skin.spec,
        instant,
        ...(s.with === "animal" ? { animal: animal! } : {}),
      });
    else await body.shift(s.to, look, { base: skin.files, spec: skin.spec, animal: animal! });
  }
  return to;
}
