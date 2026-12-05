# Tessaya persona forms

Checks that each soul, asked on his phone to turn into its animal and back, speaks of its own animal and never another's. The prompt is the server's own turn header (`turnPersonaOf` and `personaLine`) and the Cast's own result line (`castLine`). A row passes when the reply names no other soul's animal and, turning into it, names its own. The run passes when every row does.

- **Source:** real phone, 5 Dec 2026: Freya, shown as her cat, said "I'm my animal on this phone now, the fox again"; the others narrated "the fox is gone".
- **Control:** `--before` uses the header and result line as they were before the fix (no forms line, "now shows her animal form").

## Run

```sh
cd evals
pnpm tessaya-persona-forms --out runs/forms
```

- It uses your `claude` login on the subscription. Each soul answers on its own pack model; override with `--model`. Flags: `--before`, `--claude <path>`.
- A run writes `rows.ndjson` and `summary.json`. Cost: ten short calls.
