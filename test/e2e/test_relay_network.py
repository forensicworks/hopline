"""Whose network is the peer on: the card in a transaction's details, for several selected, the file, the report and the words.

A service that watched a transaction arrive (BlockCypher) can name the first peer that passed it on: an IP address. RIPE NCC can say which network announces that address and whom the registry lists
for it. The answers here are made up (BlockCypher and RIPE NCC are served by the test, never asked), with documentation addresses and invented names: the first peer is on one network, the
second on another.
"""
import json
import re
from urllib.parse import parse_qs, urlparse

import pytest

from chains import IN, OUT, addr, tid, tx
from helpers import idle, open_query, selected, settle, toast_text, xy

PEER1, PEER2 = "203.0.113.9:8333", "198.51.100.77:8333"
IP1, IP2 = "203.0.113.9", "198.51.100.77"
BLOCK1 = 1650000000 + 1 * 600
BLOCK2 = 1650000000 + 2 * 600
NET1 = "AS64496 EXAMPLE-AS Example Hosting Ltd"
NET2 = "AS64497 OTHER-AS Other Net"


class BlockCypher:
    """The first-seen service as the test makes it: answers from `replies`, 404 for a transaction it does not know."""
    def __init__(self):
        self.requests, self.replies = [], {}

    def handle(self, route):
        url = route.request.url
        self.requests.append(url)
        m = re.search(r"/txs/([0-9a-f]{64})", url)
        head = {"access-control-allow-origin": "*"}
        body = self.replies.get(m.group(1)) if m else None
        if body is None:
            return route.fulfill(status=404, headers=head, json={"error": "Transaction not found."})
        route.fulfill(status=200, headers=head, json=body)


class Ripe:
    """RIPE NCC as the test makes it: records every request and answers by the address asked about (the first peer's network, the second's, or one for anything else)."""
    NETS = {
        IP1: dict(asn=64496, holder="EXAMPLE-AS Example Hosting Ltd", prefix="203.0.113.0/24", netname="EXAMPLE-NET", country="NL"),
        IP2: dict(asn=64497, holder="OTHER-AS Other Net", prefix="198.51.100.0/24", netname="OTHER-NET", country="DE"),
    }

    def __init__(self):
        self.requests, self.status = [], None

    def handle(self, route):
        url = route.request.url
        self.requests.append(url)
        head = {"access-control-allow-origin": "*"}
        if self.status:
            return route.fulfill(status=self.status, headers=head, json={"status": "error", "messages": [["error", "too many requests"]]})
        u = urlparse(url)
        call, ip = u.path.split("/")[2], parse_qs(u.query)["resource"][0]
        n = self.NETS[ip]
        if call == "prefix-overview":
            body = {"status": "ok", "data": {"announced": True, "asns": [{"asn": n["asn"], "holder": n["holder"]}], "resource": n["prefix"], "type": "prefix"}}
        else:
            body = {"status": "ok", "data": {"authorities": ["ripe"], "records": [[
                {"key": "inetnum", "value": n["prefix"]}, {"key": "netname", "value": n["netname"]}, {"key": "country", "value": n["country"]}, {"key": "status", "value": "ASSIGNED PA"},
                {"key": "admin-c", "value": "XX1-RIPE"}]]}}
        route.fulfill(status=200, headers=head, json=body)

    def asked(self):
        """The address each request asked about, in order."""
        return [parse_qs(urlparse(u).query)["resource"][0] for u in self.requests]


@pytest.fixture
def bc(ctx):
    b = BlockCypher()
    ctx.route(re.compile(r"^https://api\.blockcypher\.com/"), b.handle)
    return b


@pytest.fixture
def ripe(ctx):
    r = Ripe()
    ctx.route(re.compile(r"^https://stat\.ripe\.net/"), r.handle)
    return r


@pytest.fixture(autouse=True)
def no_js_errors(errors):
    yield
    assert not errors, "browser reported errors: %s" % errors


