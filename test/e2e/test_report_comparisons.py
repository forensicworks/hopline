"""The report holds the group comparisons of the session: "Similarities to weigh, not findings", in the words of the card on screen, with the numbers behind them in the hashed evidence, the sample
of the chain when one was read, and nothing of what is not on screen.

Two wallets of three transactions each, all made up (test_assistant_timing.groups_scene: transaction 1 and transaction 4 first seen 58 seconds apart; test_habit_chain.scene: the same habits in
both, and blocks to sample).
"""
import html as htmllib
import re

import pytest

from chains import addr, tid
from helpers import open_query, settle
from test_assistant_timing import groups_scene
from test_habit_chain import ask, block_requests, blocks, compare, pick, scene
from test_report import evidence, make_report, verify

HEAD = "<h2>Similarities to weigh, not findings</h2>"


@pytest.fixture(autouse=True)
def no_js_errors(errors):
    yield
    assert not errors, "browser reported errors: %s" % errors


def section(html):
    return html[html.index(HEAD):html.index("<h2>Method and limits</h2>")]


def flat(html):
    """The text of some HTML, the way a person reads it: no tags, no entities, one space where there was any white space."""
    return re.sub(r"\s+", " ", htmllib.unescape(re.sub(r"<[^>]+>", "\x00", html)))


def norm(s):
    return re.sub(r"\s+", " ", s).strip()


def card_texts(card):
    """What the card says in running text: its facts, and its hints that are not the button for the chain."""
    return [norm(t) for t in card.locator("dl dd").all_text_contents() + card.locator(":scope > .hint").all_text_contents() if norm(t)]


def test_the_card_is_in_the_report_in_the_same_words_with_whole_ids_and_the_hash_still_verifies(tpage, mock, tmp_path):
    groups_scene(tpage, mock)
    card = compare(tpage); on_screen = card_texts(card)
    assert len(on_screen) >= 8, on_screen
    title = norm(card.locator("h4").text_content())
    p = make_report(tpage, tmp_path); html = p.read_text(encoding="utf-8")
    sec = section(html); text = flat(sec)
    assert title in text, "the title of the card is the heading of the comparison"
    for s in on_screen:
        assert s in text, "the report leaves out what the card says: %r" % s
    assert "a similarity or a coincidence to weigh, not a finding" in text and "activity comes in bursts, so the real chance is higher" in text
    assert "<code>" + tid(1) + "</code> ↔ <code>" + tid(4) + "</code> · first seen within 120 s · 58 s" in sec, "the pair is named with the whole of both ids and its gap"
    assert "<code>addr:" + addr("aa") + "</code>" in sec and "<code>addr:" + addr("bb") + "</code>" in sec, "the two groups are named in full"
    assert "A similarity is not a link" in sec and "Nothing here says who controls either group" in sec
    assert "<b>Group comparisons</b> are the analyst's own choice of two groups" in html, "the limits are in Method and limits too"
    ev = evidence(html)["evidence"]["comparisons"]
    item = ev["items"][0]
    assert ev["leftOut"] == 0 and len(ev["items"]) == 1
    assert [g["key"] for g in item["groups"]] == ["addr:" + addr("aa"), "addr:" + addr("bb")]
    assert item["pairs"][0]["txids"] == [tid(1), tid(4)] and item["pairs"][0]["gapSeconds"] == 58 and item["pairCount"] == 1
    assert item["words"]["pairs"][0]["considerations"] == [] and item["chain"] is None, "no sample was read, so none is claimed"
    assert "sampled transactions" not in text
    r = verify(p)
    assert r.returncode == 0 and "OK:" in r.stdout, r.stdout + r.stderr
    edited = tmp_path / "edited.html"
    edited.write_text(html.replace("A similarity is not a link", "A similarity is a link"), encoding="utf-8")
    assert verify(edited).returncode == 1, "a word changed in the readable section is found"


