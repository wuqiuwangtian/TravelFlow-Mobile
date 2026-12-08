"""Fault injection and credential-free traces for the disposable Windows HTTPS acceptance server."""
import hashlib
from http.server import BaseHTTPRequestHandler
import json
import os
from pathlib import Path
import re
import socket
import sys
import threading

if "desktop.lan_pairing" in sys.orig_argv and "serve" in sys.orig_argv:
    folder = Path(os.environ["TRAVELFLOW_TEST_CLAIM_DROP"]).parent
    if not (folder / "disable-create-v020").exists():
        sys.argv.append("--enable-expense-create-v020")

    trace_lock = threading.Lock()
    parse_request = BaseHTTPRequestHandler.parse_request
    send_response = BaseHTTPRequestHandler.send_response

    def trace(handler, status):
        with trace_lock, (folder / "create-v020-http.jsonl").open("a", encoding="ascii") as output:
            item = dict(route=handler.path, status=status,
                        version=handler.headers.get("X-Exchange-Expense-Create-Version"),
                        operation=getattr(handler, "test_operation", None),
                        sha256=getattr(handler, "test_digest", None))
            output.write(json.dumps(item) + "\n")

    def disconnect(handler):
        handler.close_connection = True
        handler.connection.shutdown(socket.SHUT_RDWR)
        raise ConnectionResetError("isolated acceptance response interrupted")

    def observe_request(handler):
        if not parse_request(handler):
            return False
        handler.test_operation = None
        handler.test_digest = None
        route = handler.path
        if route not in ("/exchange/expense-create", "/exchange/receipt-lookup", "/exchange/expense-patch/pull"):
            return True

        read = handler.rfile.read

        def observe_body(size):
            # Each accepted request body is consumed once by the pinned handler.
            handler.rfile.read = read
            raw = read(size)
            if route != "/exchange/expense-patch/pull":
                operation = json.loads(raw)["operation"]["operation_id"]
                assert isinstance(operation, str) and re.fullmatch(r"op-[0-9a-f-]{36}", operation)
                handler.test_operation = operation
                handler.test_digest = hashlib.sha256(raw).hexdigest()
                if route == "/exchange/expense-create":
                    marker = folder / ("before-" + operation)
                    if marker.is_file():
                        marker.unlink()
                        trace(handler, "drop_before_commit")
                        disconnect(handler)
            if ((route == "/exchange/receipt-lookup" and (folder / "hold-create-lookup").exists())
                    or (route == "/exchange/expense-patch/pull" and (folder / "hold-patch-pull").exists())):
                trace(handler, "held")
                disconnect(handler)
            return raw

        handler.rfile.read = observe_body
        return True

    def observe_response(handler, status, *args):
        if handler.path.startswith("/exchange/"):
            op = getattr(handler, "test_operation", None)
            if handler.path == "/exchange/expense-create" and status == 200 and op is not None:
                marker = folder / ("after-" + op)
                if marker.is_file():
                    marker.unlink()
                    (folder / "hold-create-lookup").touch()
                    trace(handler, "drop_after_commit")
                    disconnect(handler)
            trace(handler, status)
        return send_response(handler, status, *args)

    BaseHTTPRequestHandler.parse_request = observe_request
    BaseHTTPRequestHandler.send_response = observe_response
