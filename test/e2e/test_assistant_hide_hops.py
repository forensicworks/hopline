"""Assistant: two more actions the model may propose. `hide` takes vertices off the canvas (they stay loaded, are not in a report, and Undo brings them back); `follow` may name how many
transactions deep (up to 5), which runs the same walk as Follow further, under its limits. As with every action, nothing runs until a person presses Apply.

The model is a stand-in on 127.0.0.1:11434 (test_assistant_actions has the scene: two wallets of three transactions each; a peel chain for the walk).
"""
import json

import pytest

from chains import peel_chain, tid
from helpers import idle, open_query, settle
from test_assistant_actions import STATE, activity, ask, reply, rows, row_texts, scene, turn_on


@pytest.fixture(autouse=True)
def no_js_errors(errors):
    yield
    assert not errors, "browser reported errors: %s" % errors


def hidden(page):
    return sorted(page.evaluate("() => Array.from(" + STATE + ".hidden)"))


def shown_in_trace(page):
    return page.evaluate("() => Array.from(" + STATE + ".trace.shown)")


def button(page, i=0):
    return rows(page).nth(i).locator("button").first


def loaded_txs(page):
    return sorted(page.evaluate("() => Array.from(" + STATE + ".graph.nodes.values()).filter((n) => n.type === 'tx' && n.loaded).map((n) => n.txid)"))


# ---- hide ----------------------------------------------------------------------------------------------------------------------------------

def test_a_hide_row_is_worded_by_hopline_and_warns_that_hidden_vertices_are_not_in_a_report(fpage, mock):
    scene(fpage, mock); fpage.uncheck("#focusOn"); settle(fpage); turn_on(fpage)
    ask(fpage, reply([{"action": "hide", "ids": [tid(2), tid(3), tid(7)], "why": "<b>dust</b> outputs that clutter the picture"}]))
    assert row_texts(fpage) == ["Hide 2 vertices (2 transactions) from the canvas \u2014 1 id was left out (not loaded, or not in the workspace)"]
    r = rows(fpage).nth(0)
    assert "not drawn and are not in a report" in r.locator("[data-hide]").inner_text() and "nothing is deleted" in r.locator("[data-hide]").inner_text()
    assert "The model says: <b>dust</b> outputs that clutter the picture" in r.inner_text() and fpage.locator("#aiActionsBox b").count() == 0
    assert hidden(fpage) == [], "nothing was hidden before Apply"


def test_apply_hides_the_vertices_keeps_them_loaded_and_undo_makes_the_row_pressable_again(fpage, mock):
    scene(fpage, mock); fpage.uncheck("#focusOn"); settle(fpage); turn_on(fpage)
    n0 = fpage.evaluate("() => " + STATE + ".graph.nodes.size")
    ask(fpage, reply([{"action": "hide", "ids": [tid(2), tid(3)], "why": "the same wallet, nothing new"}]))
    button(fpage).click(); settle(fpage)
    assert hidden(fpage) == sorted(["tx:" + tid(2), "tx:" + tid(3)])
    assert fpage.evaluate("() => " + STATE + ".graph.nodes.size") == n0, "they are hidden, not removed"
    assert "Hid 2 vertices" in fpage.inner_text("#toast") and "Undo" in fpage.inner_text("#toast")
    assert "Assistant suggested: Hide 2 vertices" in activity(fpage)
    assert button(fpage).inner_text() == "Applied" and button(fpage).is_disabled()
    fpage.keyboard.press("Control+z"); settle(fpage)
    assert hidden(fpage) == []
    assert button(fpage).inner_text() == "Apply" and button(fpage).is_enabled(), "the row follows the canvas: after an Undo it can be pressed again"
    button(fpage).click(); settle(fpage)
    assert len(hidden(fpage)) == 2 and button(fpage).inner_text() == "Applied"


def test_hide_in_the_trace_takes_the_vertices_off_the_trace_and_undo_brings_them_back(tpage, mock):
    scene(tpage, mock); turn_on(tpage)
    on = [i for i in shown_in_trace(tpage) if i.startswith("tx:")]
    assert len(on) >= 2, on
    victim = on[0][3:]
    other = [i for i in on if i != on[0]][0][3:]
    ask(tpage, reply([{"action": "hide", "ids": [victim], "why": "clutter"}]))
    button(tpage).click(); settle(tpage)
    assert "tx:" + victim not in shown_in_trace(tpage) and "tx:" + other in shown_in_trace(tpage)
    assert button(tpage).inner_text() == "Applied"
    tpage.keyboard.press("Control+z"); settle(tpage)
    assert "tx:" + victim in shown_in_trace(tpage)
    assert button(tpage).inner_text() == "Apply", "the row follows the trace too"


def test_hiding_the_focused_vertex_is_refused_and_says_why_and_the_row_stays_pressable(fpage, mock):
    scene(fpage, mock); turn_on(fpage)
    focus = fpage.evaluate("() => " + STATE + ".focus")
    assert fpage.is_checked("#focusOn") and focus.startswith("tx:")
    ask(fpage, reply([{"action": "hide", "ids": [focus[3:]], "why": "to clear the view"}]))
    button(fpage).click(); settle(fpage)
    assert hidden(fpage) == []
    assert "Nothing was hidden" in fpage.inner_text("#toast") and "focused vertex" in fpage.inner_text("#toast")
    assert button(fpage).inner_text() == "Apply" and "It could not run" in rows(fpage).nth(0).inner_text()
    assert "(it could not run)" in activity(fpage)


