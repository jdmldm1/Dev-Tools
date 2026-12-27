class EnvSectionItem {
  constructor(vscode, id, label, icon, description = "") {
    this.id = `env-sec:${id}`;
    this.sectionId = id;
    this.label = label;
    this.description = description;
    this.collapsibleState = vscode.TreeItemCollapsibleState.Collapsed;
    this.contextValue = `envSection-${id}`;
    this.iconPath = new vscode.ThemeIcon(icon);
  }
}

class EnvInfoItem {
  constructor(vscode, label, description = "", icon = "info", command = null) {
    this.label = label;
    this.description = description;
    this.collapsibleState = vscode.TreeItemCollapsibleState.None;
    this.contextValue = "envInfo";
    this.iconPath = new vscode.ThemeIcon(icon);
    if (command) this.command = command;
  }
}

class DockerContainerItem {
  constructor(vscode, container) {
    this.container = container;
    this.label = container.name;
    this.description = `${container.image} · ${container.status}`;
    this.tooltip = `${container.name}\nImage: ${container.image}\nStatus: ${container.status}${container.ports ? `\nPorts: ${container.ports}` : ""}`;
    this.collapsibleState = vscode.TreeItemCollapsibleState.None;
    this.contextValue = container.running ? "dockerContainer-running" : "dockerContainer-stopped";
    this.iconPath = new vscode.ThemeIcon(
      container.running ? "vm-running" : "debug-stop",
      container.running && vscode.ThemeColor ? new vscode.ThemeColor("charts.green") : undefined
    );
    this.command = {
      command: "dev-tools.env.dockerLogs",
      title: "View Container Logs",
      arguments: [this],
    };
  }
}

class KubeContextItem {
  constructor(vscode, ctxName, isCurrent, isKind, opts = {}) {
    this.contextName = ctxName;
    this.isCurrent = isCurrent;
    this.isKind = isKind;
    this.zarfInitialized = !!opts.zarfInitialized;
    this.reachable = opts.reachable !== false;
    this.label = ctxName;
    const tags = [];
    if (isCurrent) tags.push("active");
    else if (isKind) tags.push("kind");
    if (!this.reachable) tags.push("unreachable");
    else if (this.zarfInitialized) tags.push("zarf");
    this.description = tags.join(" · ");
    const installMethod = this.zarfInitialized ? "Zarf" : "Helm";
    this.tooltip = `Kubernetes context: ${ctxName}${isCurrent ? " (current)" : ""}\nStatus: ${this.reachable ? "reachable" : "unreachable"}\nZarf: ${this.zarfInitialized ? "initialized" : "not initialized"}\nPeriscope quick-install method: ${installMethod}`;
    this.collapsibleState = vscode.TreeItemCollapsibleState.None;
    const ctxParts = ["kubeContext"];
    if (isCurrent) ctxParts.push("active");
    if (isKind) ctxParts.push("kind");
    if (this.zarfInitialized) ctxParts.push("zarf");
    this.contextValue = ctxParts.join("-");
    this.kindClusterName = isKind ? ctxName.replace(/^kind-/, "") : "";
    this.iconPath = new vscode.ThemeIcon(
      !this.reachable ? "warning" : (isCurrent ? "pass-filled" : "server-environment"),
      vscode.ThemeColor
        ? (!this.reachable
          ? new vscode.ThemeColor("charts.yellow")
          : (isCurrent ? new vscode.ThemeColor("charts.green") : undefined))
        : undefined
    );
    if (!isCurrent) {
      this.command = {
        command: "dev-tools.env.useContext",
        title: "Switch kubectl Context",
        arguments: [this],
      };
    }
  }
}

class HelmReleaseItem {
  constructor(vscode, release, kubeContext = "") {
    this.release = release;
    this.kubeContext = kubeContext;
    const name = release.name || "release";
    const ns = release.namespace || "default";
    const status = release.status || "";
    const chart = release.chart || "";
    this.label = name;
    this.description = `${ns} · ${chart}${status ? ` (${status})` : ""}`;
    this.tooltip = `Helm Release: ${name}\nNamespace: ${ns}\nChart: ${chart}\nRevision: ${release.revision || ""}\nStatus: ${status}`;
    this.collapsibleState = vscode.TreeItemCollapsibleState.None;
    this.contextValue = "helmRelease";
    const isHealthy = String(status).toLowerCase() === "deployed";
    this.iconPath = new vscode.ThemeIcon(
      isHealthy ? "package" : "warning",
      vscode.ThemeColor ? new vscode.ThemeColor(isHealthy ? "charts.blue" : "charts.yellow") : undefined
    );
    this.command = {
      command: "dev-tools.env.helmValues",
      title: "Open Helm Release Values (YAML)",
      arguments: [this],
    };
  }
}

