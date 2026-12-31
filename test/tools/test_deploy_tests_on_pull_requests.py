"""A pull request must run what the deploys run before they publish. On 2026-12-31 a tool test that failed only on the runner was merged with every check
green, because the tool tests ran in the deploy workflows alone, and neither copy of the site could be published until it was repaired."""
import pathlib
import re

import pytest

WORKFLOWS = pathlib.Path(__file__).resolve().parents[2] / ".github" / "workflows"


def read(name):
    return (WORKFLOWS / name).read_text(encoding="utf-8")


def command(text, step):
    """The one-line command of a named step."""
    found = re.findall(r"- name: %s\n(?:        (?!run:).*\n)*        run: (.+)\n" % re.escape(step), text)
    assert len(found) == 1, step + ": expected once, found %d times" % len(found)
    return found[0].strip()


@pytest.mark.parametrize("deploy", ["deploy.yml", "pages.yml"])
@pytest.mark.parametrize("step", ["Unit tests", "Tool tests"])
def test_a_pull_request_runs_the_same_command_as_the_deploy(deploy, step):
    assert command(read("tests.yml"), step) == command(read(deploy), step)


def test_it_runs_on_pull_requests_on_the_same_machine_with_the_whole_history():
    text = read("tests.yml")
    assert re.search(r"^on:\n  pull_request:\n", text, re.M), "every pull request, with no filter on branches or paths"
    for name in ("tests.yml", "deploy.yml", "pages.yml"):
        assert "runs-on: ubuntu-latest" in read(name) and "fetch-depth: 0" in read(name), name


def test_it_can_only_read():
    text = read("tests.yml")
    assert "permissions:\n  contents: read\n" in text and "write" not in text and "secrets." not in text
