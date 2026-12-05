"""Record only public routes and HTTP statuses on the isolated Windows sync service."""
from http.server import BaseHTTPRequestHandler
import os
from pathlib import Path
import sys
import threading
import time

if "desktop.lan_pairing" in sys.orig_argv and "serve" in sys.orig_argv:
    logfile = Path(os.environ["TRAVELFLOW_TEST_CLAIM_DROP"]).parent / "first-pair-paths.txt"
    lock = threading.Lock()
    send = BaseHTTPRequestHandler.send_response

    def observed(handler, status, *args):
        route = handler.path.partition("?")[0]
        if route.startswith(("/exchange/", "/pair/", "/trip/")):
            with lock, logfile.open("a", encoding="ascii") as logs:
                logs.write(f"{route} {status}\n")
        if route == "/pair/complete" and status == 200:
            # Hold just the committed reply until the runner makes the claim directory read-only.
            hold = logfile.parent / "hold-claim-response"
            deadline = time.monotonic() + 4
            while hold.exists() and time.monotonic() < deadline:
                time.sleep(0.02)
        return send(handler, status, *args)

    BaseHTTPRequestHandler.send_response = observed
