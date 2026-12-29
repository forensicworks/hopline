"""The facts appendix: one Markdown file that ends with the SHA-256 of its text, and four csv tables, made from what is on screen and from nothing a rule guessed.

The scene is the one of test_sources.py after the look-up of test_report_sections.py: a victim pays the reference wallet, which passes 30,000 to a, a service sweeps three coins into one transaction (5)
and pays the wallet "exch". Transactions 1, 2, 5, 81 and 82 are loaded; 94 is only named (it made the coin that 82 spends).
"""
import csv
import hashlib
import io
import pathlib
import re
import subprocess

import pytest

from chains import addr, tid
from helpers import settle, toast_text
from test_report import make_report, open_menu
from test_report_sections import compare_with, earlier_file, look_up_and_draw, name_the_service
from test_sources import scene
from test_update_from_chain import export_json

FILES = ("timeline", "movements", "wallets", "reconciliations")


@pytest.fixture(autouse=True)
def no_js_errors(errors):
    yield
    assert not errors, "browser reported errors: %s" % errors


def prepared(tpage, mock):
    scene(tpage, mock)
    name_the_service(tpage)
    look_up_and_draw(tpage)


def make_md(page, tmp_path, name="facts.md"):
    open_menu(page)
    with page.expect_download() as dl:
        page.click("[data-export=facts]")
    p = tmp_path / name
    dl.value.save_as(p)
    assert re.fullmatch(r"hopline-facts-\d{8}-\d{4}\.md", dl.value.suggested_filename), dl.value.suggested_filename
    assert not page.evaluate("() => document.getElementById('exportMenu').open"), "the menu closes after the file is made, like the report's"
    return p.read_text(encoding="utf-8")


def make_csv(page, tmp_path, table):
    open_menu(page)
    with page.expect_download() as dl:
        page.click("[data-export=facts-%s]" % table)
    p = tmp_path / ("%s.csv" % table)
    dl.value.save_as(p)
    assert re.fullmatch(r"hopline-facts-%s-\d{8}-\d{4}\.csv" % table, dl.value.suggested_filename), dl.value.suggested_filename
    assert page.evaluate("() => document.getElementById('exportMenu').open"), "the menu stays open for the next table"
    return p.read_bytes()


def rows_of(raw):
    assert raw.startswith(b"\xef\xbb\xbf"), "the page adds the byte-order mark so that a spreadsheet reads the UTF-8"
    return list(csv.DictReader(io.StringIO(raw.decode("utf-8-sig"), newline="")))


def test_the_markdown_is_made_from_what_is_on_screen_and_its_hash_is_over_the_text_above_the_heading(tpage, mock, tmp_path):
    prepared(tpage, mock)
    open_menu(tpage)
    tpage.fill("#reportTitle", "Case 12"); tpage.fill("#reportBy", "A. Analyst")
    md = make_md(tpage, tmp_path)
    assert md.startswith("# Facts appendix: Case 12\n\nPrepared by A. Analyst · made ") and "| Transactions loaded | 5 |" in md
    for n in (1, 2, 5, 81, 82):
        assert "`" + tid(n) + "`" in md, "the whole id of transaction %d" % n
    assert "## Timeline" in md and "## Wallets" in md and "## Movements" in md and "## Sums that reconcile" in md and "## Hand-offs" in md
    assert "Every sum that could be checked adds up" in toast_text(tpage) or "Facts appendix written: 5 transactions" in toast_text(tpage)
    above, _, below = md.partition("\n## Integrity\n")
    stated = re.search(r"`([0-9a-f]{64})`", below).group(1)
    assert stated == hashlib.sha256((above + "\n").encode("utf-8")).hexdigest(), "the hash is over everything above the heading, written out by hand here"
    assert "does not add up" not in md.split("## Timeline")[0], "the scene's fees are what is left, so every sum adds up"


def test_without_a_title_the_appendix_has_its_own_and_not_the_reports(tpage, mock, tmp_path):
    prepared(tpage, mock)
    md = make_md(tpage, tmp_path)
    assert md.startswith("# Facts appendix: Hopline investigation\n\nmade ") and "investigation report" not in md.split("\n")[0]
    assert "Prepared by" not in md.split("\n## What this is")[0]


