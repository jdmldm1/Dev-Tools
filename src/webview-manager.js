const fs = require("fs");
const os = require("os");
const path = require("path");
const { NatsRelay } = require("./nats-relay");
const { ClusterManager, isValidClusterName } = require("./cluster-manager");
const { ZarfManager } = require("./zarf-manager");
const { HelmManager } = require("./helm-manager");
const { ServicesManager } = require("./services-manager");
const { UciSchemaLoader } = require("./uci-schema-loader");

function sanitizeToolId(id) {
  const s = typeof id === "string" ? id.trim() : "";
  return /^[a-z0-9_-]+$/i.test(s) ? s : "";
}

function isSafeCliToken(val) {
  return /^[a-zA-Z0-9._:/@=-]+$/.test(String(val || "").trim());
}

class WebviewManager {
  constructor(vscode, context, catalog, options = {}) {
    this.vscode = vscode;
    this.context = context;
    this.catalog = catalog;
    this.options = options || {};
    this.sheetPanels = new Map();
    this.toolPanels = new Map();
    this.toolboxPanel = null;
    this.overviewPanel = null;
    this.tempFiles = new Set();
    this.natsRelay = new NatsRelay();
    this.clusterManager = new ClusterManager();
    this.zarfManager = new ZarfManager();
    this.helmManager = new HelmManager();
    this.servicesManager = new ServicesManager();
    this.uciSchemaLoader = new UciSchemaLoader();

    // Listen to theme changes in VS Code and notify webviews
    this.themeDisposable = this.vscode.window.onDidChangeActiveColorTheme(theme => {
      const isLight =
        theme.kind === this.vscode.ColorThemeKind.Light ||
        theme.kind === this.vscode.ColorThemeKind.HighContrastLight;
      const themeName = isLight ? "light" : "dark";
      this.broadcastMessage({ command: "setTheme", theme: themeName });
    });
  }

  dispose() {
    this.natsRelay.stop();
    if (this.themeDisposable && typeof this.themeDisposable.dispose === "function") {
      this.themeDisposable.dispose();
      this.themeDisposable = null;
    }
    for (const f of this.tempFiles) {
      try { fs.unlinkSync(f); } catch (_) {}
    }
    this.tempFiles.clear();
  }

  getConfig(key, fallback) {
    if (this.vscode.workspace && typeof this.vscode.workspace.getConfiguration === "function") {
      return this.vscode.workspace.getConfiguration("dev-tools").get(key, fallback);
    }
    return fallback;
  }

  resolveViewColumn(explicitColumn) {
    if (explicitColumn) return explicitColumn;
    const pref = this.getConfig("defaultViewColumn", "active");
    if (pref === "beside" && this.vscode.ViewColumn && this.vscode.ViewColumn.Beside) {
      return this.vscode.ViewColumn.Beside;
    }
    return this.vscode.ViewColumn.Active;
  }

  async confirmDestructive(message, actionLabel = "Delete") {
    if (!this.vscode.window || typeof this.vscode.window.showWarningMessage !== "function") {
      return true;
    }
    const picked = await this.vscode.window.showWarningMessage(
      message,
      { modal: true },
      actionLabel
    );
    return picked === actionLabel;
  }

  notifyEnvironmentChanged() {
    if (typeof this.options.onEnvironmentChanged === "function") {
      try { this.options.onEnvironmentChanged(); } catch (_) {}
    }
  }

  logOutput(text) {
    if (this.options.outputChannel && typeof this.options.outputChannel.append === "function") {
      this.options.outputChannel.append(String(text || ""));
    }
  }

  isLightTheme() {
    const kind = this.vscode.window.activeColorTheme.kind;
    return (
      kind === this.vscode.ColorThemeKind.Light ||
      kind === this.vscode.ColorThemeKind.HighContrastLight
    );
  }

  broadcastMessage(message) {
    if (this.toolboxPanel) {
      this.toolboxPanel.webview.postMessage(message).then(null, () => {});
    }
    if (this.overviewPanel) {
      this.overviewPanel.webview.postMessage(message).then(null, () => {});
    }
    for (const panel of this.toolPanels.values()) {
      panel.webview.postMessage(message).then(null, () => {});
    }
    for (const panel of this.sheetPanels.values()) {
      panel.webview.postMessage(message).then(null, () => {});
    }
  }

  buildVsCodeThemeStyle() {
    // Maps VS Code's live --vscode-* CSS variables onto dev-tools' theme tokens
    return `
    <style id="vscode-theme-sync">
      :root[data-vscode-theme="true"] {
        --bg: var(--vscode-editor-background, #0b0f14);
        --surface: var(--vscode-sideBar-background, var(--vscode-editorWidget-background, #121821));
        --surface2: var(--vscode-editorWidget-background, var(--vscode-list-hoverBackground, #18212d));
        --ink: var(--vscode-editor-foreground, #e6edf3);
        --muted: var(--vscode-descriptionForeground, #8b98a8);
        --line: var(--vscode-panel-border, var(--vscode-widget-border, #263140));
        --line-strong: var(--vscode-contrastBorder, var(--vscode-input-border, var(--vscode-panel-border, #344356)));
        --accent: var(--vscode-textLink-foreground, var(--vscode-focusBorder, #58a6ff));
        --accent-hover: var(--vscode-textLink-activeForeground, var(--vscode-textLink-foreground, #79b8ff));
        --accent-soft: var(--vscode-list-activeSelectionBackground, var(--vscode-editor-selectionBackground, rgba(88,166,255,.16)));
        --focus-ring: color-mix(in srgb, var(--vscode-focusBorder, #58a6ff) 32%, transparent);
        --green: var(--vscode-charts-green, var(--vscode-terminal-ansiGreen, #3fb950));
        --warn: var(--vscode-charts-yellow, var(--vscode-editorWarning-foreground, #e3b341));
        --bad: var(--vscode-charts-red, var(--vscode-editorError-foreground, #f85149));
        --code: var(--vscode-input-background, var(--vscode-textCodeBlock-background, #090d12));
        --codebg: var(--vscode-textCodeBlock-background, var(--vscode-input-background, #090d12));
        --danger: var(--vscode-editorError-foreground, #f85149);
        --danger-bg: var(--vscode-inputValidation-errorBackground, rgba(248, 81, 73, 0.14));
        --font: var(--vscode-font-family, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif);
        --mono: var(--vscode-editor-font-family, ui-monospace, "Cascadia Code", "JetBrains Mono", Consolas, Menlo, monospace);
        --f-body: var(--vscode-font-family, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif);
        --f-display: var(--vscode-font-family, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif);
        --f-mono: var(--vscode-editor-font-family, ui-monospace, "Cascadia Code", "JetBrains Mono", Consolas, Menlo, monospace);
      }
      :root[data-vscode-theme="true"] .btn {
        background: var(--vscode-button-secondaryBackground, var(--surface2));
        color: var(--vscode-button-secondaryForeground, var(--ink));
        border-color: var(--vscode-widget-border, var(--line));
      }
      :root[data-vscode-theme="true"] .btn:hover:not(:disabled) {
        background: var(--vscode-button-secondaryHoverBackground, var(--accent-soft));
        border-color: var(--vscode-focusBorder, var(--accent));
        color: var(--vscode-button-secondaryForeground, var(--ink));
      }
      :root[data-vscode-theme="true"] .btn.primary {
        background: var(--vscode-button-background, var(--accent));
        border-color: var(--vscode-button-background, var(--accent));
        color: var(--vscode-button-foreground, #ffffff);
      }
      :root[data-vscode-theme="true"] .btn.primary:hover:not(:disabled) {
        background: var(--vscode-button-hoverBackground, var(--vscode-button-background, var(--accent)));
        border-color: var(--vscode-button-hoverBackground, var(--vscode-button-background, var(--accent)));
        color: var(--vscode-button-foreground, #ffffff);
      }
      :root[data-vscode-theme="true"] input[type=text],
      :root[data-vscode-theme="true"] input[type=password],
      :root[data-vscode-theme="true"] input[type=number],
      :root[data-vscode-theme="true"] input[type=search],
      :root[data-vscode-theme="true"] textarea,
      :root[data-vscode-theme="true"] select {
        background: var(--vscode-input-background, var(--code));
        color: var(--vscode-input-foreground, var(--ink));
        border-color: var(--vscode-input-border, var(--line));
      }
      :root[data-vscode-theme="true"] input:focus,
      :root[data-vscode-theme="true"] textarea:focus,
      :root[data-vscode-theme="true"] select:focus {
        border-color: var(--vscode-focusBorder, var(--accent));
      }
      :root[data-vscode-theme="true"] .row pre,
      :root[data-vscode-theme="true"] td:first-child {
        color: var(--vscode-textPreformat-foreground, var(--ink));
      }
      :root[data-vscode-theme="true"] .topnav {
        display: none !important;
      }
      :root[data-vscode-theme="true"] .main {
        padding-top: 18px;
      }
      /* Hide the HTML page's own sidebar inside VS Code so there are no double sidebars */
      .shell {
        grid-template-columns: minmax(0, 1fr) !important;
      }
      .side,
      .mobile-bar {
        display: none !important;
      }
    </style>
    `;
  }

