"""Drive the pinned Windows management page in an isolated Edge profile for the Android test."""
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import time
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, str(Path.cwd()))
from desktop.console import close_console, console_request, open_console


class ManagerPage:
    def __init__(self, browser, folder):
        self.folder = folder
        self.page = browser.new_page()
        self.page.set_default_timeout(45000)
        self.record = None
        self.source_db = None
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
            for attempt in range(3):
                try:
                    close_console(self.folder)
                    break
                except RuntimeError as error:
                    if attempt == 2 or "同步服务停服尚未完成" not in str(error):
                        raise
                    time.sleep(1)
            self.record = None

    def start_service(self):
        self.page.locator("#sync-start").click()
        expect(self.page.locator("#sync-state")).to_contain_text("同步服务运行中", timeout=60000)
        return self.status()

    def stop_service(self):
        for attempt in range(3):
            self.page.locator("#sync-stop").click()
            try:
                expect(self.page.locator("#sync-state")).to_contain_text("同步服务已停止", timeout=35000)
                return
            except AssertionError:
                if attempt == 2 or "同步服务停服尚未完成" not in (self.page.locator("#error").text_content() or ""):
                    raise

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

    def travel_page(self, request):
        page = self.page
        database = self.source_db or self.folder / "lan-sync" / "trip" / "travel.sqlite"
        expect(page.locator("#sync-db")).to_have_text(str(database))
        if self.source_db:
            expect(page.locator("#profile")).to_have_value("application")
        else:
            page.locator("#sync-use-trip-db").click()
            expect(page.locator("#preview-db")).to_have_text(str(database))
            expect(page.locator("#profile")).to_have_value("application-qa")
            expect(page.locator("#preview-ready")).to_have_text("已准备就绪")
            page.locator("#confirm").check()
            page.locator("#start").click()
        trip = None
        try:
            expect(page.locator("#runtime-state")).to_have_text("旅行助手运行正常", timeout=120000)
            expect(page.locator("#actual-db")).to_have_text(str(database))
            link = page.locator("#sync-open-trip")
            expect(link).to_contain_text("杭州两日游 / 西溪备选")
            with page.expect_popup() as popup:
                link.click()
            trip = popup.value
            trip.wait_for_url("**/chat/*")
            location = urlsplit(trip.url)
            assert location.path == "/chat/" + request["travel"]
            assert parse_qs(location.query) == {"branch": [request["branch"]]}
            trip.get_by_text("消费明细、图片凭证与退款报销", exact=True).click()
            ledger = trip.get_by_role("region", name="旅行记账", exact=True)
            count = request.get("count", 2)
            details = ledger.get_by_text(f"消费明细（{count} 笔）", exact=True)
            total = ledger.locator(".trip-ledger-summary [aria-live=polite]")
            if request["action"] == "travel-page-add":
                ledger.get_by_role("button", name="记一笔", exact=True).click()
                form = ledger.get_by_role("form", name="新增消费")
                form.get_by_label("消费内容").fill(request["title"])
                form.get_by_label("实际金额（元，全团）").fill(request["amount"])
                form.get_by_role("button", name="保存消费").click()
                expect(form).to_have_count(0)
                expect(total).to_have_text(request["afterTotal"])
                return {"summary": total.inner_text()}
            details.click()
            row = ledger.get_by_role("list", name="消费明细").get_by_role("listitem").filter(
                has=trip.get_by_text(request["title"], exact=True))
            if request["action"] == "travel-page-edit":
                expect(row.get_by_text("¥" + request["before"], exact=True)).to_be_visible()
                expect(total).to_have_text(request.get("beforeTotal", "¥59.23"))
                row.get_by_role("button", name="更正" + request["title"], exact=True).click()
                form = row.get_by_role("form", name="更正消费")
                amount = form.get_by_label("实际金额（元，全团）")
                expect(amount).to_have_value(request["before"])
                amount.fill(request["amount"])
                form.get_by_role("button", name="保存更正").click()
                expect(form).to_have_count(0)
            expect(row.get_by_text("¥" + request["amount"], exact=True)).to_be_visible()
            expect(total).to_have_text(request.get("afterTotal", "¥63.50"))
            return dict(travel=request["travel"], branch=request["branch"], title=request["title"],
                        amount=row.get_by_text("¥" + request["amount"], exact=True).inner_text(),
                        summary=total.inner_text(), expenseCount=ledger.get_by_role("listitem").count())
        finally:
            if trip:
                trip.close()
            if not self.source_db and page.locator("#stop").is_enabled():
                page.locator("#stop").click()
                expect(page.locator("#runtime-state")).to_have_text("尚未启动或已停止", timeout=90000)

    def travel_page_receipts(self, request):
        database = self.source_db or self.folder / "lan-sync" / "trip" / "travel.sqlite"
        key = (request["travel"], request["branch"], request["entity"], request["operation"])
        with sqlite3.connect(database.as_uri() + "?mode=ro", uri=True) as db:
            db.row_factory = sqlite3.Row
            db.execute("BEGIN")
            count = db.execute("SELECT COUNT(*) FROM exchange_operation_receipts WHERE session_id=? "
                               "AND branch_id=? AND entity_id=? AND operation_id=?", key).fetchone()[0]
            patches = db.execute("SELECT operation_id, delivery_state, confirmed_mobile_revision_id "
                                 "FROM exchange_outbound_operations WHERE session_id=? AND branch_id=? "
                                 "AND entity_id=? AND origin_operation_id=? ORDER BY operation_id", key).fetchall()
            pending = db.execute("SELECT COUNT(*) FROM exchange_outbound_operations "
                                 "WHERE delivery_state != 'confirmed'").fetchone()[0]
        return dict(createReceipts=count, patches=[dict(row) for row in patches], pending=pending)

    def open_source_app(self, reopen=False):
        page = self.page
        fields = {"profile": "application", "env-file": str(self.source_db.with_suffix(".env")),
                  "database": str(self.source_db)}
        if reopen:
            for key, value in fields.items():
                expect(page.locator("#" + key)).to_have_value(value)
        else:
            page.locator("#profile").select_option(fields["profile"])
            page.locator("#env-file").fill(fields["env-file"])
            page.locator("#database").fill(fields["database"])
        page.locator("#inspect").click()
        expect(page.locator("#preview-db")).to_have_text(fields["database"])
        expect(page.locator("#preview-env")).to_have_text(fields["env-file"])
        expect(page.locator("#preview-ready")).to_have_text("已准备就绪")
        page.locator("#confirm").check()
        page.locator("#start").click()
        expect(page.locator("#runtime-state")).to_have_text("旅行助手运行正常", timeout=120000)
        expect(page.locator("#actual-db")).to_have_text(fields["database"])
        expect(page.locator("#sync-runtime-db")).to_have_text(fields["database"])

    def start_source(self, request):
        from desktop.backup import verify_backup
        from p1_source_fixture import seed, audit

        self.open()
        self.source_db = self.folder / "fictional-source" / "normal.sqlite"
        fixture = seed(self.source_db)
        with self.source_db.with_suffix(".env").open("x", encoding="utf-8") as stream:
            # Offline fixture values allow the app to construct its graph for version updates.
            stream.write("LLM_API_KEY=offline-fixture\nLLM_BASE_URL=http://127.0.0.1:1/v1\n"
                         "SEARCH_PROVIDER=searxng\nSEARXNG_BASE_URL=http://127.0.0.1:1\nAMAP_API_KEY=\n")
        self.open_source_app()
        page = self.page
        expect(page.locator("#sync-runtime-db-status")).to_contain_text("未启用同步")
        second = fixture["second"]
        page.locator("#sync-enable-trip-select").select_option(second["travel_id"])
        page.locator("#sync-enable-branch-select").select_option(second["fork_branch_id"])
        backup_dir = self.source_db.parent / "before-sync"
        page.locator("#sync-enable-backup-dir").fill(str(backup_dir))
        page.locator("#sync-preview-source").click()
        expect(page.locator("#sync-prev-db")).to_have_text(str(self.source_db))
        expect(page.locator("#sync-prev-target")).to_contain_text("杭州两日游 / 西溪备选")
        expect(page.locator("#sync-prev-target")).to_contain_text(second["fork_branch_id"])
        expect(page.locator("#sync-prev-backup")).to_contain_text(str(backup_dir))
        expect(page.locator("#sync-prev-status")).to_contain_text("未启用同步")
        page.locator("#sync-enable-confirm").check()
        page.locator("#sync-enable-submit").click()
        expect(page.locator("#sync-source-mode")).to_have_text("旅行助手原库（已显式启用同步）", timeout=60000)
        expect(page.locator("#sync-backup-path")).to_contain_text(str(backup_dir))
        backup = verify_backup(backup_dir)
        expect(page.locator("#sync-backup-path")).to_contain_text(backup["sha256"][:12])
        page.locator("#sync-bind-host").fill(request["bind"])
        page.locator("#sync-port").fill(str(request.get("port", 0)))
        status = self.start_service()
        branches = audit(self.source_db)["branches"]
        return dict(**status, second=second, first=branches["first"], main=branches["main"],
                    backup={"sha256": backup["sha256"], "size": backup["size"]})

    def restart_source(self):
        old = self.status()
        self.stop()
        self.open()
        assert self.pid != old["pid"]
        self.open_source_app(reopen=True)
        expect(self.page.locator("#sync-source-mode")).to_contain_text("旅行助手原库")
        expect(self.page.locator("#sync-db")).to_have_text(str(self.source_db))
        current = self.start_service()
        assert all(current[k] == old[k] for k in ("host", "port", "pin", "head"))
        return current

    def switch_isolated(self):
        page = self.page
        page.locator("#sync-stop").click()
        expect(page.locator("#sync-state")).to_contain_text("同步服务已停止")
        page.locator("#sync-switch-isolated").click()
        expect(page.locator("#sync-source-mode")).to_have_text("隔离测试旅行（北京三日游）")
        status = self.start_service()
        expect(page.locator("#sync-db")).to_have_text(str(self.folder / "lan-sync" / "trip" / "travel.sqlite"))
        expect(page.locator("#actual-db")).to_have_text(str(self.source_db))
        return status

    def source_audit(self):
        from p1_source_fixture import audit

        def summary(db):
            rows = audit(db)
            digest = hashlib.sha256(json.dumps(rows, sort_keys=True, ensure_ascii=False,
                                               separators=(",", ":")).encode("utf-8")).hexdigest()
            return dict(sha256=digest, branches=rows["branches"],
                        receipts=len(rows["receipts"]), outbound=len(rows["outbound"]))

        isolated = self.folder / "lan-sync" / "trip" / "travel.sqlite"
        return dict(source=summary(self.source_db), isolated=summary(isolated) if isolated.is_file() else None)

    def run(self, request):
        action = request["action"]
        page = self.page
        if action == "start-source":
            return self.start_source(request)
        if action == "restart-source":
            return self.restart_source()
        if action == "candidate-restart-lan":
            previous = self.status()
            self.stop_service()
            current = self.start_service()
            assert all(current[k] == previous[k] for k in ("host", "port", "pin", "head"))
            return current
        if action == "switch-isolated":
            return self.switch_isolated()
        if action == "source-audit":
            return self.source_audit()
        if action == "candidate-source-read":
            from p1_source_fixture import audit
            data = audit(self.source_db)
            receipts = [{k: row[k] for k in ("operation_id", "entity_id", "intent_sha256", "result_version_id",
                        "merge_mode", "base_revision_id", "applied_onto_revision_id")} for row in data["receipts"]]
            outbound = [
                dict({k: row[k] for k in ("operation_id", "delivery_state", "expected_revision_id",
                     "source_revision_id", "confirmed_mobile_revision_id", "intent_sha256")},
                     rawSha256=hashlib.sha256(row["raw_command_json"].encode("utf-8")).hexdigest())
                for row in data["outbound"]
            ]
            return dict(branches=data["branches"], receipts=receipts, outbound=outbound)
        if action == "start":
            self.open()
            page.locator("#sync-bind-host").fill(request["bind"])
            page.locator("#sync-port").fill(str(request.get("port", 0)))
            return self.start_service()
        if action in ("travel-page-read", "travel-page-edit", "travel-page-add"):
            return self.travel_page(request)
        if action == "travel-page-receipts":
            return self.travel_page_receipts(request)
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
            expect(page.locator("#sync-trip")).to_contain_text("旅行 " + request["travel"] + " · 分支 " + request["branch"])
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
