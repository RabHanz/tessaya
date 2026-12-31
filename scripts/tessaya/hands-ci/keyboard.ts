// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalConsole:off globalDate:off
// Where typed words land when another window takes the keyboard: between the look and the typing ("taken"), and while
// the typing is on its way ("during"). Real Notepad, a real second window with a text box, the helper's own calls.
// Each once as typing was before workWindow.ts and once with it. With it also: the owner clicks into the other window
// ("hand"), and a window thrown in while the mouse moves ("unclear"); both must keep the keyboard.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { createWorkWindow } from "../../../apps/desktop/src/tessaya/screen/workWindow.ts";
import { ps, startSidecar } from "./sidecarClient.ts";

const OUT = process.env["HANDS_OUT"] ?? "keyboard-out";
const EXE = process.env["SIDECAR"] ?? "tessaya-voice.exe";
const TRIES = 12;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
NodeFS.mkdirSync(OUT, { recursive: true });
const WORK = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "keyboard-"));
const page = NodePath.join(WORK, "page.txt");
/** While this file is there, the stranger's window throws itself in front, by its own doing: no key, no mouse. */
const flag = NodePath.join(WORK, "throw");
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
Add-Type -Namespace T -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr w, System.IntPtr p); [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId(); [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool on); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(System.IntPtr w);'
$t = New-Object System.Windows.Forms.Timer; $t.Interval = 10
$t.Add_Tick({ if ([IO.File]::Exists('${flag}')) { [IO.File]::Delete('${flag}')
  $at = [T.U]::GetWindowThreadProcessId([T.U]::GetForegroundWindow(), [IntPtr]::Zero); $me = [T.U]::GetCurrentThreadId()
  [void][T.U]::AttachThreadInput($me, $at, $true); [void][T.U]::SetForegroundWindow($f.Handle); [void][T.U]::AttachThreadInput($me, $at, $false) } })
$t.Start()
[System.Windows.Forms.Application]::Run($f)`,
  ],
  { stdio: "ignore", windowsHide: false },
);
ps(`$k = 'HKCU:\\Software\\Microsoft\\Notepad'; New-Item $k -Force | Out-Null
Set-ItemProperty $k iWindowPosX 0; Set-ItemProperty $k iWindowPosY 60; Set-ItemProperty $k iWindowPosDX 540; Set-ItemProperty $k iWindowPosDY 400
Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern bool SystemParametersInfo(uint a, uint b, System.IntPtr c, uint d);'
[W.U]::SystemParametersInfo(0x2001, 0, [System.IntPtr]::Zero, 2)`);
const notepad = NodeChildProcess.spawn("notepad.exe", [page], { stdio: "ignore" });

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

type Kind = "taken" | "during" | "hand" | "unclear";
interface Try {
  readonly mend: boolean;
  readonly kind: Kind;
  readonly word: string;
  /** The other window really had the keyboard the way this kind says; without it the try proves nothing. */
  readonly took: boolean;
  readonly refused: boolean;
  /** Who had the keyboard once she was done. */
  readonly left: "hers" | "theirs" | "another";
  /** Whether an Enter right after the words would have been let through. */
  readonly enter: boolean | null;
}
const tries: Try[] = [];

const seenNow = async () => ({ window: await front(), label: "" });
const work = createWorkWindow({
  now: seenNow,
  bring: (window) => side.call({ cmd: "focus_window", window }),
  idleMs: async () => (await side.call<{ idle_ms: number | null }>({ cmd: "last_input" })).idle_ms,
  clock: () => Date.now(),
  wait: sleep,
});
/** As the app types: the window with the keyboard is read, then the words go into that window only. */
const type = async (text: string, mend: boolean): Promise<boolean> => {
  if (mend && (await work.refusal(await work.back(), false)) !== null) return true;
  const target = await front();
  const done = await side.call<{ moved?: boolean; error?: string | null }>({
    cmd: "paste",
    text,
    target,
  });
  return done.moved === true || (done.error ?? null) !== null;
};

let failed = false;
try {
  const other = await handleOf("A stranger");
  const mine = await handleOf("page - Notepad");
  if (other === mine) throw new Error("the two windows could not be told apart");
  const mineInFront = async () => {
    for (let i = 0; i < 10 && (await front()) !== mine; i++) {
      await side.call({ cmd: "focus_window", window: mine });
      await sleep(200);
    }
    if ((await front()) !== mine) throw new Error("Notepad could not be brought back between two tries");
  };
  const throwIn = async () => {
    NodeFS.writeFileSync(flag, "");
    for (let n = 0; n < 40; n++) {
      if ((await front(thief)) === other) return true;
      await sleep(10);
    }
    return false;
  };
  const move = (x: number) => thief.call({ cmd: "input", op: "at", x, y: 700, buttons: [] });
  const one = async (kind: Kind, mend: boolean, i: number) => {
    await mineInFront();
    work.reset();
    await work.looked({ window: mine, label: "" });
    await sleep(400);
    const word = `${mend ? "new" : "old"}-${kind}-${String(i).padStart(2, "0")};`;
    let took = true;
    let refused: boolean;
    if (kind === "during") {
      const typing = type(word, mend);
      await sleep(i * 12);
      took = await throwIn();
      refused = await typing;
    } else {
      if (kind === "hand")
        await thief.call({ cmd: "input", op: "at", x: 750, y: 250, buttons: [0x2, 0x4] });
      else took = await throwIn();
      if (kind === "unclear") await move(600 + i * 10);
      await sleep(200);
      took &&= (await front()) === other;
      refused = await type(word, mend);
    }
    const enter = mend ? (await work.refusal(await seenNow(), true)) === null : null;
    const now = await front();
    tries.push({
      mend,
      kind,
      word,
      took,
      refused,
      enter,
      left: now === mine ? "hers" : now === other ? "theirs" : "another",
    });
    // The clipboard is given back a moment after a paste.
    await sleep(700);
  };
  for (let i = 0; i < TRIES; i++) {
    for (const mend of [false, true]) {
      await one("taken", mend, i);
      await one("during", mend, i);
    }
    await one("hand", true, i);
    await one("unclear", true, i);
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
  for (const [kind, mend] of [
    ["taken", false],
    ["taken", true],
    ["during", false],
    ["during", true],
    ["hand", true],
    ["unclear", true],
  ] as const) {
    const counted = rows.filter((r) => r.kind === kind && r.mend === mend && r.took);
    const n = (f: (r: (typeof rows)[number]) => boolean) => counted.filter(f).length;
    console.log(
      `${mend ? "with" : "without"} workWindow, ${kind}: ${counted.length} of ${TRIES} counted | in her window ${n((r) => r.mine && !r.theirs)} | in the other ${n((r) => r.theirs)} | refused, nothing typed ${n((r) => r.refused && !r.mine && !r.theirs)} | lost ${n((r) => !r.refused && !r.mine && !r.theirs)} | keyboard left with the other ${n((r) => r.left === "theirs")} | Enter let through ${n((r) => r.enter === true)}`,
    );
    if (counted.length < TRIES / 2) failed = true;
    // These may never happen: the owner's keyboard taken, words in the owner's window, an Enter unread.
    if (mend && kind === "taken" && n((r) => r.theirs || r.enter === true) > 0) failed = true;
    if ((kind === "hand" || kind === "unclear") && n((r) => r.mine || r.theirs || r.left !== "theirs") > 0)
      failed = true;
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
// Red: a test that did not test, or one of the things that may never happen. The other counts are findings.
process.exit(failed ? 1 : 0);