  async handleWebviewMessage(message, panel) {
    if (!message || typeof message !== "object") return;

    if (message.command === "openTool") {
      this.openToolbox(message.id || "");
    } else if (message.command === "openSheet") {
      this.openSheet(message.id, message.query || "");
    } else if (message.command === "openToolbox") {
      this.openToolbox(message.id || "");
    } else if (message.command === "openOverview") {
      this.openOverview();
    } else if (message.command === "ensureNatsRelay") {
      try {
        const baseUrl = await this.natsRelay.ensureStarted();
        panel.webview.postMessage({
          command: "natsRelayReady",
          requestId: message.requestId,
          baseUrl,
        }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({
          command: "natsRelayError",
          requestId: message.requestId,
          error: err.message,
        }).then(null, () => {});
      }
    } else if (message.command === "toolChanged" && panel === this.toolboxPanel) {
      const tool = message.id ? this.catalog.toolMap.get(message.id) : null;
      this.toolboxPanel.title = tool ? `${tool.title} · Dev Tools` : "Developer Toolbox";
    } else if (message.command === "notify" && message.text) {
      this.vscode.window.showInformationMessage(message.text);
    } else if (message.command === "copyText" && typeof message.text === "string") {
      await this.vscode.env.clipboard.writeText(message.text);
      this.vscode.window.setStatusBarMessage("Dev Tools: Copied to clipboard", 2000);
    } else if (message.command === "insertIntoEditor" && typeof message.text === "string") {
      if (typeof this.options.onInsertIntoEditor === "function") {
        await this.options.onInsertIntoEditor(message.text);
      } else {
        await this.vscode.env.clipboard.writeText(message.text);
        this.vscode.window.showInformationMessage("Dev Tools: Copied output to clipboard.");
      }
    } else if (message.command === "runInTerminal" && typeof message.text === "string") {
      const term = this.vscode.window.activeTerminal || this.vscode.window.createTerminal("Dev Tools");
      term.show(true);
      term.sendText(message.text, false);
      this.vscode.window.setStatusBarMessage("Dev Tools: Sent command to terminal (press Enter to run)", 3000);
    } else if (message.command === "syncFavorite" && typeof message.favKey === "string") {
      if (typeof this.options.onFavoriteChanged === "function") {
        await this.options.onFavoriteChanged(message.favKey, !!message.favored);
      }
    } else if (message.command === "uci:loadConfiguredSchema") {
      const auto = !!message.auto;
      if (auto && !this.getConfig("uciAutoLoadSchema", true)) {
        return;
      }
      const schemaPath = String(this.getConfig("uciSchemaPath", "C:\\Users\\JandL\\code\\uci") || "").trim();
      if (!schemaPath) {
        if (!auto) {
          panel.webview.postMessage({
            command: "uci:schemaError",
            auto,
            error: "Set dev-tools.uciSchemaPath in VS Code settings first.",
          }).then(null, () => {});
        }
        return;
      }
      try {
        const res = await this.uciSchemaLoader.loadFromPath(schemaPath);
        panel.webview.postMessage({
          command: "uci:schemaLoaded",
          source: res.source,
          files: res.files,
        }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({
          command: "uci:schemaError",
          auto,
          error: err.message,
        }).then(null, () => {});
      }
    } else if (message.command === "cluster:status") {
      const [prereqs, clusters] = await Promise.all([
        this.clusterManager.checkPrereqs(),
        this.clusterManager.listClusters(),
      ]);
      panel.webview.postMessage({ command: "cluster:statusResult", prereqs, clusters }).then(null, () => {});
    } else if (message.command === "cluster:create") {
      try {
        const logBoth = text => {
          this.logOutput(text);
          panel.webview.postMessage({ command: "cluster:log", text }).then(null, () => {});
        };
        await this.clusterManager.createCluster({
          name: message.name,
          configYaml: message.configYaml,
          wait: message.wait,
          image: message.image,
          onLog: logBoth,
        });

        let periscopeInstalled = false;
        const periscopeHostPort = Number(message.periscopeHostPort) || 30080;
        if (message.installPeriscope) {
          const kubeCtx = `kind-${String(message.name || "dev").trim()}`;
          const cfgChart = this.getConfig("periscopeHelmChart", "https://github.com/jdmldm1/Periscope/releases/download/v1.4.4/periscope-0.4.4.tgz");
          const cfgVer = this.getConfig("periscopeHelmVersion", "");
          logBoth(`\n--- Auto-installing Periscope into "${kubeCtx}" ---\n`);
          await this.servicesManager.installPeriscope({
            chart: cfgChart,
            namespace: "periscope",
            version: cfgVer,
            serviceType: "NodePort",
            nodePort: Number(message.periscopeNodePort) || 30080,
            kubeContext: kubeCtx,
            onLog: logBoth,
          });
          periscopeInstalled = true;
          logBoth(`\nPeriscope installed! Open http://localhost:${periscopeHostPort} (default creds: admin / periscope)\n`);
        }

        this.notifyEnvironmentChanged();
        panel.webview.postMessage({
          command: "cluster:createDone",
          ok: true,
          name: message.name,
          periscopeInstalled,
          periscopeHostPort,
        }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "cluster:log", text: `\nError: ${err.message}\n` }).then(null, () => {});
        panel.webview.postMessage({ command: "cluster:createDone", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "cluster:delete") {
      const confirmed = await this.confirmDestructive(
        `Delete kind cluster "${message.name}"? This cannot be undone.`,
        "Delete Cluster"
      );
      if (!confirmed) {
        panel.webview.postMessage({ command: "cluster:actionDone", ok: false, message: "Deletion cancelled." }).then(null, () => {});
        return;
      }
      try {
        await this.clusterManager.deleteCluster(message.name);
        this.notifyEnvironmentChanged();
        panel.webview.postMessage({ command: "cluster:actionDone", ok: true, message: `Deleted cluster "${message.name}".` }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "cluster:actionDone", ok: false, message: err.message }).then(null, () => {});
      }
    } else if (message.command === "cluster:useContext") {
      try {
        await this.clusterManager.useContext(message.name);
        this.notifyEnvironmentChanged();
        panel.webview.postMessage({ command: "cluster:actionDone", ok: true, message: `Switched kubectl context to "kind-${message.name}".` }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "cluster:actionDone", ok: false, message: err.message }).then(null, () => {});
      }
    } else if (message.command === "cluster:loadYaml") {
      const uris = await this.vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: { YAML: ["yaml", "yml"] },
        openLabel: "Load Kind Config",
      });
      if (uris && uris[0]) {
        const yaml = fs.readFileSync(uris[0].fsPath, "utf8");
        panel.webview.postMessage({
          command: "cluster:yamlLoaded",
          yaml,
          fileName: path.basename(uris[0].fsPath),
        }).then(null, () => {});
      }
    } else if (message.command === "cluster:runInTerminal") {
      const clusterName = String(message.name || "dev").trim();
      if (!isValidClusterName(clusterName)) {
        this.vscode.window.showErrorMessage("Dev Tools: Invalid kind cluster name.");
        return;
      }
      const waitVal = message.wait ? String(message.wait).trim() : "";
      const imageVal = message.image ? String(message.image).trim() : "";
      if (waitVal && !/^[0-9a-z]+$/i.test(waitVal)) {
        this.vscode.window.showErrorMessage("Dev Tools: Invalid --wait duration value.");
        return;
      }
      if (imageVal && !isSafeCliToken(imageVal)) {
        this.vscode.window.showErrorMessage("Dev Tools: Invalid node image reference.");
        return;
      }
      const tmpFile = path.join(os.tmpdir(), `kind-config-${clusterName}-${Date.now()}.yaml`); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal - path parts come from readdir, constants or validated ids
      fs.writeFileSync(tmpFile, String(message.configYaml || ""), "utf8");
      this.tempFiles.add(tmpFile);
      const term = this.vscode.window.createTerminal(`Kind: ${clusterName}`);
      term.show();
      let cmd = `kind create cluster --name ${clusterName} --config "${tmpFile}"`;
      if (waitVal) cmd += ` --wait ${waitVal}`;
      if (imageVal) cmd += ` --image ${imageVal}`;
      term.sendText(cmd);
      if (message.installPeriscope) {
        const cfgChart = this.getConfig("periscopeHelmChart", "https://github.com/jdmldm1/Periscope/releases/download/v1.4.4/periscope-0.4.4.tgz");
        const cfgVer = this.getConfig("periscopeHelmVersion", "");
        const verFlag = cfgVer && !/\.(?:tgz|tar\.gz)$/i.test(cfgChart) ? ` --version ${cfgVer}` : "";
        term.sendText(`helm upgrade --install periscope "${cfgChart}" --namespace periscope --create-namespace${verFlag} --set service.type=NodePort --set service.nodePort=30080 --kube-context kind-${clusterName}`);
      }
    } else if (message.command === "zarf:status") {
      const [prereqs, contexts, packages] = await Promise.all([
        this.zarfManager.checkPrereqs(),
        this.zarfManager.listContexts(),
        this.zarfManager.listPackages(),
      ]);
      panel.webview.postMessage({ command: "zarf:statusResult", prereqs, contexts, packages }).then(null, () => {});
    } else if (message.command === "zarf:packages") {
      const packages = await this.zarfManager.listPackages();
      panel.webview.postMessage({ command: "zarf:packagesResult", packages }).then(null, () => {});
    } else if (message.command === "zarf:useContext") {
      try {
        await this.zarfManager.useContext(message.context);
        this.notifyEnvironmentChanged();
        panel.webview.postMessage({ command: "zarf:opDone", ok: true, message: `Switched context to "${message.context}".` }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "zarf:opDone", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "zarf:init") {
      try {
        await this.zarfManager.initCluster({
          context: message.context,
          components: message.components,
          registryMode: message.registryMode,
          packageSource: message.packageSource,
          onLog: text => {
            this.logOutput(text);
            panel.webview.postMessage({ command: "zarf:log", text }).then(null, () => {});
          },
        });
        this.notifyEnvironmentChanged();
        panel.webview.postMessage({ command: "zarf:opDone", ok: true, message: `Initialized Zarf on "${message.context}".` }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "zarf:log", text: `\nError: ${err.message}\n` }).then(null, () => {});
        panel.webview.postMessage({ command: "zarf:opDone", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "zarf:destroy") {
      const confirmed = await this.confirmDestructive(
        `Destroy Zarf on cluster "${message.context || "current"}"?`,
        "Destroy Zarf"
      );
      if (!confirmed) {
        panel.webview.postMessage({ command: "zarf:opDone", ok: false, error: "Cancelled." }).then(null, () => {});
        return;
      }
      try {
        await this.zarfManager.destroyCluster({
          context: message.context,
          removeComponents: !!message.removeComponents,
          onLog: text => {
            this.logOutput(text);
            panel.webview.postMessage({ command: "zarf:log", text }).then(null, () => {});
          },
        });
        this.notifyEnvironmentChanged();
        panel.webview.postMessage({ command: "zarf:opDone", ok: true, message: `Destroyed Zarf on "${message.context}".` }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "zarf:log", text: `\nError: ${err.message}\n` }).then(null, () => {});
        panel.webview.postMessage({ command: "zarf:opDone", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "zarf:deployPackage") {
      try {
        await this.zarfManager.deployPackage({
          source: message.source,
          onLog: text => {
            this.logOutput(text);
            panel.webview.postMessage({ command: "zarf:log", text }).then(null, () => {});
          },
        });
        this.notifyEnvironmentChanged();
        panel.webview.postMessage({ command: "zarf:opDone", ok: true, message: "Package deployed." }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "zarf:log", text: `\nError: ${err.message}\n` }).then(null, () => {});
        panel.webview.postMessage({ command: "zarf:opDone", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "zarf:removePackage") {
      const confirmed = await this.confirmDestructive(
        `Remove Zarf package "${message.name}"?`,
        "Remove Package"
      );
      if (!confirmed) {
        panel.webview.postMessage({ command: "zarf:opDone", ok: false, error: "Cancelled." }).then(null, () => {});
        return;
      }
      try {
        await this.zarfManager.removePackage({
          name: message.name,
          onLog: text => {
            this.logOutput(text);
            panel.webview.postMessage({ command: "zarf:log", text }).then(null, () => {});
          },
        });
        this.notifyEnvironmentChanged();
        panel.webview.postMessage({ command: "zarf:opDone", ok: true, message: `Removed "${message.name}".` }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "zarf:log", text: `\nError: ${err.message}\n` }).then(null, () => {});
        panel.webview.postMessage({ command: "zarf:opDone", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "zarf:getCreds") {
      try {
        const output = await this.zarfManager.getCreds();
        panel.webview.postMessage({ command: "zarf:credsResult", ok: true, output }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "zarf:credsResult", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "zarf:clearCache") {
      try {
        const msg = await this.zarfManager.clearCache();
        panel.webview.postMessage({ command: "zarf:opDone", ok: true, message: msg }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "zarf:opDone", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "zarf:downloadInit") {
      try {
        await this.zarfManager.downloadInit({
          onLog: text => panel.webview.postMessage({ command: "zarf:log", text }).then(null, () => {}),
        });
        panel.webview.postMessage({ command: "zarf:opDone", ok: true, message: "Init package downloaded." }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "zarf:log", text: `\nError: ${err.message}\n` }).then(null, () => {});
        panel.webview.postMessage({ command: "zarf:opDone", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "zarf:monitor") {
      const term = this.vscode.window.createTerminal("Zarf Monitor (K9s)");
      term.show();
      term.sendText("zarf tools monitor");
    } else if (message.command === "zarf:pickFile") {
      const uris = await this.vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: { "Zarf Package": ["zst", "tar.zst", "tar"] },
        openLabel: "Select Zarf Package",
      });
      if (uris && uris[0]) {
        panel.webview.postMessage({ command: "zarf:filePicked", target: message.target, path: uris[0].fsPath }).then(null, () => {});
      }
    } else if (message.command === "zarf:regCatalog") {
      const res = await this.zarfManager.registryCatalog(message.registry);
      panel.webview.postMessage({ command: "zarf:regCatalogResult", ...res }).then(null, () => {});
    } else if (message.command === "zarf:regTags") {
      try {
        const tags = await this.zarfManager.registryTags(message.repo);
        panel.webview.postMessage({ command: "zarf:regTagsResult", ok: true, repo: message.repo, tags }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "zarf:regTagsResult", ok: false, repo: message.repo, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "zarf:regManifest") {
      try {
        const manifest = await this.zarfManager.registryManifest(message.ref);
        panel.webview.postMessage({ command: "zarf:credsResult", ok: true, output: manifest }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "zarf:credsResult", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "zarf:regDelete") {
      const confirmed = await this.confirmDestructive(
        `Delete image "${message.ref}" from Zarf registry?`,
        "Delete Image"
      );
      if (!confirmed) {
        panel.webview.postMessage({ command: "zarf:opDone", ok: false, error: "Cancelled." }).then(null, () => {});
        return;
      }
      try {
        const msg = await this.zarfManager.registryDelete(message.ref);
        panel.webview.postMessage({ command: "zarf:opDone", ok: true, message: msg }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "zarf:opDone", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "zarf:regPrune") {
      try {
        await this.zarfManager.registryPrune({
          onLog: text => panel.webview.postMessage({ command: "zarf:log", text }).then(null, () => {}),
        });
        panel.webview.postMessage({ command: "zarf:opDone", ok: true, message: "Pruned unused registry images." }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "zarf:log", text: `\nError: ${err.message}\n` }).then(null, () => {});
        panel.webview.postMessage({ command: "zarf:opDone", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "zarf:regCopy") {
      try {
        await this.zarfManager.registryCopy({
          src: message.src,
          dst: message.dst,
          onLog: text => panel.webview.postMessage({ command: "zarf:log", text }).then(null, () => {}),
        });
        panel.webview.postMessage({ command: "zarf:opDone", ok: true, message: `Copied ${message.src} → ${message.dst}.` }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "zarf:log", text: `\nError: ${err.message}\n` }).then(null, () => {});
        panel.webview.postMessage({ command: "zarf:opDone", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "helm:status") {
      const [prereqs, contexts, repos] = await Promise.all([
        this.helmManager.checkPrereqs(),
        this.helmManager.listContexts(),
        this.helmManager.listRepos(),
      ]);
      const ctx = message.kubeContext || contexts.currentContext || "";
      const releases = await this.helmManager.listReleases(ctx);
      panel.webview.postMessage({ command: "helm:statusResult", prereqs, contexts, releases, repos }).then(null, () => {});
    } else if (message.command === "helm:getValues") {
      try {
        const yaml = await this.helmManager.getReleaseValues(message);
        panel.webview.postMessage({ command: "helm:valuesResult", ok: true, release: message.release, yaml }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "helm:valuesResult", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "helm:showValues") {
      try {
        const yaml = await this.helmManager.showChartValues(message.chart, message.version);
        panel.webview.postMessage({ command: "helm:valuesResult", ok: true, chart: message.chart, yaml }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "helm:valuesResult", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "helm:getManifest") {
      try {
        const manifest = await this.helmManager.getReleaseManifest(message);
        panel.webview.postMessage({ command: "helm:manifestResult", ok: true, release: message.release, manifest }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "helm:manifestResult", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "helm:history") {
      try {
        const history = await this.helmManager.getReleaseHistory(message);
        panel.webview.postMessage({ command: "helm:historyResult", ok: true, release: message.release, namespace: message.namespace, history }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "helm:historyResult", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "helm:upgradeInstall") {
      try {
        await this.helmManager.upgradeInstall({
          ...message,
          onLog: text => {
            this.logOutput(text);
            panel.webview.postMessage({ command: "helm:log", text }).then(null, () => {});
          },
        });
        this.notifyEnvironmentChanged();
        panel.webview.postMessage({ command: "helm:opDone", ok: true, message: `Deployed "${message.release}".` }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "helm:log", text: `\nError: ${err.message}\n` }).then(null, () => {});
        panel.webview.postMessage({ command: "helm:opDone", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "helm:uninstall") {
      const confirmed = await this.confirmDestructive(
        `Uninstall Helm release "${message.release}" (namespace: ${message.namespace || "default"})?`,
        "Uninstall"
      );
      if (!confirmed) {
        panel.webview.postMessage({ command: "helm:opDone", ok: false, error: "Cancelled." }).then(null, () => {});
        return;
      }
      try {
        await this.helmManager.uninstall({
          ...message,
          onLog: text => {
            this.logOutput(text);
            panel.webview.postMessage({ command: "helm:log", text }).then(null, () => {});
          },
        });
        this.notifyEnvironmentChanged();
        panel.webview.postMessage({ command: "helm:opDone", ok: true, message: `Uninstalled "${message.release}".` }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "helm:log", text: `\nError: ${err.message}\n` }).then(null, () => {});
        panel.webview.postMessage({ command: "helm:opDone", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "helm:rollback") {
      try {
        await this.helmManager.rollback({
          ...message,
          onLog: text => panel.webview.postMessage({ command: "helm:log", text }).then(null, () => {}),
        });
        panel.webview.postMessage({ command: "helm:opDone", ok: true, message: `Rolled back "${message.release}" to rev ${message.revision}.` }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "helm:log", text: `\nError: ${err.message}\n` }).then(null, () => {});
        panel.webview.postMessage({ command: "helm:opDone", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "helm:addRepo") {
      try {
        const msg = await this.helmManager.addRepo(message);
        panel.webview.postMessage({ command: "helm:opDone", ok: true, message: msg }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "helm:opDone", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "helm:removeRepo") {
      try {
        const msg = await this.helmManager.removeRepo(message.name);
        panel.webview.postMessage({ command: "helm:opDone", ok: true, message: msg }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "helm:opDone", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "helm:updateRepos") {
      try {
        await this.helmManager.updateRepos(text => panel.webview.postMessage({ command: "helm:log", text }).then(null, () => {}));
        panel.webview.postMessage({ command: "helm:opDone", ok: true, message: "Repositories updated." }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "helm:opDone", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "helm:searchRepo") {
      try {
        const results = await this.helmManager.searchRepo(message.query);
        panel.webview.postMessage({ command: "helm:searchResult", ok: true, results }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "helm:searchResult", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "helm:pickChart") {
      const uris = await this.vscode.window.showOpenDialog({
        canSelectMany: false,
        canSelectFolders: true,
        canSelectFiles: true,
        filters: { "Helm Chart": ["tgz", "tar.gz"] },
        openLabel: "Select Chart Folder or .tgz",
      });
      if (uris && uris[0]) {
        panel.webview.postMessage({ command: "helm:chartPicked", path: uris[0].fsPath }).then(null, () => {});
      }
    } else if (message.command === "helm:loadValuesFile") {
      const uris = await this.vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: { YAML: ["yaml", "yml"] },
        openLabel: "Load Values YAML",
      });
      if (uris && uris[0]) {
        const yaml = fs.readFileSync(uris[0].fsPath, "utf8");
        panel.webview.postMessage({ command: "helm:valuesLoaded", yaml, fileName: path.basename(uris[0].fsPath) }).then(null, () => {});
      }
    } else if (message.command === "services:status") {
      const status = await this.servicesManager.checkPrereqsAndStatus(message.binDir || undefined);
      panel.webview.postMessage({ command: "services:statusResult", status }).then(null, () => {});
    } else if (message.command === "services:dockerContainers") {
      const [status, containers] = await Promise.all([
        this.servicesManager.checkPrereqsAndStatus(message.binDir || undefined),
        this.servicesManager.listDockerContainers(message.all !== false),
      ]);
      panel.webview.postMessage({ command: "services:dockerResult", status, containers }).then(null, () => {});
    } else if (message.command === "services:dockerAction") {
      if (message.action === "remove") {
        const confirmed = await this.confirmDestructive(
          `Force-remove Docker container "${message.name}"?`,
          "Remove Container"
        );
        if (!confirmed) {
          panel.webview.postMessage({ command: "services:opDone", ok: false, error: "Cancelled." }).then(null, () => {});
          return;
        }
      }
      try {
        await this.servicesManager.dockerContainerAction({
          name: message.name,
          action: message.action,
          onLog: text => {
            this.logOutput(text);
            panel.webview.postMessage({ command: "services:log", text }).then(null, () => {});
          },
        });
        this.notifyEnvironmentChanged();
        panel.webview.postMessage({ command: "services:opDone", ok: true, message: `Docker ${message.action} on "${message.name}" completed.` }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "services:log", text: `\nError: ${err.message}\n` }).then(null, () => {});
        panel.webview.postMessage({ command: "services:opDone", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "services:natsAction") {
      if (message.action === "remove") {
        const confirmed = await this.confirmDestructive(
          `Remove NATS container "${message.name || "nats"}"?`,
          "Remove Container"
        );
        if (!confirmed) {
          panel.webview.postMessage({ command: "services:opDone", ok: false, error: "Cancelled." }).then(null, () => {});
          return;
        }
      }
      try {
        await this.servicesManager.natsAction({
          action: message.action,
          name: message.name,
          clientPort: message.clientPort,
          httpPort: message.httpPort,
          jetstream: message.jetstream,
          onLog: text => {
            this.logOutput(text);
            panel.webview.postMessage({ command: "services:log", text }).then(null, () => {});
          },
        });
        this.notifyEnvironmentChanged();
        panel.webview.postMessage({ command: "services:opDone", ok: true, message: `NATS ${message.action} completed.` }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "services:log", text: `\nError: ${err.message}\n` }).then(null, () => {});
        panel.webview.postMessage({ command: "services:opDone", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "services:portainerAction") {
      if (message.action === "remove") {
        const confirmed = await this.confirmDestructive(
          `Remove Portainer container "${message.name || "portainer"}"?`,
          "Remove Container"
        );
        if (!confirmed) {
          panel.webview.postMessage({ command: "services:opDone", ok: false, error: "Cancelled." }).then(null, () => {});
          return;
        }
      }
      try {
        await this.servicesManager.portainerAction({
          action: message.action,
          name: message.name,
          password: message.password,
          httpsPort: message.httpsPort,
          httpPort: message.httpPort,
          onLog: text => {
            this.logOutput(text);
            panel.webview.postMessage({ command: "services:log", text }).then(null, () => {});
          },
        });
        this.notifyEnvironmentChanged();
        panel.webview.postMessage({ command: "services:opDone", ok: true, message: `Portainer ${message.action} completed.` }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "services:log", text: `\nError: ${err.message}\n` }).then(null, () => {});
        panel.webview.postMessage({ command: "services:opDone", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "services:periscopeInstall") {
      try {
        const cfgChart = this.getConfig("periscopeHelmChart", "https://github.com/jdmldm1/Periscope/releases/download/v1.4.4/periscope-0.4.4.tgz");
        const cfgVer = this.getConfig("periscopeHelmVersion", "");
        await this.servicesManager.installPeriscope({
          chart: message.chart || cfgChart,
          namespace: message.namespace,
          version: message.version !== undefined && message.version !== "" ? message.version : cfgVer,
          serviceType: message.serviceType,
          nodePort: message.nodePort,
          kubeContext: message.kubeContext,
          onLog: text => {
            this.logOutput(text);
            panel.webview.postMessage({ command: "services:log", text }).then(null, () => {});
          },
        });
        this.notifyEnvironmentChanged();
        panel.webview.postMessage({ command: "services:opDone", ok: true, message: "Periscope installed/upgraded." }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "services:log", text: `\nError: ${err.message}\n` }).then(null, () => {});
        panel.webview.postMessage({ command: "services:opDone", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "services:periscopeUninstall") {
      const confirmed = await this.confirmDestructive(
        `Uninstall Periscope from namespace "${message.namespace || "periscope"}"?`,
        "Uninstall"
      );
      if (!confirmed) {
        panel.webview.postMessage({ command: "services:opDone", ok: false, error: "Cancelled." }).then(null, () => {});
        return;
      }
      try {
        await this.servicesManager.uninstallPeriscope({
          namespace: message.namespace,
          kubeContext: message.kubeContext,
          onLog: text => {
            this.logOutput(text);
            panel.webview.postMessage({ command: "services:log", text }).then(null, () => {});
          },
        });
        this.notifyEnvironmentChanged();
        panel.webview.postMessage({ command: "services:opDone", ok: true, message: "Periscope uninstalled." }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "services:log", text: `\nError: ${err.message}\n` }).then(null, () => {});
        panel.webview.postMessage({ command: "services:opDone", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "services:periscopePortForward") {
      const ns = String(message.namespace || "periscope").trim();
      const kubeCtx = message.kubeContext ? String(message.kubeContext).trim() : "";
      if (!isSafeCliToken(ns) || (kubeCtx && !isSafeCliToken(kubeCtx))) {
        this.vscode.window.showErrorMessage("Dev Tools: Invalid namespace or Kubernetes context.");
        return;
      }
      const ctxFlag = kubeCtx ? ` --context ${kubeCtx}` : "";
      const term = this.vscode.window.createTerminal("Periscope Port-Forward");
      term.show();
      term.sendText(`kubectl${ctxFlag} port-forward -n ${ns} svc/periscope 8080:3001`);
    } else if (message.command === "services:installTool") {
      try {
        const ids = message.toolId === "all"
          ? ["nats", "zarf", "kind", "helm", "k9s", "kubectl"]
          : [message.toolId];
        for (const id of ids) {
          await this.servicesManager.installWindowsTool(id, {
            binDir: message.binDir || undefined,
            onLog: text => panel.webview.postMessage({ command: "services:log", text }).then(null, () => {}),
          });
        }
        panel.webview.postMessage({
          command: "services:opDone",
          ok: true,
          message: message.toolId === "all" ? "Installed all Windows CLI tools and added to PATH." : `Installed ${message.toolId} and added to PATH.`,
        }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "services:log", text: `\nError: ${err.message}\n` }).then(null, () => {});
        panel.webview.postMessage({ command: "services:opDone", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "services:addPath") {
      try {
        const res = await this.servicesManager.addDirToWindowsUserPath(
          message.binDir || this.servicesManager.getDefaultBinDir(),
          text => panel.webview.postMessage({ command: "services:log", text }).then(null, () => {})
        );
        panel.webview.postMessage({
          command: "services:opDone",
          ok: true,
          message: res.added ? `Added ${res.dir} to Windows User PATH.` : `${res.dir} is already in Windows User PATH.`,
        }).then(null, () => {});
      } catch (err) {
        panel.webview.postMessage({ command: "services:log", text: `\nError: ${err.message}\n` }).then(null, () => {});
        panel.webview.postMessage({ command: "services:opDone", ok: false, error: err.message }).then(null, () => {});
      }
    } else if (message.command === "download" && message.name) {
      try {
        const defaultUri = this.vscode.workspace.workspaceFolders?.[0]?.uri
          ? this.vscode.Uri.joinPath(this.vscode.workspace.workspaceFolders[0].uri, message.name)
          : this.vscode.Uri.file(message.name);
        const saveUri = await this.vscode.window.showSaveDialog({
          defaultUri,
          saveLabel: "Save",
        });
        if (saveUri) {
          const buf = Array.isArray(message.bytes)
            ? Buffer.from(message.bytes)
            : Buffer.from(String(message.content ?? ""), "utf8");
          fs.writeFileSync(saveUri.fsPath, buf);
          this.vscode.window.setStatusBarMessage(`Dev Tools: Saved ${path.basename(saveUri.fsPath)}`, 3000);
        }
      } catch (err) {
        this.vscode.window.showErrorMessage(`Dev Tools: Failed to save file - ${err.message}`);
      }
    }
  }

  openSheet(sheetId, query = "", opts = {}) {
    const id = typeof sheetId === "string" ? sheetId : "";
    const q = typeof query === "string" ? query : "";
    const sheet = this.catalog.sheetMap.get(id);
    const title = sheet ? `${sheet.title} Cheat Sheet` : "Cheat Sheet";
    const column = this.resolveViewColumn(opts.viewColumn);

    if (this.sheetPanels.has(id)) {
      const existing = this.sheetPanels.get(id);
      existing.reveal(opts.viewColumn || existing.viewColumn || column);
      if (q) {
        existing.webview.postMessage({ command: "setQuery", query: q }).then(null, () => {});
      }
      return existing;
    }

    const panel = this.vscode.window.createWebviewPanel(
      `devToolsSheet-${id}`,
      title,
      column,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [this.context.extensionUri],
      }
    );

    panel.iconPath = this.vscode.Uri.joinPath(this.context.extensionUri, "assets", "icon.svg");
    panel.webview.html = this.getHtmlForSheet(panel.webview, id, q);

    panel.webview.onDidReceiveMessage(msg => this.handleWebviewMessage(msg, panel));

    panel.onDidDispose(() => {
      this.sheetPanels.delete(id);
    });

    this.sheetPanels.set(id, panel);
    return panel;
  }

  openToolbox(initialToolId = "", opts = {}) {
    const toolId = sanitizeToolId(initialToolId);
    const tool = toolId ? this.catalog.toolMap.get(toolId) : null;
    const title = tool ? `${tool.title} · Dev Tools` : "Developer Toolbox";
    const column = this.resolveViewColumn(opts.viewColumn);
    const separateTabs = this.getConfig("openToolsInSeparateTabs", true);
    const initialInput = typeof opts.initialInput === "string" ? opts.initialInput : "";

    if (separateTabs && toolId) {
      if (this.toolPanels.has(toolId)) {
        const existing = this.toolPanels.get(toolId);
        existing.reveal(opts.viewColumn || existing.viewColumn || column);
        if (initialInput) {
          existing.webview.postMessage({ command: "setInput", text: initialInput }).then(null, () => {});
        }
        return existing;
      }

      const panel = this.vscode.window.createWebviewPanel(
        `devToolsTool-${toolId}`,
        title,
        column,
        {
          enableScripts: true,
          retainContextWhenHidden: true,
          localResourceRoots: [this.context.extensionUri],
        }
      );

      panel.iconPath = this.vscode.Uri.joinPath(this.context.extensionUri, "assets", "icon.svg");
      panel.webview.html = this.getHtmlForToolbox(panel.webview, toolId, initialInput);

      panel.webview.onDidReceiveMessage(msg => this.handleWebviewMessage(msg, panel));

      panel.onDidDispose(() => {
        this.toolPanels.delete(toolId);
      });

      this.toolPanels.set(toolId, panel);
      return panel;
    }

    if (this.toolboxPanel) {
      this.toolboxPanel.reveal(opts.viewColumn || this.toolboxPanel.viewColumn || column);
      if (toolId) {
        this.toolboxPanel.title = title;
        this.toolboxPanel.webview.postMessage({ command: "setTool", toolId }).then(null, () => {});
      }
      if (initialInput) {
        this.toolboxPanel.webview.postMessage({ command: "setInput", text: initialInput }).then(null, () => {});
      }
      return this.toolboxPanel;
    }

    const panel = this.vscode.window.createWebviewPanel(
      "devToolsToolbox",
      title,
      column,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [this.context.extensionUri],
      }
    );

    panel.iconPath = this.vscode.Uri.joinPath(this.context.extensionUri, "assets", "icon.svg");
    panel.webview.html = this.getHtmlForToolbox(panel.webview, toolId, initialInput);

    panel.webview.onDidReceiveMessage(msg => this.handleWebviewMessage(msg, panel));

    panel.onDidDispose(() => {
      this.toolboxPanel = null;
    });

    this.toolboxPanel = panel;
    return panel;
  }

  openOverview() {
    if (this.overviewPanel) {
      this.overviewPanel.reveal(this.vscode.ViewColumn.Active);
      return this.overviewPanel;
    }

    const panel = this.vscode.window.createWebviewPanel(
      "devToolsOverview",
      "All Tools & Sheets · Dev Tools",
      this.vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [this.context.extensionUri],
      }
    );

    panel.iconPath = this.vscode.Uri.joinPath(this.context.extensionUri, "assets", "icon.svg");
    panel.webview.html = this.getHtmlForOverview(panel.webview);

    panel.webview.onDidReceiveMessage(msg => this.handleWebviewMessage(msg, panel));

    panel.onDidDispose(() => {
      this.overviewPanel = null;
    });

    this.overviewPanel = panel;
    return panel;
  }

  buildCsp(webview) {
    return `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} https: data: blob:; script-src 'unsafe-inline' 'unsafe-eval' blob: ${webview.cspSource}; worker-src blob: ${webview.cspSource}; style-src 'unsafe-inline' ${webview.cspSource}; font-src ${webview.cspSource} data:; connect-src ${webview.cspSource} ws: wss: http: https: data: blob:;">`;
  }

  getHtmlForSheet(webview, sheetId, initialQuery = "") {
    const notFound = "<!doctype html><html><body><h2>Cheat sheet not found.</h2></body></html>";
    if (!this.catalog.sheetMap.has(sheetId)) return notFound;
    const sheetFile = path.join(this.context.extensionPath, "sheets", `${sheetId}.html`); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal - path parts come from readdir, constants or validated ids
    if (!fs.existsSync(sheetFile)) return notFound;

    let html = fs.readFileSync(sheetFile, "utf8");

    const assetsUri = webview.asWebviewUri(this.vscode.Uri.joinPath(this.context.extensionUri, "assets")).toString();
    const currentTheme = this.isLightTheme() ? "light" : "dark";
    const safeQuery = JSON.stringify(initialQuery || "");

    html = html.replace(/\.\.\/assets\//g, `${assetsUri}/`);
    html = html.replace(/href=["']\.\.\/index\.html["']/g, 'href="../index.html" id="backToToolbox"');

    const csp = this.buildCsp(webview);
    const themeStyle = this.buildVsCodeThemeStyle();
    const headFlag = `<script>window.__DT_IS_VSCODE__ = true;</script>`;

    const injectedScript = `
    <script>
      (function() {
        const vscode = acquireVsCodeApi();
        window.__DT_VSCODE_API__ = vscode;
        document.documentElement.setAttribute("data-theme", "${currentTheme}");
        document.documentElement.setAttribute("data-vscode-theme", "true");

        function applyQuery(val) {
          if (!val) return;
          const q = document.getElementById("q");
          if (q) {
            q.value = val;
            q.dispatchEvent(new Event("input", { bubbles: true }));
          }
        }

        if (${safeQuery}) {
          if (document.readyState === "loading") {
            window.addEventListener("DOMContentLoaded", () => applyQuery(${safeQuery}));
          } else {
            applyQuery(${safeQuery});
          }
        }

        window.addEventListener("message", event => {
          const msg = event.data;
          if (!msg) return;
          if (msg.command === "setTheme") {
            document.documentElement.setAttribute("data-theme", msg.theme);
          } else if (msg.command === "setQuery") {
            applyQuery(msg.query);
          }
        });

        document.addEventListener("click", e => {
          const a = e.target.closest("a[href]");
          if (!a) return;
          const href = a.getAttribute("href");
          if (!href) return;

          if (a.hasAttribute("download") || href.startsWith("blob:") || href.startsWith("data:")) {
            return;
          }
          if (/^https?:\\/\\//i.test(href)) {
            return;
          }

          e.preventDefault();
          e.stopPropagation();

          if (a.id === "backToToolbox" || /(?:^|\\/)index\\.html/.test(href) || /(?:^|\\/)all\\.html/.test(href)) {
            vscode.postMessage({ command: "openOverview" });
            return;
          }

          if (href.startsWith("#")) {
            const frag = href.slice(1);
            if (!frag || frag.toLowerCase() === "top") {
              window.scrollTo({ top: 0, behavior: "smooth" });
              return;
            }
            const decoded = decodeURIComponent(frag);
            const target = document.getElementById(frag) || document.getElementById(decoded);
            if (target) {
              target.scrollIntoView({ behavior: "smooth", block: "start" });
            }
            return;
          }

          const sheetMatch = /(?:^|\\/|sheets\\/)([^\\/.?#]+)\\.html(?:\\?q=([^#]*))?/.exec(href);
          if (sheetMatch && !/toolbox|index|all/.test(sheetMatch[1])) {
            vscode.postMessage({
              command: "openSheet",
              id: sheetMatch[1],
              query: sheetMatch[2] ? decodeURIComponent(sheetMatch[2]) : "",
            });
            return;
          }

          const toolMatch = /toolbox\\.html(?:#([^?]+))?/.exec(href);
          if (toolMatch) {
            vscode.postMessage({ command: "openTool", id: toolMatch[1] || "" });
            return;
          }
        });
      })();
    </script>
    `;

    if (html.includes("<head>")) {
      html = html.replace("<head>", `<head>${csp}${themeStyle}${headFlag}`); // nosemgrep: javascript.lang.security.audit.unknown-value-with-script-tag.unknown-value-with-script-tag - inserts the extension's own CSP and theme markup
    } else {
      html = csp + themeStyle + headFlag + html;
    }

    if (html.includes("</body>")) {
      html = html.replace("</body>", `${injectedScript}</body>`);
    } else {
      html += injectedScript;
    }

    return html;
  }

  getHtmlForToolbox(webview, initialToolId = "", initialInput = "") {
    const toolboxFile = path.join(this.context.extensionPath, "toolbox.html");
    let html = fs.readFileSync(toolboxFile, "utf8");

    const assetsUri = webview.asWebviewUri(this.vscode.Uri.joinPath(this.context.extensionUri, "assets")).toString();
    const catalogUri = webview.asWebviewUri(this.vscode.Uri.joinPath(this.context.extensionUri, "catalog.js")).toString();
    const currentTheme = this.isLightTheme() ? "light" : "dark";
    const safeInitialTool = sanitizeToolId(initialToolId);
    const relayBase = this.natsRelay.baseUrl;

    html = html.replace(/href=["']assets\//g, `href="${assetsUri}/`);
    html = html.replace(/src=["']assets\//g, `src="${assetsUri}/`);
    html = html.replace(/src=["']catalog\.js["']/g, `src="${catalogUri}"`);
    html = html.replace(/navigator\.serviceWorker\.register\([^)]+\)/g, "Promise.resolve()");

    const csp = this.buildCsp(webview);
    const themeStyle = this.buildVsCodeThemeStyle();

    const headScript = `<script>
      window.__DT_IS_VSCODE__ = true;
      ${safeInitialTool ? `
      window.__DT_HASH__ = "#${safeInitialTool}";
      try { history.replaceState(null, "", "#${safeInitialTool}"); } catch (_) {}
      try { location.hash = "#${safeInitialTool}"; } catch (_) {}
      ` : ""}
      ${initialInput ? `window.__DT_INITIAL_INPUT__ = ${JSON.stringify(initialInput)};` : ""}
      ${relayBase ? `window.__DT_NATS_PROXY_BASE__ = ${JSON.stringify(relayBase)};` : ""}
    </script>`;

    const injectedScript = `
    <script>
      (function() {
        const vscode = acquireVsCodeApi();
        window.__DT_VSCODE_API__ = vscode;

        // Default to VS Code color theme; allow cycling between vscode / dark / light
        let vsThemeMode = "vscode";
        try { vsThemeMode = localStorage.getItem("dt-vscode-theme") || "vscode"; } catch (_) {}

        function applyVsThemeMode() {
          if (vsThemeMode === "vscode") {
            document.documentElement.setAttribute("data-vscode-theme", "true");
            document.documentElement.setAttribute("data-theme", "${currentTheme}");
          } else {
            document.documentElement.removeAttribute("data-vscode-theme");
            document.documentElement.setAttribute("data-theme", vsThemeMode);
          }
          const btn = document.getElementById("themeBtn");
          if (btn) btn.textContent = "theme: " + vsThemeMode;
        }

        applyVsThemeMode();

        if (window.DevTheme) {
          window.DevTheme.get = () => vsThemeMode;
          window.DevTheme.set = p => {
            vsThemeMode = p;
            try { localStorage.setItem("dt-vscode-theme", p); } catch (_) {}
            applyVsThemeMode();
          };
          window.DevTheme.cycle = () => {
            const next = { vscode: "dark", dark: "light", light: "vscode" }[vsThemeMode] || "vscode";
            window.DevTheme.set(next);
            return next;
          };
          window.addEventListener("DOMContentLoaded", () => {
            const btn = document.getElementById("themeBtn");
            if (btn) btn.textContent = "theme: " + vsThemeMode;
          });
        }

        // Sandboxed VS Code webviews lack allow-modals, so native confirm/prompt return false/null.
        window.confirm = function() { return true; };
        window.prompt = function(_msg, def) { return def || "Profile " + new Date().toLocaleTimeString(); };

        // Lazy NATS relay startup when connecting to nats:// or tcp:// endpoints
        let relaySeq = 0;
        const relayWaiters = new Map();
        function ensureNatsRelay() {
          if (window.__DT_NATS_PROXY_BASE__) return Promise.resolve(window.__DT_NATS_PROXY_BASE__);
          return new Promise((resolve, reject) => {
            const requestId = ++relaySeq;
            relayWaiters.set(requestId, { resolve, reject });
            vscode.postMessage({ command: "ensureNatsRelay", requestId });
          });
        }

        if (window.DT && window.DT.lib && window.DT.lib.NatsClient) {
          const origConnect = window.DT.lib.NatsClient.prototype.connect;
          window.DT.lib.NatsClient.prototype.connect = async function(url, o = {}) {
            if (/^(?:nats|tcp):\\/\\//i.test(String(url || "").trim())) {
              const baseUrl = await ensureNatsRelay();
              window.__DT_NATS_PROXY_BASE__ = baseUrl;
            }
            return origConnect.call(this, url, o);
          };
        }

        function navigateHash(href) {
          const h = href.startsWith("#") ? href : "#" + href;
          window.__DT_HASH__ = h;
          try { history.replaceState(null, "", h); } catch (_) {}
          try { if (location.hash !== h) location.hash = h; } catch (_) {}
          window.dispatchEvent(new HashChangeEvent("hashchange"));
          const toolId = h.slice(1).split("?")[0];
          if (toolId) {
            vscode.postMessage({ command: "toolChanged", id: toolId });
          }
        }

        function navigateUrl(href) {
          if (!href) return;
          if (href.startsWith("#")) {
            navigateHash(href);
            return;
          }
          const sheetMatch = /(?:^|\\/)sheets\\/([^.?#]+)\\.html(?:\\?q=([^#]*))?/.exec(href);
          if (sheetMatch) {
            vscode.postMessage({
              command: "openSheet",
              id: sheetMatch[1],
              query: sheetMatch[2] ? decodeURIComponent(sheetMatch[2]) : "",
            });
            return;
          }
          if (/(?:^|\\/)(?:index|all)\\.html/.test(href)) {
            vscode.postMessage({ command: "openOverview" });
            return;
          }
        }

        if (window.DT) {
          window.DT.route = function() {
            const raw = (window.__DT_HASH__ || location.hash || "").replace(/^#/, "");
            const i = raw.indexOf("?");
            return {
              id: i < 0 ? raw : raw.slice(0, i),
              params: new URLSearchParams(i < 0 ? "" : raw.slice(i + 1)),
            };
          };
          window.DT.navigate = navigateUrl;
          window.DT.download = function(name, content) {
            if (content instanceof Uint8Array || content instanceof ArrayBuffer) {
              const bytes = Array.from(content instanceof Uint8Array ? content : new Uint8Array(content));
              vscode.postMessage({ command: "download", name, bytes });
            } else {
              vscode.postMessage({ command: "download", name, content: String(content ?? "") });
            }
          };
        }

        if ("${safeInitialTool}") {
          location.hash = "#${safeInitialTool}";
          window.__DT_HASH__ = "#${safeInitialTool}";
        }
        if (window.__DT_INITIAL_INPUT__ && window.DT) {
          window.DT.pending = window.__DT_INITIAL_INPUT__;
          delete window.__DT_INITIAL_INPUT__;
        }

        window.addEventListener("message", event => {
          const msg = event.data;
          if (!msg) return;
          if (msg.command === "setTool" && msg.toolId) {
            navigateHash("#" + msg.toolId);
          } else if (msg.command === "setTheme") {
            if (vsThemeMode === "vscode") {
              document.documentElement.setAttribute("data-theme", msg.theme);
            }
          } else if (msg.command === "natsRelayReady") {
            window.__DT_NATS_PROXY_BASE__ = msg.baseUrl;
            const w = relayWaiters.get(msg.requestId);
            if (w) {
              relayWaiters.delete(msg.requestId);
              w.resolve(msg.baseUrl);
            }
          } else if (msg.command === "natsRelayError") {
            const w = relayWaiters.get(msg.requestId);
            if (w) {
              relayWaiters.delete(msg.requestId);
              w.reject(new Error(msg.error || "Failed to start NATS relay"));
            }
          }
        });

        document.addEventListener("click", e => {
          const a = e.target.closest("a[href]");
          if (!a) return;
          const href = a.getAttribute("href");
          if (!href) return;

          if (a.hasAttribute("download") || href.startsWith("blob:") || href.startsWith("data:")) {
            return;
          }
          if (/^https?:\\/\\//i.test(href)) {
            return;
          }

          e.preventDefault();
          e.stopPropagation();

          const side = document.getElementById("side");
          const mToggle = document.getElementById("mToggle");
          if (side && side.classList.contains("open") && a.closest("#side")) {
            side.classList.remove("open");
            if (mToggle) mToggle.setAttribute("aria-expanded", "false");
          }

          navigateUrl(href);
        });
      })();
    </script>
    `;

    if (html.includes("<head>")) {
      html = html.replace("<head>", `<head>${csp}${themeStyle}${headScript}`);
    } else {
      html = csp + themeStyle + headScript + html;
    }

    if (html.includes("</body>")) {
      html = html.replace("</body>", `${injectedScript}</body>`);
    } else {
      html += injectedScript;
    }

    return html;
  }

  getHtmlForOverview(webview) {
    const allFile = path.join(this.context.extensionPath, "all.html");
    let html = fs.readFileSync(allFile, "utf8");

    const assetsUri = webview.asWebviewUri(this.vscode.Uri.joinPath(this.context.extensionUri, "assets")).toString();
    const sheetsUri = webview.asWebviewUri(this.vscode.Uri.joinPath(this.context.extensionUri, "sheets")).toString();
    const catalogUri = webview.asWebviewUri(this.vscode.Uri.joinPath(this.context.extensionUri, "catalog.js")).toString();
    const currentTheme = this.isLightTheme() ? "light" : "dark";

    html = html.replace(/href=["']assets\//g, `href="${assetsUri}/`);
    html = html.replace(/src=["']assets\//g, `src="${assetsUri}/`);
    html = html.replace(/src=["']catalog\.js["']/g, `src="${catalogUri}"`);
    html = html.replace(/fetch\(`sheets\/\$\{s\.id\}\.html`\)/g, `fetch(\`${sheetsUri}/\${s.id}.html\`)`);
    html = html.replace(/if \(a\) location\.href = a\.href;/g, "if (a) a.click();");
    html = html.replace(/navigator\.serviceWorker\.register\([^)]+\)/g, "Promise.resolve()");

    const csp = this.buildCsp(webview);
    const themeStyle = this.buildVsCodeThemeStyle();
    const headFlag = `<script>window.__DT_IS_VSCODE__ = true;</script>`;

    const injectedScript = `
    <script>
      (function() {
        const vscode = acquireVsCodeApi();
        window.__DT_VSCODE_API__ = vscode;
        document.documentElement.setAttribute("data-theme", "${currentTheme}");
        document.documentElement.setAttribute("data-vscode-theme", "true");

        window.addEventListener("message", event => {
          const msg = event.data;
          if (msg && msg.command === "setTheme") {
            document.documentElement.setAttribute("data-theme", msg.theme);
          }
        });

        document.addEventListener("click", e => {
          const a = e.target.closest("a[href]");
          if (!a) return;
          const href = a.getAttribute("href");
          if (!href) return;

          if (/^https?:\\/\\//i.test(href)) {
            return;
          }

          e.preventDefault();
          e.stopPropagation();

          if (href.startsWith("#")) {
            const frag = href.slice(1);
            const target = document.getElementById(frag);
            if (target) {
              target.scrollIntoView({ behavior: "smooth", block: "start" });
            }
            return;
          }

          const sheetMatch = /(?:^|\\/)sheets\\/([^.?#]+)\\.html(?:\\?q=([^#]*))?/.exec(href);
          if (sheetMatch) {
            vscode.postMessage({
              command: "openSheet",
              id: sheetMatch[1],
              query: sheetMatch[2] ? decodeURIComponent(sheetMatch[2]) : "",
            });
            return;
          }

          const toolMatch = /(?:^|\\/)toolbox\\.html(?:#([^?]+))?/.exec(href);
          if (toolMatch) {
            vscode.postMessage({
              command: "openTool",
              id: toolMatch[1] || "",
            });
            return;
          }
        });
      })();
    </script>
    `;

    if (html.includes("<head>")) {
      html = html.replace("<head>", `<head>${csp}${themeStyle}${headFlag}`); // nosemgrep: javascript.lang.security.audit.unknown-value-with-script-tag.unknown-value-with-script-tag - inserts the extension's own CSP and theme markup
    } else {
      html = csp + themeStyle + headFlag + html;
    }

    if (html.includes("</body>")) {
      html = html.replace("</body>", `${injectedScript}</body>`);
    } else {
      html += injectedScript;
    }

    return html;
  }
}

module.exports = {
  WebviewManager,
};