class KubePodItem {
  constructor(vscode, pod, kubeContext = "") {
    this.pod = pod;
    this.kubeContext = kubeContext;
    this.label = pod.name;
    this.description = `${pod.namespace} · ${pod.phase} (${pod.ready})${pod.restarts ? ` · ${pod.restarts} restarts` : ""}`;
    this.tooltip = `Pod: ${pod.name}\nNamespace: ${pod.namespace}\nPhase: ${pod.phase}\nReady: ${pod.ready}\nRestarts: ${pod.restarts}`;
    this.collapsibleState = vscode.TreeItemCollapsibleState.None;
    this.contextValue = "kubePod";
    const isRunning = pod.phase === "Running" || pod.phase === "Succeeded";
    this.iconPath = new vscode.ThemeIcon(
      isRunning ? "circle-filled" : "warning",
      vscode.ThemeColor
        ? new vscode.ThemeColor(isRunning ? "charts.green" : "charts.yellow")
        : undefined
    );
    this.command = {
      command: "dev-tools.env.podLogs",
      title: "View Pod Logs",
      arguments: [this],
    };
  }
}

class PortForwardItem {
  constructor(vscode, session) {
    this.session = session;
    this.label = `${session.resource} (${session.localPort} → ${session.remotePort})`;
    this.description = `${session.namespace} · localhost:${session.localPort}`;
    this.tooltip = `Port Forward: ${session.resource}\nNamespace: ${session.namespace}\nContext: ${session.context}\nLocal: http://localhost:${session.localPort}\nRemote Port: ${session.remotePort}`;
    this.collapsibleState = vscode.TreeItemCollapsibleState.None;
    this.contextValue = "portForwardSession";
    this.iconPath = new vscode.ThemeIcon(
      "plug",
      vscode.ThemeColor ? new vscode.ThemeColor("charts.green") : undefined
    );
  }
}

class EnvironmentTreeProvider {
  constructor(vscode, { clusterManager, helmManager, zarfManager, servicesManager, portForwardManager = null }) {
    this.vscode = vscode;
    this.clusterManager = clusterManager;
    this.helmManager = helmManager;
    this.zarfManager = zarfManager;
    this.servicesManager = servicesManager;
    this.portForwardManager = portForwardManager;
    this._onDidChangeTreeData = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._onDidChangeTreeData.event;
  }

  refresh() {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element) {
    return element;
  }

