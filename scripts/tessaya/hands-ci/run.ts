// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalConsole:off globalDate:off
// The hands loop on real apps (issue #52). Runs on a Windows desktop (CI: windows-2022) with the same
// tools the assistant has. The PLANNER IS SCRIPTED: no model login exists on a runner, so each task's
// steps are written here, and what is being measured is the tool path (see, act, check, wait, re-plan
// after an error, stop after two identical failures), not a model's planning. Writes results.json.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  changedPixels,
  clutter,
  clipboardText,
  makeHost,
  ps,
  setClipboardText,
  sleep,
  stats,
  type Host,
} from "./host.ts";
import { startClip } from "./record.ts";

process.on("unhandledRejection", (error) =>
  console.log(`unhandled: ${(error as Error).message.split("\n")[0]}`),
);

const OUT = process.env["HANDS_OUT"] ?? NodePath.join(process.cwd(), "hands-out");
const host: Host = makeHost(OUT);
const WORK = NodePath.join(NodeOS.tmpdir(), `hands-${Date.now()}`);
NodeFS.mkdirSync(WORK, { recursive: true });

interface Step {
  readonly kind: "see" | "act" | "check" | "replan";
  readonly text: string;
  readonly ms: number;
}
interface Result {
  id: string;
  goal: string;
  result: "pass" | "fail";
  seconds: number;
  evidence: string;
  cause: string;
  steps: Step[];
  /** Model turns a planner would spend: one per tool call, a batch counting once. */
  turns: number;
  treeBytes: number;
  clicks: number;
  misclicks: number;
}
const BATCH = process.env["HANDS_BATCH"] === "1";

class Task {
  readonly steps: Step[] = [];
  readonly pids: number[] = [];
  /** The apps these tests open; the ones that were not running before are closed after, by name from this list only. */
  static readonly APPS = [
    "notepad",
    "CalculatorApp",
    "Calculator",
    "calc",
    "win32calc",
    "mspaint",
    "SystemSettings",
    "ApplicationFrameHost",
  ];
  before: number[] = [];
  evidence = "";
  turns = 0;
  readonly id: string;
  constructor(id: string) {
    this.id = id;
  }

  private log(kind: Step["kind"], text: string, started: number) {
    this.steps.push({ kind, text: text.slice(0, 240), ms: Date.now() - started });
  }

  /** One tool call, logged as a see (ui_tree, screenshot) or an act. */
  async tool(name: string, args: Record<string, unknown> = {}): Promise<string> {
    const started = Date.now();
    this.turns += 1;
    const kind = name === "ui_tree" || name === "screen_capture" ? "see" : "act";
    const label = `${name} ${JSON.stringify(args).slice(0, 120)}`;
    try {
      const out = await host.call(name, args);
      this.log(kind, `${label} -> ${out.split("\n")[0]?.slice(0, 100) ?? ""}`, started);
      return out;
    } catch (error) {
      this.log(kind, `${label} FAILED ${(error as Error).message.slice(0, 120)}`, started);
      throw error;
    }
  }

  /** A tool call that may fail; the loop goes on with another route. */
  async tryTool(name: string, args: Record<string, unknown> = {}): Promise<string | null> {
    try {
      return await this.tool(name, args);
    } catch {
      return null;
    }
  }

  replan(text: string) {
    this.steps.push({ kind: "replan", text, ms: 0 });
  }

  check(ok: boolean, what: string) {
    this.steps.push({
      kind: "check",
      text: `${ok ? "ok" : "NOT ok"}: ${what}`.slice(0, 240),
      ms: 0,
    });
    if (!ok) throw new Error(what);
    this.evidence = what;
  }

  /** Polls ui_tree until a line matches. */
  async waitTree(re: RegExp, seconds = 10): Promise<string> {
    const until = Date.now() + seconds * 1000;
    let tree = "";
    do {
      tree = await this.tool("ui_tree");
      if (re.test(tree)) return tree;
      await sleep(500);
    } while (Date.now() < until);
    throw new Error(
      `The window never showed ${re}. Last tree: ${tree.split("\n").slice(0, 12).join(" | ")}`,
    );
  }

