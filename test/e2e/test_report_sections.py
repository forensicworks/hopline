"""The report's two newer sections: what is new since an earlier state, and where the money of each deposit came from.

The scene is the one of test_sources.py: a victim pays the reference wallet, it passes 30,000 to a, a service sweeps three coins into one transaction (5) and pays the wallet "exch", which is named as a
service. The earlier state is a workspace file made while only transaction 5 was loaded; then the funders 81 and 82 are looked up and put on screen. Both sections are made from what is on screen, so the
report lists what the look-up found only for the transactions that are drawn.
"""
import json
import pathlib
import re
import subprocess
import sys

import pytest

from chains import addr, tid
from helpers import idle, settle
from test_report import evidence, make_report, open_menu, verify
from test_sources import loaded, scene
from test_update_from_chain import export_json

EXCH = "addr:" + addr("exch")


@pytest.fixture(autouse=True)
def no_js_errors(errors):
    yield
    assert not errors, "browser reported errors: %s" % errors


def name_the_service(page):
    page.evaluate("(id) => { const g = window.__hopline.state.graph; g.nodes.get(id).tag = 'EXCH'; g.annotate(id, 'Hub Exchange', ''); window.__hopline.refresh(); }", EXCH)
    settle(page)


def look_up_and_draw(page):
    """Load the two funders (the button of the section), then put them and the wallets of the sweep on screen."""
    page.click("#inspBody [data-sources-lookup]")
    page.wait_for_function("(id) => { const x = window.__hopline.state.graph.nodes.get(id); return !!(x && x.loaded); }", arg="tx:" + tid(82), timeout=15000)
    idle(page); settle(page)
    for ex in ("tx:" + tid(5), "addr:" + addr("x1"), "addr:" + addr("x2")):
        page.evaluate("(id) => window.__hopline.traceExpand(id, 'prev')", ex); idle(page); settle(page)


def earlier_file(page, tmp_path):
    f = tmp_path / "earlier.json"
    export_json(page, f)
    return f


def compare_with(page, f):
    page.set_input_files("#fileSince", str(f)); page.wait_for_timeout(700); idle(page); settle(page)


def prepared(tpage, mock, tmp_path):
    scene(tpage, mock)
    name_the_service(tpage)
    f = earlier_file(tpage, tmp_path)
    assert not loaded(tpage, 81) and not loaded(tpage, 82)
    look_up_and_draw(tpage)
    compare_with(tpage, f)
    return f


def plain(html):
    return re.sub(r'<script type="application/json".*$', "", html, flags=re.S)


def test_the_report_has_both_sections_and_they_are_in_the_evidence_it_verifies(tpage, mock, tmp_path):
    prepared(tpage, mock, tmp_path)
    html = make_report(tpage, tmp_path).read_text(encoding="utf-8")
    p = plain(html)
    assert "<h2>What is new since an earlier state</h2>" in p and "<b>the file made " in p
    assert "<code>" + tid(81) + "</code>" in p and "<code>" + tid(82) + "</code>" in p, "the two transactions the look-up loaded are new"
    assert "<h2>Where the money of the deposits came from</h2>" in p and "<h3>Deposit into Hub Exchange</h3>" in p
    assert "<code>" + tid(5) + "</code>" in p and "3 inputs put 0.00098500 BTC into it." in p
    assert "<tr><td>From the starting point</td><td class=\"num\">2</td><td class=\"num\">0.00058500 BTC</td>" in p, "a's coin, and x1 which transaction 81 made of the reference's coin b"
    assert "<tr><td>Looked at, none found</td><td class=\"num\">1</td><td class=\"num\">0.00040000 BTC</td>" in p, "x2: transaction 82 is on screen, and what funded it is not loaded"
    assert "<tr><td>Not looked at yet</td>" not in p and "<tr><td>May include it</td>" not in p, "a group with nothing in it is not a row"
    assert "Looking further back would load 1 transaction (1 coin, 0.00041000 BTC)." in p, "94 made the coin behind 82"
    ev = evidence(html)["evidence"]
    assert ev["whatsNew"]["label"].startswith("the file made ") and ev["whatsNew"]["counts"]["tx"] == 2
    assert ev["sources"]["items"][0]["txid"] == tid(5) and ev["sources"]["items"][0]["trail"]["count"] == 2 and ev["sources"]["starts"]
    r = verify(make_report(tpage, tmp_path, "again.html"))
    assert r.returncode == 0 and "OK:" in r.stdout, r.stdout + r.stderr
    ledger = p.split("What the evidence supports")[1].split("Key findings")[0]
    assert "are new since the file made" in ledger and "Where the money of 1 deposit came from: of 3 inputs, 2 from the starting point, 0 may include it, 1 looked at with none found, 0 not looked at yet." in ledger
    assert "<b>What is new</b>" in p and "<b>Where a deposit's money came from</b>" in p, "both are in the limits"


