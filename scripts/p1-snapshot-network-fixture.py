"""Drop responses on the isolated server without reading credentials or response bodies."""
from pathlib import Path
import os
import sys

if "desktop.lan_pairing" in sys.orig_argv and "serve" in sys.orig_argv:
    from http.server import BaseHTTPRequestHandler

    work = Path(os.environ["TRAVELFLOW_TEST_CLAIM_DROP"]).parent
    send = BaseHTTPRequestHandler.send_response

    def observe(handler, code, message=None):
        if handler.path.startswith("/exchange/"):
            with (work / "paths.log").open("a", encoding="ascii") as log:
                print(handler.path, code, file=log)
        armed = work / "drop-create"
        dropped = work / "dropped-create"
        create = handler.path == "/exchange/expense-create" and code == 200 and armed.exists()
        lookup = (handler.path == "/exchange/receipt-lookup" and code == 200 and dropped.exists()
                  and (work / "hold-lookup").exists())
        if create or lookup:
            if create:
                armed.rename(dropped)
            handler.close_connection = True
            raise ConnectionAbortedError("test fixture dropped committed response")
        return send(handler, code, message)

    BaseHTTPRequestHandler.send_response = observe
