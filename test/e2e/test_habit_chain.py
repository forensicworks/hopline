"""How common is this habit on the chain: a button on a shared habit (the compare card) and on one transaction's details asks the data source for a few public blocks around its date and counts the
same habits over a sample of their transactions. A measurement, never a score; only block heights and page numbers are sent; nothing is asked until the button is pressed.

The blocks are made up and served by the test: every page of 25 transactions holds 15 with the habits the scene's wallets share (version 2, no locktime, sequence fffffffd), 5 with version 1 and
sequence ffffffff, and 5 with version 2 and sequence ffffffff.
"""
import re

import pytest

from chains import IN, OUT, addr, tid, tx
from helpers import idle, open_query, selected, settle

PAGES = [0, 750, 1500, 2250]               # four pages of 25, spread through a block of 3000 transactions


@pytest.fixture(autouse=True)
def no_js_errors(errors):
    yield
    assert not errors, "browser reported errors: %s" % errors


def bhash(h):
    return "%064x" % h


def raw(n, version=2, seq=4294967293, fee=400):
    return {"txid": tid(900000 + n), "version": version, "locktime": 0, "fee": fee, "weight": 800, "status": {"confirmed": True, "block_height": 700000},
            "vin": [{"txid": tid(800000 + n), "vout": 0, "sequence": seq, "is_coinbase": False, "prevout": {"scriptpubkey_address": addr("z%d" % n), "scriptpubkey_type": "v0_p2wpkh", "value": 50000}}],
            "vout": [{"scriptpubkey_address": addr("y%d" % n), "scriptpubkey_type": "v0_p2wpkh", "value": 49000}]}


def page_of(seed):
    return [raw(seed + i) for i in range(15)] + [raw(seed + 15 + i, 1, 4294967295) for i in range(5)] + [raw(seed + 20 + i, 2, 4294967295) for i in range(5)]


def blocks(mock, heights, broken=()):
    """Serve the blocks at these heights, 3000 transactions each, with four pages of the mix above; the heights in `broken` are not served."""
    for h in heights:
        if h in broken:
            continue
        mock.routes["/block-height/%d" % h] = bhash(h)
        mock.routes["/block/" + bhash(h)] = {"id": bhash(h), "height": h, "timestamp": 1650000000 + (h - 700000) * 600, "tx_count": 3000}
        for st in PAGES:
            mock.routes["/block/%s/txs/%d" % (bhash(h), st)] = page_of(h * 10 + st)


def block_requests(mock):
    return [p for _, p in mock.requests if p.startswith("/block")]


def scene(page, mock, differ=False):
    """Wallet aa signs 1 to 3, wallet bb signs 4 to 6: the same version, locktime and sequence in all six, in blocks 700001 to 700006. With `differ`, bb does everything differently."""
    for n, who in [(1, "aa"), (2, "aa"), (3, "aa"), (4, "bb"), (5, "bb"), (6, "bb")]:
        tx(mock, n, [IN(200 + n, 0, who, 50000)], [OUT(who + "to%d" % n, 49600)])
        t = mock.routes["/tx/" + tid(n)]
        t["version"] = 2; t["locktime"] = 0; t["vin"][0]["sequence"] = 4294967293
        if differ and who == "bb":
            t["version"] = 1; t["locktime"] = 800000; t["vin"][0]["sequence"] = 4294967295; t["fee"] = 400          # a whole 2.00 sat/vB where the other wallet pays 0.75
    for n in range(1, 7):
        open_query(page, tid(n)); settle(page)


def pick(page, *ids):
    page.evaluate("(ids) => window.__hopline.setSel(ids)", list(ids)); settle(page)


def compare(page):
    pick(page, "addr:" + addr("aa"), "addr:" + addr("bb"))
    page.click("#inspBody button:has-text('Compare these two groups')"); settle(page)
    return page.locator("#inspBody .cmpcard")


def ask(page):
    page.click("#inspBody .habitchain button"); settle(page)
    page.wait_for_function("() => !document.querySelector('#inspBody .habitchain [role=status]')", timeout=30000)


def test_nothing_is_asked_until_the_button_is_pressed_and_it_says_what_it_would_ask(tpage, mock):
    scene(tpage, mock)
    t = compare(tpage).inner_text()
    assert "How common on the chain?" in t and "Asks mempool.space for 3 public blocks (700001, 700004, 700006), about 18 requests." in t
    assert "Only block heights and page numbers are sent: no transaction id and no address from this workspace." in t
    assert "on the chain do the same" not in t
    assert block_requests(mock) == [], "looking at the card is not asking"
    title = tpage.get_attribute("#inspBody .habitchain button", "title")
    assert "heights 700001, 700004, 700006" in title and "18 requests" in title and "No transaction id and no address" in title


def test_pressing_it_reads_the_blocks_and_every_shared_habit_gets_its_share_on_the_chain(tpage, mock):
    scene(tpage, mock); blocks(mock, [700001, 700004, 700006])
    compare(tpage); ask(tpage)
    t = tpage.locator("#inspBody .cmpcard").inner_text()
    assert re.search(r"version: v2 / v2 — same.*· 240 of 300 sampled transactions on the chain do the same \(80%\)", t), t
    assert re.search(r"sequence: fffffffd / fffffffd — same.*· 180 of 300 sampled transactions on the chain do the same \(60%\)", t), t
    assert re.search(r"all three together: v2 · locktime none · sequence fffffffd — same.*· 180 of 300 sampled transactions on the chain do the same \(60%\)", t), t
    assert re.search(r"Sample: 300 transactions from blocks 700,001 \(2022-04-15\), 700,004 \(2022-04-15\), 700,006 \(2022-04-15\), pages of 25 spread through each block, read from mempool.space on \d{4}-\d\d-\d\d\.", t.replace("\n", " ")), t
    assert "a measurement and not a score" in t and "not what these wallets did" in t
    assert "How common on the chain?" not in t, "the button is gone once it has answered"
    asked = block_requests(mock)
    assert len(asked) == 18 and all(re.match(r"^/block(-height)?/[0-9]+$|^/block/[0-9a-f]{64}(/txs/\d+)?$", p) for p in asked), asked
    assert not [p for _, p in mock.requests if tid(1)[:8] in p and p.startswith("/block")] and not [p for p in asked if "bc1" in p], "no transaction id and no address in what was asked"


