/**
 * Her body on the phone: the one light body renderer (apps/web/src/body/vrmBody.ts) in the Talk tab's WebView. The
 * app sends the model's bytes (it holds the server's credentials; the page holds none) and her cues; the page draws
 * only while the tab shows it, and stops when the app tells it to.
 */
import type { DrawnForm } from "@t3tools/tessaya-shared/formMorph";

import { changeForm, serveForms } from "../../../../../web/src/body/forms";
import { mountBody } from "../../../../../web/src/body/vrmBody";
import { serveOutfits } from "../../../../../web/src/body/wardrobe";

type Incoming =
  // `character`: the persona's own (TessayaPersona.character), which names its cartoon and animal
  | {
      readonly type: "model";
      readonly persona: string;
      readonly character?: string;
      readonly base64: string;
    }
  // her cartoon's and animal's files the server keeps (file -> bytes), when they do not ship with this page
  | { readonly type: "forms"; readonly files: Readonly<Record<string, string>> }
  // her outfits' garment packs the server keeps (outfit id -> bytes); a `cue` with `wear` then puts one on
  | { readonly type: "outfits"; readonly files: Readonly<Record<string, string>> }
  // the form she takes here; `from` is the one she stood in before this page (her cartoon on the Sleeve's stage)
  | { readonly type: "form"; readonly form: DrawnForm; readonly from?: DrawnForm }
  | { readonly type: "cue"; readonly cue: unknown }
  | { readonly type: "visible"; readonly on: boolean }
  | { readonly type: "inset"; readonly bottom: number };

const tell = (data: object) => window.ReactNativeWebView?.postMessage(JSON.stringify(data));

// every frame the renderer draws, counted for the app's own cost check (talkCost.ts), sent every ten seconds
let frames = 0;
const raf = window.requestAnimationFrame.bind(window);
window.requestAnimationFrame = (cb) => raf((t) => (frames++, cb(t)));
setInterval(() => {
  // its tier with them, so the cost line says how sharply she was drawn
  if (frames > 0) tell({ type: "frames", n: frames, tier: body.stats().tier });
  frames = 0;
}, 10_000);

const canvas = document.createElement("canvas");
// only the stage above his panel: drawing under it filled pixels nobody sees, at a phone's full density
canvas.style.cssText = "position:fixed;left:0;top:0;width:100%;height:100%;touch-action:none";
document.body.append(canvas);
// a phone shows all of her, head to feet, turned a little (a closer frame cut her at the waist and knees); a double
// tap or pinch brings her close
// his finger on her is felt by her one nervous system: the app sends it on (TessayaVoiceLibrary `touch`)
const body = mountBody(canvas, {
  framing: "body",
  formShot: true,
  onTouch: (_bone, zone, t) =>
    tell({
      type: "touch",
      part: zone,
      kind: t.kind,
      pressure: t.pressure ?? t.intensity,
      cmPerS: t.felt?.cmPerS ?? 0,
      ...(t.area === undefined ? {} : { areaCm2: t.area }),
      ...(t.self === true ? { self: true } : {}),
    }),
  // an outfit is on (`ms`, its fit on this phone) or could not be put on (null)
  onWear: (outfit, ms) => tell({ type: "worn", outfit, ms }),
  // her model has loaded and drawn: the app takes away her face placeholder, and she takes the form asked of her
  onOutfit: () => {
    tell({ type: "shown" });
    standing = true;
    if (changing) restart = true;
    else stands = null;
    void settle();
  },
});
body.orbit(0.35);
let whole = true;
const toggle = () => {
  whole = !whole;
  body.frame(whole ? "body" : "half");
};
// a double tap or a pinch shows all of her, and again brings her back close
canvas.addEventListener("dblclick", toggle);
let pinchFrom = 0;
canvas.addEventListener("touchstart", (e) => {
  if (e.touches.length === 2)
    pinchFrom = Math.hypot(
      e.touches[0]!.clientX - e.touches[1]!.clientX,
      e.touches[0]!.clientY - e.touches[1]!.clientY,
    );
});
canvas.addEventListener("touchmove", (e) => {
  if (e.touches.length !== 2 || pinchFrom === 0) return;
  const d = Math.hypot(
    e.touches[0]!.clientX - e.touches[1]!.clientX,
    e.touches[0]!.clientY - e.touches[1]!.clientY,
  );
  if ((d < pinchFrom * 0.7 && !whole) || (d > pinchFrom * 1.4 && whole)) {
    toggle();
    pinchFrom = 0;
  }
});
let shownUrl: string | null = null;
let shownKey = "";
let character: string | null = null;

