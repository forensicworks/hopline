"""tools/net_retry.py: a download that fails because the network was briefly out is asked again; one that fails because the source said no is not.

Nothing here touches the network or waits: the pause is replaced by a list that records it, and every download is a stand-in.
"""
import hashlib
import http.client
import io
import pathlib
import socket
import ssl
import sys
import urllib.error

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))
import make_label_pack_miningpools as mp  # noqa: E402
import make_label_pack_ofac as ofac  # noqa: E402
import make_label_pack_ransomwhere as rw  # noqa: E402
import make_label_pack_uksanctions as uk  # noqa: E402
import net_retry as nr  # noqa: E402


def http_error(code):
    return urllib.error.HTTPError("https://example.invalid/x", code, "reply", {}, io.BytesIO(b""))


UNREACHABLE = urllib.error.URLError(OSError(101, "Network is unreachable"))       # what the runner said on 2026-12-26


@pytest.fixture
def waits(monkeypatch):
    """The waits the code asked for, in seconds, without waiting."""
    seen = []
    monkeypatch.setattr(nr.time, "sleep", seen.append)
    return seen


class Reply(io.BytesIO):
    def __enter__(self): return self
    def __exit__(self, *a): return False


def flaky(*outcomes):
    """A stand-in for urlopen that gives each outcome in turn: an exception is raised, bytes are returned as a reply. `.calls` counts the asks."""
    todo = list(outcomes)

    def urlopen(*a, **k):
        urlopen.calls += 1
        o = todo.pop(0)
        if isinstance(o, BaseException):
            raise o
        return Reply(o)
    urlopen.calls = 0
    return urlopen


# ---- what is worth asking again ------------------------------------------------------------------------------------------------
@pytest.mark.parametrize("error", [
    UNREACHABLE,
    urllib.error.URLError(socket.gaierror(socket.EAI_AGAIN, "Temporary failure in name resolution")),
    urllib.error.URLError(TimeoutError("timed out")),
    TimeoutError("timed out"),
    ConnectionResetError(104, "Connection reset by peer"),
    http.client.IncompleteRead(b"abc", 10),
    http.client.RemoteDisconnected("Remote end closed connection without response"),
] + [http_error(c) for c in (408, 425, 429, 500, 502, 503, 504)], ids=repr)
def test_a_network_that_was_out_for_a_moment_is_worth_asking_again(error):
    assert nr.transient(error) is True


@pytest.mark.parametrize("error", [
    http_error(404), http_error(403), http_error(401), http_error(301), http_error(302),
    ConnectionRefusedError(111, "Connection refused"),
    urllib.error.URLError(ConnectionRefusedError(111, "Connection refused")),
    ssl.SSLCertVerificationError(1, "certificate verify failed"),
    urllib.error.URLError(ssl.SSLCertVerificationError(1, "certificate verify failed")),
    urllib.error.URLError("unknown url type: htp"),
    ValueError("not the list"), KeyError("sha"),
], ids=repr)
def test_an_answer_that_waiting_will_not_change_is_not(error):
    assert nr.transient(error) is False


# ---- the asking ----------------------------------------------------------------------------------------------------------------
def test_a_download_that_works_is_asked_once_and_nobody_waits(waits):
    assert nr.retrying("x", lambda: b"data") == b"data" and waits == []


def test_two_failures_and_then_the_data_is_the_data_with_a_wait_before_each_new_try(waits, capsys):
    ask = flaky(UNREACHABLE, http_error(503), b"data")
    assert nr.retrying("OFAC list", lambda: ask().read()) == b"data"
    assert ask.calls == 3 and waits == [5, 20]
    err = capsys.readouterr().err.splitlines()
    assert len(err) == 2 and "OFAC list" in err[0] and "Network is unreachable" in err[0] and "try 2 of 3" in err[0] and "try 3 of 3" in err[1]


def test_after_the_last_try_the_error_is_the_one_the_source_gave_so_the_callers_word_it_as_before(waits):
    ask = flaky(UNREACHABLE, UNREACHABLE, UNREACHABLE)
    with pytest.raises(urllib.error.URLError) as e:
        nr.retrying("x", ask)
    assert e.value is UNREACHABLE and ask.calls == 3 and waits == [5, 20]


