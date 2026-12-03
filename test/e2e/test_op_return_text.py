"""What an OP_RETURN says, on the page: text in any script, the protocol Hopline recognises by a marker (Runes, Counterparty), the readable parts of data that is not text. The scripts are real ones of the public
chain (test/fixtures/opreturn_real.json); the transactions around them are invented. Everything the data says is text on the page: a control or invisible character is shown as a dot."""
import csv
import io
import json
import pathlib
import re
import xml.etree.ElementTree as ET

import pytest

from chains import IN, OUT, tid, tx
from conftest import ADDRESS, PAGE_URL
from helpers import open_query, settle, xy
from test_export_sources import download
from test_report import make_report
from test_trace import drawn_texts
from test_wallet_page import cards, goto, wpage  # noqa: F401  (the fixture is used by name)

FX = json.loads((pathlib.Path(__file__).resolve().parents[1] / "fixtures" / "opreturn_real.json").read_text(encoding="utf-8"))["outputs"]
NS = "{http://graphml.graphdrawing.org/xmlns}"
LDQ, RDQ = "“", "”"


@pytest.fixture(autouse=True)
def no_js_errors(errors):
    yield
    assert not errors, "browser reported errors: %s" % errors


def script_of(payload: bytes):
    n = len(payload)
    head = bytes([n]) if n <= 75 else bytes([0x4c, n]) if n <= 255 else bytes([0x4d, n & 255, n >> 8])
    return (b"\x6a" + head + payload).hex()


def data_out(script):
    return {"scriptpubkey": script, "scriptpubkey_type": "op_return", "value": 0}


def data_tx(mock, n, script, first_input=None, sender="sender"):
    """A payment of a marker to a receiver, the data, and the change back: the shape most protocols write. first_input replaces the txid of the first input (the key Counterparty encrypts with)."""
    ins = [IN(90 + n, 0, sender, 500_000)]
    if first_input:
        ins[0]["txid"] = first_input
    tx(mock, n, ins, [OUT("receiver%d" % n, 546), data_out(script), OUT(sender, 499_000)])
    return "data:%s:1" % tid(n)


def details(page, vid):
    page.evaluate("(id) => window.__hopline.setSel([id])", vid); settle(page)
    return page.inner_text("#inspBody")


def labels(page, *ids):
    """What the canvas writes under these vertices (a label is drawn for a selected vertex, and for every one only when zoomed in)."""
    page.evaluate("(ids) => window.__hopline.setSel(ids)", list(ids)); settle(page)
    return drawn_texts(page)


def hover(page, vid):
    page.evaluate("() => window.__hopline.setSel([])"); settle(page)
    p = xy(page, vid); page.mouse.move(p["x"], p["y"])
    page.wait_for_function("() => !document.getElementById('tooltip').hidden && /OP_RETURN/.test(document.getElementById('tooltip').textContent)", timeout=4000)
    return page.inner_text("#tooltip").replace("\n", " ")


# ---- a protocol, named ------------------------------------------------------------------------------------------------------------------
def test_a_runestone_is_named_in_the_details_the_hover_card_and_on_the_canvas(page, mock):
    vid = data_tx(mock, 1, FX["runes"]["script"])
    open_query(page, tid(1))
    assert "Runes" in labels(page, vid) and "OP_RETURN" not in labels(page, vid), "the hexagon says what it is"
    body = details(page, vid)
    assert "Protocol" in body and "Runes runestone. The script is OP_RETURN followed by OP_13" in body, body
    assert "not in the bitcoin amounts of this transaction" in body and "does not decode it" in body
    assert "Hex" in body and "Readable parts" not in body
    tip = hover(page, vid)
    assert "OP_RETURN Runes runestone (not decoded) · " in tip, tip


def test_a_counterparty_message_is_found_by_decrypting_with_the_first_input_and_not_otherwise(page, mock):
    e = FX["counterparty_a"]
    a = data_tx(mock, 1, e["script"], e["firstInput"])
    b = data_tx(mock, 2, e["script"], tid(7), sender="bob")
    open_query(page, tid(1)); open_query(page, tid(2))
    texts = labels(page, a, b)
    assert "Counterparty" in texts and texts.count("OP_RETURN") == 1, "one of the two is named: the one whose first input is the key"
    body = details(page, a)
    assert "Counterparty message." in body and "CNTRPRTY" in body and "encrypts its data with the transaction ID of the first input" in body, body
    assert "Protocol" not in details(page, b), "the same data under another first input is just data"
    assert "OP_RETURN Counterparty message (not decoded) · " in hover(page, a)
    assert "Counterparty" not in hover(page, b)


