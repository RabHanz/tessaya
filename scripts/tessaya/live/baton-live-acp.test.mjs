// node --test scripts/tessaya/live/baton-live-acp.test.mjs
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

import { herdrBin } from "./pane-prompt.mjs";

import { LIVE_EFFORT_CHOICES } from "../../../packages/tessaya-shared/src/liveModel.ts";
import {
  effortConfigOption,
  LIVE_MODELS,
  LIVE_EFFORTS,
  isAdoptRequest,
  isAnswerInTerminal,
  notSentNote,
  isAppContinuation,
  lowerOomScore,
  paneFromAgentList,
  sessionOfLiveThread,
  BRIDGE_OOM_SCORE_ADJ,
  promptText,
  splitAttachments,
  safeInboxName,
  readableInboxName,
  answerKeys,
  answerFrom,
  isCardAnswer,
  isRefAnswer,
  enqueue,
  readQueue,
  drainSession,
  holdQueue,
  isResumeRequest,
  releaseQueue,
  resumeFailedNote,
  resumeSession,
  resumingNote,
  sendToStopped,
  appendInbound,
  serverWaiting,
  deliveredNote,
  lostNote,
  queuedNote,
  keptEntry,
  liveQueueDir,
  takeDrainLock,
  UNSURE_NOTE,
  maybeNote,
  run,
  sendFailure,
  sessionsDirs,
  LIVE_COMMANDS,
  forTerminal,
  unknownCommand,
} from "./baton-live-acp.mjs";
import {
  parsePanePrompt,
  parseReviewScreen,
  parseWaitingScreen,
  screenTail,
} from "./pane-prompt.mjs";

const AGENT = NodePath.join(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "baton-live-acp.mjs",
);

/** A permission card's question without the ref that ties it to its prompt. */
const plain = (question) => question.replace(/ \(ref [0-9a-f]{6}\)$/, "");

const fixture = (name) =>
  NodeFS.readFileSync(
    NodePath.join(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "__fixtures__", name),
    "utf8",
  );

NodeTest.test("herdrBin is BATON_HERDR_BIN or ~/.local/bin/herdr, never PATH", () => {
  NodeAssert.equal(herdrBin({ BATON_HERDR_BIN: "/opt/herdr" }), "/opt/herdr");
  NodeAssert.equal(
    herdrBin({ PATH: "/usr/bin" }),
    NodePath.join(NodeOS.homedir(), ".local", "bin", "herdr"),
  );
});

NodeTest.test("a permission dialog on the screen is read with its options (D88)", () => {
  const prompt = parsePanePrompt(fixture("pane-permission.txt"));
  NodeAssert.equal(
    plain(prompt.question),
    "Claude wants to run `echo PERM-TEST` (Print a test string). Allow?",
  );
  NodeAssert.match(prompt.details, /echo PERM-TEST\n[^]*Do you want to proceed\?$/);
  NodeAssert.deepEqual(
    prompt.options.map((o) => o.label),
    ["Allow", "Deny"],
  );
  NodeAssert.deepEqual(answerKeys(prompt, "Deny"), { keys: ["down", "enter"], text: null });
  NodeAssert.deepEqual(answerKeys(prompt, "1"), { keys: ["enter"], text: null });
  NodeAssert.equal(answerKeys(prompt, "maybe"), null, "no free text where none is offered");
});

NodeTest.test("a ticking line in a permission dialog does not change its card", () => {
  for (const [name, from, to] of [
    ["pane-permission-countdown.txt", "in 1:58,", "in 1:48,"],
    ["pane-permission-tokens.txt", "(12s · ↓ 3.4k tokens) · 40%", "(13s · ↓ 3.5k tokens) · 41%"],
  ]) {
    const first = fixture(name);
    const redraw = first.replace(from, to);
    NodeAssert.notEqual(redraw, first, name);
    for (const parse of [parsePanePrompt, parseWaitingScreen]) {
      const [a, b] = [parse(first), parse(redraw)];
      NodeAssert.equal(a.key, b.key, name);
      NodeAssert.equal(a.question, b.question, "the same ref, so an answer still fits");
      NodeAssert.ok(isCardAnswer(`${a.question}\nAllow`, b));
    }
  }
});

NodeTest.test("an AskUserQuestion is read with its header, descriptions and free-text slot", () => {
  const prompt = parsePanePrompt(fixture("pane-question.txt"));
  NodeAssert.equal(prompt.header, "Colour");
  NodeAssert.equal(plain(prompt.question), "Which colour do you prefer?");
  NodeAssert.deepEqual(
    prompt.options.map((o) => [o.label, o.description]),
    [
      ["Red", "The colour red"],
      ["Green", "The colour green"],
      ["Blue", "The colour blue"],
    ],
  );
  NodeAssert.equal(prompt.customIndex, 3);
  NodeAssert.deepEqual(answerKeys(prompt, "green"), { keys: ["down", "enter"], text: null });
  NodeAssert.deepEqual(answerKeys(prompt, "Purple"), {
    keys: ["down", "down", "down"],
    text: "Purple",
  });
  NodeAssert.equal(answerFrom(`Colour. ${prompt.question}\nBlue`, prompt), "Blue");
  NodeAssert.equal(answerFrom("Blue", prompt), "Blue");
});

NodeTest.test("a dialog whose question sits in a dashed box is read with its options", () => {
  const prompt = parsePanePrompt(fixture("pane-boxed.txt"));
  NodeAssert.equal(
    plain(prompt.question),
    '"Campaign notes" was made by someone else. Let Claude read it?',
  );
  NodeAssert.match(prompt.context, /created outside your organization/);
  NodeAssert.match(
    prompt.context,
    /artifact\/AAAAAAAAAAABBBBBBBBBBB /,
    "the wrapped link is whole",
  );
  NodeAssert.deepEqual(
    prompt.options.map((o) => o.label),
    ["Yes", "No"],
  );
  NodeAssert.deepEqual(answerKeys(prompt, "No"), { keys: ["down", "enter"], text: null });
});

NodeTest.test(
  "a held message with no footer and a wrapped option is read with both options",
  () => {
    const prompt = parsePanePrompt(fixture("pane-held-message.txt"));
    NodeAssert.equal(plain(prompt.question), "Held message from another session");
    NodeAssert.match(prompt.context, /permission mode class/);
    NodeAssert.deepEqual(
      prompt.options.map((o) => o.label),
      ["Deny — drop it and tell the sender it was declined", "Deliver this message to Claude"],
    );
    NodeAssert.deepEqual(answerKeys(prompt, "Deliver this message to Claude"), {
      keys: ["down", "enter"],
      text: null,
    });
  },
);

