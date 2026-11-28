const DEFAULT_FAVORITES = [
  "sheet:git",
  "sheet:docker",
  "sheet:kubectl",
  "sheet:linux",
  "tool:json",
  "tool:regex",
  "tool:xsd",
  "tool:nats",
  "tool:base64",
];

class FavoritesStore {
  constructor(context) {
    this.context = context;
    this.storageKey = "devTools.favorites";
  }

  list() {
    if (!this.context || !this.context.globalState) return [...DEFAULT_FAVORITES];
    const saved = this.context.globalState.get(this.storageKey);
    return Array.isArray(saved) ? saved : [...DEFAULT_FAVORITES];
  }

  has(favKey) {
    return this.list().includes(favKey);
  }

  async add(favKey) {
    const cur = this.list();
    if (!cur.includes(favKey)) {
      cur.push(favKey);
      if (this.context && this.context.globalState) {
        await this.context.globalState.update(this.storageKey, cur);
      }
    }
    return cur;
  }

  async remove(favKey) {
    const next = this.list().filter(k => k !== favKey);
    if (this.context && this.context.globalState) {
      await this.context.globalState.update(this.storageKey, next);
    }
    return next;
  }
}

class GroupStateStore {
  constructor(context) {
    this.context = context;
    this.storageKey = "devTools.groupState";
  }

  getMap() {
    if (!this.context || !this.context.globalState) return {};
    const saved = this.context.globalState.get(this.storageKey);
    return saved && typeof saved === "object" ? saved : {};
  }

  isExpanded(key, defaultExpanded = true) {
    const map = this.getMap();
    return Object.prototype.hasOwnProperty.call(map, key) ? !!map[key] : defaultExpanded;
  }

  async setExpanded(key, expanded) {
    const map = { ...this.getMap(), [key]: !!expanded };
    if (this.context && this.context.globalState) {
      await this.context.globalState.update(this.storageKey, map);
    }
    return map;
  }
}

class CategoryTreeItem {
  constructor(vscode, label, collapsibleState = vscode.TreeItemCollapsibleState.Expanded, stateKey = "") {
    if (stateKey) {
      this.id = `cat:${stateKey}`;
      this.stateKey = stateKey;
    }
    this.label = label;
    this.collapsibleState = collapsibleState;
    this.contextValue = "category";
    this.iconPath = new vscode.ThemeIcon("folder");
  }
}

class SheetTreeItem {
  constructor(vscode, sheet, isFavorite = false) {
    this.sheet = sheet;
    this.favKey = `sheet:${sheet.id}`;
    this.label = sheet.title;
    this.description = isFavorite ? `★ ${sheet.blurb}` : sheet.blurb;
    this.tooltip = `${sheet.title} Cheat Sheet\n${sheet.blurb}`;
    this.collapsibleState = vscode.TreeItemCollapsibleState.None;
    this.contextValue = isFavorite ? "sheet-fav" : "sheet";
    this.iconPath = new vscode.ThemeIcon(isFavorite ? "star-full" : "file-code");
    this.command = {
      command: "dev-tools.openSheet",
      title: "Open Cheat Sheet",
      arguments: [sheet.id],
    };
  }
}

class ToolTreeItem {
  constructor(vscode, tool, isFavorite = false) {
    this.tool = tool;
    this.favKey = `tool:${tool.id}`;
    this.label = tool.title;
    this.description = isFavorite ? `★ ${tool.blurb}` : tool.blurb;
    this.tooltip = `${tool.title}\n${tool.blurb}`;
    this.collapsibleState = vscode.TreeItemCollapsibleState.None;
    this.contextValue = isFavorite ? "tool-fav" : "tool";
    this.iconPath = new vscode.ThemeIcon(isFavorite ? "star-full" : "tools");
    this.command = {
      command: "dev-tools.openTool",
      title: "Open Tool",
      arguments: [tool.id],
    };
  }
}

