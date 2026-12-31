"""tools/ci_retry.py: the install steps of the browser-test workflow are tried three times, each cut off after a limit, and what a try that was cut off
leaves behind (an apt-get that holds the package lock) is cleared before the next try. The first version of the loop did not do that: in the run of
2026-12-30 the second and third try stopped within a second on "Could not get lock" and the part failed with no real second chance."""
import importlib.util
import os
import pathlib
import shutil
import subprocess
import sys
import time

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("ci_retry", ROOT / "tools" / "ci_retry.py")
ci_retry = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ci_retry)

PY = sys.executable


def py(code):
    return [PY, "-c", code]


def counting(tmp_path, fail_first):
    """A command that fails its first `fail_first` calls and then works; the calls are counted in a file."""
    counter = tmp_path / "calls"
    code = ("import pathlib,sys\np=pathlib.Path(sys.argv[1])\nn=int(p.read_text()) if p.exists() else 0\np.write_text(str(n+1))\n"
            "sys.exit(1 if n < %d else 0)" % fail_first)
    return py(code) + [str(counter)], counter


def calls(counter):
    return int(counter.read_text()) if counter.exists() else 0


def test_a_command_that_works_is_run_once(tmp_path):
    command, counter = counting(tmp_path, 0)
    between = []
    assert ci_retry.run(command, tries=3, limit=30, between=lambda: between.append(1)) == 0
    assert calls(counter) == 1 and between == [], "no second try, and nothing to clear after a success"


def test_a_command_that_fails_twice_and_then_works_is_run_three_times_with_a_clearing_between_each(tmp_path):
    command, counter = counting(tmp_path, 2)
    between = []
    assert ci_retry.run(command, tries=3, limit=30, between=lambda: between.append(calls(counter))) == 0
    assert calls(counter) == 3
    assert between == [1, 2], "cleared after the first failed try and after the second, each time before the next one started"


def test_a_command_that_never_works_fails_after_the_last_try_and_is_not_cleared_after_it(tmp_path):
    command, counter = counting(tmp_path, 99)
    between = []
    assert ci_retry.run(command, tries=3, limit=30, between=lambda: between.append(1)) == 1
    assert calls(counter) == 3
    assert between == [1, 1], "two clearings for three tries: nothing runs after the last one, so there is nothing to clear"


def test_a_try_that_runs_past_the_limit_is_cut_off_and_the_next_try_still_happens(tmp_path):
    marker = tmp_path / "slow-calls"
    code = ("import pathlib,sys,time\np=pathlib.Path(sys.argv[1])\nn=int(p.read_text()) if p.exists() else 0\np.write_text(str(n+1))\n"
            "time.sleep(60 if n == 0 else 0)")
    started = time.time()
    assert ci_retry.run(py(code) + [str(marker)], tries=3, limit=1, grace=2) == 0
    assert calls(marker) == 2, "the first try stalled and was ended, the second one worked"
    assert time.time() - started < 20, "and the stall was not waited for"


def test_one_try_says_whether_it_was_cut_off(tmp_path):
    assert ci_retry.one_try(py("import sys; sys.exit(3)"), 30) == (3, False)
    code, cut_off = ci_retry.one_try(py("import time; time.sleep(60)"), 1, grace=2)
    assert cut_off is True and code != 0


def gone(pid):
    """True when the process no longer runs (one that has ended but is not yet collected by its parent counts as gone)."""
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return True
    try:
        return pathlib.Path("/proc/%d/stat" % pid).read_text().rsplit(")", 1)[1].split()[0] == "Z"
    except OSError:
        return False


@pytest.mark.skipif(not hasattr(os, "killpg"), reason="process groups exist on Linux, which is where the workflow runs")
def test_what_a_try_started_is_ended_with_it(tmp_path):
    """The command is not the only thing a try leaves behind: a shell, `sudo` and what they started must go too."""
    pidfile = tmp_path / "child.pid"
    code = ("import subprocess,sys,time\nc=subprocess.Popen([sys.executable,'-c','import time; time.sleep(300)'])\n"
            "open(sys.argv[1],'w').write(str(c.pid))\ntime.sleep(300)")
    assert ci_retry.one_try(py(code) + [str(pidfile)], 2, grace=2)[1] is True
    child = int(pidfile.read_text())
    for _ in range(50):
        if gone(child):
            break
        time.sleep(0.1)
    else:
        os.kill(child, 9)
        pytest.fail("the process the command had started was still running after the try was cut off")


