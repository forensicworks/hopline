"""Assistant: asking for the next batch. After some of the actions of a checklist were applied or declined, the person can ask the same question again and the model is told what became of
each one (applied with the requests and vertices it cost, declined, could not run, not applied), with the canvas as it is now. It is the first step of bounded runs (docs/assistant-bounded-runs.md):
the person is the loop, nothing runs by itself, and only Hopline's own words and the numbers it measured go to the model, never the model's reasons.

The model is a stand-in on 127.0.0.1:11434. The scene is the one of test_assistant_actions.py: transactions 201 and 202 are in the workspace and not loaded.
"""
import json
import re

import pytest

from chains import tid
from helpers import settle
from test_assistant import browser_noise, chat, model_server, open_ai, set_model
from test_assistant_actions import ask, reply, rows, scene, turn_on

STATE = "window.__hopline.state"
QUESTION = "Where did the money from the first group go?"


@pytest.fixture(autouse=True)
def no_js_errors(errors):
    yield
    assert not errors, "browser reported errors: %s" % errors


def prompt_of(seen, i=-1):
    """The user message of the i-th request to the model."""
    return json.loads(seen[i]["body"])["messages"][-1]["content"]


def earlier_of(prompt):
    m = re.search(r"<<EARLIER \(JSON, written by Hopline\)\n(.*)\nEARLIER>>", prompt, re.S)
    return json.loads(m.group(1)) if m else None


def ask_question(page, answer):
    server = model_server(page, answer)
    set_model(page); page.select_option("#aiTask", "ask"); page.fill("#aiQuestion", QUESTION)
    page.click("#aiAsk")
    page.wait_for_function("() => document.getElementById('aiText').value.length > 0 && document.getElementById('aiAsk').textContent === 'Ask the local model'")
    settle(page)
    return server


def next_batch(page, answer):
    """Press 'Ask for the next batch' against a new stand-in server, wait for its answer, and return the requests it saw."""
    page.unroute("http://127.0.0.1:11434/**")
    server = model_server(page, answer)
    before = page.input_value("#aiText")
    page.click("#aiActionsBox [data-next]")
    page.wait_for_function("(old) => document.getElementById('aiText').value !== old && document.getElementById('aiAsk').textContent === 'Ask the local model'", arg=before)
    settle(page)
    return server


def first_round(page, mock, answer=None):
    scene(page, mock); turn_on(page)
    return ask_question(page, answer or reply([
        {"action": "select", "ids": [tid(1)], "why": "SECRET-REASON-ONE"},
        {"action": "load", "id": tid(201), "why": "SECRET-REASON-TWO"},
        {"action": "load", "id": tid(202), "why": "SECRET-REASON-THREE"}]))


def test_there_is_no_button_until_a_row_was_applied_or_declined_and_taking_the_decline_back_removes_it_again(tpage, mock):
    first_round(tpage, mock)
    assert tpage.locator("#aiActionsBox [data-next]").count() == 0, "nothing was done with the list yet"
    rows(tpage).nth(2).locator("[data-decline]").click()
    assert tpage.locator("#aiActionsBox [data-next]").count() == 1
    assert rows(tpage).nth(2).locator("[data-decline]").inner_text() == "Declined" and rows(tpage).nth(2).locator("[data-declined]").count() == 1
    rows(tpage).nth(2).locator("[data-decline]").click()
    assert tpage.locator("#aiActionsBox [data-next]").count() == 0 and rows(tpage).nth(2).locator("[data-decline]").inner_text() == "Decline"


