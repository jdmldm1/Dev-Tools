/**
 * Kubernetes Secret YAML CodeLens provider.
 *
 * Scans YAML documents for `kind: Secret` blocks and surfaces inline CodeLens
 * actions on `data:` entries to preview or toggle Base64 encoding in-place.
 */

function decodeBase64Utf8(value) {
  const clean = String(value || "").trim().replace(/^["']|["']$/g, "");
  if (!clean) return { ok: false, text: "" };
  try {
    const buf = Buffer.from(clean, "base64");
    const text = buf.toString("utf8");
    // Reject binary blobs containing replacement characters or control bytes
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code === 0xfffd || (code < 32 && code !== 9 && code !== 10 && code !== 13)) {
        return { ok: false, text: `[binary ${buf.length} bytes]` };
      }
    }
    return { ok: true, text };
  } catch (_) {
    return { ok: false, text: "" };
  }
}

function truncatePreview(text, maxLen = 40) {
  const singleLine = String(text).replace(/\r?\n/g, "\\n");
  return singleLine.length > maxLen ? `${singleLine.slice(0, maxLen)}…` : singleLine;
}

/**
 * Parse a YAML text document and return all `kind: Secret` `data:` key/value entries.
 * Supports multi-document YAML separated by `---`.
 */
function findK8sSecretDataEntries(text) {
  const lines = String(text || "").split(/\r?\n/);
  const entries = [];

  let isSecretDoc = false;
  let inDataSection = false;
  let dataIndent = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (/^---\s*$/.test(trimmed)) {
      isSecretDoc = false;
      inDataSection = false;
      dataIndent = -1;
      continue;
    }

    if (!trimmed || trimmed.startsWith("#")) continue;

    if (/^kind:\s*Secret\b/i.test(trimmed)) {
      isSecretDoc = true;
      continue;
    }

    if (!isSecretDoc) continue;

    const indent = line.search(/\S/);
    if (/^data:\s*(?:#.*)?$/.test(trimmed)) {
      inDataSection = true;
      dataIndent = indent;
      continue;
    }

    if (inDataSection) {
      if (indent <= dataIndent) {
        inDataSection = false;
        dataIndent = -1;
        continue;
      }

      const kvMatch = /^(\s*)([A-Za-z0-9._-]+):\s*(.+?)\s*(?:#.*)?$/.exec(line);
      if (kvMatch) {
        const key = kvMatch[2];
        const rawValue = kvMatch[3].trim();
        // Skip YAML block scalars (| or >) or empty/template placeholders
        if (!rawValue || rawValue === "|" || rawValue === ">" || rawValue.startsWith("{{")) {
          continue;
        }
        const valueStart = line.indexOf(kvMatch[3], kvMatch[1].length + key.length + 1);
        const valueEnd = valueStart + kvMatch[3].length;
        const decoded = decodeBase64Utf8(rawValue);
        entries.push({
          line: i,
          key,
          rawValue,
          valueStart,
          valueEnd,
          isBase64: /^[A-Za-z0-9+/]+={0,2}$/.test(rawValue.replace(/^["']|["']$/g, "")) && rawValue.length % 4 === 0,
          decoded,
        });
      }
    }
  }

  return entries;
}

function createK8sSecretCodeLensProvider(vscode) {
  return {
    provideCodeLenses(document) {
      if (document.languageId !== "yaml" && !/\.ya?ml$/i.test(document.fileName || "")) {
        return [];
      }
      const cfg = vscode.workspace && vscode.workspace.getConfiguration
        ? vscode.workspace.getConfiguration("dev-tools")
        : null;
      if (cfg && cfg.get("enableSecretCodeLens", true) === false) {
        return [];
      }

      const entries = findK8sSecretDataEntries(document.getText());
      const lenses = [];

      for (const entry of entries) {
        const range = new vscode.Range(
          new vscode.Position(entry.line, entry.valueStart),
          new vscode.Position(entry.line, entry.valueEnd)
        );

        const previewLabel = entry.decoded.ok
          ? `$(eye) Secret "${entry.key}": "${truncatePreview(entry.decoded.text)}"`
          : `$(eye) Secret "${entry.key}": ${entry.decoded.text || "invalid Base64"}`;

        lenses.push(
          new vscode.CodeLens(range, {
            title: previewLabel,
            tooltip: "Copy or view decoded Kubernetes Secret value",
            command: "dev-tools.k8s.previewSecretValue",
            arguments: [{ key: entry.key, rawValue: entry.rawValue, decoded: entry.decoded.text, ok: entry.decoded.ok }],
          })
        );

        lenses.push(
          new vscode.CodeLens(range, {
            title: entry.isBase64 && entry.decoded.ok ? "$(arrow-swap) Decode in-place" : "$(lock) Encode Base64",
            tooltip: entry.isBase64 && entry.decoded.ok
              ? "Replace Base64 value with plaintext in editor"
              : "Encode value to Base64 in editor",
            command: "dev-tools.k8s.toggleSecretValue",
            arguments: [{
              uri: document.uri.toString(),
              line: entry.line,
              start: entry.valueStart,
              end: entry.valueEnd,
              rawValue: entry.rawValue,
              toPlaintext: entry.isBase64 && entry.decoded.ok,
            }],
          })
        );
      }

      return lenses;
    },
  };
}

module.exports = {
  createK8sSecretCodeLensProvider,
  decodeBase64Utf8,
  findK8sSecretDataEntries,
};
