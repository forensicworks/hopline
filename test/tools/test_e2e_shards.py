"""tools/e2e_shards.py: the browser tests are split into shards so that several machines can each run a part. The split must lose no test file,
run none twice, give the same answer every time, and leave no shard far bigger than the others."""
import importlib.util
import pathlib
import subprocess
import sys

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("e2e_shards", ROOT / "tools" / "e2e_shards.py")
e2e_shards = importlib.util.module_from_spec(spec)
spec.loader.exec_module(e2e_shards)


def make_folder(tmp_path, sizes):
    """A folder of test files; sizes maps a file name to its number of test functions."""
    for name, n in sizes.items():
        (tmp_path / name).write_text("".join("def test_%d():\n    pass\n\n" % i for i in range(n)), encoding="utf-8")
    (tmp_path / "conftest.py").write_text("x = 1\n", encoding="utf-8")                  # not a test file
    (tmp_path / "helpers.py").write_text("def test_not_here():\n    pass\n", encoding="utf-8")


def names(shard):
    return [p.name for p in shard["files"]]


@pytest.mark.parametrize("count", [1, 2, 5, 12])
def test_every_real_test_file_is_in_exactly_one_shard(count):
    everything = [p.name for p in e2e_shards.test_files()]
    assert everything, "no browser test files were found"
    given = [n for s in e2e_shards.shards(count) for n in names(s)]
    assert sorted(given) == sorted(everything)
    assert len(given) == len(set(given))


def test_the_same_files_always_give_the_same_shards():
    one = [names(s) for s in e2e_shards.shards(12)]
    two = [names(s) for s in e2e_shards.shards(12)]
    assert one == two


def test_a_file_that_is_not_a_test_file_is_left_out(tmp_path):
    make_folder(tmp_path, {"test_a.py": 2, "test_b.py": 3})
    given = [n for s in e2e_shards.shards(2, tmp_path) for n in names(s)]
    assert sorted(given) == ["test_a.py", "test_b.py"]


def test_the_biggest_file_goes_alone_when_the_others_are_small(tmp_path):
    make_folder(tmp_path, {"test_big.py": 10, "test_s1.py": 3, "test_s2.py": 3, "test_s3.py": 4})
    s = e2e_shards.shards(2, tmp_path)
    assert names(s[0]) == ["test_big.py"]
    assert sorted(names(s[1])) == ["test_s1.py", "test_s2.py", "test_s3.py"]
    assert [x["weight"] for x in s] == [10, 10]


def test_more_shards_than_files_leaves_some_empty_without_failing(tmp_path):
    make_folder(tmp_path, {"test_a.py": 1, "test_b.py": 1})
    s = e2e_shards.shards(4, tmp_path)
    assert sorted(len(x["files"]) for x in s) == [0, 0, 1, 1]


def test_a_file_with_no_test_still_has_a_weight_of_one(tmp_path):
    (tmp_path / "test_empty.py").write_text("x = 1\n", encoding="utf-8")
    assert e2e_shards.weight(tmp_path / "test_empty.py") == 1


def test_no_shard_of_the_real_suite_is_far_bigger_than_the_others():
    s = e2e_shards.shards(12)
    sizes = [x["weight"] for x in s]
    assert min(sizes) > 0
    assert max(sizes) <= 1.25 * min(sizes), sizes


def test_zero_shards_is_refused():
    with pytest.raises(ValueError):
        e2e_shards.shards(0)


def run(*args):
    return subprocess.run([sys.executable, str(ROOT / "tools" / "e2e_shards.py"), *args], capture_output=True, text=True, cwd=str(ROOT))


def test_the_command_prints_one_path_per_line_from_the_root_of_the_repository():
    r = run("1", "12")
    assert r.returncode == 0, r.stderr
    lines = r.stdout.split()
    assert lines and all(l.startswith("test/e2e/test_") and l.endswith(".py") for l in lines)
    assert all((ROOT / l).is_file() for l in lines)


def test_the_command_refuses_a_shard_outside_the_range():
    assert run("0", "12").returncode != 0
    assert run("13", "12").returncode != 0
    assert run("1").returncode != 0


def test_the_table_has_one_line_for_each_shard():
    r = run("--table", "12")
    assert r.returncode == 0 and len(r.stdout.strip().splitlines()) == 12


def test_the_workflow_runs_as_many_shards_as_it_says():
    """The number of shards is written twice in the workflow (the variable and the matrix): the two must agree, or a shard would be skipped."""
    import re
    text = (ROOT / ".github" / "workflows" / "browser-tests.yml").read_text(encoding="utf-8")
    n = int(re.search(r"^\s*SHARDS:\s*(\d+)", text, re.M).group(1))
    matrix = [int(x) for x in re.search(r"^\s*shard:\s*\[([\d,\s]+)\]", text, re.M).group(1).split(",")]
    assert matrix == list(range(1, n + 1))
    assert "tools/e2e_shards.py" in text


def test_the_command_gives_each_shard_its_own_files_and_all_shards_together_give_every_file(capsys):
    """Shard 1 is the first of the lists, shard 12 the last: asking for each of the 12 gives every test file once."""
    expected = [[("test/e2e/" + n) for n in names(s)] for s in e2e_shards.shards(12)]
    seen = []
    for i in range(1, 13):
        assert e2e_shards.main([str(i), "12"]) == 0
        printed = capsys.readouterr().out.split()
        assert printed == expected[i - 1]
        seen += printed
    assert sorted(seen) == sorted("test/e2e/" + p.name for p in e2e_shards.test_files())


def test_a_part_cannot_wait_for_hours_on_an_install_that_stalls():
    """One part of a run once spent 31 minutes in the step that installs Firefox while the others finished in nine, and the refresh of the label packs waits for the whole run.
    So each install step is cut off and tried again, three times, and every step that can hang has a time limit of its own.
    The tries are made by tools/ci_retry.py and not by a `timeout` in a shell loop: a cut-off try left its apt-get holding the package lock (run of
    2026-12-30), the next two tries stopped at once on "Could not get lock", and the part failed. --apt is what stops that leftover before the next try."""
    import re
    text = (ROOT / ".github" / "workflows" / "browser-tests.yml").read_text(encoding="utf-8")
    steps = {m.group(1): m.group(2) for m in re.finditer(r"      - name: (.+)\n((?:        .*\n|\n)+)", text)}
    for name in ("Install the font the pages are drawn with", "Install the test tools and Firefox"):
        step = steps[name]
        assert re.search(r"python tools/ci_retry\.py --apt --limit 240 --what \"[^\"]+\" -- ", step), name + ": each try is cut off after four minutes, and the leftover of a cut-off try is cleared"
        assert "for try in" not in step and "timeout 240 " not in step, name + ": and the plain `timeout` loop that left the package lock held is not back"
        assert re.search(r"timeout-minutes: (\d+)", step) and int(re.search(r"timeout-minutes: (\d+)", step).group(1)) <= 15, name + ": and the step has a limit as well"
    assert "fc-list | grep -qi carlito" in steps["Install the font the pages are drawn with"], "the font is checked to be there after the install"
    assert (ROOT / "tools" / "ci_retry.py").is_file(), "the tool the steps call exists"
    run = steps["Run this shard"]
    assert int(re.search(r"timeout-minutes: (\d+)", run).group(1)) < int(re.search(r"timeout-minutes: (\d+)", text).group(1)), "a part that hangs in the tests is stopped before the job's own limit"