# ---- clearing the package manager (the commands are replaced: nothing here touches the machine the tests run on)

class Fake:
    """Stands in for subprocess.run and for the process list: `alive` says how many 'is it still running' questions are answered yes."""

    def __init__(self, alive):
        self.alive = alive
        self.commands = []
        self.slept = []

    def run(self, command, **kwargs):
        self.commands.append(command)
        return subprocess.CompletedProcess(command, 0)

    def running(self):
        if self.alive > 0:
            self.alive -= 1
            return True
        return False


def fake_machine(monkeypatch, alive):
    fake = Fake(alive)
    monkeypatch.setattr(ci_retry.subprocess, "run", fake.run)
    monkeypatch.setattr(ci_retry, "package_manager_running", fake.running)
    monkeypatch.setattr(ci_retry, "as_root", lambda command: ["SUDO"] + command)
    return fake


def test_nothing_is_touched_when_no_package_manager_is_running(monkeypatch):
    fake = fake_machine(monkeypatch, 0)
    assert ci_retry.stop_package_manager(wait=5, sleep=fake.slept.append) is False
    assert fake.commands == [] and fake.slept == []


def test_a_package_manager_that_stops_when_asked_is_not_ended_by_force(monkeypatch):
    fake = fake_machine(monkeypatch, 2)                                # running at the first look, still running after it was asked, gone at the third look
    assert ci_retry.stop_package_manager(wait=5, sleep=fake.slept.append) is True
    names = [c[1:3] for c in fake.commands]
    assert names[0] == ["pkill", "-TERM"], "asked politely first"
    assert ["pkill", "-KILL"] not in names, "and not ended, since it stopped"
    assert fake.commands[-1] == ["SUDO", "dpkg", "--configure", "-a"], "then a package that was half installed is finished"
    assert len(fake.slept) == 1, "waiting only as long as it took"


def test_a_package_manager_that_does_not_stop_is_ended_after_the_wait_and_dpkg_is_repaired_last(monkeypatch):
    fake = fake_machine(monkeypatch, 10 ** 6)                          # never stops
    assert ci_retry.stop_package_manager(wait=4, sleep=fake.slept.append) is True
    assert [c[1:3] for c in fake.commands] == [["pkill", "-TERM"], ["pkill", "-KILL"], ["dpkg", "--configure"]], "ask, end, repair, in that order"
    assert fake.slept == [1, 1, 1, 1, 2], "four seconds of waiting, then two for the kernel to let the lock go"
    assert all(c[0] == "SUDO" for c in fake.commands), "all three as root"
    assert fake.commands[0] == ["SUDO", "pkill", "-TERM", "-x", "apt-get|apt|dpkg"], "the package manager by whole name, not whatever else has apt in its name"
    assert fake.commands[1] == ["SUDO", "pkill", "-KILL", "-x", "apt-get|apt|dpkg"], "the same when it is ended"


def test_sudo_is_used_only_by_a_user_who_is_not_root(monkeypatch):
    monkeypatch.setattr(os, "geteuid", lambda: 0, raising=False)
    assert ci_retry.as_root(["dpkg", "-l"]) == ["dpkg", "-l"]
    monkeypatch.setattr(os, "geteuid", lambda: 1001, raising=False)
    assert ci_retry.as_root(["dpkg", "-l"]) == ["sudo", "dpkg", "-l"]


def named_sleeper(name):
    """A real process whose name is `name`. It names itself (/proc/self/comm): a link to `sleep` under that name works only where sleep does not mind, and the
    coreutils of newer Ubuntu versions refuse to run under another name, which failed this test on the runner and with it both deploys (2026-12-31)."""
    process = subprocess.Popen(py("import sys,time\nopen('/proc/self/comm','w').write(sys.argv[1])\ntime.sleep(300)") + [name])
    for _ in range(100):
        if pathlib.Path("/proc/%d/comm" % process.pid).read_text().strip() == name:
            return process
        time.sleep(0.1)
    process.kill()
    raise AssertionError("the test could not start a process named " + name)


