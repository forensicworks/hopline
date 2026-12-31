"""Assistant: where the money of a deposit into a named service came from is in the evidence a person copies or sends to a model on this computer.

The scene is the one of test_sources.py: the reference wallet pays 30,000 to a, and a service sweeps a's coin with two others into transaction 5; the transactions that made the two others
(81 and 82) are not loaded.
"""
import pytest

from chains import addr, tid
from helpers import idle, settle
from test_assistant import MODEL_URL, capture, chat, copied, evidence, model_server, open_ai, set_model
from test_report_sections import name_the_service
from test_sources import loaded, scene


@pytest.fixture(autouse=True)
def no_js_errors(errors):
    yield
    assert not errors, "browser reported errors: %s" % errors


def test_the_copied_prompt_says_which_part_of_a_deposit_is_known_and_which_nobody_has_looked_at(tpage, mock):
    scene(tpage, mock); name_the_service(tpage)
    capture(tpage); open_ai(tpage)
    tpage.click("#aiCopy")
    assert "the sources of 1 deposit." in tpage.inner_text("#aiSize")
    rows = evidence(copied(tpage)[0])["deposits"]["rows"]
    assert len(rows) == 1 and [rows[0]["txid"], rows[0]["service"], rows[0]["inputs"]] == [tid(5), "Hub Exchange", 3]
    assert rows[0]["fromStart"] == {"inputs": 1, "btc": 0.0003, "largest": [{"address": addr("a"), "btc": 0.0003}]}
    assert [rows[0]["notLookedAt"]["inputs"], rows[0]["notLookedAt"]["btc"]] == [2, 0.000685]
    assert rows[0]["toLookFurther"]["largestNotLoaded"] == [tid(82), tid(81)], "the biggest coin first"


def test_without_a_named_service_or_a_reference_there_is_no_block(tpage, mock):
    scene(tpage, mock); capture(tpage); open_ai(tpage)
    tpage.click("#aiCopy")
    assert "deposits" not in evidence(copied(tpage)[0]) and "deposit" not in tpage.inner_text("#aiSize")


def test_after_a_look_up_the_evidence_follows(tpage, mock):
    scene(tpage, mock); name_the_service(tpage)
    tpage.click("#inspBody [data-sources-lookup]")
    tpage.wait_for_function("(id) => { const x = window.__hopline.state.graph.nodes.get(id); return !!(x && x.loaded); }", arg="tx:" + tid(82), timeout=15000)
    idle(tpage); settle(tpage)
    assert loaded(tpage, 81) and loaded(tpage, 82)
    capture(tpage); open_ai(tpage); tpage.click("#aiCopy")
    row = evidence(copied(tpage)[0])["deposits"]["rows"][0]
    assert [row["fromStart"]["inputs"], row["noneFound"]["inputs"], row["noneFound"]["btc"]] == [2, 1, 0.0004] and "notLookedAt" not in row, "81 spent b's coin, which was the reference's"
