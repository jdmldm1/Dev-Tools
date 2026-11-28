const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const root = path.join(__dirname, "..");
const { loadCatalog } = require(path.join(root, "src/catalog-loader"));
const editorCommands = require(path.join(root, "src/editor-commands"));
const { WebviewManager } = require(path.join(root, "src/webview-manager"));
const { NatsRelay } = require(path.join(root, "src/nats-relay"));
const { isValidClusterName } = require(path.join(root, "src/cluster-manager"));
const { ZarfManager, buildInitArgs, buildDestroyArgs, parseZarfStateSecret } = require(path.join(root, "src/zarf-manager"));
const { buildUpgradeArgs } = require(path.join(root, "src/helm-manager"));
const {
  WINDOWS_TOOLS,
  buildNatsDockerArgs,
  buildPortainerDockerArgs,
  buildPeriscopeHelmArgs,
} = require(path.join(root, "src/services-manager"));
const { FavoritesStore, GroupStateStore, SheetsTreeProvider, ToolsTreeProvider, FavoritesTreeProvider } = require(path.join(root, "src/tree-providers"));
const { DT } = require(path.join(root, "tests/harness"));

test("catalog loader loads all sheets and tools from catalog.js", () => {
  const catalog = loadCatalog(root);
  assert.ok(catalog.sheets.length >= 30, "expected at least 30 sheets");
  assert.ok(catalog.tools.length >= 30, "expected at least 30 tools");
  assert.ok(catalog.sheetMap.has("git"), "sheetMap has git");
  assert.ok(catalog.sheetMap.has("docker"), "sheetMap has docker");
  assert.ok(catalog.toolMap.has("json"), "toolMap has json");
  assert.ok(catalog.toolMap.has("xsd"), "toolMap has xsd");
  assert.ok(catalog.sheetsByGroup.size > 0, "sheetsByGroup populated");
  assert.ok(catalog.toolsByGroup.size > 0, "toolsByGroup populated");
});

