"""Assistant: the model may suggest a note for a vertex. The note is kept apart from the analyst's own (a suggestion on the vertex, marked as the model's) until the analyst keeps it; kept,
it becomes part of the note and the note carries an LLM mark that stays when the text is edited and goes when the analyst says the note is theirs. A suggestion nobody kept is not in the report,
in the link, or in what the assistant is shown.

The model is a stand-in on 127.0.0.1:11434 (test_assistant_actions has the scene: two wallets of three transactions each).
"""
import json

import pytest

from chains import addr, tid
from helpers import autosaved, settle
from test_assistant import capture, copied
from test_assistant_actions import STATE, activity, ask, reply, rows, row_texts, scene, turn_on
from test_report import evidence, make_report, verify

NOTE = "Pays out again within the hour; compare with the other group."
FIXED = "ModelOnlyPhrase_7f3a"


@pytest.fixture(autouse=True)
def no_js_errors(errors):
    yield
    assert not errors, "browser reported errors: %s" % errors


def suggest(who=None, note=NOTE, why="it repeats"):
    return {"action": "suggest", "id": who or addr("aa"), "note": note, "why": why}


def node(page, nid):
    return page.evaluate("(id) => { const n = " + STATE + ".graph.nodes.get(id); return n ? JSON.parse(JSON.stringify(n)) : null; }", nid)


def apply_row(page, i=0):
    rows(page).nth(i).locator("button", has_text="Apply").click(); settle(page)


def show(page, nid):
    page.evaluate("(id) => window.__hopline.setSel([id])", nid); settle(page)


WALLET = "addr:" + addr("aa")


# ---- the row ------------------------------------------------------------------------------------------------------------------------

def test_a_suggest_row_is_worded_by_hopline_shows_the_models_note_apart_and_changes_nothing_until_applied(tpage, mock):
    scene(tpage, mock); turn_on(tpage)
    ask(tpage, reply([suggest(), suggest(tid(1), "A <b>payment</b> then change.", "first of three")]))
    texts = row_texts(tpage)
    assert texts[0] == "Suggest a note for wallet bc1qaa…xxxxxx" and texts[1].startswith("Suggest a note for transaction ") and len(texts) == 2
    first = rows(tpage).nth(0)
    assert NOTE in first.locator("[data-proposed]").inner_text() and "The model says: it repeats" in first.inner_text()
    assert NOTE not in first.locator(".acttext").inner_text(), "the sentence is Hopline's: it never holds the model's note"
    assert "Apply puts it on the vertex as a suggestion" in first.inner_text()
    assert tpage.locator("#aiActionsBox img, #aiActionsBox b").count() == 0, "a note with markup is text"
    assert "A <b>payment</b> then change." in rows(tpage).nth(1).locator("[data-proposed]").inner_text()
    assert node(tpage, WALLET).get("suggestion") is None and node(tpage, WALLET).get("note") is None, "nothing is on the vertex before Apply"
    assert first.locator("button", has_text="Keep as my note").count() == 0


def test_a_note_that_names_an_id_the_workspace_does_not_hold_is_left_out_with_its_reason(tpage, mock):
    scene(tpage, mock); turn_on(tpage)
    garbled = tid(1)[:-1] + "f"
    ask(tpage, reply([suggest(note="See " + garbled + " for the first payment."), suggest(who=tid(250), note="a vertex nobody has seen"), suggest(note="fine")]))
    assert row_texts(tpage) == ["Suggest a note for wallet bc1qaa…xxxxxx"]
    why = [d.inner_text() for d in tpage.locator("#aiActionsBox [data-dropped]").all()]
    assert "the note names an id that is not in the evidence or the workspace" in why[0]
    assert "suggest:" in why[1] and "is not in the evidence or the workspace" in why[1]


# ---- apply, keep, discard -----------------------------------------------------------------------------------------------------------

def test_apply_puts_the_note_on_the_vertex_as_a_suggestion_with_the_models_name_and_the_analysts_note_is_untouched(tpage, mock):
    scene(tpage, mock); turn_on(tpage)
    tpage.evaluate("(id) => { const n = " + STATE + ".graph.nodes.get(id); n.label = 'Payee'; n.note = 'my own words'; }", WALLET)
    ask(tpage, reply([suggest()]))
    apply_row(tpage)
    n = node(tpage, WALLET)
    assert n["suggestion"]["text"] == NOTE and n["suggestion"]["by"] == "LLM llama3.1" and n["suggestion"]["at"] > 1700000000
    assert (n["label"], n["note"], n.get("noteBy")) == ("Payee", "my own words", None), "the analyst's label and note are as they were"
    assert "Assistant suggested: Suggest a note for wallet" in activity(tpage)
    r = rows(tpage).nth(0)
    assert r.locator("button", has_text="Applied").is_disabled()
    assert "On the vertex as a suggestion, apart from your note." in r.locator("[data-state]").inner_text()
    show(tpage, WALLET)
    box = tpage.locator("#inspBody [data-suggestion]")
    assert NOTE in box.inner_text() and "LLM llama3.1" in box.inner_text() and "not in the report or in what the assistant is shown" in box.inner_text()
    assert tpage.input_value("#fNote") == "my own words", "the note box is the analyst's, not the model's"
    assert tpage.locator("#inspBody [data-noteby]").is_hidden()