def test_the_sample_of_the_chain_is_in_the_report_when_one_was_read_and_the_report_asks_for_nothing(tpage, mock, tmp_path):
    scene(tpage, mock); blocks(mock, [700001, 700004, 700006])
    compare(tpage); ask(tpage)
    on_screen = card_texts(tpage.locator("#inspBody .cmpcard"))
    asked = len(block_requests(mock))
    p = make_report(tpage, tmp_path); html = p.read_text(encoding="utf-8"); text = flat(section(html))
    assert len(block_requests(mock)) == asked, "making the report does not ask the data source for anything"
    assert re.search(r"version: v2 / v2 — same \(what most wallets do\).* · 240 of 300 sampled transactions on the chain do the same \(80%\)", text), text
    assert re.search(r"all three together: v2 · locktime none · sequence fffffffd — same.* · 180 of 300 sampled transactions on the chain do the same \(60%\)", text), text
    assert re.search(r"Sample: 300 transactions from blocks 700,001 \(2022-04-15\), 700,004 \(2022-04-15\), 700,006 \(2022-04-15\), pages of 25 spread through each block, read from mempool.space on \d{4}-\d\d-\d\d\.", text)
    assert "a measurement and not a score" in text and "not what these wallets did" in text
    for s in on_screen:
        assert s in text, "the report leaves out what the card says: %r" % s
    chain = evidence(html)["evidence"]["comparisons"]["items"][0]["chain"]
    assert chain["n"] == 300 and [b["height"] for b in chain["blocks"]] == [700001, 700004, 700006] and chain["source"] == "mempool.space" and chain["requests"] == 18
    assert chain["tally"]["n"] == 300
    r = verify(p)
    assert r.returncode == 0 and "OK:" in r.stdout, r.stdout + r.stderr


def test_a_comparison_with_a_hidden_wallet_is_left_out_and_nothing_of_it_is_in_the_report(fpage, mock, tmp_path):
    scene(fpage, mock)
    fpage.uncheck("#focusOn"); settle(fpage)
    compare(fpage)
    assert HEAD in make_report(fpage, tmp_path, "before.html").read_text(encoding="utf-8"), "nothing hidden yet: the comparison is in"
    fpage.evaluate("(id) => window.__hopline.hideIds([id])", "addr:" + addr("bb")); settle(fpage)
    p = make_report(fpage, tmp_path); html = p.read_text(encoding="utf-8")
    assert HEAD not in html and "Group comparisons</b>" not in html, "the only comparison is gone, so is the section"
    assert addr("bb") not in html, "the hidden wallet is not in the report, readable or embedded"
    assert "comparisons" not in evidence(html)["evidence"]
    assert verify(p).returncode == 0


def test_a_comparison_whose_group_is_a_cluster_with_a_hidden_wallet_is_left_out(fpage, mock, tmp_path):
    from chains import IN, OUT, tx
    for n in (1, 2, 3):                                                       # wallets aa and ab are spent together: one owner (a cluster)
        tx(mock, n, [IN(200 + n, 0, "aa", 30000), IN(210 + n, 0, "ab", 30000)], [OUT("aato%d" % n, 59600)])
    for n in (4, 5, 6):
        tx(mock, n, [IN(200 + n, 0, "bb", 50000)], [OUT("bbto%d" % n, 49600)])
    for n in range(1, 7):
        open_query(fpage, tid(n)); settle(fpage)
    fpage.uncheck("#focusOn"); settle(fpage)                                  # the Focus view shows only a part: the whole group must be on screen
    compare(fpage)
    assert fpage.locator("#inspBody .cmpcard").count() == 1, "the comparison was made on screen"
    p = make_report(fpage, tmp_path); html = p.read_text(encoding="utf-8")
    assert HEAD in html and "<code>addr:" in section(html), "nothing hidden yet: the comparison is in"
    fpage.evaluate("(id) => window.__hopline.hideIds([id])", "addr:" + addr("ab")); settle(fpage)
    p = make_report(fpage, tmp_path, "hidden.html"); html = p.read_text(encoding="utf-8")
    assert HEAD not in html and addr("ab") not in html, "a wallet of the group is hidden, though it was never one of the two that were picked"
    assert verify(p).returncode == 0


def test_a_comparison_with_a_transaction_that_is_not_on_screen_is_left_out_as_a_whole(tpage, mock, tmp_path):
    scene(tpage, mock)
    compare(tpage)
    tpage.evaluate("(id) => window.__hopline.hideIds([id])", "tx:" + tid(4)); settle(tpage)
    assert "tx:" + tid(4) not in tpage.evaluate("() => Array.from(window.__hopline.renderer.data.visible.nodes)")
    p = make_report(tpage, tmp_path); html = p.read_text(encoding="utf-8")
    assert HEAD not in html and tid(4) not in html, "one transaction of a group is off screen: the numbers would count what the report does not hold"
    assert "comparisons" not in evidence(html)["evidence"]
    assert verify(p).returncode == 0