def scene(page, mock, bc, peer1=PEER1, peer2=PEER2):
    """Transaction 1 pays a and b, a is spent by transaction 2. BlockCypher saw both before their blocks and names a peer for each (a peer of None: it names none)."""
    tx(mock, 1, [IN(90, 0, "src", 200000)], [OUT("a", 150000), OUT("b", 49000)], spent={0: 2})
    tx(mock, 2, [IN(1, 0, "a", 150000)], [OUT("c", 140000)])
    for n, block, peer in ((1, BLOCK1, peer1), (2, BLOCK2, peer2)):
        r = {"hash": tid(n), "block_height": 700000 + n, "confirmed": "2023-03-04T10:2%d:00Z" % n, "received": "2023-03-04T10:1%d:00.500Z" % n, "double_spend": False}
        if peer:
            r["relayed_by"] = peer
        bc.replies[tid(n)] = r
    open_query(page, tid(1)); settle(page)
    page.evaluate("() => window.__hopline.traceExpand('tx:' + '%s', 'next')" % tid(1)); idle(page); settle(page)
    page.evaluate("() => window.__hopline.traceExpand('addr:' + '%s', 'next')" % addr("a")); idle(page); settle(page)       # both transactions are on screen


def select(page, *ids):
    page.evaluate("(ids) => window.__hopline.setSel(ids)", list(ids)); settle(page)


def wait_done(page):
    page.wait_for_function("() => !window.__hopline.state.ext.busy", timeout=20000)
    idle(page); settle(page)


def ask_blockcypher(page, *ns):
    """Ask BlockCypher about transaction(s), as a person does: select, tick its box, press the button."""
    select(page, *["tx:" + tid(n) for n in ns])
    if len(ns) == 1:
        page.check("#chkBlockcypher"); page.click("#btnFirstSeen")
    else:
        page.check("#chkAskTimes"); page.click("#btnAskTimes")
    wait_done(page)


def net(page, n):
    return page.evaluate("(id) => { const x = window.__hopline.state.graph.nodes.get(id); return x && x.ext ? x.ext.relaynet || null : null; }", "tx:" + tid(n))


def card(page):
    return page.inner_text("#peerNetwork")


def open_export(page):
    """Open the Export menu (it closes after some exports)."""
    page.evaluate("() => { const m = document.getElementById('exportMenu'); if (m) m.open = true; }")


def test_there_is_no_card_for_a_network_until_a_service_has_named_a_peer(tpage, mock, bc, ripe):
    scene(tpage, mock, bc)
    select(tpage, "tx:" + tid(1))
    assert tpage.locator("#peerNetwork").count() == 0 and "network of the peer" not in tpage.inner_text("#inspBody").lower(), "no peer is recorded: nothing to ask about"
    select(tpage, "tx:" + tid(1), "tx:" + tid(2))
    assert tpage.locator("#peerNetworkList").count() == 0, "and with two selected, nothing either"
    ask_blockcypher(tpage, 1)
    select(tpage, "tx:" + tid(1))
    assert tpage.locator("#peerNetwork").count() == 1, "BlockCypher named a peer: now there is something to look up"
    assert ripe.requests == [], "and still nothing was sent"


def test_the_box_names_the_address_that_is_sent_and_the_button_waits_for_the_tick(tpage, mock, bc, ripe):
    scene(tpage, mock, bc)
    ask_blockcypher(tpage, 1)
    select(tpage, "tx:" + tid(1))
    assert "Send the peer's IP address (%s) to RIPE NCC (RIPEstat) (stat.ripe.net)" % IP1 in card(tpage), "it says that the address of the peer is what leaves, and where to"
    assert "transaction id" not in tpage.get_attribute("#btnPeerNetwork", "title").replace("(not the transaction id)", ""), "the tip does not claim to send the id"
    assert "not the transaction id" in tpage.get_attribute("#btnPeerNetwork", "title")
    assert tpage.is_disabled("#btnPeerNetwork") and not tpage.is_checked("#chkRelaynet")
    assert tpage.inner_text("#btnPeerNetwork") == "Tick the box to look up the network"
    dialogs = []
    tpage.on("dialog", lambda d: (dialogs.append(d.message), d.dismiss()))
    tpage.check("#chkRelaynet")
    assert tpage.is_enabled("#btnPeerNetwork") and tpage.inner_text("#btnPeerNetwork") == "Look up whose network the peer is on"
    tpage.uncheck("#chkRelaynet")
    assert tpage.is_disabled("#btnPeerNetwork")
    assert ripe.requests == [] and net(tpage, 1) is None and dialogs == [], "nothing was sent, nothing was kept, and no dialog came up"


