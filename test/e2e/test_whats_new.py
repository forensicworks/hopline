"""What's new: what the workspace holds that an earlier state of it did not. The earlier state is the workspace before an update from the chain or before a file was merged in, or an older
workspace file that is only read and compared. It is listed in the Findings (with a chip), asks the server nothing, and is kept in the page's memory only.

The scenario is the one of test_update_from_chain.py: a file made two hours ago, and a chain that has moved on (a new payment to the wallet, a transaction that confirmed, and an output
that was spent by a transaction that is not loaded)."""
import pytest

from chains import IN, OUT, addr, tid, tx
from conftest import NORMAL
from helpers import idle, open_query, settle
from test_update_from_chain import STATE, build_file, chain_now, export_json, import_file, node, tid_id, toast

CHIP = ".findchip[data-key=since]"


@pytest.fixture(autouse=True)
def no_js_errors(errors):
    yield
    assert not errors, "browser reported errors: %s" % errors


def since_text(page):
    """The text of the What's new group of the Findings: from its heading to the next heading."""
    return page.evaluate("""() => { const h = document.querySelector('#anFindings [data-group="since"]'); if (!h) return null;
        let out = [], n = h; while (n) { if (n !== h && n.querySelector && (n.matches('.lbl[data-group]') || n.querySelector(':scope > .lbl[data-group]'))) break; out.push(n.textContent); n = n.nextElementSibling; }
        return out.join(' | '); }""")


def update_now(page):
    page.click("#staleYes"); idle(page); settle(page)


def test_after_an_update_the_findings_list_what_is_new_since_before_it(tpage, mock, tmp_path):
    f = tmp_path / "old.json"
    build_file(tpage, mock, f)
    chain_now(mock)
    import_file(tpage, f)
    assert tpage.locator(CHIP).count() == 0 and since_text(tpage) is None, "nothing to compare with before the update"
    update_now(tpage)
    assert tpage.locator(CHIP).count() == 1
    assert "What's new" in tpage.text_content(CHIP)
    t = since_text(tpage)
    assert "Since the workspace before the update of" in t and "UTC" in t, t
    assert "1 new transaction and 1 new wallet: 1 spends coins that were unspent in the earlier state." in t, t
    assert "New payments to wallets that were already here · 1" in t, t
    assert "Coins now spent by a transaction that is not new here · 1" in t, t
    assert "0.0000008 BTC" in t or "0.000008 BTC" in t, "the coin of 800 satoshis that was spent: %s" % t
    assert "Confirmed since" in t, t
    assert "Not a finding" in t or "not a finding" in t, "it says what it is"
    chips = tpage.evaluate("() => [...document.querySelectorAll('.findchip')].map((c) => c.textContent)")
    assert "Change guesses1" in chips and "What's new2" in chips, chips
    assert tpage.text_content("#findCount").strip() == "(1)", "the one change guess is a finding; what is new (2) is not counted with it: %s" % chips


def test_select_the_new_selects_them_and_dismiss_forgets_the_earlier_state_and_changes_nothing_else(tpage, mock, tmp_path):
    f = tmp_path / "old.json"
    build_file(tpage, mock, f)
    chain_now(mock)
    import_file(tpage, f)
    update_now(tpage)
    nodes = tpage.evaluate(STATE + ".graph.nodes.size")
    tpage.click("#anFindings button:has-text('Select the')"); settle(tpage)
    assert tid_id(5) in tpage.evaluate("() => [...window.__hopline.state.selected]")
    tpage.click(CHIP); settle(tpage)
    assert tid_id(5) in tpage.evaluate("() => [...window.__hopline.state.selected]"), "the chip selects them too"
    tpage.click("#anFindings button:has-text('Dismiss')"); settle(tpage)
    assert since_text(tpage) is None and tpage.locator(CHIP).count() == 0
    assert tpage.evaluate(STATE + ".graph.nodes.size") == nodes, "the workspace is as it was"
    assert tpage.evaluate(STATE + ".since") is None


def test_an_update_that_brings_nothing_leaves_no_group_and_a_second_update_keeps_the_first_as_the_measure(tpage, mock, tmp_path):
    f = tmp_path / "old.json"
    build_file(tpage, mock, f)
    import_file(tpage, f)                                                                      # the chain is as the file says
    update_now(tpage)
    assert since_text(tpage) is None and tpage.locator(CHIP).count() == 0, "nothing came of it"
    chain_now(mock)
    tpage.click("#btnUpdate"); idle(tpage); settle(tpage)
    first = since_text(tpage)
    assert first and "Confirmed since" in first
    tpage.click("#btnUpdate"); idle(tpage); settle(tpage)                                      # nothing changed this time
    assert since_text(tpage) == first, "an update that brings nothing does not replace the measure"


