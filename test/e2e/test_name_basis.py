"""What a name rests on: a field for the basis of the analyst's own name, the basis of a name from the lists in the wallet's details, and a column in the report.

A victim pays the wallet "ref" 60,000 sat and a wallet on the built-in list (an exchange) 9,800 sat. Nothing here is a real case.
"""
import pytest

from chains import IN, OUT, addr, tid, tx
from helpers import idle, open_query, selected, settle
from test_time_evidence import report_html  # noqa: F401

BECH = "bc1qm34lsc65zpw79lxes69zkqmk6ee3ewf0j77s3h"                  # "Binance Hot Wallet" on the built-in list


@pytest.fixture(autouse=True)
def no_js_errors(errors):
    yield
    assert not errors, "browser reported errors: %s" % errors


def scene(page, mock):
    tx(mock, 1, [IN(90, 0, "victim", 70000)], [OUT("ref", 60000), {"scriptpubkey_address": BECH, "scriptpubkey_type": "v0_p2wpkh", "value": 9800}])
    open_query(page, tid(1)); settle(page)
    page.evaluate("(id) => window.__hopline.traceExpand(id, 'next')", "tx:" + tid(1)); idle(page); settle(page)       # the wallets it paid are on screen


def pick(page, vid):
    page.evaluate("(ids) => window.__hopline.setSel(ids)", [vid]); settle(page)


def node(page, vid):
    return page.evaluate("(id) => { const n = window.__hopline.state.graph.nodes.get(id); return n ? { label: n.label || '', basis: n.basis || '' } : null; }", vid)


def test_a_wallet_has_a_basis_field_that_is_kept_apart_from_the_label_and_the_notes(tpage, mock):
    scene(tpage, mock)
    pick(tpage, "addr:" + addr("ref"))
    assert tpage.locator("#fBasis").count() == 1 and "Where the name comes from" in tpage.get_attribute("#fBasis", "placeholder")
    tpage.fill("#fLabel", "The extortionist"); tpage.fill("#fBasis", "Court filing p. 4, 2026-11-02"); settle(tpage)
    assert node(tpage, "addr:" + addr("ref")) == {"label": "The extortionist", "basis": "Court filing p. 4, 2026-11-02"}
    pick(tpage, "tx:" + tid(1)); pick(tpage, "addr:" + addr("ref"))
    assert tpage.input_value("#fBasis") == "Court filing p. 4, 2026-11-02", "it is still there after another vertex was looked at"
    tpage.fill("#fNote", "my hypothesis"); settle(tpage)
    assert node(tpage, "addr:" + addr("ref"))["basis"] == "Court filing p. 4, 2026-11-02", "writing a note leaves the basis as it was"
    tpage.fill("#fBasis", ""); settle(tpage)
    assert node(tpage, "addr:" + addr("ref"))["basis"] == "", "empty clears it"


def test_a_transaction_has_no_basis_field(tpage, mock):
    scene(tpage, mock)
    pick(tpage, "tx:" + tid(1))
    assert tpage.locator("#fLabel").count() == 1 and tpage.locator("#fBasis").count() == 0


def test_a_wallet_the_built_in_list_names_says_what_the_name_rests_on(tpage, mock):
    scene(tpage, mock)
    pick(tpage, "addr:" + BECH)
    t = tpage.inner_text("#inspBody").replace("\n", " ")
    assert "Binance Hot Wallet" in t
    assert "Basis of the list name: Built-in list: no source or date recorded" in t, t


def test_the_report_says_what_each_name_rests_on_and_marks_a_name_with_nothing_behind_it(tpage, mock, tmp_path):
    scene(tpage, mock)
    pick(tpage, "addr:" + addr("ref"))
    tpage.fill("#fLabel", "The extortionist"); tpage.fill("#fBasis", "Court filing p. 4, 2026-11-02"); settle(tpage)
    html = report_html(tpage, tmp_path, False)
    assert "<th>What the name rests on</th>" in html
    assert "<td>analyst: Court filing p. 4, 2026-11-02</td>" in html
    assert '<td class="gap">Built-in list: no source or date recorded</td>' in html, "the list name has no source or date, and the report says so"
    assert "a name with <i>no basis recorded</i>" in html
    pick(tpage, "addr:" + addr("ref")); tpage.fill("#fBasis", ""); settle(tpage)
    again = report_html(tpage, tmp_path, True)
    assert '<td class="gap">analyst: no basis recorded</td>' in again, "a label with no basis is a gap too"


def test_the_workspace_file_keeps_the_basis_and_the_nodes_csv_says_what_each_name_rests_on(tpage, mock):
    scene(tpage, mock)
    pick(tpage, "addr:" + addr("ref"))
    tpage.fill("#fLabel", "The extortionist"); tpage.fill("#fBasis", "Court filing p. 4"); settle(tpage)
    saved = tpage.evaluate("() => { const J = JSON.parse(HoplineIO.toJson(window.__hopline.state.graph)); const n = J.nodes.find((x) => x.id === 'addr:" + addr("ref") + "'); return n.basis; }")
    assert saved == "Court filing p. 4"
    csv = tpage.evaluate("() => HoplineIO.toCsv(window.__hopline.state.graph, 'nodes', { sources: { claims: () => [], packs: {} } })")
    head = csv.split("\r\n")[0].split(",")
    assert head[-5:] == ["basis", "name_basis", "note_by", "assistant_suggestion", "assistant_suggestion_by"], "the three columns for a model's words come after the two basis columns"
    line = [l for l in csv.split("\r\n") if l.startswith("addr:" + addr("ref"))][0]
    assert line.endswith(",Court filing p. 4,analyst: Court filing p. 4,,,"), line
