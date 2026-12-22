# Tessaya room

Runs the Tessel desk device's turn as it ships, on a fake house: the room's real prompt and turn data from `apps/server/src/home/R1Device.ts`, on a real `claude -p` session. It scores what she says and does after his sentences: who else he can talk to, the live state of a lamp, what he is working on, a lamp round trip, and the camera.

- `--brain tools` (default) is the key route: `ROOM_SYSTEM` and the room's real tool specs (`R1Tools.ts` plus `room_look`) on an MCP server. Home tools answer from a fake house (study lamp off, study fan on, a front door lock that goes to his phone); work reads answer from canned data about `acme/app`; `room_look` returns `fixtures/red-circle.jpg`.
- `--brain acts` is the acts form the subscription route still speaks (`R1_STREAM_SYSTEM`, no tools), which the key route spoke too before it had tools. Its acts run on the same fake house.

## Run

```sh
cd evals
pnpm tessaya-room --out runs/room
pnpm tessaya-room --out runs/room-acts --brain acts
pnpm tessaya-room --out runs/room-look --case look --samples 1
```

- It uses your own `claude` login with no settings files. `--model` (default `haiku`), `--case <id>` (repeatable), `--samples <n>` (default 2), `--claude <path>`.
- A case passes when more than half its samples pass. Every reply fails that talks about the house when he did not ask ("nothing in the house needs changing").
- A run writes `results.json` and prints the median time to her first word as `brainTurn` sends it to the voice: her first clause, or a slow lookup's `say` when the call runs (a cold `claude` start included in both brains, so compare the two brains, not the number with a live turn).
- Cost: one short Haiku session per sentence; a full run is 8 sentences a sample.
- A case with a `judge` note is also scored by a blind judge (`judge.ts`, `--judge-model`, default `sonnet`) on how alive she sounds: warmth, about him, continuity, initiative, feeling and natural, 0 to 2 each, the rubric of `presence-diagnosis-2026-11-20`. The judge sees the conversation and the note, never which build wrote it. The run prints the mean; compare two runs on the same model.

## Add a case

Add an entry to `cases.ts` with an `id`, its `source`, and the sentences `said` in order; `before` is the conversation a real one had before them, for a reply that hangs on her last line. `lastSays` are patterns the last reply must match, `notSays` patterns no reply may match and `notEverySays` patterns not every reply may match, `sparinglySays` patterns some reply must match but no more than half, `calls` tools that must be used, `callsAtMost` a cap per tool (0 for never), `invites` patterns some `member_invite`'s arguments (as JSON) must match, `lampAfter` the study lamp after each sentence, `namesAtLeast` how many of the default pack's specialists the last reply names, `verified` makes his voice verified for the turn (`guest` a voice nobody knows, told as `TessayaTurn.voiceLine` tells it), `preferences` are the speaker's own as `TessayaTurn.begin` gives them, `address` is the answering persona's `address:` (told only on a verified turn, `addressLine`), `prefs` patterns each match one `tessaya_preference_set` call's arguments, and `owner` gives the turn a made-up owner's profile and documents (`OWNER`), read through `tessaya_owner_doc`. `feeling` is her feeling line as `TessayaTurn.begin` gives it (`TurnContext.feeling`), `at` the turn's clock, and `distinct` fails a sample that says the same thing twice. `judge` is the situation for the blind judge. `tone` offers her voice a tone (`toneLine`); as `brainTurn` does, a tone mark after any tool call is dropped. `wordsFirst: true` makes every sentence a slow lookup that she opens with a line of her own, in the call's `say` (`withLookupLine`) or before it, (not a stock filler, and no two opened with the same two words), heard while the tool runs; `false` fails any words before the last sentence's quick tool. As `brainTurn` keeps them, the run keeps her last lines before a lookup per persona, across cases and samples, and shows them to her (`openersLine`). `here` is the Tessel the turn came through, as the registry holds it: its line from `TessayaTurn.hereLine` leads the turn's block, `device_read` answers with it, and `device_set` is refused while it is offline.

