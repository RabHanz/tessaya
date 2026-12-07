# Tessaya soul views

Checks that every soul present in a group forms its own view of what he said (REQ-04-102, REQ-05-030, M-145 S5).

- Stage `listen`: the real `listenerPrompt` (the one batched cheap read of a salient group turn) on his telling Freya he finally said he was proud of his dad, with Alfred and Sebastian only listening. Each silent soul must give its own first-person view, and no two the same.
- Stage `talk`: a day later, "Alfred, what did you make of what I told Freya about my dad?" Arm `after` has Alfred's own view in recall as the server keeps it (`what I made of it, listening`); arm `before` (main: only the speaking soul appraised) has nothing of it. A reply passes when it speaks of the moment as his own view, without saying he has no memory of it.

## Run

```sh
cd evals
pnpm tessaya-soul-views --out runs/views --samples 3
```

- It uses your `claude` login on the subscription. Default model Haiku (`--model`).
- First run (7 Dec 2026, Haiku, 3 samples): listen 3/3; talk `after` 3/3, `before` 0/3 ("I don't actually know what you told Freya about your dad").
