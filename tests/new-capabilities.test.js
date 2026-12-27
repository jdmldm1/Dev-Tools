const test = require("node:test");
const assert = require("node:assert/strict");

const { lib } = require("./harness");
const {
  decodeUuidV7Token,
  decodeUlidToken,
  decodeCidrToken,
  decodeBase64Preview,
  decodeHexPreview,
  inspectHoverLine,
} = require("../src/hover-provider");
const { findK8sSecretDataEntries } = require("../src/k8s-secret-codelens");
const { PortForwardManager } = require("../src/port-forward-manager");

test("hover-provider decodes UUID v7, ULID, CIDR, Base64, and Hex", () => {
  const now = Date.UTC(2026, 5, 1, 12, 0, 0);

  // UUID v7 with embedded timestamp 0x01937c6e9b2a (~2024-11-30)
  const uuid7 = "01937c6e-9b2a-7000-8000-000000000001";
  const u7 = decodeUuidV7Token(uuid7, now);
  assert.ok(u7);
  assert.equal(u7.version, 7);
  assert.ok(u7.iso.startsWith("2024-11-30"));

  // ULID starting with 01J...
  const ulid = "01J00000000000000000000000";
  const ul = decodeUlidToken(ulid, now);
  assert.ok(ul);
  assert.equal(ul.unit, "ULID");

  // CIDR 10.42.0.0/16
  const cidr = decodeCidrToken("10.42.0.0/16");
  assert.ok(cidr);
  assert.equal(cidr.network, "10.42.0.0");
  assert.equal(cidr.broadcast, "10.42.255.255");
  assert.equal(cidr.firstUsable, "10.42.0.1");
  assert.equal(cidr.lastUsable, "10.42.255.254");
  assert.equal(cidr.usableHosts, 65534);

  // Base64 & Hex
  const b64 = decodeBase64Preview("aGVsbG8td29ybGQ=");
  assert.deepEqual(b64, { text: "hello-world", bytes: 11 });

  const hex = decodeHexPreview("0x68656c6c6f");
  assert.deepEqual(hex, { text: "hello", bytes: 5 });

  // inspectHoverLine integration
  const line = `subnet = "192.168.1.0/24"`;
  const hit = inspectHoverLine(line, 14, now);
  assert.equal(hit.kind, "cidr");
  assert.equal(hit.decoded.usableHosts, 254);
});

test("k8s-secret-codelens parses kind: Secret data entries across multi-doc YAML", () => {
  const yaml = [
    "apiVersion: v1",
    "kind: ConfigMap",
    "metadata:",
    "  name: cfg",
    "data:",
    "  foo: bar",
    "---",
    "apiVersion: v1",
    "kind: Secret",
    "metadata:",
    "  name: db-creds",
    "data:",
    "  username: YWRtaW4=",
    "  password: c3VwZXItc2VjcmV0",
    "type: Opaque",
  ].join("\n");

  const entries = findK8sSecretDataEntries(yaml);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].key, "username");
  assert.equal(entries[0].decoded.ok, true);
  assert.equal(entries[0].decoded.text, "admin");
  assert.equal(entries[1].key, "password");
  assert.equal(entries[1].decoded.text, "super-secret");
});

test("PortForwardManager initializes and disposes cleanly", () => {
  const pfm = new PortForwardManager();
  assert.deepEqual(pfm.listSessions(), []);
  assert.equal(pfm.stopPortForward("nonexistent"), false);
  pfm.dispose();
});

test("jsonschema validates payloads and generates samples", () => {
  const schema = {
    type: "object",
    required: ["id", "port"],
    additionalProperties: false,
    properties: {
      id: { type: "string", format: "uuid" },
      port: { type: "integer", minimum: 1, maximum: 65535 },
      tags: { type: "array", items: { type: "string" }, minItems: 1 },
    },
  };

  const sample = lib.generateFromJsonSchema(schema);
  assert.equal(lib.validateJsonSchema(schema, sample).ok, true);

  const bad = { id: "not-a-uuid", port: 99999, extra: true };
  const res = lib.validateJsonSchema(schema, bad);
  assert.equal(res.ok, false);
  assert.ok(res.errors.length >= 3);
});

