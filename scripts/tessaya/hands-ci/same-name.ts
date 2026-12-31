// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalConsole:off globalDate:off
// Every act that goes by a name or a place, with a second window that has the same controls, right after the owner
// clicked into that second window. Each act once without keepToOwnWindow (does the test see the harm?) and once with it.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  createWorkWindow,
  keepToOwnWindow,
} from "../../../apps/desktop/src/tessaya/screen/workWindow.ts";
import { makeHost, sleep } from "./host.ts";
import { startSidecar } from "./sidecarClient.ts";

const OUT = process.env["HANDS_OUT"] ?? "same-name-out";
const WORK = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "same-name-"));
const side = startSidecar(process.env["SIDECAR"] ?? "tessaya-voice.exe");
NodeFS.mkdirSync(OUT, { recursive: true });

const open = (title: string, x: number) => {
  const file = NodePath.join(WORK, `${title}.txt`);
  const child = NodeChildProcess.spawn(
    "powershell.exe",
    [
      "-NoProfile",
      "-STA",
      "-Command",
      `Add-Type -AssemblyName System.Windows.Forms
$script:n = 0; $script:d = 0
function Tell { [IO.File]::WriteAllText('${file}', "pressed $script:n, dragged $script:d, list at $($l.TopIndex), text $($t.Text)") }
$f = New-Object System.Windows.Forms.Form; $f.Text = '${title}'; $f.StartPosition = 'Manual'; $f.SetBounds(${x}, 60, 440, 420)
$b = New-Object System.Windows.Forms.Button; $b.Text = 'Save it'; $b.SetBounds(20, 20, 120, 30); $b.Add_Click({ $script:n++; Tell })
$t = New-Object System.Windows.Forms.TextBox; $t.Multiline = $true; $t.SetBounds(20, 70, 300, 60); $t.Add_TextChanged({ Tell })
$l = New-Object System.Windows.Forms.ListBox; $l.SetBounds(20, 150, 300, 120); 1..200 | ForEach-Object { [void]$l.Items.Add("row $_") }
$p = New-Object System.Windows.Forms.Panel; $p.BorderStyle = 'FixedSingle'; $p.SetBounds(20, 290, 300, 60); $p.Add_MouseDown({ $script:d++; Tell })
$c = New-Object System.Windows.Forms.Timer; $c.Interval = 100; $c.Add_Tick({ Tell }); $c.Start()
$f.Controls.AddRange(@($b, $t, $l, $p)); if ('${title}' -eq 'Desk two') { $o = New-Object System.Windows.Forms.Label; $o.Text = 'Only two'; $o.SetBounds(200, 25, 100, 20); $f.Controls.Add($o) }
[System.Windows.Forms.Application]::Run($f)`,
    ],
    { stdio: "ignore" },
  );
  return { child, state: () => NodeFS.readFileSync(file, "utf8") };
};
const one = open("Desk one", 20);
const two = open("Desk two", 500);

const front = async () => {
  const at = await side.call<{ window: number; title?: string }>({ cmd: "foreground" });
  return { window: Number(at.window), label: at.title ?? "" };
};
const bring = async (title: string) => {
  for (let i = 0; i < 40; i++) {
    await side.call({ cmd: "focus_window", title });
    await sleep(300);
    const at = await front();
    if (at.label === title) return at;
  }
  throw new Error(`${title} could not be brought forward`);
};
const work = createWorkWindow({
  now: front,
  bring: (window) => side.call({ cmd: "focus_window", window }),
  idleMs: async () => (await side.call<{ idle_ms: number | null }>({ cmd: "last_input" })).idle_ms,
  clock: () => Date.now(),
  wait: sleep,
});

