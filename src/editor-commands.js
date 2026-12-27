const crypto = require("crypto");

// Identifier case helpers (matching DT.lib logic)
const words = s => String(s).replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, "$1 $2").replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, "$1 $2").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const cap = w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
const pascal = s => words(s).map(cap).join("");
const camel = s => { const w = words(s).map(x => x.toLowerCase()); return w.map((x, i) => i ? cap(x) : x).join(""); };
const snake = s => words(s).map(x => x.toLowerCase()).join("_");
const kebab = s => words(s).map(x => x.toLowerCase()).join("-");
const constant = s => words(s).map(w => w.toUpperCase()).join("_");
const title = s => s.toLowerCase().replace(/(^|[\s\-/(])(\p{L})/gu, (m, p, c) => p + c.toUpperCase());

// UUID v7 & ULID helpers
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
function makeUlid(now = Date.now()) {
  let t = "", n = now;
  for (let i = 0; i < 10; i++) { t = CROCKFORD[n % 32] + t; n = Math.floor(n / 32); }
  const randChars = Array.from(crypto.randomBytes(16), b => CROCKFORD[b % 32]).join("");
  return t + randChars;
}

function makeUuid7(now = Date.now()) {
  const b = crypto.randomBytes(16);
  b[0] = (now / 2 ** 40) & 0xff;
  b[1] = (now / 2 ** 32) & 0xff;
  b[2] = (now / 2 ** 24) & 0xff;
  b[3] = (now / 2 ** 16) & 0xff;
  b[4] = (now / 2 ** 8) & 0xff;
  b[5] = now & 0xff;
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const s = b.toString("hex");
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}

function getActiveSelectionOrDocument(vscode) {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return null;
  const selection = editor.selection;
  if (!selection.isEmpty) {
    return { editor, text: editor.document.getText(selection), range: selection };
  }
  const fullText = editor.document.getText();
  if (!fullText) return null;
  const fullRange = new vscode.Range(
    editor.document.positionAt(0),
    editor.document.positionAt(fullText.length)
  );
  return { editor, text: fullText, range: fullRange };
}

async function formatJson(vscode, webviewManager) {
  const target = getActiveSelectionOrDocument(vscode);
  if (!target) {
    if (webviewManager) webviewManager.openToolbox("json");
    else vscode.window.showWarningMessage("Dev Tools: No active editor or selection.");
    return;
  }
  try {
    const parsed = JSON.parse(target.text);
    const formatted = JSON.stringify(parsed, null, 2);
    await target.editor.edit(editBuilder => {
      editBuilder.replace(target.range, formatted);
    });
    vscode.window.setStatusBarMessage("Dev Tools: JSON formatted", 2000);
  } catch (err) {
    vscode.window.showErrorMessage(`Dev Tools: Invalid JSON - ${err.message}`);
  }
}

async function minifyJson(vscode, webviewManager) {
  const target = getActiveSelectionOrDocument(vscode);
  if (!target) {
    if (webviewManager) webviewManager.openToolbox("json");
    else vscode.window.showWarningMessage("Dev Tools: No active editor or selection.");
    return;
  }
  try {
    const parsed = JSON.parse(target.text);
    const minified = JSON.stringify(parsed);
    await target.editor.edit(editBuilder => {
      editBuilder.replace(target.range, minified);
    });
    vscode.window.setStatusBarMessage("Dev Tools: JSON minified", 2000);
  } catch (err) {
    vscode.window.showErrorMessage(`Dev Tools: Invalid JSON - ${err.message}`);
  }
}

async function base64Encode(vscode, webviewManager) {
  const target = getActiveSelectionOrDocument(vscode);
  if (!target) {
    if (webviewManager) webviewManager.openToolbox("base64");
    else vscode.window.showWarningMessage("Dev Tools: No text to encode.");
    return;
  }
  const encoded = Buffer.from(target.text, "utf8").toString("base64");
  await target.editor.edit(editBuilder => {
    editBuilder.replace(target.range, encoded);
  });
  vscode.window.setStatusBarMessage("Dev Tools: Base64 encoded", 2000);
}

async function base64Decode(vscode, webviewManager) {
  const target = getActiveSelectionOrDocument(vscode);
  if (!target) {
    if (webviewManager) webviewManager.openToolbox("base64");
    else vscode.window.showWarningMessage("Dev Tools: No Base64 text selected.");
    return;
  }
  try {
    const decoded = Buffer.from(target.text.trim(), "base64").toString("utf8");
    await target.editor.edit(editBuilder => {
      editBuilder.replace(target.range, decoded);
    });
    vscode.window.setStatusBarMessage("Dev Tools: Base64 decoded", 2000);
  } catch (err) {
    vscode.window.showErrorMessage(`Dev Tools: Failed to decode Base64 - ${err.message}`);
  }
}

async function urlEncode(vscode, webviewManager) {
  const target = getActiveSelectionOrDocument(vscode);
  if (!target) {
    if (webviewManager) webviewManager.openToolbox("url");
    else vscode.window.showWarningMessage("Dev Tools: No text to URL-encode.");
    return;
  }
  const encoded = encodeURIComponent(target.text);
  await target.editor.edit(editBuilder => {
    editBuilder.replace(target.range, encoded);
  });
  vscode.window.setStatusBarMessage("Dev Tools: URL encoded", 2000);
}

async function urlDecode(vscode, webviewManager) {
  const target = getActiveSelectionOrDocument(vscode);
  if (!target) {
    if (webviewManager) webviewManager.openToolbox("url");
    else vscode.window.showWarningMessage("Dev Tools: No text to URL-decode.");
    return;
  }
  try {
    const decoded = decodeURIComponent(target.text);
    await target.editor.edit(editBuilder => {
      editBuilder.replace(target.range, decoded);
    });
    vscode.window.setStatusBarMessage("Dev Tools: URL decoded", 2000);
  } catch (err) {
    vscode.window.showErrorMessage(`Dev Tools: Invalid URL percent-encoding - ${err.message}`);
  }
}

async function insertOrCopy(vscode, label, textFn) {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    const val = typeof textFn === "function" ? textFn() : textFn;
    await vscode.env.clipboard.writeText(val);
    vscode.window.showInformationMessage(`Dev Tools: Copied ${label} to clipboard: ${val}`);
    return;
  }
  await editor.edit(editBuilder => {
    for (const selection of editor.selections) {
      const text = typeof textFn === "function" ? textFn() : textFn;
      if (selection.isEmpty) {
        editBuilder.insert(selection.active, text);
      } else {
        editBuilder.replace(selection, text);
      }
    }
  });
  vscode.window.setStatusBarMessage(`Dev Tools: Inserted ${label}`, 2000);
}