test("editor commands casing conversions work", () => {
  const { camel, pascal, snake, kebab, constant, title } = editorCommands;
  const input = "user_account_id";
  assert.equal(camel(input), "userAccountId");
  assert.equal(pascal(input), "UserAccountId");
  assert.equal(snake("UserAccountId"), "user_account_id");
  assert.equal(kebab("UserAccountId"), "user-account-id");
  assert.equal(constant("userAccountId"), "USER_ACCOUNT_ID");
  assert.equal(title("hello-world"), "hello-World".toLowerCase().replace(/(^|[\s\-/(])(\p{L})/gu, (m, p, c) => p + c.toUpperCase()));
});

test("UUID v7 and ULID generators produce valid IDs", () => {
  const uuid7 = editorCommands.makeUuid7();
  assert.match(uuid7, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);

  const ulid = editorCommands.makeUlid();
  assert.equal(ulid.length, 26);
  assert.match(ulid, /^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{26}$/);
});

test("webview manager generates valid HTML with CSP and rewritten asset paths", () => {
  const catalog = loadCatalog(root);
  const mockWebview = {
    cspSource: "vscode-webview-test:",
    asWebviewUri: uri => ({ toString: () => "vscode-resource://" + uri.path }),
  };
  const mockContext = {
    extensionPath: root,
    extensionUri: { path: root },
  };
  const mockVscode = {
    Uri: {
      joinPath: (base, ...segments) => ({ path: path.posix.join(base.path.replace(/\\/g, "/"), ...segments) }),
    },
    ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
    window: {
      activeColorTheme: { kind: 2 },
      onDidChangeActiveColorTheme: () => ({ dispose: () => {} }),
    },
  };

  const wm = new WebviewManager(mockVscode, mockContext, catalog);

  const sheetHtml = wm.getHtmlForSheet(mockWebview, "git");
  assert.ok(sheetHtml.includes("Content-Security-Policy"), "sheet has CSP");
  assert.ok(sheetHtml.includes("vscode-resource://"), "sheet has rewritten assets");
  assert.ok(sheetHtml.includes("data-theme=\"dark\""), "sheet has dark theme");
  assert.ok(!sheetHtml.includes("../assets/"), "sheet has no raw ../assets/");

  const toolboxHtml = wm.getHtmlForToolbox(mockWebview, "json");
  assert.ok(toolboxHtml.includes("Content-Security-Policy"), "toolbox has CSP");
  assert.ok(toolboxHtml.includes("worker-src blob:"), "toolbox CSP allows blob workers");
  assert.ok(toolboxHtml.includes("vscode-resource://"), "toolbox has rewritten assets");
  assert.ok(toolboxHtml.includes("location.hash = \"#json\""), "toolbox sets requested initial tool");
  assert.ok(toolboxHtml.includes("e.stopPropagation()"), "toolbox stops propagation so VS Code outer click listener does not swallow hash links");
  assert.ok(toolboxHtml.includes("window.DT.navigate = navigateUrl"), "toolbox hooks DT.navigate");

  const overviewHtml = wm.getHtmlForOverview(mockWebview);
  assert.ok(overviewHtml.includes("Content-Security-Policy"), "overview has CSP");
  assert.ok(overviewHtml.includes("vscode-resource://"), "overview has rewritten assets");
  assert.ok(overviewHtml.includes("e.stopPropagation()"), "overview stops propagation on link clicks");
  assert.ok(toolboxHtml.includes("--vscode-editor-background"), "toolbox maps VS Code theme CSS vars");
  assert.ok(toolboxHtml.includes("ensureNatsRelay"), "toolbox wires lazy NATS relay startup");
  assert.ok(toolboxHtml.includes(".side,\n      .mobile-bar {\n        display: none !important;"), "toolbox hides duplicate sidebar in VS Code");
});

test("NatsRelay starts on localhost, serves /healthz, and bridges WebSocket to TCP", async () => {
  const net = require("net");
  const relay = new NatsRelay();

  // Start a tiny mock TCP server that sends a NATS-like INFO banner on connect
  const tcpServer = net.createServer(sock => {
    sock.write('INFO {"server_id":"test","version":"2.10.0"}\r\n');
    sock.on("data", data => sock.write(data)); // echo back
  });
  await new Promise(resolve => tcpServer.listen(0, "127.0.0.1", resolve));
  const tcpPort = tcpServer.address().port;

  try {
    const baseUrl = await relay.ensureStarted();
    assert.match(baseUrl, /^ws:\/\/127\.0\.0\.1:\d+\/nats-proxy$/);

    const httpUrl = baseUrl.replace(/^ws:/, "http:").replace(/\/nats-proxy$/, "/healthz");
    const res = await fetch(httpUrl);
    assert.equal(res.status, 200);
    assert.equal((await res.text()).trim(), "ok");

    // Verify WebSocket -> TCP bridge round-trip
    const ws = new WebSocket(`${baseUrl}?target=${encodeURIComponent(`127.0.0.1:${tcpPort}`)}`);
    ws.binaryType = "arraybuffer";
    const received = [];
    await new Promise((resolve, reject) => {
      ws.onerror = reject;
      ws.onmessage = ev => {
        received.push(Buffer.from(ev.data).toString("utf8"));
        if (received.length === 1) {
          ws.send("PING\r\n");
        } else if (received.length === 2) {
          resolve();
        }
      };
    });
    ws.close();
    assert.ok(received[0].startsWith("INFO "), "received TCP INFO over WebSocket");
    assert.equal(received[1], "PING\r\n", "echoed client data over TCP");
  } finally {
    relay.stop();
    tcpServer.close();
  }
});

test("Cluster Setup YAML generator, presets, and name validation work", () => {
  assert.equal(isValidClusterName("dev"), true);
  assert.equal(isValidClusterName("dev-cluster-1"), true);
  assert.equal(isValidClusterName("Bad_Name!"), false);
  assert.equal(DT.lib.kindValidName("my-k8s"), true);
  assert.equal(DT.lib.kindValidName("-bad"), false);

  const yaml = DT.lib.kindConfigToYaml(DT.lib.kindPresets.ingress);
  assert.ok(yaml.includes("kind: Cluster"));
  assert.ok(yaml.includes("apiVersion: kind.x-k8s.io/v1alpha4"));
  assert.ok(yaml.includes("name: dev-ingress"));
  assert.ok(yaml.includes("containerPort: 80"));
  assert.ok(yaml.includes("hostPort: 443"));
  assert.ok(yaml.includes('node-labels: "ingress-ready=true"'));

  const regYaml = DT.lib.kindConfigToYaml(DT.lib.kindPresets.registry);
  assert.ok(regYaml.includes("containerdConfigPatches:"));
  assert.ok(regYaml.includes('/etc/containerd/certs.d'));
});

test("Zarf CLI argument builders and zarf-state secret parser work", () => {
  assert.deepEqual(
    buildInitArgs({ components: ["git-server"], registryMode: "proxy", packageSource: "zarf-init.tar.zst" }),
    ["init", "--confirm", "--no-color", "zarf-init.tar.zst", "--components=git-server", "--registry-mode=proxy"]
  );
  assert.deepEqual(buildDestroyArgs({ removeComponents: true }), ["destroy", "--confirm", "--no-color", "--remove-components"]);
  assert.deepEqual(DT.lib.zarfBuildInitArgs({ components: ["git-server"] }), ["init", "--confirm", "--components=git-server"]);
  assert.deepEqual(DT.lib.zarfBuildDestroyArgs({ removeComponents: false }), ["destroy", "--confirm"]);

  const sampleState = Buffer.from(
    JSON.stringify({ distro: "kind", architecture: "amd64", registryInfo: { address: "127.0.0.1:31999" } }),
    "utf8"
  ).toString("base64");
  const parsed = parseZarfStateSecret(JSON.stringify({ data: { state: sampleState } }));
  assert.equal(parsed.initialized, true);
  assert.equal(parsed.distro, "kind");
  assert.equal(parsed.architecture, "amd64");
  assert.equal(parsed.registryUrl, "127.0.0.1:31999");

  const zm = new ZarfManager();
  assert.ok(zm.getInitCacheDir().endsWith(".zarf-cache"), "uses ~/.zarf-cache for init package");
  assert.equal(typeof zm.registryCatalog, "function");
  assert.equal(typeof zm.registryPrune, "function");
  assert.equal(typeof zm.registryCopy, "function");
});

test("Helm CLI argument builders produce expected upgrade/install flags", () => {
  assert.deepEqual(
    buildUpgradeArgs({
      release: "web",
      chart: "bitnami/nginx",
      namespace: "apps",
      createNamespace: true,
      version: "15.4.0",
      valuesFile: "/tmp/values.yaml",
      wait: true,
      atomic: true,
      dryRun: true,
      kubeContext: "kind-dev",
    }),
    [
      "upgrade", "--install", "web", "bitnami/nginx",
      "-n", "apps", "--create-namespace",
      "--version", "15.4.0", "-f", "/tmp/values.yaml",
      "--wait", "--atomic", "--dry-run", "--debug",
      "--kube-context", "kind-dev",
    ]
  );

  const cli = DT.lib.helmBuildCli({ release: "web", chart: "bitnami/nginx", namespace: "apps", wait: true });
  assert.equal(cli, "helm upgrade --install web bitnami/nginx -n apps --create-namespace -f values.yaml --wait");
});

test("tree providers and favorites store manage starred sheets and tools", async () => {
  const catalog = loadCatalog(root);
  const stateMap = new Map();
  const mockContext = {
    globalState: {
      get: k => stateMap.get(k),
      update: async (k, v) => stateMap.set(k, v),
    },
  };
  const mockVscode = {
    ThemeIcon: class { constructor(id) { this.id = id; } },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    EventEmitter: class { constructor() { this.event = () => {}; } fire() {} },
  };

  const favStore = new FavoritesStore(mockContext);
  assert.ok(favStore.list().length > 0, "has default favorites");

  await favStore.add("tool:jwt");
  assert.ok(favStore.has("tool:jwt"), "added tool:jwt to favorites");
  await favStore.remove("sheet:git");
  assert.ok(!favStore.has("sheet:git"), "removed sheet:git from favorites");

  const sheetsProvider = new SheetsTreeProvider(mockVscode, catalog, favStore);
  const categories = sheetsProvider.getChildren();
  assert.ok(categories.length >= 4, "has categories");
  assert.equal(categories[0].collapsibleState, mockVscode.TreeItemCollapsibleState.Collapsed, "sheet categories default to collapsed");
  const firstCatSheets = sheetsProvider.getChildren(categories[0]);
  assert.ok(firstCatSheets.length > 0, "category has sheet items");

  const toolsProvider = new ToolsTreeProvider(mockVscode, catalog, favStore);
  const toolCategories = toolsProvider.getChildren();
  assert.ok(toolCategories.length >= 4, "has tool categories");
  const firstToolCatItems = toolsProvider.getChildren(toolCategories[0]);
  assert.ok(firstToolCatItems.length > 0, "tool category has items");

  const favoritesProvider = new FavoritesTreeProvider(mockVscode, catalog, favStore);
  const favItems = favoritesProvider.getChildren();
  assert.ok(favItems.some(i => i.favKey === "tool:jwt"), "favorites view includes starred tool");
  assert.ok(!favItems.some(i => i.favKey === "sheet:git"), "favorites view excludes unstarred sheet");
});

test("ServicesManager builders and Other Services helpers produce expected args", () => {
  assert.deepEqual(
    buildNatsDockerArgs({ name: "nats", clientPort: 4222, httpPort: 8222, jetstream: true }),
    [
      "run", "-d", "--name", "nats", "--restart", "unless-stopped",
      "-p", "4222:4222", "-p", "8222:8222", "-p", "6222:6222",
      "nats:latest", "-m", "8222", "-js",
    ]
  );

  const portArgs = buildPortainerDockerArgs({ name: "portainer", httpsPort: 9443, httpPort: 9000, passwordFile: "/tmp/pass" });
  assert.ok(portArgs.includes("portainer/portainer-ce:latest"));
  assert.ok(portArgs.includes("--admin-password-file"));
  assert.ok(portArgs.includes("/tmp/portainer_admin_pass"));

  assert.deepEqual(
    buildPeriscopeHelmArgs({ namespace: "periscope", version: "0.3.7", serviceType: "NodePort", nodePort: 30080 }),
    [
      "upgrade", "--install", "periscope",
      "oci://ghcr.io/jdmldm1/charts/periscope",
      "--namespace", "periscope", "--create-namespace",
      "--version", "0.3.7",
      "--set", "service.type=NodePort",
      "--set", "service.nodePort=30080",
    ]
  );

  assert.deepEqual(
    WINDOWS_TOOLS.map(t => t.id),
    ["nats", "zarf", "kind", "helm", "k9s", "kubectl"]
  );

  assert.match(DT.lib.buildNatsDockerCmd({}), /nats:latest -m 8222 -js/);
  assert.match(DT.lib.buildPortainerDockerCmd({}), /phalanx-nomad/);
  assert.match(DT.lib.buildPeriscopeHelmCmd({}), /oci:\/\/ghcr\.io\/jdmldm1\/charts\/periscope/);
});

test("Environment Setup is first, UCI is second, and GroupStateStore persists sidebar state", async () => {
  const catalog = loadCatalog(root);
  const groupNames = Array.from(catalog.toolsByGroup.keys());
  assert.equal(groupNames[0], "Environment Setup");
  assert.equal(groupNames[1], "UCI");

  const stateMap = new Map();
  const mockContext = {
    globalState: {
      get: k => stateMap.get(k),
      update: async (k, v) => stateMap.set(k, v),
    },
  };
  const mockVscode = {
    ThemeIcon: class { constructor(id) { this.id = id; } },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    EventEmitter: class { constructor() { this.event = () => {}; } fire() {} },
  };

  const store = new GroupStateStore(mockContext);
  await store.setExpanded("tools:UCI", false);
  const firstSheetGroup = Array.from(catalog.sheetsByGroup.keys())[0];
  await store.setExpanded(`sheets:${firstSheetGroup}`, true);

  const store2 = new GroupStateStore(mockContext);
  const toolsProvider = new ToolsTreeProvider(mockVscode, catalog, null, store2);
  const toolCats = toolsProvider.getChildren();
  const envCat = toolCats.find(c => c.label === "Environment Setup");
  const uciCat = toolCats.find(c => c.label === "UCI");
  assert.equal(envCat.collapsibleState, mockVscode.TreeItemCollapsibleState.Expanded);
  assert.equal(uciCat.collapsibleState, mockVscode.TreeItemCollapsibleState.Collapsed);

  const sheetsProvider = new SheetsTreeProvider(mockVscode, catalog, null, store2);
  const sheetCats = sheetsProvider.getChildren();
  const firstSheetCat = sheetCats.find(c => c.label === firstSheetGroup);
  assert.equal(firstSheetCat.collapsibleState, mockVscode.TreeItemCollapsibleState.Expanded);
});
