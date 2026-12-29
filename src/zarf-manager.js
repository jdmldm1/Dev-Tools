const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile, spawn } = require("child_process");

function execCmd(cmd, args, timeout = 8000) {
  return new Promise(resolve => {
    execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: err ? err.code || 1 : 0,
        stdout: String(stdout || "").trim(),
        stderr: String(stderr || "").trim(),
        error: err ? err.message : "",
      });
    });
  });
}

function buildInitArgs({ components = [], registryMode = "", packageSource = "" } = {}) {
  const args = ["init", "--confirm", "--no-color"];
  if (packageSource && String(packageSource).trim()) {
    args.push(String(packageSource).trim());
  }
  const comps = Array.isArray(components) ? components.filter(Boolean) : [];
  if (comps.length) {
    args.push(`--components=${comps.join(",")}`);
  }
  if (registryMode && String(registryMode).trim()) {
    args.push(`--registry-mode=${String(registryMode).trim()}`);
  }
  return args;
}

function buildDestroyArgs({ removeComponents = false } = {}) {
  const args = ["destroy", "--confirm", "--no-color"];
  if (removeComponents) {
    args.push("--remove-components");
  }
  return args;
}

function parseZarfStateSecret(jsonText) {
  try {
    const secret = JSON.parse(jsonText);
    const b64 = secret?.data?.state;
    if (!b64) return { initialized: true };
    const state = JSON.parse(Buffer.from(b64, "base64").toString("utf8"));
    return {
      initialized: true,
      zarfAppliance: !!state.zarfAppliance,
      distro: state.distro || "",
      architecture: state.architecture || "",
      registryUrl: state.registryInfo?.address || "",
      gitUrl: state.gitServer?.address || "",
    };
  } catch (_) {
    return { initialized: true };
  }
}

class ZarfManager {
  getInitCacheDir() {
    return path.join(os.homedir(), ".zarf-cache");
  }

  async findInitPackage(version = "") {
    const dirs = [this.getInitCacheDir()];
    const whichCmd = process.platform === "win32" ? "where" : "which";
    const binRes = await execCmd(whichCmd, ["zarf"], 3000);
    if (binRes.ok && binRes.stdout) {
      const binPath = binRes.stdout.split(/\r?\n/)[0].trim();
      if (binPath) dirs.push(path.dirname(binPath));
    }

    const candidates = [];
    for (const dir of dirs) {
      try {
        if (!fs.existsSync(dir)) continue;
        for (const name of fs.readdirSync(dir)) {
          if (/^zarf-init-.*\.tar\.zst$/i.test(name)) {
            candidates.push(path.join(dir, name));
          }
        }
      } catch (_) {}
    }

    if (!candidates.length) return "";
    if (version) {
      const exact = candidates.find(p => path.basename(p).includes(version));
      if (exact) return exact;
    }
    return candidates[0];
  }

  async checkPrereqs() {
    const [zarfRes, kubectlRes] = await Promise.all([
      execCmd("zarf", ["version"]),
      execCmd("kubectl", ["version", "--client", "--output=json"]),
    ]);

    const zarfVersion = (zarfRes.stdout || zarfRes.stderr).split(/\r?\n/)[0].trim();
    const initPkgPath = zarfRes.ok ? await this.findInitPackage(zarfVersion) : "";

    let kubectlVersion = "";
    if (kubectlRes.ok && kubectlRes.stdout) {
      try {
        kubectlVersion = JSON.parse(kubectlRes.stdout).clientVersion?.gitVersion || "";
      } catch (_) {
        kubectlVersion = kubectlRes.stdout.split(/\r?\n/)[0];
      }
    }

    return {
      zarf: { installed: zarfRes.ok, version: zarfVersion },
      kubectl: { installed: kubectlRes.ok, version: kubectlVersion },
      initPackage: { found: !!initPkgPath, path: initPkgPath },
    };
  }