  async launch(command: string, args: string[] = [], title = ""): Promise<number> {
    const list = args.map((a) => `'${a.replaceAll("'", "''")}'`).join(",");
    const pid = Number(
      await ps(
        `$p = Start-Process -FilePath '${command}' ${list ? `-ArgumentList ${list}` : ""} -PassThru; $p.Id`,
      ),
    );
    this.pids.push(pid);
    this.steps.push({ kind: "act", text: `launch ${command} (pid ${pid})`, ms: 0 });
    await sleep(2500);
    if (title !== "") await this.activate(title);
    return pid;
  }

  async activate(title: string) {
    await ps(`$s = New-Object -ComObject WScript.Shell; [void]$s.AppActivate('${title}')`).catch(
      () => undefined,
    );
    await sleep(500);
  }

  async snapshot() {
    const ids = await ps(
      `@(Get-Process -Name ${Task.APPS.join(",")} -ErrorAction SilentlyContinue | ForEach-Object { $_.Id }) -join ','`,
    ).catch(() => "");
    this.before = ids.split(",").filter(Boolean).map(Number);
  }

  async cleanup() {
    const open = await ps(
      "Get-Process | Where-Object { $_.MainWindowTitle } | ForEach-Object { \"$($_.Name)#$($_.Id)='$($_.MainWindowTitle)'\" }",
    ).catch(() => "");
    console.log(`  windows before cleanup: ${open.replaceAll("\n", " ").slice(0, 300)}`);
    await ps(
      `Get-Process -Name ${Task.APPS.join(",")} -ErrorAction SilentlyContinue | Where-Object { @(${this.before.join(",") || "0"}) -notcontains $_.Id } | Stop-Process -Force -ErrorAction SilentlyContinue; ` +
        `(New-Object -ComObject Shell.Application).Windows() | Where-Object { $_.LocationName -like 'explore*' -or $_.LocationURL -like '*hands-*' } | ForEach-Object { $_.Quit() }`,
    ).catch(() => undefined);
    for (const pid of this.pids)
      await ps(`Stop-Process -Id ${pid} -Force -ErrorAction SilentlyContinue`).catch(
        () => undefined,
      );
    await sleep(500);
  }
}

const results: Result[] = [];
const task = async (id: string, goal: string, body: (t: Task) => Promise<void>) => {
  const t = new Task(id);
  await t.snapshot();
  const clip = startClip(OUT, id);
  await sleep(clip === null ? 0 : 1500);
  const started = Date.now();
  const before = { ...stats };
  let result: Result["result"] = "pass";
  let cause = "";
  try {
    await body(t);
  } catch (error) {
    result = "fail";
    cause = (error as Error).message.replaceAll("\n", " ").slice(0, 400);
    try {
      const dump = await host.call("ui_tree", {});
      NodeFS.writeFileSync(NodePath.join(OUT, `${id}-failure-tree.txt`), dump);
      await host.shot(`${id}-failure`);
    } catch {
      // the dump is a courtesy
    }
  }
  await sleep(clip === null ? 0 : 800);
  await clip?.stop((Date.now() - started) / 1000 + 2);
  await t.cleanup();
  const r: Result = {
    id,
    goal,
    result,
    seconds: Math.round((Date.now() - started) / 100) / 10,
    evidence: t.evidence,
    cause,
    steps: t.steps,
    turns: t.turns,
    treeBytes: stats.treeBytes - before.treeBytes,
    clicks: stats.clicks - before.clicks,
    misclicks: stats.misclicks - before.misclicks,
  };
  results.push(r);
  console.log(
    `${result.toUpperCase()} ${id} (${r.seconds}s) ${result === "pass" ? t.evidence : cause}`,
  );
  NodeFS.writeFileSync(NodePath.join(OUT, "results.json"), JSON.stringify(results, null, 2));
};

const SENTENCE = "The quick brown fox jumps over the lazy dog.";

