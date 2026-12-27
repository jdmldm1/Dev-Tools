const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const root = path.join(__dirname, "..");
const { DT, lib } = require("./harness");
const { UciSchemaLoader, rankSchemaZip } = require(path.join(root, "src/uci-schema-loader"));

const demoXsd = fs.readFileSync(path.join(root, "tests/fixtures/nats-demo.xsd"), "utf8");
const demoModel = lib.xsdModel([{ name: "nats-demo.xsd", text: demoXsd }]);

test("xsdToGo generates structs, typed enums, Validate() and XML/JSON helpers", () => {
  const firstMsg = [...demoModel.elements.keys()][0];
  assert.ok(firstMsg, "fixture has a root message");

  const { code, stats } = lib.xsdToGo(demoModel, [firstMsg], {
    packageName: "ucidemo",
    includeDeps: true,
    includeHelpers: true,
    includeEnums: true,
  });

  assert.ok(code.includes("package ucidemo"));
  assert.ok(code.includes(`type ${firstMsg} struct`));
  assert.ok(code.includes("XMLName xml.Name"));
  assert.ok(code.includes(`func Unmarshal${firstMsg}(data []byte)`));
  assert.ok(code.includes("func (m *") && code.includes("Validate() error"));
  assert.ok(stats.structs >= 1);

  const testCode = lib.xsdToGoTest(demoModel, [firstMsg], { packageName: "ucidemo" });
  assert.ok(testCode.includes(`func Test${firstMsg}RoundTrip(t *testing.T)`));
  assert.ok(testCode.includes("json.Marshal(msg)"));
});

test("xsdToGo supports flattened structs and time.Time dateTime option", () => {
  const firstMsg = [...demoModel.elements.keys()][0];
  const { code } = lib.xsdToGo(demoModel, [firstMsg], {
    packageName: "flat",
    embedBase: false,
    dateTimeType: "time.Time",
    optionalPointers: false,
  });
  assert.ok(code.includes("package flat"));
  assert.ok(code.includes(`type ${firstMsg} struct`));
});

test("UCI Traffic Simulator generates patrol, task lifecycle, entity tracks, faults, and Go fixtures", () => {
  const patrol = lib.uciSimGenerateBatch(null, { preset: "isr-patrol", count: 12, entities: 3, rateHz: 2 });
  assert.equal(patrol.length, 12);
  assert.ok(patrol.some(r => r.msgName === "SystemStatus"));
  assert.ok(patrol.some(r => r.msgName === "PositionReport"));
  assert.ok(patrol.some(r => r.text.includes("<Latitude>")));

  const lifecycle = lib.uciSimGenerateBatch(null, { preset: "task-lifecycle", count: 10, entities: 2 });
  const store = new lib.TrafficStore(null, { validate: false });
  store.addMany(lifecycle);
  store.process(50);
  const txs = store.transactions({ min: 2 });
  assert.ok(txs.length >= 2, "task-lifecycle correlates CommandID across TaskCommand and TaskCommandStatus");

  const chaos = lib.uciSimGenerateBatch(null, { preset: "fault-chaos", count: 20, faultPct: 100, rng: () => 0.1 });
  assert.ok(chaos.every(r => !!r.injectedFault), "100% fault rate injects faults into every message");

  const fixtureGo = lib.uciSimToGoFixture(patrol.slice(0, 3), "ucitest");
  assert.ok(fixtureGo.includes("package ucitest"));
  assert.ok(fixtureGo.includes("var SimulatedUCITraffic = []SimulatedUCIMessage{"));
});

test("UciSchemaLoader ranks schema zips and loads .xsd files from directory", async () => {
  assert.ok(
    rankSchemaZip("C:\\uci\\UCI Schema\\03_UCI-STD-002_Rev6_UCI_Schema_v2_6-CDRL.zip") >
    rankSchemaZip("C:\\uci\\Tools\\04_Prisma.zip")
  );
  const loader = new UciSchemaLoader();
  const res = await loader.loadFromPath(path.join(root, "tests/fixtures"));
  assert.ok(res.files.some(f => f.name === "nats-demo.xsd"));
});

test("UCI 2.6 schema at C:\\Users\\JandL\\code\\uci loads, generates compiling Go structs, and validates simulated traffic", async t => {
  const uciDir = "C:\\Users\\JandL\\code\\uci";
  if (!fs.existsSync(uciDir)) {
    t.skip("C:\\Users\\JandL\\code\\uci not present");
    return;
  }

  const loader = new UciSchemaLoader();
  const { files } = await loader.loadFromPath(uciDir);
  assert.ok(files.length >= 2, "extracted UCI 2.6 XSD files");

  const model = lib.xsdModel(files);
  assert.ok(model.elements.has("SystemStatus"));
  assert.ok(model.elements.has("PositionReport"));
  assert.ok(model.elements.has("TaskCommand"));
  assert.ok(model.elements.has("TaskCommandStatus"));

  // Verify simulated traffic validates cleanly against real UCI 2.6 schema
  const simPatrol = lib.uciSimGenerateBatch(model, { preset: "isr-patrol", count: 8, entities: 2, faultPct: 0 });
  for (const rec of simPatrol) {
    const v = lib.xsdValidate(model, rec.text, { maxErrors: 5 });
    assert.equal(v.ok, true, `Simulated ${rec.msgName} should validate cleanly: ${v.errors.map(e => e.message).join("; ")}`);
  }

  const simLifecycle = lib.uciSimGenerateBatch(model, { preset: "task-lifecycle", count: 5, entities: 1, faultPct: 0 });
  for (const rec of simLifecycle) {
    const v = lib.xsdValidate(model, rec.text, { maxErrors: 5 });
    assert.equal(v.ok, true, `Simulated ${rec.msgName} should validate cleanly: ${v.errors.map(e => e.message).join("; ")}`);
  }

  // Generate Go structs + round-trip tests and verify with `go test` if Go is installed
  let hasGo = false;
  try { execFileSync("go", ["version"], { stdio: "ignore" }); hasGo = true; } catch (_) {}
  if (hasGo) {
    const targets = ["SystemStatus", "PositionReport", "TaskCommand", "TaskCommandStatus"];
    const { code } = lib.xsdToGo(model, targets, { packageName: "uci26" });
    const testCode = lib.xsdToGoTest(model, targets, { packageName: "uci26" });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dt-uci26-go-"));
    try {
      fs.writeFileSync(path.join(tmp, "go.mod"), "module uci26\n\ngo 1.22\n", "utf8");
      fs.writeFileSync(path.join(tmp, "uci_types.go"), code, "utf8");
      fs.writeFileSync(path.join(tmp, "uci_types_test.go"), testCode, "utf8");
      execFileSync("go", ["test", "./..."], { cwd: tmp, encoding: "utf8" });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
});