def test_comparing_with_an_earlier_file_reads_it_asks_nothing_and_imports_nothing(tpage, mock, tmp_path):
    f = tmp_path / "old.json"
    build_file(tpage, mock, f)
    chain_now(mock)
    import_file(tpage, f)
    update_now(tpage)
    tpage.click("#anFindings button:has-text('Dismiss')"); settle(tpage)
    assert since_text(tpage) is None
    nodes, edges, before, undo = tpage.evaluate(STATE + ".graph.nodes.size"), tpage.evaluate(STATE + ".graph.edges.size"), len(mock.requests), tpage.evaluate(STATE + ".undoLoads.length")
    tpage.click("summary:has-text('Export')")
    assert tpage.is_visible("[data-export=since]")
    tpage.set_input_files("#fileSince", str(f)); settle(tpage)
    t = since_text(tpage)
    assert t and "Since the file made" in t and "New payments to wallets that were already here · 1" in t and "Confirmed since" in t, t
    assert "old.json" not in t, "never the file's name"
    assert len(mock.requests) == before, "comparing asks the server nothing"
    assert tpage.evaluate(STATE + ".graph.nodes.size") == nodes and tpage.evaluate(STATE + ".graph.edges.size") == edges, "nothing was imported"
    assert tpage.evaluate(STATE + ".undoLoads.length") == undo
    assert "new since the file made" in toast(tpage)
    assert not tpage.evaluate("() => document.getElementById('exportMenu').open"), "the menu is closed"


def test_a_file_that_was_chosen_stays_the_measure_through_an_update(tpage, mock, tmp_path):
    f = tmp_path / "old.json"
    build_file(tpage, mock, f)
    import_file(tpage, f)
    tpage.click("#staleNo"); settle(tpage)
    chain_now(mock)
    tpage.set_input_files("#fileSince", str(f)); settle(tpage)
    assert "Nothing is new since then" in since_text(tpage)
    tpage.click("#btnUpdate"); idle(tpage); settle(tpage)
    t = since_text(tpage)
    assert "Since the file made" in t and "New payments to wallets that were already here · 1" in t, "the update's news is measured from the file, not from before the update: %s" % t


def test_a_file_merged_into_an_open_workspace_makes_what_it_brought_the_news(tpage, mock, tmp_path):
    old, new = tmp_path / "old.json", tmp_path / "new.json"
    build_file(tpage, mock, old)
    chain_now(mock)
    import_file(tpage, old)
    update_now(tpage)
    export_json(tpage, new)
    tpage.click("#btnClear"); tpage.click("#btnClear"); settle(tpage)
    import_file(tpage, old)                                                                    # an empty workspace: no earlier state to compare with
    assert since_text(tpage) is None
    tpage.click("#staleNo"); settle(tpage)
    import_file(tpage, new)
    t = since_text(tpage)
    assert t and "Since the workspace before this import" in t, t
    assert "New payments to wallets that were already here · 1" in t and "Confirmed since" in t, t
    assert "What's new (in the Findings)" in toast(tpage), toast(tpage)


def test_a_file_that_is_not_this_case_says_so_and_with_nothing_open_it_is_refused(tpage, mock, tmp_path):
    f = tmp_path / "old.json"
    build_file(tpage, mock, f)
    tpage.click("summary:has-text('Export')")
    tpage.click("[data-export=since]")
    assert "Open the newer workspace first" in toast(tpage), toast(tpage)
    assert since_text(tpage) is None
    tpage.evaluate("() => { const m = document.getElementById('exportMenu'); if (m) m.open = false; }")
    mock.routes["/tx/" + NORMAL["txid"] + "/outspends"] = mock.routes.get("/tx/" + NORMAL["txid"] + "/outspends", [])
    open_query(tpage, NORMAL["txid"]); settle(tpage)
    tpage.set_input_files("#fileSince", str(f)); settle(tpage)
    t = since_text(tpage)
    assert "No vertex of the earlier state is in this workspace" in t, t
    assert "not the same case" in toast(tpage)


def test_a_text_that_is_not_a_workspace_file_is_refused_and_nothing_changes(tpage, mock, tmp_path):
    open_query(tpage, NORMAL["txid"]); settle(tpage)
    bad = tmp_path / "bad.json"
    bad.write_text("{ not json", encoding="utf-8")
    tpage.set_input_files("#fileSince", str(bad)); settle(tpage)
    assert "could not be read" in toast(tpage)
    assert tpage.evaluate(STATE + ".since") is None