// 1. Type a sentence in Notepad, Save As to a named file (the dialog appears late), verify the file.
await task(
  "notepad-save-as",
  "Type a sentence in Notepad and Save As to a named file, then read the file back",
  async (t) => {
    const file = NodePath.join(WORK, "fox.txt");
    await t.launch("notepad.exe", [], "Notepad");
    await t.waitTree(/notepad/i);
    if (BATCH) {
      const first = await t.tool("act_batch", {
        steps: [
          { tool: "type_text", args: { text: SENTENCE, why: "the sentence" } },
          { tool: "press_keys", args: { keys: ["ctrl", "s"], why: "save" } },
          { tool: "wait_for", args: { label: "File name", seconds: 10 } },
        ],
      });
      t.check(
        !/FAILED|Stopped/.test(first),
        "the batch typed, saved and the File name box showed up",
      );
      await t.tool("act_batch", {
        steps: [
          { tool: "type_text", args: { text: file, why: "the file name" } },
          { tool: "press_keys", args: { keys: ["enter"], why: "confirm" } },
        ],
      });
    } else {
      await t.tool("type_text", { text: SENTENCE, why: "the sentence" });
      await t.tool("press_keys", { keys: ["ctrl", "s"], why: "save" });
      const waited = await t.tool("wait_for", { label: "File name", seconds: 10 });
      t.check(
        /is there/.test(waited),
        "the Save As dialog showed up (waited for its File name box)",
      );
      await t.tool("type_text", { text: file, why: "the file name" });
      await t.tool("press_keys", { keys: ["enter"], why: "confirm" });
    }
    for (let i = 0; i < 20 && !NodeFS.existsSync(file); i += 1) await sleep(400);
    t.check(
      NodeFS.existsSync(file) && NodeFS.readFileSync(file, "utf8").trim() === SENTENCE,
      `fox.txt holds exactly the sentence (${NodeFS.existsSync(file) ? NodeFS.readFileSync(file, "utf8").trim().slice(0, 60) : "no file"})`,
    );
  },
);

// 2. Open a menu item by name, in two clicks, and see its dialog.
await task(
  "menu-by-name",
  "Open Help > About Notepad by name and confirm the dialog",
  async (t) => {
    await t.launch("notepad.exe", [], "Notepad");
    await t.waitTree(/notepad/i);
    if (BATCH) {
      await t.tool("act_batch", {
        steps: [
          { tool: "click_element", args: { label: "Help", why: "open the menu" } },
          { tool: "click_element", args: { label: "About Notepad", why: "the menu item" } },
        ],
      });
    } else {
      await t.tool("click_element", { label: "Help", why: "open the menu" });
      await t.tool("click_element", { label: "About Notepad", why: "the menu item" });
    }
    const tree = await t.waitTree(/about notepad/i, 8);
    t.check(
      /about notepad/i.test(tree),
      "the About Notepad dialog is the window with the keyboard",
    );
  },
);

// 3. Change a setting and verify it where it is stored.
await task(
  "notepad-word-wrap",
  "Turn on Word Wrap from the Format menu and verify the saved setting",
  async (t) => {
    const key = "HKCU:\\Software\\Microsoft\\Notepad";
    const before = await ps(
      `(Get-ItemProperty -Path '${key}' -Name fWrap -ErrorAction SilentlyContinue).fWrap`,
    );
    const pid = await t.launch("notepad.exe", [], "Notepad");
    await t.waitTree(/notepad/i);
    if (BATCH) {
      await t.tool("act_batch", {
        steps: [
          { tool: "click_element", args: { label: "Format", why: "open the menu" } },
          { tool: "click_element", args: { label: "Word Wrap", why: "the setting" } },
        ],
      });
    } else {
      await t.tool("click_element", { label: "Format", why: "open the menu" });
      const tree = await t.tool("ui_tree");
      t.replan(
        `looked at the menu: ${
          tree
            .split("\n")
            .filter((l) => /word wrap/i.test(l))
            .join(" | ") || "no Word Wrap line"
        }`,
      );
      await t.tool("click_element", { label: "Word Wrap", why: "the setting" });
    }
    await t.tool("press_keys", { keys: ["alt", "f4"], why: "close so it saves its settings" });
    await sleep(1500);
    await ps(`Stop-Process -Id ${pid} -Force -ErrorAction SilentlyContinue`).catch(() => undefined);
    const after = await ps(
      `(Get-ItemProperty -Path '${key}' -Name fWrap -ErrorAction SilentlyContinue).fWrap`,
    );
    t.check(after !== "" && after !== before, `fWrap went from "${before}" to "${after}"`);
  },
);