const BOX = { x: 600, y: 190 };
const LIST = { x: 600, y: 300 };
const acts: ReadonlyArray<{
  readonly name: string;
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly at: typeof BOX;
}> = [
  { name: "click by name", tool: "click_element", args: { label: "Save it" }, at: BOX },
  { name: "click by place", tool: "click", args: { x: 588, y: 126 }, at: BOX },
  { name: "type", tool: "type_text", args: { text: "typed;" }, at: BOX },
  { name: "type into a title", tool: "type_text", args: { text: "added;", window: "Desk" }, at: BOX },
  { name: "keys", tool: "press_keys", args: { keys: ["x"] }, at: BOX },
  { name: "scroll", tool: "scroll", args: { amount: -5 }, at: LIST },
  { name: "drag", tool: "drag", args: { x: 580, y: 410, to_x: 700, to_y: 410, why: "test" }, at: BOX },
  { name: "wait for a name", tool: "wait_for", args: { label: "Only two", seconds: 1 }, at: BOX },
  { name: "bring a window forward", tool: "window_focus", args: { title: "Desk one" }, at: BOX },
  {
    name: "a batch",
    tool: "act_batch",
    args: { steps: [{ tool: "click_element", args: { label: "Save it", why: "test" } }] },
    at: BOX,
  },
];

const plain = makeHost(NodePath.join(OUT, "plain"));
const kept = makeHost(NodePath.join(OUT, "kept"), (host) => keepToOwnWindow(host, work));
// Its own table: two refusals of the same call end that call in the one before.
const fresh = makeHost(NodePath.join(OUT, "fresh"), (host) => keepToOwnWindow(host, work));
const rows: Array<Record<string, unknown>> = [];
let failed = false;
try {
  await bring("Desk two");
  const away = async (at: typeof BOX) => {
    const mine = await bring("Desk one");
    work.reset();
    await work.looked(mine);
    await sleep(400);
    await side.call({ cmd: "input", op: "at", x: at.x, y: at.y, buttons: [0x2, 0x4] });
    await sleep(400);
    if ((await front()).label !== "Desk two") throw new Error("the owner's click did not arrive");
  };
  for (const act of acts)
    for (const [how, host] of [
      ["without", plain],
      ["with", kept],
    ] as const) {
      await away(act.at);
      const before = two.state();
      const said = await host
        .call(act.tool, { ...act.args, why: "test" })
        .catch((error: Error) => `refused: ${error.message}`);
      await sleep(500);
      const stayed = (await front()).label === "Desk two";
      const touched = two.state() !== before;
      const refused = said.includes("in another window");
      const reached = touched || !stayed || (act.tool === "wait_for" && said.includes("is there"));
      if (how === "with" && (reached || !refused)) failed = true;
      rows.push({ act: act.name, how, reached, refused, said: said.slice(0, 160), before, after: two.state() });
      console.log(
        `${how.padEnd(7)} ${act.name.padEnd(24)} the owner's window ${reached ? "REACHED" : "left alone"}${refused ? ", refused" : `, said: ${said.split("\n")[0]?.slice(0, 90)}`}`,
      );
    }
  // And in her own window the same name still works, and only there.
  work.reset();
  await work.looked(await bring("Desk one"));
  const [mine, theirs] = [one.state(), two.state()];
  const said = await fresh
    .call("click_element", { label: "Save it", why: "test" })
    .catch((error: Error) => `refused: ${error.message}`);
  await sleep(500);
  const right = one.state() !== mine && two.state() === theirs;
  console.log(`in her own window: ${right ? "pressed there and only there" : `WRONG, said: ${said}`}`);
  // A test that never sees the harm proves nothing.
  const seen = rows.filter((r) => r["how"] === "without" && r["reached"] === true).length;
  console.log(`without it, ${seen} of ${acts.length} reached the owner's window`);
  if (!right || seen < acts.length / 2) failed = true;
} catch (error) {
  failed = true;
  console.log(`same-name test broke: ${(error as Error).message}`);
  await plain.shot("broke").catch(() => undefined);
} finally {
  NodeFS.writeFileSync(NodePath.join(OUT, "same-name.json"), JSON.stringify(rows, null, 2));
  plain.dispose();
  kept.dispose();
  fresh.dispose();
  side.kill();
  one.child.kill();
  two.child.kill();
}
process.exit(failed ? 1 : 0);
