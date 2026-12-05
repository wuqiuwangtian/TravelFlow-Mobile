"""Drive the pinned Windows management page in an isolated Edge profile for the Android test."""
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, str(Path.cwd()))
from desktop.console import close_console, console_request, open_console


class ManagerPage:
    def __init__(self, browser, folder):
        self.folder = folder
        self.page = browser.new_page()
        self.page.set_default_timeout(45000)
        self.record = None
        if folder.exists() and any(folder.iterdir()):
            raise ValueError("Expected an empty test manager directory")

    def open(self):
        self.record = open_console(self.folder, browser=False)
        self.pid = console_request(self.record)["pid"]
        self.page.goto(f"http://127.0.0.1:{self.record['port']}/#{self.record['token']}")
        expect(self.page.locator("#sync-start")).to_be_enabled(timeout=45000)

    def stop(self):
        if self.record:
            self.page.goto("about:blank")
            close_console(self.folder)
            self.record = None

    def start_service(self):
        self.page.locator("#sync-start").click()
        expect(self.page.locator("#sync-state")).to_contain_text("同步服务运行中", timeout=60000)
        return self.status()

    def status(self):
        endpoint = urlsplit(self.page.locator("#sync-endpoint").inner_text())
        ledger = self.page.locator("#sync-ledger").inner_text()
        match = re.search(r"(\d+) 笔消费.*?（(\d+) 分） · 分支头 (\S+)", ledger)
        if not endpoint.port or not match:
            raise ValueError("Expected live manager endpoint and ledger summary")
        devices, grants, scopes = [], [], []
        for card in self.page.locator("#sync-devices-list [data-device-id]").all():
            ident = card.get_attribute("data-device-id")
            label = card.inner_text()
            devices.append({"device_id": ident, "status": "revoked" if "已撤销" in label else "active"})
            grant = re.search(r"当前已授权目标：[^\n]*? · 业务来源 ID：(\S+) · 旅行 (\S+) · 分支 (\S+) · 数据集 (\S+)", label)
            if grant:
                scopes.append(dict(device=ident, travel=grant[2], branch=grant[3], dataset=grant[4]))
                grants.append({"device_id": ident, "source_device_id": grant[1]})
        return dict(running=True, host=endpoint.hostname, port=endpoint.port,
                    pin=self.page.locator("#sync-cert").inner_text(), expenseCount=int(match[1]),
                    paidCents=int(match[2]), head=match[3], devices=devices, grants=grants, grantScopes=scopes, pid=self.pid)

    def run(self, request):
        action = request["action"]
        page = self.page
        if action == "start":
            self.open()
            page.locator("#sync-bind-host").fill(request["bind"])
            page.locator("#sync-port").fill(str(request.get("port", 0)))
            return self.start_service()
        if action == "restart":
            before = self.status()
            self.stop()
            self.open()
            assert before["pid"] != self.pid
            assert page.locator("#sync-port").input_value() == str(before["port"])
            assert page.locator("#sync-bind-host").input_value() == before["host"]
            return self.start_service()
        if action == "pairing":
            if request.get("fresh"):
                before = page.locator("#sync-pair-session").text_content()
                page.locator("#sync-open-pairing").click()
                expect(page.locator("#sync-pair-session")).not_to_have_text(before or "")
            elif not page.locator("#sync-pairing-box").is_visible():
                page.locator("#sync-open-pairing").click()
            page.locator("#sync-pairing-json").wait_for()
            return {"display": json.loads(page.locator("#sync-pairing-json").input_value())}
        pending = page.locator("#sync-pending-list [data-request-id]")
        if action in ("pending", "approve") and request.get("sas"):
            pending = pending.filter(has=page.locator(".sas-code").filter(has_text=request["sas"]))
        if action == "pending":
            pending.wait_for()
            label = pending.locator(".sync-card-title").inner_text()
            return dict(deviceId=re.search(r"配对设备 ID：([^）]+)", label)[1],
                        sas=pending.locator(".sas-code").inner_text())
        if action == "approve":
            assert pending.locator(".sas-code").inner_text() == request["sas"]
            pending.locator('[data-action="sync-approve"]').click()
            expect(pending).to_contain_text("已批准")
            return {}
        card = page.locator("#sync-devices-list [data-device-id]")
        if action == "grant":
            field = card.locator("[data-source-input]")
            if request.get("reauthorize"):
                # The page may remember the text previously typed for this same device ID.
                expect(card).to_contain_text("活跃 · 未授权旅行")
                assert field.input_value() in ("", request["source"])
            else:
                expect(field).to_have_value("")
            field.fill(request["source"])
            card.locator('[data-action="sync-authorize"]').click()
            expect(card).to_contain_text("当前已授权目标：")
            return self.status()
        if action == "seed-second-trip":
            db = self.folder / "lan-sync" / "trip" / "travel.sqlite"
            data = subprocess.check_output([sys.executable, "-X", "utf8", "backend/scripts/exchange_trip_handoff.py",
                                            "add-second-fictional-trip", "--database", str(db)])
            return json.loads(data)["second_trip"]
        if action in ("fixture-create", "fixture-edit", "branch-queue"):
            database = self.folder / "lan-sync" / "trip" / "travel.sqlite"
            cli = [sys.executable, "-X", "utf8", "backend/scripts/exchange_trip_handoff.py"]
            if action == "fixture-create":
                cmd = request["command"]
                scope = self.folder / "second-trip-fixture-scope.json"
                scope.write_text(json.dumps(dict(dataset_id=cmd["operation"]["dataset_id"],
                    authorized_devices=[cmd["operation"]["source_device_id"]],
                    authorized_targets=[{k: cmd["target"][k] for k in ("travel_id", "branch_id")}],
                    can_write=True, can_lookup_receipt=True)), encoding="utf-8")
                args = ["receive", "--database", str(database), "--scope", str(scope), "--input", "-"]
                result = json.loads(subprocess.check_output(cli + args, input=json.dumps(cmd).encode("utf-8")))
                assert result["state"] == "committed"
                return {"head": result["receipt"]["result_revision_id"]}
            if action == "fixture-edit":
                args = ["edit-expense", "--database", str(database), "--version-id", request["revision"],
                        "--expense-id", request["entity"], "--amount", request["amount"]]
                result = json.loads(subprocess.check_output(cli + args))
                assert result["ok"]
                return {"head": result["version_id"]}
            with sqlite3.connect(database.as_uri() + "?mode=ro", uri=True) as db:
                states = db.execute("SELECT operation_id, delivery_state FROM exchange_outbound_operations "
                                    "WHERE branch_id=? ORDER BY operation_id", (request["branch"],)).fetchall()
            return {"rows": states}
        if action == "select-target":
            page.locator("#sync-trip-select").select_option(request["travel"])
            page.locator("#sync-branch-select").select_option(request["branch"])
            page.locator("#sync-apply-target").click()
            expect(card.locator("[data-authorize-target]")).to_have_attribute("data-authorize-target", request["travel"] + ":" + request["branch"])
            return self.status()
        if action in ("rebind", "update-current"):
            if action == "rebind":
                expect(card.locator("[data-target-mismatch-warn]")).to_be_visible()
            card.locator("[data-source-input]").fill(request["source"])
            card.locator("[data-snapshot-checkbox]").set_checked(request.get("snapshots", False))
            card.locator("[data-itinerary-checkbox]").set_checked(request.get("snapshots", False))
            card.locator('[data-action="sync-authorize"]').click()
            expect(card).to_contain_text(" · 旅行 " + request["travel"] + " · 分支 " + request["branch"])
            return self.status()
        if action == "scope-permissions":
            from desktop.lan_pairing import _control_call
            code, result = _control_call(self.folder / "lan-sync" / "pairing-state", "POST",
                                          "/control/devices/bind-exchange", request["grant"])
            assert code == 200 and result["ok"]
            return {}
        if action == "partial-snapshot-fixture":
            # Only this newly created manager's disposable trip copy, after the complete scenario.
            database = self.folder / "lan-sync" / "trip" / "travel.sqlite"
            with sqlite3.connect(database) as db:
                row = db.execute("SELECT itinerary FROM plans WHERE version_id=?", (request["revision"],)).fetchone()
                desktop_id = json.loads(row[0])["expenses"][0]["id"]
            result = subprocess.check_output([sys.executable, "-X", "utf8", "backend/scripts/exchange_trip_handoff.py",
                    "edit-expense", "--database", str(database), "--version-id", request["revision"],
                    "--expense-id", desktop_id, "--amount", "86.36"])
            revision = json.loads(result)["version_id"]
            with sqlite3.connect(database) as db:
                plan = json.loads(db.execute("SELECT itinerary FROM plans WHERE version_id=?", (revision,)).fetchone()[0])
                plan["expenses"].append(dict(id="fixture-foreign", title="外币消费", currency="USD", amount_cents=100, category="other"))
                plan.setdefault("adjustments", []).append(dict(id="fixture-refund", expense_id="fixture-foreign",
                    kind="refund", status="received", currency="USD", amount_cents=30))
                db.execute("UPDATE plans SET itinerary=? WHERE version_id=?", (json.dumps(plan), revision))
            return {"revision": revision}
        if action == "itinerary-permission":
            allow = request["allow"]
            selector = "sync-itinerary-grant" if allow else "sync-itinerary-revoke"
            card.locator(f'[data-action="{selector}"]').click()
            expect(card).to_contain_text("行程可读" if allow else "行程关闭")
            return self.status()
        if action in ("rename-trip", "archive-trip"):
            database = self.folder / "lan-sync" / "trip" / "travel.sqlite"
            return json.loads(subprocess.check_output([sys.executable, "-X", "utf8",
                str(Path(__file__).with_name("p1-roundtrip-desktop.py")), action, str(database),
                request["travel"], request.get("title", "true")]))
        if action == "itinerary-days-fixture":
            # A fresh revision in this test manager's disposable copy. The phone has never read it.
            database = self.folder / "lan-sync" / "trip" / "travel.sqlite"
            with sqlite3.connect(database) as db:
                row = db.execute("SELECT itinerary FROM plans WHERE version_id=?", (request["revision"],)).fetchone()
                plan = json.loads(row[0])
                plan["days"] = request["days"]
                db.execute("UPDATE plans SET itinerary=? WHERE version_id=?", (json.dumps(plan), request["revision"]))
            return {}
        if action == "grant-snapshot":
            card.locator('[data-action="sync-snapshot-grant"]').click()
            expect(card).to_contain_text("快照可读")
            return self.status()
        if action == "revoke":
            card.locator('[data-action="sync-revoke"]').click()
            expect(card).to_contain_text("已撤销")
            return self.status()
        if action == "status":
            return self.status()
        if action == "close":
            self.stop()
            return {}
        raise ValueError("Unknown manager action")


def main():
    if sys.platform != "win32":
        raise RuntimeError("Requires Windows Python")
    os.environ["TRAVELFLOW_SYNC_PYTHON"] = sys.executable
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel="msedge", headless=True)
        manager = ManagerPage(browser, Path(sys.argv[1]))
        try:
            for line in sys.stdin:
                request = json.loads(line)
                try:
                    response = dict(ok=True, **manager.run(request))
                except Exception as error:
                    # Browser diagnostics can include a credential-bearing console launch URL.
                    response = dict(ok=False, error=f"{request['action']}: {type(error).__name__}")
                    if manager.record and manager.page.locator("#error").count():
                        # Only the status and error labels; never print pairing material, request headers or the launch URL.
                        safe = " ".join(manager.page.locator(selector).text_content() or "" for selector in ("#sync-state", "#error", "#operation"))
                        safe = re.sub(r"(?i)(https?://\S+|[a-z0-9_=-]{30,})", "[redacted]", safe)
                        response["pageError"] = safe[:1600]
                print(json.dumps(response), flush=True)
                if request["action"] == "close" or not response["ok"]:
                    break
        finally:
            manager.stop()
            browser.close()


if __name__ == "__main__":
    main()