// 4. Calculator: 12 * 34, read the result.
await task(
  "calculator",
  "Compute 12 x 34 in Calculator by clicking its buttons, and read the result",
  async (t) => {
    await t.launch("calc.exe", [], "Calculator");
    await t.waitTree(/calculator/i, 15);
    if (BATCH) {
      // The planner read the tree first (it names the buttons), then sends the whole sum.
      const tree = await t.tool("ui_tree");
      const pick = (...names: string[]) =>
        names.find((n) => tree.split("\n").some((l) => l.endsWith(`: ${n}`))) ?? names[0]!;
      const labels = [
        pick("One", "1"),
        pick("Two", "2"),
        pick("Multiply by", "Multiply", "×"),
        pick("Three", "3"),
        pick("Four", "4"),
        pick("Equals", "="),
      ];
      await t.tool("act_batch", {
        steps: labels.map((label) => ({
          tool: "click_element",
          args: { label, why: "a calculator button" },
        })),
      });
      const done = await t.tool("ui_tree");
      const shown = done.split("\n").find((l) => /408/.test(l)) ?? "";
      t.check(shown !== "", `the display reads: ${shown || "(nothing with 408)"}`);
      return;
    }
    const names: ReadonlyArray<ReadonlyArray<string>> = [
      ["One", "1"],
      ["Two", "2"],
      ["Multiply by", "Multiply", "×", "*"],
      ["Three", "3"],
      ["Four", "4"],
      ["Equals", "=", "Equal"],
    ];
    for (const candidates of names) {
      let done = false;
      for (const name of candidates) {
        if (
          (await t.tryTool("click_element", { label: name, why: "a calculator button" })) !== null
        ) {
          done = true;
          break;
        }
        t.replan(`no control called "${name}"; trying the next name`);
      }
      if (!done) throw new Error(`no button for ${candidates.join(" / ")}`);
    }
    const tree = await t.tool("ui_tree");
    const read = tree.split("\n").find((l) => /408/.test(l)) ?? "";
    t.check(read !== "", `the display reads: ${read || "(nothing with 408)"}`);
  },
);

// 5. File Explorer: new folder, then rename it; verify on disk.
await task(
  "explorer-folder",
  "Create a folder in File Explorer and rename it, then check the disk",
  async (t) => {
    const dir = NodePath.join(WORK, "explore");
    NodeFS.mkdirSync(dir, { recursive: true });
    await t.launch("explorer.exe", [dir]);
    await t.activate("explore");
    await t.waitTree(/explore/i, 15);
    // The keyboard shortcut needs the file list focused, which a new window does not have; the tree names
    // a "New folder" button, so the loop uses that.
    const tree = await t.tool("ui_tree");
    t.replan(
      `read the tree; it has ${tree.split("\n").find((l) => /new folder/i.test(l)) ?? "no New folder button"}`,
    );
    await t.tool("click_element", { label: "New folder", why: "make the folder" });
    await sleep(1200);
    await t.tool("type_text", { text: "reports", why: "the folder name" });
    await t.tool("press_keys", { keys: ["enter"], why: "name it" });
    await sleep(1000);
    t.check(NodeFS.existsSync(NodePath.join(dir, "reports")), "the folder reports exists on disk");
    await t.tool("click_element", { label: "reports", why: "select the folder to rename" });
    await t.tool("press_keys", { keys: ["f2"], why: "rename the selected folder" });
    await sleep(600);
    await t.tool("type_text", { text: "reports-2026", why: "the new name" });
    await t.tool("press_keys", { keys: ["enter"], why: "rename" });
    await sleep(1000);
    t.check(
      NodeFS.existsSync(NodePath.join(dir, "reports-2026")) &&
        !NodeFS.existsSync(NodePath.join(dir, "reports")),
      "reports became reports-2026 on disk",
    );
  },
);

// 6. Paint: draw a stroke, and check with screenshots that the canvas changed.
await task(
  "paint-draw",
  "Draw a line in Paint and check, from screenshots, that the picture changed",
  async (t) => {
    await t.launch("mspaint.exe", [], "Paint");
    await t.waitTree(/paint/i, 15);
    const before = await host.shot("paint-before");
    await t.tool("drag", { x: 400, y: 380, to_x: 620, to_y: 460, why: "draw a line" });
    await sleep(500);
    const after = await host.shot("paint-after");
    const changed = await changedPixels(before, after);
    t.check(changed > 40, `${changed} sampled pixels changed after the stroke`);
  },
);