class SheetsTreeProvider {
  constructor(vscode, catalog, favoritesStore, groupStateStore = null) {
    this.vscode = vscode;
    this.catalog = catalog;
    this.favoritesStore = favoritesStore;
    this.groupStateStore = groupStateStore;
    this._onDidChangeTreeData = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._onDidChangeTreeData.event;
  }

  refresh() {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element) {
    return element;
  }

  getChildren(element) {
    if (!element) {
      const categories = Array.from(this.catalog.sheetsByGroup.keys());
      return categories.map(group => {
        const key = `sheets:${group}`;
        const expanded = this.groupStateStore ? this.groupStateStore.isExpanded(key, false) : false;
        const state = expanded
          ? this.vscode.TreeItemCollapsibleState.Expanded
          : this.vscode.TreeItemCollapsibleState.Collapsed;
        return new CategoryTreeItem(this.vscode, group, state, key);
      });
    }

    if (element instanceof CategoryTreeItem) {
      const sheets = this.catalog.sheetsByGroup.get(element.label) || [];
      return sheets.map(sheet => {
        const isFav = this.favoritesStore ? this.favoritesStore.has(`sheet:${sheet.id}`) : false;
        return new SheetTreeItem(this.vscode, sheet, isFav);
      });
    }

    return [];
  }
}

class ToolsTreeProvider {
  constructor(vscode, catalog, favoritesStore, groupStateStore = null) {
    this.vscode = vscode;
    this.catalog = catalog;
    this.favoritesStore = favoritesStore;
    this.groupStateStore = groupStateStore;
    this._onDidChangeTreeData = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._onDidChangeTreeData.event;
  }

  refresh() {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element) {
    return element;
  }

  getChildren(element) {
    if (!element) {
      const categories = Array.from(this.catalog.toolsByGroup.keys());
      return categories.map(group => {
        const key = `tools:${group}`;
        const expanded = this.groupStateStore ? this.groupStateStore.isExpanded(key, true) : true;
        const state = expanded
          ? this.vscode.TreeItemCollapsibleState.Expanded
          : this.vscode.TreeItemCollapsibleState.Collapsed;
        return new CategoryTreeItem(this.vscode, group, state, key);
      });
    }

    if (element instanceof CategoryTreeItem) {
      const tools = this.catalog.toolsByGroup.get(element.label) || [];
      return tools.map(tool => {
        const isFav = this.favoritesStore ? this.favoritesStore.has(`tool:${tool.id}`) : false;
        return new ToolTreeItem(this.vscode, tool, isFav);
      });
    }

    return [];
  }
}

class FavoritesTreeProvider {
  constructor(vscode, catalog, favoritesStore) {
    this.vscode = vscode;
    this.catalog = catalog;
    this.favoritesStore = favoritesStore;
    this._onDidChangeTreeData = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._onDidChangeTreeData.event;
  }

  refresh() {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element) {
    return element;
  }

  getChildren(element) {
    if (element) return [];

    const keys = this.favoritesStore ? this.favoritesStore.list() : [];
    const items = [];

    for (const key of keys) {
      if (key.startsWith("sheet:")) {
        const id = key.slice(6);
        const sheet = this.catalog.sheetMap.get(id);
        if (sheet) {
          const item = new SheetTreeItem(this.vscode, sheet, true);
          item.description = `${sheet.group} · Cheat Sheet`;
          items.push(item);
        }
      } else if (key.startsWith("tool:")) {
        const id = key.slice(5);
        const tool = this.catalog.toolMap.get(id);
        if (tool) {
          const item = new ToolTreeItem(this.vscode, tool, true);
          item.description = `${tool.group} · Tool`;
          items.push(item);
        }
      }
    }

    if (!items.length) {
      return [
        {
          label: "No favorites yet",
          description: "Click ★ on any sheet or tool below",
          collapsibleState: this.vscode.TreeItemCollapsibleState.None,
          iconPath: new this.vscode.ThemeIcon("info"),
        },
      ];
    }

    return items;
  }
}

module.exports = {
  DEFAULT_FAVORITES,
  FavoritesStore,
  GroupStateStore,
  SheetsTreeProvider,
  ToolsTreeProvider,
  FavoritesTreeProvider,
};
