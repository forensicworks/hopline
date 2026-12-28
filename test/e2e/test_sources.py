"""Where a transaction's money came from: the section in its details that sorts each input by what the loaded transactions say about its coin, and loads the ones nobody has looked at.

A victim pays the reference wallet 60,000 sat. It passes 30,000 to a and 29,000 to b. A service sweeps three coins into one transaction (5): a's coin, a coin x1 that transaction 81 made out of b's
coin (28,500), and a coin x2 that transaction 82 made out of money from somewhere else (40,000, made out of money that 94 made). Only 5 is loaded at the start: 81 and 82 are not.
"""
import pytest

from chains import IN, OUT, addr, tid, tx
from helpers import idle, open_query, selected, settle, toast_text


@pytest.fixture(autouse=True)
def no_js_errors(errors):
    yield
    assert not errors, "browser reported errors: %s" % errors


def fix_fee(mock, n):
    r = mock.routes["/tx/" + tid(n)]
    r["fee"] = sum(v["prevout"]["value"] for v in r["vin"]) - sum(o["value"] for o in r["vout"])


def scene(page, mock, reference=True, max_req=None):
    tx(mock, 1, [IN(90, 0, "victim", 70000)], [OUT("ref", 60000), OUT("victim", 9800)], spent={0: 2})
    tx(mock, 2, [IN(1, 0, "ref", 60000)], [OUT("a", 30000), OUT("b", 29000)], spent={0: 5, 1: 81})
    tx(mock, 81, [IN(2, 1, "b", 29000)], [OUT("x1", 28500)], spent={0: 5})
    tx(mock, 82, [IN(94, 0, "y", 41000)], [OUT("x2", 40000)], spent={0: 5})
    tx(mock, 94, [IN(95, 0, "w", 42000)], [OUT("y", 41000)], spent={0: 82})
    tx(mock, 5, [IN(2, 0, "a", 30000), IN(81, 0, "x1", 28500), IN(82, 0, "x2", 40000)], [OUT("exch", 98000)])
    for n in (1, 2, 5, 81, 82, 94):
        fix_fee(mock, n)
    open_query(page, tid(1)); settle(page)
    for ex in ("tx:" + tid(1), "addr:" + addr("ref"), "addr:" + addr("a")):
        page.evaluate("(id) => window.__hopline.traceExpand(id, 'next')", ex); idle(page); settle(page)
    if reference:
        page.evaluate("(ids) => window.__hopline.setSel(ids)", ["addr:" + addr("ref")]); settle(page)
        page.click("#inspBody .relbtn[data-use-ref]"); settle(page)
    if max_req:
        page.evaluate("(n) => { window.__hopline.state.auto.maxReq = n; }", max_req)
    page.evaluate("(ids) => window.__hopline.setSel(ids)", ["tx:" + tid(5)]); settle(page)


def section(page):
    return page.locator("#inspBody [data-sources]")


def text(page):
    return section(page).inner_text()


def loaded(page, n):
    return page.evaluate("(id) => { const x = window.__hopline.state.graph.nodes.get(id); return !!(x && x.loaded); }", "tx:" + tid(n))


def test_the_inputs_are_sorted_and_what_nobody_looked_at_is_said_so(tpage, mock):
    scene(tpage, mock)
    assert not loaded(tpage, 81) and not loaded(tpage, 82)
    t = text(tpage)
    assert "WHERE ITS MONEY CAME FROM" in t.upper()
    assert "3 inputs put 0.00098500 BTC into this transaction." in t
    assert "From the starting point · 1 input · 0.00030000 BTC" in t
    assert "Not looked at yet · 2 inputs · 0.00068500 BTC" in t
    assert "Looked at" not in t and "May include" not in t, "what is not there is not listed"
    assert '"not looked at" is not "not from there"' in t
    assert tpage.locator("#inspBody [data-sources-lookup]").inner_text() == "Look up 2 transactions"


