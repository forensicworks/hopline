"""A workspace name goes in front of the name of every file the page saves, is saved with the workspace, and stays out of the report and out of links.

Nothing here is a real case.
"""
import json
import re

import pytest

from chains import IN, OUT, tid, tx
from helpers import idle, open_query, settle


@pytest.fixture(autouse=True)
def no_js_errors(errors):
    yield
    assert not errors, "browser reported errors: %s" % errors


def scene(page, mock):
    tx(mock, 1, [IN(90, 0, "victim", 70000)], [OUT("ref", 60000), OUT("z", 9800)])
    open_query(page, tid(1)); settle(page)


def menu(page):
    page.evaluate("() => { document.getElementById('exportMenu').open = true; }")


def saved_as(page, tmp_path, selector, name="out"):
    menu(page)
    with page.expect_download() as dl:
        page.click(selector)
    p = tmp_path / name
    dl.value.save_as(p)
    return dl.value.suggested_filename, p


def test_the_name_goes_in_front_of_every_file_name_and_the_box_shows_what_it_makes(tpage, mock, tmp_path):
    scene(tpage, mock); menu(tpage)
    assert re.search(r"client_hopline-\d{8}-\d{4}\.json", tpage.inner_text("#wsNameHint")), "before a name is given the box shows how it would look"
    for sel, tail in (("[data-export=json]", r"\.json"), ("[data-export=csv-nodes]", r"-nodes\.csv"), ("[data-export=csv-edges]", r"-edges\.csv"), ("[data-export=graphml]", r"\.graphml")):
        name, _ = saved_as(tpage, tmp_path, sel)
        assert re.fullmatch(r"hopline-\d{8}-\d{4}" + tail, name), "no name, the plain name: " + name
    menu(tpage); tpage.fill("#wsName", "Acme Corp / case 7"); menu(tpage)
    assert "Acme_Corp_case_7_hopline-" in tpage.inner_text("#wsNameHint") and "replaced" in tpage.inner_text("#wsNameHint"), tpage.inner_text("#wsNameHint")
    for sel, tail in (("[data-export=json]", r"\.json"), ("[data-export=csv-nodes]", r"-nodes\.csv"), ("[data-export=csv-edges]", r"-edges\.csv"), ("[data-export=graphml]", r"\.graphml"), ("[data-export=png]", r"\.png")):
        name, _ = saved_as(tpage, tmp_path, sel)
        assert re.fullmatch(r"Acme_Corp_case_7_hopline-\d{8}-\d{4}" + tail, name), name
    name, _ = saved_as(tpage, tmp_path, "[data-export=report]")
    assert re.fullmatch(r"Acme_Corp_case_7_hopline-report-\d{8}-\d{4}\.html", name), name


def test_a_space_can_be_typed_in_the_name(tpage, mock):
    scene(tpage, mock); menu(tpage)
    tpage.click("#wsName"); tpage.keyboard.type("Acme Corp")
    assert tpage.input_value("#wsName") == "Acme Corp", "typing is not cut at the space"


def test_the_name_is_saved_with_the_workspace_and_comes_back_with_it_but_is_not_in_the_report_or_a_link(tpage, mock, tmp_path):
    scene(tpage, mock); menu(tpage)
    tpage.fill("#wsName", "client"); settle(tpage); tpage.wait_for_timeout(1200)
    saved = tpage.evaluate("() => localStorage.getItem('hopline.workspace.v1') || ''")
    assert json.loads(saved)["view"]["name"] == "client", "the saved session carries it"
    _, p = saved_as(tpage, tmp_path, "[data-export=json]", "ws.json")
    assert json.loads(p.read_text(encoding="utf-8"))["view"]["name"] == "client"
    _, rep = saved_as(tpage, tmp_path, "[data-export=report]", "report.html")
    assert "client" not in re.sub(r"<script type=\"application/json\"[\s\S]*$", "", rep.read_text(encoding="utf-8")).replace("client_", ""), "not in the readable report"
    assert '"name":"client"' not in rep.read_text(encoding="utf-8").replace(" ", ""), "nor in the embedded evidence"
    menu(tpage)
    tpage.click("[data-export=link]"); settle(tpage)
    link = tpage.input_value("#shareOut")
    assert "workspace.html#s1/" in link, link[:80]
    opened = tpage.evaluate("async (h) => JSON.stringify(await window.HoplineShare.decode(h))", "#" + link.split("#", 1)[1])
    where = [opened[max(0, m.start() - 60):m.end() + 40] for m in re.finditer("client", opened)]
    assert not where and 'layout' in opened, "a link is made from the picture only: %s" % where
    tpage.click("#btnClear"); tpage.click("#btnClear"); settle(tpage)
    assert tpage.evaluate("() => window.__hopline.state.wsName") == "" and tpage.input_value("#wsName") == "", "the next case is not the name of this one"
    tpage.set_input_files("#fileImport", str(p)); settle(tpage)
    assert tpage.evaluate("() => window.__hopline.state.wsName") == "client" and tpage.input_value("#wsName") == "client", "the file brings its name back"


def test_undo_clear_brings_the_name_back_and_an_import_does_not_replace_one_that_was_typed(tpage, mock, tmp_path):
    scene(tpage, mock); menu(tpage)
    tpage.fill("#wsName", "client"); settle(tpage)
    tpage.click("#btnClear"); tpage.click("#btnClear"); settle(tpage)
    assert tpage.evaluate("() => window.__hopline.state.wsName") == ""
    tpage.click("#btnUndoLoad"); settle(tpage)
    assert tpage.evaluate("() => window.__hopline.state.wsName") == "client" and tpage.input_value("#wsName") == "client", "Undo clear puts it back"


def test_a_file_does_not_replace_a_name_that_was_typed_first(tpage, mock, tmp_path):
    scene(tpage, mock); menu(tpage)
    tpage.fill("#wsName", "client"); settle(tpage)
    _, p = saved_as(tpage, tmp_path, "[data-export=json]", "ws.json")
    tpage.click("#btnClear"); tpage.click("#btnClear"); settle(tpage)
    menu(tpage); tpage.fill("#wsName", "other")
    tpage.set_input_files("#fileImport", str(p)); settle(tpage)
    assert tpage.evaluate("() => window.__hopline.state.wsName") == "other", "what was typed stays"
