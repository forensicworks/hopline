"""The built-in wallet list: what a computer can check stays true (valid addresses, one spelling of a name, no alternative that is the same name), and the review tool finds what it should."""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))
import review_known_addresses as rk  # noqa: E402


def test_every_address_in_the_list_passes_its_checksum_and_a_name_has_one_spelling():
    known = rk.load_known()
    found = rk.review(known, {})
    assert len(known) > 800
    assert found["bad_addresses"] == [], "an address that is not valid cannot be anybody's"
    assert found["case_variants"] == [], "one name, one spelling: " + str(found["case_variants"])
    assert found["same_name_alts"] == [], "an alternative name that is the same name written another way says nothing"
    assert not any("Houbi" in v["label"] for v in known.values()), "Huobi is spelled Huobi"


def test_the_review_tells_a_conflict_of_owners_from_a_difference_of_spelling():
    known = {
        "1BoatSLRHtKNngkdXEeobR76b53LETtpyT": {"label": "BitFlyer", "alt": ["Bitflyer"]},                      # the same name, written another way
        "1FeexV6bAHb8ybZjqQMjJrcCrHGW9sb6uF": {"label": "OKX", "alt": ["Binance"]},                              # another owner: a conflict
        "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq": {"label": "Binance Hot Wallet"},
        "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdx": {"label": "BitFlyer"},                                    # a checksum that fails
    }
    found = rk.review(known, {})
    assert found["bad_addresses"] == ["bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdx"]
    assert [x[0] for x in found["same_name_alts"]] == ["1BoatSLRHtKNngkdXEeobR76b53LETtpyT"]
    assert [x[0] for x in found["conflicts"]] == ["1FeexV6bAHb8ybZjqQMjJrcCrHGW9sb6uF"]
    assert found["case_variants"] == []
    again = rk.review({"1A": {"label": "Bitflyer"}, "1B": {"label": "BitFlyer"}}, {})
    assert again["case_variants"] == [["BitFlyer", "Bitflyer"]]


def test_an_address_in_a_pack_under_the_same_entity_is_the_same_and_under_another_is_different():
    known = {"1BoatSLRHtKNngkdXEeobR76b53LETtpyT": {"label": "Binance Hot Wallet"}, "1FeexV6bAHb8ybZjqQMjJrcCrHGW9sb6uF": {"label": "btc.top"}}
    pack = {"labels": [{"address": "1BoatSLRHtKNngkdXEeobR76b53LETtpyT", "label": "binance reserve wallets BTC"}, {"address": "1FeexV6bAHb8ybZjqQMjJrcCrHGW9sb6uF", "label": "Mining pool: 1THash"}]}
    rows = rk.review(known, {"graphsense": pack})["pack_overlaps"]
    assert [(r[1][:6], r[4]) for r in rows] == [("1BoatS", True), ("1FeexV", False)]


# ---- the worksheet: the entries with no source or date, to fill in by a person, and the way back into the list --------------------------------------------------

import csv  # noqa: E402
import datetime  # noqa: E402

A1, A2, A3 = "1BoatSLRHtKNngkdXEeobR76b53LETtpyT", "1FeexV6bAHb8ybZjqQMjJrcCrHGW9sb6uF", "3J7oUWf9zHZMmhwKJYiCvKdtNCp4TEV3X9"
TODAY = datetime.date(2026, 12, 16)


def small():
    return {A1: {"label": "Some Exchange Hot Wallet", "category": "Exchange", "alt": ["Other Name"]}, A2: {"label": "Another Service"}, A3: {"label": "Checked One", "source": "its own page", "asOf": "2026-01-02"}}


def test_the_list_written_back_is_the_file_as_it_is_so_applying_a_worksheet_changes_only_what_was_filled_in():
    text = (ROOT / "public" / "data" / "known-addresses.js").read_text(encoding="utf-8")
    assert rk.known_text(rk.load_known(), rk.known_head()) == text.replace("\r\n", "\n"), "no entry moves, no spacing changes"


def test_the_worksheet_has_a_row_for_each_entry_with_no_source_or_date_sorted_by_name_with_what_a_pack_says():
    packs = {"ransomwhere": {"asOf": "2024-10-27", "labels": [{"address": A2, "label": "Another Service ransom"}]}, "nodate": {"labels": [{"address": A1, "label": "x"}]}}
    rows = rk.worksheet_rows(small(), packs)
    assert [r["address"] for r in rows] == [A2, A1], "a checked entry is not on it; the rest sorted by name"
    assert rows[1]["alt"] == "Other Name" and rows[1]["category"] == "Exchange" and rows[1]["source"] == "" and rows[1]["as_of"] == ""
    assert rows[0]["pack_says"] == "ransomwhere (data as of 2024-10-27): Another Service ransom"
    assert rows[1]["pack_says"] == "nodate (data as of no date): x"
    assert rk.review(small(), {})["no_source"] == [A1, A2]


