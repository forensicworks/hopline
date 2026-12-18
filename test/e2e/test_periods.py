"""Marked periods: a named stretch of time (a reported incident window, a ransom demand) drawn on the time line and counted against a wallet's deposits.

The marks are the analyst's own: they are kept in the workspace and the files that carry it, never read as a finding, and every name is shown as text.
"""
import json
import re
from datetime import datetime, timezone

import pytest

from chains import tid
from conftest import ADDRESS
from helpers import idle, open_controls, open_query, settle, toast_text
from test_expand_range import drag, hist_box, opened
from test_more_history import history

W = ADDRESS
W_ID = "addr:" + W
BASE = 1650000000                 # transaction k happened at BASE + k * 600


@pytest.fixture(autouse=True)
def no_js_errors(errors):
    yield
    assert not errors, "browser reported errors: %s" % errors


def utc(k):
    return datetime.fromtimestamp(BASE + k * 600, timezone.utc).strftime("%Y-%m-%d %H:%M")


def mark(page, label, a, b):
    open_controls(page)
    page.evaluate("() => { document.getElementById('periodSection').open = true; }")
    page.fill("#periodLabel", label); page.fill("#periodFrom", a); page.fill("#periodTo", b)
    page.click("#btnPeriodAdd")
    settle(page)


def periods(page):
    return page.evaluate("() => window.__hopline.state.periods")


def select_wallet(page):
    page.evaluate("(id) => window.__hopline.setSel([id])", W_ID); settle(page)


def insp(page):
    """The details as drawn: the small labels come out in capitals, so everything is compared in lower case."""
    return page.inner_text("#inspBody").lower()


def test_a_period_is_marked_from_a_name_and_two_times_and_listed(tpage, mock):
    opened(tpage, mock)
    mark(tpage, "Incident window", utc(185), utc(190))
    p = periods(tpage)
    assert len(p) == 1 and p[0]["label"] == "Incident window" and p[0]["from"] == BASE + 185 * 600 and p[0]["to"] == BASE + 190 * 600
    assert "Incident window" in tpage.inner_text("#periodList") and utc(185) + " to " + utc(190) + " UTC" in tpage.inner_text("#periodList")
    assert tpage.inner_text("#periodCount") == "(1)"
    assert tpage.input_value("#periodLabel") == "" and tpage.input_value("#periodFrom") == "", "the form is ready for the next one"
    assert not tpage.is_visible("#periodErr")


def test_a_date_alone_covers_the_whole_day_and_enter_adds_the_period(tpage, mock):
    opened(tpage, mock)
    open_controls(tpage)
    tpage.evaluate("() => { document.getElementById('periodSection').open = true; }")
    tpage.fill("#periodLabel", "Demand"); tpage.fill("#periodFrom", "2022-04-16"); tpage.fill("#periodTo", "2022-04-17")
    tpage.press("#periodTo", "Enter"); settle(tpage)
    p = periods(tpage)[0]
    assert p["from"] == 1650067200 and p["to"] == 1650067200 + 2 * 86400 - 1, "from the start of the first day to the last second of the second"


@pytest.mark.parametrize("label,a,b,words", [
    ("", utc(185), utc(190), "name"),
    ("x", "yesterday", utc(190), "start is not a date"),
    ("x", utc(185), "", "end is not a date"),
    ("x", utc(190), utc(185), "after the start"),
])
def test_what_is_wrong_is_said_and_nothing_is_marked(tpage, mock, label, a, b, words):
    opened(tpage, mock)
    mark(tpage, label, a, b)
    assert periods(tpage) == [] and tpage.is_visible("#periodErr") and words in tpage.inner_text("#periodErr")
    assert tpage.input_value("#periodFrom") == a, "what was typed stays, to be put right"
    mark(tpage, "ok", utc(185), utc(190))
    assert len(periods(tpage)) == 1 and not tpage.is_visible("#periodErr"), "and the message goes with the next good mark"


