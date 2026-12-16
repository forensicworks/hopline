#!/usr/bin/env python3
"""Review the built-in wallet list (public/data/known-addresses.js) for what a computer can check, and say what it cannot.

    python tools/review_known_addresses.py                        the review
    python tools/review_known_addresses.py --worksheet FILE.csv   write the entries with no source or date, one row each, to fill in
    python tools/review_known_addresses.py --apply FILE.csv       write the sources and dates you filled in back into the list

Checked: every address passes its checksum and format; labels that differ only in case, spacing or punctuation; an "alt" name that is the same
name written another way (an alt that names another owner is a real conflict and is listed, not changed); addresses that are also in a
shipped label pack, with both names. NOT checked: whether an address really belongs to the name it carries, which needs a source for each
entry. A name is a claim, not proof (see sources.md).

The worksheet is for a person: each row is one entry (address, name, category, what a shipped pack says of the same address) and two empty columns, `source` (a few words
or a link: where the name comes from) and `as_of` (YYYY-MM-DD: the date of that source). Fill in only what you checked yourself. --apply writes back the rows that have
either, refuses a row whose address or name is not the list's any more, and leaves every other field as it was.
"""
import argparse
import collections
import csv
import datetime
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
import btc_address as ba  # noqa: E402

PACKS = ("ofac-sdn", "uk-sanctions", "graphsense", "ransomwhere", "mining-pools")
SUFFIXES = (" Hot Wallet", " Cold Wallet", " Wallet")


def load_known():
    text = (ROOT / "public" / "data" / "known-addresses.js").read_text(encoding="utf-8")
    return json.loads(text[text.index("= {") + 2: text.rindex("}") + 1])


HEAD_END = "window.HOPLINE_KNOWN = {"
SHEET_COLS = ["address", "label", "category", "alt", "pack_says", "source", "as_of"]
MAX_SOURCE = 200                      # as many characters as the page keeps of a source (hopline-labels.js claimOf)


def known_text(known, head):
    """The list written the way the file is: the comment, one entry to a line, in the order given."""
    body = ",\n".join("  %s: %s" % (json.dumps(a, ensure_ascii=False), json.dumps(v, ensure_ascii=False)) for a, v in known.items())
    return head + HEAD_END + "\n" + body + "\n};\n"


def known_head():
    text = (ROOT / "public" / "data" / "known-addresses.js").read_text(encoding="utf-8")
    return text[: text.index(HEAD_END)]


def load_pack(name):
    text = (ROOT / "public" / "packs" / (name + ".js")).read_text(encoding="utf-8")
    return json.loads(text[text.index('"] = ') + 5: text.rindex("}") + 1])


def entity(name):
    """The name without the kind of wallet, in lower case without punctuation: BitFlyer, Bitflyer and bitflyer are one entity."""
    for s in SUFFIXES:
        if name.endswith(s):
            name = name[: -len(s)]
    return "".join(ch for ch in name.lower() if ch.isalnum())


def review(known, packs):
    """What the checks find, as a dict of lists (each empty when there is nothing to say)."""
    labels = collections.Counter(v["label"] for v in known.values())
    spellings = collections.defaultdict(set)
    for k in labels:
        spellings[entity(k)].add(k)
    found = {
        "bad_addresses": [a for a in known if not ba.address_ok(a)],
        "case_variants": sorted(sorted(v) for k, v in spellings.items() if len({x.lower() for x in v}) < len(v)),
        "same_name_alts": [(a, v["label"], x) for a, v in known.items() for x in v.get("alt", []) if entity(x) == entity(v["label"])],
        "conflicts": [(a, v["label"], v["alt"]) for a, v in known.items() if v.get("alt") and any(entity(x) != entity(v["label"]) for x in v["alt"])],
        "pack_overlaps": [],
        "no_source": [a for a, v in known.items() if not v.get("source") and not v.get("asOf")],
    }
    for name, pack in packs.items():
        theirs = {x["address"]: x["label"] for x in pack["labels"]}
        for a in known:
            if a in theirs:
                same = entity(known[a]["label"]) in "".join(ch for ch in theirs[a].lower() if ch.isalnum()) or entity(theirs[a]) in entity(known[a]["label"])
                found["pack_overlaps"].append((name, a, known[a]["label"], theirs[a], same))
    return found


def load_packs():
    packs = {}
    for name in PACKS:
        try:
            packs[name] = load_pack(name)
        except (OSError, ValueError) as e:
            print("could not read the pack %s: %s" % (name, e))
    return packs