async function generateUuid(vscode) {
  await insertOrCopy(vscode, "UUID v4", () => crypto.randomUUID());
}

async function generateUuidV7(vscode) {
  await insertOrCopy(vscode, "UUID v7", () => makeUuid7());
}

async function generateUlid(vscode) {
  await insertOrCopy(vscode, "ULID", () => makeUlid());
}

async function convertCase(vscode, webviewManager) {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    if (webviewManager) webviewManager.openToolbox("case");
    return;
  }
  const selection = editor.selection;
  let text = editor.document.getText(selection);
  let range = selection;

  if (selection.isEmpty) {
    const wordRange = editor.document.getWordRangeAtPosition(selection.active);
    if (!wordRange) {
      if (webviewManager) webviewManager.openToolbox("case");
      else vscode.window.showWarningMessage("Dev Tools: No word or selection to convert.");
      return;
    }
    range = wordRange;
    text = editor.document.getText(wordRange);
  }

  const styles = [
    { label: "camelCase", description: camel(text), fn: camel },
    { label: "PascalCase", description: pascal(text), fn: pascal },
    { label: "snake_case", description: snake(text), fn: snake },
    { label: "kebab-case", description: kebab(text), fn: kebab },
    { label: "CONSTANT_CASE", description: constant(text), fn: constant },
    { label: "Title Case", description: title(text), fn: title },
    { label: "lowercase", description: text.toLowerCase(), fn: s => s.toLowerCase() },
    { label: "UPPERCASE", description: text.toUpperCase(), fn: s => s.toUpperCase() },
  ];

  const picked = await vscode.window.showQuickPick(styles, {
    placeHolder: `Select target case style (converting "${text}")`,
  });

  if (picked) {
    const converted = picked.fn(text);
    await editor.edit(editBuilder => {
      editBuilder.replace(range, converted);
    });
    vscode.window.setStatusBarMessage(`Dev Tools: Converted to ${picked.label}`, 2000);
  }
}

async function timestampNow(vscode) {
  const now = new Date();
  const options = [
    { label: "ISO 8601 (UTC)", description: now.toISOString(), value: now.toISOString() },
    { label: "Unix Epoch (seconds)", description: String(Math.floor(now.getTime() / 1000)), value: String(Math.floor(now.getTime() / 1000)) },
    { label: "Unix Epoch (milliseconds)", description: String(now.getTime()), value: String(now.getTime()) },
    { label: "Local Date & Time String", description: now.toLocaleString(), value: now.toLocaleString() },
  ];

  const picked = await vscode.window.showQuickPick(options, {
    placeHolder: "Select timestamp format to insert",
  });

  if (picked) {
    await insertOrCopy(vscode, picked.label, picked.value);
  }
}