// 7. A wrong first try, then re-plan from the tree.
await task(
  "replan-after-wrong-name",
  "Click a menu that does not exist, then re-plan from the tree and open Edit",
  async (t) => {
    await t.launch("notepad.exe", [], "Notepad");
    await t.waitTree(/notepad/i);
    const first = await t.tryTool("click_element", { label: "Modify", why: "guess at the menu" });
    t.check(first === null, "the wrong name was refused rather than clicked");
    const tree = await t.tool("ui_tree");
    const menu =
      tree.split("\n").find((l) => /^\[\d+\] menu item: edit\b/i.test(l)) ??
      tree.split("\n").find((l) => /\bedit\b/i.test(l) && /menu/i.test(l));
    t.replan(`read the tree; the menu is called ${menu ?? "(not found)"}`);
    await t.tool("click_element", { label: "Edit", why: "the real menu" });
    const after = await t.tool("ui_tree");
    t.check(/select all|undo|cut/i.test(after), "the Edit menu opened (its items are listed)");
  },
);

// 8. Stop after two identical failures.
await task(
  "stop-after-two-failures",
  "Refuse a third identical failing action, without clicking anything",
  async (t) => {
    await t.launch("notepad.exe", [], "Notepad");
    await t.waitTree(/notepad/i);
    const outcomes: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      try {
        await t.tool("click_element", { label: "Frobnicate", why: "a control that is not there" });
        outcomes.push("clicked");
      } catch (error) {
        outcomes.push((error as Error).message.startsWith("Stopped") ? "stopped" : "no control");
      }
    }
    t.check(
      outcomes.join(",") === "no control,no control,stopped,stopped",
      `outcomes: ${outcomes.join(", ")}`,
    );
  },
);

// 9. A dialog that appears late: close with unsaved text, wait for it, answer it by name.
await task(
  "late-dialog",
  "Close Notepad with unsaved text, wait for the save question, and answer Don't Save",
  async (t) => {
    const pid = await t.launch("notepad.exe", [], "Notepad");
    await t.waitTree(/notepad/i);
    if (BATCH) {
      const out = await t.tool("act_batch", {
        steps: [
          { tool: "type_text", args: { text: "unsaved words", why: "something to lose" } },
          { tool: "press_keys", args: { keys: ["alt", "f4"], why: "close it" } },
          { tool: "wait_for", args: { label: "Don't Save", seconds: 10 } },
          { tool: "click_element", args: { label: "Don't Save", why: "discard" } },
        ],
      });
      t.check(
        !/FAILED|Stopped/.test(out),
        "the batch found the save question by name and answered it",
      );
    } else {
      await t.tool("type_text", { text: "unsaved words", why: "something to lose" });
      await t.tool("press_keys", { keys: ["alt", "f4"], why: "close it" });
      const waited = await t.tool("wait_for", { label: "Don't Save", seconds: 10 });
      t.check(
        /is there/.test(waited),
        "the save question appeared and was found by its button's name",
      );
      await t.tool("click_element", { label: "Don't Save", why: "discard" });
    }
    await sleep(1500);
    const alive = await ps(
      `if (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) { 'yes' } else { 'no' }`,
    );
    t.check(alive === "no", "Notepad exited after the answer");
  },
);

// 10. Read back: copy the text out of the app and compare.
await task(
  "clipboard-readback",
  "Type text, then at once select all and copy in Notepad, and read the clipboard back",
  async (t) => {
    await t.launch("notepad.exe", [], "Notepad");
    await t.waitTree(/notepad/i);
    // His clipboard holds something else first; typing borrows it and puts it back later. A copy made
    // straight after typing, with nothing in between, must win over that put-back.
    await setClipboardText("SENTINEL");
    await t.tool("type_text", { text: "alpha beta gamma", why: "the text" });
    await t.tool("press_keys", { keys: ["ctrl", "a"], why: "select all" });
    const copied = Date.now();
    await t.tool("press_keys", { keys: ["ctrl", "c"], why: "copy" });
    // On the runner Notepad leaves the clipboard empty for about five seconds after a copy, so the loop
    // reads it back until the text is there (and says how long that took) instead of trusting the keystroke.
    let clip = "";
    for (let i = 0; i < 30 && clip !== "alpha beta gamma"; i += 1) {
      await sleep(400);
      clip = await clipboardText();
    }
    t.check(
      clip === "alpha beta gamma",
      `the clipboard held "${clip}" ${Math.round((Date.now() - copied) / 100) / 10}s after a copy made straight after typing`,
    );
  },
);

