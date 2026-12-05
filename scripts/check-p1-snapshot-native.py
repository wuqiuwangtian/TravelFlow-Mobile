"""Run the read-only snapshot store against a built APK without installing it or touching app data."""
import argparse
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]


def compact(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def wrap(channel, obj):
    return compact({"canonical_profile": "p1-host-intent-c14n-1", "channel": channel, "intent": obj})


def cases():
    vectors = json.loads((ROOT / "vendor/contracts/expense-snapshot-candidate/normative-vectors.json").read_text())
    replies = [scenario["expected"]["response"] for scenario in vectors["scenarios"]]
    snap = replies[2]["snapshot"]
    item = snap["expenses"][1]
    trip = {k: snap[k] for k in ("dataset_id", "travel_id", "branch_id")}
    trip.update(current_revision_id="desk-before-snapshot", title=snap["travel_title"])
    cmd = json.loads((ROOT / "docs/internal/fixtures/p1-desktop-expense-create.json").read_text())["command"]
    cmd.update(expected_revision_id=trip["current_revision_id"], operation=item["origin"]["origin_operation"])
    cmd["target"] = dict(travel_id=trip["travel_id"], branch_id=trip["branch_id"], entity_id=item["id"])
    cmd["payload"].update({k: item[k] for k in ("title", "amount_cents", "notes", "category")})
    fixtures = dict(responses=replies, trip=trip, command=cmd, canonical=wrap("control", cmd))
    for key in ("wrongScope", "wrongSource", "wrongEntity", "wrongOperation", "stale"):
        reply = deepcopy(replies[2])
        body = reply["snapshot"]
        row = body["expenses"][1]
        body.update(revision_seq=4, revision_id="probe-next")
        if key == "wrongScope":
            body["branch_id"] = "wrong-branch"
        elif key == "wrongSource":
            row["origin"]["origin_operation"]["source_device_id"] = "other-source"
        elif key == "wrongEntity":
            row["id"] = "other-entity"
        elif key == "wrongOperation":
            row["origin"]["origin_operation"]["operation_id"] = "other-op"
        else:
            body["revision_seq"] = 2
        del body["snapshot_sha256"]
        body["snapshot_sha256"] = hashlib.sha256(wrap("snapshot", body).encode()).hexdigest()
        fixtures[key] = reply
    itinerary = ROOT / "vendor/contracts/itinerary-day-snapshot-candidate/normative-vectors.json"
    fixtures["itinerary"] = [s["expected"]["response"] for s in json.loads(itinerary.read_text())["scenarios"]]
    # Same revision as IS02, with independently valid wire digests. Only the
    # session title is unversioned. The branch title and array order are not.
    for case in ("renamed", "branchRenamed", "activitiesReordered"):
        reply = deepcopy(fixtures["itinerary"][1])
        body = reply["snapshot"]
        body["travel_title"] = "冬日北京"
        if case == "branchRenamed":
            body["branch_title"] += "改名"
        if case == "activitiesReordered":
            activities = next(day["activities"] for day in body["days"] if len(day["activities"]) >= 2)
            activities.reverse()
        del body["snapshot_sha256"]
        body["snapshot_sha256"] = hashlib.sha256(wrap("itinerary_snapshot", body).encode()).hexdigest()
        fixtures[case] = reply
    scope_dir = ROOT / "vendor/contracts/exchange-scope-candidate.2"
    scopes = [s["expected"]["response"] for s in json.loads((scope_dir / "normative-vectors.json").read_text())["scenarios"]
              if s["input"].get("route") == "GET /exchange/scope"]
    fixtures["scopes"] = scopes
    # Keep raw key order from each canonical vector, including the reordered grant.
    scope_raw = []
    for vector in json.loads((scope_dir / "canonical-digests.json").read_text())["cases"]:
        body = json.loads(vector["raw_json"])
        body["scope_sha256"] = vector["sha256"]
        scope_raw.append(json.dumps(dict(scopes[0], scope=body), ensure_ascii=False))
    fixtures["scopeRaw"] = scope_raw
    invalid = []
    for flag in scopes[0]["scope"]["permissions"]:
        reply = deepcopy(scopes[0])
        body = reply["scope"]
        body["permissions"][flag] = 1
        del body["scope_sha256"]
        body["scope_sha256"] = hashlib.sha256(wrap("exchange_scope", body).encode()).hexdigest()
        invalid.append(reply)
    fixtures["invalidScopeFlags"] = invalid
    # Digest-valid malformed versions must still fail closed.
    invalid_versions = []
    for version in (None, "", "gv-a1b2c3d4e5f6-01", "gv-A1b2c3d4e5f6-1", "gv-a1b2c3d4e5f6-" + "9" * 49):
        reply = deepcopy(scopes[0])
        body = reply["scope"]
        body["grant_version"] = version
        del body["scope_sha256"]
        body["scope_sha256"] = hashlib.sha256(wrap("exchange_scope", body).encode()).hexdigest()
        invalid_versions.append(reply)
    fixtures["invalidGrantVersions"] = invalid_versions
    return fixtures


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--project", type=Path, required=True, help="prepared project after :app:assembleDebug")
    args = parser.parse_args()
    sdk = Path(os.environ["ANDROID_HOME"])
    adb = [sdk / "platform-tools/adb", "-s", args.serial]
    settings = [subprocess.check_output([*adb, "shell", "getprop", key], text=True).strip() for key in
                ("ro.kernel.qemu", "ro.boot.qemu.avd_name", "ro.build.version.sdk")]
    if settings != ["1", "travelflow_p0_api35", "35"]:
        raise RuntimeError("Expected the isolated travelflow_p0_api35 AVD")
    app = args.project / "android/app/build"
    classes = app / "intermediates/javac/debug/compileDebugJavaWithJavac/classes"
    capacitor = next((args.project / "node_modules/.pnpm").glob(
        "@capacitor+android@*/node_modules/@capacitor/android/capacitor/build/intermediates/"
        "runtime_library_classes_jar/debug/bundleLibRuntimeToJarDebug/classes.jar"))
    android_jar = sdk / "platforms/android-36/android.jar"
    with tempfile.TemporaryDirectory() as host:
        tmp = Path(host)
        (tmp / "cases.json").write_text(compact(cases()))
        subprocess.run([Path(os.environ["JAVA_HOME"]) / "bin/javac", "--release", "8", "-cp",
                        os.pathsep.join(map(str, [android_jar, classes, capacitor])), "-d", tmp,
                        ROOT / "scripts/fixtures/SnapshotStoreCheck.java"], check=True)
        dex = tmp / "fixture.jar"
        subprocess.run([sdk / "build-tools/35.0.0/d8", "--min-api", "28", "--lib", android_jar, "--output", dex,
                        *tmp.rglob("*.class")], check=True)
        remote = "/data/local/tmp/travelflow-snapshot-" + uuid4().hex
        subprocess.run([*adb, "shell", "mkdir", remote], check=True)
        try:
            for f in [dex, tmp / "cases.json", app / "outputs/apk/debug/app-debug.apk"]:
                subprocess.run([*adb, "push", f, remote + "/"], check=True, stdout=subprocess.DEVNULL)
            subprocess.run([*adb, "shell", "chmod", "444", remote + "/fixture.jar", remote + "/app-debug.apk"], check=True)
            subprocess.run([*adb, "shell", f"CLASSPATH={remote}/fixture.jar:{remote}/app-debug.apk",
                            "app_process", "/system/bin", "org.travelflow.p1bridge.SnapshotStoreCheck", remote], check=True)
        finally:
            subprocess.run([*adb, "shell", "rm", "-rf", remote], check=True)


if __name__ == "__main__":
    main()
