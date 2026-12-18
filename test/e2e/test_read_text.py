"""Text to read: paste a note, list every address and transaction id in it, and see what the canvas says about each.

The transactions are made up and served by the test; the addresses are real in shape (they pass the checksum), so the page treats them as it would any other.
"""
import re

import pytest

from chains import real_addr, tid
from helpers import idle, open_controls, open_query, settle, toast_text

PAID = real_addr(501)          # the wallet the note asks to be paid
OTHER = real_addr(502)         # a wallet the note also names, which the payment does not touch
FROM = real_addr(503)          # the wallet the payment came from
CHANGE = real_addr(504)


@pytest.fixture(autouse=True)
def no_js_errors(errors):
    yield
    assert not errors, "browser reported errors: %s" % errors


def served(mock):
    """One payment (transaction 7): FROM pays PAID 60,000 and CHANGE 39,800; a second transaction 8 that has nothing to do with the note."""
    def out(a, v):
        return {"scriptpubkey_address": a, "scriptpubkey_type": "v0_p2wpkh", "value": v}
    mock.routes["/tx/" + tid(7)] = {"txid": tid(7), "fee": 200, "weight": 800, "status": {"confirmed": True, "block_height": 700007, "block_time": 1650004200},
                                    "vin": [{"txid": tid(90), "vout": 0, "is_coinbase": False, "prevout": out(FROM, 100000)}], "vout": [out(PAID, 60000), out(CHANGE, 39800)]}
    mock.routes["/tx/" + tid(7) + "/outspends"] = [{"spent": False}, {"spent": False}]
    mock.routes["/tx/" + tid(8)] = {"txid": tid(8), "fee": 200, "weight": 800, "status": {"confirmed": True, "block_height": 700008, "block_time": 1650004800},
                                    "vin": [{"txid": tid(91), "vout": 0, "is_coinbase": False, "prevout": out(real_addr(505), 50000)}], "vout": [out(real_addr(506), 49800)]}
    mock.routes["/tx/" + tid(8) + "/outspends"] = [{"spent": False}]


def note(*extra):
    return "\n".join(["Your files are encrypted.", "Send 0.0006 BTC to " + PAID + " within 48 hours,", "or to " + OTHER.upper() + " if the first is busy.",
                      "Proof of payment: https://mempool.space/tx/" + tid(7) + "!"] + list(extra))


def read(page, text):
    open_controls(page)
    page.evaluate("() => { document.getElementById('textSection').open = true; }")
    page.fill("#textIn", text)
    page.click("#btnTextRead")
    settle(page)


def out(page):
    return page.inner_text("#textOut")


def test_the_list_says_what_is_in_the_text_without_asking_anyone(tpage, mock):
    served(mock)
    seen = []
    tpage.on("request", lambda r: seen.append(r.url) if "/api/" in r.url else None)
    read(tpage, note("A typo: " + PAID[:-1] + ("q" if PAID[-1] != "q" else "p")))
    text = out(tpage)
    assert "Found 2 addresses and 1 transaction ID. 1 string looks like an address but does not check out." in text
    low = text.lower()                                                       # the labels are drawn in capitals
    assert "addresses (2)" in low and "transaction ids (1)" in low and "look like addresses but do not check out (1)" in low
    assert "not loaded · line 2" in text and "not loaded · line 3" in text and "not loaded · line 4" in text
    assert "checksum does not match" in text
    assert tpage.inner_text("#textCount") == "(4)", "the title counts everything found: two addresses, a transaction ID and the one that does not check out"
    assert seen == [] and "blockcypher" not in " ".join(seen), "reading a text looks nothing up: %s" % seen


def test_pressing_a_row_adds_it_and_the_list_then_says_it_is_on_the_canvas(tpage, mock):
    served(mock)
    read(tpage, note())
    assert tpage.locator("#textOut .linkrow", has_text="not loaded").count() == 3
    tpage.locator("#textOut .linkrow", has_text="line 4").click()          # the transaction
    idle(tpage); settle(tpage)
    assert tpage.evaluate("() => window.__hopline.state.graph.nodes.has('tx:%s')" % tid(7)), "the transaction was loaded"
    text = out(tpage)
    assert re.search(r"on the canvas · line 4", text), "and the list says so without being read again"
    assert "not loaded" not in tpage.locator("#textOut .linkrow", has_text="line 2").inner_text(), "the wallet it paid is in the workspace now, because the transaction brought it"
    assert "not loaded · line 3" in text, "and the wallet the payment does not touch is still not loaded"


def test_the_payment_is_checked_against_the_addresses_in_the_note(tpage, mock):
    served(mock)
    open_query(tpage, tid(7)); settle(tpage)
    read(tpage, note())
    text = out(tpage)
    assert "transactions against the addresses in the text" in text.lower()
    assert "Pays 0.00060000 BTC to " + PAID[:8] + "…" + PAID[-8:] + " (output 0)" in text, "the payment the note asked for"
    assert "Spends" not in text, "the wallet it came from is not in the note"
    assert "who wrote the text or who controls the address" in text