test("jsonpath evaluates nested, recursive, slice, and filter queries", () => {
  const data = {
    store: {
      book: [
        { category: "reference", author: "Nigel Rees", price: 8.95 },
        { category: "fiction", author: "Evelyn Waugh", price: 12.99 },
        { category: "fiction", author: "Herman Melville", isbn: "123", price: 8.99 },
      ],
    },
  };

  assert.deepEqual(lib.evalJsonPath(data, "$..author").values, [
    "Nigel Rees",
    "Evelyn Waugh",
    "Herman Melville",
  ]);
  assert.deepEqual(lib.evalJsonPath(data, "$.store.book[?(@.price < 10)].author").values, [
    "Nigel Rees",
    "Herman Melville",
  ]);
  assert.deepEqual(lib.evalJsonPath(data, "$.store.book[-1].category").values, ["fiction"]);
  assert.deepEqual(lib.evalJsonPath(data, "$.store.book[0:2].author").values, [
    "Nigel Rees",
    "Evelyn Waugh",
  ]);
});

test("sqlfmt formats SQL and binds $1, ?, and :named parameters", () => {
  const raw = "select id, name from users where active = $1 and role = $2 order by id desc;";
  const formatted = lib.formatSql(raw);
  assert.match(formatted, /^SELECT id, name\nFROM users\nWHERE active = \$1\n  AND role = \$2\nORDER BY id DESC;/);

  const bound = lib.bindSqlParams(formatted, [true, "admin"]);
  assert.match(bound, /WHERE active = TRUE/);
  assert.match(bound, /AND role = 'admin'/);

  const named = lib.bindSqlParams("SELECT * FROM t WHERE id = :id AND tag = :tag", { id: 42, tag: "o'hare" });
  assert.equal(named, "SELECT * FROM t WHERE id = 42 AND tag = 'o''hare'");
});

test("x509 ASN.1 / PEM parser decodes certificate fields", () => {
  // Minimal valid DER TBSCertificate wrapped in Certificate SEQUENCE
  const derHex = (tag, bodyHex) => {
    const len = bodyHex.length / 2;
    const lenHex = len < 128 ? len.toString(16).padStart(2, "0") : "81" + len.toString(16).padStart(2, "0");
    return tag + lenHex + bodyHex;
  };
  const utf8Hex = s => Buffer.from(s, "utf8").toString("hex");
  const cnAttr = cn => derHex("31", derHex("30", derHex("06", "550403") + derHex("0c", utf8Hex(cn))));
  const nameSeq = cn => derHex("30", cnAttr(cn));
  const sha256RsaAlg = derHex("30", derHex("06", "2a864886f70d01010b") + "0500");
  const validity = derHex("30", derHex("17", utf8Hex("250101000000Z")) + derHex("17", utf8Hex("280101000000Z")));
  const spki = derHex("30", derHex("30", derHex("06", "2a864886f70d010101") + "0500") + derHex("03", "000102"));
  const tbs = derHex(
    "30",
    derHex("a0", derHex("02", "02")) +
    derHex("02", "01ab") +
    sha256RsaAlg +
    nameSeq("Test Root CA") +
    validity +
    nameSeq("example.local") +
    spki
  );
  const certDer = Buffer.from(derHex("30", tbs + sha256RsaAlg + derHex("03", "0000")), "hex");
  const pem = `-----BEGIN CERTIFICATE-----\n${certDer.toString("base64")}\n-----END CERTIFICATE-----`;

  const parsed = lib.parseX509Pem(pem);
  assert.equal(parsed.version, "v3");
  assert.equal(parsed.serial, "01:ab");
  assert.equal(parsed.issuer, "CN=Test Root CA");
  assert.equal(parsed.subject, "CN=example.local");
  assert.equal(parsed.signatureAlgorithm, "sha256WithRSAEncryption");
  assert.equal(parsed.publicKeyAlgorithm, "RSA");
});

test("schemaDiffMigrationReport generates Markdown checklist", () => {
  const diff = {
    messages: [
      { name: "TaskCommand", status: "changed", severity: "breaking", changes: [{ severity: "breaking", text: "removed field Foo" }] },
    ],
    types: [
      { name: "SystemStateEnum", status: "changed", severity: "breaking", changes: [{ severity: "breaking", text: "removed enum value OLD" }] },
    ],
  };
  const md = lib.schemaDiffMigrationReport(diff, { labelA: "2.5", labelB: "2.6" });
  assert.match(md, /# Migration Checklist: 2\.5 → 2\.6/);
  assert.match(md, /- \[ \] \*\*TaskCommand\*\* \(changed\)/);
  assert.match(md, /- \[ \] \*\*SystemStateEnum\*\* \(changed\)/);
});