def test_apply_all_stops_at_a_hide_that_cannot_run_and_a_hidden_row_is_not_run_twice(fpage, mock):
    scene(fpage, mock); fpage.uncheck("#focusOn"); settle(fpage); turn_on(fpage)
    ask(fpage, reply([{"action": "hide", "ids": [tid(2)], "why": "a"}, {"action": "ring", "ids": [tid(1)], "why": "b"}, {"action": "select", "ids": [tid(1)], "why": "c"}]))
    button(fpage, 0).click(); settle(fpage)
    assert hidden(fpage) == ["tx:" + tid(2)]
    all_btn = fpage.locator("#aiActionsBox [data-all]")
    assert all_btn.inner_text() == "Apply all 2", "the hide is applied already: two rows are left to run"
    all_btn.click(); settle(fpage)
    assert hidden(fpage) == ["tx:" + tid(2)], "and it was not run a second time"
    assert fpage.evaluate("() => Array.from(" + STATE + ".selected)") == ["tx:" + tid(1)]


# ---- several steps -------------------------------------------------------------------------------------------------------------------------

def chain_scene(page, mock):
    peel_chain(mock, 6)
    open_query(page, tid(10)); settle(page)


def test_a_follow_with_hops_says_how_deep_and_that_it_is_the_walk_of_follow_further(tpage, mock):
    chain_scene(tpage, mock); turn_on(tpage)
    ask(tpage, reply([{"action": "follow", "id": tid(10), "direction": "forward", "hops": 3, "why": "the trail goes on"}, {"action": "follow", "id": tid(10), "direction": "backward", "why": "one step"}]))
    texts = row_texts(tpage)
    assert texts[0] == "Follow transaction 0a0a0a…0a0a0a forward, up to 3 steps" and texts[1] == "Follow transaction 0a0a0a…0a0a0a backward"
    deep = rows(tpage).nth(0).locator("[data-deep]").inner_text()
    assert "up to 3 steps" in deep and "the same walk as Follow further" in deep and "150 requests" in deep and "Undo load" in deep
    assert rows(tpage).nth(1).locator("[data-deep]").count() == 0 and "like any load" in rows(tpage).nth(1).inner_text()
    assert "like any load" not in rows(tpage).nth(0).inner_text(), "a deep row carries its own hint, not the one of a plain load"
    cost = tpage.inner_text("#aiActionsBox [data-cost]")
    assert "2 of them ask" in cost and "the one that follows several steps may use up to 150 requests each" in cost, cost


def test_apply_follows_three_steps_while_a_plain_follow_loads_one(tpage, mock):
    chain_scene(tpage, mock); turn_on(tpage)
    assert loaded_txs(tpage) == [tid(10)]
    ask(tpage, reply([{"action": "follow", "id": tid(10), "direction": "forward", "hops": 3, "why": "the trail goes on"}]))
    button(tpage).click(); idle(tpage); settle(tpage)
    assert loaded_txs(tpage) == sorted(tid(i) for i in (10, 11, 12, 13)), "three steps deep from the first transaction"
    assert button(tpage).inner_text() == "Applied"
    assert "Assistant suggested: Follow transaction 0a0a0a…0a0a0a forward, up to 3 steps" in activity(tpage)
    assert tpage.inner_text("#toast").startswith("Followed forward 3 hops: 3 new transactions loaded")


def test_the_number_of_steps_is_the_models_own_and_not_the_default_of_the_panel(tpage, mock):
    chain_scene(tpage, mock); turn_on(tpage)
    ask(tpage, reply([{"action": "follow", "id": tid(10), "direction": "forward", "hops": 2, "why": "two steps will do"}]))
    button(tpage).click(); idle(tpage); settle(tpage)
    assert loaded_txs(tpage) == sorted(tid(i) for i in (10, 11, 12)), "two steps, although Follow further is set to three"
    assert tpage.inner_text("#toast").startswith("Followed forward 2 hops")


def test_a_backward_follow_with_hops_walks_back_along_the_inputs(tpage, mock):
    chain_scene(tpage, mock); open_query(tpage, tid(13)); settle(tpage); turn_on(tpage)
    before = loaded_txs(tpage)
    assert tid(13) in before and tid(12) not in before
    ask(tpage, reply([{"action": "follow", "id": tid(13), "direction": "backward", "hops": 2, "why": "where did it come from"}]))
    assert row_texts(tpage) == ["Follow transaction 0d0d0d\u20260d0d0d backward, up to 2 steps"]
    button(tpage).click(); idle(tpage); settle(tpage)
    after = loaded_txs(tpage)
    assert tid(12) in after and tid(11) in after and tid(14) not in after, after
    assert tpage.inner_text("#toast").startswith("Followed backward 2 hops")


def test_a_follow_with_no_hops_loads_one_step_only(tpage, mock):
    chain_scene(tpage, mock); turn_on(tpage)
    ask(tpage, reply([{"action": "follow", "id": tid(10), "direction": "forward", "why": "one step"}]))
    button(tpage).click(); idle(tpage); settle(tpage)
    assert loaded_txs(tpage) == sorted(tid(i) for i in (10, 11))


def test_hops_that_are_not_a_whole_number_from_one_to_five_are_left_out_with_the_reason(tpage, mock):
    chain_scene(tpage, mock); turn_on(tpage)
    ask(tpage, reply([{"action": "follow", "id": tid(10), "direction": "forward", "hops": 40, "why": "a crawl"}, {"action": "follow", "id": tid(10), "direction": "forward", "hops": 2.5, "why": "half"},
                      {"action": "follow", "id": tid(10), "direction": "forward", "hops": 2, "why": "two is fine"}]))
    assert row_texts(tpage) == ["Follow transaction 0a0a0a…0a0a0a forward, up to 2 steps"]
    why = [d.inner_text() for d in tpage.locator("#aiActionsBox [data-dropped]").all()]
    assert len(why) == 2 and all("hops must be a whole number from 1 to 5" in w for w in why), why
    assert loaded_txs(tpage) == [tid(10)], "nothing ran"
