// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalConsole:off globalDate:off
// Where typed words land when another window takes the keyboard: between the look and the typing ("taken"), and while
// the typing is on its way ("during"). Real Notepad, a real second window with a text box, the helper's own calls.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { ps, startSidecar } from "./sidecarClient.ts";

const OUT = process.env["HANDS_OUT"] ?? "keyboard-out";
const EXE = process.env["SIDECAR"] ?? "tessaya-voice.exe";
const TRIES = 12;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
NodeFS.mkdirSync(OUT, { recursive: true });
const WORK = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "keyboard-"));
const page = NodePath.join(WORK, "page.txt");
const theirs = NodePath.join(WORK, "theirs.txt");
NodeFS.writeFileSync(page, "");
NodeFS.writeFileSync(theirs, "");

const side = startSidecar(EXE);
// The other window's own helper: it takes the keyboard without waiting for the one that types.
const thief = startSidecar(EXE);
const front = async (of = side) => Number((await of.call<{ window: number }>({ cmd: "foreground" })).window);

const stranger = NodeChildProcess.spawn(
  "powershell.exe",
  [
    "-NoProfile",
    "-STA",
    "-Command",
    `Add-Type -AssemblyName System.Windows.Forms
$f = New-Object System.Windows.Forms.Form; $f.Text = 'A stranger'; $f.StartPosition = 'Manual'; $f.SetBounds(560, 80, 380, 300)
$b = New-Object System.Windows.Forms.TextBox; $b.Multiline = $true; $b.Dock = 'Fill'; $f.Controls.Add($b)
$b.Add_TextChanged({ [IO.File]::WriteAllText('${theirs}', $b.Text) })
$f.Add_Activated({ $b.Focus() })
[System.Windows.Forms.Application]::Run($f)`,
  ],
  { stdio: "ignore", windowsHide: false },
);
const notepad = NodeChildProcess.spawn("notepad.exe", [page], { stdio: "ignore" });

const handleOf = async (title: string) => {
  for (let i = 0; i < 40; i++) {
    const done = await thief.call<{ error?: string }>({ cmd: "focus_window", title });
    await sleep(400);
    if (done.error === undefined) return front(thief);
  }
  throw new Error(`${title} never opened`);
};

interface Try {
  readonly kind: "taken" | "during";
  readonly word: string;
  /** The other window really had the keyboard; without it the try proves nothing. */
  readonly took: boolean;
  readonly refused: boolean;
}
const tries: Try[] = [];

/** As the app types: the window with the keyboard is read, then the words go into that window only. */
const type = async (text: string): Promise<boolean> => {
  const target = await front();
  const done = await side.call<{ moved?: boolean; error?: string | null }>({ cmd: "paste", text, target });
  return done.moved === true || (done.error ?? null) !== null;
};

let failed = false;
try {
  const other = await handleOf("A stranger");
  const mine = await handleOf("page");
  if (other === mine) throw new Error("the two windows could not be told apart");
  const mineInFront = async () => {
    for (let i = 0; i < 10 && (await front()) !== mine; i++) {
      await side.call({ cmd: "focus_window", window: mine });
      await sleep(200);
    }
    if ((await front()) !== mine) throw new Error("Notepad could not be brought back between two tries");
  };
  for (let i = 0; i < TRIES; i++) {
    for (const kind of ["taken", "during"] as const) {
      await mineInFront();
      const word = `${kind}-${String(i).padStart(2, "0")};`;
      const take = () => thief.call({ cmd: "focus_window", window: other });
      let refused: boolean;
      if (kind === "taken") {
        await take();
        await sleep(200);
        const took = (await front()) === other;
        refused = await type(word);
        tries.push({ kind, word, took, refused });
      } else {
        const typing = type(word);
        await sleep(i * 12);
        await take();
        refused = await typing;
        await sleep(200);
        tries.push({ kind, word, took: (await front()) === other, refused });
      }
      // The clipboard is given back a moment after a paste.
      await sleep(900);
    }
  }
  await mineInFront();
  await side.call({ cmd: "input", op: "keys", vks: [0x11, 0x53] });
  await sleep(1500);
  const inMine = NodeFS.readFileSync(page, "utf8");
  const inTheirs = NodeFS.readFileSync(theirs, "utf8");
  const rows = tries.map((t) => ({
    ...t,
    mine: inMine.includes(t.word),
    theirs: inTheirs.includes(t.word),
  }));
  NodeFS.writeFileSync(NodePath.join(OUT, "keyboard.json"), JSON.stringify(rows, null, 2));
  for (const kind of ["taken", "during"] as const) {
    const counted = rows.filter((r) => r.kind === kind && r.took);
    const n = (f: (r: (typeof rows)[number]) => boolean) => counted.filter(f).length;
    console.log(
      `${kind}: ${counted.length} of ${TRIES} counted | in her window ${n((r) => r.mine && !r.theirs)} | in the stranger's ${n((r) => r.theirs)} | refused, nothing typed ${n((r) => r.refused && !r.mine && !r.theirs)} | lost ${n((r) => !r.refused && !r.mine && !r.theirs)}`,
    );
    if (counted.length < TRIES / 2) failed = true;
  }
} catch (error) {
  failed = true;
  console.log(`keyboard test broke: ${(error as Error).message}`);
  console.log(ps("Get-Process | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.MainWindowTitle }"));
} finally {
  side.kill();
  thief.kill();
  stranger.kill();
  notepad.kill();
}
// The count itself is a finding, not a pass or a failure; only a test that did not test is red.
process.exit(failed ? 1 : 0);