def worksheet_rows(known, packs):
    """One row for each entry that has neither a source nor a date, sorted by name so that one service is checked at a time. `pack_says` is what a shipped pack says of the same
    address, with that pack's data date: another list's claim, a place to start looking and not a source of its own."""
    says = collections.defaultdict(list)
    for name, pack in packs.items():
        for x in pack["labels"]:
            if x["address"] in known:
                says[x["address"]].append("%s (data as of %s): %s" % (name, pack.get("asOf") or "no date", x["label"]))
    rows = [{"address": a, "label": v["label"], "category": v.get("category", ""), "alt": "; ".join(v.get("alt", [])), "pack_says": " | ".join(says.get(a, [])), "source": "", "as_of": ""}
            for a, v in known.items() if not v.get("source") and not v.get("asOf")]
    rows.sort(key=lambda r: (r["label"].lower(), r["address"]))
    return rows


def apply_worksheet(known, rows, today=None):
    """Write the filled-in sources and dates into a copy of the list. Returns (known, applied, problems): `problems` is a list of "row N: why" and a row with a problem is left out
    whole, so one bad row never half-applies. A row with neither a source nor a date is skipped without a word."""
    today = today or datetime.date.today()
    out = {a: dict(v) for a, v in known.items()}
    applied, problems = 0, []
    for n, r in enumerate(rows, start=2):
        source, as_of = (r.get("source") or "").strip(), (r.get("as_of") or "").strip()
        if not source and not as_of:
            continue
        a = (r.get("address") or "").strip()
        if a not in out:
            problems.append("row %d: %s is not in the list" % (n, a or "(no address)")); continue
        if (r.get("label") or "") != out[a]["label"]:
            problems.append("row %d: %s is named %r in the list now, not %r: check the source against the name that is there" % (n, a, out[a]["label"], r.get("label"))); continue
        if source and (len(source) > MAX_SOURCE or re.search(r"[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]", source)):
            problems.append("row %d: the source is longer than %d characters or has a control character" % (n, MAX_SOURCE)); continue
        if as_of:
            try:
                day = datetime.date.fromisoformat(as_of)
            except ValueError:
                day = None
            if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", as_of) or day is None:
                problems.append("row %d: %r is not a date as YYYY-MM-DD" % (n, as_of)); continue
            if day > today:
                problems.append("row %d: %s is in the future" % (n, as_of)); continue
        if source:
            out[a]["source"] = source
        if as_of:
            out[a]["asOf"] = as_of
        applied += 1
    return out, applied, problems


def main(argv=None):
    ap = argparse.ArgumentParser(description="Review the built-in wallet list; make or apply a worksheet of sources.")
    ap.add_argument("--worksheet", metavar="FILE.csv", help="write the entries with no source or date to FILE.csv")
    ap.add_argument("--apply", metavar="FILE.csv", help="write the sources and dates filled in FILE.csv back into the list")
    args = ap.parse_args(argv)
    known = load_known()
    packs = load_packs()
    if args.worksheet:
        rows = worksheet_rows(known, packs)
        with open(args.worksheet, "w", encoding="utf-8-sig", newline="") as fh:
            w = csv.DictWriter(fh, fieldnames=SHEET_COLS); w.writeheader(); w.writerows(rows)
        print("%d of %d entries have no source or date; written to %s. Fill in `source` and `as_of` for what you checked, then run --apply." % (len(rows), len(known), args.worksheet))
        return 0
    if args.apply:
        with open(args.apply, encoding="utf-8-sig", newline="") as fh:
            rows = list(csv.DictReader(fh))
        new, applied, problems = apply_worksheet(known, rows)
        for p in problems:
            print("not applied - " + p)
        if applied:
            (ROOT / "public" / "data" / "known-addresses.js").write_text(known_text(new, known_head()), encoding="utf-8", newline="\n")
        print("%d entries got a source or a date%s." % (applied, "; %d rows were left out (above)" % len(problems) if problems else ""))
        return 1 if problems else 0
    f = review(known, packs)
    print("%d entries, %d distinct labels" % (len(known), len({v["label"] for v in known.values()})))
    print("entries with no source or date recorded: %d of %d (python tools/review_known_addresses.py --worksheet FILE.csv writes them out to be filled in)" % (len(f["no_source"]), len(known)))
    print("addresses that fail their checksum or format: %d" % len(f["bad_addresses"]))
    print("labels that differ only in case or spelling: %d %s" % (len(f["case_variants"]), f["case_variants"]))
    print("alternative names that are the same name written another way: %d" % len(f["same_name_alts"]))
    print("addresses with a name of ANOTHER owner as an alternative (to decide by a person): %d" % len(f["conflicts"]))
    for a, label, alt in f["conflicts"]:
        print("    %s  %s  also: %s" % (a, label, ", ".join(alt)))
    print("addresses also in a shipped pack: %d" % len(f["pack_overlaps"]))
    for name, a, mine, theirs, same in f["pack_overlaps"]:
        print("    %-9s %s  built-in: %s | %s: %s" % ("same" if same else "DIFFERENT", a, mine, name, theirs))
    return 0


if __name__ == "__main__":
    sys.exit(main())