def test_keep_makes_the_words_part_of_the_note_with_an_llm_mark_that_stays_through_edits_until_mark_as_mine(tpage, mock):
    scene(tpage, mock); turn_on(tpage)
    tpage.evaluate("(id) => { " + STATE + ".graph.nodes.get(id).note = 'my own words'; }", WALLET)
    ask(tpage, reply([suggest()])); apply_row(tpage); show(tpage, WALLET)
    tpage.click("#inspBody [data-suggestion] [data-keep]"); settle(tpage)
    n = node(tpage, WALLET)
    assert n["note"] == "my own words\n\n" + NOTE and n["noteBy"] == "LLM llama3.1" and n.get("suggestion") is None
    assert tpage.input_value("#fNote") == n["note"]
    by = tpage.locator("#inspBody [data-noteby]")
    assert by.is_visible() and "LLM" in by.inner_text() and "includes words written by LLM llama3.1" in by.inner_text()
    assert tpage.locator("#inspBody [data-suggestion]").count() == 0
    assert "Kept as your note" in rows(tpage).nth(0).locator("[data-state]").inner_text()
    assert "Kept a note suggested by LLM llama3.1 as your note" in activity(tpage)
    tpage.fill("#fNote", n["note"] + " And one more thing I noticed."); settle(tpage)
    assert node(tpage, WALLET)["noteBy"] == "LLM llama3.1", "editing the words does not make them the analyst's"
    tpage.click("#inspBody [data-mine]"); settle(tpage)
    n = node(tpage, WALLET)
    assert n.get("noteBy") is None and n["note"].endswith("And one more thing I noticed."), "the mark is off, the words are as they were"
    assert tpage.locator("#inspBody [data-noteby]").is_hidden()
    assert "marked as yours" in activity(tpage)


def test_emptying_a_marked_note_takes_the_mark_with_it(tpage, mock):
    scene(tpage, mock); turn_on(tpage)
    ask(tpage, reply([suggest()])); apply_row(tpage); show(tpage, WALLET)
    tpage.click("#inspBody [data-suggestion] [data-keep]"); settle(tpage)
    assert tpage.locator("#inspBody [data-noteby]").is_visible()
    tpage.fill("#fNote", ""); settle(tpage)
    assert node(tpage, WALLET).get("noteBy") is None and node(tpage, WALLET).get("note") is None
    assert tpage.locator("#inspBody [data-noteby]").is_hidden(), "the badge goes with the note"


def test_discard_throws_the_suggestion_away_and_the_row_says_so(tpage, mock):
    scene(tpage, mock); turn_on(tpage)
    ask(tpage, reply([suggest()])); apply_row(tpage)
    rows(tpage).nth(0).locator("[data-drop]").click(); settle(tpage)
    n = node(tpage, WALLET)
    assert n.get("suggestion") is None and n.get("note") is None and n.get("noteBy") is None
    assert "discarded or replaced" in rows(tpage).nth(0).locator("[data-state]").inner_text()
    assert "Discarded a note a model had suggested" in activity(tpage)
    assert tpage.locator("#inspBody [data-suggestion]").count() == 0


def test_a_suggestion_for_a_transaction_works_the_same_and_a_pasted_answer_has_no_model_name(tpage, mock):
    scene(tpage, mock); turn_on(tpage)
    ask(tpage, reply([suggest(who=tid(1), note="first of three")]))
    tpage.fill("#aiText", tpage.input_value("#aiText")); settle(tpage)                       # words typed or pasted into the box are not known to be a model's
    apply_row(tpage)
    assert node(tpage, "tx:" + tid(1))["suggestion"]["by"] == "LLM", "no name is claimed that is not known"
    show(tpage, "tx:" + tid(1))
    tpage.click("#inspBody [data-suggestion] [data-keep]"); settle(tpage)
    assert node(tpage, "tx:" + tid(1))["noteBy"] == "LLM" and node(tpage, "tx:" + tid(1))["note"] == "first of three"


# ---- where it is and is not --------------------------------------------------------------------------------------------------------------