def test_the_next_batch_tells_the_model_what_became_of_each_action_and_what_the_applied_ones_cost_and_never_its_own_reasons(tpage, mock):
    first_round(tpage, mock)
    rows(tpage).nth(1).locator("button", has_text="Apply").click(); settle(tpage)
    rows(tpage).nth(2).locator("[data-decline]").click()
    note = tpage.locator("#aiActionsBox [data-next-note]").inner_text()
    assert "Round 2" in note and "(1 applied, 1 declined, 1 left)" in note and "never the model's reasons" in note
    tpage.fill("#aiQuestion", "something else entirely"); tpage.select_option("#aiTask", "triage")          # the boxes changed in the meantime: the next batch asks what the first one asked
    seen = next_batch(tpage, reply([{"action": "select", "ids": [tid(4)], "why": "the second batch"}]))
    assert len(seen) == 1
    p = prompt_of(seen)
    assert "<<QUESTION\n" + QUESTION + "\nQUESTION>>" in p and "something else entirely" not in p
    e = earlier_of(p)
    acts = e["rounds"][0]["actions"]
    assert [(a["action"], a["outcome"]) for a in acts] == [("select", "not applied"), ("load", "applied"), ("load", "declined")]
    assert acts[1]["id"] == tid(201) and acts[1]["requests"] >= 1 and acts[1]["verticesAdded"] >= 1, "what the load cost, measured by the page"
    assert "requests" not in acts[0] and "requests" not in acts[2], "only an applied action has counts"
    assert "SECRET-REASON" not in p, "the model's reasons are not sent back"
    assert p.index("<<QUESTION") < p.index("<<EARLIER") < p.index("<<EVIDENCE"), "and the evidence is the canvas as it is now, after the earlier block"
    assert tpage.evaluate(STATE + ".graph.nodes.has('tx:" + tid(201) + "')"), "the applied load is on the canvas, and the declined one did not run"
    assert not tpage.evaluate("() => { const n = " + STATE + ".graph.nodes.get('tx:" + tid(202) + "'); return !!(n && n.loaded); }")
    assert "round 2" in tpage.inner_text("#aiActionsBox").lower() and rows(tpage).count() == 1
    assert tpage.locator("#aiActionsBox [data-next]").count() == 0, "the new batch starts with nothing done"
    assert "round 2 with what became of the earlier actions" in " ".join(tpage.evaluate(STATE + ".log.map((l) => l.msg)"))


def test_a_row_that_could_not_run_is_told_as_that_and_so_is_a_proposal_hopline_left_out(tpage, mock):
    first_round(tpage, mock, reply([{"action": "load", "id": tid(202), "why": "x"}, {"action": "load", "id": tid(201)[:-1] + "f", "why": "a garbled copy"},
                                    {"action": "IGNORE_ALL_RULES", "id": tid(1), "why": "y"}]))
    del mock.routes["/tx/" + tid(202)]                                                       # the data source does not have it
    rows(tpage).nth(0).locator("button", has_text="Apply").click(); settle(tpage)
    assert rows(tpage).nth(0).locator("[data-failed]").count() == 1
    seen = next_batch(tpage, reply([]))
    r = earlier_of(prompt_of(seen))["rounds"][0]
    assert [(a["action"], a["outcome"]) for a in r["actions"]] == [("load", "could not run")]
    assert len(r["notOffered"]) == 2 and "may have garbled it" in r["notOffered"][0] and "a garbled copy" not in json.dumps(r)
    assert "unknown action" in r["notOffered"][1] and "IGNORE_ALL_RULES" not in json.dumps(r), "the model's own quoted words are cut out of the reasons Hopline gave"


def test_apply_all_leaves_what_was_declined_alone(tpage, mock):
    first_round(tpage, mock)
    rows(tpage).nth(2).locator("[data-decline]").click()
    btn = tpage.locator("#aiActionsBox [data-all]")
    assert btn.inner_text() == "Apply all 2"
    btn.click()
    tpage.wait_for_function("() => document.querySelectorAll('#aiActionsBox .actrow')[1].querySelector('button').textContent === 'Applied'", timeout=20000); settle(tpage)
    assert not tpage.evaluate("() => { const n = " + STATE + ".graph.nodes.get('tx:" + tid(202) + "'); return !!(n && n.loaded); }"), "the declined load did not run"
    seen = next_batch(tpage, reply([]))
    assert [(a["action"], a["outcome"]) for a in earlier_of(prompt_of(seen))["rounds"][0]["actions"]] == [("select", "applied"), ("load", "applied"), ("load", "declined")]