  async listContexts() {
    const [ctxListRes, curRes] = await Promise.all([
      execCmd("kubectl", ["config", "get-contexts", "-o", "name"]),
      execCmd("kubectl", ["config", "current-context"]),
    ]);

    const currentContext = curRes.ok ? curRes.stdout.trim() : "";
    if (!ctxListRes.ok) {
      return { ok: false, error: ctxListRes.stderr || ctxListRes.error, currentContext, contexts: [] };
    }

    const names = ctxListRes.stdout
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(Boolean);

    const contexts = await Promise.all(
      names.map(async name => {
        const secretRes = await execCmd(
          "kubectl",
          ["--context", name, "get", "secret", "zarf-state", "-n", "zarf", "--request-timeout=3s", "-o", "json"],
          5000
        );

        if (secretRes.ok) {
          const info = parseZarfStateSecret(secretRes.stdout);
          return {
            name,
            isCurrent: name === currentContext,
            reachable: true,
            initialized: true,
            ...info,
          };
        }

        const errText = (secretRes.stderr || secretRes.error || "").toLowerCase();
        if (errText.includes("notfound") || errText.includes("not found")) {
          return {
            name,
            isCurrent: name === currentContext,
            reachable: true,
            initialized: false,
          };
        }

        const nsRes = await execCmd(
          "kubectl",
          ["--context", name, "get", "namespace", "default", "--request-timeout=3s", "-o", "name"],
          5000
        );

        return {
          name,
          isCurrent: name === currentContext,
          reachable: nsRes.ok,
          initialized: false,
          error: nsRes.ok ? "" : (nsRes.stderr || nsRes.error || "Unreachable"),
        };
      })
    );

    return { ok: true, currentContext, contexts };
  }

  async useContext(contextName) {
    const res = await execCmd("kubectl", ["config", "use-context", contextName]);
    if (!res.ok) throw new Error(res.stderr || res.error || "Failed to switch context");
    return res;
  }

  spawnStreaming(cmd, args, onLog, cwd = undefined) {
    if (onLog) onLog(`$ ${cmd} ${args.join(" ")}\n`);
    return new Promise((resolve, reject) => {
      const child = spawn(cmd, args, { windowsHide: true, cwd }); // nosemgrep: javascript.lang.security.detect-child-process.detect-child-process - spawn without a shell; arguments are passed as an array
      child.stdout.on("data", d => onLog && onLog(d.toString()));
      child.stderr.on("data", d => onLog && onLog(d.toString()));
      child.on("error", err => reject(err));
      child.on("close", code => {
        if (code === 0) resolve({ ok: true });
        else reject(new Error(`${cmd} exited with code ${code}`));
      });
    });
  }

  async initCluster({ context, components, registryMode, packageSource, onLog }) {
    if (context) {
      await this.useContext(context);
      if (onLog) onLog(`Switched kubectl context to "${context}".\n`);
    }

    let resolvedSource = packageSource && String(packageSource).trim() ? String(packageSource).trim() : "";
    if (!resolvedSource) {
      const prereqs = await this.checkPrereqs();
      resolvedSource = await this.findInitPackage(prereqs.zarf.version);
      if (!resolvedSource) {
        if (onLog) onLog("Local zarf-init package not found. Downloading init package automatically...\n");
        await this.downloadInit({ onLog });
        resolvedSource = await this.findInitPackage(prereqs.zarf.version);
      }
    }

    const args = buildInitArgs({ components, registryMode, packageSource: resolvedSource });
    return this.spawnStreaming("zarf", args, onLog);
  }

  async destroyCluster({ context, removeComponents, onLog }) {
    if (context) {
      await this.useContext(context);
      if (onLog) onLog(`Switched kubectl context to "${context}".\n`);
    }
    const args = buildDestroyArgs({ removeComponents });
    return this.spawnStreaming("zarf", args, onLog);
  }

  async listPackages() {
    const res = await execCmd("zarf", ["package", "list", "-o", "json", "--no-color"], 10000);
    if (!res.ok) {
      return { ok: false, error: res.stderr || res.error, packages: [] };
    }
    try {
      const parsed = JSON.parse(res.stdout || "[]");
      return { ok: true, packages: Array.isArray(parsed) ? parsed : [] };
    } catch (_) {
      return { ok: true, packages: [], raw: res.stdout };
    }
  }

  async deployPackage({ source, onLog }) {
    if (!source || !String(source).trim()) throw new Error("Package path or OCI reference is required.");
    return this.spawnStreaming("zarf", ["package", "deploy", String(source).trim(), "--confirm", "--no-color"], onLog);
  }

