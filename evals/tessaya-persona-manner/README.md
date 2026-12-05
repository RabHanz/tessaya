# Tessaya persona manner

Checks that the same greeting to each soul gets a reply in its own manner. The judge sees each persona's role and self and the reply with names hidden, then picks who said it. A run passes when the judge names the right soul for at least four of the five. The prompt is the server's own turn header (`turnPersonaOf` and `personaLine` in `packages/tessaya-shared/src/agentPrompt.ts`).

- **Source:** on 5 Dec 2026, the phone's "Good morning <name>, how are you today?" got five near-identical replies ("I'm well today… How's your morning?").
- **Control:** `--before` drops the persona header, as the server's phone, web-bar and agent turns did before the fix.

## Run

```sh
cd evals
pnpm tessaya-persona-manner --out runs/manner
```

- It uses your `claude` login on the subscription and strips any metered key. Each soul answers on its own pack model (Sonnet or Opus). Override this with `--model`. The judge is Sonnet (`--judge`).
- Flags: `--said "<greeting with {name}>"`, `--before`, `--claude <path>`.
- A run writes `rows.ndjson` and `summary.json`.
- Cost: ten short calls. First runs (5 Dec 2026): before 1/5; the self line alone 4/5; with the temperament line 5/5 and 4/5. Onyx is the hardest to tell apart.
