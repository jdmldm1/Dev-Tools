const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile, spawn } = require("child_process");

function execCmd(cmd, args, timeout = 12000) {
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

function buildUpgradeArgs({
  release,
  chart,
  namespace = "default",
  createNamespace = true,
  version = "",
  valuesFile = "",
  wait = false,
  atomic = false,
  dryRun = false,
  kubeContext = "",
} = {}) {
  const args = ["upgrade", "--install", String(release || "").trim(), String(chart || "").trim()];
  if (namespace && String(namespace).trim()) {
    args.push("-n", String(namespace).trim());
  }
  if (createNamespace) args.push("--create-namespace");
  if (version && String(version).trim()) args.push("--version", String(version).trim());
  if (valuesFile) args.push("-f", valuesFile);
  if (wait) args.push("--wait");
  if (atomic) args.push("--atomic");
  if (dryRun) args.push("--dry-run", "--debug");
  if (kubeContext && String(kubeContext).trim()) args.push("--kube-context", String(kubeContext).trim());
  return args;
}

class HelmManager {
  async checkPrereqs() {
    const [helmRes, kubectlRes] = await Promise.all([
      execCmd("helm", ["version", "--short"]),
      execCmd("kubectl", ["version", "--client", "--output=json"]),
    ]);
    let kubectlVersion = "";
    if (kubectlRes.ok && kubectlRes.stdout) {
      try {
        kubectlVersion = JSON.parse(kubectlRes.stdout).clientVersion?.gitVersion || "";
      } catch (_) {
        kubectlVersion = kubectlRes.stdout.split(/\r?\n/)[0];
      }
    }
    return {
      helm: { installed: helmRes.ok, version: helmRes.stdout || helmRes.stderr },
      kubectl: { installed: kubectlRes.ok, version: kubectlVersion },
    };
  }

  async listContexts() {
    const [listRes, curRes] = await Promise.all([
      execCmd("kubectl", ["config", "get-contexts", "-o", "name"]),
      execCmd("kubectl", ["config", "current-context"]),
    ]);
    return {
      ok: listRes.ok,
      currentContext: curRes.ok ? curRes.stdout.trim() : "",
      contexts: listRes.ok ? listRes.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean) : [],
      error: listRes.ok ? "" : (listRes.stderr || listRes.error),
    };
  }

  async listReleases(kubeContext = "") {
    const args = ["list", "-A", "-o", "json"];
    if (kubeContext) args.push("--kube-context", kubeContext);
    const res = await execCmd("helm", args, 15000);
    if (!res.ok) return { ok: false, error: res.stderr || res.error, releases: [] };
    try {
      const parsed = JSON.parse(res.stdout || "[]");
      return { ok: true, releases: Array.isArray(parsed) ? parsed : [] };
    } catch (_) {
      return { ok: true, releases: [] };
    }
  }

  async getReleaseValues({ release, namespace = "default", all = false, kubeContext = "" }) {
    const args = ["get", "values", release, "-n", namespace, "-o", "yaml"];
    if (all) args.push("--all");
    if (kubeContext) args.push("--kube-context", kubeContext);
    const res = await execCmd("helm", args, 15000);
    if (!res.ok) throw new Error(res.stderr || res.error || "Failed to fetch values");
    return res.stdout;
  }

  async getReleaseManifest({ release, namespace = "default", kubeContext = "" }) {
    const args = ["get", "manifest", release, "-n", namespace];
    if (kubeContext) args.push("--kube-context", kubeContext);
    const res = await execCmd("helm", args, 15000);
    if (!res.ok) throw new Error(res.stderr || res.error || "Failed to fetch manifest");
    return res.stdout;
  }

  async getReleaseHistory({ release, namespace = "default", kubeContext = "" }) {
    const args = ["history", release, "-n", namespace, "-o", "json"];
    if (kubeContext) args.push("--kube-context", kubeContext);
    const res = await execCmd("helm", args, 15000);
    if (!res.ok) throw new Error(res.stderr || res.error || "Failed to fetch history");
    try {
      const parsed = JSON.parse(res.stdout || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  async showChartValues(chart, version = "") {
    const args = ["show", "values", chart];
    if (version && String(version).trim()) args.push("--version", String(version).trim());
    const res = await execCmd("helm", args, 20000);
    if (!res.ok) throw new Error(res.stderr || res.error || "Failed to inspect chart values");
    return res.stdout;
  }

  async listRepos() {
    const res = await execCmd("helm", ["repo", "list", "-o", "json"], 10000);
    if (!res.ok) {
      if ((res.stderr || "").toLowerCase().includes("no repositories")) {
        return { ok: true, repos: [] };
      }
      return { ok: false, error: res.stderr || res.error, repos: [] };
    }
    try {
      const parsed = JSON.parse(res.stdout || "[]");
      return { ok: true, repos: Array.isArray(parsed) ? parsed : [] };
    } catch (_) {
      return { ok: true, repos: [] };
    }
  }

  async addRepo({ name, url }) {
    const res = await execCmd("helm", ["repo", "add", name, url], 20000);
    if (!res.ok) throw new Error(res.stderr || res.error || "Failed to add repo");
    return res.stdout || `Added repo "${name}".`;
  }

  async removeRepo(name) {
    const res = await execCmd("helm", ["repo", "remove", name], 10000);
    if (!res.ok) throw new Error(res.stderr || res.error || "Failed to remove repo");
    return res.stdout || `Removed repo "${name}".`;
  }

  async updateRepos(onLog) {
    return this.spawnStreaming("helm", ["repo", "update"], onLog);
  }

  async searchRepo(query) {
    const args = ["search", "repo", query || "", "-o", "json"];
    const res = await execCmd("helm", args, 15000);
    if (!res.ok) throw new Error(res.stderr || res.error || "Search failed");
    try {
      const parsed = JSON.parse(res.stdout || "[]");
      return Array.isArray(parsed) ? parsed.slice(0, 50) : [];
    } catch (_) {
      return [];
    }
  }

  spawnStreaming(cmd, args, onLog) {
    if (onLog) onLog(`$ ${cmd} ${args.join(" ")}\n`);
    return new Promise((resolve, reject) => {
      const child = spawn(cmd, args, { windowsHide: true }); // nosemgrep: javascript.lang.security.detect-child-process.detect-child-process - spawn without a shell; arguments are passed as an array
      child.stdout.on("data", d => onLog && onLog(d.toString()));
      child.stderr.on("data", d => onLog && onLog(d.toString()));
      child.on("error", err => reject(err));
      child.on("close", code => {
        if (code === 0) resolve({ ok: true });
        else reject(new Error(`${cmd} exited with code ${code}`));
      });
    });
  }

  async upgradeInstall({
    release,
    chart,
    namespace,
    createNamespace,
    version,
    valuesYaml,
    wait,
    atomic,
    dryRun,
    kubeContext,
    onLog,
  }) {
    if (!release || !String(release).trim()) throw new Error("Release name is required.");
    if (!chart || !String(chart).trim()) throw new Error("Chart name, path, or OCI URL is required.");

    let tmpFile = null;
    try {
      if (valuesYaml && String(valuesYaml).trim()) {
        tmpFile = path.join(os.tmpdir(), `helm-values-${process.pid}-${Date.now()}.yaml`);
        fs.writeFileSync(tmpFile, valuesYaml, "utf8");
      }
      const args = buildUpgradeArgs({
        release,
        chart,
        namespace,
        createNamespace,
        version,
        valuesFile: tmpFile || "",
        wait,
        atomic,
        dryRun,
        kubeContext,
      });
      return await this.spawnStreaming("helm", args, onLog);
    } finally {
      if (tmpFile) {
        try {
          fs.unlinkSync(tmpFile);
        } catch (_) {}
      }
    }
  }

  async uninstall({ release, namespace = "default", kubeContext = "", onLog }) {
    const args = ["uninstall", release, "-n", namespace];
    if (kubeContext) args.push("--kube-context", kubeContext);
    return this.spawnStreaming("helm", args, onLog);
  }

  async rollback({ release, revision, namespace = "default", kubeContext = "", onLog }) {
    const args = ["rollback", release, String(revision), "-n", namespace];
    if (kubeContext) args.push("--kube-context", kubeContext);
    return this.spawnStreaming("helm", args, onLog);
  }
}

module.exports = {
  HelmManager,
  buildUpgradeArgs,
};
