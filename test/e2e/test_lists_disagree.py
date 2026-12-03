"""When the lists that name a wallet do not agree, a note says so: in the details, on the wallet page, in the report and in the assistant's evidence."""
import json

import pytest

from conftest import ADDRESS, NORMAL
from helpers import open_query, settle
from test_report import make_report
from test_label_packs import SMALL_ADDR, load
from test_wallet_page import goto, wpage  # noqa: F401  (the fixture is used by name)


@pytest.fixture(autouse=True)
def no_js_errors(errors):
    yield
    assert not errors, "browser reported errors: %s" % errors


def select(page, address):
    page.evaluate("() => window.__hopline.setSel([])"); settle(page)
    page.evaluate("(id) => window.__hopline.setSel([id])", "addr:" + address); settle(page)


def two_packs(page, first, second):
    """Two lists, 'a' and 'b', that name the wallet of the sample: each is (label, category)."""
    open_query(page, NORMAL["txid"])
    load(page, "a.csv", "address,label,category\n%s,%s,%s\n" % ((SMALL_ADDR,) + first))
    load(page, "b.csv", "address,label,category\n%s,%s,%s\n" % ((SMALL_ADDR,) + second))


def note(page):
    return page.locator("#inspBody .claims .conflict")


# ---- the details of a wallet -----------------------------------------------------------------------------------------------------------------

def test_lists_that_name_different_kinds_of_service_get_a_note_above_the_claims(fpage):
    two_packs(fpage, ("Same name", "Exchange"), ("Same name", "Mixer"))
    select(fpage, SMALL_ADDR)
    assert note(fpage).count() == 1
    text = note(fpage).inner_text()
    assert "The lists disagree on what kind of service this is: Exchange (a), Mixer / tumbler (b)." in text
    assert "follows the first of them (Exchange)" in text and text.endswith("open each source.")
    assert "name it differently" not in text, "the name is the same"
    kids = fpage.evaluate("() => [...document.querySelector('#inspBody .claims').children].map((e) => e.classList.contains('conflict') ? 'note' : e.classList.contains('lbl') ? 'heading' : 'claim')")
    assert kids == ["heading", "note", "claim", "claim"], "the note is above the claims it is about"
    assert "listed by 2 sources" in fpage.inner_text("#inspBody").lower(), "every claim is still there"


def test_lists_that_name_the_wallet_differently_say_so_and_that_it_may_be_a_rename(fpage):
    two_packs(fpage, ("Huobi", "Exchange"), ("HTX", "Exchange"))
    select(fpage, SMALL_ADDR)
    text = note(fpage).inner_text()
    assert "The lists name it differently: Huobi (a), HTX (b)." in text and "a rename, a parent company" in text
    assert "kind of service" not in text


def test_one_exchange_worded_two_ways_gets_no_note(fpage):
    two_packs(fpage, ("Binance Hot Wallet", "Exchange"), ("binance reserve wallets BTC", "exchange"))
    select(fpage, SMALL_ADDR)
    assert "listed by 2 sources" in fpage.inner_text("#inspBody").lower() and note(fpage).count() == 0


def test_the_note_goes_when_a_list_is_switched_off(fpage):
    two_packs(fpage, ("Same name", "Exchange"), ("Same name", "Mixer"))
    select(fpage, SMALL_ADDR)
    assert note(fpage).count() == 1
    fpage.evaluate("() => { document.getElementById('packSection').open = true; }")
    fpage.locator("#packList input[type=checkbox]").nth(1).uncheck(); settle(fpage)
    select(fpage, SMALL_ADDR)
    assert "listed by" not in fpage.inner_text("#inspBody").lower() and note(fpage).count() == 0


def test_a_hostile_name_in_a_list_is_text_in_the_note_never_markup(fpage):
    evil = "<img src=x onerror=window.__pwned=1>"
    two_packs(fpage, (evil, "Exchange"), (evil, "Mixer"))
    select(fpage, SMALL_ADDR)
    assert note(fpage).count() == 1
    assert fpage.evaluate("() => window.__pwned") is None and fpage.locator("#inspBody img").count() == 0


# ---- the report and the assistant ----------------------------------------------------------------------------------------------------------------

def test_the_report_carries_the_note_in_the_name_of_the_wallet(fpage, tmp_path):
    two_packs(fpage, ("Same name", "Exchange"), ("Same name", "Mixer"))
    html = make_report(fpage, tmp_path).read_text(encoding="utf-8")
    assert "THE LISTS DISAGREE: The lists disagree on what kind of service this is: Exchange (a), Mixer / tumbler (b)." in html


def evidence(page):
    page.evaluate("""() => { window.__copied = [];
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (t) => { window.__copied.push(t); return Promise.resolve(); } } });
        document.getElementById('aiSection').open = true; }""")
    page.click("#aiCopy")
    text = page.evaluate("() => window.__copied[0]")
    return json.loads(text.split("<<EVIDENCE (JSON)\n")[1].split("\nEVIDENCE>>")[0])


def test_the_assistants_evidence_carries_the_note_and_says_it_is_untrusted_text(fpage):
    two_packs(fpage, ("Same name", "Exchange"), ("Same name", "Mixer"))
    ev = evidence(fpage)
    k = [w for w in ev["wallets"] if w["address"] == SMALL_ADDR][0]["known"]
    assert k["listsDisagree"].startswith("The lists disagree on what kind of service this is: Exchange (a), Mixer / tumbler (b).")
    assert "wallets[].known.listsDisagree" in ev["untrustedFields"]
    assert any("known.listsDisagree" in n for n in ev["notes"])


def test_the_assistants_evidence_has_no_note_when_the_lists_agree(fpage):
    two_packs(fpage, ("Binance Hot Wallet", "Exchange"), ("binance reserve wallets BTC", "Exchange"))
    k = [w for w in evidence(fpage)["wallets"] if w["address"] == SMALL_ADDR][0]["known"]
    assert "listsDisagree" not in k and k["alsoListedAs"], "named twice, and in agreement"


# ---- the wallet page -------------------------------------------------------------------------------------------------------------------------

def stored(ctx, packs):
    ctx.add_init_script("localStorage.setItem('hopline.packs.v1', %s);" % json.dumps(json.dumps(packs)))


def test_the_wallet_page_has_the_note_above_the_claims(ctx, wpage):
    stored(ctx, [{"id": "p1", "name": "List one", "enabled": True, "entries": [[ADDRESS, "Name", "EXCH", "", ""]]},
                 {"id": "p2", "name": "List two", "enabled": True, "entries": [[ADDRESS, "Name", "MIXER", "", ""]]}])
    goto(wpage)
    box = wpage.locator("#claims .conflict")
    assert box.count() == 1 and "disagree on what kind of service this is: Exchange (List one), Mixer / tumbler (List two)." in box.inner_text()
    kids = wpage.evaluate("() => [...document.getElementById('claims').children].map((e) => e.classList.contains('conflict') ? 'note' : e.classList.contains('lbl') ? 'heading' : 'claim')")
    assert kids == ["heading", "note", "claim", "claim"]


def test_the_wallet_page_has_no_note_when_the_lists_agree(ctx, wpage):
    stored(ctx, [{"id": "p1", "name": "List one", "enabled": True, "entries": [[ADDRESS, "Binance", "EXCH", "", ""]]},
                 {"id": "p2", "name": "List two", "enabled": True, "entries": [[ADDRESS, "BINANCE.com", "Exchange", "", ""]]}])
    goto(wpage)
    assert wpage.is_visible("#claims") and wpage.locator("#claims .conflict").count() == 0
