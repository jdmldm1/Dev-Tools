const { spawn, execFile } = require("child_process");

/**
 * Manages Kubernetes Pod/Service inspection and active `kubectl port-forward` sessions.
 */
class PortForwardManager {
  constructor(outputChannel = null) {
    this.outputChannel = outputChannel;
    this.sessions = new Map();
    this._nextId = 1;
    this._listeners = new Set();
  }

  onDidChange(listener) {
    this._listeners.add(listener);
    return { dispose: () => this._listeners.delete(listener) };
  }

  _notify() {
    for (const fn of this._listeners) {
      try { fn(); } catch (_) {}
    }
  }

  _execKubectl(args, timeoutMs = 8000) {
    return new Promise((resolve) => {
      execFile("kubectl", args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) {
          resolve({ ok: false, error: (stderr || err.message || "kubectl failed").trim(), stdout: stdout || "" });
          return;
        }
        resolve({ ok: true, stdout: stdout || "", stderr: stderr || "" });
      });
    });
  }

  /**
   * List pods across namespaces (or a specific namespace) for the given kubectl context.
   */
  async listPods(context = "", namespace = "") {
    const args = [];
    if (context) args.push("--context", context);
    args.push("get", "pods");
    if (namespace) args.push("-n", namespace);
    else args.push("-A");
    args.push("-o", "json");

    const res = await this._execKubectl(args);
    if (!res.ok) return { ok: false, error: res.error, pods: [] };

    try {
      const data = JSON.parse(res.stdout || "{}");
      const items = Array.isArray(data.items) ? data.items : [];
      const pods = items.map((pod) => {
        const meta = pod.metadata || {};
        const status = pod.status || {};
        const containerStatuses = Array.isArray(status.containerStatuses) ? status.containerStatuses : [];
        const readyCount = containerStatuses.filter(c => c.ready).length;
        const totalCount = containerStatuses.length || (pod.spec && Array.isArray(pod.spec.containers) ? pod.spec.containers.length : 0);
        const restarts = containerStatuses.reduce((sum, c) => sum + (c.restartCount || 0), 0);
        const ports = [];
        for (const c of (pod.spec && Array.isArray(pod.spec.containers) ? pod.spec.containers : [])) {
          for (const p of (Array.isArray(c.ports) ? c.ports : [])) {
            if (p.containerPort) ports.push(p.containerPort);
          }
        }
        return {
          name: meta.name || "",
          namespace: meta.namespace || "default",
          phase: status.phase || "Unknown",
          ready: `${readyCount}/${totalCount}`,
          restarts,
          ports,
        };
      });
      return { ok: true, pods };
    } catch (err) {
      return { ok: false, error: `Failed to parse kubectl pods JSON: ${err.message}`, pods: [] };
    }
  }

  /**
   * List services across namespaces for quick port-forwarding.
   */
  async listServices(context = "", namespace = "") {
    const args = [];
    if (context) args.push("--context", context);
    args.push("get", "svc");
    if (namespace) args.push("-n", namespace);
    else args.push("-A");
    args.push("-o", "json");

    const res = await this._execKubectl(args);
    if (!res.ok) return { ok: false, error: res.error, services: [] };

    try {
      const data = JSON.parse(res.stdout || "{}");
      const items = Array.isArray(data.items) ? data.items : [];
      const services = items.map((svc) => {
        const meta = svc.metadata || {};
        const spec = svc.spec || {};
        const ports = (Array.isArray(spec.ports) ? spec.ports : []).map(p => ({
          name: p.name || "",
          port: p.port,
          targetPort: p.targetPort,
        }));
        return {
          name: meta.name || "",
          namespace: meta.namespace || "default",
          type: spec.type || "ClusterIP",
          ports,
        };
      });
      return { ok: true, services };
    } catch (err) {
      return { ok: false, error: `Failed to parse kubectl services JSON: ${err.message}`, services: [] };
    }
  }

  /**
   * Fetch recent logs for a pod.
   */
  async getPodLogs(context, namespace, podName, tailLines = 200) {
    const args = [];
    if (context) args.push("--context", context);
    if (namespace) args.push("-n", namespace);
    args.push("logs", podName, `--tail=${tailLines}`);
    return this._execKubectl(args, 10000);
  }

  /**
   * Start a background `kubectl port-forward` session.
   */
  startPortForward({ context = "", namespace = "default", resource, localPort, remotePort }) {
    if (!resource || !localPort || !remotePort) {
      throw new Error("resource, localPort, and remotePort are required");
    }
    const id = `pf-${this._nextId++}`;
    const args = [];
    if (context) args.push("--context", context);
    if (namespace) args.push("-n", namespace);
    args.push("port-forward", resource, `${localPort}:${remotePort}`);

    const proc = spawn("kubectl", args, { stdio: ["ignore", "pipe", "pipe"] });
    const session = {
      id,
      context: context || "default",
      namespace: namespace || "default",
      resource,
      localPort: Number(localPort),
      remotePort: Number(remotePort),
      startedAt: new Date().toISOString(),
      process: proc,
      lastError: "",
    };

    const log = (msg) => {
      if (this.outputChannel) this.outputChannel.appendLine(`[port-forward ${id}] ${msg.trimEnd()}`);
    };

    proc.stdout.on("data", chunk => log(String(chunk)));
    proc.stderr.on("data", chunk => {
      const text = String(chunk);
      session.lastError = text.trim();
      log(text);
    });
    proc.on("exit", (code) => {
      if (this.sessions.has(id)) {
        this.sessions.delete(id);
        log(`exited with code ${code}`);
        this._notify();
      }
    });

    this.sessions.set(id, session);
    this._notify();
    return session;
  }

  stopPortForward(id) {
    const session = this.sessions.get(id);
    if (!session) return false;
    this.sessions.delete(id);
    try { session.process.kill(); } catch (_) {}
    this._notify();
    return true;
  }

  listSessions() {
    return Array.from(this.sessions.values()).map(({ process: _proc, ...rest }) => rest);
  }

  dispose() {
    for (const id of Array.from(this.sessions.keys())) {
      this.stopPortForward(id);
    }
    this._listeners.clear();
  }
}

module.exports = { PortForwardManager };
