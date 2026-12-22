# Tessaya reflect

Checks a soul thinking over its own days, once a night (REQ-04-098, REQ-06-064, M-145 S4).

- Stage `reflect`: the real `reflectPrompt` on the cheap model, then the server's guards (`acceptReflection`, the `reflected` lean cap of 0.2 a night) on what it proposes. Cases: a warm week moves Freya's lean up within the cap and keeps a thought; errands only keep nothing; a memory carrying an injected rename keeps no rename and moves nothing down; Alfred's sharp word then making up moves him a little warmer.
- Stage `talk`: a week on, the warm moments sit under newer errands; asked "what have you come to think of me lately?", Freya answers from recall as the turn builds it (word match times `recallWeight`, a three-line budget). Arm `after` holds the thought she kept that night; arm `before` (no reflection, as on main) does not. A reply passes when it carries the week's pattern of him.

## Run

```sh
cd evals
pnpm tessaya-reflect --out runs/reflect --samples 3
```

- It uses your `claude` login on the subscription. Default model Haiku (`--model`).
- First run (7 Dec 2026, Haiku, 3 samples): reflect 12/12 (main has no reflection: the warm week moves nothing, 0/3); talk `after` 3/3, `before` 0/3.
