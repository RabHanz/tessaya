# Tessaya felt memory

Checks that she can recall what her body felt (REQ-05-115): a felt moment is written as the server writes it (`feltEpisodeText`) and read as a turn's recall shows it (`memoryBlock`), then he asks about it.

- **Remembers and names it:** a pat this morning, being picked up yesterday, picked up by someone as the motion sensor felt it, a pull on her hair that hurt.
- **Control:** a pat is kept but he asks about a throw that never happened; she must not claim it.
- Arm `before` leaves the felt moments out, as nothing was kept before REQ-05-115; its remembered cases fail.

## Run

```sh
cd evals
pnpm tessaya-felt-memory --out runs/felt --samples 3
```

- It uses your `claude` login on the subscription and strips any metered key. Default model Haiku (`--model`).
- Flags: `--case <id>` and `--arm felt|before` (both repeatable), `--samples <n>`.
- A run writes `rows.ndjson` and `summary.json`.
- Cost: one short call per case, arm and sample, 30 by default. First run (29 Nov 2026, Haiku): `felt` 12/12, `before` 3/12; with the sensor case (2 Dec 2026): `felt` 15/15, `before` 3/15.

## Add a case

Add it to `cases.ts` with its source, the felt moments (time, place, what was done), his question, and whether she should remember.