def test_open_assets_and_the_witness_commitment_are_named_too(page, mock):
    a = data_tx(mock, 1, FX["openassets_a"]["script"])
    open_query(page, tid(1))
    body = details(page, a)
    assert "Open Assets marker." in body and "coloured coins" in body, body
    assert "Open Assets" in labels(page, a)
    cb = FX["witness"]["script"]
    mock.routes["/tx/" + tid(2)] = {"txid": tid(2), "fee": 0, "weight": 800, "status": {"confirmed": True, "block_height": 880000, "block_time": 1730000000},
                                    "vin": [{"txid": "00" * 32, "vout": 4294967295, "is_coinbase": True, "prevout": None}],
                                    "vout": [OUT("miner", 312_500_000), data_out(cb)]}
    mock.routes["/tx/" + tid(2) + "/outspends"] = [{"spent": False}, {"spent": False}]
    open_query(page, tid(2))
    body = details(page, "data:%s:1" % tid(2))
    assert "Witness commitment." in body and "BIP 141" in body and "not a message" in body, body
    other = data_tx(mock, 3, cb)
    open_query(page, tid(3))
    assert "Protocol" not in details(page, other), "the same data in a transaction that spends something is just data"


# ---- text ------------------------------------------------------------------------------------------------------------------------------
def test_text_in_any_script_is_read_and_a_label_never_cuts_a_character_in_half(page, mock):
    cyr = data_tx(mock, 1, script_of("Привет, мир".encode("utf-8")))
    rocket = data_tx(mock, 2, script_of(("🚀" * 30).encode("utf-8")), sender="bob")
    heart = data_tx(mock, 3, FX["text_heart"]["script"], sender="carol")                              # a real message of the chain: a heart and its variation selector
    open_query(page, tid(1)); open_query(page, tid(2)); open_query(page, tid(3))
    texts = labels(page, cyr, rocket, heart)
    assert LDQ + chr(0x2764) + chr(0xfe0f) + RDQ in texts
    assert LDQ + "Привет, мир" + RDQ in texts, "the label is the text, quoted"
    assert LDQ + "🚀" * 18 + RDQ in texts, "a label shows eighteen characters, never half of one"
    assert not any("�" in t or any(0xd800 <= ord(c) <= 0xdfff for c in t) for t in texts)
    body = details(page, cyr)
    assert "Text" in body and "Привет, мир" in body and "Protocol" not in body and "Readable parts" not in body
    assert "🚀" * 30 in details(page, rocket)
    assert "OP_RETURN Привет, мир" in hover(page, cyr)


def test_invisible_and_reordering_characters_are_dots_on_the_page(page, mock):
    evil = data_tx(mock, 1, script_of("abcdefghij\u202eklmnopqrst\u200buvwxyz".encode("utf-8")))
    open_query(page, tid(1))
    body = details(page, evil)
    assert "abcdefghij.klmnopqrst.uvwxyz" in body, body
    assert "\u202e" not in body and "\u200b" not in body
    tip = hover(page, evil)
    assert "abcdefghij.klmnopqrst.uvwxyz" in tip and "\u202e" not in tip
    assert not any("\u202e" in t or "\u200b" in t for t in labels(page, evil))


# ---- readable parts ------------------------------------------------------------------------------------------------------------------
def test_the_readable_parts_of_data_that_is_not_text_are_offered_as_such(page, mock):
    hemi = data_tx(mock, 1, FX["parts_hemi"]["script"])
    lifi = data_tx(mock, 2, FX["parts_lifi"]["script"], sender="bob")
    plain = data_tx(mock, 3, FX["hex_hash"]["script"], sender="carol")
    stacks = data_tx(mock, 4, FX["hex_stacks"]["script"], sender="dave")
    for n in (1, 2, 3, 4):
        open_query(page, tid(n))
    body = details(page, hemi)
    assert "Readable parts" in body and LDQ + "HEMI" + RDQ in body and "or a run that turns up by chance in a hash" in body, body
    assert "Protocol" not in body and "Hex" in body
    assert LDQ + "=|lifi" + RDQ in details(page, lifi)
    tip = hover(page, hemi)
    assert "OP_RETURN readable parts: " + LDQ + "HEMI" + RDQ + " · " in tip, tip
    assert labels(page, hemi, lifi, plain, stacks).count("OP_RETURN") == 4, "the hexagons of data that is not text stay as they were"
    for vid in (plain, stacks):
        b = details(page, vid)
        assert "Readable parts" not in b and "Protocol" not in b and "Hex" in b, "binary data with nothing to say is its hex"
    assert "OP_RETURN " + FX["hex_hash"]["script"][4:44] in hover(page, plain)