NodeTest.test(
  "a card's answer is pressed on its dialog and never typed, whatever the session's status says",
  async () => {
    // Typed into Claude Code's held-message dialog, any letter moves to Deny and Enter confirms it.
    const dir = NodeFS.mkdtempSync(
      NodePath.join(process.env.TMPDIR ?? NodeOS.tmpdir(), "baton-live-acp-"),
    );
    const sessions = NodePath.join(dir, "sessions");
    const cwd = NodePath.join(dir, "work");
    NodeFS.mkdirSync(sessions);
    NodeFS.mkdirSync(cwd);
    const log = NodePath.join(dir, "herdr.log");
    const screen = NodePath.join(dir, "screen.txt");
    const herdr = NodePath.join(dir, "herdr");
    NodeFS.writeFileSync(
      herdr,
      `#!/bin/sh\nprintf '%s\\n' "$*" >> ${log}\ncase "$*" in *" read "*) cat ${screen};; esac\n`,
      { mode: 0o755 },
    );
    const sid = "11111111-2222-4333-8444-666666666666";
    NodeFS.writeFileSync(
      NodePath.join(sessions, `${process.pid}.json`),
      JSON.stringify({
        pid: process.pid,
        sessionId: sid,
        cwd,
        kind: "interactive",
        status: "busy",
      }),
    );
    const child = NodeChildProcess.spawn(process.execPath, [AGENT], {
      env: {
        ...process.env,
        BATON_CLAUDE_SESSIONS_DIR: sessions,
        BATON_HERDR_BIN: herdr,
        BATON_TEST_HERDR_PANE: "p1",
        T3CODE_THREAD_ID: "",
        BATON_LIVE_POLL_MS: "50",
        BATON_LIVE_PROMPT_CLEAR_TRIES: "1",
        BATON_LIVE_QUEUE_DIR: NodePath.join(dir, "queue"),
      },
      stdio: ["pipe", "pipe", "inherit"],
    });
    const replies = new Map();
    NodeReadline.createInterface({ input: child.stdout }).on("line", (line) => {
      const message = JSON.parse(line);
      if (message.id !== undefined) replies.get(message.id)?.(message);
    });
    const call = (id, method, params) =>
      new Promise((resolve) => {
        replies.set(id, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });
    // What T3 sends back for a card: the card's question (context, then the prompt's question), a line break, the choice.
    const answer = (shown, choice) =>
      call(Math.random(), "session/prompt", {
        sessionId: sid,
        prompt: [
          {
            type: "text",
            text: `${[shown.context, shown.question].filter((p) => p !== "").join(". ")}\n${choice}`,
          },
        ],
      });
    const typed = () =>
      NodeFS.readFileSync(log, "utf8")
        .split("\n")
        .filter((l) => / (prompt|send-keys|send-text) /.test(l));
    try {
      await call(1, "initialize", { protocolVersion: 2 });
      await call(2, "session/resume", { sessionId: sid, cwd, mcpServers: [] });
      const held = fixture("pane-held-message.txt");
      const shown = parsePanePrompt(held);

      // Its dialog has gone: nothing is pressed, and the answer is not typed as a message.
      NodeFS.writeFileSync(screen, "❯ \n───────\n  ⏵⏵ bypass permissions on");
      await answer(shown, "Deliver this message to Claude");
      NodeAssert.deepEqual(typed(), []);

      // Its dialog is up: option 2 is one down and Enter, for every kind of dialog; free text goes in its slot.
      for (const [name, choice, keys] of [
        ["pane-held-message.txt", "Deliver this message to Claude", ["down"]],
        ["pane-permission.txt", "Deny", ["down"]],
        ["pane-trust.txt", "Yes, I trust this folder", ["down"]],
        ["pane-question.txt", "Green", ["down"]],
        ["pane-question.txt", "Purple", ["down down down", "pane send-text p1 Purple"]],
      ]) {
        NodeFS.writeFileSync(screen, fixture(name));
        NodeFS.writeFileSync(log, "");
        await answer(parsePanePrompt(fixture(name)), choice);
        NodeAssert.deepEqual(
          typed(),
          [...keys, "enter"].map((k) => (k.startsWith("pane ") ? k : `agent send-keys p1 ${k}`)),
          `${name}: ${choice}`,
        );
      }
    } finally {
      child.kill();
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "a question he dismissed holds nothing back: once the pane is back at its input box his message goes (M-113)",
  async () => {
    const dir = NodeFS.mkdtempSync(
      NodePath.join(process.env.TMPDIR ?? NodeOS.tmpdir(), "baton-live-acp-"),
    );
    const sessions = NodePath.join(dir, "sessions");
    const cwd = NodePath.join(dir, "work");
    NodeFS.mkdirSync(sessions);
    NodeFS.mkdirSync(cwd);
    const log = NodePath.join(dir, "herdr.log");
    const screen = NodePath.join(dir, "screen.txt");
    const herdr = NodePath.join(dir, "herdr");
    NodeFS.writeFileSync(
      herdr,
      `#!/bin/sh\nprintf '%s\\n' "$*" >> ${log}\ncase "$*" in *" read "*) cat ${screen};; esac\n`,
      { mode: 0o755 },
    );
    const sid = "11111111-2222-4333-8444-777777777777";
    // Claude Code's own status still says waiting: it lags the pane
    NodeFS.writeFileSync(
      NodePath.join(sessions, `${process.pid}.json`),
      JSON.stringify({
        pid: process.pid,
        sessionId: sid,
        cwd,
        kind: "interactive",
        status: "waiting",
      }),
    );
    const child = NodeChildProcess.spawn(process.execPath, [AGENT], {
      env: {
        ...process.env,
        BATON_CLAUDE_SESSIONS_DIR: sessions,
        BATON_HERDR_BIN: herdr,
        BATON_TEST_HERDR_PANE: "p1",
        T3CODE_THREAD_ID: "",
        BATON_LIVE_POLL_MS: "50",
        BATON_LIVE_PROMPT_CLEAR_TRIES: "1",
        BATON_LIVE_QUEUE_DIR: NodePath.join(dir, "queue"),
      },
      stdio: ["pipe", "pipe", "inherit"],
    });
    const replies = new Map();
    const said = [];
    NodeReadline.createInterface({ input: child.stdout }).on("line", (line) => {
      const message = JSON.parse(line);
      if (message.id !== undefined) replies.get(message.id)?.(message);
      const text = message.params?.update?.content?.text;
      if (typeof text === "string") said.push(text);
    });
    const call = (id, method, params) =>
      new Promise((resolve) => {
        replies.set(id, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });
    const send = (id, text) =>
      call(id, "session/prompt", { sessionId: sid, prompt: [{ type: "text", text }] });
    try {
      await call(1, "initialize", { protocolVersion: 2 });
      await call(2, "session/resume", { sessionId: sid, cwd, mcpServers: [] });
      // The question still up: his message waits behind it.
      NodeFS.writeFileSync(screen, fixture("pane-question.txt"));
      await send(3, "first");
      NodeAssert.ok(said.some((t) => /A question is waiting/.test(t)));
      // He dismissed the card and its Esc closed the question: the next message is typed, with the held one first.
      NodeFS.writeFileSync(screen, "● Done.\n\n──────────\n❯ \n──────────\n  ? for shortcuts");
      said.length = 0;
      await send(4, "second");
      NodeAssert.ok(!said.some((t) => /A question is waiting/.test(t)), said.join(" | "));
    } finally {
      child.kill();
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test("unnumbered options are read too, and a plain screen has no prompt", () => {
  const trust = parsePanePrompt(fixture("pane-trust.txt"));
  NodeAssert.deepEqual(
    trust.options.map((o) => o.label),
    ["No, exit", "Yes, I trust this folder"],
  );
  NodeAssert.deepEqual(answerKeys(trust, "Yes, I trust this folder"), {
    keys: ["down", "enter"],
    text: null,
  });
  NodeAssert.equal(parsePanePrompt("❯ hello\n───────\n  ⏵⏵ bypass permissions on"), null);
});

NodeTest.test(
  "a screen with no reader offers its own key hints, and Enter and Esc without them",
  () => {
    const draft = parsePanePrompt(fixture("pane-feedback-draft.txt"));
    NodeAssert.equal(plain(draft.question), "You have 1 unsent feedback draft");
    NodeAssert.deepEqual(
      draft.options.map((o) => [o.label, o.description]),
      [
        ["Review & send (Enter)", "This may approve or confirm."],
        ["Discard and exit (Esc)", "Warning: this may end the session."],
      ],
    );
    NodeAssert.deepEqual(answerKeys(draft, "Discard and exit (Esc)"), {
      keys: ["esc"],
      text: null,
    });
    NodeAssert.ok(isCardAnswer(`${draft.question}\nReview & send (Enter)`, draft));

    const unknown = parseWaitingScreen("Something new happened\n\nPress on");
    NodeAssert.equal(parsePanePrompt("Something new happened\n\nPress on"), null);
    NodeAssert.match(unknown.question, /didn't recognise/);
    NodeAssert.deepEqual(
      unknown.options.map((o) => [o.label, o.keys]),
      [
        ["Enter", ["enter"]],
        ["Esc", ["esc"]],
      ],
    );
    NodeAssert.equal(
      parseWaitingScreen("● Done.\n\n──────────\n❯ \n──────────\n  ? for shortcuts"),
      null,
    );
  },
);

NodeTest.test(
  "a dialog the readers miss never gets Enter, which would take its highlighted Yes",
  () => {
    const rule = "─".repeat(60);
    const screens = {
      wrapped: [
        rule,
        " Do you want to proceed with",
        " this command?",
        "   1. Yes",
        "   2. No",
        "",
      ],
      scrolled: [
        "   2. Yes, and don't ask again",
        " ❯ 3. No",
        "",
        " Enter to confirm · Esc to cancel",
      ],
    };
    for (const [name, lines] of Object.entries(screens))
      NodeAssert.deepEqual(
        parseWaitingScreen(lines.join("\n")).options.map((o) => o.keys),
        [["esc"]],
        name,
      );
    // A timer ticking on screen does not make a new card.
    const at = (s) =>
      parseWaitingScreen(`Working on it\n✻ Baking… (${s}s · 1.2k tokens)\nPress on`).key;
    NodeAssert.equal(at(3), at(4));
  },
);

NodeTest.test("only the user's words reach Claude, never T3's instruction wrappers", () => {
  const first =
    "<t3_code_instructions>\nbe nice\n</t3_code_instructions>\n\n<user_request>\nsay ALPHA\n</user_request>";
  NodeAssert.equal(
    promptText([
      { type: "text", text: first },
      { type: "text", text: "<runtime_info>T3</runtime_info>" },
    ]),
    "say ALPHA",
  );
  NodeAssert.equal(
    promptText([
      { type: "text", text: "plain" },
      { type: "image", data: "x" },
    ]),
    "plain",
  );
});

NodeTest.test("a context handoff T3 prepends never reaches the live session", () => {
  const text =
    "Context handoff (manual_context):\nProvider context handoff. Thread: baton-live:x.\n\nUser message:\nsay ALPHA";
  NodeAssert.equal(promptText([{ type: "text", text }]), "say ALPHA");
  const wrapped = `<t3_code_instructions>\nx\n</t3_code_instructions>\n\n<user_request>\n${text}\n</user_request>`;
  NodeAssert.equal(promptText([{ type: "text", text: wrapped }]), "say ALPHA");
  NodeAssert.equal(isAppContinuation(" Continue where you left off. "), true);
  NodeAssert.equal(isAppContinuation("continue the refactor"), false);
});

NodeTest.test("a plain-terminal session is only moved into Herdr when asked", () => {
  NodeAssert.equal(isAdoptRequest("bring into Herdr"), true);
  NodeAssert.equal(isAdoptRequest(" Bring it into herdr. "), true);
  NodeAssert.equal(isAdoptRequest("please fix the build"), false);
  NodeAssert.equal(isAdoptRequest("It waits in its terminal.\nBring it into Herdr"), true);
  NodeAssert.equal(
    isAnswerInTerminal("Waiting in its terminal:\nProceed?\nI'll answer it in the terminal"),
    true,
  );
  NodeAssert.equal(isAnswerInTerminal("yes"), false);
  NodeAssert.equal(screenTail("a\n\n  \nb  \nc", 2), "b\nc");
  const note = notSentNote({ remoteControl: true, status: "idle" });
  NodeAssert.match(note, /^Not sent\./);
  NodeAssert.match(note, /Remote Control/);
  NodeAssert.match(note, /bring into Herdr/);
});

NodeTest.test("attachment notes become paths", () => {
  const out = splitAttachments(
    'look\n\n[Attached image "a b.png" is saved at: /t3/attachments/x.png]\n\n[Attached file "n.pdf" is saved at: /t3/n.pdf (text extracted to: /t3/n.txt)]',
  );
  NodeAssert.deepEqual(out, { text: "look", paths: ["/t3/attachments/x.png", "/t3/n.pdf"] });
  NodeAssert.equal(safeInboxName("../../etc/pa ss", "S"), "S-pa-ss");
});

NodeTest.test(
  "a prompt is typed into a busy session's pane and the turn ends once it is delivered",
  async () => {
    const dir = NodeFS.mkdtempSync(
      NodePath.join(process.env.TMPDIR ?? NodeOS.tmpdir(), "baton-live-acp-"),
    );
    const sessions = NodePath.join(dir, "sessions");
    const cwd = NodePath.join(dir, "work");
    NodeFS.mkdirSync(sessions);
    NodeFS.mkdirSync(cwd);
    const log = NodePath.join(dir, "herdr.log");
    const herdr = NodePath.join(dir, "herdr");
    NodeFS.writeFileSync(herdr, `#!/bin/sh\nprintf '%s\\n' "$*" >> ${log}\n`, { mode: 0o755 });
    const sid = "11111111-2222-4333-8444-555555555555";
    const descriptor = (status) =>
      NodeFS.writeFileSync(
        NodePath.join(sessions, `${process.pid}.json`),
        JSON.stringify({ pid: process.pid, sessionId: sid, cwd, kind: "interactive", status }),
      );
    descriptor("idle");
    const attachment = NodePath.join(dir, "shot.png");
    NodeFS.writeFileSync(attachment, "png-bytes");

    const child = NodeChildProcess.spawn(process.execPath, [AGENT], {
      env: {
        ...process.env,
        BATON_CLAUDE_SESSIONS_DIR: sessions,
        BATON_HERDR_BIN: herdr,
        BATON_TEST_HERDR_PANE: "fab-x~p1",
        T3CODE_THREAD_ID: "",
        BATON_LIVE_ATTACHMENT_ENTER_MS: "10",
        BATON_LIVE_POLL_MS: "50",
        BATON_LIVE_QUEUE_DIR: NodePath.join(dir, "queue"),
      },
      stdio: ["pipe", "pipe", "inherit"],
    });
    const replies = new Map();
    NodeReadline.createInterface({ input: child.stdout }).on("line", (line) => {
      const message = JSON.parse(line);
      if (message.id !== undefined) replies.get(message.id)?.(message);
    });
    const call = (id, method, params) =>
      new Promise((resolve) => {
        replies.set(id, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });

    try {
      const init = await call(1, "initialize", { protocolVersion: 2 });
      NodeAssert.equal(init.result.protocolVersion, 1);
      NodeAssert.deepEqual(init.result.agentCapabilities.sessionCapabilities, { resume: {} });
      const opened = (await call(2, "session/new", { cwd, mcpServers: [] })).result;
      NodeAssert.match(opened.sessionId, /^baton-unbound/);
      // T3's composer shows these words as they are: what is in the terminal, never the slug "live" or a sentence.
      NodeAssert.deepEqual(
        opened.models.availableModels.map((m) => [m.modelId, m.name]),
        [["live", "Claude Code"]],
      );
      for (const option of opened.configOptions[0].options)
        NodeAssert.ok(option.name.length <= 8, option.name);
      NodeAssert.deepEqual(
        (await call(3, "session/resume", { sessionId: sid, cwd, mcpServers: [] })).result,
        { models: LIVE_MODELS, configOptions: [effortConfigOption()] },
      );

      // Busy the whole time: the send must not wait for idle, or T3 queues the next message.
      descriptor("busy");
      const turn = await call(4, "session/prompt", {
        sessionId: sid,
        prompt: [
          {
            type: "text",
            text: `say ALPHA\n\n[Attached image "shot.png" is saved at: ${attachment}]`,
          },
        ],
      });
      NodeAssert.equal(turn.result.stopReason, "end_turn");
      // Stop still reaches the pane after the send has ended.
      NodeAssert.equal((await call(6, "session/cancel", { sessionId: sid })).result ?? null, null);

      const calls = NodeFS.readFileSync(log, "utf8");
      NodeAssert.match(
        calls,
        /^--session fab-x agent prompt p1 say ALPHA\nHe attached image shot-[0-9a-f]{4}\.png:\n@.*\/work\/\.baton\/inbox\/\d{4}-\d\d-\d\d\/shot-[0-9a-f]{4}\.png\n--session fab-x agent send-keys p1 enter\n--session fab-x agent send-keys p1 esc\n$/s,
      );
      const day = NodeFS.readdirSync(NodePath.join(cwd, ".baton", "inbox"))[0];
      const inbox = NodeFS.readdirSync(NodePath.join(cwd, ".baton", "inbox", day));
      NodeAssert.equal(
        NodeFS.readFileSync(NodePath.join(cwd, ".baton", "inbox", day, inbox[0]), "utf8"),
        "png-bytes",
      );
      // The inbox never shows as a changed file in the project.
      NodeAssert.equal(
        NodeFS.readFileSync(NodePath.join(cwd, ".baton", ".gitignore"), "utf8"),
        "*\n",
      );

      const unbound = await call(5, "session/prompt", { sessionId: "baton-unbound-1", prompt: [] });
      NodeAssert.equal(unbound.result.stopReason, "end_turn");
      // An image-only message to an unbound thread is kept with its picture, not as empty text.
      const other = NodePath.join(dir, "other");
      NodeFS.mkdirSync(other);
      const lone = (await call(7, "session/new", { cwd: other, mcpServers: [] })).result.sessionId;
      await call(8, "session/prompt", {
        sessionId: lone,
        prompt: [
          { type: "image", mimeType: "image/png", data: Buffer.from("png").toString("base64") },
        ],
      });
      const kept = NodeFS.readFileSync(NodePath.join(dir, "queue", "inbound.ndjson"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .find((entry) => entry.sessionId === lone);
      NodeAssert.equal(kept.unbound, true);
      NodeAssert.match(kept.text, /^He attached image image-.*\n@.*\/other\/\.baton\/inbox\//);
      // A lost binding with exactly one running session in the folder is held and offers Reattach, never sent there.
      const near = (await call(9, "session/new", { cwd, mcpServers: [] })).result.sessionId;
      await call(10, "session/prompt", {
        sessionId: near,
        prompt: [{ type: "text", text: "say BETA" }],
      });
      NodeAssert.doesNotMatch(NodeFS.readFileSync(log, "utf8"), /BETA/);
      NodeAssert.match(
        NodeFS.readFileSync(NodePath.join(dir, "queue", "inbound.ndjson"), "utf8"),
        new RegExp(`"sessionId":"${near}".*"text":"say BETA"`),
      );

      // An effort picked on another client: typed into an idle session with nothing waiting, once per value.
      const effort = async (id, value, sessionId = sid) =>
        (await call(id, "session/set_config_option", { sessionId, configId: "effort", value }))
          .result;
      const typedEffort = () => NodeFS.readFileSync(log, "utf8").match(/\/effort \w+/g) ?? [];
      const queuedEffort = () =>
        NodeFS.readFileSync(NodePath.join(dir, "queue", "inbound.ndjson"), "utf8").match(
          /\/effort \w+/g,
        ) ?? [];
      descriptor("idle");
      NodeAssert.deepEqual(await effort(20, "high"), {
        configOptions: [effortConfigOption("high")],
      });
      NodeAssert.deepEqual(typedEffort(), ["/effort high"]);
      // T3 re-applies a saved option on every activation: the same value is not typed again.
      await effort(21, "high");
      NodeAssert.deepEqual(typedEffort(), ["/effort high"]);
      // A question on screen would take it as its answer, and a working session as a message: it queues in order.
      descriptor("waiting");
      NodeAssert.deepEqual(await effort(22, "max"), { configOptions: [effortConfigOption("max")] });
      descriptor("busy");
      await effort(23, "low");
      NodeAssert.deepEqual(typedEffort(), ["/effort high"]);
      NodeAssert.deepEqual(queuedEffort(), ["/effort max", "/effort low"]);
      // Not running in Herdr here, or anything but a known level: nothing is typed or queued.
      NodeAssert.deepEqual(await effort(24, "high", "no-such-session"), {
        configOptions: [effortConfigOption()],
      });
      await effort(25, "; rm");
      NodeAssert.deepEqual(typedEffort(), ["/effort high"]);
      NodeAssert.deepEqual(queuedEffort(), ["/effort max", "/effort low"]);
    } finally {
      child.kill();
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);

const queueDir = () => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "baton-queue-"));
const msg = (text) => ({ text, shown: text, at: "2026-11-01T20:34:35.000Z" });
const harness = (state) => {
  const said = [];
  const typed = [];
  return {
    said,
    typed,
    deps: {
      findLive: () => state.live,
      typeInto: async (_pane, text) => {
        await state.during?.();
        if (state.failure !== null) return state.failure;
        typed.push(text);
        return null;
      },
      say: (_id, text) => said.push(text),
    },
  };
};

NodeTest.test(
  "a message sent while the session waits on a question is kept, then sent in order once it clears",
  async () => {
    const dir = queueDir();
    const state = { live: { pane: "p", status: "waiting" }, failure: null };
    const { deps, said, typed } = harness(state);
    NodeAssert.equal(enqueue(dir, "s1", msg("first thing")), 1);
    NodeAssert.equal(enqueue(dir, "s1", msg("second thing")), 2);
    NodeAssert.match(
      queuedNote("the session is waiting on a question.", 2),
      /Not delivered yet: .*question\. 2 messages queued; they send when you answer it\./,
    );
    await drainSession(dir, "s1", deps);
    NodeAssert.deepEqual(typed, [], "nothing is typed over a question");
    NodeAssert.equal(readQueue(dir, "s1").length, 2);
    state.live = { pane: "p", status: "idle" };
    await drainSession(dir, "s1", deps);
    NodeAssert.deepEqual(typed, ["first thing", "second thing"]);
    NodeAssert.deepEqual(said, [deliveredNote("first thing"), deliveredNote("second thing")]);
    NodeAssert.equal(readQueue(dir, "s1").length, 0);
  },
);

NodeTest.test(
  "a message added while one is being typed is kept, and a second drainer never types the same one",
  async () => {
    const dir = queueDir();
    const state = { live: { pane: "p", status: "idle" }, failure: null };
    const { deps, typed } = harness(state);
    enqueue(dir, "s10", msg("first"));
    let second = Promise.resolve();
    state.during = async () => {
      state.during = undefined;
      enqueue(dir, "s10", msg("added meanwhile"));
      // Another live-session process drains the same folder at the same moment.
      second = drainSession(dir, "s10", deps);
    };
    await drainSession(dir, "s10", deps);
    await second;
    NodeAssert.deepEqual(typed, ["first", "added meanwhile"]);
    NodeAssert.equal(readQueue(dir, "s10").length, 0);
    NodeAssert.notEqual(takeDrainLock(dir), null, "the lock is released after a pass");
  },
);

NodeTest.test(
  "a send Herdr never answered may have been typed, so it is handed back, never typed again",
  async () => {
    const dir = queueDir();
    const state = { live: { pane: "p", status: "idle" }, failure: UNSURE_NOTE };
    const { deps, said } = harness(state);
    enqueue(dir, "s12", msg("only once"));
    await drainSession(dir, "s12", deps);
    NodeAssert.equal(readQueue(dir, "s12").length, 0);
    NodeAssert.deepEqual(said, [maybeNote("only once")]);
    // A killed herdr (timeout) maps to unsure; a refusal does not.
    const killed = await run(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], 50);
    NodeAssert.equal(killed.timedOut, true);
    NodeAssert.equal(sendFailure(killed), UNSURE_NOTE);
    NodeAssert.notEqual(
      sendFailure({ ok: false, timedOut: false, out: "agent_blocked" }),
      UNSURE_NOTE,
    );
  },
);

NodeTest.test("a session in a plain terminal keeps its queue until it has a pane", async () => {
  const dir = queueDir();
  const { deps, said, typed } = harness({ live: { pane: null, status: "idle" }, failure: null });
  enqueue(dir, "s11", msg("wait for me"));
  for (let i = 0; i < 30; i += 1) await drainSession(dir, "s11", deps);
  NodeAssert.deepEqual(said, []);
  NodeAssert.deepEqual(typed, []);
  NodeAssert.equal(readQueue(dir, "s11").length, 1);
});

NodeTest.test(
  "the queue folder follows the server's rule: the new one unless only the old one exists",
  () => {
    const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "baton-home-"));
    const next = NodePath.join(home, ".t3", "tessaya", "live-queue");
    const legacy = NodePath.join(home, ".t3", "baton", "live-queue");
    NodeAssert.equal(liveQueueDir(home), next);
    NodeFS.mkdirSync(legacy, { recursive: true });
    NodeAssert.equal(liveQueueDir(home), legacy);
    NodeFS.mkdirSync(next, { recursive: true });
    NodeAssert.equal(liveQueueDir(home), next);
  },
);

NodeTest.test("the queue is on disk, so a restart finds what was waiting", () => {
  const dir = queueDir();
  enqueue(dir, "s2", msg("keep me"));
  NodeAssert.deepEqual(
    readQueue(dir, "s2").map((item) => item.text),
    ["keep me"],
  );
  NodeAssert.deepEqual(NodeFS.readdirSync(dir), ["s2.json"]);
});

NodeTest.test(
  "a message Herdr keeps refusing is handed back quoted, and the ones behind it still go",
  async () => {
    const dir = queueDir();
    const state = {
      live: { pane: "p", status: "idle" },
      failure: "Herdr did not take the message: no pane",
    };
    const { deps, said, typed } = harness(state);
    enqueue(dir, "s3", msg("my important words"));
    enqueue(dir, "s3", msg("and these"));
    for (let i = 0; i < 6; i += 1) await drainSession(dir, "s3", deps);
    NodeAssert.ok(
      said.some((line) => line.includes('Your message was: "my important words"')),
      said.join("|"),
    );
    state.failure = null;
    await drainSession(dir, "s3", deps);
    NodeAssert.deepEqual(typed, ["and these"]);
    NodeAssert.equal(readQueue(dir, "s3").length, 0);
  },
);

NodeTest.test("when the session is gone for good every queued message is quoted back", async () => {
  const dir = queueDir();
  const { deps, said } = harness({ live: null, failure: null });
  enqueue(dir, "s4", msg("one"));
  enqueue(dir, "s4", msg("two"));
  for (let i = 0; i < 10; i += 1) await drainSession(dir, "s4", deps);
  NodeAssert.deepEqual(said, [
    lostNote("the session is no longer running here.", "one"),
    lostNote("the session is no longer running here.", "two"),
  ]);
  NodeAssert.equal(readQueue(dir, "s4").length, 0);
});

NodeTest.test(
  "the review screen of a multi-question form is read, with its answers, Submit, Cancel and a way back",
  () => {
    const prompt = parsePanePrompt(fixture("pane-review.txt"));
    NodeAssert.equal(plain(prompt.question), "Ready to submit your answers?");
    NodeAssert.equal(prompt.header, "Review your answers");
    NodeAssert.deepEqual(
      prompt.tabs?.map((t) => [t.label, t.answered]),
      [
        ["Browser", true],
        ["Connectors", true],
        ["Submit", true],
      ],
    );
    NodeAssert.match(
      prompt.context,
      /Which browser profile should that happen in\? → My main profile/,
    );
    NodeAssert.match(
      prompt.context,
      /should those connectors be removed\? → Remove after \(Recommended\)/,
    );
    NodeAssert.deepEqual(
      prompt.options.map((o) => o.label),
      ["Submit answers", "Cancel", "Go back"],
    );
    NodeAssert.equal(prompt.selected, 0);
    NodeAssert.deepEqual(answerKeys(prompt, "Submit answers"), { keys: ["enter"], text: null });
    NodeAssert.deepEqual(answerKeys(prompt, "cancel"), { keys: ["down", "enter"], text: null });
    NodeAssert.deepEqual(answerKeys(prompt, "Go back"), { keys: ["left"], text: null });
    NodeAssert.equal(answerKeys(prompt, "banana"), null, "no free text on the review screen");
  },
);

NodeTest.test(
  "a question in a real multi-question form has its tabs, and free text goes to the last option",
  () => {
    // Read from a throwaway Claude Code session asked for two questions in one AskUserQuestion call.
    const prompt = parsePanePrompt(fixture("pane-form-tabs.txt"));
    NodeAssert.equal(plain(prompt.question), "Which colour do you prefer?");
    NodeAssert.deepEqual(
      prompt.tabs?.map((t) => [t.label, t.answered]),
      [
        ["Colour", false],
        ["Size", false],
        ["Submit", true],
      ],
    );
    NodeAssert.deepEqual(
      prompt.options.map((o) => o.label),
      ["Red", "Green"],
    );
    NodeAssert.equal(prompt.header, "Colour · Size");
    NodeAssert.equal(prompt.customIndex, 2);
    NodeAssert.deepEqual(answerKeys(prompt, "green"), { keys: ["down", "enter"], text: null });
    NodeAssert.deepEqual(answerKeys(prompt, "Extra large, please"), {
      keys: ["down", "down"],
      text: "Extra large, please",
    });
  },
);

NodeTest.test("a free-text option called Other is the custom slot too", () => {
  const screen = fixture("pane-form-tabs.txt").replace("3. Type something.", "3. Other");
  NodeAssert.equal(parsePanePrompt(screen).customIndex, 2);
});

NodeTest.test("the single question still reads as before", () => {
  NodeAssert.equal(
    plain(parsePanePrompt(fixture("pane-question.txt")).question),
    "Which colour do you prefer?",
  );
  NodeAssert.equal(parseReviewScreen(["nothing here"]), null);
});

NodeTest.test("a note from weaving is shown in the thread at once, even with no pane", async () => {
  const dir = queueDir();
  const { deps, said, typed } = harness({ live: null, failure: null });
  enqueue(dir, "s5", { text: "Sent to build: hi", shown: "Sent to build: hi", kind: "note" });
  await drainSession(dir, "s5", deps);
  NodeAssert.deepEqual(said, ["Sent to build: hi"]);
  NodeAssert.deepEqual(typed, []);
  NodeAssert.equal(readQueue(dir, "s5").length, 0);
});

NodeTest.test("inbox names a person can read", () => {
  const now = new Date("2026-11-02T11:13:47Z");
  NodeAssert.equal(readableInboxName("IMG_9489.png", now, "a3f9"), "IMG_9489-a3f9.png");
  NodeAssert.equal(
    readableInboxName(
      "baton-live4-5ab4ae0c-3cf4-4d50-aae3-94117d982204-6c567ac6-f2d7-4b0c-9541-41a0a052d316.png",
      now,
      "a3f9",
    ),
    "image-11-13-a3f9.png",
  );
});

/** A machine where the session is stopped; `baton --resume` brings it up in a pane after a moment. */
const stoppedMachine = (over = {}) => {
  const said = [];
  const typed = [];
  const batonCalls = [];
  let clock = 0;
  let upAt = Infinity;
  const deps = {
    cwdOf: () => "/work/shop",
    dirExists: (d) => d === "/work/shop",
    baton: async (args) => {
      batonCalls.push(args);
      upAt = clock + 2_000;
      return { ok: true, out: "baton: claude running in fab-shop pane p1" };
    },
    findLive: () => (clock >= upAt ? { pane: "fab-shop~p1", status: "idle" } : null),
    sleep: async (ms) => void (clock += ms),
    now: () => clock,
    typeInto: async (pane, text) => (typed.push([pane, text]), null),
    say: (_id, text) => said.push(text),
    ...over,
  };
  return { deps, said, typed, batonCalls };
};

const inboundOf = (dir) =>
  NodeFS.readFileSync(NodePath.join(dir, "inbound.ndjson"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));

NodeTest.test(
  "a send to a stopped session goes to the server's queue and is shown, and the session is resumed in its folder",
  async () => {
    const dir = queueDir();
    const { deps, said, typed, batonCalls } = stoppedMachine();
    const result = await sendToStopped(dir, "s6", msg("carry on with the tests"), deps);
    NodeAssert.equal(result.state, "resumed");
    NodeAssert.deepEqual(batonCalls, [["--resume", "s6", "/work/shop"]]);
    NodeAssert.equal(said[0], resumingNote("carry on with the tests"));
    // The server types it once the session is in a pane; the bridge never does.
    NodeAssert.deepEqual(typed, []);
    NodeAssert.deepEqual(
      inboundOf(dir).map((line) => [line.sessionId, line.text]),
      [["s6", "carry on with the tests"]],
    );
    NodeAssert.equal(serverWaiting(dir, "s6"), 1);
    NodeAssert.ok(!said.some((line) => line.startsWith("Not delivered")), said.join("|"));
  },
);

NodeTest.test(
  "a resume that fails keeps the message in the server's queue, and says why",
  async () => {
    const dir = queueDir();
    const { deps, said, typed } = stoppedMachine({
      baton: async () => ({ ok: false, out: "herdr: no server" }),
    });
    const result = await sendToStopped(dir, "s7", msg("hello"), deps);
    NodeAssert.equal(result.state, "failed");
    NodeAssert.match(said.at(-1), /Could not resume: Herdr would not start it: herdr: no server\./);
    NodeAssert.match(said.at(-1), /Your message is kept/);
    NodeAssert.deepEqual(typed, []);
    NodeAssert.deepEqual(
      inboundOf(dir).map((line) => line.text),
      ["hello"],
    );
  },
);

NodeTest.test(
  "a held message is never handed back as lost, however long the session stays gone",
  async () => {
    const dir = queueDir();
    const { deps, said } = harness({ live: null, failure: null });
    enqueue(dir, "s8", msg("keep me"));
    holdQueue(dir, "s8", "resuming");
    for (let i = 0; i < 30; i += 1) await drainSession(dir, "s8", deps);
    NodeAssert.deepEqual(said, []);
    NodeAssert.equal(readQueue(dir, "s8").length, 1);
    releaseQueue(dir, "s8");
    NodeAssert.equal(readQueue(dir, "s8")[0].held, undefined);
  },
);

NodeTest.test(
  "a queue held by a failed resume is delivered once the session is back in a pane",
  async () => {
    const dir = queueDir();
    const back = harness({ live: { pane: "w1:p1", status: "idle" }, failure: null });
    enqueue(dir, "s12", msg("first"));
    holdQueue(dir, "s12", "Herdr would not start it: no answer.");
    enqueue(dir, "s12", msg("second"));
    await drainSession(dir, "s12", back.deps);
    NodeAssert.deepEqual(back.typed, ["first", "second"]);
    NodeAssert.equal(readQueue(dir, "s12").length, 0);
    // A resume still under way keeps its hold even if the pane shows up first.
    const during = harness({ live: { pane: "w1:p1", status: "idle" }, failure: null });
    enqueue(dir, "s13", msg("wait"));
    holdQueue(dir, "s13", "resuming");
    await drainSession(dir, "s13", during.deps);
    NodeAssert.deepEqual(during.typed, []);
  },
);

NodeTest.test(
  "resuming says plainly when the folder is unknown or gone, and times out readably",
  async () => {
    const none = stoppedMachine({ cwdOf: () => null });
    NodeAssert.match((await resumeSession("s9", none.deps)).error, /do not know which folder/);
    const gone = stoppedMachine({ dirExists: () => false });
    NodeAssert.equal(
      (await resumeSession("s9", gone.deps)).error,
      "The folder /work/shop is not on this machine.",
    );
    const slow = stoppedMachine({ findLive: () => null });
    NodeAssert.match(
      (await resumeSession("s9", slow.deps)).error,
      /did not become ready within 45 seconds/,
    );
    NodeAssert.equal(slow.batonCalls.length, 1);
  },
);

NodeTest.test(
  "a session waiting on Claude's folder-trust question is named, not just 'not ready'",
  async () => {
    const { deps } = stoppedMachine({
      findLive: () => null,
      screenOf: async () =>
        "Quick safety check: Is this a project you created or one you trust?\n Yes, I trust this folder",
    });
    const out = await resumeSession("s10", deps);
    NodeAssert.match(out.error, /asking whether to trust this folder.*herdr --session fab-shop/);
  },
);

NodeTest.test("'resume' on its own is a request to bring it back, not a message to send", () => {
  for (const ok of ["resume", "Resume it", "resume this session.", " RESUME "])
    NodeAssert.equal(isResumeRequest(ok), true, ok);
  for (const no of ["resume the work on tests", "please resume", "bring into herdr"])
    NodeAssert.equal(isResumeRequest(no), false, no);
  NodeAssert.match(resumeFailedNote("The folder is gone.", "hi"), /Your message is kept: "hi"\./);
});

NodeTest.test(
  "a tabbed multi-question form (CI account / Merge 4416 / Submit) is read as a card with its tabs",
  () => {
    const screen = [
      "────────────────────────────────────────",
      "←  ☐ CI account  ☐ Merge 4416  ✔ Submit  →",
      "",
      "Which account should CI run under?",
      "",
      "❯ 1. sablebox",
      "     Run the CI with the sablebox account",
      "  2. Don't run it",
      "     Skip CI for now",
      "  3. Type something.",
      "────────────────────────────────────────",
      "  4. Chat about this",
      "",
      "Enter to select · Tab/Arrow keys to navigate · Esc to cancel",
    ].join("\n");
    const prompt = parsePanePrompt(screen);
    NodeAssert.equal(plain(prompt?.question), "Which account should CI run under?");
    NodeAssert.deepEqual(
      prompt?.tabs?.map((t) => t.label),
      ["CI account", "Merge 4416", "Submit"],
    );
    NodeAssert.deepEqual(
      prompt?.options.map((o) => o.label),
      ["sablebox", "Don't run it"],
    );
    NodeAssert.equal(prompt?.customIndex, 2);
  },
);

NodeTest.test(
  "a question wrapped over several lines keeps all of it, and each option keeps its wrapped description",
  () => {
    const screen = [
      "────────────────────────────────────────",
      "←  ☐ CI account  ☐ Merge 4416  ✔ Submit  →",
      "",
      "│ #4416 (clip posting path) needs another cloud CI run after my one-line test fix. Which Claude",
      "│ cloud account should run it? Only sablebox is logged in for cloud right now.",
      "",
      "❯ 1. sablebox",
      "     The only cloud login that works today. Its weekly limit",
      "     resets Monday 12:00 PKT.",
      "  2. Don't run it",
      "     Skip the rerun and decide #4416 on the current evidence.",
      "  3. Type something.",
      "────────────────────────────────────────",
      "  4. Chat about this",
      "",
      "Enter to select · Tab/Arrow keys to navigate · Esc to cancel",
    ].join("\n");
    const prompt = parsePanePrompt(screen);
    NodeAssert.equal(
      plain(prompt?.question),
      "#4416 (clip posting path) needs another cloud CI run after my one-line test fix. Which Claude cloud account should run it? Only sablebox is logged in for cloud right now.",
    );
    NodeAssert.equal(
      prompt?.options[0].description,
      "The only cloud login that works today. Its weekly limit resets Monday 12:00 PKT.",
    );
  },
);

NodeTest.test(
  "a kept unbound message records its id, the thread's native session and the words",
  () => {
    const a = keptEntry({ sessionId: "baton-unbound-1-2" }, "/work", "hello");
    const b = keptEntry(
      { sessionId: "baton-unbound-1-2", _meta: { threadId: "t1" } },
      null,
      "hello",
    );
    NodeAssert.equal(a.sessionId, "baton-unbound-1-2");
    NodeAssert.equal(a.unbound, true);
    NodeAssert.equal(a.cwd, "/work");
    NodeAssert.equal(a.text, "hello");
    NodeAssert.equal(b.threadId, "t1");
    // Each line the server imports carries its own id, so it is never imported twice.
    const dir = queueDir();
    appendInbound(dir, a);
    appendInbound(dir, b);
    const [first, second] = inboundOf(dir);
    NodeAssert.notEqual(first.id, second.id);
  },
);

NodeTest.test(
  "the bridge lowers its own OOM score on Linux, and only warns when it may not",
  () => {
    const written = [];
    const warned = [];
    const write = (value) => written.push(value);
    const warn = (line) => warned.push(line);
    NodeAssert.equal(lowerOomScore({ platform: "linux", write, warn }), true);
    NodeAssert.deepEqual(written, [String(BRIDGE_OOM_SCORE_ADJ)]);
    NodeAssert.equal(BRIDGE_OOM_SCORE_ADJ, 100);
    const refused = () => {
      throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    };
    NodeAssert.equal(lowerOomScore({ platform: "linux", write: refused, warn }), false);
    NodeAssert.match(warned.join("\n"), /could not lower oom_score_adj to 100: EACCES/);
    NodeAssert.equal(lowerOomScore({ platform: "darwin", write: refused, warn }), false);
    NodeAssert.equal(warned.length, 1);
  },
);

NodeTest.test(
  "a live thread's id names its session, and Herdr's agent list names its pane now",
  () => {
    const sid = "5ab4ae0c-3cf4-4d50-aae3-94117d982204";
    NodeAssert.equal(sessionOfLiveThread(`baton-live4:${sid}`), sid);
    for (const other of [undefined, "", "thread-1", `baton-live4:${sid}/../x`, "baton-live4:abc"])
      NodeAssert.equal(sessionOfLiveThread(other), null);
    const listed = JSON.stringify({
      result: {
        agents: [
          { agent_session: { value: "other" }, pane_id: "w1:p2" },
          { agent_session: { value: sid }, pane_id: "w2:p1" },
        ],
      },
    });
    NodeAssert.equal(paneFromAgentList(listed, sid), "w2:p1");
    NodeAssert.equal(paneFromAgentList(listed, "missing"), null);
    NodeAssert.equal(paneFromAgentList("not json", sid), null);
  },
);

NodeTest.test(
  "a bridge killed mid-thread comes back bound to the same session, typing into the pane Herdr names now",
  async () => {
    const dir = NodeFS.mkdtempSync(
      NodePath.join(process.env.TMPDIR ?? NodeOS.tmpdir(), "baton-live-acp-"),
    );
    const sessions = NodePath.join(dir, "sessions");
    NodeFS.mkdirSync(sessions);
    const sid = "11111111-2222-4333-8444-555555555555";
    NodeFS.writeFileSync(
      NodePath.join(sessions, `${process.pid}.json`),
      JSON.stringify({
        pid: process.pid,
        sessionId: sid,
        cwd: dir,
        kind: "interactive",
        status: "idle",
      }),
    );
    // After a Herdr restart the session sits in a pane its process environment never heard of.
    const log = NodePath.join(dir, "herdr.log");
    const herdr = NodePath.join(dir, "herdr");
    const listed = JSON.stringify({
      result: { agents: [{ agent_session: { value: sid }, pane_id: "w9:p7" }] },
    });
    NodeFS.writeFileSync(
      herdr,
      `#!/bin/sh\ncase "$*" in *"agent list"*) printf '%s\\n' '${listed}' ;; *) printf '%s\\n' "$*" >> ${log} ;; esac\n`,
      { mode: 0o755 },
    );
    const start = () => {
      const child = NodeChildProcess.spawn(process.execPath, [AGENT], {
        env: {
          ...process.env,
          BATON_CLAUDE_SESSIONS_DIR: sessions,
          BATON_HERDR_BIN: herdr,
          BATON_LIVE_POLL_MS: "50",
          BATON_LIVE_QUEUE_DIR: NodePath.join(dir, "queue"),
          T3CODE_THREAD_ID: `baton-live4:${sid}`,
        },
        stdio: ["pipe", "pipe", "inherit"],
      });
      const replies = new Map();
      NodeReadline.createInterface({ input: child.stdout }).on("line", (line) => {
        const message = JSON.parse(line);
        if (message.id !== undefined) replies.get(message.id)?.(message);
      });
      const call = (id, method, params) =>
        new Promise((resolve) => {
          replies.set(id, resolve);
          child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
        });
      return { child, call };
    };
    const first = start();
    let second;
    try {
      await first.call(1, "initialize", { protocolVersion: 1 });
      NodeAssert.equal(
        (await first.call(2, "session/new", { cwd: dir, mcpServers: [] })).result.sessionId,
        sid,
      );
      await first.call(3, "session/prompt", {
        sessionId: sid,
        prompt: [{ type: "text", text: "one" }],
      });
      first.child.kill("SIGKILL");
      // T3 starts a new bridge and opens it with session/new, never session/resume.
      second = start();
      await second.call(1, "initialize", { protocolVersion: 1 });
      NodeAssert.equal(
        (await second.call(2, "session/new", { cwd: dir, mcpServers: [] })).result.sessionId,
        sid,
      );
      await second.call(3, "session/prompt", {
        sessionId: sid,
        prompt: [{ type: "text", text: "two" }],
      });
      const calls = NodeFS.readFileSync(log, "utf8");
      NodeAssert.match(calls, /agent prompt w9:p7 one\n/);
      NodeAssert.match(calls, /agent prompt w9:p7 two\n/);
      NodeAssert.equal(
        NodeFS.existsSync(NodePath.join(dir, "queue", "unbound-messages.ndjson")),
        false,
      );
    } finally {
      first.child.kill();
      second?.child.kill();
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test("the live effort list is the one the server types", () => {
  NodeAssert.deepEqual(LIVE_EFFORTS, [...LIVE_EFFORT_CHOICES]);
});

const SUBAGENT_QUESTION =
  "Claude Code flags this as dangerous: A background agent (Record all variants in both themes plus…) wants to run " +
  "`cd /srv/work/projects-00001/tessaya-ops/drafts/pill/v2/proto && rm -rf stills/* src/raw; timeout 900 node…`, " +
  "which deletes files in /srv/work/projects-00001/t3code/stills/*. Allow?";

NodeTest.test("a background agent's permission prompt is a card a person can read", () => {
  const screen = fixture("pane-subagent-permission.txt");
  const prompt = parsePanePrompt(screen);
  NodeAssert.equal(plain(prompt.question), SUBAGENT_QUESTION);
  NodeAssert.match(prompt.question, / \(ref [0-9a-f]{6}\)$/);
  NodeAssert.deepEqual(
    prompt.options.map((o) => o.label),
    ["Allow", "Deny"],
  );
  NodeAssert.equal(prompt.context, "");
  NodeAssert.match(prompt.details, /^Bash command · from the general-purpose agent\n/);
  NodeAssert.match(prompt.details, /rm -rf stills\/\* src\/raw/);
  NodeAssert.match(prompt.details, /statically-unresolvable target/);
  // Herdr's colour codes and the box's border characters do not change what is read.
  const coloured = screen
    .replace(" Bash command", " \u001b[1;36mBash command\u001b[0m")
    .replace("❯ 1. Yes", "\u001b[38;5;153m❯ 1. Yes\u001b[39m");
  NodeAssert.deepEqual(parsePanePrompt(coloured), prompt);
  // The card's answer presses the key, even with a pasted picture's note under it.
  const answer = `${prompt.question}\nAllow\n\nAttached image "image.png": "/tmp/image.png"`;
  NodeAssert.equal(isCardAnswer(answer, prompt), true);
  NodeAssert.deepEqual(answerKeys(prompt, answerFrom(answer, prompt)), {
    keys: ["enter"],
    text: null,
  });
  NodeAssert.deepEqual(answerKeys(prompt, "Deny"), { keys: ["down", "enter"], text: null });
});

/** A Claude Code permission dialog as a pane shows it. */
const dialog = (head, boxed, question, options, warning = []) =>
  [
    "─".repeat(60),
    ...head.map((l) => ` ${l}`),
    "╌".repeat(60),
    ...boxed.map((l) => ` ${l}`),
    "╌".repeat(60),
    ...warning.map((l) => ` ${l}`),
    "",
    ` ${question}`,
    ...options.map((o, i) => `${i === 0 ? " ❯" : "  "} ${i + 1}. ${o}`),
    "",
    " Esc to cancel · Tab to amend",
  ].join("\n");
const bash = (command, description = "Run it", warning = []) =>
  dialog(
    ["Bash command", description],
    [command],
    "Do you want to proceed?",
    ["Yes", "No"],
    warning,
  );

NodeTest.test("an answer to one permission card never answers another that reads the same", () => {
  const unread = (n) =>
    [
      "─".repeat(40),
      ` Something new ${n}`,
      " Do you want to proceed?",
      "   1. Yes",
      "   2. No",
      "",
      " Esc to cancel",
    ].join("\n");
  const edit = (change) =>
    dialog(
      ["Edit file"],
      ["/repo/src/main.ts", change],
      "Do you want to make this edit to main.ts?",
      ["Yes", "No"],
    );
  const longBash = (tail) => bash(`echo ${"x".repeat(130)} ${tail}`);
  for (const [first, second] of [
    [unread(1), unread(2)],
    [edit("+ one"), edit("+ two")],
    [longBash("one"), longBash("two")],
  ]) {
    const a = parsePanePrompt(first);
    const b = parsePanePrompt(second);
    NodeAssert.equal(plain(a.question), plain(b.question), "the words alone read the same");
    NodeAssert.equal(isCardAnswer(`${a.question}\nAllow`, b), false);
    NodeAssert.equal(isCardAnswer(`${a.question}\nAllow`, a), true);
    NodeAssert.equal(
      isRefAnswer(`${a.question}\nAllow`),
      true,
      "it is still known as a card's answer",
    );
  }
  NodeAssert.equal(isRefAnswer("Please run the tests\nthen push"), false);
});

NodeTest.test("an answer to one permission card never answers the next one on the screen", () => {
  const a = parsePanePrompt(bash("ls"));
  const b = parsePanePrompt(bash("rm -rf build"));
  NodeAssert.notEqual(a.question, b.question);
  NodeAssert.equal(isCardAnswer(`${a.question}\nAllow`, b), false);
  NodeAssert.equal(isCardAnswer(`${a.question}\nAllow`, a), true);
});

NodeTest.test("a plain permission question never hides what the command does", () => {
  const rows = [
    [
      bash("git clean -fdx && git reset --hard", "List files"),
      "Claude wants to run `git clean -fdx && git reset --hard`, which deletes or overwrites files. Allow?",
    ],
    [
      bash("cd /repo && rm -rf ~/", "Tidy up"),
      "Claude wants to run `cd /repo && rm -rf ~/`, which deletes files in ~. Allow?",
    ],
    [
      bash("rm -rf /etc", "Clean"),
      "Claude wants to run `rm -rf /etc`, which deletes files in /etc. Allow?",
    ],
    [bash("rm -rf /"), "Claude wants to run `rm -rf /`, which deletes files in /. Allow?"],
    [
      bash("find . -name '*.log' -delete"),
      "Claude wants to run `find . -name '*.log' -delete`, which deletes or overwrites files. Allow?",
    ],
    [
      bash("shred -u secrets.txt"),
      "Claude wants to run `shred -u secrets.txt`, which deletes or overwrites files. Allow?",
    ],
    [
      bash("dd if=/dev/zero of=/dev/sda"),
      "Claude wants to run `dd if=/dev/zero of=/dev/sda`, which deletes or overwrites files. Allow?",
    ],
    [
      bash("echo '' > notes.md"),
      "Claude wants to run `echo '' > notes.md`, which deletes or overwrites files. Allow?",
    ],
    [
      bash("mv data.db /dev/null"),
      "Claude wants to run `mv data.db /dev/null`, which deletes or overwrites files. Allow?",
    ],
    [
      bash("npm test 2>&1 > /dev/null", "Test"),
      "Claude wants to run `npm test 2>&1 > /dev/null` (Test). Allow?",
    ],
    [
      bash("cd /repo && rm -rf out/*", "Clean", [
        "Dangerous rm operation on statically-unresolvable target: /repo/out/*",
      ]),
      "Claude Code flags this as dangerous: Claude wants to run `cd /repo && rm -rf out/*`, which deletes files in /repo/out/*. Allow?",
    ],
  ];
  for (const [screen, question] of rows)
    NodeAssert.equal(plain(parsePanePrompt(screen).question), question);
});

NodeTest.test("every tool's permission prompt reads plainly, with two or three choices", () => {
  const cases = [
    [
      dialog(
        ["Edit file"],
        ["apps/web/src/main.ts", "- old", "+ new"],
        "Do you want to make this edit to main.ts?",
        ["Yes", "Yes, allow all edits during this session (shift+tab)", "No"],
      ),
      "Claude wants to edit apps/web/src/main.ts. Allow?",
      ["Allow", "Allow always for this", "Deny"],
    ],
    [
      dialog(
        ["Fetch · from the Explore agent"],
        ["https://docs.example.com/guide"],
        "Do you want to allow Claude to fetch this content?",
        [
          "Yes",
          "Yes, and don't ask again for docs.example.com",
          "No, and tell Claude what to do differently (esc)",
        ],
      ),
      "A background agent wants to fetch https://docs.example.com/guide. Allow?",
      ["Allow", "Allow always for this", "Deny"],
    ],
    [
      dialog(
        ["Tool use"],
        ['slack - send_message(channel: "#ops", text: "hi") (MCP)'],
        "Do you want to proceed?",
        ["Yes", "No"],
      ),
      'Claude wants to use the send_message tool from slack (slack - send_message(channel: "#ops", text: "hi") (MCP)). Allow?',
      ["Allow", "Deny"],
    ],
    [
      dialog(
        ["Tool use"],
        ['fetcher - fetch(url: "https://x.dev") (MCP)'],
        "Do you want to proceed?",
        ["Yes", "No"],
      ),
      'Claude wants to use the fetch tool from fetcher (fetcher - fetch(url: "https://x.dev") (MCP)). Allow?',
      ["Allow", "Deny"],
    ],
    [
      dialog(["Bash command"], ["git status"], "Do you want to proceed?", [
        "Yes",
        "Yes, and don't ask again for git status commands in /repo",
        "No",
      ]),
      "Claude wants to run `git status`. Allow?",
      ["Allow", "Allow always for this", "Deny"],
    ],
    [
      dialog(["Bash command"], ["git push"], "Do you want to proceed?", [
        "Yes",
        "Yes, and don't ask again for git push commands",
        "Yes, and always allow git commands",
        "No",
      ]),
      "Claude wants to run `git push`. Allow?",
      ["Allow", "Allow always for this", "Yes, and always allow git commands", "Deny"],
    ],
  ];
  for (const [screen, question, labels] of cases) {
    const prompt = parsePanePrompt(screen);
    NodeAssert.equal(plain(prompt.question), question);
    NodeAssert.deepEqual(
      prompt.options.map((o) => o.label),
      labels,
    );
    NodeAssert.deepEqual(answerKeys(prompt, labels.at(-1)), {
      keys: [...labels.slice(1).map(() => "down"), "enter"],
      text: null,
    });
  }
  // "Always" says what it covers.
  NodeAssert.match(parsePanePrompt(cases[4][0]).options[1].description, /git status commands/);
});

NodeTest.test(
  "a permission prompt that cannot be read still offers Allow and Deny, with only the dialog's text",
  () => {
    const screen = [
      "✻ Thinking… (12s)",
      "─".repeat(40),
      " Something new · from a future agent",
      " Do you want to proceed?",
      // No highlighted choice: the reader cannot tell which one Enter takes.
      "   1. Yes",
      "   2. No",
      "",
      " Esc to cancel",
    ].join("\n");
    const prompt = parsePanePrompt(screen);
    NodeAssert.deepEqual(
      prompt.options.map((o) => [o.label, o.keys]),
      [
        ["Allow", ["enter"]],
        ["Deny", ["esc"]],
      ],
    );
    NodeAssert.match(prompt.details, /Something new[^]*Do you want to proceed\?/);
    NodeAssert.doesNotMatch(prompt.details, /Thinking/, "a spinner never enters the key");
    NodeAssert.deepEqual(answerKeys(prompt, "Deny"), { keys: ["esc"], text: null });
  },
);

NodeTest.test("a dialog that is not a permission prompt never gets Allow pressed for it", () => {
  const screen = [
    "● Do you want to proceed? I asked this earlier in the conversation.",
    "─".repeat(40),
    " Select model",
    "   Default (recommended)",
    "   Opus",
    "",
    " Esc to cancel",
  ].join("\n");
  NodeAssert.deepEqual(
    parsePanePrompt(screen).options.map((o) => o.label),
    ["Cancel (Esc)"],
  );
});

NodeTest.test("sessionsDirs includes tessaya-claude's per-conversation dirs", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "threads-"));
  NodeFS.mkdirSync(NodePath.join(root, "s-abc", "sessions"), { recursive: true });
  const saved = { ...process.env };
  delete process.env.BATON_CLAUDE_SESSIONS_DIR;
  process.env.TESSAYA_CLAUDE_THREADS = root;
  try {
    NodeAssert.ok(sessionsDirs().includes(NodePath.join(root, "s-abc", "sessions")));
  } finally {
    process.env = saved;
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

NodeTest.test("a multi-select question ticks exactly the chosen boxes, then presses Submit", () => {
  const screen = fixture("pane-multiselect.txt");
  const prompt = parsePanePrompt(screen);
  NodeAssert.equal(prompt.multiSelect, true);
  NodeAssert.deepEqual(
    prompt.options.map((o) => [o.label, o.checked]),
    [
      ["Apple", false],
      ["Banana", false],
      ["Cherry", false],
    ],
  );
  NodeAssert.equal(prompt.submitIndex, 4);
  // T3 joins a multi-select answer with ", "; these keys ticked Apple and Cherry in a real Claude Code pane.
  NodeAssert.deepEqual(answerKeys(prompt, "Apple, Cherry"), {
    keys: ["enter", "down", "down", "enter", "down", "down", "enter"],
    text: null,
  });
  // Already ticked boxes he left out are cleared; the cursor on Submit still reads as the same question.
  const ticked = parsePanePrompt(
    screen
      .replace("❯ 1. [ ] Apple", "  1. [✔] Apple")
      .replace("  2. [ ] Banana", "  2. [✔] Banana")
      .replace("     Submit", "   ❯ Submit"),
  );
  NodeAssert.equal(ticked.key, prompt.key);
  NodeAssert.equal(ticked.selected, 4);
  NodeAssert.deepEqual(answerKeys(ticked, "Banana"), {
    keys: ["up", "up", "up", "up", "enter", "down", "down", "down", "down", "enter"],
    text: null,
  });
  NodeAssert.equal(answerKeys(prompt, "Durian"), null, "nothing pressed for an unknown pick");
  const blank = parsePanePrompt(screen.replace("4. [ ] Type something", "4. [✔] Type something"));
  NodeAssert.deepEqual(answerKeys(blank, "Apple"), {
    keys: ["enter", "down", "down", "down", "enter", "down", "enter"],
    text: null,
  });
});

NodeTest.test(
  "the newer review screen, with no 'Ready to submit' line, is read as the review",
  () => {
    const prompt = parsePanePrompt(fixture("pane-review-new.txt"));
    NodeAssert.equal(
      prompt.review,
      true,
      "so the bridge submits it and the mirror shows no second card",
    );
    NodeAssert.deepEqual(
      prompt.options.map((o) => o.label),
      ["Submit answers", "Cancel", "Go back"],
    );
    NodeAssert.match(prompt.context, /Which fruits .* → Apple, Cherry$/);
    NodeAssert.deepEqual(answerKeys(prompt, "Submit answers"), { keys: ["enter"], text: null });
  },
);

NodeTest.test(
  "/mcp from a thread reconnects, the menu offers it, and an unknown command is said",
  async () => {
    const dir = NodeFS.mkdtempSync(
      NodePath.join(process.env.TMPDIR ?? NodeOS.tmpdir(), "baton-live-acp-"),
    );
    const sessions = NodePath.join(dir, "sessions");
    const cwd = NodePath.join(dir, "work");
    NodeFS.mkdirSync(sessions);
    NodeFS.mkdirSync(cwd);
    const log = NodePath.join(dir, "herdr.log");
    const herdr = NodePath.join(dir, "herdr");
    NodeFS.writeFileSync(
      herdr,
      `#!/bin/sh\nprintf '%s\\n' "$*" >> ${log}\ncase "$*" in *" read "*) echo "● Unknown command: /foozle";; esac\n`,
      { mode: 0o755 },
    );
    const sid = "21111111-2222-4333-8444-555555555555";
    NodeFS.writeFileSync(
      NodePath.join(sessions, `${process.pid}.json`),
      JSON.stringify({
        pid: process.pid,
        sessionId: sid,
        cwd,
        kind: "interactive",
        status: "idle",
      }),
    );
    const child = NodeChildProcess.spawn(process.execPath, [AGENT], {
      env: {
        ...process.env,
        BATON_CLAUDE_SESSIONS_DIR: sessions,
        BATON_HERDR_BIN: herdr,
        BATON_TEST_HERDR_PANE: "fab-x~p1",
        T3CODE_THREAD_ID: "",
        BATON_LIVE_COMMAND_READ_MS: "10",
        BATON_LIVE_QUEUE_DIR: NodePath.join(dir, "queue"),
      },
      stdio: ["pipe", "pipe", "inherit"],
    });
    const replies = new Map();
    const updates = [];
    NodeReadline.createInterface({ input: child.stdout }).on("line", (line) => {
      const message = JSON.parse(line);
      if (message.id !== undefined) replies.get(message.id)?.(message);
      else if (message.method === "session/update") updates.push(message.params.update);
    });
    const call = (id, method, params) =>
      new Promise((resolve) => {
        replies.set(id, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });
    const text = (value) => [{ type: "text", text: value }];
    try {
      await call(1, "initialize", { protocolVersion: 1 });
      await call(2, "session/resume", { sessionId: sid, cwd, mcpServers: [] });
      await call(3, "session/prompt", { sessionId: sid, prompt: text("/mcp") });
      await call(4, "session/prompt", { sessionId: sid, prompt: text("/mcp disable the-margin") });
      await call(5, "session/prompt", { sessionId: sid, prompt: text("/foozle") });
      const typed = NodeFS.readFileSync(log, "utf8")
        .split("\n")
        .filter((l) => l.includes(" prompt "));
      NodeAssert.deepEqual(typed, [
        "--session fab-x agent prompt p1 /mcp reconnect",
        "--session fab-x agent prompt p1 /mcp disable the-margin",
        "--session fab-x agent prompt p1 /foozle",
      ]);
      NodeAssert.deepEqual(
        updates.find((u) => u.sessionUpdate === "available_commands_update")?.availableCommands,
        LIVE_COMMANDS,
      );
      NodeAssert.deepEqual(
        updates.filter((u) => u.sessionUpdate === "agent_message_chunk").map((u) => u.content.text),
        ["Claude Code has no /foozle command, so nothing ran."],
      );
    } finally {
      child.kill();
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test("forTerminal rewrites only a bare /mcp", () => {
  NodeAssert.equal(forTerminal(" /MCP "), "/mcp reconnect");
  NodeAssert.equal(forTerminal("/mcp reconnect probe"), "/mcp reconnect probe");
  NodeAssert.equal(forTerminal("what is /mcp"), "what is /mcp");
  NodeAssert.equal(unknownCommand("/mcp reconnect", "● Unknown command: /mcpx"), null);
});