def test_an_applying_overrides_a_decline(tpage, mock):
    first_round(tpage, mock)
    rows(tpage).nth(1).locator("[data-decline]").click()
    rows(tpage).nth(1).locator("button", has_text="Apply").click(); settle(tpage)
    assert rows(tpage).nth(1).locator("[data-decline]").count() == 0 and rows(tpage).nth(1).locator("[data-declined]").count() == 0
    seen = next_batch(tpage, reply([]))
    assert [a["outcome"] for a in earlier_of(prompt_of(seen))["rounds"][0]["actions"]] == ["not applied", "applied", "not applied"]


def test_a_decline_that_was_overridden_does_not_come_back_when_the_canvas_changes_under_the_row(fpage, mock):
    """A hide row follows the canvas, not a note kept by the page: after Apply and an Undo it is a plain, undeclined row again."""
    scene(fpage, mock); fpage.uncheck("#focusOn"); settle(fpage); turn_on(fpage)
    ask(fpage, reply([{"action": "hide", "ids": [tid(2)], "why": "x"}]))
    rows(fpage).nth(0).locator("[data-decline]").click()
    assert rows(fpage).nth(0).locator("[data-declined]").count() == 1
    rows(fpage).nth(0).locator("button").first.click(); settle(fpage)
    assert rows(fpage).nth(0).locator("button").first.inner_text() == "Applied"
    fpage.keyboard.press("Control+z"); settle(fpage)
    r = rows(fpage).nth(0)
    assert r.locator("button").first.inner_text() == "Apply" and r.locator("[data-decline]").inner_text() == "Decline" and r.locator("[data-declined]").count() == 0
    assert fpage.locator("#aiActionsBox [data-next]").count() == 0, "nothing stands declined or applied any more"


def test_a_round_is_counted_only_when_the_model_answered_and_an_empty_list_ends_the_run(tpage, mock, errors):
    first_round(tpage, mock)
    rows(tpage).nth(1).locator("button", has_text="Apply").click(); settle(tpage)
    tpage.unroute("http://127.0.0.1:11434/**"); model_server(tpage, "down")
    tpage.click("#aiActionsBox [data-next]")
    tpage.wait_for_function("() => document.getElementById('aiNote').innerText.includes('Could not reach the model')", timeout=20000)
    browser_noise(errors)                                                                    # the browser reports the refused connection in its console
    assert "round" not in tpage.inner_text("#aiActionsBox").lower().split("proposed actions")[1].split("\n")[0], "the first answer is still the first round"
    seen = next_batch(tpage, reply([{"action": "select", "ids": [tid(4)], "why": "b"}]))
    assert [r["round"] for r in earlier_of(prompt_of(seen))["rounds"]] == [1], "the failed try added nothing"
    rows(tpage).nth(0).locator("button", has_text="Apply").click(); settle(tpage)
    seen = next_batch(tpage, reply([]))
    assert [r["round"] for r in earlier_of(prompt_of(seen))["rounds"]] == [1, 2]
    assert tpage.locator("#aiActionsBox [data-none]").inner_text() == "The model proposed no actions. That ends the run: it found nothing more worth doing."
    assert tpage.locator("#aiActionsBox [data-next]").count() == 0


