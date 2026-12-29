(function () {
  const lib = DT.lib;

  lib.kindValidName = name => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(String(name || "").trim());

  lib.zarfBuildInitArgs = function ({ components = [], registryMode = "", packageSource = "" } = {}) {
    const args = ["init", "--confirm"];
    if (packageSource && String(packageSource).trim()) args.push(String(packageSource).trim());
    const comps = Array.isArray(components) ? components.filter(Boolean) : [];
    if (comps.length) args.push(`--components=${comps.join(",")}`);
    if (registryMode && String(registryMode).trim()) args.push(`--registry-mode=${String(registryMode).trim()}`);
    return args;
  };

  lib.zarfBuildDestroyArgs = function ({ removeComponents = false } = {}) {
    const args = ["destroy", "--confirm"];
    if (removeComponents) args.push("--remove-components");
    return args;
  };

  lib.buildPeriscopeHelmCmd = function ({ namespace = "periscope", version = "", serviceType = "NodePort", nodePort = 30080 } = {}) {
    const chart = "https://github.com/jdmldm1/Periscope/releases/download/v1.4.4/periscope-0.4.4.tgz";
    const args = [
      "helm", "upgrade", "--install", "periscope",
      chart,
      "--namespace", String(namespace || "periscope").trim(),
      "--create-namespace",
    ];
    if (version && String(version).trim() && !/\.(?:tgz|tar\.gz)$/i.test(chart)) args.push("--version", String(version).trim());
    if (serviceType && String(serviceType).trim()) args.push("--set", `service.type=${String(serviceType).trim()}`);
    if (serviceType === "NodePort" && nodePort) args.push("--set", `service.nodePort=${Number(nodePort)}`);
    return args.join(" ");
  };

  lib.kindPresets = {
    single: {
      label: "Single Node (Minimal)",
      name: "dev",
      nodes: [{ role: "control-plane", image: "", labels: "" }],
      ports: [],
      networking: { podSubnet: "", serviceSubnet: "", apiServerAddress: "", apiServerPort: "", disableDefaultCNI: false },
      ingressPatch: false,
      localRegistry: false,
    },
    multi: {
      label: "Multi-Node (1 CP + 2 Workers)",
      name: "dev-multi",
      nodes: [
        { role: "control-plane", image: "", labels: "" },
        { role: "worker", image: "", labels: "" },
        { role: "worker", image: "", labels: "" },
      ],
      ports: [],
      networking: { podSubnet: "", serviceSubnet: "", apiServerAddress: "", apiServerPort: "", disableDefaultCNI: false },
      ingressPatch: false,
      localRegistry: false,
    },
    ingress: {
      label: "Ingress Ready (80 / 443)",
      name: "dev-ingress",
      nodes: [
        { role: "control-plane", image: "", labels: "" },
        { role: "worker", image: "", labels: "" },
      ],
      ports: [
        { containerPort: 80, hostPort: 80, protocol: "TCP" },
        { containerPort: 443, hostPort: 443, protocol: "TCP" },
      ],
      networking: { podSubnet: "", serviceSubnet: "", apiServerAddress: "", apiServerPort: "", disableDefaultCNI: false },
      ingressPatch: true,
      localRegistry: false,
    },
    registry: {
      label: "Dev + Local Registry (5001)",
      name: "dev-reg",
      nodes: [
        { role: "control-plane", image: "", labels: "" },
        { role: "worker", image: "", labels: "" },
      ],
      ports: [
        { containerPort: 80, hostPort: 80, protocol: "TCP" },
        { containerPort: 443, hostPort: 443, protocol: "TCP" },
      ],
      networking: { podSubnet: "", serviceSubnet: "", apiServerAddress: "", apiServerPort: "", disableDefaultCNI: false },
      ingressPatch: true,
      localRegistry: true,
    },
  };

  lib.kindConfigToYaml = function (cfg) {
    const lines = [
      "kind: Cluster",
      "apiVersion: kind.x-k8s.io/v1alpha4",
    ];
    if (cfg.name && cfg.name.trim()) {
      lines.push(`name: ${cfg.name.trim()}`);
    }

    const net = cfg.networking || {};
    const netLines = [];
    if (net.apiServerAddress && net.apiServerAddress.trim()) netLines.push(`  apiServerAddress: ${net.apiServerAddress.trim()}`);
    if (net.apiServerPort && String(net.apiServerPort).trim()) netLines.push(`  apiServerPort: ${Number(net.apiServerPort)}`);
    if (net.podSubnet && net.podSubnet.trim()) netLines.push(`  podSubnet: "${net.podSubnet.trim()}"`);
    if (net.serviceSubnet && net.serviceSubnet.trim()) netLines.push(`  serviceSubnet: "${net.serviceSubnet.trim()}"`);
    if (net.disableDefaultCNI) netLines.push("  disableDefaultCNI: true");
    if (netLines.length) {
      lines.push("networking:");
      lines.push(...netLines);
    }

    if (cfg.localRegistry) {
      lines.push("containerdConfigPatches:");
      lines.push('  - |-');
      lines.push('    [plugins."io.containerd.grpc.v1.cri".registry]');
      lines.push('      config_path = "/etc/containerd/certs.d"');
    }

    const nodes = cfg.nodes && cfg.nodes.length ? cfg.nodes : [{ role: "control-plane" }];
    lines.push("nodes:");
    nodes.forEach((n, idx) => {
      lines.push(`  - role: ${n.role || "control-plane"}`);
      if (n.image && n.image.trim()) {
        lines.push(`    image: ${n.image.trim()}`);
      }
      if (idx === 0 && cfg.ingressPatch) {
        lines.push("    kubeadmConfigPatches:");
        lines.push("      - |");
        lines.push("        kind: InitConfiguration");
        lines.push("        nodeRegistration:");
        lines.push("          kubeletExtraArgs:");
        lines.push('            node-labels: "ingress-ready=true"');
      }
      if (n.labels && n.labels.trim()) {
        lines.push("    labels:");
        n.labels.split(",").map(s => s.trim()).filter(Boolean).forEach(pair => {
          const eq = pair.indexOf("=");
          if (eq > 0) {
            lines.push(`      ${pair.slice(0, eq).trim()}: "${pair.slice(eq + 1).trim()}"`);
          }
        });
      }
      if (idx === 0) {
        const mappedPorts = Array.isArray(cfg.ports) ? cfg.ports.filter(p => p && p.containerPort && p.hostPort) : [];
        if (cfg.autoInstallPeriscope && !mappedPorts.some(p => Number(p.containerPort) === 30080)) {
          mappedPorts.push({
            containerPort: 30080,
            hostPort: Number(cfg.periscopeHostPort) || 30080,
            protocol: "TCP",
          });
        }
        if (mappedPorts.length) {
          lines.push("    extraPortMappings:");
          mappedPorts.forEach(p => {
            lines.push(`      - containerPort: ${Number(p.containerPort)}`);
            lines.push(`        hostPort: ${Number(p.hostPort)}`);
            lines.push(`        protocol: ${p.protocol || "TCP"}`);
          });
        }
      }
    });

    return lines.join("\n") + "\n";
  };

  DT.register({
    id: "clusters",
    name: "Clusters",
    group: "Environment Setup",
    desc: "Spool up local kind clusters, initialize/destroy Zarf, and install/manage Periscope directly on each cluster.",
    keywords: "kind kubernetes k8s cluster docker zarf init destroy periscope helm environment setup",
    render(root) {
      const vscodeApi = typeof window !== "undefined" ? window.__DT_VSCODE_API__ : null;
      const PROFILE_KEY = "dt-kind-profiles";

      let state = JSON.parse(JSON.stringify(lib.kindPresets.single));
      state.wait = "60s";
      state.globalImage = "";
      state.autoInstallPeriscope = false;
      state.periscopeHostPort = 30080;
      let yamlDirty = false;
      let busy = false;

      let clusterPrereqs = null;
      let zarfPrereqs = null;
      let svcPrereqs = null;
      let lastClusters = null;
      let zarfContextsMap = {};
      let periscopeByContext = {};

      function loadProfiles() {
        try {
          const raw = localStorage.getItem(PROFILE_KEY);
          return raw ? JSON.parse(raw) : {};
        } catch (_) {
          return {};
        }
      }
      function saveProfiles(map) {
        try { localStorage.setItem(PROFILE_KEY, JSON.stringify(map)); } catch (_) {}
      }

      root.innerHTML = `
        <div class="panel" style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between">
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center" id="cs-prereqs">
            <span class="badge info">Checking environment…</span>
          </div>
          <div class="btns" style="margin:0">
            <button class="btn" id="zf-top-dlinit" type="button">Pull Zarf Init Pkg</button>
            <button class="btn" id="cs-refresh" type="button">Refresh</button>
          </div>
        </div>

        <div class="panel">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">
            <span class="lbl">Running Kind Clusters</span>
            <span class="hint" id="cs-ctx"></span>
          </div>
          <div id="cs-clusters"><span class="hint">Loading clusters…</span></div>
          <div class="hint" style="margin-top:6px">
            Periscope base install: <code>v1.4.4</code> (<code>periscope-0.4.4.tgz</code>, namespace <code>periscope</code>, NodePort <code>30080</code>, default creds <code>admin</code> / <code>periscope</code>).
          </div>
        </div>

        <div class="two" style="align-items:start">
          <div class="col" style="gap:10px">
            <div class="panel" style="margin:0">
              <div class="lbl" style="margin-bottom:8px">Presets &amp; Saved Configs</div>
              <div class="chip-row" id="cs-presets">
                ${Object.entries(lib.kindPresets).map(([k, p]) => `<button type="button" class="chip" data-preset="${k}">${DT.esc(p.label)}</button>`).join("")}
              </div>
              <div class="opts" style="margin-top:10px;margin-bottom:0">
                <label for="cs-profile">Saved:</label>
                <select id="cs-profile" style="min-width:150px"><option value="">— choose profile —</option></select>
                <button class="btn" id="cs-psave" type="button">Save Profile</button>
                <button class="btn" id="cs-pdel" type="button">Delete</button>
              </div>
            </div>

            <div class="panel" style="margin:0">
              <div class="lbl" style="margin-bottom:8px">Cluster Options</div>
              <div class="two">
                <div class="col">
                  <label class="l" for="cs-name">Cluster Name</label>
                  <input type="text" id="cs-name" class="mono" value="dev" placeholder="dev">
                </div>
                <div class="col">
                  <label class="l" for="cs-wait">Ready Wait</label>
                  <input type="text" id="cs-wait" class="mono" value="60s" placeholder="60s">
                </div>
              </div>
              <div class="col" style="margin-top:8px">
                <label class="l" for="cs-image">Node Image (optional)</label>
                <input type="text" id="cs-image" class="mono" placeholder="kindest/node:v1.31.0 (leave blank for kind default)">
              </div>
              <div class="opts" style="margin-top:10px;margin-bottom:0">
                <label><input type="checkbox" id="cs-ingress"> Ingress-ready node label</label>
                <label><input type="checkbox" id="cs-reg"> Containerd certs.d (local registry)</label>
                <label title="Automatically maps host port -> containerPort 30080 in kind-config.yaml and installs Periscope via Helm after cluster creation">
                  <input type="checkbox" id="cs-periscope"> Auto-install Periscope (extraPort 30080)
                </label>
                <label id="cs-peri-port-wrap" hidden style="gap:5px">
                  Host port:
                  <input type="number" id="cs-peri-port" class="mono" value="30080" min="1024" max="65535" style="width:92px;padding:4px 8px">
                </label>
              </div>
            </div>

            <div class="panel" style="margin:0">
              <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">
                <span class="lbl">Nodes</span>
                <div class="btns" style="margin:0">
                  <button class="mini" id="cs-add-cp" type="button">+ Control Plane</button>
                  <button class="mini" id="cs-add-wk" type="button">+ Worker</button>
                </div>
              </div>
              <div id="cs-nodes" style="display:flex;flex-direction:column;gap:6px"></div>
            </div>

            <div class="panel" style="margin:0">
              <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">
                <span class="lbl">Extra Port Mappings (Control Plane)</span>
                <button class="mini" id="cs-add-port" type="button">+ Port</button>
              </div>
              <div id="cs-ports" style="display:flex;flex-direction:column;gap:6px"></div>
            </div>

            <details class="panel" style="margin:0">
              <summary class="lbl" style="cursor:pointer">Networking (Optional)</summary>
              <div class="two" style="margin-top:10px">
                <div class="col"><label class="l" for="cs-podsub">Pod Subnet</label><input type="text" id="cs-podsub" class="mono" placeholder="10.244.0.0/16"></div>
                <div class="col"><label class="l" for="cs-svcsub">Service Subnet</label><input type="text" id="cs-svcsub" class="mono" placeholder="10.96.0.0/12"></div>
                <div class="col"><label class="l" for="cs-apiaddr">API Server Address</label><input type="text" id="cs-apiaddr" class="mono" placeholder="127.0.0.1"></div>
                <div class="col"><label class="l" for="cs-apiport">API Server Port</label><input type="number" id="cs-apiport" class="mono" placeholder="6443"></div>
              </div>
              <div class="opts" style="margin-bottom:0">
                <label><input type="checkbox" id="cs-nocni"> Disable default CNI (kindnet)</label>
              </div>
            </details>
          </div>

          <div class="col" style="gap:10px">
            <div class="panel" style="margin:0">
              <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">
                <label class="l" for="cs-yaml">kind-config.yaml</label>
                <div style="display:flex;gap:6px;align-items:center">
                  <span class="hint" id="cs-sync-note">Synced with builder</span>
                  <button class="mini" id="cs-load" type="button">Load YAML…</button>
                  <button class="mini" id="cs-save" type="button">Save YAML…</button>
                  <button class="mini" data-copy="#cs-yaml" type="button">Copy</button>
                </div>
              </div>
              <textarea id="cs-yaml" class="md" style="min-height:290px" spellcheck="false"></textarea>
              <div class="btns">
                <button class="btn primary" id="cs-create" type="button">Spool Up Cluster</button>
                <button class="btn" id="cs-term" type="button">Run in Terminal</button>
                <button class="btn" id="cs-copycmd" type="button">Copy CLI Command</button>
              </div>
              <div class="status" id="cs-st"></div>
            </div>

            <div class="panel" style="margin:0">
              <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">
                <span class="lbl">Clusters Output Log</span>
                <button class="mini" id="cs-clrlog" type="button">Clear</button>
              </div>
              <pre class="out" id="cs-log" style="max-height:240px;min-height:90px">Ready.</pre>
            </div>
          </div>
        </div>
      `;

      const $ = s => root.querySelector(s);
      const yamlEl = $("#cs-yaml");
      const logEl = $("#cs-log");
      const stEl = $("#cs-st");

      function renderPrereqsBar() {
        if (!vscodeApi) {
          $("#cs-prereqs").innerHTML = `<span class="badge info">Browser mode · Generate/download kind-config.yaml &amp; copy CLI commands</span>`;
          return;
        }
        const cp = clusterPrereqs || {};
        const zp = zarfPrereqs || {};
        const sp = svcPrereqs || {};
        $("#cs-prereqs").innerHTML = [
          cp.kind?.installed ? `<span class="badge ok">kind ✓ ${DT.esc((cp.kind.version || "").split(" ")[1] || "")}</span>` : `<span class="badge warn">kind missing</span>`,
          cp.docker?.running ? `<span class="badge ok">docker ✓</span>` : `<span class="badge err">docker not running</span>`,
          cp.kubectl?.installed ? `<span class="badge ok">kubectl ✓ ${DT.esc(cp.kubectl.version || "")}</span>` : `<span class="badge warn">kubectl missing</span>`,
          zp.zarf?.installed ? `<span class="badge ok">zarf ✓ ${DT.esc(zp.zarf.version || "")}</span>` : `<span class="badge warn">zarf missing</span>`,
          zp.initPackage?.found ? `<span class="badge ok" title="${DT.esc(zp.initPackage.path || "")}">init pkg ✓</span>` : `<span class="badge warn">init pkg missing</span>`,
          sp.helm?.installed ? `<span class="badge ok">helm ✓</span>` : `<span class="badge warn">helm missing</span>`,
        ].join("");
      }

      function renderClustersTable() {
        if (!lastClusters) return;
        const cl = lastClusters;
        $("#cs-ctx").textContent = cl.currentContext ? `Current context: ${cl.currentContext}` : "";
        if (!cl.ok) {
          $("#cs-clusters").innerHTML = `<span class="hint">${DT.esc(cl.error || "Unable to list kind clusters.")}</span>`;
          return;
        }
        if (!cl.clusters.length) {
          $("#cs-clusters").innerHTML = `<span class="hint">No kind clusters running.</span>`;
          return;
        }

        $("#cs-clusters").innerHTML = `<table class="kv"><tbody>${cl.clusters.map(c => {
          const ctxName = `kind-${c.name}`;
          const z = zarfContextsMap[ctxName];
          const p = periscopeByContext[ctxName];

          const zarfBadge = !z
            ? `<span class="badge info">Zarf: …</span>`
            : !z.reachable
              ? `<span class="badge warn">Unreachable</span>`
              : z.initialized
                ? `<span class="badge ok">Zarf ✓</span>`
                : `<span class="badge info">Zarf: not init</span>`;

          const periBadge = !p
            ? `<span class="badge info">Periscope: …</span>`
            : p.installed
              ? `<span class="badge ok">Periscope ✓</span>`
              : `<span class="badge info">Periscope: off</span>`;

          const zarfBtn = z && z.reachable
            ? (z.initialized
              ? `<button class="mini" type="button" data-zdestroy="${DT.esc(ctxName)}">Destroy Zarf</button>`
              : `<button class="mini" type="button" data-zinit="${DT.esc(ctxName)}">Init Zarf</button>`)
            : "";

          const periBtns = p && p.installed
            ? `<button class="mini" type="button" data-ppf="${DT.esc(ctxName)}">Port-Fwd</button>
               <button class="mini" type="button" data-puninst="${DT.esc(ctxName)}">Uninstall Periscope</button>`
            : `<button class="mini" type="button" data-pinst="${DT.esc(ctxName)}">Install Periscope</button>`;

          return `
            <tr>
              <td class="k">${DT.esc(c.name)} ${c.isCurrent ? `<span class="badge ok">active</span>` : ""}</td>
              <td class="v">
                ${c.nodes.length} node${c.nodes.length === 1 ? "" : "s"} (${DT.esc(c.nodes.join(", "))})
                <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:4px">${zarfBadge}${periBadge}</div>
              </td>
              <td class="cp" style="white-space:nowrap">
                ${!c.isCurrent ? `<button class="mini" type="button" data-cuse="${DT.esc(c.name)}">use context</button>` : ""}
                ${zarfBtn}
                ${periBtns}
                <button class="mini" type="button" data-cdel="${DT.esc(c.name)}">delete</button>
              </td>
            </tr>
          `;
        }).join("")}</tbody></table>`;
      }

      function cliCommand() {
        const name = ($("#cs-name").value || "dev").trim();
        const wait = ($("#cs-wait").value || "").trim();
        const img = ($("#cs-image").value || "").trim();
        let cmd = `kind create cluster --name ${name} --config kind-config.yaml`;
        if (wait) cmd += ` --wait ${wait}`;
        if (img) cmd += ` --image ${img}`;
        return cmd;
      }

      function syncYaml(force = false) {
        if (yamlDirty && !force) return;
        yamlEl.value = lib.kindConfigToYaml(state);
        yamlDirty = false;
        $("#cs-sync-note").textContent = "Synced with builder";
      }

      function renderProfiles() {
        const map = loadProfiles();
        const sel = $("#cs-profile");
        const cur = sel.value;
        sel.innerHTML = `<option value="">— choose profile —</option>` +
          Object.keys(map).sort().map(k => `<option value="${DT.esc(k)}">${DT.esc(k)}</option>`).join("");
        if (cur && map[cur]) sel.value = cur;
      }

      function renderBuilder() {
        $("#cs-name").value = state.name || "dev";
        $("#cs-wait").value = state.wait || "60s";
        $("#cs-image").value = state.globalImage || "";
        $("#cs-ingress").checked = !!state.ingressPatch;
        $("#cs-reg").checked = !!state.localRegistry;
        $("#cs-periscope").checked = !!state.autoInstallPeriscope;
        $("#cs-peri-port").value = Number(state.periscopeHostPort) || 30080;
        $("#cs-peri-port-wrap").hidden = !state.autoInstallPeriscope;
        $("#cs-podsub").value = state.networking?.podSubnet || "";
        $("#cs-svcsub").value = state.networking?.serviceSubnet || "";
        $("#cs-apiaddr").value = state.networking?.apiServerAddress || "";
        $("#cs-apiport").value = state.networking?.apiServerPort || "";
        $("#cs-nocni").checked = !!state.networking?.disableDefaultCNI;

        $("#cs-nodes").innerHTML = state.nodes.map((n, i) => `
          <div style="display:flex;gap:6px;align-items:center">
            <select data-nrole="${i}" aria-label="Node ${i + 1} role" style="width:140px">
              <option value="control-plane" ${n.role === "control-plane" ? "selected" : ""}>control-plane</option>
              <option value="worker" ${n.role === "worker" ? "selected" : ""}>worker</option>
            </select>
            <input type="text" data-nimg="${i}" aria-label="Node ${i + 1} image" class="mono" value="${DT.esc(n.image || "")}" placeholder="image override (optional)">
            <input type="text" data-nlbl="${i}" aria-label="Node ${i + 1} labels" class="mono" value="${DT.esc(n.labels || "")}" placeholder="labels: env=dev,tier=app">
            <button class="mini" data-ndel="${i}" type="button" ${state.nodes.length <= 1 ? "disabled" : ""} aria-label="Remove node">✕</button>
          </div>
        `).join("");

        $("#cs-ports").innerHTML = state.ports.length
          ? state.ports.map((p, i) => `
            <div style="display:flex;gap:6px;align-items:center">
              <input type="number" data-phost="${i}" aria-label="Host port ${i + 1}" class="mono" value="${DT.esc(p.hostPort)}" placeholder="hostPort (80)" style="width:110px">
              <span class="hint">→</span>
              <input type="number" data-pcont="${i}" aria-label="Container port ${i + 1}" class="mono" value="${DT.esc(p.containerPort)}" placeholder="containerPort (80)" style="width:125px">
              <select data-pproto="${i}" aria-label="Protocol ${i + 1}" style="width:90px">
                <option value="TCP" ${p.protocol !== "UDP" ? "selected" : ""}>TCP</option>
                <option value="UDP" ${p.protocol === "UDP" ? "selected" : ""}>UDP</option>
              </select>
              <button class="mini" data-pdel="${i}" type="button" aria-label="Remove port mapping">✕</button>
            </div>
          `).join("")
          : `<span class="hint">No extra port mappings configured.</span>`;

        syncYaml(true);
      }

      // Builder input bindings
      $("#cs-presets").addEventListener("click", e => {
        const b = e.target.closest("[data-preset]");
        if (!b) return;
        const p = lib.kindPresets[b.dataset.preset];
        if (!p) return;
        state = Object.assign({}, JSON.parse(JSON.stringify(p)), { // nosemgrep: javascript.lang.security.insecure-object-assign.insecure-object-assign - copies a built-in preset
          wait: $("#cs-wait").value || "60s",
          globalImage: $("#cs-image").value || "",
        });
        yamlDirty = false;
        renderBuilder();
      });

      $("#cs-name").addEventListener("input", e => { state.name = e.target.value; syncYaml(); });
      $("#cs-wait").addEventListener("input", e => { state.wait = e.target.value; });
      $("#cs-image").addEventListener("input", e => { state.globalImage = e.target.value; });
      $("#cs-ingress").addEventListener("change", e => { state.ingressPatch = e.target.checked; syncYaml(); });
      $("#cs-reg").addEventListener("change", e => { state.localRegistry = e.target.checked; syncYaml(); });
      $("#cs-periscope").addEventListener("change", e => {
        const on = e.target.checked;
        state.autoInstallPeriscope = on;
        const hostPort = Number($("#cs-peri-port").value) || 30080;
        state.periscopeHostPort = hostPort;
        $("#cs-peri-port-wrap").hidden = !on;
        if (on) {
          const existing = state.ports.find(p => Number(p.containerPort) === 30080);
          if (!existing) {
            state.ports.push({ hostPort, containerPort: 30080, protocol: "TCP", _periscope: true });
          } else {
            existing.hostPort = hostPort;
          }
        } else {
          state.ports = state.ports.filter(p => !(p._periscope && Number(p.containerPort) === 30080));
        }
        yamlDirty = false;
        renderBuilder();
      });
      $("#cs-peri-port").addEventListener("input", e => {
        const hostPort = Number(e.target.value) || 30080;
        state.periscopeHostPort = hostPort;
        const existing = state.ports.find(p => Number(p.containerPort) === 30080);
        if (existing) {
          existing.hostPort = hostPort;
          yamlDirty = false;
          renderBuilder();
        } else {
          syncYaml();
        }
      });
      $("#cs-podsub").addEventListener("input", e => { state.networking.podSubnet = e.target.value; syncYaml(); });
      $("#cs-svcsub").addEventListener("input", e => { state.networking.serviceSubnet = e.target.value; syncYaml(); });
      $("#cs-apiaddr").addEventListener("input", e => { state.networking.apiServerAddress = e.target.value; syncYaml(); });
      $("#cs-apiport").addEventListener("input", e => { state.networking.apiServerPort = e.target.value; syncYaml(); });
      $("#cs-nocni").addEventListener("change", e => { state.networking.disableDefaultCNI = e.target.checked; syncYaml(); });

      $("#cs-add-cp").onclick = () => { state.nodes.push({ role: "control-plane", image: "", labels: "" }); yamlDirty = false; renderBuilder(); };
      $("#cs-add-wk").onclick = () => { state.nodes.push({ role: "worker", image: "", labels: "" }); yamlDirty = false; renderBuilder(); };
      $("#cs-add-port").onclick = () => { state.ports.push({ hostPort: 8080, containerPort: 8080, protocol: "TCP" }); yamlDirty = false; renderBuilder(); };

      $("#cs-nodes").addEventListener("input", e => {
        const i = e.target.dataset.nrole ?? e.target.dataset.nimg ?? e.target.dataset.nlbl;
        if (i === undefined) return;
        const idx = Number(i);
        if (e.target.dataset.nrole !== undefined) state.nodes[idx].role = e.target.value;
        if (e.target.dataset.nimg !== undefined) state.nodes[idx].image = e.target.value;
        if (e.target.dataset.nlbl !== undefined) state.nodes[idx].labels = e.target.value;
        syncYaml();
      });
      $("#cs-nodes").addEventListener("click", e => {
        const b = e.target.closest("[data-ndel]");
        if (!b || state.nodes.length <= 1) return;
        state.nodes.splice(Number(b.dataset.ndel), 1);
        yamlDirty = false;
        renderBuilder();
      });

      $("#cs-ports").addEventListener("input", e => {
        const i = e.target.dataset.phost ?? e.target.dataset.pcont ?? e.target.dataset.pproto;
        if (i === undefined) return;
        const idx = Number(i);
        if (e.target.dataset.phost !== undefined) state.ports[idx].hostPort = e.target.value;
        if (e.target.dataset.pcont !== undefined) state.ports[idx].containerPort = e.target.value;
        if (e.target.dataset.pproto !== undefined) state.ports[idx].protocol = e.target.value;
        syncYaml();
      });
      $("#cs-ports").addEventListener("click", e => {
        const b = e.target.closest("[data-pdel]");
        if (!b) return;
        state.ports.splice(Number(b.dataset.pdel), 1);
        yamlDirty = false;
        renderBuilder();
      });

      yamlEl.addEventListener("input", () => {
        yamlDirty = true;
        $("#cs-sync-note").textContent = "Custom YAML (manual edits kept)";
      });

      // Profiles
      $("#cs-psave").onclick = () => {
        const suggested = ($("#cs-name").value || "dev").trim();
        const name = (prompt("Profile name", suggested) || "").trim();
        if (!name) return;
        const map = loadProfiles();
        map[name] = { state, yaml: yamlEl.value, yamlDirty };
        saveProfiles(map);
        renderProfiles();
        $("#cs-profile").value = name;
        DT.status(stEl, "ok", `Saved profile "${name}".`);
      };
      $("#cs-profile").onchange = e => {
        const name = e.target.value;
        if (!name) return;
        const p = loadProfiles()[name];
        if (!p) return;
        state = p.state || state;
        yamlDirty = !!p.yamlDirty;
        renderBuilder();
        if (p.yamlDirty && p.yaml) {
          yamlEl.value = p.yaml;
          $("#cs-sync-note").textContent = "Loaded custom YAML profile";
        }
      };
      $("#cs-pdel").onclick = () => {
        const name = $("#cs-profile").value;
        if (!name) return;
        const map = loadProfiles();
        delete map[name];
        saveProfiles(map);
        renderProfiles();
        DT.status(stEl, "ok", `Deleted profile "${name}".`);
      };

      // Save / Load YAML
      $("#cs-save").onclick = () => DT.download("kind-config.yaml", yamlEl.value, "text/yaml");
      $("#cs-copycmd").onclick = e => DT.copy(cliCommand(), e.currentTarget);
      $("#cs-clrlog").onclick = () => { logEl.textContent = ""; };

      $("#cs-load").onclick = () => {
        if (vscodeApi) {
          vscodeApi.postMessage({ command: "cluster:loadYaml" });
          return;
        }
        const inp = document.createElement("input");
        inp.type = "file";
        inp.accept = ".yaml,.yml";
        inp.onchange = async () => {
          const f = inp.files[0];
          if (!f) return;
          yamlEl.value = await f.text();
          yamlDirty = true;
          $("#cs-sync-note").textContent = `Loaded ${f.name}`;
        };
        inp.click();
      };

      function refreshStatus() {
        if (!vscodeApi) {
          renderPrereqsBar();
          $("#cs-clusters").innerHTML = `<span class="hint">Cluster lifecycle commands require the VS Code extension host.</span>`;
          return;
        }
        vscodeApi.postMessage({ command: "cluster:status" });
        vscodeApi.postMessage({ command: "zarf:status" });
        vscodeApi.postMessage({ command: "services:status" });
      }

      $("#cs-refresh").onclick = refreshStatus;
      $("#zf-top-dlinit").onclick = () => {
        if (!vscodeApi || busy) return;
        logEl.textContent = "";
        busy = true;
        DT.status(stEl, "ok", "Pulling Zarf init package…");
        vscodeApi.postMessage({ command: "zarf:downloadInit" });
      };

      $("#cs-create").onclick = () => {
        const name = ($("#cs-name").value || "").trim();
        if (!lib.kindValidName(name)) {
          DT.status(stEl, "err", "Cluster name must use lowercase letters, digits, or hyphens.");
          return;
        }
        if (!vscodeApi) {
          DT.status(stEl, "warn", "Browser mode: " + cliCommand());
          return;
        }
        if (busy) return;
        busy = true;
        $("#cs-create").disabled = true;
        logEl.textContent = "";
        const withPeriscope = !!$("#cs-periscope").checked;
        const periHostPort = Number($("#cs-peri-port").value) || 30080;
        DT.status(stEl, "ok", withPeriscope
          ? `Creating kind cluster "${name}" + auto-installing Periscope…`
          : `Creating kind cluster "${name}"…`);
        vscodeApi.postMessage({
          command: "cluster:create",
          name,
          configYaml: yamlEl.value,
          wait: ($("#cs-wait").value || "").trim(),
          image: ($("#cs-image").value || "").trim(),
          installPeriscope: withPeriscope,
          periscopeHostPort: periHostPort,
          periscopeNodePort: 30080,
        });
      };

      $("#cs-term").onclick = () => {
        const name = ($("#cs-name").value || "dev").trim();
        if (!vscodeApi) {
          DT.copy(cliCommand(), $("#cs-term"));
          return;
        }
        vscodeApi.postMessage({
          command: "cluster:runInTerminal",
          name,
          configYaml: yamlEl.value,
          wait: ($("#cs-wait").value || "").trim(),
          image: ($("#cs-image").value || "").trim(),
          installPeriscope: !!$("#cs-periscope").checked,
        });
      };

      $("#cs-clusters").addEventListener("click", e => {
        if (!vscodeApi) return;

        const useBtn = e.target.closest("[data-cuse]");
        if (useBtn) {
          vscodeApi.postMessage({ command: "cluster:useContext", name: useBtn.dataset.cuse });
          return;
        }

        const delBtn = e.target.closest("[data-cdel]");
        if (delBtn) {
          const name = delBtn.dataset.cdel;
          if (!confirm(`Delete kind cluster "${name}"?`)) return;
          DT.status(stEl, "warn", `Deleting cluster "${name}"…`);
          vscodeApi.postMessage({ command: "cluster:delete", name });
          return;
        }

        const zInitBtn = e.target.closest("[data-zinit]");
        if (zInitBtn) {
          if (busy) return;
          const context = zInitBtn.dataset.zinit;
          logEl.textContent = "";
          busy = true;
          DT.status(stEl, "ok", `Initializing Zarf on "${context}"…`);
          vscodeApi.postMessage({ command: "zarf:init", context, components: [], registryMode: "", packageSource: "" });
          return;
        }

        const zDestBtn = e.target.closest("[data-zdestroy]");
        if (zDestBtn) {
          if (busy) return;
          const context = zDestBtn.dataset.zdestroy;
          if (!confirm(`Destroy Zarf on "${context}"?`)) return;
          logEl.textContent = "";
          busy = true;
          DT.status(stEl, "warn", `Destroying Zarf on "${context}"…`);
          vscodeApi.postMessage({ command: "zarf:destroy", context, removeComponents: false });
          return;
        }

        const pInstBtn = e.target.closest("[data-pinst]");
        if (pInstBtn) {
          if (busy) return;
          const ctx = pInstBtn.dataset.pinst;
          logEl.textContent = "";
          busy = true;
          DT.status(stEl, "ok", `Installing Periscope on "${ctx}"…`);
          vscodeApi.postMessage({
            command: "services:periscopeInstall",
            namespace: "periscope",
            version: "",
            serviceType: "NodePort",
            nodePort: 30080,
            kubeContext: ctx,
          });
          return;
        }

        const pUninstBtn = e.target.closest("[data-puninst]");
        if (pUninstBtn) {
          if (busy) return;
          const ctx = pUninstBtn.dataset.puninst;
          if (!confirm(`Uninstall Periscope from "${ctx}"?`)) return;
          logEl.textContent = "";
          busy = true;
          DT.status(stEl, "warn", `Uninstalling Periscope from "${ctx}"…`);
          vscodeApi.postMessage({
            command: "services:periscopeUninstall",
            namespace: "periscope",
            kubeContext: ctx,
          });
          return;
        }

        const pPfBtn = e.target.closest("[data-ppf]");
        if (pPfBtn) {
          vscodeApi.postMessage({
            command: "services:periscopePortForward",
            namespace: "periscope",
            kubeContext: pPfBtn.dataset.ppf,
          });
        }
      });

      function onMessage(event) {
        const msg = event.data;
        if (!msg || typeof msg !== "object") return;

        if (msg.command === "cluster:statusResult") {
          clusterPrereqs = msg.prereqs || {};
          lastClusters = msg.clusters || {};
          renderPrereqsBar();
          renderClustersTable();
        } else if (msg.command === "zarf:statusResult") {
          zarfPrereqs = msg.prereqs || {};
          zarfContextsMap = {};
          ((msg.contexts && msg.contexts.contexts) || []).forEach(c => {
            zarfContextsMap[c.name] = c;
          });
          renderPrereqsBar();
          renderClustersTable();
        } else if (msg.command === "services:statusResult") {
          svcPrereqs = msg.status || {};
          periscopeByContext = svcPrereqs.periscopeByContext || {};
          renderPrereqsBar();
          renderClustersTable();
        } else if (msg.command === "cluster:log" || msg.command === "zarf:log" || msg.command === "services:log") {
          logEl.textContent += msg.text;
          logEl.scrollTop = logEl.scrollHeight;
        } else if (msg.command === "cluster:createDone") {
          busy = false;
          $("#cs-create").disabled = false;
          const okMsg = msg.periscopeInstalled
            ? `Cluster "${msg.name}" is ready with Periscope at http://localhost:${msg.periscopeHostPort || 30080}.`
            : `Cluster "${msg.name}" is ready.`;
          DT.status(stEl, msg.ok ? "ok" : "err", msg.ok ? okMsg : (msg.error || "Cluster creation failed."));
          refreshStatus();
        } else if (msg.command === "cluster:actionDone") {
          DT.status(stEl, msg.ok ? "ok" : "err", msg.message || "");
          refreshStatus();
        } else if (msg.command === "zarf:opDone" || msg.command === "services:opDone") {
          busy = false;
          DT.status(stEl, msg.ok ? "ok" : "err", msg.ok ? (msg.message || "Done.") : (msg.error || "Operation failed."));
          refreshStatus();
        } else if (msg.command === "cluster:yamlLoaded" && typeof msg.yaml === "string") {
          yamlEl.value = msg.yaml;
          yamlDirty = true;
          $("#cs-sync-note").textContent = msg.fileName ? `Loaded ${msg.fileName}` : "Loaded YAML";
        }
      }

      window.addEventListener("message", onMessage);
      renderProfiles();
      renderBuilder();
      refreshStatus();

      return () => {
        window.removeEventListener("message", onMessage);
      };
    },
  });
})();
