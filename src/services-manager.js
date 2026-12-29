const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile, spawn } = require("child_process");

function execCmd(cmd, args, timeout = 10000) {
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

function streamCmd(cmd, args, onLog) {
  return new Promise((resolve, reject) => {
    if (onLog) onLog(`$ ${cmd} ${args.join(" ")}\n`);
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

function buildNatsDockerArgs({
  name = "nats",
  image = "nats:latest",
  clientPort = 4222,
  httpPort = 8222,
  clusterPort = 6222,
  jetstream = true,
} = {}) {
  const args = [
    "run", "-d",
    "--name", String(name || "nats").trim(),
    "--restart", "unless-stopped",
    "-p", `${Number(clientPort) || 4222}:4222`,
    "-p", `${Number(httpPort) || 8222}:8222`,
    "-p", `${Number(clusterPort) || 6222}:6222`,
    String(image || "nats:latest").trim(),
    "-m", "8222",
  ];
  if (jetstream) args.push("-js");
  return args;
}

function buildPortainerDockerArgs({
  name = "portainer",
  image = "portainer/portainer-ce:latest",
  httpsPort = 9443,
  httpPort = 9000,
  edgePort = 8000,
  volume = "portainer_data",
  passwordFile = "",
} = {}) {
  const args = [
    "run", "-d",
    "--name", String(name || "portainer").trim(),
    "--restart", "unless-stopped",
    "-p", `${Number(edgePort) || 8000}:8000`,
    "-p", `${Number(httpsPort) || 9443}:9443`,
    "-p", `${Number(httpPort) || 9000}:9000`,
    "-v", "/var/run/docker.sock:/var/run/docker.sock",
    "-v", `${String(volume || "portainer_data").trim()}:/data`,
  ];
  if (passwordFile) {
    args.push("-v", `${passwordFile}:/tmp/portainer_admin_pass:ro`);
  }
  args.push(String(image || "portainer/portainer-ce:latest").trim());
  if (passwordFile) {
    args.push("--admin-password-file", "/tmp/portainer_admin_pass");
  }
  return args;
}

const DEFAULT_PERISCOPE_CHART = "https://github.com/jdmldm1/Periscope/releases/download/v1.4.4/periscope-0.4.4.tgz";
const DEFAULT_PERISCOPE_VERSION = "";

function buildPeriscopeHelmArgs({
  release = "periscope",
  chart = DEFAULT_PERISCOPE_CHART,
  namespace = "periscope",
  version = DEFAULT_PERISCOPE_VERSION,
  serviceType = "NodePort",
  nodePort = 30080,
  kubeContext = "",
} = {}) {
  const chartRef = String(chart || DEFAULT_PERISCOPE_CHART).trim();
  const args = [
    "upgrade", "--install",
    String(release || "periscope").trim(),
    chartRef,
    "--namespace", String(namespace || "periscope").trim(),
    "--create-namespace",
  ];
  const isArchiveRef = /\.(?:tgz|tar\.gz)$/i.test(chartRef);
  if (!isArchiveRef && version && String(version).trim()) {
    args.push("--version", String(version).trim());
  }
  if (serviceType && String(serviceType).trim()) {
    args.push("--set", `service.type=${String(serviceType).trim()}`);
  }
  if (serviceType === "NodePort" && nodePort) {
    args.push("--set", `service.nodePort=${Number(nodePort)}`);
  }
  if (kubeContext && String(kubeContext).trim()) {
    args.push("--kube-context", String(kubeContext).trim());
  }
  return args;
}

const WINDOWS_TOOLS = [
  { id: "nats", label: "NATS CLI", exe: "nats.exe", repo: "nats-io/natscli" },
  { id: "zarf", label: "Zarf CLI + Init Package", exe: "zarf.exe", repo: "zarf-dev/zarf" },
  { id: "kind", label: "kind", exe: "kind.exe", repo: "kubernetes-sigs/kind" },
  { id: "helm", label: "Helm", exe: "helm.exe", repo: "helm/helm" },
  { id: "k9s", label: "k9s", exe: "k9s.exe", repo: "derailed/k9s" },
  { id: "kubectl", label: "kubectl", exe: "kubectl.exe", repo: "kubernetes/kubernetes" },
];

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: { "User-Agent": "dev-tools-extension", Accept: "application/vnd.github+json" },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return res.json();
}

async function fetchText(url) {
  const res = await fetch(url, {
    headers: { "User-Agent": "dev-tools-extension" },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return res.text();
}

async function downloadFile(url, destPath, onLog) {
  if (onLog) onLog(`Downloading ${url}\n  -> ${destPath}\n`);
  const res = await fetch(url, {
    headers: { "User-Agent": "dev-tools-extension" },
    redirect: "follow",
  });
  if (!res.ok) throw new Error(`Download failed (${res.status}) for ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, buf);
  if (onLog) onLog(`  Saved ${(buf.length / (1024 * 1024)).toFixed(2)} MB\n`);
}

function findFileRecursive(dir, targetName) {
  const lower = targetName.toLowerCase();
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal - path parts come from readdir, constants or validated ids
    if (entry.isDirectory()) {
      const found = findFileRecursive(full, targetName);
      if (found) return found;
    } else if (entry.name.toLowerCase() === lower) {
      return full;
    }
  }
  return "";
}

async function extractZipWindows(zipPath, destDir) {
  const psScript = `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`;
  const res = await execCmd("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", psScript], 60000);
  if (!res.ok) {
    throw new Error(res.stderr || res.error || "Expand-Archive failed");
  }
}

class ServicesManager {
  getDefaultBinDir() {
    return path.join(os.homedir(), ".dev-tools", "bin");
  }

  getZarfCacheDir() {
    return path.join(os.homedir(), ".zarf-cache");
  }

  ensureProcessPath(dir) {
    const cur = process.env.PATH || "";
    const parts = cur.split(path.delimiter).filter(Boolean);
    if (!parts.some(p => p.toLowerCase() === dir.toLowerCase())) {
      process.env.PATH = `${dir}${path.delimiter}${cur}`;
    }
  }

  async isDirInWindowsUserPath(dir) {
    if (process.platform !== "win32") return false;
    const res = await execCmd("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-Command",
      "[Environment]::GetEnvironmentVariable('Path', 'User')",
    ]);
    if (!res.ok) return false;
    const norm = dir.replace(/\\+$/, "").toLowerCase();
    return res.stdout
      .split(";")
      .map(s => s.trim().replace(/\\+$/, "").toLowerCase())
      .filter(Boolean)
      .includes(norm);
  }

  async addDirToWindowsUserPath(dir, onLog) {
    if (process.platform !== "win32") {
      throw new Error("Windows User PATH modification is only supported on Windows.");
    }
    fs.mkdirSync(dir, { recursive: true });
    this.ensureProcessPath(dir);
    const escaped = dir.replace(/'/g, "''");
    const psScript = [
      `$dir = '${escaped}'`,
      `$cur = [Environment]::GetEnvironmentVariable('Path', 'User')`,
      `if (-not $cur) { $cur = '' }`,
      `$parts = $cur -split ';' | Where-Object { $_.Trim() -ne '' }`,
      `$norm = $dir.TrimEnd('\\').ToLowerInvariant()`,
      `$exists = $parts | Where-Object { $_.TrimEnd('\\').ToLowerInvariant() -eq $norm }`,
      `if (-not $exists) {`,
      `  $newPath = (@($parts) + $dir) -join ';'`,
      `  [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')`,
      `  Write-Output "ADDED"`,
      `} else {`,
      `  Write-Output "PRESENT"`,
      `}`,
    ].join("; ");

    const res = await execCmd("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", psScript], 15000);
    if (!res.ok) throw new Error(res.stderr || res.error || "Failed to update User PATH");
    if (onLog) {
      onLog(res.stdout.includes("ADDED")
        ? `Added "${dir}" to Windows User PATH (open a new terminal to pick it up).\n`
        : `"${dir}" is already in Windows User PATH.\n`);
    }
    return { ok: true, added: res.stdout.includes("ADDED"), dir };
  }

  async inspectDockerContainer(name) {
    const res = await execCmd("docker", [
      "ps", "-a",
      "--filter", `name=^/${name}$`,
      "--format", "{{.Names}}\t{{.State}}\t{{.Status}}\t{{.Image}}\t{{.Ports}}",
    ]);
    if (!res.ok) return { exists: false, running: false, status: "", image: "", ports: "" };
    const line = res.stdout.split(/\r?\n/).find(Boolean);
    if (!line) return { exists: false, running: false, status: "", image: "", ports: "" };
    const [, state = "", status = "", image = "", ports = ""] = line.split("\t");
    return {
      exists: true,
      running: state.toLowerCase() === "running",
      state,
      status,
      image,
      ports,
    };
  }

  async listDockerContainers(all = true) {
    const args = ["ps"];
    if (all) args.push("-a");
    args.push("--format", "{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.State}}\t{{.Status}}\t{{.Ports}}");
    const res = await execCmd("docker", args, 8000);
    if (!res.ok) {
      return { ok: false, error: res.stderr || res.error || "Unable to list Docker containers", containers: [] };
    }
    const containers = res.stdout
      .split(/\r?\n/)
      .filter(Boolean)
      .map(line => {
        const [id = "", name = "", image = "", state = "", status = "", ports = ""] = line.split("\t");
        return {
          id,
          name,
          image,
          state,
          running: state.toLowerCase() === "running",
          status,
          ports,
        };
      });
    return { ok: true, containers };
  }

  async dockerContainerAction({ name, action, onLog }) {
    const cName = String(name || "").trim();
    if (!cName) throw new Error("Container name is required.");
    if (action === "start") {
      await streamCmd("docker", ["start", cName], onLog);
    } else if (action === "stop") {
      await streamCmd("docker", ["stop", cName], onLog);
    } else if (action === "restart") {
      await streamCmd("docker", ["restart", cName], onLog);
    } else if (action === "remove") {
      await streamCmd("docker", ["rm", "-f", cName], onLog);
    } else if (action === "logs") {
      await streamCmd("docker", ["logs", "--tail", "150", cName], onLog);
    } else {
      throw new Error(`Unsupported Docker container action "${action}"`);
    }
  }

  async checkPrereqsAndStatus(binDir = this.getDefaultBinDir()) {
    const whichCmd = process.platform === "win32" ? "where" : "which";
    const [
      dockerRes,
      kubectlRes,
      helmRes,
      ctxRes,
      natsContainer,
      portainerContainer,
      inUserPath,
    ] = await Promise.all([
      execCmd("docker", ["info", "--format", "{{.ServerVersion}}"]),
      execCmd("kubectl", ["version", "--client", "--output=json"]),
      execCmd("helm", ["version", "--short"]),
      execCmd("kubectl", ["config", "current-context"]),
      this.inspectDockerContainer("nats"),
      this.inspectDockerContainer("portainer"),
      this.isDirInWindowsUserPath(binDir),
    ]);

    const currentContext = ctxRes.ok ? ctxRes.stdout.trim() : "";

    let periscope = { installed: false, status: "", namespace: "periscope" };
    const periscopeByContext = {};
    if (helmRes.ok) {
      const ctxListRes = await execCmd("kubectl", ["config", "get-contexts", "-o", "name"], 5000);
      const allCtxs = ctxListRes.ok
        ? ctxListRes.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
        : (currentContext ? [currentContext] : []);
      const targetCtxs = allCtxs.filter(c => c.startsWith("kind-") || c === currentContext);
      await Promise.all(
        targetCtxs.map(async ctx => {
          const hRes = await execCmd("helm", ["status", "periscope", "-n", "periscope", "--kube-context", ctx, "-o", "json"], 6000);
          if (hRes.ok && hRes.stdout) {
            try {
              const parsed = JSON.parse(hRes.stdout);
              periscopeByContext[ctx] = {
                installed: true,
                status: parsed.info?.status || "deployed",
                version: parsed.chart?.metadata?.version || "",
                namespace: parsed.namespace || "periscope",
              };
            } catch (_) {
              periscopeByContext[ctx] = { installed: true, status: "deployed", namespace: "periscope" };
            }
          } else {
            periscopeByContext[ctx] = { installed: false, status: "", namespace: "periscope" };
          }
        })
      );
      if (currentContext && periscopeByContext[currentContext]) {
        periscope = periscopeByContext[currentContext];
      }
    }

    const tools = await Promise.all(
      WINDOWS_TOOLS.map(async t => {
        const binName = process.platform === "win32" ? t.exe : t.id;
        const binRes = await execCmd(whichCmd, [binName], 3000);
        const foundPath = binRes.ok && binRes.stdout ? binRes.stdout.split(/\r?\n/)[0].trim() : "";
        const inBinDir = fs.existsSync(path.join(binDir, binName)); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal - path parts come from readdir, constants or validated ids
        return {
          id: t.id,
          label: t.label,
          exe: t.exe,
          installed: !!foundPath || inBinDir,
          path: foundPath || (inBinDir ? path.join(binDir, binName) : ""), // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal - path parts come from readdir, constants or validated ids
        };
      })
    );

    let zarfInitFound = false;
    let zarfInitPath = "";
    try {
      const cacheDir = this.getZarfCacheDir();
      if (fs.existsSync(cacheDir)) {
        const match = fs.readdirSync(cacheDir).find(n => /^zarf-init-.*\.tar\.zst$/i.test(n));
        if (match) {
          zarfInitFound = true;
          zarfInitPath = path.join(cacheDir, match);
        }
      }
    } catch (_) {}

    return {
      platform: process.platform,
      binDir,
      inUserPath,
      docker: { running: dockerRes.ok, version: dockerRes.stdout || dockerRes.stderr },
      kubectl: { installed: kubectlRes.ok },
      helm: { installed: helmRes.ok, version: helmRes.stdout },
      currentContext,
      nats: natsContainer,
      portainer: portainerContainer,
      periscope,
      periscopeByContext,
      tools,
      zarfInit: { found: zarfInitFound, path: zarfInitPath },
    };
  }

  async natsAction({ action, name = "nats", clientPort = 4222, httpPort = 8222, jetstream = true, onLog }) {
    const cName = String(name || "nats").trim();
    if (action === "start") {
      const info = await this.inspectDockerContainer(cName);
      if (info.exists) {
        if (info.running) {
          if (onLog) onLog(`Container "${cName}" is already running.\n`);
          return;
        }
        await streamCmd("docker", ["start", cName], onLog);
        return;
      }
      const args = buildNatsDockerArgs({ name: cName, clientPort, httpPort, jetstream });
      await streamCmd("docker", args, onLog);
    } else if (action === "stop") {
      await streamCmd("docker", ["stop", cName], onLog);
    } else if (action === "remove") {
      await streamCmd("docker", ["rm", "-f", cName], onLog);
    } else if (action === "logs") {
      await streamCmd("docker", ["logs", "--tail", "100", cName], onLog);
    }
  }

  async portainerAction({ action, name = "portainer", password = "phalanx-nomad", httpsPort = 9443, httpPort = 9000, onLog }) {
    const cName = String(name || "portainer").trim();
    if (action === "start") {
      const info = await this.inspectDockerContainer(cName);
      if (info.exists) {
        if (info.running) {
          if (onLog) onLog(`Container "${cName}" is already running.\n`);
          return;
        }
        await streamCmd("docker", ["start", cName], onLog);
        return;
      }
      const devToolsDir = path.join(os.homedir(), ".dev-tools");
      fs.mkdirSync(devToolsDir, { recursive: true });
      const passFile = path.join(devToolsDir, "portainer-admin-pass");
      fs.writeFileSync(passFile, String(password || "phalanx-nomad"), "utf8");
      const args = buildPortainerDockerArgs({
        name: cName,
        httpsPort,
        httpPort,
        passwordFile: passFile,
      });
      await streamCmd("docker", args, onLog);
    } else if (action === "stop") {
      await streamCmd("docker", ["stop", cName], onLog);
    } else if (action === "remove") {
      await streamCmd("docker", ["rm", "-f", cName], onLog);
    } else if (action === "logs") {
      await streamCmd("docker", ["logs", "--tail", "100", cName], onLog);
    }
  }

  async downloadZarfPackageToCache(url, onLog) {
    const fileName = path.basename(new URL(url).pathname) || "zarf-package-periscope.tar.zst";
    const dest = path.join(this.getZarfCacheDir(), fileName); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal - path parts come from readdir, constants or validated ids
    if (fs.existsSync(dest)) {
      if (onLog) onLog(`Using cached Zarf package: ${dest}\n`);
      return dest;
    }
    await downloadFile(url, dest, onLog);
    return dest;
  }

  async installPeriscope({
    chart = DEFAULT_PERISCOPE_CHART,
    namespace = "periscope",
    version = DEFAULT_PERISCOPE_VERSION,
    serviceType = "NodePort",
    nodePort = 30080,
    kubeContext = "",
    onLog,
  }) {
    const args = buildPeriscopeHelmArgs({ chart, namespace, version, serviceType, nodePort, kubeContext });
    await streamCmd("helm", args, onLog);
  }

  async uninstallPeriscope({ namespace = "periscope", kubeContext = "", onLog }) {
    const args = ["uninstall", "periscope", "--namespace", String(namespace || "periscope").trim()];
    if (kubeContext && String(kubeContext).trim()) {
      args.push("--kube-context", String(kubeContext).trim());
    }
    await streamCmd("helm", args, onLog);
  }

  async installWindowsTool(toolId, { binDir = this.getDefaultBinDir(), onLog } = {}) {
    if (process.platform !== "win32") {
      throw new Error("Windows CLI downloader is intended for Windows (win32).");
    }
    fs.mkdirSync(binDir, { recursive: true });
    await this.addDirToWindowsUserPath(binDir, onLog);

    if (toolId === "kubectl") {
      if (onLog) onLog("Fetching latest stable kubectl version...\n");
      const version = (await fetchText("https://dl.k8s.io/release/stable.txt")).trim();
      const url = `https://dl.k8s.io/release/${version}/bin/windows/amd64/kubectl.exe`;
      await downloadFile(url, path.join(binDir, "kubectl.exe"), onLog); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal - path parts come from readdir, constants or validated ids
      return { ok: true, version };
    }

    if (toolId === "kind") {
      const rel = await fetchJson("https://api.github.com/repos/kubernetes-sigs/kind/releases/latest");
      const tag = rel.tag_name;
      const asset = (rel.assets || []).find(a => /kind-windows-amd64(\.exe)?$/i.test(a.name));
      const url = asset ? asset.browser_download_url : `https://kind.sigs.k8s.io/dl/${tag}/kind-windows-amd64`;
      await downloadFile(url, path.join(binDir, "kind.exe"), onLog); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal - path parts come from readdir, constants or validated ids
      return { ok: true, version: tag };
    }

    if (toolId === "helm") {
      const rel = await fetchJson("https://api.github.com/repos/helm/helm/releases/latest");
      const tag = rel.tag_name;
      const url = `https://get.helm.sh/helm-${tag}-windows-amd64.zip`;
      return await this._downloadAndExtractExe(url, "helm.exe", binDir, onLog, tag);
    }

    if (toolId === "k9s") {
      const rel = await fetchJson("https://api.github.com/repos/derailed/k9s/releases/latest");
      const tag = rel.tag_name;
      const asset = (rel.assets || []).find(a => /k9s_Windows_amd64\.zip$/i.test(a.name));
      const url = asset ? asset.browser_download_url : `https://github.com/derailed/k9s/releases/download/${tag}/k9s_Windows_amd64.zip`;
      return await this._downloadAndExtractExe(url, "k9s.exe", binDir, onLog, tag);
    }

    if (toolId === "nats") {
      const rel = await fetchJson("https://api.github.com/repos/nats-io/natscli/releases/latest");
      const tag = rel.tag_name;
      const asset = (rel.assets || []).find(a => /windows[-_]?amd64\.zip$/i.test(a.name));
      if (!asset) throw new Error(`No Windows amd64 zip asset found in natscli release ${tag}`);
      return await this._downloadAndExtractExe(asset.browser_download_url, "nats.exe", binDir, onLog, tag);
    }

    if (toolId === "zarf") {
      const rel = await fetchJson("https://api.github.com/repos/zarf-dev/zarf/releases/latest");
      const tag = rel.tag_name;
      const exeAsset = (rel.assets || []).find(a => /Windows_amd64\.exe$/i.test(a.name));
      const exeUrl = exeAsset ? exeAsset.browser_download_url : `https://github.com/zarf-dev/zarf/releases/download/${tag}/zarf_${tag}_Windows_amd64.exe`;
      await downloadFile(exeUrl, path.join(binDir, "zarf.exe"), onLog); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal - path parts come from readdir, constants or validated ids

      const initAsset = (rel.assets || []).find(a => /^zarf-init-amd64-.*\.tar\.zst$/i.test(a.name));
      const initName = initAsset ? initAsset.name : `zarf-init-amd64-${tag}.tar.zst`;
      const initUrl = initAsset ? initAsset.browser_download_url : `https://github.com/zarf-dev/zarf/releases/download/${tag}/${initName}`;
      await downloadFile(initUrl, path.join(this.getZarfCacheDir(), initName), onLog);
      return { ok: true, version: tag };
    }

    throw new Error(`Unknown tool "${toolId}"`);
  }

  async _downloadAndExtractExe(zipUrl, exeName, binDir, onLog, version) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dt-dl-"));
    const zipPath = path.join(tmpDir, "archive.zip");
    const extractDir = path.join(tmpDir, "out");
    try {
      await downloadFile(zipUrl, zipPath, onLog);
      if (onLog) onLog(`Extracting ${exeName}...\n`);
      fs.mkdirSync(extractDir, { recursive: true });
      await extractZipWindows(zipPath, extractDir);
      const found = findFileRecursive(extractDir, exeName);
      if (!found) throw new Error(`${exeName} not found inside downloaded archive`);
      fs.copyFileSync(found, path.join(binDir, exeName)); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal - path parts come from readdir, constants or validated ids
      if (onLog) onLog(`Installed ${path.join(binDir, exeName)}\n`); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal - path parts come from readdir, constants or validated ids
      return { ok: true, version };
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
    }
  }
}

module.exports = {
  ServicesManager,
  WINDOWS_TOOLS,
  DEFAULT_PERISCOPE_CHART,
  DEFAULT_PERISCOPE_VERSION,
  buildNatsDockerArgs,
  buildPortainerDockerArgs,
  buildPeriscopeHelmArgs,
};