// her form: `stands` is the one drawn now (null before her model stands), `wanted` the one asked; one change at a time,
// each to the latest ask
let stands: DrawnForm | null = null;
let wanted: DrawnForm = "human";
let first: DrawnForm | null = null;
let changing = false;
// her model has stood up (onOutfit): her form changes need her body
let standing = false;
// a new model stood up while a change ran: her form starts again on it
let restart = false;
const settle = async (): Promise<void> => {
  if (changing || !standing) return;
  changing = true;
  restart = false;
  try {
    if (stands === null) {
      const start = first ?? wanted;
      stands =
        start === "human"
          ? "human"
          : await changeForm(body, character, "human", start, "original", true);
    }
    for (;;) {
      if (restart || stands === wanted) break;
      const to: DrawnForm = wanted;
      const reached = await changeForm(body, character, stands, to);
      if (reached !== to) break;
      stands = reached;
      // back in her body from another form: she stays whole, as the change showed her, rather than the camera
      // closing in on her after it (a double tap or pinch brings her close)
      if (stands === "human" && !whole) toggle();
    }
  } catch {
    // a form's files did not load: she stays as she stands
  } finally {
    changing = false;
  }
  if (restart) {
    stands = null;
    return settle();
  }
  // `done` false: this renderer lacks that form's files, so the app shows it another way (her stage) or not at all
  tell({ type: "formed", form: stands, done: stands === wanted });
};

const formUrls = new Map<string, { readonly size: number; readonly url: string }>();
const outfitUrls = new Map<string, { readonly size: number; readonly url: string }>();
const typeOf = (file: string) =>
  file.endsWith(".glb")
    ? "model/gltf-binary"
    : file.endsWith(".json")
      ? "application/json"
      : file.endsWith(".jpg")
        ? "image/jpeg"
        : file.endsWith(".png")
          ? "image/png"
          : "application/octet-stream";

const onMessage = (raw: unknown) => {
  let m: Incoming;
  try {
    m = JSON.parse(String(raw)) as Incoming;
  } catch {
    return;
  }
  if (m.type === "model") {
    // the app sends her model on "ready" and again on load: the same one twice would load (and reset her form) twice
    const key = `${m.persona}:${m.base64.length}`;
    if (key === shownKey) return;
    shownKey = key;
    character = m.character ?? null;
    standing = false;
    const bytes = Uint8Array.from(atob(m.base64), (c) => c.charCodeAt(0));
    if (shownUrl !== null) URL.revokeObjectURL(shownUrl);
    shownUrl = URL.createObjectURL(new Blob([bytes], { type: "model/gltf-binary" }));
    body.cue({ kind: "show" });
    body.cue({ kind: "model", persona: m.persona, url: shownUrl });
  } else if (m.type === "forms") {
    const urls: Record<string, string> = {};
    for (const [file, base64] of Object.entries(m.files)) {
      // the app sends them on "ready" and again on load: the same file twice is read once
      const was = formUrls.get(file);
      if (was?.size === base64.length) continue;
      if (was !== undefined) URL.revokeObjectURL(was.url);
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: typeOf(file) }));
      formUrls.set(file, { size: base64.length, url });
      urls[file] = url;
    }
    serveForms(urls);
    // a change that waited for these files goes on now
    void settle();
  } else if (m.type === "outfits") {
    const urls: Record<string, string> = {};
    for (const [id, base64] of Object.entries(m.files)) {
      const was = outfitUrls.get(id);
      if (was?.size === base64.length) continue;
      if (was !== undefined) URL.revokeObjectURL(was.url);
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
      outfitUrls.set(id, { size: base64.length, url });
      urls[id] = url;
    }
    serveOutfits(urls);
  } else if (m.type === "form") {
    first ??= m.from ?? null;
    wanted = m.form;
    void settle();
  } else if (m.type === "cue") body.cue(m.cue);
  // backgrounded or another tab: the canvas is hidden, so the renderer draws nothing at all
  else if (m.type === "visible") canvas.style.visibility = m.on ? "visible" : "hidden";
  else if (m.type === "inset")
    canvas.style.height = `${(1 - Math.max(0, Math.min(0.85, m.bottom))) * 100}%`;
};
// iOS posts to window, Android to document
window.addEventListener("message", (e) => onMessage(e.data));
document.addEventListener("message", (e) => onMessage((e as MessageEvent).data));
tell({ type: "ready" });
