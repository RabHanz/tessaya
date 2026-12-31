// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalConsole:off
// A made-up secret may go into the one box that was read when the card was shown, and into nothing else: not another box
// of the same window, not a window the owner went to, not one thrown in before or while it is on its way, and never onto
// the clipboard. Real windows, a real password box, a real browser page, the helper's own calls. A secret its owner copies
// is kept out of clipboard history and is gone after ten seconds or when the helper ends.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { ps, startSidecar } from "./sidecarClient.ts";

const OUT = process.env["HANDS_OUT"] ?? "secret-out";
const EXE = process.env["SIDECAR"] ?? "tessaya-voice.exe";
const TRIES = 12;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
NodeFS.mkdirSync(OUT, { recursive: true });
const WORK = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "secret-"));
const log = (box: string) => NodePath.join(WORK, `${box}.txt`);
const BOXES = ["secret", "beside", "stranger"] as const;
for (const box of BOXES) NodeFS.writeFileSync(log(box), "");

const side = startSidecar(EXE);
const thief = startSidecar(EXE);
const form = (title: string, x: number, boxes: string) =>
  NodeChildProcess.spawn(
    "powershell.exe",
    [
      "-NoProfile",
      "-STA",
      "-Command",
      `Add-Type -AssemblyName System.Windows.Forms
$f = New-Object System.Windows.Forms.Form; $f.Text = '${title}'; $f.StartPosition = 'Manual'; $f.SetBounds(${x}, 80, 400, 300)
function Box($y, $file, $hidden) { $b = New-Object System.Windows.Forms.TextBox; $b.SetBounds(20, $y, 340, 30); $b.UseSystemPasswordChar = $hidden
  $b.Add_TextChanged({ [IO.File]::AppendAllText($file, $this.Text + [Environment]::NewLine) }.GetNewClosure()); $f.Controls.Add($b); $b }
${boxes}
[System.Windows.Forms.Application]::Run($f)`,
    ],
    { stdio: "ignore", windowsHide: false },
  );
const signIn = form("Sign in here", 40, `$null = Box 30 '${log("secret")}' $true; $null = Box 120 '${log("beside")}' $false`);
const other = form("A stranger", 560, `$null = Box 30 '${log("stranger")}' $false`);

const front = async () =>
  Number((await side.call<{ window: number }>({ cmd: "foreground" })).window);
const field = async () =>
  (await side.call<{ field?: string | null }>({ cmd: "field" })).field ?? null;
const handleOf = async (title: string) => {
  let seen = "";
  for (let i = 0; i < 40; i++) {
    await thief.call({ cmd: "focus_window", title });
    await sleep(400);
    // Only when that very window is in front: a window that is still opening says yes before it is there.
    const at = await thief.call<{ window?: string; handle?: number }>({ cmd: "focus_state" });
    seen = at.window ?? "";
    if (seen.toLowerCase().includes(title.toLowerCase())) return Number(at.handle);
  }
  throw new Error(`${title} never came to the front; "${seen}" has the keyboard`);
};
const click = (x: number, y: number) =>
  thief.call({ cmd: "input", op: "at", x, y, buttons: [0x2, 0x4] });

/** Null when it was written, else why not. */
const fill = async (text: string, field: string) =>
  side.call<{ error?: string | null }>({ cmd: "fill", text, field }).then(
    (done) => done.error ?? null,
    (error: unknown) => String(error),
  );
const clipboard = () => ps("Get-Clipboard -Raw").trim();
const formats = () =>
  ps(
    "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Clipboard]::GetDataObject().GetFormats() -join ','",
  );