def test_at_most_eight_and_each_can_be_removed(tpage, mock):
    opened(tpage, mock)
    mark(tpage, "empty", utc(180), utc(180))
    assert len(periods(tpage)) == 0, "a period that ends where it starts is no period"
    for i in range(8):
        mark(tpage, "p%d" % i, "2022-04-%02d" % (10 + i), "2022-04-%02d 12:00" % (10 + i))
    assert len(periods(tpage)) == 8
    mark(tpage, "one more", "2022-05-01", "2022-05-02")
    assert len(periods(tpage)) == 8 and "At most 8" in tpage.inner_text("#periodErr")
    tpage.click("#periodList button[aria-label='Remove the period p3']"); settle(tpage)
    assert [p["label"] for p in periods(tpage)] == ["p0", "p1", "p2", "p4", "p5", "p6", "p7"] and tpage.inner_text("#periodCount") == "(7)"


def test_the_time_line_draws_the_period_and_its_tooltip_names_it(tpage, mock):
    opened(tpage, mock)
    tb = tpage.evaluate("() => window.__hopline.state.tb")
    span = tb["max"] - tb["min"]
    a = datetime.fromtimestamp(tb["min"] + span * 0.30, timezone.utc).strftime("%Y-%m-%d %H:%M")
    b = datetime.fromtimestamp(tb["min"] + span * 0.60, timezone.utc).strftime("%Y-%m-%d %H:%M")
    gold = "() => { const c = document.getElementById('hist'); const x = %s; const d = c.getContext('2d').getImageData(Math.round(x * c.width), 1, 1, 1).data; return [d[0], d[1], d[2]]; }"
    before = tpage.evaluate(gold % "0.45")
    mark(tpage, "Incident window", a, b)
    after = tpage.evaluate(gold % "0.45")
    assert after != before and after[0] > before[0] and after[1] > before[1], "inside the period the time line is washed with gold: %s -> %s" % (before, after)
    box = hist_box(tpage)
    tpage.mouse.move(box["x"] + box["w"] * 0.45, box["y"] + box["h"] / 2); settle(tpage)
    tip = tpage.inner_text("#tooltip")
    assert "Marked period" in tip and "Incident window" in tip and " UTC" in tip, tip
    tpage.mouse.move(box["x"] + box["w"] * 0.90, box["y"] + box["h"] / 2); settle(tpage)
    assert "Marked period" not in tpage.inner_text("#tooltip"), "outside it the tip says nothing of it"


