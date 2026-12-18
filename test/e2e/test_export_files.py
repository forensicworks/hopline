"""What leaves the workspace in a file: the relay peers can be left out of the workspace file, every file says which build made it, and a list of files with their hashes can be written.

BlockCypher and RIPE NCC are served by the test (never asked), with documentation addresses and invented names, as in test_relay_network.py.
"""
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

import pytest

from chains import tid
from helpers import idle, open_query, settle, toast_text
from test_relay_network import IP1, NET1, ask_blockcypher, bc, open_export, ripe, scene, select, wait_done  # noqa: F401  (bc and ripe are fixtures)

ROOT = Path(__file__).resolve().parents[2]
BUILD = "abc1234"


@pytest.fixture(autouse=True)
def no_js_errors(errors):
    yield
    assert not errors, "browser reported errors: %s" % errors


def stamp_build(page, build=BUILD):
    """Give the page the id a published copy has on its scripts (a copy run from a folder has none)."""
    page.evaluate("(b) => document.querySelector('script[src*=\"hopline-version.js\"]').setAttribute('src', 'js/hopline-version.js?v=' + b)", build)


def with_peer_and_network(page, mock, bc, ripe):
    scene(page, mock, bc)
    ask_blockcypher(page, 1)
    select(page, "tx:" + tid(1))
    page.check("#chkRelaynet"); page.click("#btnPeerNetwork"); wait_done(page)


def tpage_close(page):
    page.evaluate("() => { const m = document.getElementById('exportMenu'); if (m) m.open = false; }")


def save(page, selector, path):
    open_export(page)
    with page.expect_download() as d:
        page.click(selector)
    d.value.save_as(str(path))
    tpage_close(page)
    return Path(path)


def test_the_menu_says_how_many_transactions_carry_a_peer_and_what_the_file_will_do(tpage, mock, bc, ripe):
    scene(tpage, mock, bc)
    open_export(tpage); settle(tpage)
    assert tpage.is_hidden("#exportPeersHint"), "no peer recorded: nothing to say"
    tpage.evaluate("() => { document.getElementById('exportMenu').open = false; }")
    ask_blockcypher(tpage, 1)
    open_export(tpage); settle(tpage)
    hint = tpage.inner_text("#exportPeersHint")
    assert tpage.is_visible("#exportPeersHint") and hint.startswith("1 transaction here carries a relay peer (an IP address)") and "keeps it" in hint and "Tick the box above" in hint
    assert "warn" in (tpage.get_attribute("#exportPeersHint", "class") or ""), "it is a warning while the file would carry it"
    tpage.check("#exportNoPeers")
    assert tpage.inner_text("#exportPeersHint") == "1 transaction here carries a relay peer. The workspace file will not."
    assert "warn" not in (tpage.get_attribute("#exportPeersHint", "class") or "")
    tpage.uncheck("#exportNoPeers")
    assert "Tick the box above" in tpage.inner_text("#exportPeersHint")


def test_the_workspace_file_keeps_the_peer_unless_asked_and_then_says_it_was_left_out(tpage, mock, bc, ripe, tmp_path):
    with_peer_and_network(tpage, mock, bc, ripe)
    kept = json.loads(save(tpage, "[data-export=json]", tmp_path / "keeps.json").read_text(encoding="utf-8"))
    text = json.dumps(kept)
    assert IP1 in text and "64496" in text and "leftOut" not in kept, "as it always was: the file opens again as the analyst left it"

    open_export(tpage); tpage.check("#exportNoPeers")
    left_path = save(tpage, "[data-export=json]", tmp_path / "left.json")
    raw = left_path.read_text(encoding="utf-8")
    left = json.loads(raw)
    assert IP1 not in raw and "64496" not in raw and "EXAMPLE" not in raw and "relaynet" not in raw, "no peer, no network, anywhere in the file"
    assert left["leftOut"] == {"relayPeers": 1}
    one = next(n for n in left["nodes"] if n["id"] == "tx:" + tid(1))
    assert one["ext"]["blockcypher"]["seen"] is True and one["ext"]["blockcypher"]["received"], "what BlockCypher said about the time stays"
    assert "without the relay peers" in toast_text(tpage).lower()
    # the page itself is untouched: the peer and its network are still on the transaction
    assert tpage.evaluate("() => window.__hopline.state.graph.nodes.get('tx:%s').ext.relaynet.asn" % tid(1)) == 64496
    assert tpage.evaluate("() => window.__hopline.state.graph.nodes.get('tx:%s').ext.blockcypher.relay" % tid(1)) == IP1 + ":8333"
    # and the file with the peers left out opens
    tpage.click("#btnClear"); tpage.click("#btnClear"); settle(tpage)
    tpage.set_input_files("#fileImport", str(left_path)); tpage.wait_for_timeout(900); idle(tpage); settle(tpage)
    assert tpage.evaluate("() => window.__hopline.state.graph.nodes.has('tx:%s')" % tid(1))
    assert tpage.evaluate("() => { const x = window.__hopline.state.graph.nodes.get('tx:%s'); return x.ext ? x.ext.blockcypher.received : null; }" % tid(1)), "the time came back"