def test_looking_them_up_asks_for_the_transactions_only_and_moves_inputs_between_the_groups(tpage, mock):
    scene(tpage, mock)
    mock.requests.clear()
    tpage.click("#inspBody [data-sources-lookup]")
    tpage.wait_for_function("() => /From the starting point: 2 inputs/.test(document.getElementById('toast').textContent)", timeout=15000); idle(tpage); settle(tpage)
    asked = sorted(p for _, p in mock.requests)
    assert asked == sorted(["/tx/" + tid(81), "/tx/" + tid(82)]), asked
    assert loaded(tpage, 81) and loaded(tpage, 82)
    assert "From the starting point: 2 inputs (1 before); may include it: 0 (0); not looked at yet: 0 (2)." in toast_text(tpage)
    t = text(tpage)
    assert "From the starting point · 2 inputs · 0.00058500 BTC" in t, t
    assert "Looked at, none found · 1 input · 0.00040000 BTC" in t
    assert "Not looked at yet" not in t
    assert tpage.locator("#inspBody [data-sources-lookup]").inner_text() == "Look one step further back: 1 transaction"
    # one more step back: 94, which made the coin 82 spent
    tpage.click("#inspBody [data-sources-lookup]")
    tpage.wait_for_function("(id) => { const x = window.__hopline.state.graph.nodes.get(id); return !!(x && x.loaded); }", arg="tx:" + tid(94), timeout=15000); idle(tpage); settle(tpage)
    assert "Looked at, none found · 1 input · 0.00040000 BTC" in text(tpage)
    assert tpage.locator("#inspBody [data-sources-lookup]").inner_text() == "Look one step further back: 1 transaction", "the coin behind it is not looked at either"


def test_a_search_that_stops_at_its_depth_says_so_where_loaded_transactions_go_on_further(tpage, mock):
    scene(tpage, mock)
    # the page searches 12 steps back; the world here is too short to reach that, so the search is told to stop after one step
    tpage.evaluate("() => { const of = window.HoplineSources.of; window.HoplineSources.of = (g, t, o) => of(g, t, Object.assign({}, o, { depth: 1 })); }")
    tpage.click("#inspBody [data-sources-lookup]")
    tpage.wait_for_function("() => /From the starting point: 2 inputs/.test(document.getElementById('toast').textContent)", timeout=15000); idle(tpage); settle(tpage)
    assert "Looked at, none found · 1 input · 0.00040000 BTC" in text(tpage)
    assert tpage.locator("#inspBody [data-sources-deeper]").count() == 0, "94 is not loaded: the search ended where the loaded transactions end"
    tpage.click("#inspBody [data-sources-lookup]")
    tpage.wait_for_function("(id) => { const x = window.__hopline.state.graph.nodes.get(id); return !!(x && x.loaded); }", arg="tx:" + tid(94), timeout=15000); idle(tpage); settle(tpage)
    note = tpage.locator("#inspBody [data-sources-deeper]")
    assert note.count() == 1
    assert note.inner_text() == "1 input of those looked at has loaded transactions further back than the 1 step searched: the search stopped there, not at the end of what is loaded."


def test_the_request_limit_cuts_the_look_up_and_the_button_says_so(tpage, mock):
    scene(tpage, mock, max_req=1)
    assert tpage.locator("#inspBody [data-sources-lookup]").inner_text() == "Look up 1 transaction of 2"
    mock.requests.clear()
    tpage.click("#inspBody [data-sources-lookup]")
    tpage.wait_for_function("() => /From the starting point/.test(document.getElementById('toast').textContent)", timeout=15000); idle(tpage); settle(tpage)
    assert [p for _, p in mock.requests if p.startswith("/tx/")] == ["/tx/" + tid(82)], "the biggest coin first (x2 is 40,000)"
    assert loaded(tpage, 82) and not loaded(tpage, 81)
    assert "Not looked at yet · 1 input · 0.00028500 BTC" in text(tpage)
    assert "1 more transaction lies further back, beyond the ones above." in text(tpage), "transaction 94 made the coin behind 82's input"


def test_a_row_selects_the_wallets_of_its_inputs_that_are_on_screen(tpage, mock):
    scene(tpage, mock)
    tpage.locator("#inspBody [data-sources-group=trail]").click(); settle(tpage)
    assert selected(tpage) == ["addr:" + addr("a")]
    tpage.evaluate("(ids) => window.__hopline.setSel(ids)", ["tx:" + tid(5)]); settle(tpage)
    tpage.locator("#inspBody [data-sources-group=open]").click(); settle(tpage)
    assert "None of the input wallets (not looked at yet) is on screen" in toast_text(tpage), "the wallets of the other two inputs are not drawn yet"
    page_ids = ["addr:" + addr("x1"), "addr:" + addr("x2")]
    tpage.evaluate("(id) => window.__hopline.traceExpand(id, 'prev')", "tx:" + tid(5)); idle(tpage); settle(tpage)
    tpage.evaluate("(ids) => window.__hopline.setSel(ids)", ["tx:" + tid(5)]); settle(tpage)
    tpage.locator("#inspBody [data-sources-group=open]").click(); settle(tpage)
    assert sorted(selected(tpage)) == sorted(page_ids)


