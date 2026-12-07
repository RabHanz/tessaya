# Tessaya soul stream

Checks each soul's own episodic stream (REQ-04-097, REQ-06-048, M-145 S3): what a soul lived with a person stays its own and is felt in conversation.

- `run.ts`: memories are written as the server writes them (`episodeText`, the stream's titles and importance) and ranked as recall ranks them (word match times `recallWeight`) into the turn's `memoryBlock` under a small budget. Cases: a talk on a Tessel (before, the room loop wrote no episode of it), a milestone that fell past the twelve kept moments, how a talk felt to her (her own line), a making-up that must outrank five newer errands, and a control where Alfred is asked about Freya's moment. Arms: `stream` as built, `flat` without importance, `before` without the stream.
- `writer.ts`: the real `episodePrompt` with the soul named returns its first-person `mine` and `importance`; errands weigh little, a talk where he opened up or made up weighs 6 or more. Arm `before` is the prompt without a soul.

## Run

```sh
cd evals
pnpm tessaya-soul-stream --out runs/stream --samples 3
node tessaya-soul-stream/writer.ts --out runs/stream --samples 3
```

- It uses your `claude` login on the subscription. Default model Haiku (`--model`).
- First run (7 Dec 2026, Haiku, 3 samples): recall `stream` 12/12, `flat` 9/12, `before` 3/12; writer `soul` 9/9, `before` 3/9.
- Tessel talk (7 Dec 2026, Haiku, 3 samples): `stream` 3/3, `before` 0/3.