def test_the_earlier_state_is_in_the_page_only_not_in_the_session_the_files_or_the_links(tpage, mock, tmp_path):
    f = tmp_path / "old.json"
    build_file(tpage, mock, f)
    chain_now(mock)
    import_file(tpage, f)
    update_now(tpage)
    assert since_text(tpage)
    out = tmp_path / "later.json"
    export_json(tpage, out)
    text = out.read_text(encoding="utf-8")
    assert "before the update" not in text and "What's new" not in text and '"since"' not in text, "the workspace file does not carry it"
    saved = tpage.evaluate("() => Object.keys(localStorage).map((k) => localStorage.getItem(k)).join('')")
    assert "before the update" not in saved and "What's new" not in saved, "nor does the saved session"


def test_the_csv_has_a_row_for_each_entry_and_asks_nothing(tpage, mock, tmp_path):
    f = tmp_path / "old.json"
    build_file(tpage, mock, f)
    chain_now(mock)
    import_file(tpage, f)
    update_now(tpage)
    before = len(mock.requests)
    with tpage.expect_download() as d:
        tpage.click("#anFindings button:has-text('Download CSV')")
    out = tmp_path / "news.csv"
    d.value.save_as(str(out))
    assert d.value.suggested_filename.startswith("hopline-whatsnew-") and d.value.suggested_filename.endswith(".csv")
    rows = out.read_bytes().decode("utf-8").strip().split("\r\n")                                  # bytes: reading as text would turn \r\n into \n
    assert rows[0] == "group,time_utc,txid,wallets_before,amount_btc,to,tracked,note"
    groups = [r.split(",")[0] for r in rows[1:]]
    assert groups == ["spent", "paid"], rows
    assert tid(6) in rows[1] and "spending transaction not loaded" in rows[1]
    assert tid(5) in rows[2]
    assert len(mock.requests) == before


def test_a_wallet_of_the_case_that_moved_money_comes_first_and_says_where_it_went(tpage, mock, tmp_path):
    """Two wallets of an earlier file spend; the one tagged THREAT is listed first although it spent later, and a service wallet is named."""
    a, b = "wa", "wb"
    tx(mock, 1, [IN(90, 0, "src", 3000)], [OUT(a, 1000), OUT(b, 1500)], spent={})
    open_query(tpage, tid(1)); settle(tpage)
    tpage.evaluate("() => window.__hopline.traceExpand('tx:' + '%s', 'next')" % tid(1)); idle(tpage); settle(tpage)
    f = tmp_path / "old.json"
    export_json(tpage, f)
    tx(mock, 2, [IN(1, 0, a, 1000)], [OUT("hit", 900)])
    tx(mock, 3, [IN(1, 1, b, 1500)], [OUT("other", 1400)])
    mock.routes["/tx/" + tid(2)]["status"]["block_time"] = 1650000100
    mock.routes["/tx/" + tid(3)]["status"]["block_time"] = 1650000200
    open_query(tpage, tid(2)); settle(tpage)
    open_query(tpage, tid(3)); settle(tpage)
    tpage.evaluate("(x) => { const g = window.__hopline.state.graph; g.nodes.get('addr:' + x[0]).tag = 'WATCH'; g.nodes.get('addr:' + x[1]).label = 'HitBTC'; }", [addr(b), addr("hit")])
    tpage.set_input_files("#fileSince", str(f)); settle(tpage)
    t = since_text(tpage)
    assert "Money moved from wallets that were already here · 2" in t, t
    assert t.index("WATCH") < t.index("HitBTC"), "the wallet tagged WATCH is first although it spent later: %s" % t
    assert "1 moves money from a wallet of the case" in t, t


def test_clear_forgets_the_earlier_state(tpage, mock, tmp_path):
    f = tmp_path / "old.json"
    build_file(tpage, mock, f)
    chain_now(mock)
    import_file(tpage, f)
    update_now(tpage)
    assert since_text(tpage)
    tpage.click("#btnClear"); tpage.click("#btnClear"); settle(tpage)
    assert tpage.evaluate(STATE + ".since") is None and tpage.locator(CHIP).count() == 0
    import_file(tpage, f)
    assert since_text(tpage) is None, "the next case does not inherit the last one's earlier state"


def test_undo_load_puts_the_workspace_back_and_the_list_follows_it(tpage, mock, tmp_path):
    f = tmp_path / "old.json"
    build_file(tpage, mock, f)
    chain_now(mock)
    import_file(tpage, f)
    update_now(tpage)
    assert "New payments to wallets that were already here · 1" in since_text(tpage)
    tpage.click("#btnUndoLoad"); idle(tpage); settle(tpage)
    assert node(tpage, tid_id(5)) is None
    t = since_text(tpage)
    assert t and "Nothing is new since then" in t, "the workspace is as it was before the update, so nothing is new: %s" % t
    assert tpage.locator(CHIP).count() == 0