def test_a_transaction_that_is_not_loaded_has_no_section(tpage, mock):
    scene(tpage, mock)
    assert section(tpage).count() == 1
    tpage.evaluate("(ids) => window.__hopline.setSel(ids)", ["tx:" + tid(81)]); settle(tpage)
    assert not loaded(tpage, 81) and section(tpage).count() == 0, "a transaction nobody loaded has no inputs to sort"


def test_the_start_of_the_trace_is_the_reference_when_none_was_chosen_and_a_transaction_is_not_measured_from_itself(tpage, mock):
    scene(tpage, mock, reference=False)
    assert "measured from" in text(tpage) and "From the starting point · 1 input · 0.00030000 BTC" in text(tpage), "the trace started at transaction 1: a's coin came from its output"
    tpage.evaluate("(ids) => window.__hopline.setSel(ids)", ["tx:" + tid(1)]); settle(tpage)
    assert section(tpage).count() == 0, "transaction 1 is the only starting point: its own inputs are not measured from it"


def test_wallets_with_a_name_are_counted_and_an_input_the_graph_does_not_hold_is_said(tpage, mock):
    scene(tpage, mock)
    assert "Wallets with a name" not in text(tpage) and "not in the graph" not in text(tpage)
    tpage.evaluate("(id) => { window.__hopline.state.graph.nodes.get(id).label = 'Customer'; }", "addr:" + addr("x1"))
    tpage.evaluate("(ids) => window.__hopline.setSel(ids)", ["addr:" + addr("a")]); settle(tpage)
    tpage.evaluate("(ids) => window.__hopline.setSel(ids)", ["tx:" + tid(5)]); settle(tpage)
    assert "Wallets with a name: Customer × 1 (0.00028500 BTC)." in text(tpage), text(tpage)
    tpage.evaluate("(id) => { const g = window.__hopline.state.graph; g.removeEdge(id); g.refreshDerived(); }", "in:" + tid(5) + ":2")      # the input from 82 is not in this graph
    tpage.evaluate("(ids) => window.__hopline.setSel(ids)", ["addr:" + addr("a")]); settle(tpage)
    tpage.evaluate("(ids) => window.__hopline.setSel(ids)", ["tx:" + tid(5)]); settle(tpage)
    t = text(tpage)
    assert "1 input (0.00040000 BTC) of this transaction are not in the graph: it is only partly loaded." in t, t
    assert "Not looked at yet · 1 input · 0.00028500 BTC" in t and tpage.locator("#inspBody [data-sources-lookup]").inner_text() == "Look up 1 transaction"


def test_the_table_is_copied_and_the_csv_is_downloaded_with_a_row_per_input(tpage, mock, tmp_path):
    scene(tpage, mock)
    tpage.evaluate("() => { window.__copied = null; navigator.clipboard.writeText = (t) => { window.__copied = t; return Promise.resolve(); }; }")
    tpage.locator("#inspBody [data-sources] button", has_text="Copy table").click()
    tpage.wait_for_function("() => window.__copied !== null", timeout=5000)
    copied = tpage.evaluate("() => window.__copied")
    assert "3 inputs, 0.000985 BTC went in." in copied and "Not looked at yet: 2 inputs" in copied and "The groups add up to what went in." in copied
    with tpage.expect_download() as d:
        tpage.locator("#inspBody [data-sources] button", has_text="Download CSV").click()
    f = tmp_path / "s.csv"; d.value.save_as(str(f))
    raw = f.read_bytes()
    assert raw.startswith(b"\xef\xbb\xbf"), "opens in a spreadsheet with its accents"
    lines = raw.decode("utf-8-sig").split("\r\n")
    assert lines[0].startswith("transaction,input,status,amount_sat,") and len(lines) == 5, lines
    assert [l.split(",")[2] for l in lines[1:4]] == ["open", "trail", "open"], "the biggest coin first"
    assert "sources" in d.value.suggested_filename