def test_every_file_says_which_build_of_hopline_made_it(tpage, mock, bc, ripe, tmp_path):
    with_peer_and_network(tpage, mock, bc, ripe)
    stamp_build(tpage)
    ws = json.loads(save(tpage, "[data-export=json]", tmp_path / "w.json").read_text(encoding="utf-8"))
    assert ws["provenance"]["generator"] == "Hopline workspace " + BUILD
    open_export(tpage)
    html = save(tpage, "[data-export=report]", tmp_path / "r.html").read_text(encoding="utf-8")
    assert "made with Hopline workspace " + BUILD in html, "the report says it in its first lines"
    block = re.search(r'<script type="application/json" id="hopline-evidence">(.*?)</script>', html, re.S).group(1)
    assert json.loads(block)["evidence"]["generatedBy"] == "Hopline workspace " + BUILD, "and in the evidence it embeds, which its hash covers"
    open_export(tpage)
    with tpage.expect_download() as d:
        tpage.click("[data-export=graphml]")
    g = tmp_path / "g.graphml"; d.value.save_as(str(g))
    assert "Hopline workspace " + BUILD in g.read_text(encoding="utf-8")
    # a copy with no id on its scripts says only what it is
    tpage.evaluate("() => document.querySelector('script[src*=\"hopline-version.js\"]').setAttribute('src', 'js/hopline-version.js')")
    ws2 = json.loads(save(tpage, "[data-export=json]", tmp_path / "w2.json").read_text(encoding="utf-8"))
    assert ws2["provenance"]["generator"] == "Hopline workspace"


def listing(page, files, tmp_path, name="list.txt"):
    """Press the button, choose the files in the dialog, and read the list that is written."""
    open_export(page)
    with page.expect_file_chooser() as fc:
        page.click("[data-export=manifest]")
    with page.expect_download() as d:
        fc.value.set_files([str(f) for f in files])
    out = tmp_path / name; d.value.save_as(str(out))
    return out.read_text(encoding="utf-8"), d.value.suggested_filename


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def test_the_list_of_files_gives_size_hash_build_integrity_and_peers_and_is_made_from_the_files_chosen(tpage, mock, bc, ripe, tmp_path):
    with_peer_and_network(tpage, mock, bc, ripe)
    stamp_build(tpage)
    keeps = save(tpage, "[data-export=json]", tmp_path / "keeps.json")
    open_export(tpage); tpage.check("#exportNoPeers")
    left = save(tpage, "[data-export=json]", tmp_path / "left.json")
    report = save(tpage, "[data-export=report]", tmp_path / "report.html")
    note = tmp_path / "note.txt"; note.write_bytes(b"the ransom note\n")
    text, filename = listing(tpage, [keeps, left, report, note], tmp_path)
    assert re.fullmatch(r"hopline-files-\d{8}-\d{4}\.txt", filename)
    assert text.startswith("Files and their SHA-256 hashes\n\nListed 20") and "with Hopline workspace " + BUILD in text
    for f in (keeps, left, report, note):
        assert "SHA-256: " + sha(f) in text and "Size: {:,} bytes".format(f.stat().st_size) in text, "the hash and size are those of the file as it is on disk: " + f.name
    names = re.findall(r"^\d+\. (.+)$", text, re.M)
    assert names == ["keeps.json", "left.json", "report.html", "note.txt"], "in the order they were chosen"
    assert text.count("Hopline workspace file (JSON), made with Hopline workspace " + BUILD) == 2
    assert "recorded on 1 transaction in this file" in text, "the file that keeps the peer says so"
    assert "none, and the file says that they were left out on purpose (1 transaction had one)" in text, "and the one written without says that"
    assert "Hopline investigation report (HTML), made with Hopline workspace " + BUILD in text
    assert re.search(r"Integrity: the evidence data matches the SHA-256 the report states \([0-9a-f]{64}\); the whole file matches its document hash\.", text)
    assert "What it is: not a Hopline workspace file or report" in text
    assert IP1 not in text and "64496" not in text, "the list says that a peer is there, never what it is"


def test_the_list_agrees_with_the_verifier_when_a_report_was_changed(tpage, mock, bc, ripe, tmp_path):
    with_peer_and_network(tpage, mock, bc, ripe)
    report = save(tpage, "[data-export=report]", tmp_path / "report.html")
    ok = subprocess.run([sys.executable, str(ROOT / "tools" / "verify_report.py"), str(report)], capture_output=True, text=True)
    assert ok.returncode == 0, ok.stderr
    text, _ = listing(tpage, [report], tmp_path)
    assert "matches the SHA-256 the report states" in text and "the whole file matches its document hash" in text and "NOT" not in text
    raw = report.read_bytes()
    edited = tmp_path / "edited.html"; edited.write_bytes(raw.replace(b"Hopline investigation report", b"Hopline investigation reporT", 1))
    assert subprocess.run([sys.executable, str(ROOT / "tools" / "verify_report.py"), str(edited)], capture_output=True, text=True).returncode == 1
    text2, _ = listing(tpage, [edited], tmp_path, "list2.txt")
    assert "the whole file does NOT match its document hash" in text2 and "SHA-256: " + sha(edited) in text2, "the same verdict as the verifier, and the hash is of the edited file"
    assert sha(edited) != sha(report)


def test_the_list_needs_no_graph_and_reads_nothing_it_was_not_given(tpage, mock, tmp_path):
    f = tmp_path / "note.txt"; f.write_bytes(b"abc")
    seen = []
    tpage.on("request", lambda r: seen.append(r.url) if not r.url.startswith(("file:", "data:", "blob:")) and "127.0.0.1" not in r.url and "localhost" not in r.url else None)
    text, _ = listing(tpage, [f], tmp_path)
    assert "1. note.txt" in text and "SHA-256: " + hashlib.sha256(b"abc").hexdigest() in text and "Size: 3 bytes" in text
    assert seen == [], "the files are read on this computer and nothing goes anywhere: %s" % seen
    assert "List written: 1 file" in toast_text(tpage)
