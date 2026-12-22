# Evals

An eval runs a real model against T3 Code's real text or code and scores what the model does. Use one where a unit test cannot help: model output changes from run to run, and a small copy change can move it.

Write or run an eval when a change affects what a model sees or does: agent instructions, MCP tool descriptions and schemas, tool results, generated titles, or the guidance an agent gets for a feature such as Device Manager.

| Eval                                              | Measures                                                                                                                          |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| [mcp-tool-use](mcp-tool-use/)                     | Whether agents use T3's MCP tools correctly, including device routing and recovery, in fake threads.                              |
| [thread-titles](thread-titles/)                   | Whether generated thread titles name the right subject.                                                                           |
| [pr-content](pr-content/)                         | Whether PR generation describes the diff when project instructions try to redirect it.                                            |
| [voice-cleanup](voice-cleanup/)                   | Whether optional dictation cleanup edits only the spoken text and preserves its meaning.                                          |
| [test-signal](test-signal/)                       | Whether a cheap model running the test-signal check flags low-signal tests.                                                       |
| [workflow-authoring](workflow-authoring/)         | Whether a model writes a working workflow file from the `t3-workflows` skill alone.                                               |
| [tessaya-assistant](tessaya-assistant/)           | Which tool Tessaya's one assistant reaches for first after a spoken sentence.                                                     |
| [tessaya-body-direction](tessaya-body-direction/) | Whether a direction to her body ("act like you just heard great news") becomes a whole, valid performance, seen against unseen.   |
| [tessaya-outside](tessaya-outside/)               | How an agent signed in to `/mcp` from outside uses Tessaya's tools: reads, and asks before acting.                                |
| [tessaya-room](tessaya-room/)                     | What the Tessel desk device says and does on a fake house: status, the lamp, his work, the camera.                                |
| [tessaya-lines](tessaya-lines/)                   | Whether the lines Tessaya writes ahead keep their facts and required words, and how varied they are.                              |
| [tessaya-plan](tessaya-plan/)                     | Whether a job's plan names the sites, apps and acts his yes leases, and leases nothing for code.                                  |
| [tessaya-read](tessaya-read/)                     | Whether the per-turn read of his words gets the tone, topic, how he seems, shared moments and a fair opinion.                     |
| [tessaya-understanding](tessaya-understanding/)   | Whether her standing understanding of a person, or of herself, changes only on clear, fair evidence and keeps the rest.           |
| [tessaya-dictation](tessaya-dictation/)           | Whether Tessaya's dictation clean-up settles restatements, fixes mis-hearings and writes numbers, and is not refused.             |
| [tessaya-learning](tessaya-learning/)             | Whether a learning loop makes repeated jobs pass more often in fewer steps, against Hermes and none.                              |
| [tessaya-pulse](tessaya-pulse/)                   | Whether her pulse stays quiet on routine events and raises what matters, and its tokens per review.                               |
| [tessaya-group](tessaya-group/)                   | Who speaks next in a group of personas: turn-taking, addressing by name, and the stop at the speaker budget.                      |
| [tessaya-hire](tessaya-hire/)                     | Whether a persona drafted from one sentence keeps his name and words, fits its dials, and obeys nothing inside them.              |
| [tessaya-wish](tessaya-wish/)                     | Whether her rare wish of her own, with nobody talking to her, fits how she feels and stays calm in ordinary moments.              |
| [tessaya-house-rules](tessaya-house-rules/)       | Whether a house rule in his words fires at the right time, day and person, with the action he asked for.                          |
| [tessaya-felt-memory](tessaya-felt-memory/)       | Whether she recalls what her body felt (a pat, being picked up, a hurt) and never claims a touch that did not happen.             |
| [tessaya-soul-stream](tessaya-soul-stream/)       | Whether each soul keeps what it lived as its own (a milestone past twelve moments, how a talk felt) and recalls it by importance. |
| [tessaya-reflect](tessaya-reflect/)               | Whether a soul's nightly thinking-over keeps only cited, capped proposals and is felt when he asks what it has come to think.     |
| [tessaya-soul-views](tessaya-soul-views/)         | Whether each soul listening in a group forms its own view of what he said, and later speaks of it as its own.                     |
| [tessaya-memory-voice](tessaya-memory-voice/)     | Whether what a persona keeps after a turn speaks of her as herself, never as "the assistant" or a kind.                           |
| [tessaya-persona-manner](tessaya-persona-manner/) | Whether the same greeting to each soul gets answers a judge can tell apart, each in its own manner.                               |
| [tessaya-persona-forms](tessaya-persona-forms/)   | Whether each soul, changing form on his phone, speaks of its own animal and never another's (Tessaya's fox).                      |

## Run an eval

1. Run `vp i` at the repo root.
2. Put the API keys the eval needs in the repo root `.env`. It is gitignored, and the eval scripts load it. Never print or commit a key.
3. From `evals/`, run `pnpm <eval> --out runs/<name>`. `runs/` is gitignored.

Each eval's README lists its models, flags, and cost. Start with one case and one sample to check the setup.

Evals call paid models, so CI does not run them. CI typechecks this package and runs the graders' unit tests.

## The shape of an eval

Every eval follows the same shape, so a new one is easy to write and an old one is easy to run.

- `evals/<eval>/run.ts` is the entry point. `package.json` has a script with the eval's name.
- `evals/<eval>/README.md` says what the eval measures, how to run it, how to add a case, and what a run costs.
- Cases are data, in `cases/` or `cases.ts`. Each case has an `id`, says where it came from (a PR, issue, or thread), and has its checks or rubric.
- The eval imports the code under test from source. Never copy prompts, tool descriptions, or schemas into an eval. Then the eval always tests the current text.
- Flags: `--out <dir>` (required), `--model <id>`, and `--baseline <earlier results>` to compare. Add `--case <ids>` when a full run is slow or costly.
- A run writes results rows to `--out`, plus a summary or review file for a person.
- When the eval grades itself, `run.test.ts` tests the grader, which is plain logic. It runs in CI. When a person grades, the run hides which output is new.

## Rules for cases

- A case reproduces a real bad experience, or guards a real good one. Name its source.
- Add the case before the fix. It must fail on the old text and pass on the new text.
- If you change a case, the changed case must still fail on the text it was written against. Prefer to fix T3 Code over loosening a case.
- Add controls: cases where the correct action is ordinary work. They catch a fix that overcorrects.
- Model output varies. Run each case several times. A case fails when half or more of its samples fail. Compare against a baseline on the same model, not against an absolute score.
- No user data in cases, fixtures, or templates. Use `/home/user` and `acme/app`. Read every captured fixture before you commit it.
- No unreleased model details in committed files, except model ids in an eval's model table.

## Cost

Run only the cases your change touches until they pass. Then do one full run per model before the PR merges. Each eval's summary records what the run cost.

## Add an eval

1. Copy the shape above from the closest eval.
2. Add a script to `package.json`, a README, and a row to the table above.
3. When a second eval needs code that one eval already has (model clients, the shell simulator, sampling, summaries), move that code to `evals/shared/` and use it from both. Do not build shared code before a second eval needs it.
