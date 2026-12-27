const path = require("path");
const vscode = require("vscode");
const { loadCatalog } = require("./catalog-loader");
const { WebviewManager } = require("./webview-manager");
const { FavoritesStore, GroupStateStore, SheetsTreeProvider, ToolsTreeProvider, FavoritesTreeProvider } = require("./tree-providers");
const { EnvironmentTreeProvider } = require("./env-tree-provider");
const { PortForwardManager } = require("./port-forward-manager");
const { createDevToolsHoverProvider } = require("./hover-provider");
const { createK8sSecretCodeLensProvider } = require("./k8s-secret-codelens");
const editorCommands = require("./editor-commands");

function extractId(arg, kind) {
  if (typeof arg === "string") return arg;
  if (arg && typeof arg === "object") {
    if (kind === "sheet" && arg.sheet && typeof arg.sheet.id === "string") return arg.sheet.id;
    if (kind === "tool" && arg.tool && typeof arg.tool.id === "string") return arg.tool.id;
  }
  return "";
}

let activeWebviewManager = null;

function activate(context) {
  const catalog = loadCatalog(context.extensionPath);
  const outputChannel = vscode.window.createOutputChannel("Dev Tools");
  context.subscriptions.push(outputChannel);

  // Track the most recently focused text editor so webviews can insert output back into it
  let lastActiveTextEditor = vscode.window.activeTextEditor || null;
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(editor => {
      if (editor) lastActiveTextEditor = editor;
    })
  );

  // Tree View Data Stores
  const favoritesStore = new FavoritesStore(context);
  const groupStateStore = new GroupStateStore(context);
  const sheetsProvider = new SheetsTreeProvider(vscode, catalog, favoritesStore, groupStateStore);
  const toolsProvider = new ToolsTreeProvider(vscode, catalog, favoritesStore, groupStateStore);
  const favoritesProvider = new FavoritesTreeProvider(vscode, catalog, favoritesStore);

  const refreshAllViews = () => {
    favoritesProvider.refresh();
    sheetsProvider.refresh();
    toolsProvider.refresh();
  };

  let envProvider = null;
  let refreshStatusBar = () => {};

  const webviewManager = new WebviewManager(vscode, context, catalog, {
    outputChannel,
    onFavoriteChanged: async (favKey, favored) => {
      if (favored) await favoritesStore.add(favKey);
      else await favoritesStore.remove(favKey);
      refreshAllViews();
    },
    onInsertIntoEditor: async (text) => {
      await editorCommands.insertTextIntoEditor(vscode, text, lastActiveTextEditor);
    },
    onEnvironmentChanged: () => {
      if (envProvider) envProvider.refresh();
      refreshStatusBar();
    },
  });
  activeWebviewManager = webviewManager;
  context.subscriptions.push({ dispose: () => webviewManager.dispose() });

  const portForwardManager = new PortForwardManager(outputChannel);
  context.subscriptions.push(portForwardManager);

  envProvider = new EnvironmentTreeProvider(vscode, {
    clusterManager: webviewManager.clusterManager,
    helmManager: webviewManager.helmManager,
    zarfManager: webviewManager.zarfManager,
    servicesManager: webviewManager.servicesManager,
    portForwardManager,
  });
  context.subscriptions.push(portForwardManager.onDidChange(() => envProvider.refresh()));

  const sheetsView = vscode.window.createTreeView("dev-tools.sheetsView", { treeDataProvider: sheetsProvider });
  const toolsView = vscode.window.createTreeView("dev-tools.toolsView", { treeDataProvider: toolsProvider });
  const favoritesView = vscode.window.createTreeView("dev-tools.favoritesView", { treeDataProvider: favoritesProvider });
  const environmentView = vscode.window.createTreeView("dev-tools.environmentView", { treeDataProvider: envProvider });

  const wireGroupState = (view) => {
    context.subscriptions.push(
      view.onDidExpandElement(e => {
        if (e.element && e.element.stateKey) groupStateStore.setExpanded(e.element.stateKey, true);
      }),
      view.onDidCollapseElement(e => {
        if (e.element && e.element.stateKey) groupStateStore.setExpanded(e.element.stateKey, false);
      })
    );
  };
  wireGroupState(sheetsView);
  wireGroupState(toolsView);
  context.subscriptions.push(sheetsView, toolsView, favoritesView, environmentView);

  // Native Hover Decoders (JWT, Unix Timestamps, UUID v7, ULID, CIDR, Cron, Base64, Hex)
  context.subscriptions.push(
    vscode.languages.registerHoverProvider({ scheme: "*" }, createDevToolsHoverProvider(vscode))
  );

  // Kubernetes Secret YAML CodeLens (Base64 preview & in-place decode/encode)
  if (vscode.languages && typeof vscode.languages.registerCodeLensProvider === "function") {
    context.subscriptions.push(
      vscode.languages.registerCodeLensProvider(
        [{ language: "yaml" }, { pattern: "**/*.{yml,yaml}" }],
        createK8sSecretCodeLensProvider(vscode)
      )
    );
  }

  // Native Status Bar Items
  const launcherStatusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 95);
  launcherStatusItem.text = "$(tools) Dev Tools";
  launcherStatusItem.tooltip = "Search Dev Tools & Cheat Sheets";
  launcherStatusItem.command = "dev-tools.search";

  const kubeStatusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 94);
  kubeStatusItem.tooltip = "Active Kubernetes Context (click to switch)";
  kubeStatusItem.command = "dev-tools.switchKubeContext";

  refreshStatusBar = async () => {
    const show = vscode.workspace.getConfiguration("dev-tools").get("showStatusBar", true);
    if (!show) {
      launcherStatusItem.hide();
      kubeStatusItem.hide();
      return;
    }
    launcherStatusItem.show();
    try {
      const ctxRes = await webviewManager.helmManager.listContexts();
      if (ctxRes.ok && ctxRes.currentContext) {
        kubeStatusItem.text = `$(server-environment) ${ctxRes.currentContext}`;
        kubeStatusItem.show();
      } else {
        kubeStatusItem.hide();
      }
    } catch (_) {
      kubeStatusItem.hide();
    }
  };
  context.subscriptions.push(
    launcherStatusItem,
    kubeStatusItem,
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration("dev-tools.showStatusBar")) {
        refreshStatusBar();
      }
    })
  );
  refreshStatusBar();

  // Tree view refresh & favorite commands
  context.subscriptions.push(
    vscode.commands.registerCommand("dev-tools.refreshSheets", () => sheetsProvider.refresh()),
    vscode.commands.registerCommand("dev-tools.refreshTools", () => toolsProvider.refresh()),
    vscode.commands.registerCommand("dev-tools.refreshFavorites", () => favoritesProvider.refresh()),
    vscode.commands.registerCommand("dev-tools.refreshEnvironment", () => {
      envProvider.refresh();
      refreshStatusBar();
    }),
    vscode.commands.registerCommand("dev-tools.showOutput", () => outputChannel.show(true)),
    vscode.commands.registerCommand("dev-tools.favoriteItem", async (item) => {
      const key = item && item.favKey;
      if (!key) return;
      await favoritesStore.add(key);
      refreshAllViews();
    }),
    vscode.commands.registerCommand("dev-tools.unfavoriteItem", async (item) => {
      const key = item && item.favKey;
      if (!key) return;
      await favoritesStore.remove(key);
      refreshAllViews();
    })
  );

  // Command: Open Toolbox
  context.subscriptions.push(
    vscode.commands.registerCommand("dev-tools.openToolbox", (toolArg) => {
      webviewManager.openToolbox(extractId(toolArg, "tool"));
    })
  );

  // Command: Open All Tools & Sheets Overview
  context.subscriptions.push(
    vscode.commands.registerCommand("dev-tools.openOverview", () => {
      webviewManager.openOverview();
    })
  );

  // Command: Open Cheat Sheet
  context.subscriptions.push(
    vscode.commands.registerCommand("dev-tools.openSheet", async (sheetArg, queryArg) => {
      const sheetId = extractId(sheetArg, "sheet");
      const query = typeof queryArg === "string" ? queryArg : "";
      if (!sheetId) {
        const items = catalog.sheets.map(s => ({
          label: s.title,
          description: s.group,
          detail: s.blurb,
          id: s.id,
        }));
        const picked = await vscode.window.showQuickPick(items, {
          placeHolder: "Select a cheat sheet to open",
          matchOnDescription: true,
          matchOnDetail: true,
        });
        if (picked) {
          webviewManager.openSheet(picked.id);
        }
        return;
      }
      webviewManager.openSheet(sheetId, query);
    }),
    vscode.commands.registerCommand("dev-tools.openSheetBeside", (sheetArg) => {
      const sheetId = extractId(sheetArg, "sheet");
      if (sheetId) webviewManager.openSheet(sheetId, "", { viewColumn: vscode.ViewColumn.Beside });
    })
  );

  // Command: Open Tool
  context.subscriptions.push(
    vscode.commands.registerCommand("dev-tools.openTool", async (toolArg) => {
      const toolId = extractId(toolArg, "tool");
      if (!toolId) {
        const items = catalog.tools.map(t => ({
          label: t.title,
          description: t.group,
          detail: t.blurb,
          id: t.id,
        }));
        const picked = await vscode.window.showQuickPick(items, {
          placeHolder: "Select a developer tool to open",
          matchOnDescription: true,
          matchOnDetail: true,
        });
        if (picked) {
          webviewManager.openToolbox(picked.id);
        }
        return;
      }
      webviewManager.openToolbox(toolId);
    }),
    vscode.commands.registerCommand("dev-tools.openToolBeside", (toolArg) => {
      const toolId = extractId(toolArg, "tool");
      if (toolId) webviewManager.openToolbox(toolId, { viewColumn: vscode.ViewColumn.Beside });
    })
  );

  // Command: Search Everything
  context.subscriptions.push(
    vscode.commands.registerCommand("dev-tools.search", async () => {
      const sheetItems = catalog.sheets.map(s => ({
        label: `$(book) ${s.title}`,
        description: `[Cheat Sheet] ${s.group}`,
        detail: s.blurb,
        type: "sheet",
        id: s.id,
      }));
      const toolItems = catalog.tools.map(t => ({
        label: `$(tools) ${t.title}`,
        description: `[Tool] ${t.group}`,
        detail: t.blurb,
        type: "tool",
        id: t.id,
      }));

      const allItems = [...toolItems, ...sheetItems];
      const picked = await vscode.window.showQuickPick(allItems, {
        placeHolder: "Search cheat sheets and developer tools...",
        matchOnDescription: true,
        matchOnDetail: true,
      });

      if (picked) {
        if (picked.type === "sheet") {
          webviewManager.openSheet(picked.id);
        } else {
          webviewManager.openToolbox(picked.id);
        }
      }
    })
  );

  // Native Kubernetes / Docker / Helm Environment Commands
  const runDockerAction = async (item, action) => {
    const name = item && item.container && item.container.name;
    if (!name) return;
    outputChannel.appendLine(`\n--- Docker ${action}: ${name} ---`);
    if (action === "logs") outputChannel.show(true);
    try {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Docker ${action}: ${name}`,
        },
        async () => {
          await webviewManager.servicesManager.dockerContainerAction({
            name,
            action,
            onLog: text => outputChannel.append(text),
          });
        }
      );
      if (action !== "logs") {
        vscode.window.setStatusBarMessage(`Dev Tools: Docker ${action} completed for ${name}`, 3000);
        envProvider.refresh();
      }
    } catch (err) {
      vscode.window.showErrorMessage(`Dev Tools: Docker ${action} failed - ${err.message}`);
    }
  };

  context.subscriptions.push(
    vscode.commands.registerCommand("dev-tools.switchKubeContext", async () => {
      const ctxRes = await webviewManager.helmManager.listContexts();
      if (!ctxRes.ok || !ctxRes.contexts.length) {
        vscode.window.showWarningMessage("Dev Tools: No kubectl contexts found.");
        return;
      }
      const items = ctxRes.contexts.map(c => ({
        label: c === ctxRes.currentContext ? `$(check) ${c}` : c,
        description: c === ctxRes.currentContext ? "current" : (c.startsWith("kind-") ? "kind" : ""),
        contextName: c,
      }));
      const picked = await vscode.window.showQuickPick(items, {
        placeHolder: "Select Kubernetes context",
      });
      if (!picked || picked.contextName === ctxRes.currentContext) return;
      try {
        await webviewManager.zarfManager.useContext(picked.contextName);
        vscode.window.setStatusBarMessage(`Dev Tools: Switched kubectl context to ${picked.contextName}`, 3000);
        envProvider.refresh();
        refreshStatusBar();
      } catch (err) {
        vscode.window.showErrorMessage(`Dev Tools: Failed to switch context - ${err.message}`);
      }
    }),
    vscode.commands.registerCommand("dev-tools.env.useContext", async (item) => {
      const ctxName = item && item.contextName;
      if (!ctxName) return;
      try {
        await webviewManager.zarfManager.useContext(ctxName);
        vscode.window.setStatusBarMessage(`Dev Tools: Switched kubectl context to ${ctxName}`, 3000);
        envProvider.refresh();
        refreshStatusBar();
      } catch (err) {
        vscode.window.showErrorMessage(`Dev Tools: Failed to switch context - ${err.message}`);
      }
    }),
    vscode.commands.registerCommand("dev-tools.env.zarfInit", async (item) => {
      let ctxName = item && item.contextName;
      if (!ctxName) {
        const zCtxRes = await webviewManager.zarfManager.listContexts();
        if (!zCtxRes.ok || !zCtxRes.contexts.length) {
          vscode.window.showWarningMessage("Dev Tools: No Kubernetes contexts found.");
          return;
        }
        const picked = await vscode.window.showQuickPick(
          zCtxRes.contexts.map(c => ({
            label: c.name,
            description: c.initialized ? "already initialized" : "not initialized",
            contextName: c.name,
          })),
          { placeHolder: "Select Kubernetes context to initialize with Zarf" }
        );
        if (!picked) return;
        ctxName = picked.contextName;
      }

      const mode = await vscode.window.showQuickPick(
        [
          { label: "$(shield) Standard Zarf Init", description: "Internal registry + agent (default)", components: [] },
          { label: "$(git-branch) Zarf Init + Git Server", description: "Includes Gitea git-server component", components: ["git-server"] },
        ],
        { placeHolder: `Initialize Zarf on "${ctxName}"` }
      );
      if (!mode) return;

      outputChannel.appendLine(`\n--- Zarf Init -> ${ctxName} ---`);
      outputChannel.show(true);
      try {
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Initializing Zarf on "${ctxName}"...`,
          },
          async () => {
            await webviewManager.zarfManager.initCluster({
              context: ctxName,
              components: mode.components,
              onLog: text => outputChannel.append(text),
            });
          }
        );
        envProvider.refresh();
        refreshStatusBar();
        vscode.window.showInformationMessage(`Dev Tools: Zarf initialized on "${ctxName}".`);
      } catch (err) {
        vscode.window.showErrorMessage(`Dev Tools: Zarf init failed - ${err.message}`);
      }
    }),
    vscode.commands.registerCommand("dev-tools.env.deleteKindCluster", async (item) => {
      let clusterName = item && item.kindClusterName;
      if (!clusterName && item && typeof item.contextName === "string" && item.contextName.startsWith("kind-")) {
        clusterName = item.contextName.slice(5);
      }
      if (!clusterName) {
        const clRes = await webviewManager.clusterManager.listClusters();
        if (!clRes.ok || !clRes.clusters.length) {
          vscode.window.showWarningMessage("Dev Tools: No kind clusters found.");
          return;
        }
        const picked = await vscode.window.showQuickPick(
          clRes.clusters.map(c => ({
            label: c.name,
            description: `${c.nodes.length} node(s)${c.isCurrent ? " · active" : ""}`,
            clusterName: c.name,
          })),
          { placeHolder: "Select kind cluster to delete" }
        );
        if (!picked) return;
        clusterName = picked.clusterName;
      }

      const confirmed = await webviewManager.confirmDestructive(
        `Delete kind cluster "${clusterName}"? This permanently removes the cluster and its Docker nodes.`,
        "Delete Cluster"
      );
      if (!confirmed) return;

      outputChannel.appendLine(`\n--- Delete kind cluster: ${clusterName} ---`);
      try {
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Deleting kind cluster "${clusterName}"...`,
          },
          async () => {
            await webviewManager.clusterManager.deleteCluster(clusterName);
          }
        );
        outputChannel.appendLine(`Deleted cluster "${clusterName}".`);
        vscode.window.setStatusBarMessage(`Dev Tools: Deleted kind cluster "${clusterName}"`, 3000);
        envProvider.refresh();
        refreshStatusBar();
      } catch (err) {
        vscode.window.showErrorMessage(`Dev Tools: Failed to delete kind cluster "${clusterName}" - ${err.message}`);
      }
    }),
    vscode.commands.registerCommand("dev-tools.env.installPeriscope", async (item) => {
      let ctxName = item && item.contextName;
      let isZarfInit = item && typeof item.zarfInitialized === "boolean" ? item.zarfInitialized : null;

      if (!ctxName) {
        const zCtxRes = await webviewManager.zarfManager.listContexts();
        if (!zCtxRes.ok || !zCtxRes.contexts.length) {
          vscode.window.showWarningMessage("Dev Tools: No Kubernetes contexts found.");
          return;
        }
        const pickedCtx = await vscode.window.showQuickPick(
          zCtxRes.contexts.map(c => ({
            label: c.name,
            description: `${c.isCurrent ? "active · " : ""}${c.initialized ? "Zarf" : "Helm"}`,
            contextName: c.name,
            zarfInitialized: !!c.initialized,
          })),
          { placeHolder: "Select Kubernetes context to install Periscope into" }
        );
        if (!pickedCtx) return;
        ctxName = pickedCtx.contextName;
        isZarfInit = pickedCtx.zarfInitialized;
      } else if (isZarfInit === null) {
        const zCtxRes = await webviewManager.zarfManager.listContexts();
        const match = zCtxRes.ok && zCtxRes.contexts.find(c => c.name === ctxName);
        isZarfInit = !!(match && match.initialized);
      }

      let useZarf = !!isZarfInit;
      let zarfPackageSource = "";

      if (useZarf) {
        const cfg = vscode.workspace.getConfiguration("dev-tools");
        zarfPackageSource = String(cfg.get("periscopeZarfPackage", "") || "").trim();

        if (!zarfPackageSource) {
          const workspaceDirs = (vscode.workspace.workspaceFolders || []).map(f => f.uri.fsPath);
          const localPkgs = webviewManager.zarfManager.findLocalPeriscopePackages(workspaceDirs);
          const pickItems = [
            ...localPkgs.map(p => ({
              label: `$(package) ${path.basename(p)}`,
              description: "Local Zarf package (cached)",
              detail: p,
              mode: "direct",
              source: p,
            })),
            {
              label: "$(cloud-download) Periscope v1.4.4 Zarf Package (Standard)",
              description: "GitHub Release · 347 MB",
              detail: "https://github.com/jdmldm1/Periscope/releases/download/v1.4.4/zarf-package-periscope-amd64-1.4.4.tar.zst",
              mode: "direct",
              source: "https://github.com/jdmldm1/Periscope/releases/download/v1.4.4/zarf-package-periscope-amd64-1.4.4.tar.zst",
            },
            {
              label: "$(cloud-download) Periscope v1.4.4 Zarf Package (Airgap Lite)",
              description: "GitHub Release · 418 MB",
              detail: "https://github.com/jdmldm1/Periscope/releases/download/v1.4.4/zarf-package-periscope-airgap-lite-amd64-1.4.4.tar.zst",
              mode: "direct",
              source: "https://github.com/jdmldm1/Periscope/releases/download/v1.4.4/zarf-package-periscope-airgap-lite-amd64-1.4.4.tar.zst",
            },
            {
              label: "$(folder-opened) Browse for local Periscope Zarf package (.tar.zst)...",
              description: "Select file on disk",
              mode: "browse",
            },
            {
              label: "$(globe) Enter Zarf OCI package URL or path...",
              description: "e.g. oci://ghcr.io/jdmldm1/packages/periscope:latest",
              mode: "input",
            },
            {
              label: "$(package) Install with Helm instead (v1.4.4)",
              description: "periscope-0.4.4.tgz (GitHub Release)",
              mode: "helm",
            },
          ];

          const choice = await vscode.window.showQuickPick(pickItems, {
            placeHolder: `"${ctxName}" is Zarf-initialized — select Periscope Zarf package source`,
            matchOnDescription: true,
            matchOnDetail: true,
          });
          if (!choice) return;

          if (choice.mode === "helm") {
            useZarf = false;
          } else if (choice.mode === "direct") {
            zarfPackageSource = choice.source;
          } else if (choice.mode === "browse") {
            const uris = await vscode.window.showOpenDialog({
              canSelectMany: false,
              filters: { "Zarf Package": ["zst", "tar.zst", "tar"] },
              openLabel: "Select Periscope Zarf Package",
            });
            if (!uris || !uris[0]) return;
            zarfPackageSource = uris[0].fsPath;
          } else if (choice.mode === "input") {
            const entered = await vscode.window.showInputBox({
              prompt: "Enter Periscope Zarf package OCI URL or local path",
              placeHolder: "oci://ghcr.io/jdmldm1/packages/periscope:latest",
              ignoreFocusOut: true,
            });
            if (!entered || !entered.trim()) return;
            zarfPackageSource = entered.trim();
          }

          if (useZarf && zarfPackageSource) {
            const saveChoice = await vscode.window.showInformationMessage(
              `Save "${zarfPackageSource}" as your default Periscope Zarf package?`,
              "Save Default",
              "Just This Once"
            );
            if (saveChoice === "Save Default") {
              await cfg.update("periscopeZarfPackage", zarfPackageSource, vscode.ConfigurationTarget.Global);
            }
          }
        }
      }

      const methodLabel = useZarf ? "Zarf" : "Helm";
      outputChannel.appendLine(`\n--- Quick Install Periscope (${methodLabel}) -> ${ctxName} ---`);
      outputChannel.show(true);

      try {
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Installing Periscope into "${ctxName}" via ${methodLabel}...`,
          },
          async () => {
            if (useZarf) {
              let deploySource = zarfPackageSource;
              if (/^https?:\/\//i.test(deploySource)) {
                deploySource = await webviewManager.servicesManager.downloadZarfPackageToCache(
                  deploySource,
                  text => outputChannel.append(text)
                );
              }
              await webviewManager.zarfManager.deployPackageToContext({
                context: ctxName,
                source: deploySource,
                onLog: text => outputChannel.append(text),
              });
            } else {
              const cfg = vscode.workspace.getConfiguration("dev-tools");
              const chart = String(cfg.get("periscopeHelmChart", "https://github.com/jdmldm1/Periscope/releases/download/v1.4.4/periscope-0.4.4.tgz") || "").trim();
              const version = String(cfg.get("periscopeHelmVersion", "") || "").trim();
              await webviewManager.servicesManager.installPeriscope({
                chart,
                namespace: "periscope",
                version,
                serviceType: "NodePort",
                nodePort: 30080,
                kubeContext: ctxName,
                onLog: text => outputChannel.append(text),
              });
            }
          }
        );

        envProvider.refresh();
        refreshStatusBar();

        const nextAction = await vscode.window.showInformationMessage(
          `Dev Tools: Periscope installed on "${ctxName}" via ${methodLabel}.`,
          "Port-Forward (8080 → 3001)"
        );
        if (nextAction === "Port-Forward (8080 → 3001)") {
          const term = vscode.window.createTerminal(`Periscope (${ctxName})`);
          term.show();
          term.sendText(`kubectl --context "${ctxName}" port-forward -n periscope svc/periscope 8080:3001`);
        }
      } catch (err) {
        const picked = await vscode.window.showErrorMessage(
          `Dev Tools: Periscope ${methodLabel} install failed - ${err.message}`,
          "Open Output",
          "Periscope Settings"
        );
        if (picked === "Open Output") outputChannel.show(true);
        else if (picked === "Periscope Settings") {
          vscode.commands.executeCommand("workbench.action.openSettings", "dev-tools.periscope");
        }
      }
    }),
    vscode.commands.registerCommand("dev-tools.env.dockerStart", item => runDockerAction(item, "start")),
    vscode.commands.registerCommand("dev-tools.env.dockerStop", item => runDockerAction(item, "stop")),
    vscode.commands.registerCommand("dev-tools.env.dockerRestart", item => runDockerAction(item, "restart")),
    vscode.commands.registerCommand("dev-tools.env.dockerLogs", item => runDockerAction(item, "logs")),
    vscode.commands.registerCommand("dev-tools.env.helmValues", async (item) => {
      if (!item || !item.release) return;
      try {
        const yaml = await webviewManager.helmManager.getReleaseValues({
          release: item.release.name,
          namespace: item.release.namespace || "default",
          all: true,
          kubeContext: item.kubeContext || "",
        });
        const header = `# Helm values for release "${item.release.name}" (namespace: ${item.release.namespace || "default"})\n`;
        const doc = await vscode.workspace.openTextDocument({ language: "yaml", content: header + yaml });
        await vscode.window.showTextDocument(doc, { preview: true });
      } catch (err) {
        vscode.window.showErrorMessage(`Dev Tools: Failed to read Helm values - ${err.message}`);
      }
    }),
    vscode.commands.registerCommand("dev-tools.env.helmManifest", async (item) => {
      if (!item || !item.release) return;
      try {
        const manifest = await webviewManager.helmManager.getReleaseManifest({
          release: item.release.name,
          namespace: item.release.namespace || "default",
          kubeContext: item.kubeContext || "",
        });
        const doc = await vscode.workspace.openTextDocument({ language: "yaml", content: manifest });
        await vscode.window.showTextDocument(doc, { preview: true });
      } catch (err) {
        vscode.window.showErrorMessage(`Dev Tools: Failed to read Helm manifest - ${err.message}`);
      }
    }),
    vscode.commands.registerCommand("dev-tools.env.helmUninstall", async (item) => {
      if (!item || !item.release) return;
      const name = item.release.name;
      const ns = item.release.namespace || "default";
      const ok = await webviewManager.confirmDestructive(
        `Uninstall Helm release "${name}" from namespace "${ns}"?`,
        "Uninstall"
      );
      if (!ok) return;
      outputChannel.appendLine(`\n--- Helm uninstall: ${name} (${ns}) ---`);
      outputChannel.show(true);
      try {
        await webviewManager.helmManager.uninstall({
          release: name,
          namespace: ns,
          kubeContext: item.kubeContext || "",
          onLog: text => outputChannel.append(text),
        });
        vscode.window.showInformationMessage(`Dev Tools: Uninstalled Helm release "${name}".`);
        envProvider.refresh();
      } catch (err) {
        vscode.window.showErrorMessage(`Dev Tools: Helm uninstall failed - ${err.message}`);
      }
    }),
    vscode.commands.registerCommand("dev-tools.env.podLogs", async (item) => {
      if (!item || !item.pod) return;
      const { name, namespace } = item.pod;
      const res = await portForwardManager.getPodLogs(item.kubeContext || "", namespace, name, 250);
      if (!res.ok) {
        vscode.window.showErrorMessage(`Dev Tools: Failed to read logs for ${name} - ${res.error}`);
        return;
      }
      outputChannel.appendLine(`\n--- Pod logs: ${namespace}/${name} ---`);
      outputChannel.appendLine(res.stdout || "(empty)");
      outputChannel.show(true);
    }),
    vscode.commands.registerCommand("dev-tools.env.podShell", (item) => {
      if (!item || !item.pod) return;
      const { name, namespace } = item.pod;
      const ctxFlag = item.kubeContext ? `--context ${item.kubeContext} ` : "";
      const term = vscode.window.createTerminal(`Shell: ${name}`);
      term.show();
      term.sendText(`kubectl ${ctxFlag}-n ${namespace} exec -it ${name} -- /bin/sh`);
    }),
    vscode.commands.registerCommand("dev-tools.env.startPortForward", async (item) => {
      try {
        const ctxRes = await webviewManager.helmManager.listContexts();
        const curCtx = (item && item.kubeContext) || ctxRes.currentContext || "";
        let resource = "";
        let namespace = "default";
        let defaultRemotePort = "8080";

        if (item && item.pod) {
          resource = `pod/${item.pod.name}`;
          namespace = item.pod.namespace || "default";
          if (item.pod.ports && item.pod.ports.length) defaultRemotePort = String(item.pod.ports[0]);
        } else {
          const svcRes = await portForwardManager.listServices(curCtx);
          const picks = [];
          if (svcRes.ok && svcRes.services.length) {
            for (const s of svcRes.services) {
              for (const p of s.ports) {
                picks.push({
                  label: `svc/${s.name}`,
                  description: `${s.namespace} · port ${p.port}`,
                  namespace: s.namespace,
                  remotePort: String(p.port),
                });
              }
            }
          }
          if (picks.length) {
            const chosen = await vscode.window.showQuickPick(picks, {
              placeHolder: "Select a Kubernetes Service to port-forward",
            });
            if (!chosen) return;
            resource = chosen.label;
            namespace = chosen.namespace;
            defaultRemotePort = chosen.remotePort;
          } else {
            resource = await vscode.window.showInputBox({
              prompt: "Target resource (e.g. svc/my-service or pod/my-pod)",
              placeHolder: "svc/my-service",
            }) || "";
            if (!resource) return;
            namespace = await vscode.window.showInputBox({
              prompt: "Namespace",
              value: "default",
            }) || "default";
          }
        }

        const remotePort = await vscode.window.showInputBox({
          prompt: `Remote port on ${resource}`,
          value: defaultRemotePort,
        });
        if (!remotePort) return;

        const localPort = await vscode.window.showInputBox({
          prompt: `Local port for ${resource}:${remotePort}`,
          value: remotePort,
        });
        if (!localPort) return;

        const session = portForwardManager.startPortForward({
          context: curCtx,
          namespace,
          resource,
          localPort: Number(localPort),
          remotePort: Number(remotePort),
        });
        vscode.window.showInformationMessage(
          `Dev Tools: Port forward active — localhost:${session.localPort} → ${session.namespace}/${session.resource}:${session.remotePort}`
        );
      } catch (err) {
        vscode.window.showErrorMessage(`Dev Tools: Port forward failed - ${err.message}`);
      }
    }),
    vscode.commands.registerCommand("dev-tools.env.stopPortForward", (item) => {
      if (!item || !item.session) return;
      portForwardManager.stopPortForward(item.session.id);
      vscode.window.setStatusBarMessage(`Dev Tools: Stopped port forward on :${item.session.localPort}`, 2500);
    }),
    vscode.commands.registerCommand("dev-tools.env.openPortForwardBrowser", (item) => {
      if (!item || !item.session) return;
      vscode.env.openExternal(vscode.Uri.parse(`http://localhost:${item.session.localPort}`));
    })
  );

  // Kubernetes Secret CodeLens Commands
  context.subscriptions.push(
    vscode.commands.registerCommand("dev-tools.k8s.previewSecretValue", async (arg) => {
      if (!arg) return;
      const text = arg.ok ? arg.decoded : `(cannot decode: ${arg.decoded || "invalid Base64"})`;
      const action = await vscode.window.showInformationMessage(
        `Secret "${arg.key}": ${text}`,
        ...(arg.ok ? ["Copy Decoded Value"] : [])
      );
      if (action === "Copy Decoded Value" && arg.ok) {
        await vscode.env.clipboard.writeText(arg.decoded);
        vscode.window.setStatusBarMessage(`Dev Tools: Copied "${arg.key}" value`, 2000);
      }
    }),
    vscode.commands.registerCommand("dev-tools.k8s.toggleSecretValue", async (arg) => {
      if (!arg || !arg.uri) return;
      const editor = vscode.window.visibleTextEditors.find(e => e.document.uri.toString() === arg.uri)
        || vscode.window.activeTextEditor;
      if (!editor) return;
      const clean = String(arg.rawValue || "").trim().replace(/^["']|["']$/g, "");
      const replacement = arg.toPlaintext
        ? JSON.stringify(Buffer.from(clean, "base64").toString("utf8"))
        : Buffer.from(clean, "utf8").toString("base64");
      const range = new vscode.Range(
        new vscode.Position(arg.line, arg.start),
        new vscode.Position(arg.line, arg.end)
      );
      await editor.edit(editBuilder => {
        editBuilder.replace(range, replacement);
      });
    })
  );

  // Editor Commands (with automatic webview/clipboard fallback when no editor is focused)
  context.subscriptions.push(
    vscode.commands.registerCommand("dev-tools.sendSelectionToTool", () => editorCommands.sendSelectionToTool(vscode, webviewManager, catalog)),
    vscode.commands.registerCommand("dev-tools.formatJson", () => editorCommands.formatJson(vscode, webviewManager)),
    vscode.commands.registerCommand("dev-tools.minifyJson", () => editorCommands.minifyJson(vscode, webviewManager)),
    vscode.commands.registerCommand("dev-tools.base64Encode", () => editorCommands.base64Encode(vscode, webviewManager)),
    vscode.commands.registerCommand("dev-tools.base64Decode", () => editorCommands.base64Decode(vscode, webviewManager)),
    vscode.commands.registerCommand("dev-tools.urlEncode", () => editorCommands.urlEncode(vscode, webviewManager)),
    vscode.commands.registerCommand("dev-tools.urlDecode", () => editorCommands.urlDecode(vscode, webviewManager)),
    vscode.commands.registerCommand("dev-tools.generateUuid", () => editorCommands.generateUuid(vscode)),
    vscode.commands.registerCommand("dev-tools.generateUuidV7", () => editorCommands.generateUuidV7(vscode)),
    vscode.commands.registerCommand("dev-tools.generateUlid", () => editorCommands.generateUlid(vscode)),
    vscode.commands.registerCommand("dev-tools.convertCase", () => editorCommands.convertCase(vscode, webviewManager)),
    vscode.commands.registerCommand("dev-tools.timestampNow", () => editorCommands.timestampNow(vscode)),
    vscode.commands.registerCommand("dev-tools.hashSelection", () => editorCommands.hashSelection(vscode, webviewManager)),
    vscode.commands.registerCommand("dev-tools.escapeHtml", () => editorCommands.escapeHtml(vscode, webviewManager))
  );
}

function deactivate() {
  if (activeWebviewManager) {
    activeWebviewManager.dispose();
    activeWebviewManager = null;
  }
}

module.exports = {
  activate,
  deactivate,
};
