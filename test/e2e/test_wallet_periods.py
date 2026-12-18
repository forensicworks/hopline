"""Marked periods on the wallet page: a named stretch of time drawn on the balance chart, counted against this wallet's deposits, and kept in its JSON file and report."""
import json
import re
import subprocess
import sys

import pytest

from conftest import ROOT
from helpers import wallet_export
from test_wallet_analysis import funded
from test_wallet_history import history
from test_wallet_page import goto, wpage  # noqa: F401  (the fixture is used by name)

VERIFY = ROOT / "tools" / "verify_report.py"


@pytest.fixture(autouse=True)
def no_js_errors(errors):
    yield
    assert not errors, "browser reported errors: %s" % errors


def mark(page, label, a, b):
    page.evaluate("() => { document.getElementById('periodBox').open = true; }")
    page.fill("#periodLabel", label); page.fill("#periodFrom", a); page.fill("#periodTo", b)
    page.click("#btnPeriodAdd")


def opened(page, mock):
    """25 payments, one a day from 1 March 2022 (every one a deposit), all loaded."""
    history(mock, 25); funded(mock, 25)
    goto(page)
    page.wait_for_function("() => window.__wallet.chart.pts.length === 25")


def gold(page, t):
    """The colour of the chart's plot area at moment t, near the bottom of the plot, as the canvas drew it."""
    return page.evaluate("""(t) => { const c = window.__wallet.chart, cv = document.getElementById('chart'), dpr = window.devicePixelRatio || 1;
                                      const x = c.L + (t - c.from) / (c.to - c.from) * c.pw, y = c.T + c.ph - 3;
                                      const d = cv.getContext('2d').getImageData(Math.round(x * dpr), Math.round(y * dpr), 1, 1).data; return [d[0], d[1], d[2]]; }""", t)


def test_a_period_is_listed_with_its_deposits_before_inside_and_after(wpage, mock):
    opened(wpage, mock)
    mark(wpage, "Demand window", "2022-03-05", "2022-03-09")
    text = wpage.inner_text("#periodList")
    assert "Demand window" in text and "2022-03-05 00:00 to 2022-03-09 23:59 UTC" in text
    assert "5 deposits inside (0.00080000 BTC), 4 before, 16 after." in text, text
    assert "Counts the 25 transactions of this wallet that are loaded" in text and "not why" in text
    assert wpage.inner_text("#periodCount") == "(1)" and wpage.input_value("#periodLabel") == ""


def test_a_payment_out_of_the_wallet_inside_the_period_is_not_a_deposit(wpage, mock):
    from chains import IN, OUT, tid, tx
    from conftest import ADDRESS
    history(mock, 25); funded(mock, 25)
    spend_in = IN(900, 0, "x", 7000); spend_in["prevout"]["scriptpubkey_address"] = ADDRESS
    tx(mock, 500, [spend_in], [OUT("elsewhere", 6000)])
    mock.routes["/tx/" + tid(500)]["status"]["block_time"] = 1646611200 + 3600                 # 2022-03-07 01:00 UTC, between two deposits inside the period
    mock.routes["/address/" + ADDRESS + "/txs"] = [mock.routes["/tx/" + tid(500)]] + mock.routes["/address/" + ADDRESS + "/txs"]
    goto(wpage)
    mark(wpage, "Demand window", "2022-03-05", "2022-03-09")
    text = wpage.inner_text("#periodList")
    assert "Counts the 26 transactions" in text, text
    assert "5 deposits inside (0.00080000 BTC), 4 before, 16 after." in text, "the payment out is a transaction of the wallet, not a deposit into it\n" + text


def test_the_chart_draws_the_period_and_it_goes_when_removed(wpage, mock):
    opened(wpage, mock)
    mid = wpage.evaluate("() => { const c = window.__wallet.chart; return Math.round((c.from + c.to) / 2); }")
    before = gold(wpage, mid)
    mark(wpage, "Window", wpage.evaluate("(t) => new Date((t - 86400) * 1000).toISOString().slice(0, 16).replace('T', ' ')", mid),
         wpage.evaluate("(t) => new Date((t + 86400) * 1000).toISOString().slice(0, 16).replace('T', ' ')", mid))
    after = gold(wpage, mid)
    assert after != before and after[2] < before[2] - 20, "the plot inside the period is washed with gold (less blue, a different colour): %s -> %s" % (before, after)
    wpage.click("#periodList button[aria-label='Remove the period Window']")
    assert gold(wpage, mid) == before and wpage.inner_text("#periodList") == "" and wpage.inner_text("#periodCount") == ""


def test_what_is_wrong_is_said_and_nothing_is_marked(wpage, mock):
    opened(wpage, mock)
    mark(wpage, "x", "soon", "2022-03-09")
    assert wpage.is_visible("#periodErr") and "start is not a date" in wpage.inner_text("#periodErr")
    assert wpage.evaluate("() => window.__wallet.state.periods.length") == 0
    mark(wpage, "x", "2022-03-05", "2022-03-09")
    assert not wpage.is_visible("#periodErr") and wpage.evaluate("() => window.__wallet.state.periods.length") == 1


def test_the_counts_follow_loading_more_of_the_history(wpage, mock):
    history(mock, 60); funded(mock, 60)
    goto(wpage)
    mark(wpage, "Spring", "2022-03-20", "2022-04-10")
    first = wpage.inner_text("#periodList")
    assert re.search(r"Counts the (\d+) transactions", first)
    n1 = int(re.search(r"Counts the (\d+) transactions", first).group(1))
    wpage.click("#loadAll")
    wpage.wait_for_function("() => document.getElementById('chartBanner').hidden", timeout=60000)
    n2 = int(re.search(r"Counts the (\d+) transactions", wpage.inner_text("#periodList")).group(1))
    assert n2 == 60 > n1, (n1, n2)
    assert "inside" in wpage.inner_text("#periodList")


def test_the_marks_are_in_the_json_file_and_the_report(wpage, mock, tmp_path):
    opened(wpage, mock)
    mark(wpage, "Demand window", "2022-03-05", "2022-03-09")
    wpage.click("#exportMenu summary")
    with wpage.expect_download(timeout=60000) as dl:
        wallet_export(wpage, "json")
    j = tmp_path / "w.json"; dl.value.save_as(j)
    saved = json.loads(j.read_text(encoding="utf-8"))
    assert saved["view"]["periods"] == wpage.evaluate("() => window.__wallet.state.periods") and saved["view"]["periods"][0]["label"] == "Demand window"
    if not wpage.evaluate("() => document.getElementById('exportMenu').open"):
        wpage.click("#exportMenu summary")
    with wpage.expect_download(timeout=60000) as dl:
        wallet_export(wpage, "report")
    r = tmp_path / "w.html"; dl.value.save_as(r)
    html = r.read_text(encoding="utf-8")
    assert "<h2>Marked periods</h2>" in html and "<h3>Demand window</h3>" in html and "5 deposits inside (0.00080000 BTC), 4 before, 16 after." in html
    v = subprocess.run([sys.executable, "-I", str(VERIFY), str(r)], capture_output=True, text=True, timeout=60)
    assert v.returncode == 0 and "OK:" in v.stdout, v.stdout + v.stderr


def test_without_a_mark_the_files_say_nothing_of_periods(wpage, mock, tmp_path):
    opened(wpage, mock)
    wpage.click("#exportMenu summary")
    with wpage.expect_download(timeout=60000) as dl:
        wallet_export(wpage, "json")
    j = tmp_path / "w.json"; dl.value.save_as(j)
    saved = json.loads(j.read_text(encoding="utf-8"))
    assert "periods" not in (saved.get("view") or {})
