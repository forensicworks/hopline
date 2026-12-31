# Comparing models

The assistant's prompts, rules and checks were tuned against one model. `tools/compare-models.js` asks several models **the same questions about the same workspace**, with the prompt the workspace itself makes, and scores every answer by code. It is how to find out which of the rules and checks help every model and which only help one.

It runs on the computer that has the model server (Ollama, LM Studio, the llama.cpp server). Only a model on this computer is accepted, as in the workspace: `localhost`, `127.0.0.1` or `::1`. Nothing about a wallet is sent to another machine. Node.js 18 or newer, and no package.

## Running it

```sh
node tools/compare-models.js --list                                  # the models the server has
node tools/compare-models.js workspace.json --models gpt-oss:20b,llama3.1:8b,qwen2.5:14b
node tools/compare-models.js workspace.json --models gpt-oss:20b,llama3.1:8b --runs 3 --actions --questions questions.txt --expect expect.json
node tools/compare-models.js workspace.json --models gpt-oss:20b --runs 3 --second-round     # what a model does when it is told what became of its first answer
```

`workspace.json` is a file made by **Export > JSON** in the workspace. Before the first run raise the context window of the server (in Ollama, `OLLAMA_CONTEXT_LENGTH=65536` if the model then still fits on the card, which `ollama ps` shows): a prompt can pass 30,000 tokens with a real case loaded, and the answer and the model's thinking need room too. A model that cannot read it all answers from the first part only, or is cut off (the summary says how large the largest prompt is, by Hopline's estimate and by the server's own count, which can be a good deal higher, and counts the answers that were cut off).

The models are asked one after the other, each question `--runs` times (the default is 1). A 20B model can take a minute or several per answer, and the first answer of each model also loads it, so a run of 3 models, 6 questions and 3 runs each is an evening, not a coffee. Try `--runs 1` and the built-in questions first. A model that is not there, or that fails, is counted as failed runs and the others go on.