def test_the_answer_is_a_card_and_only_the_peers_address_was_sent(tpage, mock, bc, ripe):
    scene(tpage, mock, bc)
    ask_blockcypher(tpage, 1)
    asked_bc = len(bc.requests)
    select(tpage, "tx:" + tid(1))
    tpage.check("#chkRelaynet"); tpage.click("#btnPeerNetwork"); wait_done(tpage)
    assert ripe.asked() == [IP1, IP1], "the routing and the registry, for the one address, without its port"
    assert [urlparse(u).path for u in ripe.requests] == ["/data/prefix-overview/data.json", "/data/whois/data.json"]
    assert all(tid(1) not in u and "8333" not in u for u in ripe.requests), "neither the transaction id nor the port was sent"
    assert len(bc.requests) == asked_bc, "BlockCypher was not asked again"
    c = card(tpage)
    assert NET1 in c and "203.0.113.0/24" in c and "EXAMPLE-NET" in c and "NL" in c and "RIPE NCC" in c
    assert "not part of the blockchain" in c and "who runs the range, not who used it" in c, "and what it does not say"
    e = net(tpage, 1)
    assert e["found"] is True and e["asn"] == 64496 and e["relay"] == IP1 and e["netName"] == "EXAMPLE-NET" and e["registry"] == "ripe" and e["registryRead"] is True
    assert "XX1-RIPE" not in e["raw"], "what was read is kept, not the whole reply"
    assert "1 with a network" in toast_text(tpage)
    assert tpage.inner_text("#btnPeerNetwork") == "Look up the network again"
    assert tpage.locator("#peerNetwork .extcard").count() == 1 and tpage.locator("#btnFirstSeen").count() == 1, "the time evidence has its own box and button, apart from this"
    assert tpage.locator("#peerNetwork .extcard .copybtn").count() == 1, "one copy button: beside the peer's address, not beside the other rows"
    tpage.evaluate("""() => { window.__copied = []; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (t) => { window.__copied.push(t); return Promise.resolve(); } } }); }""")
    tpage.locator("#peerNetwork .extcard dd", has_text=IP1).locator(".copybtn").click()
    tpage.wait_for_function("() => window.__copied.length > 0")
    assert tpage.evaluate("() => window.__copied") == [IP1], "the address alone, to paste into other tools"


def test_it_says_how_many_of_the_peers_looked_up_share_the_network(tpage, mock, bc, ripe):
    scene(tpage, mock, bc)
    ask_blockcypher(tpage, 1, 2)
    select(tpage, "tx:" + tid(1))
    tpage.check("#chkRelaynet"); tpage.click("#btnPeerNetwork"); wait_done(tpage)
    assert "This is the only peer looked up on this canvas so far" in tpage.inner_text("#peerShare")
    select(tpage, "tx:" + tid(2))
    tpage.check("#chkRelaynet"); tpage.click("#btnPeerNetwork"); wait_done(tpage)
    assert tpage.inner_text("#peerShare") == "On this canvas, 1 of the 2 peers that were looked up are on this network (%s)." % NET2
    select(tpage, "tx:" + tid(1))
    assert tpage.inner_text("#peerShare") == "On this canvas, 1 of the 2 peers that were looked up are on this network (%s)." % NET1
    assert ripe.asked() == [IP1, IP1, IP2, IP2]


def test_several_selected_list_the_networks_of_their_peers_and_one_button_asks_the_rest(tpage, mock, bc, ripe):
    scene(tpage, mock, bc)
    ask_blockcypher(tpage, 1, 2)
    select(tpage, "tx:" + tid(1), "tx:" + tid(2))
    assert "network of the peer (2 transactions)" in tpage.inner_text("#peerNetworkList").lower()
    assert "Send the 2 peer IP addresses to RIPE NCC (RIPEstat) (stat.ripe.net)" in tpage.inner_text("#peerNetworkList")
    assert tpage.is_disabled("#btnAskNetworks") and tpage.inner_text("#btnAskNetworks") == "Tick the box to look up the networks"
    tpage.check("#chkAskNetworks")
    assert tpage.inner_text("#btnAskNetworks") == "Look up the networks of 2 peers"
    assert ripe.requests == []
    tpage.click("#btnAskNetworks"); wait_done(tpage)
    assert sorted(set(ripe.asked())) == sorted([IP1, IP2]) and len(ripe.requests) == 4, "two requests for each of the two peers"
    select(tpage, "tx:" + tid(1), "tx:" + tid(2))
    t = tpage.inner_text("#peerNetworkList")
    assert "RIPEstat was asked about 2: 2 with a network." in t, t
    assert tpage.inner_text("#peerNetworks") == "Networks of those peers: %s ×1, %s ×1." % (NET1, NET2), "each network, and how many of the peers are on it"
    assert tpage.locator("#btnAskNetworks").count() == 0, "all were asked: nothing is left to ask"
    assert net(tpage, 1)["asn"] == 64496 and net(tpage, 2)["asn"] == 64497