  async getChildren(element) {
    if (!element) {
      const pfCount = this.portForwardManager ? this.portForwardManager.listSessions().length : 0;
      return [
        new EnvSectionItem(this.vscode, "docker", "Docker Containers", "vm", "live"),
        new EnvSectionItem(this.vscode, "kube", "Kubernetes Contexts", "server-environment", "kubectl"),
        new EnvSectionItem(this.vscode, "pods", "Pods & Workloads", "layers", "active ctx"),
        new EnvSectionItem(this.vscode, "portforwards", "Port Forwards", "plug", pfCount ? `${pfCount} active` : "none"),
        new EnvSectionItem(this.vscode, "helm", "Helm Releases", "package", "active ctx"),
      ];
    }

    if (element.sectionId === "docker") {
      try {
        const res = await this.servicesManager.listDockerContainers(true);
        if (!res.ok) {
          return [
            new EnvInfoItem(
              this.vscode,
              "Docker unavailable",
              "Open Docker setup",
              "warning",
              { command: "dev-tools.openTool", title: "Open Docker", arguments: ["docker"] }
            ),
          ];
        }
        if (!res.containers.length) {
          return [
            new EnvInfoItem(
              this.vscode,
              "No containers found",
              "Click to open Docker tool",
              "info",
              { command: "dev-tools.openTool", title: "Open Docker", arguments: ["docker"] }
            ),
          ];
        }
        const sorted = [...res.containers].sort((a, b) => Number(b.running) - Number(a.running) || a.name.localeCompare(b.name));
        return sorted.map(c => new DockerContainerItem(this.vscode, c));
      } catch (err) {
        return [new EnvInfoItem(this.vscode, "Failed to query Docker", err.message, "error")];
      }
    }

    if (element.sectionId === "kube") {
      try {
        if (this.zarfManager && typeof this.zarfManager.listContexts === "function") {
          const zCtxRes = await this.zarfManager.listContexts();
          if (zCtxRes.ok && zCtxRes.contexts.length) {
            return zCtxRes.contexts.map(
              c => new KubeContextItem(this.vscode, c.name, !!c.isCurrent, c.name.startsWith("kind-"), {
                zarfInitialized: !!c.initialized,
                reachable: c.reachable !== false,
              })
            );
          }
        }
        const ctxRes = await this.helmManager.listContexts();
        if (!ctxRes.ok || !ctxRes.contexts.length) {
          return [
            new EnvInfoItem(
              this.vscode,
              "No kubectl contexts",
              "Open Clusters setup",
              "info",
              { command: "dev-tools.openTool", title: "Open Clusters", arguments: ["clusters"] }
            ),
          ];
        }
        return ctxRes.contexts.map(
          name => new KubeContextItem(this.vscode, name, name === ctxRes.currentContext, name.startsWith("kind-"))
        );
      } catch (err) {
        return [new EnvInfoItem(this.vscode, "Failed to read kubeconfig", err.message, "error")];
      }
    }

    if (element.sectionId === "pods") {
      if (!this.portForwardManager) {
        return [new EnvInfoItem(this.vscode, "Pods unavailable", "Manager not initialized", "warning")];
      }
      try {
        const ctxRes = await this.helmManager.listContexts();
        const curCtx = ctxRes.currentContext || "";
        const podsRes = await this.portForwardManager.listPods(curCtx);
        if (!podsRes.ok) {
          return [new EnvInfoItem(this.vscode, "Unable to list pods", podsRes.error || "kubectl error", "warning")];
        }
        if (!podsRes.pods.length) {
          return [new EnvInfoItem(this.vscode, "No pods found", curCtx || "default context", "info")];
        }
        const sorted = [...podsRes.pods].sort((a, b) => a.namespace.localeCompare(b.namespace) || a.name.localeCompare(b.name));
        return sorted.map(p => new KubePodItem(this.vscode, p, curCtx));
      } catch (err) {
        return [new EnvInfoItem(this.vscode, "Failed to list pods", err.message, "error")];
      }
    }

    if (element.sectionId === "portforwards") {
      if (!this.portForwardManager) {
        return [new EnvInfoItem(this.vscode, "Port forwarding unavailable", "Manager not initialized", "warning")];
      }
      const sessions = this.portForwardManager.listSessions();
      if (!sessions.length) {
        return [
          new EnvInfoItem(
            this.vscode,
            "No active port forwards",
            "Click to start one",
            "add",
            { command: "dev-tools.env.startPortForward", title: "Start Port Forward" }
          ),
        ];
      }
      return sessions.map(s => new PortForwardItem(this.vscode, s));
    }

    if (element.sectionId === "helm") {
      try {
        const ctxRes = await this.helmManager.listContexts();
        const curCtx = ctxRes.currentContext || "";
        const relRes = await this.helmManager.listReleases(curCtx);
        if (!relRes.ok) {
          return [
            new EnvInfoItem(
              this.vscode,
              "Helm unavailable",
              "Open Helm tool",
              "warning",
              { command: "dev-tools.openTool", title: "Open Helm", arguments: ["helm"] }
            ),
          ];
        }
        if (!relRes.releases.length) {
          return [
            new EnvInfoItem(
              this.vscode,
              "No Helm releases",
              curCtx || "default context",
              "info",
              { command: "dev-tools.openTool", title: "Open Helm", arguments: ["helm"] }
            ),
          ];
        }
        return relRes.releases.map(r => new HelmReleaseItem(this.vscode, r, curCtx));
      } catch (err) {
        return [new EnvInfoItem(this.vscode, "Failed to list Helm releases", err.message, "error")];
      }
    }

    return [];
  }
}

module.exports = {
  EnvironmentTreeProvider,
  EnvSectionItem,
  EnvInfoItem,
  DockerContainerItem,
  KubeContextItem,
  KubePodItem,
  PortForwardItem,
  HelmReleaseItem,
};
