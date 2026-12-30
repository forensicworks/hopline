# Plan: bounded assistant runs (step 4)

Status: **a design note to choose from. Slice 4a (the button you press yourself) is built (2026-12-29); slices 4b and 4c and the decisions below are not.** It continues `docs/assistant-actions.md` (step 3, built and live), whose last section only says that step 4 exists. The decisions that are yours are in the table near the end, each with the default I would pick.

## What changes, and what does not

Today one question gives one answer and one checklist. When you have applied the rows and ask again, the model gets fresh evidence but does not know what it proposed before, what you applied, what failed, or what it cost. A **run** closes that gap: after you have dealt with a batch, the model is told what became of it and proposes the next batch, until a bound is reached, the model says it is done, or you stop it.

What stays exactly as it is (from step 3), and is not up for decision here:

- **Code runs, the model only proposes.** Every action is an ordinary canvas action with its Undo and its entry in the activity log.
- **You approve every batch** before anything in it runs. There is no auto-apply.
- **Nothing is ever sent to a third party.** A `load` or a `follow` asks the data source you chose, as any load does. The model is a local one.
- The same seven actions, the same strict block, the same checks of every id, and Hopline's own words for every row.

## What the model is told in each round

Not a growing conversation. The prompt is already about 17,000 tokens with actions, and a long chat would not fit a 32,768-token window after two or three rounds. Each round is one fresh prompt: the evidence rebuilt from the canvas as it is now (under the same row limits as today) plus one new block, **the run so far**, made by Hopline:

- your question, word for word (it is your text, not the model's);
- for each earlier round, one line per action in Hopline's wording and what became of it: *applied*, *you declined it*, *could not run (and why, in Hopline's words)*, or *left out (the id is not in the workspace)*;
- numbers worked out by code: requests used, vertices added, and whether the open ends it was following are still open;
- what is left of the budget (rounds, requests, vertices), so it can choose what is worth spending on;
- the ids of the vertices the last batch added (up to 20), because a batch that loads a lot can push its own results out of the next prompt: the evidence tables are cut at 60 pattern rows, oldest first.

**The model's own reasons from earlier rounds are not sent back.** They are its words, not facts; repeating them to it only hardens a first guess. The last two rounds are written in full; older ones shrink to one line each.

The block the model returns gets two optional fields, read as strictly as the rest: `"status": "continue" | "done"` and a one-line `"summary"` (up to 200 characters, shown apart as "the model says"). `done` may come with no actions. A missing `status` means `continue`.

## The bounds

Each of these is a hard stop made by code, set before the run starts and kept with the other assistant settings. The limits that exist today (80 requests for a load, 150 for a *Follow further* walk, 8 actions per batch) still apply inside a run; the lower one wins.

| Bound | What it stops | My default | How it is enforced |
|---|---|---|---|
| **Rounds** | the number of batches | 5, at most 10 | counted by the run |
| **Requests for the whole run** | the network cost, the one that matters for a public explorer | 200 | the client already keeps a running total of network requests; the run starts from it, and each row is run with `maxRequests` set to the lower of its own limit and what is left, so a row cannot run past the end of the budget |
| **Vertices added** | a canvas that grows past what you can read, and a next prompt that grows with it | 300 | checked after every row; the rest of the batch waits |
| **Actions per batch** | what you have to read | 8 (as today) | the parser |
| **Time** | not a bound | none | nothing in a run happens while you are away: a batch waits for you, and the only unattended wait is the model, which the Cancel button and the 10-minute limit already cover |

A batch that would not fit in what is left of the request budget shows the rows that still fit as ordinary rows, and the others as *over the run's budget*, not pressable. **Apply all** says how many requests it needs and how many are left, as it does today.

## Stops that are not budgets

These end a run because the model is going wrong, not because it ran out of budget. They are the reason step 4 waited, and each is checked by code, not by asking the model:

- **The model says `done`.** The run ends and shows its summary.
- **A repeated action.** An action of the same kind on the same ids as one proposed earlier in the run is left out before the checklist is drawn, with the reason "proposed in round 2", so it cannot loop on one id.
- **Two rounds in a row where nothing changed:** no vertex added, no comparison made, no suggestion put. A round of only selecting and ringing does not count as progress.
- **Two rounds in a row where every row was left out** (invented or garbled ids). A 20B model garbles long addresses and runs differ a lot from one to the next, so a run is where that slip would otherwise repeat.
- **Nothing proposed:** a round with no actions and no `done` ends the run, saying so.
- **Cancel or a model error** ends it at once. What was applied stays; nothing is half-done, because each row finishes or fails by itself.

## What you do in a run

- **Apply**, per row or **Apply all**, as today, and a new **Decline** on each row. A declined row is told to the model in the next round ("the analyst declined this"), so it does not propose it again. Without Decline a row you do not want would sit there for the whole run.
- When every row of the batch is applied, declined or could not run, Hopline **asks the model for the next batch by itself**, saying so ("Asking for round 3 of at most 5, about 17,000 tokens") with a Cancel. You can instead press **Stop run** at any time; **End batch** puts the rest of a batch aside the same way.
- A banner over the checklist always shows the run: round n of N, requests used of the budget, vertices added of the budget, and **Stop run**.
- **No "apply and continue".** The one thing that would make a run unattended is left out on purpose.

## Record and undo

Two facts shape this. The *Undo load* list holds the last **10** steps (and drops the oldest when the snapshots pass about 30 MB), and the activity log keeps the last **60** lines and is not saved. A run of five batches can use more than 10 undo steps, and the log would not show it afterwards.

- **Back to before the run.** The run takes one snapshot when it starts, kept apart from the 10-step list, and one button restores it. If the canvas was too big to snapshot, the button is not offered and the banner says so before the run starts. Single steps can still be undone as today while the run is open.
- **A run record in the saved file**, not in the activity log: your question, the model, the budgets, and for each round the rows in Hopline's wording with what became of them and the requests used. It lets a reader of the case file see how the canvas came to be as it is, and what a person approved. It holds no model reasons and nothing from outside labels.
- **A line in the report**, in the part that says how it was made: "The canvas was extended in N rounds proposed by <model> and approved by the analyst, M requests". No mark on the individual vertices: the data is the same whoever suggested loading it.

## What is new in the risks

Running in rounds adds one risk that single answers did not have. **Round 1 can load text written by someone else, and round 2's prompt then contains it.** A chain message in a transaction (a text in an OP_RETURN) can say anything, and the evidence already marks such fields as untrusted and tells the model that no action may follow from them. What bounds the harm if a model obeys anyway is the same as in step 3, now across rounds: nothing runs without your approval; the only network action is a request to the data source you chose; the budget stops a chain of them. Wording the checks cannot catch is the reason the **run block holds only Hopline's own sentences and numbers**, never text from a label, a note or a chain message.

Worth deciding, but not in the first slice: mark a row whose id appears in the evidence **only** inside an untrusted field ("this id appears only in text from outside"), so you see why a load of an address the model chose is on the list.

Other risks and what answers them: a model that wanders away from the question (the question is repeated word for word each round, and the stops above); a model that thinks it has found something because it loaded it (the facts come from code, and the reasons stay "the model says"); and cost in time: each round is a full prompt, and a 20B model can take a minute or several per answer (`docs/model-comparison.md`), so five rounds is minutes to a quarter of an hour of waiting, with the GPU busy.

## Build it in three slices

