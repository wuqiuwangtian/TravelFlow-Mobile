"""Observe exchange requests on the real isolated Windows service; optionally interrupt scope reads."""
from http.server import BaseHTTPRequestHandler
from pathlib import Path
import os
import sys
import threading

if "desktop.lan_pairing" in sys.orig_argv and "serve" in sys.orig_argv:
    work = Path(os.environ["TRAVELFLOW_TEST_CLAIM_DROP"]).parent
    lock = threading.Lock()
    original = BaseHTTPRequestHandler.send_response

    def observed(handler, status, *args):
        route = handler.path.partition("?")[0]
        if route.startswith("/exchange/"):
            cut = route == "/exchange/scope" and status == 200 and (work / "truncate-scope").exists()
            with lock, (work / "scope-audit.txt").open("a", encoding="ascii") as log:
                armed = work / "drop-fresh-create"
                if route == "/exchange/expense-create" and status == 200 and armed.exists():
                    armed.rename(work / "fresh-create-committed")
                    cut = True
                log.write(f"{route} {status}{' interrupted' if cut else ''}\n")
            if cut:
                handler.close_connection = True
                raise ConnectionAbortedError("interrupted isolated exchange response")
        return original(handler, status, *args)

    BaseHTTPRequestHandler.send_response = observed
