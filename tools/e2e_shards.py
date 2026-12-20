#!/usr/bin/env python3
"""Split the browser tests into shards of about the same size, so that several machines can each run one.

    python tools/e2e_shards.py 3 12          # the test files of shard 3 of 12, one path per line
    python tools/e2e_shards.py --table 12    # how the files fall into 12 shards (for a person to read)

The browser test files are given out one by one, the biggest first, to the shard that has the fewest tests so far
(the size of a file is the number of test functions in it). Nothing is run and nothing is saved: the same files in
the same folder always give the same shards, and every file is in exactly one shard. A test that is parametrised
counts once, so the shards are only about equal; the workflow does not need them to be exact.
"""
import argparse
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
E2E = ROOT / "test" / "e2e"


def test_files(folder=E2E):
    """The test files of the folder, as paths, sorted by name."""
    return sorted(pathlib.Path(folder).glob("test_*.py"))


def weight(path):
    """How many test functions a file holds (at least 1, so an empty file still lands somewhere)."""
    text = pathlib.Path(path).read_text(encoding="utf-8")
    return max(1, len(re.findall(r"^\s*(?:async\s+)?def test_", text, re.M)))


def shards(count, folder=E2E):
    """`count` lists of test files. The biggest file goes first, always to the shard with the fewest tests; ties go to the lower number."""
    if count < 1:
        raise ValueError("the number of shards must be at least 1")
    files = [(weight(p), p) for p in test_files(folder)]
    files.sort(key=lambda wp: (-wp[0], wp[1].name))
    out = [{"weight": 0, "files": []} for _ in range(count)]
    for w, p in files:
        s = min(out, key=lambda x: x["weight"])         # min() keeps the first of equals: the lower shard number
        s["weight"] += w
        s["files"].append(p)
    for s in out:
        s["files"].sort(key=lambda p: p.name)
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("index", nargs="?", type=int, help="the shard to print, from 1")
    ap.add_argument("count", nargs="?", type=int, help="how many shards there are")
    ap.add_argument("--table", type=int, metavar="COUNT", help="print the size of each of COUNT shards instead")
    a = ap.parse_args(argv)
    if a.table:
        for i, s in enumerate(shards(a.table), 1):
            print("shard %d: %d files, %d tests" % (i, len(s["files"]), s["weight"]))
        return 0
    if a.index is None or a.count is None:
        ap.error("give the shard and the number of shards, or --table COUNT")
    if not 1 <= a.index <= a.count:
        ap.error("the shard must be between 1 and %d" % a.count)
    for p in shards(a.count)[a.index - 1]["files"]:
        print(p.relative_to(ROOT).as_posix())
    return 0


if __name__ == "__main__":
    sys.exit(main())