@pytest.mark.skipif(not (sys.platform.startswith("linux") and shutil.which("ps") and shutil.which("pkill")), reason="uses ps and pkill on real processes")
def test_the_real_look_and_the_real_stop_find_the_package_manager_by_whole_name_and_nothing_else(monkeypatch):
    """Nothing is faked here but sudo and dpkg: a process named apt-get is found and stopped, one with 'apt-get' only inside its name is left alone."""
    decoy = named_sleeper("my-apt-helper")
    try:
        assert ci_retry.package_manager_running() is False, "a process that only has apt in its name is not the package manager"
        real = named_sleeper("apt-get")
        try:
            assert ci_retry.package_manager_running() is True, "a process named apt-get is"
            real_run = subprocess.run
            monkeypatch.setattr(ci_retry, "as_root", lambda command: command)
            monkeypatch.setattr(ci_retry.subprocess, "run", lambda command, **k: subprocess.CompletedProcess(command, 0) if "dpkg" in command else real_run(command, **k))
            started = time.time()
            assert ci_retry.stop_package_manager(wait=10) is True
            assert time.time() - started < 5, "the one that was ended is not waited for as if it still ran, although nobody has collected it yet"
            assert real.wait(timeout=10) != 0, "it was stopped"
            assert decoy.poll() is None, "and the one with a similar name was not touched"
            assert ci_retry.package_manager_running() is False
        finally:
            real.kill()
    finally:
        decoy.kill()


# ---- the command line

def test_the_command_line_clears_between_tries_only_with_apt(monkeypatch, capsys, tmp_path):
    cleared = []
    monkeypatch.setattr(ci_retry, "stop_package_manager", lambda: cleared.append(1))
    failing = py("import sys; sys.exit(1)")
    assert ci_retry.main(["--tries", "2", "--limit", "30", "--"] + failing) == 1 and cleared == [], "without --apt nothing is stopped"
    assert ci_retry.main(["--tries", "2", "--limit", "30", "--apt", "--"] + failing) == 1 and cleared == [1], "with --apt, once between two tries"


def test_three_failed_tries_say_what_could_not_be_done(capsys):
    assert ci_retry.main(["--tries", "3", "--limit", "30", "--what", "install Firefox", "--"] + py("import sys; sys.exit(1)")) == 1
    out = capsys.readouterr().out
    assert "::error::Could not install Firefox in 3 tries" in out
    assert out.count("failed with exit code 1") == 3, "every failed try is written in the log"


def test_a_command_that_works_prints_no_error_and_exits_zero(capsys):
    assert ci_retry.main(["--limit", "30", "--"] + py("print('hello')")) == 0
    out = capsys.readouterr().out
    assert "hello" in out and "::error::" not in out


@pytest.mark.parametrize("argv", [[], ["--"], ["--tries", "0", "--", "x"], ["--limit", "0", "--", "x"], ["--tries", "two", "--", "x"], ["--nonsense", "--", "x"], ["python"]])
def test_a_wrong_call_is_refused_with_exit_2_and_runs_nothing(argv, monkeypatch, capsys):
    ran = []
    monkeypatch.setattr(ci_retry, "run", lambda *a, **k: ran.append(a) or 0)
    assert ci_retry.main(argv) == 2 and ran == []


def test_it_runs_as_a_script_the_way_the_workflow_calls_it(tmp_path):
    done = subprocess.run([PY, str(ROOT / "tools" / "ci_retry.py"), "--tries", "2", "--limit", "30", "--what", "do it", "--"] + py("import sys; sys.exit(0)"),
                          capture_output=True, text=True)
    assert done.returncode == 0 and "try 1 of 2" in done.stdout
    failed = subprocess.run([PY, str(ROOT / "tools" / "ci_retry.py"), "--tries", "1", "--what", "do it", "--"] + py("import sys; sys.exit(5)"), capture_output=True, text=True)
    assert failed.returncode == 1 and "::error::Could not do it in 1 tries" in failed.stdout