def test_applying_writes_the_source_and_the_date_and_nothing_else_and_leaves_a_row_with_a_problem_out_whole():
    rows = [
        {"address": A1, "label": "Some Exchange Hot Wallet", "source": " Its proof-of-reserves page ", "as_of": "2026-11-30"},      # good
        {"address": A2, "label": "Another Service", "source": "", "as_of": ""},                                                       # nothing filled in: skipped without a word
        {"address": "1NotInTheList", "label": "x", "source": "s", "as_of": ""},                                                       # not in the list
        {"address": A2, "label": "Renamed since", "source": "s", "as_of": ""},                                                        # the name is not the list's
        {"address": A2, "label": "Another Service", "source": "s", "as_of": "30/11/2026"},                                            # not a date
        {"address": A2, "label": "Another Service", "source": "s", "as_of": "2027-01-01"},                                            # in the future
        {"address": A2, "label": "Another Service", "source": "x" * 201, "as_of": ""},                                                 # too long
        {"address": A2, "label": "Another Service", "source": "a\u202eb", "as_of": ""},                                               # a direction-changing character
        {"address": A2, "label": "Another Service", "source": "s", "as_of": "2026-02-30"},                                            # not a day
    ]
    new, applied, problems = rk.apply_worksheet(small(), rows, today=TODAY)
    assert applied == 1 and len(problems) == 7, problems
    assert new[A1] == {"label": "Some Exchange Hot Wallet", "category": "Exchange", "alt": ["Other Name"], "source": "Its proof-of-reserves page", "asOf": "2026-11-30"}
    assert new[A2] == {"label": "Another Service"}, "a row with a problem changed nothing"
    assert new[A3] == small()[A3] and small()[A1] == {"label": "Some Exchange Hot Wallet", "category": "Exchange", "alt": ["Other Name"]}, "the list that came in is not touched"
    assert "row 4:" in problems[0] and "is not in the list" in problems[0] and "named 'Another Service' in the list now" in problems[1]
    only_date = rk.apply_worksheet(small(), [{"address": A2, "label": "Another Service", "source": "", "as_of": "2026-12-01"}], today=TODAY)[0]
    assert only_date[A2] == {"label": "Another Service", "asOf": "2026-12-01"}, "a date alone is enough"


def test_the_command_writes_a_worksheet_and_applies_it_to_the_file_it_reads_and_a_bad_row_gives_a_failing_exit(tmp_path, monkeypatch, capsys):
    (tmp_path / "public" / "data").mkdir(parents=True)
    real = (ROOT / "public" / "data" / "known-addresses.js").read_text(encoding="utf-8")
    target = tmp_path / "public" / "data" / "known-addresses.js"
    target.write_text(real, encoding="utf-8", newline="\n")
    monkeypatch.setattr(rk, "ROOT", tmp_path)
    sheet = tmp_path / "sheet.csv"
    assert rk.main(["--worksheet", str(sheet)]) == 0
    rows = list(csv.DictReader(open(sheet, encoding="utf-8-sig", newline="")))
    assert len(rows) == len(rk.load_known()) and list(rows[0].keys()) == rk.SHEET_COLS
    rows[0]["source"], rows[0]["as_of"] = "The exchange's own page", "2026-10-01"
    rows[1]["as_of"] = "tomorrow"
    with open(sheet, "w", encoding="utf-8-sig", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=rk.SHEET_COLS); w.writeheader(); w.writerows(rows)
    assert rk.main(["--apply", str(sheet)]) == 1, "a row was left out"
    out = capsys.readouterr().out
    assert "not applied - row 3:" in out and "1 entries got a source or a date; 1 rows were left out" in out
    now = rk.load_known()
    assert now[rows[0]["address"]]["source"] == "The exchange's own page" and now[rows[0]["address"]]["asOf"] == "2026-10-01"
    assert "source" not in now[rows[1]["address"]] and len(now) == len(rows)
    assert target.read_text(encoding="utf-8").count('"source": "') == 1, "one entry changed in the file"
