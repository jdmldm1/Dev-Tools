const fs = require("fs");
const path = require("path");
const vm = require("vm");

let cachedCatalog = null;

function loadCatalog(extensionPath) {
  if (cachedCatalog) return cachedCatalog;

  const catalogFile = path.join(extensionPath, "catalog.js"); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal - path parts come from readdir, constants or validated ids
  const code = fs.readFileSync(catalogFile, "utf8");
  const context = { window: {} };
  vm.runInNewContext(code, context);

  const raw = context.window.CATALOG || { sheets: [], tools: [] };
  const sheets = raw.sheets || [];
  const tools = raw.tools || [];

  const sheetMap = new Map();
  for (const s of sheets) {
    sheetMap.set(s.id, s);
  }

  const toolMap = new Map();
  for (const t of tools) {
    toolMap.set(t.id, t);
  }

  const sheetsByGroup = new Map();
  for (const s of sheets) {
    const g = s.group || "Other";
    if (!sheetsByGroup.has(g)) sheetsByGroup.set(g, []);
    sheetsByGroup.get(g).push(s);
  }

  const TOOL_GROUP_ORDER = [
    "Environment Setup",
    "UCI",
    "Format & Validate",
    "Encode & Decode",
    "Translate",
    "Generate",
    "Time & Numbers",
    "Text",
    "Network & Security",
    "XML & Mission Systems",
  ];

  const toolsByGroupRaw = new Map();
  for (const t of tools) {
    const g = t.group || "Other";
    if (!toolsByGroupRaw.has(g)) toolsByGroupRaw.set(g, []);
    toolsByGroupRaw.get(g).push(t);
  }

  const toolsByGroup = new Map();
  for (const g of TOOL_GROUP_ORDER) {
    if (toolsByGroupRaw.has(g)) toolsByGroup.set(g, toolsByGroupRaw.get(g));
  }
  for (const [g, list] of toolsByGroupRaw.entries()) {
    if (!toolsByGroup.has(g)) toolsByGroup.set(g, list);
  }

  cachedCatalog = {
    sheets,
    tools,
    sheetMap,
    toolMap,
    sheetsByGroup,
    toolsByGroup,
  };

  return cachedCatalog;
}

module.exports = {
  loadCatalog,
};