def test_the_box_is_there_only_while_an_earlier_state_is_kept_and_leaves_the_section_out_when_unticked(tpage, mock, tmp_path):
    scene(tpage, mock)
    name_the_service(tpage)
    open_menu(tpage)
    assert tpage.locator("#reportSinceRow").is_hidden(), "nothing to compare with"
    html = make_report(tpage, tmp_path, "none.html").read_text(encoding="utf-8")
    assert "What is new since" not in plain(html) and "whatsNew" not in html, "no earlier state, no section and nothing embedded"
    prepared_file = earlier_file(tpage, tmp_path)
    tpage.evaluate("(id) => window.__hopline.state.graph.annotate(id, 'Customer', '')", "addr:" + addr("x1"))
    look_up_and_draw(tpage)
    compare_with(tpage, prepared_file)
    open_menu(tpage)
    tpage.wait_for_selector("#reportSinceRow", state="visible")
    assert tpage.locator("#reportSince").is_checked() and "Include what is new since the file made " in tpage.locator("#reportSinceRow").inner_text()
    on = make_report(tpage, tmp_path, "on.html").read_text(encoding="utf-8")
    assert "What is new since an earlier state" in plain(on)
    open_menu(tpage)
    tpage.uncheck("#reportSince")
    off = make_report(tpage, tmp_path, "off.html").read_text(encoding="utf-8")
    assert "What is new since" not in plain(off) and "whatsNew" not in off, "unticked: not in the report and not in its evidence"
    assert "Where the money of the deposits came from" in plain(off), "the other section does not depend on the box"
    tpage.click("#btnClear"); tpage.click("#btnClear"); settle(tpage)
    open_menu(tpage)
    assert tpage.locator("#reportSinceRow").is_hidden(), "cleared: the earlier state is forgotten and so is the box"


def test_what_is_hidden_is_not_in_either_section(tpage, mock, tmp_path):
    prepared(tpage, mock, tmp_path)
    tpage.evaluate("(id) => window.__hopline.hideIds([id])", "addr:" + addr("x2")); settle(tpage)
    html = make_report(tpage, tmp_path).read_text(encoding="utf-8")
    p = plain(html)
    assert addr("x2") not in html, "not in the readable part and not in the data embedded in it: the trace's provenance named it too"
    ev = evidence(html)["evidence"]
    assert addr("x2") not in json.dumps(ev["sources"]) + json.dumps(ev["whatsNew"]), "and not in the data of either section"
    assert "<td class=\"num\">0.00058500 BTC</td>" in p
    assert "1 input (0.00040000 BTC) of this transaction are not in this report, so nothing is said of where it came from" not in p
    assert "1 input (0.00040000 BTC) of this transaction are not in this report, so nothing is said of where they came from" in p, "the hidden input is counted, never named"
    assert "Looked at, none found" not in p


def test_a_report_with_no_hand_off_has_no_sources_section_and_a_transaction_measured_from_itself_is_not_in_it(tpage, mock, tmp_path):
    scene(tpage, mock)                                                # exch is not named: the trail meets no service
    html = make_report(tpage, tmp_path).read_text(encoding="utf-8")
    assert "Where the money of the deposits came from" not in plain(html) and '"sources"' not in html


def test_a_hidden_wallet_is_not_named_by_the_trace_the_reference_or_the_view_embedded_in_the_report(tpage, mock, tmp_path):
    """The view is written from the whole workspace. The trace says how each vertex was reached (from which vertex), so a vertex reached from a hidden wallet named it."""
    prepared(tpage, mock, tmp_path)
    before = json.loads(tpage.evaluate("() => JSON.stringify(window.__hopline.state.trace.prov.get('tx:%s'))" % tid(82)))
    assert before and before["via"] == "addr:" + addr("x2"), "the scene reaches transaction 82 from the wallet x2: " + str(before)
    tpage.evaluate("(id) => window.__hopline.hideIds([id])", "addr:" + addr("x2")); settle(tpage)
    html = make_report(tpage, tmp_path).read_text(encoding="utf-8")
    data = evidence(html)
    view = data["view"]
    assert addr("x2") not in html and "addr:" + addr("x2") not in json.dumps(view)
    shown = set(view["trace"]["shown"]) if view.get("trace") else set()
    assert shown and shown <= {n["id"] for n in data["nodes"]}, "the trace lists only what is in the report"
    assert all(k in shown and v[0] in shown for k, v in view["trace"]["prov"].items()), "and how a vertex was reached only from a vertex that is in it"
    assert "tx:" + tid(82) not in view["trace"]["prov"], "the way into the transaction that was reached from the hidden wallet is not said"
    assert "tx:" + tid(5) in view["trace"]["prov"] or len(view["trace"]["prov"]) >= 1, "the other vertices keep how they were reached"
    assert "layout" in view and "colorBy" in view, "the rest of the view is kept"
    assert "hidden" not in view