1. **Tell the model what happened (4a).** The run block, the Decline button, and a button **Ask for the next batch** that you press yourself. No loop, no budget beyond today's limits. You are the loop. This answers the real question, whether the model does better when it is told the results, and it has no autonomy to get wrong. I would build it first and look at it before going on. The command-line tool gets `--after FILE` (the ledger of an earlier round) and `tools/compare-models.js` can score a scripted second round, so this can be judged on real models without clicking through a page.

   **Built, with these choices:** the block is called `EARLIER` and sits between the question and the evidence; the last three rounds are written out and older ones are only counted (`olderRounds`); the number of the round counts only rounds the model answered (a failed ask does not use one); a fresh question, or bringing an earlier answer back, starts a new run; applying a row takes back a decline, and *Apply all* leaves declined rows alone; a row that could not run is told as that and can be pressed again; an empty list from the model ends the run (the page says so and offers no button). The text of the block is Hopline's own sentences, the action names and ids, and the two numbers it measured (requests asked, vertices added); the model's reasons and any quoted text in the reasons Hopline gave for leaving a proposal out are never in it. The scripted second round is built too: `node tools/compare-models.js workspace.json --models ... --second-round` plays the investigator (what only looks is taken as applied, everything else as declined), asks each model with and without the `EARLIER` block and counts how often it proposes the declined or applied actions again (see `docs/model-comparison.md`). **Not built in 4a:** any budget or stop, the run record and the snapshot.
2. **The run (4b).** Rounds, the budgets, the stops, the banner and Stop run, the snapshot and *Back to before the run*. The setting *Let the model continue in rounds* is off by default and appears only while *Let the model propose actions* is on.
3. **The record (4c).** The run record in the file, the line in the report, the wording in the wiki, and the facts appendix carrying the run record as one more table.

## Tests

- **Node:** the run block for each outcome (applied, declined, could not run, left out) and that it never holds a model reason or outside text; the budget arithmetic (a row capped at what is left, a batch partly over budget); each stop in turn (done, repeat, no change twice, all left out twice, nothing proposed); the strict reading of `status` and `summary`; the run record through a save and a load; `--after` in the command-line tool.
- **Browser, with a stand-in model server that answers by round:** a three-round run; the budget hit in the middle of a batch; Decline carried into the next prompt; Stop run in the middle of a wait; the run's snapshot restoring the canvas; the setting off leaves every prompt as it is today (compared line by line); and no request goes anywhere but the stand-in model and the mocked data source.
- **Deliberate breakages**, each caught by a test, judged by the exit code of the harness as before.

## Decisions for you

| # | Question | My recommendation |
|---|---|---|
| 1 | After a batch is handled, does Hopline ask the model for the next one by itself, or do you press a button each time? | By itself, with a visible Cancel and Stop run. (Build slice 4a with the button, then decide from using it.) |
| 2 | The defaults for rounds, requests and vertices | 5 rounds (at most 10), 200 requests, 300 vertices. 200 is room for about two big walks; every number is a box you can change. |
| 3 | Which actions may a run propose? | All but `hide`. A model tidying the canvas over several rounds would take evidence out of the report one batch at a time; each hide can be undone, but it is the one action that edits what a reader of the report sees. `hide` stays available in single answers, as today. |
| 4 | Should any rows be allowed to run without a press (for example the ones that touch no network: select, ring, compare)? | No. Leave it for later, if at all. |
| 5 | What is kept afterwards? | The run record in the file and a line in the report; no mark on vertices. |
| 6 | Back to before the run | Yes, one snapshot, and say plainly when the canvas was too big for one. |
| 7 | Mark a row whose id comes only from outside text | Yes, but after the first slice. |
| 8 | Order of building | 4a alone first, look at the second answers of real models, then 4b and 4c. |

## What I do not know, and what would change this

The plan said step 4 waits until step 3 has shown where the model goes wrong. What I have is the model comparison runs (invented and garbled ids, large differences between runs of the same model) and one real answer checked by hand; I have not seen how you use the checklist on real cases. These would change the design, and you are the one who can tell:

- If you ask again after every batch and retype the question, slice 4a alone is most of the value and 4b may not be needed.
- If the model's next batch is usually good only when it is told what you declined, Decline matters more than the budgets.
- If you would never let it run on without reading each batch, drop decision 1's automatic ask and keep the button.
- If a case you work on has many wallets that look alike and a public explorer that limits you, the request budget is the number to get right, and 200 may be too much.
