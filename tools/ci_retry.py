"""Run an install command up to three times in the browser-test workflow, and clear away what a try that was cut off leaves behind.

The install steps of .github/workflows/browser-tests.yml (the font, Firefox and the packages it needs) can stall for a long time while a package
mirror does not answer: one part of a run once waited 31 minutes for it while the others finished in nine. So each try is cut off after a limit
and tried again; a mirror that stalled once usually answers the second time.

The first version of that loop was `timeout 240 command` three times in a row, and it did not work when a stall really came (run of 2026-12-30,
shard 6): the cut-off ended the command it had started, but not the `apt-get` that command had started through `sudo`. That `apt-get` went on
holding the package lock, so the second and the third try stopped within a second with "Could not get lock /var/lib/dpkg/lock-frontend", and the
part failed with no real second chance. So before the next try this tool

  1. ends the whole process group of the try (the command, and what it started as the same user),
  2. with --apt: asks apt-get, apt and dpkg that are still running to stop, ends them if they have not stopped after twenty seconds, and lets dpkg
     finish a package it had begun (`dpkg --configure -a`). Only the package manager is touched, and only between two tries, when nothing of ours is
     meant to be running.

Usage:   python tools/ci_retry.py [--tries 3] [--limit 240] [--apt] [--what "install Firefox"] -- COMMAND [ARGUMENT ...]
Exit:    0 when a try worked, 1 after the last try failed (a ::error:: line says what could not be done), 2 for a wrong call.
"""
import argparse
import os
import signal
import subprocess
import sys
import time

NAMES = ("apt-get", "apt", "dpkg")            # process names, matched whole
PACKAGE_MANAGER = "|".join(NAMES)             # the same for pkill -x, which takes a regular expression
STOP_WAIT = 20                                # seconds the package manager has to stop after being asked, before it is ended
GRACE = 10                                    # seconds a try has to stop after being asked, before it is ended


def say(text):
    print("ci_retry: " + text, flush=True)


def as_root(command):
    """Prefix `sudo` when we are not root (the runner's user is not, a test container usually is)."""
    return command if hasattr(os, "geteuid") and os.geteuid() == 0 else ["sudo"] + command


def package_manager_running():
    """True when an apt-get, apt or dpkg process exists. One that has been ended but not yet collected by its parent (state Z) does not run any more."""
    listing = subprocess.run(["ps", "-eo", "stat=,comm="], capture_output=True, text=True).stdout
    for line in listing.splitlines():
        state, _, name = line.strip().partition(" ")
        if name.strip() in NAMES and not state.startswith("Z"):
            return True
    return False


def stop_package_manager(wait=STOP_WAIT, sleep=time.sleep):
    """Stop an apt-get/apt/dpkg that a try left running and finish what it had begun. True when there was one to stop."""
    if not package_manager_running():
        return False
    say("the package manager is still running from the try that was cut off: asking it to stop")
    subprocess.run(as_root(["pkill", "-TERM", "-x", PACKAGE_MANAGER]))
    for _ in range(wait):
        if not package_manager_running():
            break
        sleep(1)
    else:
        say("it did not stop in %d seconds: ending it" % wait)
        subprocess.run(as_root(["pkill", "-KILL", "-x", PACKAGE_MANAGER]))
        sleep(2)
    subprocess.run(as_root(["dpkg", "--configure", "-a"]))              # a package that was half installed is finished, or the next apt-get refuses
    return True


def end_group(process, sig):
    """Send a signal to the try and everything it started in its own group (it was started as the leader of one)."""
    try:
        if hasattr(os, "killpg"):
            os.killpg(process.pid, sig)
        else:                                                           # Windows: no groups, the command itself is all we reach
            process.kill()
    except (ProcessLookupError, PermissionError):
        pass


def one_try(command, limit, grace=GRACE):
    """Run the command once. Returns (exit code, True when it was cut off). A try that ran past the limit is asked to stop, then ended."""
    process = subprocess.Popen(command, start_new_session=hasattr(os, "killpg"))
    try:
        return process.wait(timeout=limit), False
    except subprocess.TimeoutExpired:
        end_group(process, signal.SIGTERM)
        try:
            process.wait(timeout=grace)
        except subprocess.TimeoutExpired:
            end_group(process, getattr(signal, "SIGKILL", signal.SIGTERM))
            process.wait()
        return 124, True


def run(command, tries=3, limit=240, between=None, grace=GRACE):
    """Up to `tries` tries, each cut off after `limit` seconds; `between` is called after a failed try that is not the last. 0 on success, else 1."""
    for n in range(1, tries + 1):
        say("try %d of %d (cut off after %d seconds): %s" % (n, tries, limit, " ".join(command)))
        code, cut_off = one_try(command, limit, grace)
        if code == 0:
            return 0
        say("try %d of %d %s" % (n, tries, "was cut off after %d seconds" % limit if cut_off else "failed with exit code %d" % code))
        if between is not None and n < tries:
            between()
    return 1


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    if "--" not in argv:
        print("usage: python tools/ci_retry.py [--tries 3] [--limit 240] [--apt] [--what TEXT] -- COMMAND [ARGUMENT ...]", file=sys.stderr)
        return 2
    cut = argv.index("--")
    parser = argparse.ArgumentParser(prog="ci_retry.py", add_help=False)
    parser.add_argument("--tries", type=int, default=3)
    parser.add_argument("--limit", type=int, default=240)
    parser.add_argument("--apt", action="store_true")
    parser.add_argument("--what", default="run the command")
    try:
        args = parser.parse_args(argv[:cut])
    except SystemExit:
        return 2
    command = argv[cut + 1:]
    if not command or args.tries < 1 or args.limit < 1:
        print("ci_retry.py: a command, at least one try and a limit of at least a second are needed", file=sys.stderr)
        return 2
    code = run(command, args.tries, args.limit, stop_package_manager if args.apt else None)
    if code:
        print("::error::Could not %s in %d tries" % (args.what, args.tries), flush=True)
    return code


if __name__ == "__main__":
    sys.exit(main())