// 11. See: the tree names the control that has the keyboard.
await task(
  "tree-shows-focus",
  "Read the window's controls and find the one with the keyboard",
  async (t) => {
    await t.launch("notepad.exe", [], "Notepad");
    await t.waitTree(/notepad/i);
    const typed = await t.tool("type_text", { text: "hello", why: "the readback" });
    t.check(
      /^Now: .*hello/m.test(typed),
      `the typing said what changed: ${typed.split("\n").at(-1)}`,
    );
    const tree = await t.tool("ui_tree");
    const focused = tree.split("\n").find((l) => /\(focused\)/.test(l)) ?? "";
    t.check(focused !== "", `focused line: ${focused || "(none)"}`);
    t.check(/= ".*hello/.test(focused), "the focused box shows what was typed");
  },
);

// 12. Settings: open a page and read a value from it.
await task(
  "settings-read",
  "Open Settings > About and read the Windows edition name from the page",
  async (t) => {
    await ps("Start-Process 'ms-settings:about'");
    t.steps.push({ kind: "act", text: "start ms-settings:about", ms: 0 });
    await sleep(4000);
    const tree = await t.waitTree(/windows|edition|device/i, 20);
    const line =
      tree
        .split("\n")
        .find((l) => /windows (server|10|11)/i.test(l) && !/specification/i.test(l)) ?? "";
    t.check(line !== "", `read from the page: ${line || tree.split("\n").slice(0, 3).join(" | ")}`);
  },
);

// 13. A big window: the tree call's cost on a folder of 400 files (where one cached read matters most).
await task(
  "big-tree",
  "Read the controls of a File Explorer window holding 400 files, three times",
  async (t) => {
    const dir = NodePath.join(WORK, "many");
    NodeFS.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 400; i += 1) NodeFS.writeFileSync(NodePath.join(dir, `file-${i}.txt`), "x");
    await t.launch("explorer.exe", [dir]);
    await t.activate("many");
    await t.waitTree(/many/i, 15);
    let lines = 0;
    let tree = "";
    for (let i = 0; i < 3; i += 1) lines = (tree = await t.tool("ui_tree")).split("\n").length;
    t.check(lines > 20, `the tree listed ${lines} lines`);
    t.check(
      /showing 120 of \d+ controls/.test(tree),
      `the cut is said: ${tree.split("\n").at(-1)}`,
    );
    const found = await t.tool("ui_tree", { find: "file-350" });
    const line = found.split("\n").find((l) => /file-350/.test(l)) ?? "";
    t.check(line !== "", `find gets the file: ${line || "(no line)"}`);
    const id = Number(/^\[(\d+)\]/.exec(line)?.[1] ?? 0);
    const picked = await t.tool("click_element", { id, why: "the found file" });
    t.check(/file-350/.test(picked), `clicked by its number: ${picked.split("\n")[0]}`);
  },
);

