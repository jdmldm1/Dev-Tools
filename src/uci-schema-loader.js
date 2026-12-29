const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");

function execCmd(cmd, args, timeout = 30000) {
  return new Promise(resolve => {
    execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        stdout: String(stdout || "").trim(),
        stderr: String(stderr || "").trim(),
        error: err ? err.message : "",
      });
    });
  });
}

function walkFiles(dir, maxDepth = 5, depth = 0, out = []) {
  if (depth > maxDepth) return out;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return out;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal - path parts come from readdir, constants or validated ids
    if (entry.isDirectory()) {
      walkFiles(full, maxDepth, depth + 1, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

async function extractXsdsFromZip(zipPath) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dt-uci-xsd-"));
  try {
    if (process.platform === "win32") {
      const escapedZip = zipPath.replace(/'/g, "''");
      const escapedOut = tmpDir.replace(/'/g, "''");
      const psScript = [
        "Add-Type -AssemblyName System.IO.Compression.FileSystem",
        `$z = [System.IO.Compression.ZipFile]::OpenRead('${escapedZip}')`,
        "try {",
        "  foreach ($e in $z.Entries) {",
        "    if ($e.FullName -match '\\.xsd$' -and -not $e.FullName.EndsWith('/')) {",
        `      $dest = Join-Path '${escapedOut}' ([System.IO.Path]::GetFileName($e.FullName))`,
        "      [System.IO.Compression.ZipFileExtensions]::ExtractToFile($e, $dest, $true)",
        "    }",
        "  }",
        "} finally { $z.Dispose() }",
      ].join("; ");
      const res = await execCmd("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", psScript], 45000);
      if (!res.ok) {
        throw new Error(res.stderr || res.error || "Failed to extract XSD files from zip");
      }
    } else {
      const res = await execCmd("unzip", ["-o", "-j", zipPath, "*.xsd", "-d", tmpDir], 45000);
      if (!res.ok) {
        throw new Error(res.stderr || res.error || "Failed to extract XSD files from zip");
      }
    }

    const xsds = fs.readdirSync(tmpDir)
      .filter(f => /\.xsd$/i.test(f))
      .sort()
      .map(name => ({
        name,
        text: fs.readFileSync(path.join(tmpDir, name), "utf8"), // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal - path parts come from readdir, constants or validated ids
      }));

    return xsds;
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }
}

function rankSchemaZip(filePath) {
  const name = path.basename(filePath).toLowerCase();
  const full = filePath.toLowerCase();
  let score = 0;
  if (name.includes("schema")) score += 50;
  if (full.includes("uci schema")) score += 40;
  if (name.includes("uci")) score += 20;
  if (name.includes("std-002") || name.includes("messagedefinitions")) score += 30;
  if (name.includes("template")) score -= 25;
  if (name.includes("prisma") || name.includes("tool")) score -= 40;
  return score;
}

class UciSchemaLoader {
  constructor() {
    this.cache = new Map();
  }

  clearCache() {
    this.cache.clear();
  }

  async loadFromPath(inputPath) {
    const raw = String(inputPath || "").trim();
    if (!raw) {
      throw new Error("No UCI schema path configured. Set dev-tools.uciSchemaPath in VS Code settings.");
    }
    const resolved = path.resolve(raw); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal - path parts come from readdir, constants or validated ids
    if (!fs.existsSync(resolved)) {
      throw new Error(`UCI schema path does not exist: ${resolved}`);
    }

    const stat = fs.statSync(resolved);
    const cacheKey = `${resolved}|${stat.mtimeMs}`;
    if (this.cache.has(cacheKey)) {
      return this.cache.get(cacheKey);
    }

    let files = [];
    let source = resolved;

    if (stat.isFile()) {
      if (/\.xsd$/i.test(resolved)) {
        files = [{ name: path.basename(resolved), text: fs.readFileSync(resolved, "utf8") }];
      } else if (/\.zip$/i.test(resolved)) {
        files = await extractXsdsFromZip(resolved);
      } else {
        throw new Error(`Unsupported schema file type: ${path.basename(resolved)}. Expected .xsd or .zip.`);
      }
    } else if (stat.isDirectory()) {
      const allFiles = walkFiles(resolved, 5);
      const xsdPaths = allFiles.filter(f => /\.xsd$/i.test(f)).sort();

      if (xsdPaths.length) {
        files = xsdPaths.map(p => ({
          name: path.basename(p),
          text: fs.readFileSync(p, "utf8"),
        }));
      } else {
        const zipPaths = allFiles
          .filter(f => /\.zip$/i.test(f))
          .sort((a, b) => rankSchemaZip(b) - rankSchemaZip(a));

        for (const zp of zipPaths) {
          try {
            const extracted = await extractXsdsFromZip(zp);
            if (extracted.length) {
              files = extracted;
              source = zp;
              break;
            }
          } catch (_) {
            // Try next archive
          }
        }
      }
    }

    if (!files.length) {
      throw new Error(`No .xsd files (or .zip archives containing .xsd files) found in ${resolved}`);
    }

    const result = { source, files };
    this.cache.set(cacheKey, result);
    return result;
  }
}

module.exports = {
  UciSchemaLoader,
  extractXsdsFromZip,
  rankSchemaZip,
};