def test_groups_that_share_no_habit_have_nothing_to_set_against_the_chain(tpage, mock):
    scene(tpage, mock, differ=True)
    t = compare(tpage).inner_text()
    assert "different" in t and "same" in t, "the shape is the same, the habits are not"
    assert tpage.locator("#inspBody .habitchain").count() == 0 and "How common on the chain?" not in t
    assert block_requests(mock) == []


def test_the_card_comes_back_with_its_answer_and_asking_again_is_not_needed(tpage, mock):
    scene(tpage, mock); blocks(mock, [700001, 700004, 700006])
    compare(tpage); ask(tpage)
    n = len(block_requests(mock))
    pick(tpage, "addr:" + addr("aa")); pick(tpage, "addr:" + addr("aa"), "addr:" + addr("bb"))
    assert "on the chain do the same" in tpage.inner_text("#inspBody") and "How common on the chain?" not in tpage.inner_text("#inspBody")
    assert len(block_requests(mock)) == n


def test_a_transaction_has_the_same_question_for_its_own_combination(tpage, mock):
    scene(tpage, mock); blocks(mock, [699989, 699995, 700001])
    pick(tpage, "tx:" + tid(1))
    t = tpage.inner_text("#inspBody")
    assert "ON THE CHAIN" in t.upper() and "How common on the chain?" in t and "(699989, 699995, 700001)" in t
    assert block_requests(mock) == []
    ask(tpage)
    t = tpage.inner_text("#inspBody")
    assert "The same combination: 180 of 300 sampled transactions on the chain do the same (60%)." in t and "Sample: 300 transactions from blocks 699,989" in t


def test_a_block_that_cannot_be_read_is_said_and_the_rest_still_count(tpage, mock):
    scene(tpage, mock); blocks(mock, [699989, 699995, 700001], broken=[699995])
    pick(tpage, "tx:" + tid(1)); ask(tpage)
    t = tpage.inner_text("#inspBody")
    assert "180 of 200 " not in t and "120 of 200 sampled transactions on the chain do the same (60%)" in t, t
    assert "1 block could not be read (699,995)." in t


def test_when_nothing_can_be_read_the_reason_is_shown_and_it_can_be_tried_again(tpage, mock):
    scene(tpage, mock)
    pick(tpage, "tx:" + tid(1)); ask(tpage)
    t = tpage.inner_text("#inspBody")
    assert "No block could be read" in t and "Try again on the chain" in t
    blocks(mock, [699989, 699995, 700001])
    tpage.click("#inspBody .habitchain button"); settle(tpage)
    tpage.wait_for_function("() => /sampled transactions on the chain/.test(document.getElementById('inspBody').innerText)", timeout=30000)
    assert "No block could be read" not in tpage.inner_text("#inspBody")


def test_a_source_that_sends_rubbish_does_no_harm(tpage, mock):
    scene(tpage, mock); blocks(mock, [699989, 699995, 700001])
    for h in (699989, 699995, 700001):
        mock.routes["/block/%s/txs/0" % bhash(h)] = [None, 5, "x", {}, {"vin": []}, {"vin": [{}], "version": "two"}, {"vin": [{"is_coinbase": True}], "version": 2}] + page_of(1)[:3]
    pick(tpage, "tx:" + tid(1)); ask(tpage)
    t = tpage.inner_text("#inspBody")
    assert "The same combination: 144 of 234 sampled transactions on the chain do the same (62%)." in t and "Sample: 234 transactions" in t, "only the 3 real ones on each first page and the full pages: " + t
    assert tpage.locator("#inspBody .habitchain").count() == 1


def test_a_transaction_that_is_not_in_a_block_has_nothing_to_sample_around(tpage, mock):
    tx(mock, 1, [IN(201, 0, "aa", 50000)], [OUT("aato1", 49600)])
    t = mock.routes["/tx/" + tid(1)]; t["version"] = 2; t["locktime"] = 0; t["status"] = {"confirmed": False}
    open_query(tpage, tid(1)); settle(tpage)
    pick(tpage, "tx:" + tid(1))
    assert "no transaction here is in a block yet" in tpage.inner_text("#inspBody") and tpage.locator("#inspBody .habitchain button").count() == 0


def test_clearing_the_workspace_forgets_the_measurement(tpage, mock):
    scene(tpage, mock); blocks(mock, [699989, 699995, 700001])
    pick(tpage, "tx:" + tid(1)); ask(tpage)
    assert "sampled transactions on the chain" in tpage.inner_text("#inspBody")
    tpage.click("#btnClear"); tpage.click("#btnClear"); settle(tpage)
    open_query(tpage, tid(1)); settle(tpage)
    pick(tpage, "tx:" + tid(1))
    assert "How common on the chain?" in tpage.inner_text("#inspBody") and "sampled transactions on the chain" not in tpage.inner_text("#inspBody")