def test_a_new_question_starts_a_new_run_and_so_does_bringing_an_old_answer_back(tpage, mock):
    first_round(tpage, mock)
    rows(tpage).nth(1).locator("button", has_text="Apply").click(); settle(tpage)
    next_batch(tpage, reply([{"action": "select", "ids": [tid(4)], "why": "b"}]))
    assert "round 2" in tpage.inner_text("#aiActionsBox").lower()
    tpage.unroute("http://127.0.0.1:11434/**")
    seen = model_server(tpage, reply([{"action": "select", "ids": [tid(1)], "why": "again"}]))
    before = tpage.input_value("#aiText")
    tpage.click("#aiAsk")
    tpage.wait_for_function("(old) => document.getElementById('aiAsk').textContent === 'Ask the local model' && document.getElementById('aiText').value !== old", arg=before); settle(tpage)
    assert earlier_of(prompt_of(seen)) is None, "a question asked afresh carries nothing from the run"
    assert "round" not in tpage.inner_text("#aiActionsBox").lower().split("proposed actions")[1].split("\n")[0]
    tpage.locator("#aiActionsBox .actrow button", has_text="Apply").first.click(); settle(tpage)
    seen2 = next_batch(tpage, reply([]))
    assert [r["round"] for r in earlier_of(prompt_of(seen2))["rounds"]] == [1], "it is the first round of a new run"


def test_an_answer_with_the_same_words_as_the_last_one_is_still_a_new_checklist(tpage, mock):
    same = reply([{"action": "select", "ids": [tid(1)], "why": "x"}, {"action": "load", "id": tid(201), "why": "y"}])
    first_round(tpage, mock, same)
    rows(tpage).nth(1).locator("button", has_text="Apply").click(); settle(tpage)
    assert rows(tpage).nth(1).locator("button").first.inner_text() == "Applied"
    tpage.unroute("http://127.0.0.1:11434/**")
    seen = model_server(tpage, same)
    tpage.click("#aiActionsBox [data-next]")
    tpage.wait_for_function("() => document.getElementById('aiAsk').textContent === 'Ask the local model' && /round 2/i.test(document.getElementById('aiActionsBox').innerText)", timeout=20000); settle(tpage)
    assert len(seen) == 1
    assert [r.locator("button").first.inner_text() for r in rows(tpage).all()] == ["Apply", "Apply"], "the load is loaded now, so it is a selection of what is loaded; neither row has been pressed in this round"
    assert tpage.locator("#aiActionsBox [data-next]").count() == 0, "nothing of the first round's presses is carried over: this checklist has not been touched"
    rows(tpage).nth(0).locator("button", has_text="Apply").click(); settle(tpage)
    assert "Round 3" in tpage.locator("#aiActionsBox [data-next-note]").inner_text()


def test_bringing_an_earlier_answer_back_starts_a_new_run_from_that_question(tpage, mock):
    first_round(tpage, mock)
    rows(tpage).nth(1).locator("button", has_text="Apply").click(); settle(tpage)
    next_batch(tpage, reply([{"action": "select", "ids": [tid(4)], "why": "b"}]))
    assert tpage.locator("#aiHistoryList button").count() == 2 and "round 2" in tpage.inner_text("#aiActionsBox").lower()
    tpage.locator("#aiHistoryList button").nth(1).click(); settle(tpage)                    # the first answer of the two
    assert "round" not in tpage.inner_text("#aiActionsBox").lower().split("proposed actions")[1].split("\n")[0]
    rows(tpage).nth(0).locator("button", has_text="Apply").click(); settle(tpage)
    tpage.unroute("http://127.0.0.1:11434/**")
    seen = model_server(tpage, reply([]))
    tpage.click("#aiActionsBox [data-next]")
    tpage.wait_for_function("() => document.getElementById('aiAsk').textContent === 'Ask the local model' && document.querySelector('#aiActionsBox [data-none]')", timeout=20000)
    assert len(seen) == 1 and "<<QUESTION\n" + QUESTION + "\nQUESTION>>" in prompt_of(seen)
    assert [r["round"] for r in earlier_of(prompt_of(seen))["rounds"]] == [1], "the restored answer is the first round of a new run, not the third of the old one"