  async deployPackageToContext({ context, source, onLog }) {
    if (!source || !String(source).trim()) throw new Error("Package path or OCI reference is required.");
    if (context && String(context).trim()) {
      await this.useContext(String(context).trim());
      if (onLog) onLog(`Switched kubectl context to "${String(context).trim()}".\n`);
    }
    return this.deployPackage({ source, onLog });
  }

  findLocalPeriscopePackages(extraDirs = []) {
    const dirs = [this.getInitCacheDir(), ...extraDirs.filter(Boolean)];
    const seen = new Set();
    const found = [];
    for (const dir of dirs) {
      try {
        if (!fs.existsSync(dir)) continue;
        for (const name of fs.readdirSync(dir)) {
          if (/^zarf-package-periscope.*\.tar(\.zst)?$/i.test(name)) {
            const full = path.join(dir, name); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal - path parts come from readdir, constants or validated ids
            if (!seen.has(full)) {
              seen.add(full);
              found.push(full);
            }
          }
        }
      } catch (_) {}
    }
    return found;
  }

  async removePackage({ name, onLog }) {
    if (!name || !String(name).trim()) throw new Error("Package name is required.");
    return this.spawnStreaming("zarf", ["package", "remove", String(name).trim(), "--confirm", "--no-color"], onLog);
  }

  async getCreds() {
    const res = await execCmd("zarf", ["tools", "get-creds", "--no-color"], 10000);
    if (!res.ok) throw new Error(res.stderr || res.error || "Failed to read Zarf credentials");
    return res.stdout || res.stderr;
  }

  async clearCache() {
    const res = await execCmd("zarf", ["tools", "clear-cache", "--no-color"], 15000);
    if (!res.ok) throw new Error(res.stderr || res.error || "Failed to clear Zarf cache");
    return res.stdout || "Cleared Zarf cache.";
  }

  async downloadInit({ directory = "", onLog } = {}) {
    const targetDir = directory || this.getInitCacheDir();
    fs.mkdirSync(targetDir, { recursive: true });
    const args = ["tools", "download-init", "--no-color", "-o", targetDir];
    return this.spawnStreaming("zarf", args, onLog, targetDir);
  }

  async registryCatalog(registry = "") {
    const args = ["tools", "registry", "catalog"];
    if (registry && String(registry).trim()) args.push(String(registry).trim());
    args.push("--full-ref", "--insecure", "--no-color");
    const res = await execCmd("zarf", args, 15000);
    if (!res.ok) return { ok: false, error: res.stderr || res.error, repos: [] };
    const repos = res.stdout
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(Boolean);
    return { ok: true, repos };
  }

  async registryTags(repoRef) {
    if (!repoRef || !String(repoRef).trim()) throw new Error("Repository reference is required.");
    const res = await execCmd("zarf", ["tools", "registry", "ls", String(repoRef).trim(), "--insecure", "--no-color"], 15000);
    if (!res.ok) throw new Error(res.stderr || res.error || "Failed to list tags");
    const tags = res.stdout
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(Boolean);
    return tags;
  }

  async registryManifest(imageRef) {
    if (!imageRef || !String(imageRef).trim()) throw new Error("Image reference is required.");
    const res = await execCmd("zarf", ["tools", "registry", "manifest", String(imageRef).trim(), "--insecure", "--no-color"], 15000);
    if (!res.ok) throw new Error(res.stderr || res.error || "Failed to fetch manifest");
    return res.stdout;
  }

  async registryDelete(imageRef) {
    if (!imageRef || !String(imageRef).trim()) throw new Error("Image reference is required.");
    const res = await execCmd("zarf", ["tools", "registry", "delete", String(imageRef).trim(), "--insecure", "--no-color"], 15000);
    if (!res.ok) throw new Error(res.stderr || res.error || "Failed to delete image");
    return res.stdout || `Deleted ${imageRef}.`;
  }

  async registryPrune({ onLog } = {}) {
    return this.spawnStreaming("zarf", ["tools", "registry", "prune", "--confirm", "--insecure", "--no-color"], onLog);
  }

  async registryCopy({ src, dst, onLog }) {
    if (!src || !dst) throw new Error("Source and destination image references are required.");
    return this.spawnStreaming("zarf", ["tools", "registry", "copy", String(src).trim(), String(dst).trim(), "--insecure", "--no-color"], onLog);
  }
}

module.exports = {
  ZarfManager,
  buildInitArgs,
  buildDestroyArgs,
  parseZarfStateSecret,
};
