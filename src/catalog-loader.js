const fs = require("fs");
const path = require("path");
const vm = require("vm");

let cachedCatalog = null;

function loadCatalog(extensionPath) {
  if (cachedCatalog) return cachedCatalog;

  const catalogFile = path.join(extensionPath, "catalog.js");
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

  const toolsByGroup = new Map();
  for (const t of tools) {
    const g = t.group || "Other";
    if (!toolsByGroup.has(g)) toolsByGroup.set(g, []);
    toolsByGroup.get(g).push(t);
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