def test_the_four_tables_are_csv_with_the_ids_in_full_satoshis_and_utc_times(tpage, mock, tmp_path):
    prepared(tpage, mock)
    t = rows_of(make_csv(tpage, tmp_path, "timeline"))
    assert [r["txid"] for r in t] == sorted([r["txid"] for r in t], key=lambda x: next(r["time_utc"] for r in t if r["txid"] == x)) and len(t) == 5
    assert all(re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", r["time_utc"]) for r in t) and {r["txid"] for r in t} == {tid(n) for n in (1, 2, 5, 81, 82)}
    r5 = next(r for r in t if r["txid"] == tid(5))
    assert [r5["inputs"], r5["outputs"], r5["total_in_sat"], r5["total_out_sat"], r5["fee_sat"]] == ["3", "1", "98500", "98000", "500"]
    m = rows_of(make_csv(tpage, tmp_path, "movements"))
    assert len(m) == 14 and sum(1 for r in m if r["txid"] == tid(5)) == 4
    out2 = next(r for r in m if r["txid"] == tid(2) and r["direction"] == "output" and r["address"] == addr("a"))
    assert [out2["amount_sat"], out2["spend_status"], out2["spent_by_txid"]] == ["30000", "spent", tid(5)]
    w = rows_of(make_csv(tpage, tmp_path, "wallets"))
    ex = next(r for r in w if r["address"] == addr("exch"))
    assert [ex["your_label"], ex["your_tag"], ex["received_sat"]] == ["Hub Exchange", "EXCH", "98000"]
    s = rows_of(make_csv(tpage, tmp_path, "reconciliations"))
    assert {r["check"] for r in s} >= {"transaction"} and all(r["result"] == "adds up" for r in s if r["check"] == "transaction") and len([r for r in s if r["check"] == "transaction"]) == 5


def test_a_hidden_wallet_a_note_and_a_relay_peer_are_in_none_of_the_files(tpage, mock, tmp_path):
    prepared(tpage, mock)
    tpage.evaluate("(id) => { const g = window.__hopline.state.graph; g.annotate(id, 'Customer', 'private note about x1'); }", "addr:" + addr("x1"))
    tpage.evaluate("(id) => { const n = window.__hopline.state.graph.nodes.get(id); n.ext = { blockcypher: { found: true, seen: true, received: n.time - 100, relay: '203.0.113.77', raw: '203.0.113.77' } }; }", "tx:" + tid(2))
    tpage.evaluate("(id) => window.__hopline.hideIds([id])", "addr:" + addr("x2")); settle(tpage)
    open_menu(tpage)
    if tpage.locator("#reportRelay").count():
        tpage.check("#reportRelay")                                  # the report would carry the peer now: the appendix never does
    md = make_md(tpage, tmp_path)
    every = md + "".join(make_csv(tpage, tmp_path, t).decode("utf-8") for t in FILES)
    assert addr("x2") not in every, "what is hidden is not on screen, so it is not in it"
    assert "private note about x1" not in every and "203.0.113.77" not in every
    assert "Customer" in md, "the label you gave is a name, shown with who says it"
    rec = rows_of(make_csv(tpage, tmp_path, "reconciliations"))
    t82 = next(r for r in rec if r["subject"] == tid(82))
    assert t82["result"] == "adds up" and "only 1 of 1 inputs and 0 of 1 outputs are in this file" in t82["note"], "the hidden output is counted, never named"


@pytest.mark.parametrize("who", ["victim", "ref", "a", "b", "x1", "x2", "exch", "y"])
def test_a_wallet_that_was_hidden_is_named_in_no_file_made_from_the_page(tpage, mock, tmp_path, who):
    """Whichever wallet of the scene is hidden (the reference, the service, a funder, the victim), neither the report, the data embedded in it, nor any part of the facts appendix names it."""
    scene(tpage, mock); name_the_service(tpage)
    earlier = earlier_file(tpage, tmp_path)
    look_up_and_draw(tpage); compare_with(tpage, earlier)
    vid = "addr:" + addr(who)
    assert tpage.evaluate("(id) => window.__hopline.renderer.data.visible.nodes.has(id)", vid), "control: it is on screen before it is hidden"
    tpage.evaluate("(id) => window.__hopline.hideIds([id])", vid); settle(tpage)
    assert not tpage.evaluate("(id) => window.__hopline.renderer.data.visible.nodes.has(id)", vid)
    html = make_report(tpage, tmp_path).read_text(encoding="utf-8")
    md = make_md(tpage, tmp_path)
    files = {"report": html, "facts.md": md}
    for t in ("timeline", "movements", "wallets", "reconciliations"):
        files["facts-" + t] = make_csv(tpage, tmp_path, t).decode("utf-8")
    for name, text in files.items():
        assert addr(who) not in text, "%s names the hidden wallet %s" % (name, who)
    if who == "exch":
        assert all("Hub Exchange" not in text for text in files.values()), "nor by the name it was given"


def test_nothing_on_screen_gives_a_message_and_no_file(tpage, mock, tmp_path):
    tpage.goto(tpage.url); settle(tpage)
    open_menu(tpage)
    got = []
    tpage.on("download", lambda d: got.append(d))
    tpage.evaluate("() => document.querySelector('[data-export=facts]').click()")
    tpage.wait_for_timeout(500)
    assert not got and ("Nothing to export yet" in toast_text(tpage) or "Nothing on screen" in toast_text(tpage))


def test_the_menu_has_the_markdown_button_and_the_four_tables(tpage, mock):
    scene(tpage, mock)
    open_menu(tpage)
    got = tpage.evaluate("() => Array.from(document.querySelectorAll('#factsGroup [data-export]')).map((b) => b.getAttribute('data-export'))")
    assert got == ["facts", "facts-timeline", "facts-movements", "facts-wallets", "facts-reconciliations"]


CLI = pathlib.Path(__file__).resolve().parents[2] / "tools" / "hopline-cli.js"


def cli(*args):
    return subprocess.run(["node", str(CLI), *args], capture_output=True, text=True, timeout=60, encoding="utf-8")


def test_the_command_line_makes_the_same_appendix_from_the_exported_workspace_and_checks_the_one_of_the_page(tpage, mock, tmp_path):
    """The page and the command line build the appendix from two different models. Over the same file they must say the same, which is what this holds them to."""
    prepared(tpage, mock)
    open_menu(tpage)
    tpage.fill("#reportTitle", "Case 12"); tpage.fill("#reportBy", "A. Analyst")
    page_md = make_md(tpage, tmp_path)
    f = tmp_path / "ws.json"
    tpage.evaluate("() => { document.getElementById('exportVisible').checked = true; }")           # the file holds what is on screen, which is what the page's appendix covers
    export_json(tpage, f)
    made = re.search(r"made (\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) UTC", page_md)
    r = cli("facts", str(f), "--md", "--no-known", "--no-packs", "--title", "Case 12", "--by", "A. Analyst", "--generated", "%sT%sZ" % made.groups())
    assert r.returncode == 0, r.stderr

    def body(text):
        above = text.split("\n## Integrity\n")[0]
        above = re.sub(r": [0-9]+ vertices? of the workspace (was|were) not on screen and (is|are) not here\.", ".", above)         # a file cannot say what was left out of it
        return re.sub(r"· [^\n]*\n", "· (build)\n", above, count=1)

    a, b = body(page_md).split("\n"), body(r.stdout).split("\n")
    diff = [(i, x, y) for i, (x, y) in enumerate(zip(a, b)) if x != y]
    assert not diff and len(a) == len(b), "the page and the command line disagree: %s" % diff[:3]
    p = tmp_path / "page.md"; p.write_text(page_md, encoding="utf-8", newline="")
    c = cli("facts", "--check", str(p))
    assert c.returncode == 0 and c.stdout.startswith("OK: "), c.stdout + c.stderr
    p.write_text(page_md.replace("| Transactions loaded | 5 |", "| Transactions loaded | 6 |"), encoding="utf-8", newline="")
    c = cli("facts", "--check", str(p))
    assert c.returncode == 1 and c.stdout.startswith("NOT OK: ")
    for t in FILES:
        assert rows_of(make_csv(tpage, tmp_path, t)) == list(csv.DictReader(io.StringIO(cli("facts", str(f), "--csv", t, "--no-known", "--no-packs").stdout, newline=""))), t
