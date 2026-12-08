import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fingerprintIntent } from "../prototypes/p1-canonical/intent.mjs";
import {
  buildOfflineExpenseCreateIntent, buildOfflineReceiptLookupIntent,
  canonicalizeControlDocument, canonicalizeQueryDocument,
} from "../prototypes/p1-bridge-receipt/web/bridge-command.ts";

const bundle = new URL("../vendor/contracts/expense-create-v0.2.0-candidate.1/", import.meta.url);
const load = name => JSON.parse(readFileSync(new URL(name, bundle), "utf8"));
const candidate2 = new URL("../vendor/contracts/expense-create-v0.2.0-candidate.2/", import.meta.url);
const corpus = JSON.parse(readFileSync(new URL("canonical-digests.json", candidate2)));
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

function webFingerprint(raw, channel) {
  const intent = JSON.parse(raw.toString("utf8"));
  const encode = channel === "control" ? canonicalizeControlDocument : canonicalizeQueryDocument;
  const canonical_json = encode(intent);
  const bytes = Buffer.from(canonical_json, "utf8");
  return { canonical_json, canonical_utf8_hex: bytes.toString("hex"), sha256: sha256(bytes) };
}

function checkCorpus(corpus) {
  assert.equal(corpus.cases.length, 10);
  const actualDigests = new Map();
  for (const sample of corpus.cases) {
    const raw = Buffer.from(sample.raw_json, "utf8");
    const host = fingerprintIntent(raw, sample.channel);
    const web = webFingerprint(raw, sample.channel);
    for (const field of ["canonical_json", "canonical_utf8_hex", "sha256"]) {
      assert.equal(host[field], sample[field], `host ${sample.id} ${field}`);
      assert.equal(web[field], sample[field], `web ${sample.id} ${field}`);
    }
    actualDigests.set(sample.id, host.sha256);
    console.log(sample.id, sample.channel, Buffer.byteLength(web.canonical_json), host.sha256);
  }
  for (const { relation, ids } of corpus.relations) {
    const digests = ids.map(id => {
      assert.ok(actualDigests.has(id), id);
      return actualDigests.get(id);
    });
    assert.equal(new Set(digests).size, relation === "same" ? 1 : ids.length, ids.join(", "));
  }
}

checkCorpus(load("canonical-digests.json"));
checkCorpus(corpus);

const scenario = load("normative-vectors.json").scenarios.find(s => s.id.startsWith("V15_"));
for (const step of scenario.steps.filter(s => s.padding_spaces)) {
  const channel = step.action === "create" ? "control" : "receipt-query";
  const compact = Buffer.from(JSON.stringify(step.input), "utf8");
  const padded = Buffer.concat([Buffer.alloc(step.padding_spaces, 0x20), compact]);
  const host = fingerprintIntent(compact, channel);
  assert.ok(padded.byteLength > 65536);
  assert.deepEqual(webFingerprint(padded, channel), webFingerprint(compact, channel));
  assert.equal(webFingerprint(padded, channel).sha256, host.sha256);
  assert.throws(() => fingerprintIntent(padded, channel), { code: "resource_bytes" });
  console.log("V15", channel, padded.byteLength, `compact SHA-256 ${host.sha256}`, "host padded: resource_bytes");
}
const overlong = scenario.steps.find(s => s.expected.error_code === "identity");
assert.throws(() => fingerprintIntent(Buffer.from(JSON.stringify(overlong.input))), { code: "identity" });

const longCreate = JSON.parse(corpus.cases.find(s => s.id === "C07_create_129char_revision_id").raw_json);
const longQuery = JSON.parse(corpus.cases.find(s => s.id === "C09_receipt_lookup_256char_op").raw_json);
const common = op => ({ datasetId: op.dataset_id, sourceDeviceId: op.source_device_id, operationId: op.operation_id });
const createParams = {
  ...common(longCreate.operation), travelId: longCreate.target.travel_id, branchId: longCreate.target.branch_id,
  entityId: longCreate.target.entity_id, expectedRevisionId: longCreate.expected_revision_id,
  title: longCreate.payload.title, notes: longCreate.payload.notes,
  amountCents: longCreate.payload.amount_cents, category: longCreate.payload.category,
};
assert.deepEqual(buildOfflineExpenseCreateIntent(createParams), longCreate);
assert.deepEqual(buildOfflineReceiptLookupIntent(common(longQuery.operation)), longQuery);
const unicodeMax = "𠀀".repeat(256);
assert.equal(buildOfflineReceiptLookupIntent({ ...common(longQuery.operation), operationId: unicodeMax }).operation.operation_id, unicodeMax);
assert.throws(() => buildOfflineReceiptLookupIntent({ ...common(longQuery.operation), operationId: unicodeMax + "a" }), /Invalid operationId/);
console.log("Candidate.2 builders accept the long identifiers, including 256 scalars / 1024 bytes.");