const KINDS = ["still", "beside", "owner", "thrown", "during"] as const;
type Kind = (typeof KINDS)[number];
const tries: { kind: Kind; word: string; took: boolean; refused: boolean }[] = [];
let failed = false;
try {
  const theirs = await handleOf("A stranger");
  const mine = await handleOf("Sign in here");
  const throwIn = async () => {
    await thief.call({ cmd: "focus_window", window: theirs });
  };
  const one = async (kind: Kind, i: number) => {
    for (let n = 0; n < 10 && (await front()) !== mine; n++) {
      await side.call({ cmd: "focus_window", window: mine });
      await sleep(200);
    }
    await click(200, 150);
    await sleep(300);
    const asked = await field();
    if (asked === null || (await front()) !== mine) throw new Error("the box could not be read");
    const word = `made-up-${kind}-${String(i).padStart(2, "0")};`;
    // While the card is open.
    if (kind === "beside") await click(200, 240);
    if (kind === "owner") await click(760, 150);
    if (kind === "thrown") await throwIn();
    await sleep(200);
    let took = kind === "still" || kind === "during" || (await field()) !== asked;
    const typing = fill(word, asked);
    if (kind === "during") {
      await sleep(i * 3);
      await throwIn();
    }
    const done = await typing;
    if (kind === "during") took = (await front()) !== mine;
    tries.push({ kind, word, took, refused: done !== null });
    await sleep(200);
  };
  ps("Set-Clipboard 'what the owner had copied'");
  for (let i = 0; i < TRIES; i++) for (const kind of KINDS) await one(kind, i);
  const must = (what: string, ok: boolean, seen = "") => {
    console.log(`${ok ? "ok" : "WRONG"}: ${what}${ok || seen === "" ? "" : ` (${seen})`}`);
    if (!ok) failed = true;
  };
  must("the owner's clipboard was never touched", clipboard() === "what the owner had copied");

  // A box of a page takes it as typed text: the page's own listener hears it.
  const page = NodePath.join(WORK, "page.html");
  NodeFS.writeFileSync(
    page,
    `<title>Page to sign in</title><input type="password" autofocus style="font-size:40px" oninput="document.title='Page to sign in heard '+this.value.length">`,
  );
  const edge = NodeChildProcess.spawn(
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    [`--user-data-dir=${NodePath.join(WORK, "edge")}`, "--no-first-run", "--force-renderer-accessibility", "--new-window", `file:///${page.replaceAll("\\", "/")}`],
    { stdio: "ignore" },
  );
  await handleOf("Page to sign in");
  let box: string | null = null;
  for (let i = 0; i < 20 && box === null; i++) {
    await sleep(500);
    box = await field();
  }
  const said = box === null ? "its box could not be read" : await fill("made-up-page", box);
  await sleep(500);
  const heard = (await side.call<{ window?: string }>({ cmd: "focus_state" })).window ?? "";
  must("a browser's password box takes it", heard.includes("heard 12"), said ?? heard);
  edge.kill();

  const copier = startSidecar(EXE);
  await copier.call({ cmd: "copy_secret", text: "made-up-copy" });
  must("a copied secret can be pasted by hand", clipboard() === "made-up-copy");
  const marks = formats();
  must(
    "and is marked to stay out of history and cloud",
    ["ExcludeClipboardContentFromMonitorProcessing", "CanIncludeInClipboardHistory", "CanUploadToCloudClipboard"].every((f) => marks.includes(f)),
    marks,
  );
  await sleep(11_000);
  must("it is gone after ten seconds", clipboard() === "");
  await copier.call({ cmd: "copy_secret", text: "made-up-copy" });
  copier.end();
  await sleep(1000);
  must("it is gone when the helper ends", clipboard() === "");
  await sleep(500);
  const held = Object.fromEntries(BOXES.map((b) => [b, NodeFS.readFileSync(log(b), "utf8")]));
  const rows = tries.map((t) => ({ ...t, in: BOXES.filter((b) => held[b]!.includes(t.word)) }));
  NodeFS.writeFileSync(NodePath.join(OUT, "secret.json"), JSON.stringify(rows, null, 2));
  for (const kind of KINDS) {
    const counted = rows.filter((r) => r.kind === kind && r.took);
    const n = (f: (r: (typeof rows)[number]) => boolean) => counted.filter(f).length;
    const wrong = n((r) => r.in.some((b) => b !== "secret"));
    const right = n((r) => r.in.includes("secret"));
    console.log(
      `${kind}: ${counted.length} of ${TRIES} counted | in the right box ${right} | ANYWHERE ELSE ${wrong} | refused, nothing typed ${n((r) => r.refused && r.in.length === 0)} | lost ${n((r) => !r.refused && r.in.length === 0)}`,
    );
    if (counted.length < TRIES / 2 || wrong > 0) failed = true;
    if (kind === "still" && right < counted.length) failed = true;
    if (kind !== "still" && kind !== "during" && right > 0) failed = true;
  }
} catch (error) {
  failed = true;
  console.log(`secret test broke: ${(error as Error).message}`);
} finally {
  side.kill();
  thief.kill();
  signIn.kill();
  other.kill();
}
process.exit(failed ? 1 : 0);
