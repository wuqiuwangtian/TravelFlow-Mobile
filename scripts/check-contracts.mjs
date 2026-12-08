import { fingerprintReadOnlyFixture } from "../prototypes/p1-canonical/intent.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bundle = path.join(root, "vendor/contracts/ledger-v1");
const manifest = JSON.parse(readFileSync(path.join(bundle, "manifest.json"), "utf8"));
assert.equal(manifest.contract_id, "travelflow.ledger-projection");
assert.equal(manifest.contract_version, "0.1.0");
assert.equal(manifest.status, "experimental");
assert.deepEqual(Object.keys(manifest.files).sort(), ["SPEC.md", "ledger-vectors.json"]);
for (const [name, expected] of Object.entries(manifest.files)) {
  const actual = createHash("sha256").update(readFileSync(path.join(bundle, name))).digest("hex");
  assert.equal(actual, expected, `Contract drift: ${name}; publish a new version instead of overwriting`);
}
const corpus = JSON.parse(readFileSync(path.join(bundle, "ledger-vectors.json"), "utf8"));
assert.equal(corpus.schema_version, manifest.fixture_schema_version);
assert.equal(corpus.cases.length, 14);
console.log("Ledger contract 0.1.0 manifest and fixture checks passed.");

const sha256 = data => createHash("sha256").update(data).digest("hex");
const origin = JSON.parse(readFileSync(path.join(root, "vendor/contracts/ORIGIN.json"), "utf8"));
assert.equal(origin.repository, "https://github.com/wuqiuwangtian/TravelFlow-AI");
assert.match(origin.commit, /^[a-f0-9]{40}$/);
assert.equal(origin.path, "contracts/ledger-v1");
assert.equal(sha256(readFileSync(path.join(bundle, "manifest.json"))), origin.manifest_sha256);
const design = JSON.parse(readFileSync(path.join(root, "vendor/design/ORIGIN.json"), "utf8"));
assert.match(design.commit, /^[a-f0-9]{40}$/);
assert.deepEqual(Object.keys(design.files).sort(), ["components.css", "tokens.css"]);
for (const [name, expected] of Object.entries(design.files)) {
  assert.equal(sha256(readFileSync(path.join(root, "vendor/design", name))), expected, `Design snapshot drift: ${name}`);
}
console.log("Pinned contract provenance and shared design snapshot checks passed.");

// Frozen desktop release d916697828ad3d2f0e87a3a231b996c7873d421b;
// the candidate was independently reviewed by mobile at 8ba3365.
function verifyExpenseSnapshot(directory, manifestDigest) {
  const read = name => readFileSync(path.join(root, "vendor/contracts", directory, name));
  const bytes = read("manifest.json");
  assert.equal(sha256(bytes), manifestDigest, directory);
  const manifest = JSON.parse(bytes);
  const entries = readdirSync(path.join(root, "vendor/contracts", directory), { withFileTypes: true });
  assert.ok(entries.every(entry => entry.isFile()), directory);
  assert.deepEqual(entries.map(entry => entry.name).sort(), ["manifest.json", ...Object.keys(manifest.files)].sort());
  for (const [name, digest] of Object.entries(manifest.files)) assert.equal(sha256(read(name)), digest, name);
  return { manifest, json: name => JSON.parse(read(name)) };
}

const candidate = verifyExpenseSnapshot("expense-create-candidate", "99722538b7c006cc7caaa31612f83d0d831b925bd21296dc5737a0448c1b8642");
const frozen = verifyExpenseSnapshot("expense-create-v0.1.0", "759145bea1b98f086af4c70938ae33932b6cc0ba0527e12dc62faaf90733b8b1");
assert.deepEqual(Object.keys(frozen.manifest.files).sort(), Object.keys(candidate.manifest.files).sort());
for (const name of Object.keys(frozen.manifest.files).filter(name => name.endsWith(".json"))) {
  const expected = candidate.json(name);
  expected.contract_id = "travelflow.expense-create";
  expected.contract_version = "0.1.0";
  expected.status = "frozen";
  if (Object.hasOwn(expected, "shared_contract_version")) expected.shared_contract_version = "0.1.0";
  if (name === "desktop-assertions.json") expected.desktop_baseline_commit = "d7cd845";
  if (name === "result-mapping.json") {
    expected.evidence_commits.source_candidate_commit = "94ec1fb";
    expected.evidence_commits.mobile_candidate_2_receipt = "8ba3365";
  }
  assert.deepEqual(frozen.json(name), expected, name);
}
console.log("Frozen expense-create 0.1.0 snapshot and candidate equivalence checks passed.");

// Reverse-delivery review package at desktop ebf1c2fcdd90a48ee2da90ed75d8af85fc3ad7eb.
verifyExpenseSnapshot("expense-patch-candidate", "26634e1ebe54b44803361af707eee6d68fca7420f8eb89f1bdba967cf6795cdc");
// Second candidate at desktop cfc7a1cfafc02119aaa15242da9dd48458d059aa.
verifyExpenseSnapshot("expense-patch-candidate.2", "99168dc8137e38e7c654b7571f833ad5df7627a1ef14312e46ee68f7a2c319e0");

// Independently pinned at desktop bd3749e2f4a4ddcca867d6631a086afd74f40d73.
verifyExpenseSnapshot("expense-snapshot-candidate", "f2a7925ed6fa71af220797f559714454f90311cdb33c64d22cb1d49f492deb4e");

// Day itinerary candidate at desktop b25f00ebf3fa868ba59ebf210d04f8731521fe1c.
function verifyReadOnlyCandidate(directory, digest, channel) {
  const candidate = verifyExpenseSnapshot(directory, digest);
  const examples = candidate.json("canonical-digests.json").cases;
  for (const example of examples) {
    assert.equal(example.channel, channel);
    const actual = fingerprintReadOnlyFixture(Buffer.from(example.raw_json), channel);
    for (const key of ["canonical_json", "canonical_utf8_hex", "sha256"]) assert.equal(actual[key], example[key], example.id);
  }
  console.log(`Verified ${directory} manifest and ${examples.length} canonical digests.`);
}
verifyReadOnlyCandidate("itinerary-day-snapshot-candidate", "66c4aa5e95493d96453411de0ae25812027371a55fdb4c6990269e69f1eb3c59", "itinerary_snapshot");
// Desktop ef4fddbcca1d6fc6aee6c4e1449c6a265238aeb4.
verifyReadOnlyCandidate("exchange-scope-candidate", "c75de7d848dfa217ea66806fda2f2f5074e7fc419b59d32493311aecb1b119e2", "exchange_scope");
// Desktop d6bd4afc43cde2e77bb61d256ef83bdc4b65424b.
verifyReadOnlyCandidate("exchange-scope-candidate.2", "60a15d2d1014a57de72832bc1334c3e01d507b5e73f3197f3ff447458debb32d", "exchange_scope");

// Desktop 0e68f27923fd4b522f1c96d49b06f3d7a8681eb8.
verifyExpenseSnapshot("expense-create-v0.2.0-candidate.1", "5a77d31742264ce3450c0a47839c504b685dbe9bc69dfed069e6440e2d88981e");
// Desktop be650a4b65cd125fcfbf0be943ff3172c81204a0.
verifyExpenseSnapshot("expense-create-v0.2.0-candidate.2", "c78a0f2d9ffe3928c47ba32379761fffdc71939571d7f9daeec707cf8dd6e019");