def test_the_suggestion_and_the_mark_survive_a_reload(tpage, mock):
    scene(tpage, mock); turn_on(tpage)
    ask(tpage, reply([suggest(), suggest(who=tid(1), note="to keep")])); apply_row(tpage, 0); apply_row(tpage, 1)
    show(tpage, "tx:" + tid(1)); tpage.click("#inspBody [data-suggestion] [data-keep]"); settle(tpage)
    autosaved(tpage)
    tpage.reload(); tpage.wait_for_function("window.__hopline && window.__hopline.renderer")
    tpage.click("#restoreYes"); tpage.wait_for_function("() => window.__hopline.state.graph.nodes.size > 0"); settle(tpage)
    assert node(tpage, WALLET)["suggestion"]["text"] == NOTE and node(tpage, WALLET)["suggestion"]["by"] == "LLM llama3.1"
    assert node(tpage, "tx:" + tid(1))["noteBy"] == "LLM llama3.1" and node(tpage, "tx:" + tid(1))["note"] == "to keep"


def stored(page, nid):
    """What the autosave holds for a vertex right now (the page also saves when it is unloaded, so a reload would hide a save that never ran)."""
    autosaved(page)
    d = json.loads(page.evaluate("() => localStorage.getItem('hopline.workspace.v1')"))
    return [n for n in d["nodes"] if n["id"] == nid][0]


def reload_and_restore(page):
    autosaved(page)
    page.reload(); page.wait_for_function("window.__hopline && window.__hopline.renderer")
    page.click("#restoreYes"); page.wait_for_function("() => window.__hopline.state.graph.nodes.size > 0"); settle(page)


def test_each_step_is_saved_by_itself_apply_discard_keep_and_mark_as_mine(tpage, mock):
    scene(tpage, mock); turn_on(tpage)
    ask(tpage, reply([suggest()])); apply_row(tpage)
    assert stored(tpage, WALLET)["suggestion"]["text"] == NOTE, "an applied suggestion is saved with nothing else happening"
    show(tpage, WALLET); tpage.click("#inspBody [data-suggestion] [data-drop]"); settle(tpage)
    assert "suggestion" not in stored(tpage, WALLET), "a discarded one is gone from the saved session"
    tpage.evaluate("(id) => { " + STATE + ".graph.suggestNote(id, 'to keep', 'LLM m1', 5); window.__hopline.refresh(); }", WALLET)
    show(tpage, WALLET); tpage.click("#inspBody [data-suggestion] [data-keep]"); settle(tpage)
    s = stored(tpage, WALLET)
    assert (s["note"], s["noteBy"], s.get("suggestion")) == ("to keep", "LLM m1", None)
    show(tpage, WALLET); tpage.click("#inspBody [data-mine]"); settle(tpage)
    s = stored(tpage, WALLET)
    assert "noteBy" not in s and s["note"] == "to keep", "the words stay, the mark is off, and that is saved"
    reload_and_restore(tpage)
    assert node(tpage, WALLET).get("noteBy") is None and node(tpage, WALLET)["note"] == "to keep"


def test_what_the_assistant_is_shown_has_no_suggestion_and_marks_a_kept_note(tpage, mock):
    scene(tpage, mock); turn_on(tpage); capture(tpage)
    ask(tpage, reply([suggest(note=FIXED + " is the proposal")])); apply_row(tpage)
    tpage.click("#aiCopy"); text = copied(tpage)[-1]
    assert FIXED not in text, "a proposal nobody kept is not shown back to the model"
    show(tpage, WALLET); tpage.click("#inspBody [data-suggestion] [data-keep]"); settle(tpage)
    tpage.click("#aiCopy"); text = copied(tpage)[-1]
    ev = json.loads(text.split("<<EVIDENCE (JSON)\n")[1].split("\nEVIDENCE>>")[0])
    w = [x for x in ev["wallets"] if x["address"] == addr("aa")][0]
    assert w["note"] == FIXED + " is the proposal" and w["noteBy"] == "LLM llama3.1"
    assert any("language model wrote and the analyst kept" in n for n in ev["notes"]) and "wallets[].noteBy" in ev["untrustedFields"]