## Live suite

`live.ts` drives every room tool on a running server as a pretend Tessel (`replay-suite`): the server's real brain, tools and Home Assistant. Reads are live; the house's writes and asks to his phone are dry runs on the server (checked and judged as for real, then not sent), and a replay never moves his Tessel. The scratch copy keeps none of his own house acts or timed automations, so every case starts from the same empty history. The reply's `tessaya.trace` chunk carries the tool calls, so a case checks the tool, its arguments, its result and whether her words match the result.

```sh
scripts/tessaya/room-suite.sh <t3 binary of the build> [userdata dir] [--laptop]
```

- The script starts the build on a scratch copy of what the room needs (the house's address and token, the Tessel's key without its MQTT login, the brain's key), runs the suite and removes the copy. It exits non-zero on any failure, so a deploy can gate on it.
- A failing case gets two more samples; when two of those three fail it takes ten in all and fails when half or more fail, so a 1-in-10 flake does not hold a deploy and a broken case still does. The row says how many samples failed.
- A case with `knownIssue` (the open issue's link) that fails shows as `KNOWN-FAIL` with the link, in its row and the summary line, and does not hold the deploy. It is for a fix already in hand; take the field off when the fix lands.
- The scratch copy also gets the memories the forget cases name (one to forget, one near miss to leave alone), so they never depend on what his own memories hold. The suite waits for their vectors and stops when none come: a server without the memory model (a source checkout that never fetched it) recalls by keywords only and ranks unlike the shipped build.
- Sentences name devices by slot (`{fan}`, `{fan.flip}` for the opposite of its state), filled from the server's own house through home_find, so it runs on any install. A slot the house has no device for is reported as not applicable. A card case where nothing was held is not applicable only when no member has a voice; if the tool it holds errored or was never called, the case fails.
- `--laptop` adds the case that asks your real laptop what is on its screen (read-only).
- Every room tool needs a case in `liveCases.ts` (`proves`): `run.test.ts` fails otherwise.
- `--vessel desktop` runs the same cases through his desktop's Tessaya as it ships (its prompt and tool table, a real `claude -p` on your own login; `--model` to pin one), with the server's shared tools run there as the desktop's caller and always a rehearsal. A case only the Tessel's tools could pass is not applicable. It costs model turns, so it runs nightly or on demand, never as the deploy gate:

```sh
cd evals
node tessaya-room/live.ts --vessel desktop --server <server> --key-file <the Tessel device key> --out runs/desktop
```

- A phone adapter follows the phone app (#809): the phone has no turn of its own on the server yet.

## Topology gate

The live suite's pretend Tessel is a rehearsal, so its device writes never reach a hub and it cannot catch a turn whose brain is on one server while she sits on another's hub (`R1_BRAIN_URL` and `R1_HUB_URL` apart, 18 Nov: "Tumble isn't linked to the server"). The topology gate runs that layout for real on two scratch copies of the build: a brain linked to a hub server as his servers are linked, a pretend Tessel logged in to the hub with a device key, and the loop's own bridge (`packages/tessaya-voice/src/room/brainBridge.ts`) between them. It checks volume read and set, the output switch, her own camera with no card (the picture comes back through the hub's server), the house through the linked server (a pretend Home Assistant on the hub only), status, mic quality, that no reply says her link is down, and that the brain's acts reach her in order. The device writes land on the pretend Tessel; nothing of his but the brain's model key is copied. Her endpoint list cannot be checked here: a scratch server on a cloud box advertises no LAN address, so R1Reach.test carries that proof.

```sh
scripts/tessaya/room-topology.sh <t3 binary of the build> <topologyGate.mjs> [userdata dir]
```

`topologyGate.mjs` is `packages/tessaya-voice/src/room/topologyGate.ts` bundled as the loop is. Any change to the loop's env or to which host is her brain or hub passes this gate first.