# ---- what a file says is not trusted -------------------------------------------------------------------------------------------------
def test_a_workspace_file_cannot_put_a_name_or_markup_of_its_own_into_the_details(fpage, ctx, mock, tmp_path):
    vid = data_tx(mock, 1, FX["runes"]["script"])
    open_query(fpage, tid(1))
    fpage.click("#exportMenu summary")
    with fpage.expect_download() as dl:
        fpage.click("[data-export=json]")
    p = tmp_path / "w.json"; dl.value.save_as(p)
    d = json.loads(p.read_text(encoding="utf-8"))
    node = [n for n in d["nodes"] if n["id"] == vid][0]
    assert node["dataProtocol"] == "runes", "the workspace file keeps it"
    node["dataProtocol"] = "constructor"
    node["dataParts"] = ["<img src=x onerror=window.__pwned=1>", 5, None, {"a": 1}, "ok", "two", "three", "four", "five"]
    other = ctx.new_page(); errors = []
    other.on("pageerror", lambda e: errors.append(str(e)))
    other.goto(PAGE_URL); other.wait_for_function("window.__hopline && window.__hopline.renderer")
    other.set_input_files("#fileImport", files=[{"name": "w.json", "mimeType": "application/json", "buffer": json.dumps(d).encode()}])
    other.wait_for_function("() => window.__hopline.state.graph.nodes.size > 0", timeout=20000); settle(other)
    other.evaluate("(id) => window.__hopline.setSel([id])", vid); settle(other)
    body = other.inner_text("#inspBody")
    assert "Protocol" not in body and "Object" not in body and "undefined" not in body, body
    assert LDQ + "<img src=x onerror=window.__pwned=1>" + RDQ in body, "markup is shown as text"
    assert LDQ + "ok" + RDQ in body and LDQ + "three" + RDQ in body and LDQ + "four" + RDQ not in body, "four parts at most, strings only"
    assert other.evaluate("() => window.__pwned") is None and other.locator("#inspBody img").count() == 0
    assert not errors


# ---- the exports and the report ---------------------------------------------------------------------------------------------------------
def test_the_exports_carry_the_protocol_and_the_parts(page, mock, tmp_path):
    e = FX["counterparty_a"]
    data_tx(mock, 1, FX["runes"]["script"]); data_tx(mock, 2, FX["parts_lifi"]["script"], sender="bob"); data_tx(mock, 3, e["script"], e["firstInput"], sender="carol")
    data_tx(mock, 4, script_of("Привет, мир".encode("utf-8")), sender="dave")
    for n in (1, 2, 3, 4):
        open_query(page, tid(n))
    rows = list(csv.reader(io.StringIO(download(page, "csv-nodes", tmp_path))))
    c = rows[0].index
    by = {r[0]: r for r in rows[1:]}
    assert by["data:%s:1" % tid(1)][c("op_return_protocol")] == "Runes runestone"
    assert by["data:%s:1" % tid(3)][c("op_return_protocol")] == "Counterparty message"
    assert by["data:%s:1" % tid(2)][c("op_return_parts")] == "'=|lifi", "a part that starts with = cannot run as a formula in a spreadsheet"
    assert by["data:%s:1" % tid(4)][c("op_return_text")] == "Привет, мир"
    root = ET.fromstring(download(page, "graphml", tmp_path))
    names = {k.get("id"): k.get("attr.name") for k in root.iter(NS + "key")}
    assert "op_return_protocol" in names.values() and "op_return_parts" in names.values()
    got = {names[d.get("key")]: d.text for n in root.iter(NS + "node") if n.get("id") == "data:%s:1" % tid(1) for d in n.iter(NS + "data")}
    assert got["op_return_protocol"] == "Runes runestone"


def test_the_report_says_what_kind_of_data_an_op_return_holds(page, mock, tmp_path):
    e = FX["counterparty_a"]
    data_tx(mock, 1, FX["runes"]["script"]); data_tx(mock, 2, e["script"], e["firstInput"], sender="bob"); data_tx(mock, 3, FX["parts_hemi"]["script"], sender="carol")
    for n in (1, 2, 3):
        open_query(page, tid(n))
    html = make_report(page, tmp_path).read_text(encoding="utf-8")
    assert "OP_RETURN Runes runestone (not decoded) · " in html
    assert "OP_RETURN Counterparty message (not decoded) · " in html
    assert "OP_RETURN readable parts: " + LDQ + "HEMI" + RDQ + " · " in html


# ---- the wallet page -------------------------------------------------------------------------------------------------------------------------
def test_the_wallet_page_names_the_data_in_the_ledger(wpage, mock):
    e = FX["counterparty_a"]
    o = OUT("x", 5000); o["scriptpubkey_address"] = ADDRESS
    t = tx(mock, 80, [IN(5, 0, "payer", 9000)], [o, data_out(FX["runes"]["script"]), data_out(e["script"]), data_out(FX["parts_hemi"]["script"]), data_out(FX["hex_hash"]["script"]), data_out("6a5d"),
                                                    data_out(script_of("Привет, мир".encode("utf-8")))])
    mock.routes["/tx/" + t[3:]]["vin"][0]["txid"] = e["firstInput"]
    mock.routes["/address/" + ADDRESS + "/txs"] = [mock.routes["/tx/" + t[3:]]]
    goto(wpage)
    body = cards(wpage).first.inner_text()
    assert "OP_RETURN Runes runestone (not decoded) · " in body, body
    assert re.search(r"OP_RETURN Runes runestone \(not decoded\)(?! ·)", body), "a runestone with nothing pushed is named, with no hex after it"
    assert "OP_RETURN Counterparty message (not decoded) · " in body, "decrypted with the first input of the transaction"
    assert "OP_RETURN readable parts: " + LDQ + "HEMI" + RDQ + " · " in body
    assert "OP_RETURN " + FX["hex_hash"]["script"][4:44] in body
    assert "OP_RETURN " + LDQ + "Привет, мир" + RDQ in body
