// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalConsole:off globalDate:off
// Starts the helper ten times as the app does: wait for "ready", then quit. A quit sent at once can overtake "ready".
import * as NodeChildProcess from "node:child_process";

const exe = process.argv[2]!;
const TIMES = 10;

const start = (gpu: string) =>
  new Promise<{ ready: number | null; code: number | null; out: string }>((resolve) => {
    const began = Date.now();
    const child = NodeChildProcess.spawn(exe, ["serve", "--gpu", gpu]);
    let out = "";
    let ready: number | null = null;
    const giveUp = setTimeout(() => child.kill(), 20_000);
    child.stderr.on("data", (d) => (out += String(d)));
    child.stdout.on("data", (d) => {
      out += String(d);
      if (ready !== null || !out.includes('"ev":"ready"')) return;
      ready = Date.now() - began;
      child.stdin.write('{"cmd":"quit"}\n');
    });
    child.on("error", (error) => (out += error.message));
    child.on("close", (code) => (clearTimeout(giveUp), resolve({ ready, code, out })));
  });

let bad = 0;
for (const gpu of ["auto", "off"]) {
  const times: number[] = [];
  for (let i = 0; i < TIMES; i += 1) {
    const s = await start(gpu);
    if (s.ready !== null && s.code === 0) {
      times.push(s.ready);
      continue;
    }
    bad += 1;
    console.log(`gpu ${gpu}, start ${i + 1}: ready ${s.ready}, exit ${s.code}\n${s.out.slice(0, 600)}`);
  }
  console.log(`gpu ${gpu}: ${times.length} of ${TIMES} started, slowest ${Math.max(0, ...times)} ms`);
}
process.exit(bad === 0 ? 0 : 1);