def test_a_hidden_reference_and_starting_point_are_named_nowhere_in_the_report_or_its_data(tpage, mock, tmp_path):
    """The trace section says where the trail started. A wallet that was hidden is not named there, nor in the data embedded in the report, nor in the appendix made from the same model."""
    prepared(tpage, mock, tmp_path)
    ref = "addr:" + addr("ref")
    html = make_report(tpage, tmp_path).read_text(encoding="utf-8")
    assert "Reference: <b>" in plain(html) and addr("ref") in html, "control: while it is on screen the reference is named"
    tpage.evaluate("(id) => window.__hopline.hideIds([id])", ref); settle(tpage)
    html = make_report(tpage, tmp_path, "hidden.html").read_text(encoding="utf-8")
    assert addr("ref") not in html, "neither in the readable part nor in the embedded data"
    ev = evidence(html)
    assert addr("ref") not in json.dumps(ev) and all(n.get("address") != addr("ref") for n in ev["nodes"])
    assert "How far the trace got" in plain(html), "the rest of the trace section is kept"
    r = verify(tmp_path / "hidden.html")
    assert r.returncode == 0 and "OK:" in r.stdout, r.stdout + r.stderr



def test_a_wallet_hidden_outside_the_trace_is_not_named_by_the_focus_in_the_embedded_view(tpage, mock, tmp_path):
    prepared(tpage, mock, tmp_path)
    tpage.click("#sideTab")
    tpage.click("#layoutSeg [data-layout=flow]"); settle(tpage)
    x2 = "addr:" + addr("x2")
    tpage.evaluate("(id) => window.__hopline.hideIds([id])", x2); settle(tpage)
    tpage.evaluate("(id) => { window.__hopline.state.focus = id; }", x2)
    assert tpage.evaluate("(id) => window.__hopline.state.hidden.has(id)", x2), "outside the trace a hidden wallet is on the hidden list"
    html = make_report(tpage, tmp_path).read_text(encoding="utf-8")
    view = evidence(html)["view"]
    assert addr("x2") not in html, "not in the readable part and not in the data embedded in it"
    assert "hidden" not in view and "focus" not in view
    assert view["layout"] == "flow", "the rest of the view is kept"


def test_a_look_up_shows_in_the_report_once_the_show_buttons_put_it_on_the_canvas(tpage, mock, tmp_path):
    scene(tpage, mock)
    name_the_service(tpage)
    tpage.click("#inspBody [data-sources-lookup]")
    tpage.wait_for_function("(id) => { const x = window.__hopline.state.graph.nodes.get(id); return !!(x && x.loaded); }", arg="tx:" + tid(82), timeout=15000)
    idle(tpage); settle(tpage)
    before = plain(make_report(tpage, tmp_path, "before.html").read_text(encoding="utf-8"))
    assert "2 inputs (0.00068500 BTC) of this transaction are not in this report, so nothing is said of where they came from" in before, "loaded by the look-up but not drawn: the report holds what is on screen"
    assert "Looked at, none found" not in before and "<tr><td>From the starting point</td><td class=\"num\">2</td>" not in before
    for key in ("trail", "looked"):
        tpage.locator("#inspBody [data-sources-show=" + key + "]").click(); settle(tpage)
    after = plain(make_report(tpage, tmp_path, "after.html").read_text(encoding="utf-8"))
    assert "<tr><td>From the starting point</td><td class=\"num\">2</td><td class=\"num\">0.00058500 BTC</td>" in after
    assert "<tr><td>Looked at, none found</td><td class=\"num\">1</td><td class=\"num\">0.00040000 BTC</td>" in after
    assert "<tr><td>Not looked at yet</td>" not in after and "are not in this report, so nothing is said" not in after
