# Tessaya memory voice

Checks that the memories the extractor proposes after a persona's turn (`extractionPrompt`) speak of her as herself: "I" or her name, never "the assistant", "this persona", "its role" or a kind such as an AI, a companion or a digital soul. Kept memories are read back to her on every turn, so a label there teaches her to use it.

- **Cases:** exchanges whose memories were once kept with those labels (the Director's memory review, 3 Dec 2026).
- **Control:** a plain lamp preference, where the right memory is about him and has no label to drop.

## Run

```sh
cd evals
pnpm tessaya-memory-voice --out runs/voice --samples 3
```

- It uses your `claude` login on the subscription and strips any metered key. Default model Haiku (`--model`).
- Flags: `--case <id>` (repeatable), `--samples <n>`, `--claude <path>`.
- A run writes `rows.ndjson` and `summary.json`.
- Cost: one short call per case and sample, 18 by default. First run (3 Dec 2026, Haiku): the old prompt 7/18, the prompt with the persona's name and own voice 18/18.

## Add a case

Add it to `cases.ts` with its source, the persona's id and name, what he said and her reply.