def test_a_tor_or_private_peer_has_nothing_to_look_up_and_nothing_is_sent(tpage, mock, bc, ripe):
    scene(tpage, mock, bc, peer1="abcdefghijklmnop.onion:8333", peer2="10.0.0.5:8333")
    ask_blockcypher(tpage, 1, 2)
    select(tpage, "tx:" + tid(1))
    assert "The peer is a Tor address: it has no network to look up." in card(tpage) and tpage.locator("#btnPeerNetwork").count() == 0
    select(tpage, "tx:" + tid(2))
    assert "The peer is not a public address: it has no network to look up." in card(tpage) and tpage.locator("#btnPeerNetwork").count() == 0
    select(tpage, "tx:" + tid(1), "tx:" + tid(2))
    assert tpage.locator("#peerNetworkList").count() == 0, "with two of them selected, there is nothing to ask either"
    assert ripe.requests == []


def test_a_transaction_whose_peer_is_not_known_has_no_card(tpage, mock, bc, ripe):
    scene(tpage, mock, bc, peer1=None, peer2=None)
    ask_blockcypher(tpage, 1)
    select(tpage, "tx:" + tid(1))
    assert tpage.locator("#peerNetwork").count() == 0 and ripe.requests == []


def test_over_tor_it_is_not_asked_and_nothing_is_sent(tpage, mock, bc, ripe):
    scene(tpage, mock, bc)
    ask_blockcypher(tpage, 1, 2)
    tpage.click("#sideTab"); tpage.select_option("#source", "tor")
    select(tpage, "tx:" + tid(1))
    tpage.check("#chkRelaynet"); tpage.click("#btnPeerNetwork")
    assert "Tor" in toast_text(tpage) and ripe.requests == [] and net(tpage, 1) is None
    select(tpage, "tx:" + tid(1), "tx:" + tid(2))
    tpage.check("#chkAskNetworks"); tpage.click("#btnAskNetworks")
    assert "Tor" in toast_text(tpage) and ripe.requests == []


def test_a_request_limit_says_so_and_keeps_nothing(tpage, mock, bc, ripe):
    scene(tpage, mock, bc)
    ask_blockcypher(tpage, 1)
    ripe.status = 429
    select(tpage, "tx:" + tid(1))
    tpage.check("#chkRelaynet"); tpage.click("#btnPeerNetwork"); wait_done(tpage)
    assert "request limit" in toast_text(tpage) and net(tpage, 1) is None
    assert len(ripe.requests) == 1, "the registry is not asked when the routing was refused"


def test_the_result_can_be_removed_and_the_count_follows(tpage, mock, bc, ripe):
    scene(tpage, mock, bc)
    ask_blockcypher(tpage, 1)
    select(tpage, "tx:" + tid(1))
    tpage.check("#chkRelaynet"); tpage.click("#btnPeerNetwork"); wait_done(tpage)
    assert net(tpage, 1) is not None
    tpage.locator("#peerNetwork .extcard button", has_text="Remove result").click(); settle(tpage)
    assert net(tpage, 1) is None and tpage.locator("#peerNetwork .extcard").count() == 0 and tpage.locator("#peerShare").count() == 0
    assert tpage.inner_text("#btnPeerNetwork") == "Look up whose network the peer is on", "and it can be asked again"


def test_the_right_click_menu_offers_it_only_with_a_peer_and_goes_to_the_box(tpage, mock, bc, ripe):
    scene(tpage, mock, bc)
    p = xy(tpage, "tx:" + tid(1))
    tpage.mouse.click(p["x"], p["y"], button="right")
    assert not any("whose network" in t for t in tpage.locator("#ctxMenu [role=menuitem]").all_inner_texts()), "no peer recorded: not offered"
    tpage.keyboard.press("Escape")
    ask_blockcypher(tpage, 1)
    p = xy(tpage, "tx:" + tid(1))
    tpage.mouse.click(p["x"], p["y"], button="right")
    items = tpage.locator("#ctxMenu [role=menuitem]").all_inner_texts()
    assert any("Look up whose network the peer is on" in t for t in items), items
    tpage.locator("#ctxMenu [role=menuitem]", has_text="Look up whose network the peer is on").first.click(); settle(tpage)
    assert selected(tpage) == ["tx:" + tid(1)]
    assert tpage.evaluate("() => document.activeElement && document.activeElement.id") == "chkRelaynet", "with the box in front of you"
    assert ripe.requests == [], "and nothing was sent"


