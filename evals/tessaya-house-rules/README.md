# Tessaya house rules

A rule he speaks about the house ("when the cleaner comes around 9, wake me up") is kept in his words and judged by her brain each time the house reports a matching change (M-114). This eval runs the shipped judge, `houseRulePrompt` and `RuleVerdict` in `packages/tessaya-shared/src/deviceRules.ts`, on the same `claude -p --json-schema` call `TessayaOneShot` makes, and checks that a rule fires only inside its time window, on its days and for the person it names, with the action he asked for (an alarm to wake him, `say` on the Tessel to tell him), and names no stranger when there is no picture.

It also runs `strangerMatchPrompt`: a stranger the camera sees now, in words, against strangers seen lately. A second visit by the same person is what makes her ask him whether to keep them; a new face, or someone who only shares a cart or a uniform but clearly differs, must not match.

## Run

```sh
cd evals
pnpm tessaya-house-rules --out runs/house-rules
```

`--model` (default `haiku`), `--case <id>` (repeatable), `--samples <n>` (default 3). It uses your own `claude` login. Cost: one short call per case and sample, 33 for a full run.

Cases with a camera still are covered by `DeviceTriggers.test.ts` with a fake judge; this eval has no pictures of people.

## Add a case

Add an entry to `cases.ts`: the rule, the house event and its time, whether it should fire, and the action kinds a fair person could pick.