def test_the_other_comparisons_are_counted_when_one_is_left_out(tpage, mock, tmp_path):
    scene(tpage, mock)
    from chains import IN, OUT, tx
    for n in (7, 8, 9):
        tx(mock, n, [IN(200 + n, 0, "cc", 50000)], [OUT("ccto%d" % n, 49600)])
        t = mock.routes["/tx/" + tid(n)]
        t["version"] = 2; t["locktime"] = 0; t["vin"][0]["sequence"] = 4294967293
        open_query(tpage, tid(n)); settle(tpage)
    compare(tpage)
    pick(tpage, "addr:" + addr("aa"), "addr:" + addr("cc"))
    tpage.click("#inspBody button:has-text('Compare these two groups')"); settle(tpage)
    tpage.evaluate("(id) => window.__hopline.hideIds([id])", "tx:" + tid(8)); settle(tpage)
    p = make_report(tpage, tmp_path); html = p.read_text(encoding="utf-8"); sec = section(html)
    assert sec.count("<h3>") == 1 and "1 other comparison made in this session is not here: a wallet or a transaction of it is hidden or not on screen." in sec
    ev = evidence(html)["evidence"]["comparisons"]
    assert len(ev["items"]) == 1 and ev["leftOut"] == 1
    assert addr("cc") not in html and tid(8) not in html, "the group that was left out is not named anywhere"
    assert [g["key"] for g in ev["items"][0]["groups"]] == ["addr:" + addr("aa"), "addr:" + addr("bb")]


def test_a_starting_point_that_is_hidden_is_not_named_in_the_comparison(fpage, mock, tmp_path):
    from chains import IN, OUT, tx
    tx(mock, 20, [IN(220, 0, "zz", 320000)], [OUT("aa", 50000)] * 3 + [OUT("bb", 50000)] * 3, spent={i: i + 1 for i in range(6)})          # the coins of both wallets come from transaction 20
    for n in (1, 2, 3):
        tx(mock, n, [IN(20, n - 1, "aa", 50000)], [OUT("aato%d" % n, 49600)])
    for n in (4, 5, 6):
        tx(mock, n, [IN(20, n - 1, "bb", 50000)], [OUT("bbto%d" % n, 49600)])
    for n in (20, 1, 2, 3, 4, 5, 6):
        open_query(fpage, tid(n)); settle(fpage)
    fpage.uncheck("#focusOn"); settle(fpage)
    fpage.evaluate("(id) => { window.__hopline.state.routeRef = id; }", "tx:" + tid(20))              # transaction 20 is the reference, so a starting point
    card = compare(fpage)
    assert "tx 141414\u2026141414" in card.inner_text(), "on screen the group names its starting point: " + card.inner_text()
    before = make_report(fpage, tmp_path, "before.html").read_text(encoding="utf-8")
    assert "tx 141414\u2026141414" in flat(section(before)) and "tx:" + tid(20) in evidence(before)["evidence"]["comparisons"]["items"][0]["groups"][0]["trails"], "nothing hidden yet: it is named"
    fpage.evaluate("(id) => window.__hopline.hideIds([id])", "tx:" + tid(20)); settle(fpage)
    p = make_report(fpage, tmp_path); html = p.read_text(encoding="utf-8")
    item = evidence(html)["evidence"]["comparisons"]["items"][0]
    assert HEAD in html, "the comparison itself is still in: all of both groups is on screen"
    assert "141414\u2026141414" not in flat(section(html)) and tid(20) not in section(html), "the hidden starting point is not named in the words"
    assert all("tx:" + tid(20) not in g["trails"] for g in item["groups"]) and "tx:" + tid(20) not in str(item["startingPoints"]), "nor in the numbers"
    assert verify(p).returncode == 0


def test_a_label_with_markup_is_text_in_the_report(tpage, mock, tmp_path):
    groups_scene(tpage, mock)
    tpage.evaluate("""(a) => { const g = window.__hopline.state.graph; g.annotate('addr:' + a, '<img src=x onerror=window.__pwned=1>Suspect', '</script><script>window.__pwned=2</script>'); window.__hopline.refresh(); }""", addr("aa"))
    compare(tpage)
    p = make_report(tpage, tmp_path); html = p.read_text(encoding="utf-8"); sec = section(html)
    assert "<img src=x onerror" not in html and "<script>window.__pwned" not in html
    assert "&lt;img src=x onerror=window.__pwned=1&gt;Suspect" in sec
    assert verify(p).returncode == 0


def test_without_a_comparison_there_is_no_section(tpage, mock, tmp_path):
    groups_scene(tpage, mock)
    html = make_report(tpage, tmp_path).read_text(encoding="utf-8")
    assert HEAD not in html and "Group comparisons</b>" not in html and "comparisons" not in evidence(html)["evidence"]