def test_the_answer_survives_a_file_and_the_link_and_the_nodes_csv_do_not_carry_it(tpage, mock, bc, ripe, tmp_path):
    scene(tpage, mock, bc)
    ask_blockcypher(tpage, 1)
    select(tpage, "tx:" + tid(1))
    tpage.check("#chkRelaynet"); tpage.click("#btnPeerNetwork"); wait_done(tpage)
    open_export(tpage)
    with tpage.expect_download() as d:
        tpage.click("[data-export=json]")
    f = tmp_path / "w.json"; d.value.save_as(str(f))
    data = json.loads(f.read_text(encoding="utf-8"))
    by_id = {n["id"]: n for n in data["nodes"]}
    kept = by_id["tx:" + tid(1)]["ext"]["relaynet"]
    assert kept["asn"] == 64496 and kept["relay"] == IP1 and kept["netName"] == "EXAMPLE-NET" and "ext" not in by_id["addr:" + addr("a")], "the workspace file keeps it, with the peer it is about, on the transaction only"
    tpage.evaluate("""() => { window.__copied = []; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (t) => { window.__copied.push(t); return Promise.resolve(); } } }); }""")
    open_export(tpage)
    tpage.click("[data-export=link]"); tpage.wait_for_function("() => window.__copied.length > 0", timeout=15000)
    link = tpage.evaluate("() => window.__copied[0]")
    assert IP1 not in link and "relaynet" not in link and "EXAMPLE" not in link and "64496" not in link, "a link to the canvas carries neither the peer nor its network"
    open_export(tpage)
    with tpage.expect_download() as d:
        tpage.click("[data-export=csv-nodes]")
    c = tmp_path / "n.csv"; d.value.save_as(str(c))
    csv = c.read_text(encoding="utf-8")
    assert "BlockCypher: first seen" in csv and "EXAMPLE" not in csv and "64496" not in csv and IP1 not in csv, "a CSV that gets passed around carries neither the peer nor its network"
    tpage.evaluate("() => { const m = document.getElementById('exportMenu'); if (m) m.open = false; }")
    tpage.click("#btnClear"); tpage.click("#btnClear"); settle(tpage)
    tpage.set_input_files("#fileImport", str(f)); tpage.wait_for_timeout(900); idle(tpage); settle(tpage)
    assert net(tpage, 1)["asn"] == 64496 and net(tpage, 1)["relay"] == IP1, "and it comes back with the file"
    select(tpage, "tx:" + tid(1))
    assert NET1 in card(tpage), "the card comes back with the file"


def report_html(page, tmp_path, with_peers):
    open_export(page)
    if with_peers:
        page.check("#reportRelay")
    with page.expect_download() as dl:
        page.click("[data-export=report]")
    p = tmp_path / ("r-%s.html" % with_peers); dl.value.save_as(p)
    return p.read_text(encoding="utf-8")


def test_the_report_leaves_the_network_out_with_the_peer_and_shows_it_under_the_peer_when_asked(tpage, mock, bc, ripe, tmp_path):
    scene(tpage, mock, bc)
    ask_blockcypher(tpage, 1)
    select(tpage, "tx:" + tid(1))
    tpage.check("#chkRelaynet"); tpage.click("#btnPeerNetwork"); wait_done(tpage)
    assert tpage.evaluate("() => document.getElementById('reportRelay').checked") is False, "the peers are left out unless asked for"
    without = report_html(tpage, tmp_path, False)
    assert "When transactions were first seen" in without and "The peers that passed the transactions on were left out of this report" in without
    for secret in (IP1, "AS64496", "EXAMPLE-NET", "Example Hosting", "RIPEstat", "stat.ripe.net"):
        assert secret not in without, "%s: not in the table and not in the data embedded in the file" % secret
    with_ = report_html(tpage, tmp_path, True)
    assert IP1 + ":8333</code><br><span class=\"hint\">" + NET1 + ", 203.0.113.0/24, registered as EXAMPLE-NET (NL)</span>" in with_, "under the peer"
    assert "what RIPE NCC's RIPEstat said on the day it was asked" in with_
    assert "Include the relay peers (IP addresses) and their networks" in tpage.locator("label:has(#reportRelay)").text_content()