def test_the_report_marks_a_kept_note_and_leaves_a_suggestion_out_and_says_how_many(fpage, mock, tmp_path):
    tpage = fpage                                                                            # the Flow layout: a wallet is a vertex of the report (in the Trace layout it is not)
    scene(tpage, mock); tpage.uncheck("#focusOn"); settle(tpage); turn_on(tpage)
    ask(tpage, reply([suggest(note=FIXED + " kept"), suggest(who=addr("bb"), note=FIXED + " not kept")])); apply_row(tpage, 0); apply_row(tpage, 1)
    show(tpage, WALLET); tpage.click("#inspBody [data-suggestion] [data-keep]"); settle(tpage)
    p = make_report(tpage, tmp_path); html = p.read_text(encoding="utf-8")
    body = html[:html.index('<script type="application/json" id="hopline-evidence">')]
    assert FIXED + " kept <span class=\"hint\">[includes words written by LLM llama3.1, kept by the analyst]</span>" in body
    assert FIXED + " not kept" not in html, "a proposal nobody kept is neither in the report nor in its embedded data"
    assert "<b>Notes from a language model:</b> 1 note here includes words that a model on the analyst's own computer wrote and the analyst kept" in body
    assert "1 note a model suggested and the analyst did not keep is not in this report or its embedded data." in body
    nodes = {n["id"]: n for n in evidence(html)["nodes"]}
    assert nodes[WALLET]["noteBy"] == "LLM llama3.1" and "suggestion" not in nodes["addr:" + addr("bb")], "the mark is in the hashed data, the proposal is not"
    assert verify(p).returncode == 0
    assert node(tpage, "addr:" + addr("bb"))["suggestion"]["text"] == FIXED + " not kept", "making the report did not touch the workspace"


def test_a_hostile_note_is_text_everywhere_it_is_shown(tpage, mock):
    scene(tpage, mock); turn_on(tpage)
    ask(tpage, reply([suggest(note="<img src=x onerror=alert(1)> =HYPERLINK(\"http://x\")")])); apply_row(tpage); show(tpage, WALLET)
    assert tpage.locator("#inspBody img, #aiActionsBox img").count() == 0
    assert "<img src=x onerror=alert(1)>" in tpage.locator("#inspBody [data-suggestion]").inner_text()
    tpage.click("#inspBody [data-suggestion] [data-keep]"); settle(tpage)
    assert tpage.locator("#inspBody img").count() == 0 and "<img src=x" in tpage.input_value("#fNote")


def test_a_file_imported_over_a_kept_note_brings_its_own_words_with_its_own_mark_or_none(tpage, mock, tmp_path):
    scene(tpage, mock); turn_on(tpage)
    ask(tpage, reply([suggest()])); apply_row(tpage); show(tpage, WALLET)
    tpage.click("#inspBody [data-suggestion] [data-keep]"); settle(tpage)
    assert node(tpage, WALLET)["noteBy"] == "LLM llama3.1"

    def bring(note, **extra):
        f = tmp_path / ("in-%d.json" % len(list(tmp_path.iterdir())))
        f.write_text(json.dumps({"format": "hopline-workspace", "version": 1, "edges": [],
                                 "nodes": [dict({"id": WALLET, "type": "addr", "address": addr("aa"), "note": note}, **extra)]}), encoding="utf-8")
        tpage.set_input_files("#fileImport", str(f)); settle(tpage)
        return node(tpage, WALLET)

    n = bring("what a colleague wrote")
    assert n["note"] == "what a colleague wrote" and n.get("noteBy") is None, "a note from a file is not marked as a model's because the one it replaced was"
    n = bring("a colleague's draft from another model", noteBy="LLM other:7b")
    assert n["note"] == "a colleague's draft from another model" and n["noteBy"] == "LLM other:7b", "a mark in the file comes with its note"


def test_an_ids_link_carries_the_mark_with_a_note_only_when_notes_are_sent_and_never_a_suggestion(page, ctx, mock):
    from test_share_ids_extras import make
    from test_share_ids_link import open_link, payload_of
    from test_share_link import START, scene as link_scene
    link_scene(page, mock)
    page.evaluate("(id) => { const n = " + STATE + ".graph.nodes.get(id); n.note = 'words a model wrote'; n.noteBy = 'LLM m1'; "
                  + STATE + ".graph.suggestNote('addr:bc1q' + 'origin'.padEnd(20, 'x'), 'a proposal nobody kept', 'LLM m1', 1); }", START)
    without = make(page, labels=True)
    assert "LLM" not in json.dumps(payload_of(without)) and "words a model wrote" not in json.dumps(payload_of(without)), "no notes asked: neither the note nor its mark"
    link = make(page, labels=True, notes=True)
    sent = payload_of(link)
    assert [e for e in sent["l"] if len(e) == 5 and e[3] == "words a model wrote" and e[4] == "LLM m1"], sent["l"]
    assert "a proposal nobody kept" not in json.dumps(sent), "a suggestion is not in a link"
    other = open_link(ctx, link)
    got = other.evaluate("(id) => { const n = " + STATE + ".graph.nodes.get(id); return { note: n.note, noteBy: n.noteBy }; }", START)
    assert got == {"note": "words a model wrote", "noteBy": "LLM m1"}, "the reader sees the note with its mark"
