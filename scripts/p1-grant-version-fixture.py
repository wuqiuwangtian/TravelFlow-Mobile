"""Serve captured test scope metadata or a post-commit timeout in the disposable Windows manager."""
import json
import os
from http.server import HTTPServer
from pathlib import Path
import sys
import threading

if "desktop.lan_pairing" in sys.orig_argv and "serve" in sys.orig_argv:
    work = Path(os.environ["TRAVELFLOW_TEST_CLAIM_DROP"]).parent
    lock = threading.Lock()
    original = HTTPServer.serve_forever

    def serve(server, *args, **kwargs):
        module = sys.modules["__main__"]
        with lock:
            if not getattr(module, "_grant_version_fixture", False):
                module._grant_version_fixture = True
                send = module._send_json

                def observed(handler, status, payload):
                    route = handler.path
                    if route.startswith("/exchange/"):
                        with lock:
                            entry = {"route": route, "status": status}
                            if route == "/exchange/scope":
                                entry["negotiated"] = handler.headers.get_all("X-Exchange-Scope-Version")
                                if status == 200:
                                    entry["actual"] = payload["scope"].get("grant_version")
                                    if (work / "held-scope").is_file():
                                        payload = json.loads((work / "held-scope").read_text(encoding="utf-8"))
                                    elif (work / "postcommit-pause").is_file():
                                        status, payload = 503, {"ok": False, "error": "device_exchange_busy"}
                                    elif (work / "unsupported-version").is_file():
                                        status, payload = 400, {"ok": False, "error": "unsupported_scope_version"}
                                    else:
                                        temp = work / "observed-scope.tmp"
                                        temp.write_text(json.dumps(payload), encoding="utf-8")
                                        temp.replace(work / "observed-scope")
                                    entry["returned"] = payload.get("scope", {}).get("grant_version")
                            else:
                                entry["version"] = handler.headers.get_all("X-Exchange-Grant-Version")
                                if route == "/exchange/expense-create" and status == 200 and (work / "timeout-create").is_file():
                                    (work / "timeout-create").rename(work / "postcommit-pause")
                                    status, payload = 504, {"ok": False, "error": "exchange_timeout"}
                            entry["status"] = status
                            entry["error"] = payload.get("error")
                            with (work / "version-audit.jsonl").open("a", encoding="ascii") as out:
                                out.write(json.dumps(entry) + "\n")
                    return send(handler, status, payload)

                module._send_json = observed
        return original(server, *args, **kwargs)

    HTTPServer.serve_forever = serve
