"""Try a download again when the network was the problem, not the source.

The daily label pack refresh runs by itself on a GitHub runner, and the runner's network is now and then unreachable for a moment (the run of
2026-12-26 failed on one: "Network is unreachable" while reading the OFAC list; the next day's run read it without trouble). Asking again a few
seconds later is what a person would do, so the five downloads of the pack tools do it, through this one function: the rules for what is worth
asking again, and for how long to wait, are then the same for every source.

Asked again: a connection that could not be made or was cut (unreachable, a name that did not resolve, a reset, a timeout), a reply that stopped
short, and the replies that mean "busy, come back": 408, 425, 429, 500, 502, 503 and 504.

Not asked again, because waiting does not change the answer: any other reply from the server (404, 403 ...: the address or the terms moved), a
connection that was refused (something answered, and said no), a certificate that does not check out. What the caller decides afterwards (a size, a
checksum, a licence text) is not this function's business: put only the reading inside `call`.

After the last try the error is raised as it was, so each caller words it as before ("Could not read the OFAC list (...)"). Every wait is
announced on stderr, which is what shows in the workflow log.
"""
import http.client
import ssl
import sys
import time
import urllib.error

PAUSES = (5, 20)                                                                 # seconds to wait before the second and before the third try
BUSY = frozenset((408, 425, 429, 500, 502, 503, 504))


def transient(error):
    """True when asking again could help."""
    if isinstance(error, urllib.error.HTTPError):                                # a reply from the server: only 'busy' ones are worth another try
        return error.code in BUSY
    if isinstance(error, urllib.error.URLError):                                 # the connection itself; its reason is the OSError that says what went wrong
        return isinstance(error.reason, BaseException) and transient(error.reason)
    if isinstance(error, (ConnectionRefusedError, ssl.SSLCertVerificationError)):
        return False
    return isinstance(error, (OSError, http.client.IncompleteRead))             # unreachable, no name, reset, timeout (an OSError since Python 3.10), cut short


def retrying(what, call):
    """call() and its result; when it fails in a way that asking again could cure, wait and ask again, up to len(PAUSES) more times.
    `what` names the source in the message that announces a wait."""
    for tries, pause in enumerate(PAUSES + (None,), 1):
        try:
            return call()
        except Exception as e:                                                   # noqa: BLE001 - anything else is the caller's to word
            if not transient(e):
                raise
            if pause is None:                                                    # the last try failed too
                if isinstance(e, OSError):
                    raise
                raise ConnectionError(str(e) or type(e).__name__) from e         # a reply cut short is not an OSError: say it the way the callers expect
            print("%s: %s; trying again in %d s (try %d of %d)" % (what, e, pause, tries + 1, len(PAUSES) + 1), file=sys.stderr, flush=True)
            time.sleep(pause)
