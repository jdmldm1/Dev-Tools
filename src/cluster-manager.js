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

function isValidClusterName(name) {
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(String(name || ""));
}

class ClusterManager {
  async checkPrereqs() {
    const [kindRes, dockerRes, kubectlRes] = await Promise.all([
      execCmd("kind", ["version"]),
      execCmd("docker", ["info", "--format", "{{.ServerVersion}}"]),
      execCmd("kubectl", ["version", "--client", "--output=json"]),
    ]);

    let kubectlVersion = "";
    if (kubectlRes.ok && kubectlRes.stdout) {
      try {
        const parsed = JSON.parse(kubectlRes.stdout);
        kubectlVersion = parsed.clientVersion?.gitVersion || "";
      } catch (_) {
        kubectlVersion = kubectlRes.stdout.split(/\r?\n/)[0];
      }
    }

    return {
      kind: { installed: kindRes.ok, version: kindRes.stdout || kindRes.stderr },
      docker: { running: dockerRes.ok, version: dockerRes.stdout || dockerRes.stderr },
      kubectl: { installed: kubectlRes.ok, version: kubectlVersion },
    };
  }

  async listClusters() {
    const [clustersRes, ctxRes] = await Promise.all([
      execCmd("kind", ["get", "clusters"]),
      execCmd("kubectl", ["config", "current-context"]),
    ]);

    const currentContext = ctxRes.ok ? ctxRes.stdout.trim() : "";
    if (!clustersRes.ok) {
      return { ok: false, error: clustersRes.stderr || clustersRes.error, currentContext, clusters: [] };
    }

    const names = clustersRes.stdout
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(Boolean);

    const clusters = await Promise.all(
      names.map(async name => {
        const nodesRes = await execCmd("kind", ["get", "nodes", "--name", name]);
        const nodes = nodesRes.ok
          ? nodesRes.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
          : [];
        return {
          name,
          nodes,
          isCurrent: currentContext === `kind-${name}`,
        };
      })
    );

    return { ok: true, currentContext, clusters };
  }

  async createCluster({ name, configYaml, wait = "60s", image = "", onLog }) {
    const clusterName = String(name || "dev").trim();
    if (!isValidClusterName(clusterName)) {
      throw new Error("Invalid cluster name. Use lowercase letters, numbers, and hyphens only.");
    }

    let tmpFile = null;
    try {
      const args = ["create", "cluster", "--name", clusterName];
      if (configYaml && configYaml.trim()) {
        tmpFile = path.join(os.tmpdir(), `kind-config-${process.pid}-${Date.now()}.yaml`);
        fs.writeFileSync(tmpFile, configYaml, "utf8");
        args.push("--config", tmpFile);
      }
      if (wait && String(wait).trim()) {
        args.push("--wait", String(wait).trim());
      }
      if (image && String(image).trim()) {
        args.push("--image", String(image).trim());
      }

      if (onLog) onLog(`$ kind ${args.join(" ")}\n`);

      return await new Promise((resolve, reject) => {
        const child = spawn("kind", args, { windowsHide: true });
        child.stdout.on("data", d => onLog && onLog(d.toString()));
        child.stderr.on("data", d => onLog && onLog(d.toString()));
        child.on("error", err => reject(err));
        child.on("close", code => {
          if (code === 0) resolve({ ok: true, name: clusterName });
          else reject(new Error(`kind exited with code ${code}`));
        });
      });
    } finally {
      if (tmpFile) {
        try {
          fs.unlinkSync(tmpFile);
        } catch (_) {}
      }
    }
  }

  async deleteCluster(name) {
    if (!isValidClusterName(name)) {
      throw new Error("Invalid cluster name.");
    }
    const res = await execCmd("kind", ["delete", "cluster", "--name", name], 60000);
    if (!res.ok) throw new Error(res.stderr || res.error || "Failed to delete cluster");
    return res;
  }

  async useContext(name) {
    if (!isValidClusterName(name)) {
      throw new Error("Invalid cluster name.");
    }
    const res = await execCmd("kubectl", ["config", "use-context", `kind-${name}`]);
    if (!res.ok) throw new Error(res.stderr || res.error || "Failed to switch context");
    return res;
  }
}

module.exports = {
  ClusterManager,
  isValidClusterName,
};