def test_an_answer_that_waiting_will_not_change_is_raised_at_once(waits):
    ask = flaky(http_error(404), b"never asked")
    with pytest.raises(urllib.error.HTTPError):
        nr.retrying("x", ask)
    assert ask.calls == 1 and waits == []


def test_what_the_caller_decides_is_never_asked_again_and_never_reworded(waits):
    class Mine(Exception):
        pass
    ask = flaky(Mine("not the list"), b"never asked")
    with pytest.raises(Mine):
        nr.retrying("x", ask)
    assert ask.calls == 1 and waits == []


def test_a_reply_that_keeps_stopping_short_ends_as_an_oserror_the_callers_already_catch(waits):
    cut = http.client.IncompleteRead(b"abc", 10)
    with pytest.raises(OSError) as e:
        nr.retrying("x", flaky(cut, cut, cut))
    assert isinstance(e.value, ConnectionError) and e.value.__cause__ is cut and "IncompleteRead" in str(e.value)


# ---- each download uses it -----------------------------------------------------------------------------------------------------
def test_the_ofac_download_asks_again_after_the_network_was_out(monkeypatch, waits):
    ask = flaky(UNREACHABLE, b"the list")
    monkeypatch.setattr(ofac.urllib.request, "urlopen", ask)
    assert ofac.download(ofac.DEFAULT_URL) == b"the list" and ask.calls == 2 and waits == [5]


def test_the_ofac_download_does_not_ask_again_when_the_address_is_gone(monkeypatch, waits):
    ask = flaky(http_error(404), b"never asked")
    monkeypatch.setattr(ofac.urllib.request, "urlopen", ask)
    with pytest.raises(urllib.error.HTTPError):
        ofac.download(ofac.DEFAULT_URL)
    assert ask.calls == 1 and waits == []


def test_the_size_limit_is_checked_once_on_what_arrived_not_on_each_try(monkeypatch, waits):
    monkeypatch.setattr(ofac, "MAX_BYTES", 2)
    monkeypatch.setattr(ofac.urllib.request, "urlopen", flaky(UNREACHABLE, b"too long"))
    with pytest.raises(ofac.ListError):
        ofac.download(ofac.DEFAULT_URL)


def test_the_ransomwhere_download_asks_again_and_still_checks_the_release_it_got(monkeypatch, waits):
    good = b'[{"x": 1}]'
    monkeypatch.setitem(rw.RELEASE, "md5", hashlib.md5(good).hexdigest())
    monkeypatch.setattr(rw.urllib.request, "urlopen", flaky(TimeoutError("timed out"), good))
    assert rw.download() == good and waits == [5]
    other = flaky(http_error(502), b"[]", b"never asked")                          # the second reply arrives but is not the pinned release: that is an answer
    monkeypatch.setattr(rw.urllib.request, "urlopen", other)
    with pytest.raises(rw.ListError) as e:
        rw.download()
    assert "not the release" in str(e.value) and other.calls == 2


def test_the_uk_download_asks_again_after_a_cut_connection(monkeypatch, waits):
    ask = flaky(ConnectionResetError(104, "Connection reset by peer"), b"<x/>")
    monkeypatch.setattr(uk.urllib.request, "urlopen", ask)
    assert uk.download() == b"<x/>" and ask.calls == 2 and waits == [5]


def test_the_github_download_asks_again_and_names_the_host(monkeypatch, waits, capsys):
    ask = flaky(http_error(429), b"{}")

    class Opener:
        def open(self, req, timeout=0):
            return ask(req, timeout=timeout)
    monkeypatch.setattr(mp.urllib.request, "build_opener", lambda *a: Opener())
    assert mp.http_get("https://api.github.com/repos/x/y/commits/master?per_page=1", token=True, limit=100) == b"{}"
    assert ask.calls == 2 and waits == [5] and capsys.readouterr().err.startswith("api.github.com: ")


def test_a_redirect_on_the_token_request_is_still_refused_at_once(monkeypatch, waits):
    ask = flaky(http_error(302), b"never asked")

    class Opener:
        def open(self, req, timeout=0):
            return ask(req, timeout=timeout)
    monkeypatch.setattr(mp.urllib.request, "build_opener", lambda *a: Opener())
    with pytest.raises(urllib.error.HTTPError):
        mp.http_get("https://api.github.com/x", token=True)
    assert ask.calls == 1 and waits == []
