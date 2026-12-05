/**
 * Her forms as the public renderer carries them (assets/forms, CREDITS.md): the cartoon skins and animals whose files
 * ship with it, and one change between any two forms along the shared route (tessaya-shared formMorph `formSteps`).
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

const ANIMALS: Readonly<
  Record<string, { readonly url: string; readonly height: number; readonly clip?: string }>
> = {
  fox: { url: FOX_URL, height: 0.62, clip: "Survey" },
};

/** The persona's own cartoon and animal (by its `character`) where their files ship here; null for one that does not (yet). */
const shippedForms = (character: string | null) => {
  const f = formsOf(character);
  return {
    cartoon: f === null ? null : (CARTOONS[f.cartoon] ?? null),
    animal: f === null ? null : (ANIMALS[f.animal] ?? null),
  };
};

/**
 * Changes her from one form to another, through her body; `instant` lands a change into her cartoon at once (the first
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
  const { cartoon, animal } = shippedForms(character);
  const steps = formSteps(from, to);
  if (steps.some((s) => (s.kind === "morph" ? cartoon === null : animal === null))) return from;
  // an animal's change wears her cartoon's skin plain, so any cartoon here serves when hers is not
  const skin = cartoon ?? CARTOONS["tessaya"]!;
  for (const s of steps) {
    if (s.kind === "morph")
      await body.morph(s.dir, look, { base: skin.files, spec: skin.spec, instant });
    else await body.shift(s.to, look, { base: skin.files, spec: skin.spec, animal: animal! });
  }
  return to;
}
