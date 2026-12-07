"""Seed and inspect fictional ledgers from the pinned Windows desktop runtime (cwd)."""
import asyncio
from contextlib import closing
import gzip
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess
import sys


def _fixture_dir():
    return Path.cwd() / "desktop" / "tests" / "fixtures" / "d1"


def seed(path):
    """Create a new, unenabled ordinary travel database, exclusively."""
    from desktop.application import python_path

    # The manager's browser driver runs Playwright's event loop. Seed with the
    # desktop's backend interpreter, which owns both dependencies and asyncio.
    output = subprocess.check_output([str(python_path()), "-X", "utf8", str(Path(__file__).resolve()),
                                      str(Path(path).resolve())], encoding="utf-8")
    return json.loads(output)


def audit(path):
    """Read one consistent snapshot, including full durable receipts and outbound rows."""
    expected = json.loads((_fixture_dir() / "expected.json").read_bytes())
    # Stable targets in the pinned second fictional trip and the D1 fixture.
    targets = dict(fork=("7e4a9c2b10f5", "d9f1b3c5e812"),
                   main=("7e4a9c2b10f5", "c2d8e1a4b709"),
                   first=(expected["session"], expected["main_branch"]))
    with closing(sqlite3.connect(Path(path).resolve().as_uri() + "?mode=ro", uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute("BEGIN")
        branches = {}
        for label, (travel, branch) in targets.items():
            row = db.execute(
                "SELECT v.id, p.itinerary, (SELECT COUNT(*) FROM versions WHERE branch_id=b.id) AS n "
                "FROM branches b JOIN versions v ON v.branch_id=b.id JOIN plans p ON p.version_id=v.id "
                "WHERE b.session_id=? AND b.id=? ORDER BY v.seq DESC LIMIT 1", (travel, branch)
            ).fetchone()
            if row is None:
                branches[label] = None
                continue
            expenses = json.loads(row["itinerary"])["expenses"]
            branches[label] = dict(travel=travel, branch=branch, head=row["id"], versionCount=row["n"],
                                   expenseCount=len(expenses), paidCents=sum(e["amount_cents"] for e in expenses))
        receipts = db.execute("SELECT * FROM exchange_operation_receipts ORDER BY dataset_id, source_device_id, operation_id")
        outbound = db.execute("SELECT * FROM exchange_outbound_operations ORDER BY dataset_id, source_device_id, operation_id")
        return dict(branches=branches, receipts=list(map(dict, receipts)), outbound=list(map(dict, outbound)))


async def _create_database(path):
    sys.path.insert(0, str(Path.cwd()))
    from backend.scripts.exchange_trip_handoff import _seed_second_fictional_trip_conn, create_connection

    from desktop.sync_database import inspect_sync_database

    fixture = _fixture_dir()
    expected = json.loads((fixture / "expected.json").read_bytes())
    raw = gzip.decompress((fixture / "fictional-trip.sqlite.gz").read_bytes())
    if hashlib.sha256(raw).hexdigest() != expected["database_sha256"]:
        raise ValueError("Unexpected D1 fixture checksum")
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("xb") as target:
        target.write(raw)

    db = await create_connection(path)
    try:
        second = await _seed_second_fictional_trip_conn(db)
        await db.commit()
    finally:
        await db.close()
    assert inspect_sync_database(path)["status"] == "unenabled"
    return dict(second=second, first=dict(travel=expected["session"], branch=expected["main_branch"]),
                main=dict(travel=second["travel_id"], branch=second["main_branch_id"]))


if __name__ == "__main__":
    print(json.dumps(asyncio.run(_create_database(Path(sys.argv[1])))))
