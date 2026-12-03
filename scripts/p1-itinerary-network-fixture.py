"""Isolated response faults after the real itinerary endpoint has authenticated and authorized the read."""
import json
import os
from http.server import HTTPServer
from pathlib import Path
import sys

if "desktop.lan_pairing" in sys.orig_argv and "serve" in sys.orig_argv:
    work = Path(os.environ["TRAVELFLOW_TEST_CLAIM_DROP"]).parent
    original = HTTPServer.serve_forever

    def serve(server, *args, **kwargs):
        module = sys.modules["__main__"]
        if not getattr(module, "_itinerary_test_observed", False):
            module._itinerary_test_observed = True
            send = module._send_json

            def observed(handler, status, payload):
                if handler.path == "/exchange/itinerary-snapshot" and status == 200:
                    first = work / "first-itinerary.json"
                    if not first.exists():
                        first.write_text(json.dumps(payload), encoding="utf-8")
                    mode_file = work / "itinerary-fault"
                    mode = mode_file.read_text(encoding="ascii") if mode_file.exists() else ""
                    if mode == "truncate":
                        handler.send_response(200)
                        handler.send_header("Content-Type", "application/json")
                        handler.send_header("Content-Length", "128")
                        handler.end_headers()
                        handler.wfile.write(b'{"ok":')
                        handler.wfile.flush()
                        handler.close_connection = True
                        return
                    if mode == "old":
                        payload = json.loads(first.read_text(encoding="utf-8"))
                    if mode == "contract":
                        payload = {**payload, "contract_version": "0.1.0-candidate.0"}
                    if mode == "activity":
                        from app.services.itinerary_snapshot import _compute_snapshot_sha256

                        body = json.loads(json.dumps(payload["snapshot"]))
                        old_digest = body.pop("snapshot_sha256")
                        row = next(a for day in body["days"] for a in day["activities"])
                        row["title"] += "（异常改动）"
                        body["travel_title"] += "（异常名称）"
                        body["snapshot_sha256"] = _compute_snapshot_sha256(body)
                        assert old_digest != body["snapshot_sha256"]
                        payload = {**payload, "snapshot": body}
                    if mode == "branch":
                        payload = json.loads((work / "wrong-branch.json").read_text(encoding="utf-8"))
                return send(handler, status, payload)

            module._send_json = observed
        return original(server, *args, **kwargs)

    HTTPServer.serve_forever = serve
