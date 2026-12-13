# Memory eval results

Written by `MEMORY_EVAL_RESULTS=1 vp test run src/tessaya/TessayaMemoryEval.test.ts` (apps/server), with the local model. recall@5 and MRR count the cases that expect an item; "nothing back" and "no wrong answer" count the `abstain` cases; "stale" counts blocks that held a replaced fact.

```
memory eval device (no model) 05-recall.json all: recall@5 0.648 MRR 0.611 over 9, nothing back 0/0, no wrong answer 0/0, stale 0/9
memory eval device (no model) 05-recall.json all: recall@5 0.648 MRR 0.611 over 9, nothing back 0/0, no wrong answer 0/0, stale 0/9
memory eval device (no model) 05-recall.json window: recall@5 1.000 MRR 0.750 over 2, nothing back 0/0, no wrong answer 0/0, stale 0/2
memory eval device (no model) 06-corpus.json all: recall@5 0.562 MRR 0.508 over 113, nothing back 0/9, no wrong answer 3/9, stale 0/122
memory eval device (no model) 06-corpus.json direct: recall@5 1.000 MRR 0.940 over 25, nothing back 0/0, no wrong answer 0/0, stale 0/25
memory eval device (no model) 06-corpus.json episode: recall@5 1.000 MRR 1.000 over 10, nothing back 0/0, no wrong answer 0/0, stale 0/10
memory eval device (no model) 06-corpus.json multi-hop: recall@5 0.794 MRR 0.683 over 17, nothing back 0/0, no wrong answer 0/0, stale 0/17
memory eval device (no model) 06-corpus.json negative: recall@5 n/a MRR n/a, nothing back 0/9, no wrong answer 3/9, stale 0/9
memory eval device (no model) 06-corpus.json paraphrase: recall@5 0.000 MRR 0.000 over 39, nothing back 0/0, no wrong answer 0/0, stale 0/39
memory eval device (no model) 06-corpus.json scope: recall@5 1.000 MRR 1.000 over 2, nothing back 0/0, no wrong answer 0/0, stale 0/2
memory eval device (no model) 06-corpus.json superseded: recall@5 0.650 MRR 0.512 over 20, nothing back 0/0, no wrong answer 0/0, stale 0/20
memory eval device (no model) 07-v2.json all: recall@5 1.000 MRR 0.708 over 10, nothing back 0/0, no wrong answer 0/0, stale 0/12
memory eval device (no model) 07-v2.json people: recall@5 1.000 MRR 0.514 over 6, nothing back 0/0, no wrong answer 0/0, stale 0/6
memory eval device (no model) 07-v2.json persona-day: recall@5 1.000 MRR 1.000 over 2, nothing back 0/0, no wrong answer 0/0, stale 0/2
memory eval device (no model) 07-v2.json persona: recall@5 1.000 MRR 1.000 over 2, nothing back 0/0, no wrong answer 0/0, stale 0/4
memory eval device 05-recall.json all: recall@5 0.981 MRR 0.917 over 9, nothing back 0/0, no wrong answer 0/0, stale 0/9
memory eval device 05-recall.json all: recall@5 0.981 MRR 0.917 over 9, nothing back 0/0, no wrong answer 0/0, stale 0/9
memory eval device 05-recall.json window: recall@5 1.000 MRR 0.625 over 2, nothing back 0/0, no wrong answer 0/0, stale 0/2
memory eval device 06-corpus.json all: recall@5 0.872 MRR 0.693 over 113, nothing back 0/9, no wrong answer 3/9, stale 0/122
memory eval device 06-corpus.json direct: recall@5 1.000 MRR 0.940 over 25, nothing back 0/0, no wrong answer 0/0, stale 0/25
memory eval device 06-corpus.json episode: recall@5 1.000 MRR 0.950 over 10, nothing back 0/0, no wrong answer 0/0, stale 0/10
memory eval device 06-corpus.json multi-hop: recall@5 0.912 MRR 0.814 over 17, nothing back 0/0, no wrong answer 0/0, stale 0/17
memory eval device 06-corpus.json negative: recall@5 n/a MRR n/a, nothing back 0/9, no wrong answer 3/9, stale 0/9
memory eval device 06-corpus.json paraphrase: recall@5 0.744 MRR 0.437 over 39, nothing back 0/0, no wrong answer 0/0, stale 0/39
memory eval device 06-corpus.json scope: recall@5 1.000 MRR 0.750 over 2, nothing back 0/0, no wrong answer 0/0, stale 0/2
memory eval device 06-corpus.json superseded: recall@5 0.850 MRR 0.647 over 20, nothing back 0/0, no wrong answer 0/0, stale 0/20
memory eval device 07-v2.json all: recall@5 1.000 MRR 0.725 over 10, nothing back 0/0, no wrong answer 0/0, stale 0/12
memory eval device 07-v2.json people: recall@5 1.000 MRR 0.542 over 6, nothing back 0/0, no wrong answer 0/0, stale 0/6
memory eval device 07-v2.json persona-day: recall@5 1.000 MRR 1.000 over 2, nothing back 0/0, no wrong answer 0/0, stale 0/2
memory eval device 07-v2.json persona: recall@5 1.000 MRR 1.000 over 2, nothing back 0/0, no wrong answer 0/0, stale 0/4
memory eval fused 01-preferences.json all: recall@5 1.000 MRR 1.000 over 5, nothing back 0/0, no wrong answer 0/0, stale 0/5
memory eval fused 02-projects.json all: recall@5 1.000 MRR 1.000 over 4, nothing back 0/0, no wrong answer 0/0, stale 0/5
memory eval fused 03-rules-of-memory.json all: recall@5 1.000 MRR 1.000 over 4, nothing back 0/0, no wrong answer 0/0, stale 0/5
memory eval fused 04-learnings.json all: recall@5 1.000 MRR 1.000 over 4, nothing back 0/0, no wrong answer 0/0, stale 0/5
memory eval fused 05-recall.json all: recall@5 0.976 MRR 1.000 over 7, nothing back 0/0, no wrong answer 0/0, stale 0/7
memory eval fused 06-corpus.json all: recall@5 0.872 MRR 0.693 over 113, nothing back 0/9, no wrong answer 3/9, stale 0/122
memory eval fused 06-corpus.json direct: recall@5 1.000 MRR 0.940 over 25, nothing back 0/0, no wrong answer 0/0, stale 0/25
memory eval fused 06-corpus.json episode: recall@5 1.000 MRR 0.950 over 10, nothing back 0/0, no wrong answer 0/0, stale 0/10
memory eval fused 06-corpus.json multi-hop: recall@5 0.912 MRR 0.814 over 17, nothing back 0/0, no wrong answer 0/0, stale 0/17
memory eval fused 06-corpus.json negative: recall@5 n/a MRR n/a, nothing back 0/9, no wrong answer 3/9, stale 0/9
memory eval fused 06-corpus.json paraphrase: recall@5 0.744 MRR 0.437 over 39, nothing back 0/0, no wrong answer 0/0, stale 0/39
memory eval fused 06-corpus.json scope: recall@5 1.000 MRR 0.750 over 2, nothing back 0/0, no wrong answer 0/0, stale 0/2
memory eval fused 06-corpus.json superseded: recall@5 0.850 MRR 0.647 over 20, nothing back 0/0, no wrong answer 0/0, stale 0/20
memory eval fused 07-v2.json all: recall@5 1.000 MRR 0.725 over 10, nothing back 0/0, no wrong answer 0/0, stale 0/12
memory eval fused 07-v2.json people: recall@5 1.000 MRR 0.542 over 6, nothing back 0/0, no wrong answer 0/0, stale 0/6
memory eval fused 07-v2.json persona-day: recall@5 1.000 MRR 1.000 over 2, nothing back 0/0, no wrong answer 0/0, stale 0/2
memory eval fused 07-v2.json persona: recall@5 1.000 MRR 1.000 over 2, nothing back 0/0, no wrong answer 0/0, stale 0/4
memory eval fused learning: 2/20 old facts left alive ["s-editor-old","s-retainer-old"]
memory eval keyword (no model) 01-preferences.json all: recall@5 1.000 MRR 1.000 over 5, nothing back 0/0, no wrong answer 0/0, stale 0/5
memory eval keyword (no model) 02-projects.json all: recall@5 1.000 MRR 1.000 over 4, nothing back 0/0, no wrong answer 0/0, stale 0/5
memory eval keyword (no model) 03-rules-of-memory.json all: recall@5 1.000 MRR 1.000 over 4, nothing back 0/0, no wrong answer 0/0, stale 0/5
memory eval keyword (no model) 04-learnings.json all: recall@5 1.000 MRR 1.000 over 4, nothing back 0/0, no wrong answer 0/0, stale 0/5
memory eval keyword (no model) 05-recall.json all: recall@5 0.548 MRR 0.571 over 7, nothing back 0/0, no wrong answer 0/0, stale 0/7
memory eval keyword (no model) 06-corpus.json all: recall@5 0.562 MRR 0.508 over 113, nothing back 0/9, no wrong answer 3/9, stale 0/122
memory eval keyword (no model) 06-corpus.json direct: recall@5 1.000 MRR 0.940 over 25, nothing back 0/0, no wrong answer 0/0, stale 0/25
memory eval keyword (no model) 06-corpus.json episode: recall@5 1.000 MRR 1.000 over 10, nothing back 0/0, no wrong answer 0/0, stale 0/10
memory eval keyword (no model) 06-corpus.json multi-hop: recall@5 0.794 MRR 0.683 over 17, nothing back 0/0, no wrong answer 0/0, stale 0/17
memory eval keyword (no model) 06-corpus.json negative: recall@5 n/a MRR n/a, nothing back 0/9, no wrong answer 3/9, stale 0/9
memory eval keyword (no model) 06-corpus.json paraphrase: recall@5 0.000 MRR 0.000 over 39, nothing back 0/0, no wrong answer 0/0, stale 0/39
memory eval keyword (no model) 06-corpus.json scope: recall@5 1.000 MRR 1.000 over 2, nothing back 0/0, no wrong answer 0/0, stale 0/2
memory eval keyword (no model) 06-corpus.json superseded: recall@5 0.650 MRR 0.512 over 20, nothing back 0/0, no wrong answer 0/0, stale 0/20
memory eval keyword (no model) 07-v2.json all: recall@5 1.000 MRR 0.708 over 10, nothing back 0/0, no wrong answer 0/0, stale 0/12
memory eval keyword (no model) 07-v2.json people: recall@5 1.000 MRR 0.514 over 6, nothing back 0/0, no wrong answer 0/0, stale 0/6
memory eval keyword (no model) 07-v2.json persona-day: recall@5 1.000 MRR 1.000 over 2, nothing back 0/0, no wrong answer 0/0, stale 0/2
memory eval keyword (no model) 07-v2.json persona: recall@5 1.000 MRR 1.000 over 2, nothing back 0/0, no wrong answer 0/0, stale 0/4
memory eval keyword learning: 7/20 old facts left alive ["s-standup-old","s-dentist-old","s-gym-old","s-editor-old","s-retainer-old","s-password-old","s-alarm-old"]
memory eval sweep: after 1 nights 13/20 replaced facts still alive, 0 others wrongly retired
memory eval sweep: after 5 nights 8/20 replaced facts still alive, 0 others wrongly retired
```
