const vscode = require("vscode");
const { loadCatalog } = require("./catalog-loader");
const { WebviewManager } = require("./webview-manager");
const { FavoritesStore, GroupStateStore, SheetsTreeProvider, ToolsTreeProvider, FavoritesTreeProvider } = require("./tree-providers");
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
  const webviewManager = new WebviewManager(vscode, context, catalog);
  activeWebviewManager = webviewManager;
  context.subscriptions.push({ dispose: () => webviewManager.dispose() });

  // Tree View Data Providers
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

  const sheetsView = vscode.window.createTreeView("dev-tools.sheetsView", { treeDataProvider: sheetsProvider });
  const toolsView = vscode.window.createTreeView("dev-tools.toolsView", { treeDataProvider: toolsProvider });
  const favoritesView = vscode.window.createTreeView("dev-tools.favoritesView", { treeDataProvider: favoritesProvider });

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
  context.subscriptions.push(sheetsView, toolsView, favoritesView);

  // Tree view refresh & favorite commands
  context.subscriptions.push(
    vscode.commands.registerCommand("dev-tools.refreshSheets", () => sheetsProvider.refresh()),
    vscode.commands.registerCommand("dev-tools.refreshTools", () => toolsProvider.refresh()),
    vscode.commands.registerCommand("dev-tools.refreshFavorites", () => favoritesProvider.refresh()),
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
    })
  );

  // Command: Search Everything
  context.subscriptions.push(
    vscode.commands.registerCommand("dev-tools.search", async () => {
      const sheetItems = catalog.sheets.map(s => ({
        label: `$(file-code) ${s.title}`,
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

  // Editor Commands (with automatic webview/clipboard fallback when no editor is focused)
  context.subscriptions.push(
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