def test_marking_the_range_that_was_dragged_fills_in_its_times(tpage, mock):
    opened(tpage, mock)
    drag(tpage, 0.25, 0.60)
    r = tpage.evaluate("() => window.__hopline.state.expandRange")
    assert tpage.is_visible("#expandChipMark")
    tpage.click("#expandChipMark"); settle(tpage)
    assert tpage.evaluate("() => document.getElementById('periodSection').open")
    start = datetime.fromtimestamp(r["from"], timezone.utc).strftime("%Y-%m-%d %H:%M")
    assert tpage.input_value("#periodFrom") == start and re.match(r"^\d{4}-\d\d-\d\d \d\d:\d\d$", tpage.input_value("#periodTo"))
    assert periods(tpage) == [], "nothing is marked until the name is in and the button pressed"
    tpage.fill("#periodLabel", "From the line"); tpage.click("#btnPeriodAdd"); settle(tpage)
    p = periods(tpage)[0]
    assert p["from"] == (r["from"] // 60) * 60 and p["to"] >= r["to"] and p["to"] - r["to"] < 120, p


def test_a_wallets_details_count_its_deposits_before_inside_and_after(tpage, mock):
    history(mock, 25)
    open_query(tpage, W); settle(tpage)
    select_wallet(tpage)
    assert "marked periods" not in insp(tpage), "with no period there is nothing to say"
    loaded = tpage.evaluate("() => { let k = 0; window.__hopline.state.graph.edgesOf('%s').forEach(() => k++); return k; }" % W_ID)
    assert loaded == 25, "the whole history is on the page: transactions 176 to 200"
    mark(tpage, "Incident window", utc(185), utc(190)); select_wallet(tpage)
    text = insp(tpage)
    assert "marked periods" in text and "incident window (%s to %s utc)" % (utc(185), utc(190)) in text
    assert "6 deposits inside (0.00061125 btc), 9 before, 10 after." in text, "185 to 190 with both ends in: six; 176 to 184 before; 191 to 200 after"
    assert "longest stretch inside with no deposit: 10 min" in text
    assert "counts the 25 transactions of this wallet that are in the graph" in text
    assert "your own mark" in text and "not why" in text, "said plainly that a deposit inside a period proves nothing"


def test_a_payment_out_of_the_wallet_inside_the_period_is_not_a_deposit(tpage, mock):
    from chains import IN, OUT, tx
    ids = history(mock, 24)
    spend_in = IN(900, 0, "x", 7000); spend_in["prevout"]["scriptpubkey_address"] = W
    tx(mock, 500, [spend_in], [OUT("elsewhere", 6000)])
    mock.routes["/tx/" + tid(500)]["status"]["block_time"] = BASE + 187 * 600 + 300          # between two of the deposits inside the period
    mock.routes["/address/" + W + "/txs"] = [mock.routes["/tx/" + tid(500)]] + mock.routes["/address/" + W + "/txs"]
    mock.routes["/address/" + W + "/txs/chain/" + mock.routes["/address/" + W + "/txs"][-1]["txid"]] = []
    open_query(tpage, W); settle(tpage)
    mark(tpage, "Incident window", utc(185), utc(190)); select_wallet(tpage)
    text = insp(tpage)
    assert "counts the 26 transactions of this wallet that are in the graph (1 of them not loaded, so its time is unknown and it is in none of the counts)" in text, text
    assert "6 deposits inside (0.00061125 btc), 8 before, 10 after. 1 deposit with no time known" in text, "six: the payment out is a transaction of the wallet, not a deposit into it; the coin it spent came from a transaction that is not loaded\n" + text


def test_the_counts_follow_the_boundaries_inclusively(tpage, mock):
    history(mock, 25)
    open_query(tpage, W); settle(tpage)
    select_wallet(tpage)
    loaded = sorted(tpage.evaluate("""() => { const g = window.__hopline.state.graph, ks = []; g.edgesOf('%s').forEach((e) => { const t = g.nodes.get('tx:' + e.txid); if (t && t.time != null) ks.push(t.time); }); return ks; }""" % W_ID))
    assert len(loaded) >= 3, loaded
    lo, mid, hi = loaded[0], loaded[len(loaded) // 2], loaded[-1]
    f = lambda t: datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%d %H:%M")
    mark(tpage, "Exactly", f(lo), f(mid)); select_wallet(tpage)
    ins = len([t for t in loaded if lo <= t <= mid])
    aft = len([t for t in loaded if t > mid])
    assert re.search(r"%d deposits? inside[^,]*, 0 before, %d after" % (ins, aft), insp(tpage)), (insp(tpage), ins, aft)


def export_json(page, path):
    page.evaluate("() => { document.getElementById('exportMenu').open = true; }")
    with page.expect_download() as dl:
        page.click("[data-export=json]")
    dl.value.save_as(path)
    return json.loads(path.read_text(encoding="utf-8"))


def test_the_marks_travel_with_the_saved_workspace_and_leave_with_a_clear(tpage, mock, tmp_path):
    opened(tpage, mock)
    mark(tpage, "Kept", utc(185), utc(190))
    p = tmp_path / "ws.json"
    saved = export_json(tpage, p)
    assert saved["view"]["periods"] == periods(tpage) and saved["view"]["periods"][0]["label"] == "Kept"
    tpage.click("#btnClear"); tpage.click("#btnClear"); settle(tpage)
    assert periods(tpage) == [] and tpage.inner_text("#periodCount") == "", "an emptied workspace has no marks"
    tpage.set_input_files("#fileImport", str(p))
    tpage.wait_for_function("() => window.__hopline.state.periods.length === 1")
    assert periods(tpage) == saved["view"]["periods"] and "Kept" in tpage.inner_text("#periodList") and tpage.inner_text("#periodCount") == "(1)"


def test_a_file_that_was_edited_cannot_bring_in_more_than_marks(tpage, mock, tmp_path):
    opened(tpage, mock)
    p = tmp_path / "ws.json"
    saved = export_json(tpage, p)
    saved["view"]["periods"] = [
        {"id": "p9", "label": "<img src=x onerror=window.__pwned=1>" + "x" * 200, "from": BASE + 185 * 600, "to": BASE + 190 * 600},
        {"label": "no end", "from": BASE}, {"label": "backwards", "from": BASE + 5, "to": BASE}, "nonsense", None, 7]
    p.write_text(json.dumps(saved), encoding="utf-8")
    tpage.click("#btnClear"); tpage.click("#btnClear"); settle(tpage)
    tpage.set_input_files("#fileImport", str(p))
    tpage.wait_for_function("() => window.__hopline.state.periods.length > 0")
    got = periods(tpage)
    assert len(got) == 1 and len(got[0]["label"]) <= 60 and got[0]["label"].startswith("<img"), "only the one that is a period comes back, and its name is cut short"
    assert tpage.evaluate("() => window.__pwned") is None and "<img" in tpage.inner_text("#periodList"), "the name is text, never markup"
    assert tpage.locator("#periodList img").count() == 0


# ---- the report -------------------------------------------------------------------------------------------------------------------------------------------------------

def tag(page, id_, name):
    page.evaluate("([id, tag]) => { const n = window.__hopline.state.graph.nodes.get(id); HoplineTags.apply(n, { tag }); window.__hopline.refresh(); }", [id_, name])


def report(page, tmp_path):
    page.evaluate("() => { document.getElementById('exportMenu').open = true; }")
    with page.expect_download() as dl:
        page.click("[data-export=report]")
    p = tmp_path / "report.html"
    dl.value.save_as(p)
    return p, p.read_text(encoding="utf-8")


def test_the_report_counts_a_threat_wallets_deposits_against_each_period(fpage, mock, tmp_path):
    history(mock, 25)
    open_query(fpage, W); settle(fpage)
    tag(fpage, W_ID, "THREAT")
    mark(fpage, "Demand window", utc(185), utc(190))
    p, html = report(fpage, tmp_path)
    assert "<h2>Marked periods</h2>" in html and "<h3>Demand window</h3>" in html
    assert "6 deposits inside (0.00061125 BTC), 9 before, 10 after." in html
    assert '<code>' + W + '</code> <span class="hint">THREAT</span></td><td>25</td>' in html, "the wallet with its tag and the number of its transactions that are in the report"
    assert "the analyst's own mark" in html and "says when money came, not why" in html
    ev = json.loads(re.search(r'<script type="application/json" id="hopline-evidence">(.*?)</script>', html, re.S).group(1))
    assert ev["view"]["periods"][0]["label"] == "Demand window", "the marks are inside the hashed evidence too"
    import subprocess, sys, pathlib
    verify = pathlib.Path(__file__).resolve().parents[2] / "tools" / "verify_report.py"
    r = subprocess.run([sys.executable, "-I", str(verify), str(p)], capture_output=True, text=True, timeout=60)
    assert r.returncode == 0 and "OK:" in r.stdout, r.stdout + r.stderr


def test_a_trace_start_is_counted_without_a_tag_and_a_period_with_no_wallet_says_so(fpage, mock, tmp_path):
    history(mock, 25)
    open_query(fpage, W); settle(fpage)
    _, none = report(fpage, tmp_path)
    assert "Marked periods" not in none, "no period, no section"
    mark(fpage, "<script>alert(1)</script>", utc(185), utc(190))
    _, html = report(fpage, tmp_path)
    assert "6 deposits inside (0.00061125 BTC), 9 before, 10 after." in html and html.count("<code>" + W + "</code>") >= 1, "the wallet the trace starts from needs no tag"
    assert "<script>alert(1)</script>" not in html and "&lt;script&gt;alert(1)&lt;/script&gt;" in html, "the name is text in the report as it is on the page"


def test_a_period_with_no_wallet_to_count_against_says_so(fpage, tmp_path):
    from conftest import NORMAL
    open_query(fpage, NORMAL["txid"]); settle(fpage)
    mark(fpage, "Window", "2022-04-16", "2022-04-17")
    _, html = report(fpage, tmp_path)
    assert "<h2>Marked periods</h2>" in html and "<h3>Window</h3>" in html
    assert "No wallet that the trace starts from or that is tagged THREAT or VICTIM is in this report, so there are no deposits to count against it." in html