def test_a_selected_transaction_is_checked_too_and_one_that_pays_none_of_them_says_so(tpage, mock):
    served(mock)
    open_query(tpage, tid(7)); settle(tpage)
    open_query(tpage, tid(8)); settle(tpage)
    read(tpage, "Pay " + PAID + " please. Nothing else.")
    assert "transactions against the addresses in the text" in out(tpage).lower(), "the transactions are on the canvas and the text has an address"
    tpage.evaluate("(id) => window.__hopline.setSel([id])", "tx:" + tid(8)); settle(tpage)
    rel = tpage.inner_text("#textOut .textrel >> nth=-1")
    assert tid(8)[:10] in rel and "selected" in rel and "None of the addresses in the text is an input or an output of this transaction." in rel
    tpage.evaluate("(id) => window.__hopline.setSel([id])", "tx:" + tid(7)); settle(tpage)
    assert "Pays 0.00060000 BTC" in out(tpage), "the list follows the selection"


def test_a_text_with_a_transaction_but_no_address_has_nothing_to_compare_it_with(tpage, mock):
    served(mock)
    open_query(tpage, tid(7)); settle(tpage)
    read(tpage, "see " + tid(7))
    assert "transactions against the addresses" not in out(tpage).lower()
    assert "Found 1 transaction ID." in out(tpage)


def test_nothing_found_clear_and_the_text_is_never_kept(tpage, mock, tmp_path):
    served(mock)
    read(tpage, "no bitcoin here, just words and a number 12345")
    assert "No Bitcoin address or transaction ID in the text." in out(tpage) and tpage.inner_text("#textCount") == ""
    read(tpage, "secret note: " + PAID)
    assert tpage.is_visible("#textOut .linkrow")
    open_query(tpage, tid(7)); settle(tpage)
    # the text is not in the saved session, the workspace file or a link
    saved = tpage.evaluate("() => JSON.stringify([window.localStorage, window.sessionStorage])")
    assert "secret note" not in saved
    tpage.click("#exportMenu summary")
    with tpage.expect_download() as d:
        tpage.click("[data-export=json]")
    f = tmp_path / "w.json"; d.value.save_as(str(f))
    assert "secret note" not in f.read_text(encoding="utf-8")
    tpage.evaluate("() => { document.getElementById('exportMenu').open = false; }")
    tpage.click("#btnTextClear")
    assert tpage.input_value("#textIn") == "" and out(tpage) == "" and tpage.inner_text("#textCount") == ""
    tpage.click("#btnTextRead")
    assert "Paste some text first" in toast_text(tpage)


def test_add_all_takes_at_most_ten_and_the_copy_buttons_copy_the_lists(tpage, mock):
    served(mock)
    addrs = [real_addr(600 + i) for i in range(12)]
    read(tpage, "\n".join(addrs))
    assert tpage.inner_text("#btnTextAdd") == "Add the first 10 of the 12 that are not loaded"
    tpage.evaluate("""() => { window.__copied = []; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (t) => { window.__copied.push(t); return Promise.resolve(); } } }); }""")
    tpage.click("text=Copy the addresses")
    tpage.wait_for_function("() => window.__copied.length > 0")
    assert tpage.evaluate("() => window.__copied[0]") == "\n".join(addrs), "all twelve, one on each line, whatever the button adds at a time"


def test_the_list_follows_the_graph_when_only_the_graph_changes(tpage, mock):
    served(mock)
    read(tpage, note())
    assert tpage.locator("#textOut .linkrow", has_text="not loaded").count() == 3
    # something arrives on the canvas without any selection changing (as an update from the chain would bring it)
    tpage.evaluate("(t) => { window.__hopline.state.graph.addTx(t); window.__hopline.afterGraphChange(); }", mock.routes["/tx/" + tid(7)])
    settle(tpage)
    rows = [tpage.locator("#textOut .linkrow", has_text="line %d" % n).inner_text() for n in (2, 3, 4)]
    assert "not loaded" not in rows[0] and "not loaded" not in rows[2], "the wallet it paid and the transaction are in the workspace now, and the list says so by itself: %s" % rows
    assert "not loaded" in rows[1], "the wallet the payment does not touch is not"


def test_a_row_for_something_already_on_the_canvas_selects_it_and_asks_nobody(tpage, mock):
    served(mock)
    open_query(tpage, tid(7)); settle(tpage)
    read(tpage, note())
    before = len(mock.requests)
    tpage.locator("#textOut .linkrow", has_text="line 4").click(); settle(tpage)
    assert tpage.evaluate("() => [...window.__hopline.state.selected]") == ["tx:" + tid(7)], "the transaction is selected"
    assert len(mock.requests) == before, "and nothing was asked of the data source: it was already loaded"


def test_add_all_asks_for_ten_and_no_more(tpage, mock):
    served(mock)
    addrs = [real_addr(700 + i) for i in range(12)]
    read(tpage, "\n".join(addrs))
    tpage.click("#btnTextAdd"); idle(tpage, timeout=60000); settle(tpage)
    asked = {m.group(1) for h, p in mock.requests for m in [re.match(r"/address/(bc1[0-9a-z]+)", p)] if m}
    assert asked == set(addrs[:10]), "the first ten, and not the other two: %d asked" % len(asked)