async function hashSelection(vscode, webviewManager) {
  const target = getActiveSelectionOrDocument(vscode);
  if (!target) {
    if (webviewManager) webviewManager.openToolbox("hash");
    else vscode.window.showWarningMessage("Dev Tools: Select text to compute hashes.");
    return;
  }

  const text = target.text;
  const md5 = crypto.createHash("md5").update(text, "utf8").digest("hex");
  const sha1 = crypto.createHash("sha1").update(text, "utf8").digest("hex");
  const sha256 = crypto.createHash("sha256").update(text, "utf8").digest("hex");
  const sha512 = crypto.createHash("sha512").update(text, "utf8").digest("hex");

  const items = [
    { label: "SHA-256", description: sha256, hash: sha256 },
    { label: "MD5", description: md5, hash: md5 },
    { label: "SHA-1", description: sha1, hash: sha1 },
    { label: "SHA-512", description: sha512, hash: sha512 },
  ];

  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: "Select hash to copy to clipboard",
  });

  if (picked) {
    await vscode.env.clipboard.writeText(picked.hash);
    vscode.window.showInformationMessage(`Dev Tools: ${picked.label} copied to clipboard!`);
  }
}

async function escapeHtml(vscode, webviewManager) {
  const target = getActiveSelectionOrDocument(vscode);
  if (!target) {
    if (webviewManager) webviewManager.openToolbox("escape");
    return;
  }

  const options = [
    { label: "Escape HTML / XML", description: "Convert &, <, >, \", ' to entities", fn: s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;") },
    { label: "Unescape HTML / XML", description: "Convert entity codes back to characters", fn: s => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#x27;/g, "'") },
  ];

  const picked = await vscode.window.showQuickPick(options, {
    placeHolder: "Select escape/unescape operation",
  });

  if (picked) {
    const result = picked.fn(target.text);
    await target.editor.edit(editBuilder => {
      editBuilder.replace(target.range, result);
    });
    vscode.window.setStatusBarMessage(`Dev Tools: ${picked.label} applied`, 2000);
  }
}

async function sendSelectionToTool(vscode, webviewManager, catalog) {
  const target = getActiveSelectionOrDocument(vscode);
  const text = target ? target.text : "";
  const inputTools = (catalog && catalog.tools ? catalog.tools : []).filter(
    t => t.group !== "Environment Setup"
  );

  // Suggest best-matching tools first based on selection content
  const trimmed = text.trim();
  const preferred = [];
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) preferred.push("json", "yaml", "types", "diff");
  else if (trimmed.startsWith("<")) preferred.push("xml", "xsd", "escape");
  else if (/^[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*$/.test(trimmed)) preferred.push("jwt");
  else if (/^https?:\/\//i.test(trimmed)) preferred.push("url", "curl");
  else if (/^\d{10,13}$/.test(trimmed)) preferred.push("time");

  const sorted = [...inputTools].sort((a, b) => {
    const ai = preferred.indexOf(a.id);
    const bi = preferred.indexOf(b.id);
    if (ai >= 0 && bi >= 0) return ai - bi;
    if (ai >= 0) return -1;
    if (bi >= 0) return 1;
    return 0;
  });

  const items = sorted.map(t => ({
    label: t.title,
    description: preferred.includes(t.id) ? `Suggested · ${t.group}` : t.group,
    detail: t.blurb,
    id: t.id,
  }));

  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: text
      ? "Choose a Dev Tool to open with the selected text"
      : "Choose a Dev Tool to open",
    matchOnDescription: true,
    matchOnDetail: true,
  });

  if (picked && webviewManager) {
    webviewManager.openToolbox(picked.id, {
      viewColumn: vscode.ViewColumn.Beside,
      initialInput: text,
    });
  }
}

async function insertTextIntoEditor(vscode, text, fallbackEditor = null) {
  const editor = vscode.window.activeTextEditor || fallbackEditor;
  if (!editor || (editor.document && editor.document.isClosed)) {
    await vscode.env.clipboard.writeText(text);
    vscode.window.showInformationMessage("Dev Tools: No active editor — copied output to clipboard instead.");
    return false;
  }
  await editor.edit(editBuilder => {
    for (const selection of editor.selections) {
      if (selection.isEmpty) {
        editBuilder.insert(selection.active, text);
      } else {
        editBuilder.replace(selection, text);
      }
    }
  });
  vscode.window.setStatusBarMessage("Dev Tools: Inserted output into editor", 2500);
  return true;
}

module.exports = {
  formatJson,
  minifyJson,
  base64Encode,
  base64Decode,
  urlEncode,
  urlDecode,
  generateUuid,
  generateUuidV7,
  generateUlid,
  convertCase,
  timestampNow,
  hashSelection,
  escapeHtml,
  sendSelectionToTool,
  insertTextIntoEditor,
  // Export pure functions for testing
  words,
  camel,
  pascal,
  snake,
  kebab,
  constant,
  title,
  makeUuid7,
  makeUlid,
};