// 14. A banner covers the menu bar (a cookie banner, a pop-up): the click on the covered menu lands on the banner.
// The planner reacts only to what the tools tell it: an error, or an effect of suspected_noop. Otherwise it finds out at the next step.
await task(
  "covered-control",
  "Turn on Word Wrap while a banner covers Notepad's menu bar, dismissing the banner first",
  async (t) => {
    const key = "HKCU:\\Software\\Microsoft\\Notepad";
    const before = await ps(
      `(Get-ItemProperty -Path '${key}' -Name fWrap -ErrorAction SilentlyContinue).fWrap`,
    );
    const pid = await t.launch("notepad.exe", [], "Notepad");
    await t.waitTree(/notepad/i);
    const rect = (
      await ps(
        `Add-Type 'using System;using System.Runtime.InteropServices;public struct R{public int L,T,Rt,B;} public class W2{[DllImport("user32.dll")]public static extern bool GetWindowRect(IntPtr h,out R r);}'; ` +
          `$p = Get-Process -Id ${pid}; $r = New-Object R; [void][W2]::GetWindowRect($p.MainWindowHandle,[ref]$r); "$($r.L),$($r.T),$($r.Rt),$($r.B)"`,
      )
    )
      .split(",")
      .map(Number);
    const [left, top] = [rect[0]!, rect[1]!];
    const [bx, by, bw, bh] = [left + 10, top + 28, 520, 80];
    const script = NodePath.join(WORK, "cover.ps1");
    NodeFS.writeFileSync(
      script,
      `Add-Type -AssemblyName System.Windows.Forms
Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing @"
public class Cover : System.Windows.Forms.Form {
  protected override bool ShowWithoutActivation { get { return true; } }
  protected override System.Windows.Forms.CreateParams CreateParams { get { var p = base.CreateParams; p.ExStyle |= 0x08000000 | 0x8; return p; } }
}
"@
$f = New-Object Cover
$f.Text = 'cookie-banner'; $f.FormBorderStyle = 'None'; $f.StartPosition = 'Manual'; $f.Location = New-Object System.Drawing.Point(${bx}, ${by}); $f.Size = New-Object System.Drawing.Size(${bw}, ${bh}); $f.TopMost = $true
$b = New-Object System.Windows.Forms.Button; $b.Text = 'Dismiss cookie banner'; $b.Dock = 'Fill'; $b.Add_Click({ $f.Close() })
$f.Controls.Add($b)
[System.Windows.Forms.Application]::Run($f)
`,
    );
    await t.launch("powershell.exe", [
      "-NoProfile",
      "-WindowStyle",
      "Hidden",
      "-STA",
      "-File",
      script,
    ]);
    // The banner's script takes a while to compile; wait for its window, then give the keyboard back to Notepad.
    for (let i = 0; i < 40; i += 1) {
      const shown = await ps(
        "@(Get-Process | Where-Object { $_.MainWindowTitle -eq 'cookie-banner' }).Count",
      ).catch(() => "0");
      if (shown !== "0") break;
      await sleep(500);
    }
    await sleep(500);
    // AppActivate loses to the banner; a real click in the text area (below the banner) gives Notepad the keyboard.
    await host.call("click", { x: left + 200, y: top + 250, why: "focus Notepad" });
    await sleep(500);
    const dismiss = async () => {
      await t.tool("screen_capture");
      t.replan("the screenshot shows a banner over the menu bar; dismissing it");
      await t.tool("click", { x: bx + bw / 2, y: by + bh / 2, why: "dismiss the banner" });
      await sleep(500);
      await t.activate("Notepad");
    };
    let blocked = false;
    const first = await t.tryTool("click_element", { label: "Format", why: "open the menu" });
    blocked = first === null || /suspected_noop/.test(first);
    if (!blocked) {
      // Nothing told it otherwise, so it goes on and finds out here.
      blocked =
        (await t.tryTool("click_element", { label: "Word Wrap", why: "the setting" })) === null;
    }
    if (blocked) {
      await dismiss();
      await t.tool("click_element", { label: "Format", why: "open the menu" });
      await t.tool("click_element", { label: "Word Wrap", why: "the setting" });
    }
    await t.tool("press_keys", { keys: ["alt", "f4"], why: "close so it saves its settings" });
    await sleep(1500);
    await ps(`Stop-Process -Id ${pid} -Force -ErrorAction SilentlyContinue`).catch(() => undefined);
    const after = await ps(
      `(Get-ItemProperty -Path '${key}' -Name fWrap -ErrorAction SilentlyContinue).fWrap`,
    );
    t.check(after !== before, `fWrap went from "${before}" to "${after}"`);
  },
);

host.dispose();
const passed = results.filter((r) => r.result === "pass").length;
console.log(`hands-loop: ${passed}/${results.length} passed`);
if (clutter.shown > 0)
  console.log(`thrown in: ${clutter.shown}, of which not on the target: ${clutter.stayed}`);
if (passed < results.length) process.exitCode = 1;