| Option | Meaning |
|---|---|
| `--models a,b,c` | the models to ask, as `--list` shows them |
| `--runs N` | ask each model each question N times; a model varies from run to run, so one run is a sample and three or more says something |
| `--questions FILE` | one question per line; a line `task:next` asks for the list of next steps; `#` starts a comment. Without it: three questions that name no id (which findings first, what would make the strongest finding wrong, where the open ends lead), and the next-steps question with `--actions` |
| `--expect FILE` | phrases to look for (below) |
| `--actions` | let the models propose actions, as the workspace setting *Let the model propose actions* does, and score the block they return |
| `--second-round` | after each answer that proposed actions, tell the model what became of them and ask again (see *The second round* below). Implies `--actions`; it asks up to three times as many times |
| `--out FOLDER` | where the answers, `results.json` and `summary.md` go; by default a new folder next to the workspace file |
| `--endpoint URL` | the server; default `http://127.0.0.1:11434/v1` |
| `--stream` | ask for the answer as it is written. Node gives up on a server that sends nothing for 5 minutes, which a slow answer to a big prompt can do (the failed run then says `UND_ERR_HEADERS_TIMEOUT`); with `--stream` the words keep arriving. The answers and the scores are the same |
| `--retries N`, `--retry-wait S` | ask again, up to N times (0 to 5, default 0), after S seconds (default 5), when the connection to the server fails (refused or dropped, for example while it loads a model). Not after a timeout or an error the server sent |
| `--reasoning LEVEL` | how much a thinking model may think: `none`, `low`, `medium` or `high`, sent as `reasoning_effort` with every request. Without it nothing is sent and the model's own setting applies (see *Limiting the thinking* below) |
| `--max-rows N`, `--timeout-min N`, `--temperature X` | pattern rows in the prompt (60, as in the workspace), minutes to wait for one answer (10), sampling temperature (the workspace's, 0.2) |

## Limiting the thinking

A model that thinks can fill the whole context window before it writes a word of its answer; the run then fails with `it ran out of room while still thinking`. `--reasoning low` asks for less thinking. Run the same questions with and without it, and compare the failed runs, the invented ids and the answers themselves: less thinking may also mean a poorer answer.

```sh
node tools/compare-models.js workspace.json --models gpt-oss:20b --runs 3 --actions --stream
node tools/compare-models.js workspace.json --models gpt-oss:20b --runs 3 --actions --stream --reasoning low
```

What a level does is up to the server and the model. [Ollama's documentation](https://github.com/ollama/ollama/blob/main/docs/api/openai-compatibility.mdx) says that a level a model does not know falls back to the model's default, that a model which can only switch its thinking on or off takes any level as on and only `none` as off, and that gpt-oss cannot stop thinking, so `none` means `low` there. Neither case is an error, so look at the characters of thinking (`reply` in `results.json`) to see whether a level changed anything. `summary.md` says which level was asked for.

## What is scored

Every answer goes through the checks the workspace has, by running `tools/hopline-cli.js`:

- **Invented ids.** A transaction id or an address in the answer that is not in the workspace: made up, or copied wrongly (a 20B model garbles long addresses). The most serious slip in a forensic answer. **Copy slips** are the ones one or two characters away from a real id; **cited nothing** is an answer with no id to check, which is unsupported.
- **Cut off.** The model ran out of room and stopped mid-answer.
- **No text.** The model stopped before it wrote any answer, which counts as a failed run. The reason says why it stopped (`it ran out of room while still thinking (stop reason "length")`), with the tokens read and written and how much was thinking, where the server tells. Tokens read plus tokens written equal to the context window means the model used all of it. More room helps only a model that would have finished: one that goes on thinking uses that up too.
- **Actions** (with `--actions`, and for a `task:next` question): whether the answer holds a block of actions Hopline can read, how many of the proposals survive the checks (a made-up id, an unknown action, a vertex that is not loaded are dropped), and how many are dropped.
- **Phrases**, from `--expect`, a JSON file. Keys are question numbers (the first question is `1`); `defaults` applies to every question. Each entry lists regular expressions (case does not matter) that the answer **must contain** or **must not contain**:

```json
{
  "defaults": { "mustNotContain": ["distinct owners", "converged"] },
  "5": { "mustContain": ["57\\.282"] }
}
```

A phrase check is crude on purpose: it is for a number you know, or a claim the evidence cannot support. Whatever a model writes between `<think>` tags is not scored, only what follows.

What it does **not** score is whether the reasoning is good. It narrows a long answer down to the ones worth reading, and the answers are all in the output folder.

## The second round

*Ask for the next batch* in the workspace (see [assistant-actions.md](assistant-actions.md) and [assistant-bounded-runs.md](assistant-bounded-runs.md)) tells the model what became of the actions it proposed and asks the same question again. `--second-round` runs that step by script, so a model can be judged on it without clicking through the page.

For each first answer that holds at least one action Hopline accepts, the tool plays the investigator: the actions that only look (`select`, `ring`, `compare`) are taken as **applied** (they ask for nothing and add no vertex), every other action (`load`, `follow`, `hide`, `suggest`) as **declined**. It writes that as `q<N>-run<K>-earlier.json` (the file `prompt --after` reads, with the proposals Hopline left out and the model's quoted words cut from them) and asks the model twice:

- **told**: the first prompt with the `EARLIER` block, exactly as the workspace would make it (the command-line `prompt --after`);
- **not told**: the first prompt asked a second time, as it would be if the model were not told. This is the comparison: it shows how often the model repeats itself anyway.

Each answer is scored by the same checks as any other (invented ids, a block Hopline can read) and by three numbers about the first answer:

- **declined (applied) actions proposed again**: of the actions that were declined (applied) in the first answers of the compared runs (see below), how many the second answer proposes once more. The same kind on the same ids, or on some of them (a `select` of three ids that were selected before counts), and for a `follow` in the same direction. A model that reads what it is told should have fewer of these when told than when not told.
- **new actions**: proposals that match nothing of the first answer. It says the model moved on, not that what it proposed is good.
- **said nothing more**: an empty list (`{"actions":[]}`), which is how a model ends a run.

The repeats and the new actions are counted only over the **compared** runs, those in which both second answers hold a block Hopline can read. An answer that leaves the block out proposes nothing, and counting it as "did not repeat itself" would flatter whichever side dropped the format. *no readable block* says how many answers did, and the other columns count every answer.

The second answers are written to `q<N>-run<K>-round2-told.txt` and `-round2-not-told.txt`, and `summary.md` has a section *Second round*. What the person does here is a script: nothing is loaded, so the evidence is the same in both second prompts, and how an investigator really uses the checklist is not tested. A first answer that proposed no action is not continued. With three runs and a few questions a difference of one or two is a sample.

## What it writes

- `summary.md`: a table with a row per model (failed runs, cut off, mean seconds, runs with an invented id, phrases held, actions accepted and dropped), a **Failed runs** list (which model, how many, after how many seconds, and why, second rounds included: a model that is not pulled says `model 'x' not found`, a refused connection says so with its code), then a table per question. It is also printed.
- `results.json`: every run with its numbers; `reply` holds the stop reason, the characters of thinking and the tokens read and written (`null` where the server does not say). The thinking itself is not kept.
- `<model>/q<N>-run<K>.txt`: every answer, as the model wrote it (with `--second-round` also the `-earlier.json` file and the two second answers of each run that was continued).

It prints counts only, never an id. The answers may hold your real ids, so keep the output folder out of any repository.

## Reading the result

- Compare models on the **same workspace, questions and settings**, and run each at least three times before trusting a difference.
- A rule that helps one model and not another is a candidate to be shortened or dropped; a check that catches a slip in every model is working. Use two or three different workspaces before deciding anything: a model that wins on one case can lose on another.
- The table says who invented an id or ran out of room. It does not say who understood the question. Read the answers of the ones that look good.
