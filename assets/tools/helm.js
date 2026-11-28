(function () {
  const lib = DT.lib;

  lib.helmBuildCli = function ({ release, chart, namespace = "default", createNamespace = true, version = "", wait = false, atomic = false, dryRun = false, kubeContext = "" } = {}) {
    const args = ["helm", "upgrade", "--install", release || "my-release", chart || "repo/chart"];
    if (namespace) args.push("-n", namespace);
    if (createNamespace) args.push("--create-namespace");
    if (version) args.push("--version", version);
    args.push("-f", "values.yaml");
    if (wait) args.push("--wait");
    if (atomic) args.push("--atomic");
    if (dryRun) args.push("--dry-run", "--debug");
    if (kubeContext) args.push("--kube-context", kubeContext);
    return args.join(" ");
  };

  DT.register({
    id: "helm",
    name: "Helm",
    group: "Environment Setup",
    desc: "Deploy and upgrade Helm charts across Kubernetes contexts, inspect and edit release values, view revision history/manifests, rollback, and manage Helm repositories.",
    keywords: "helm kubernetes k8s charts release values upgrade rollback repo oci",
    render(root) {
      const vscodeApi = typeof window !== "undefined" ? window.__DT_VSCODE_API__ : null;
      let busy = false;

      root.innerHTML = `
        <div class="panel" style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between">
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center" id="hm-prereqs">
            <span class="badge info">Checking Helm environment…</span>
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            <label class="l" for="hm-ctx">Context:</label>
            <select id="hm-ctx" style="width:auto;min-width:170px"></select>
            <button class="btn" id="hm-refresh" type="button">Refresh</button>
          </div>
        </div>

        <div class="panel">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">
            <span class="lbl">Installed Helm Releases</span>
            <label style="font-size:12.5px;display:inline-flex;gap:5px;align-items:center;cursor:pointer">
              <input type="checkbox" id="hm-allvals"> Show all computed values (<code>--all</code>)
            </label>
          </div>
          <div id="hm-releases"><span class="hint">Loading releases…</span></div>
        </div>

        <div class="two" style="align-items:start">
          <div class="col" style="gap:10px">
            <div class="panel" style="margin:0">
              <div class="lbl" style="margin-bottom:8px">Deploy / Upgrade Chart</div>
              <div class="two">
                <div class="col">
                  <label class="l" for="hm-rel">Release Name</label>
                  <input type="text" id="hm-rel" class="mono" placeholder="my-app">
                </div>
                <div class="col">
                  <label class="l" for="hm-ns">Namespace</label>
                  <input type="text" id="hm-ns" class="mono" value="default" placeholder="default">
                </div>
              </div>
              <div class="two" style="margin-top:8px">
                <div class="col">
                  <label class="l" for="hm-chart">Chart (repo/name, oci://, or local path)</label>
                  <div style="display:flex;gap:6px">
                    <input type="text" id="hm-chart" class="mono" placeholder="bitnami/nginx or ./chart">
                    <button class="btn" id="hm-browse-chart" type="button" title="Pick local chart folder or .tgz">…</button>
                  </div>
                </div>
                <div class="col">
                  <label class="l" for="hm-ver">Chart Version (optional)</label>
                  <input type="text" id="hm-ver" class="mono" placeholder="latest">
                </div>
              </div>
              <div class="opts" style="margin-bottom:4px">
                <label><input type="checkbox" id="hm-createns" checked> <code>--create-namespace</code></label>
                <label><input type="checkbox" id="hm-wait"> <code>--wait</code></label>
                <label><input type="checkbox" id="hm-atomic"> <code>--atomic</code></label>
                <label><input type="checkbox" id="hm-dryrun"> <code>--dry-run</code></label>
              </div>
              <div style="display:flex;align-items:center;justify-content:space-between;margin:8px 0 4px">
                <label class="l" for="hm-vals">values.yaml</label>
                <div style="display:flex;gap:6px">
                  <button class="mini" id="hm-showvals" type="button">Load Chart Defaults</button>
                  <button class="mini" id="hm-loadvals" type="button">Load File…</button>
                  <button class="mini" id="hm-savevals" type="button">Save File…</button>
                  <button class="mini" data-copy="#hm-vals" type="button">Copy</button>
                </div>
              </div>
              <textarea id="hm-vals" class="md" style="min-height:220px" spellcheck="false" placeholder="# Optional YAML values overrides"></textarea>
              <div class="btns">
                <button class="btn primary" id="hm-deploy" type="button">Deploy / Upgrade</button>
                <button class="btn" id="hm-copycli" type="button">Copy CLI Command</button>
              </div>
              <div class="status" id="hm-st"></div>
            </div>

            <details class="panel" style="margin:0">
              <summary class="lbl" style="cursor:pointer">Repositories &amp; Chart Search</summary>
              <div style="display:flex;gap:6px;margin-top:10px;align-items:center">
                <input type="text" id="hm-rname" class="mono" placeholder="repo name (e.g. bitnami)" style="width:140px">
                <input type="text" id="hm-rurl" class="mono" placeholder="https://charts.bitnami.com/bitnami">
                <button class="btn" id="hm-radd" type="button">Add</button>
                <button class="btn" id="hm-rupd" type="button">Update All</button>
              </div>
              <div id="hm-repos" style="margin-top:8px"></div>
              <div style="display:flex;gap:6px;margin-top:10px;align-items:center">
                <input type="text" id="hm-q" class="mono" placeholder="Search added repos (e.g. nginx, postgres…)">
                <button class="btn" id="hm-qgo" type="button">Search</button>
              </div>
              <div id="hm-search-res" style="margin-top:8px"></div>
            </details>
          </div>

          <div class="col" style="gap:10px">
            <div class="panel" style="margin:0">
              <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">
                <span class="lbl" id="hm-out-lbl">Helm Output / Inspector</span>
                <div style="display:flex;gap:6px">
                  <button class="mini" data-copy="#hm-log" type="button">Copy</button>
                  <button class="mini" id="hm-clrlog" type="button">Clear</button>
                </div>
              </div>
              <pre class="out" id="hm-log" style="max-height:460px;min-height:200px">Ready.</pre>
            </div>

            <div class="panel" id="hm-hist-box" style="margin:0" hidden>
              <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">
                <span class="lbl" id="hm-hist-lbl">Revision History</span>
                <button class="mini" id="hm-hist-close" type="button">Close</button>
              </div>
              <div id="hm-hist"></div>
            </div>
          </div>
        </div>
      `;

      const $ = s => root.querySelector(s);
      const logEl = $("#hm-log");
      const stEl = $("#hm-st");

      function currentCtx() {
        return $("#hm-ctx").value || "";
      }

      function refreshAll() {
        if (!vscodeApi) {
          $("#hm-prereqs").innerHTML = `<span class="badge info">Browser mode · Run inside VS Code to manage Helm releases</span>`;
          $("#hm-releases").innerHTML = `<span class="hint">Helm CLI commands require the VS Code extension host.</span>`;
          return;
        }
        vscodeApi.postMessage({ command: "helm:status", kubeContext: currentCtx() });
      }

      $("#hm-refresh").onclick = refreshAll;
      $("#hm-ctx").onchange = refreshAll;
      $("#hm-clrlog").onclick = () => {
        logEl.textContent = "";
        $("#hm-out-lbl").textContent = "Helm Output / Inspector";
      };
      $("#hm-hist-close").onclick = () => { $("#hm-hist-box").hidden = true; };

      $("#hm-browse-chart").onclick = () => vscodeApi && vscodeApi.postMessage({ command: "helm:pickChart" });
      $("#hm-loadvals").onclick = () => {
        if (vscodeApi) {
          vscodeApi.postMessage({ command: "helm:loadValuesFile" });
          return;
        }
        const inp = document.createElement("input");
        inp.type = "file";
        inp.accept = ".yaml,.yml";
        inp.onchange = async () => {
          const f = inp.files[0];
          if (f) $("#hm-vals").value = await f.text();
        };
        inp.click();
      };
      $("#hm-savevals").onclick = () => DT.download("values.yaml", $("#hm-vals").value, "text/yaml");
      $("#hm-copycli").onclick = e => {
        const cmd = lib.helmBuildCli({
          release: $("#hm-rel").value.trim(),
          chart: $("#hm-chart").value.trim(),
          namespace: $("#hm-ns").value.trim() || "default",
          createNamespace: $("#hm-createns").checked,
          version: $("#hm-ver").value.trim(),
          wait: $("#hm-wait").checked,
          atomic: $("#hm-atomic").checked,
          dryRun: $("#hm-dryrun").checked,
          kubeContext: currentCtx(),
        });
        DT.copy(cmd, e.currentTarget);
      };

      $("#hm-showvals").onclick = () => {
        if (!vscodeApi) return;
        const chart = ($("#hm-chart").value || "").trim();
        if (!chart) {
          DT.status(stEl, "err", "Enter a chart name or path first.");
          return;
        }
        DT.status(stEl, "ok", `Fetching default values for ${chart}…`);
        vscodeApi.postMessage({ command: "helm:showValues", chart, version: $("#hm-ver").value.trim() });
      };

      $("#hm-deploy").onclick = () => {
        if (!vscodeApi || busy) return;
        const release = ($("#hm-rel").value || "").trim();
        const chart = ($("#hm-chart").value || "").trim();
        if (!release || !chart) {
          DT.status(stEl, "err", "Release name and chart are required.");
          return;
        }
        busy = true;
        $("#hm-deploy").disabled = true;
        logEl.textContent = "";
        $("#hm-out-lbl").textContent = `Deploy / Upgrade: ${release}`;
        DT.status(stEl, "ok", `Running helm upgrade --install ${release}…`);
        vscodeApi.postMessage({
          command: "helm:upgradeInstall",
          release,
          chart,
          namespace: ($("#hm-ns").value || "default").trim(),
          createNamespace: $("#hm-createns").checked,
          version: ($("#hm-ver").value || "").trim(),
          valuesYaml: $("#hm-vals").value,
          wait: $("#hm-wait").checked,
          atomic: $("#hm-atomic").checked,
          dryRun: $("#hm-dryrun").checked,
          kubeContext: currentCtx(),
        });
      };

      $("#hm-releases").addEventListener("click", e => {
        if (!vscodeApi) return;
        const valBtn = e.target.closest("[data-hvals]");
        if (valBtn) {
          const release = valBtn.dataset.hvals;
          const namespace = valBtn.dataset.hns;
          const chart = valBtn.dataset.hchart;
          $("#hm-rel").value = release;
          $("#hm-ns").value = namespace;
          if (chart && !$("#hm-chart").value.trim()) $("#hm-chart").value = chart;
          DT.status(stEl, "ok", `Loading values for ${release}…`);
          vscodeApi.postMessage({
            command: "helm:getValues",
            release,
            namespace,
            all: $("#hm-allvals").checked,
            kubeContext: currentCtx(),
          });
          return;
        }
        const manBtn = e.target.closest("[data-hman]");
        if (manBtn) {
          vscodeApi.postMessage({
            command: "helm:getManifest",
            release: manBtn.dataset.hman,
            namespace: manBtn.dataset.hns,
            kubeContext: currentCtx(),
          });
          return;
        }
        const histBtn = e.target.closest("[data-hhist]");
        if (histBtn) {
          vscodeApi.postMessage({
            command: "helm:history",
            release: histBtn.dataset.hhist,
            namespace: histBtn.dataset.hns,
            kubeContext: currentCtx(),
          });
          return;
        }
        const unBtn = e.target.closest("[data-hun]");
        if (unBtn) {
          const release = unBtn.dataset.hun;
          const namespace = unBtn.dataset.hns;
          if (!confirm(`Uninstall Helm release "${release}" from namespace "${namespace}"?`)) return;
          logEl.textContent = "";
          DT.status(stEl, "warn", `Uninstalling ${release}…`);
          vscodeApi.postMessage({ command: "helm:uninstall", release, namespace, kubeContext: currentCtx() });
        }
      });

      $("#hm-hist").addEventListener("click", e => {
        if (!vscodeApi) return;
        const rb = e.target.closest("[data-hrb]");
        if (!rb) return;
        const release = rb.dataset.hrel;
        const namespace = rb.dataset.hns;
        const revision = rb.dataset.hrb;
        if (!confirm(`Rollback "${release}" to revision ${revision}?`)) return;
        logEl.textContent = "";
        DT.status(stEl, "warn", `Rolling back ${release} to revision ${revision}…`);
        vscodeApi.postMessage({ command: "helm:rollback", release, namespace, revision, kubeContext: currentCtx() });
      });

      $("#hm-radd").onclick = () => {
        if (!vscodeApi) return;
        const name = ($("#hm-rname").value || "").trim();
        const url = ($("#hm-rurl").value || "").trim();
        if (!name || !url) return DT.status(stEl, "err", "Enter both repo name and URL.");
        vscodeApi.postMessage({ command: "helm:addRepo", name, url });
      };
      $("#hm-rupd").onclick = () => {
        if (!vscodeApi) return;
        logEl.textContent = "";
        vscodeApi.postMessage({ command: "helm:updateRepos" });
      };
      $("#hm-repos").addEventListener("click", e => {
        const b = e.target.closest("[data-hrdel]");
        if (b && vscodeApi) vscodeApi.postMessage({ command: "helm:removeRepo", name: b.dataset.hrdel });
      });
      $("#hm-qgo").onclick = () => {
        if (!vscodeApi) return;
        vscodeApi.postMessage({ command: "helm:searchRepo", query: ($("#hm-q").value || "").trim() });
      };
      $("#hm-search-res").addEventListener("click", e => {
        const b = e.target.closest("[data-husechart]");
        if (!b) return;
        $("#hm-chart").value = b.dataset.husechart;
        if (b.dataset.hver) $("#hm-ver").value = b.dataset.hver;
        if (!$("#hm-rel").value.trim()) {
          $("#hm-rel").value = b.dataset.husechart.split("/").pop();
        }
        DT.status(stEl, "ok", `Selected chart ${b.dataset.husechart}.`);
      });

      function onMessage(event) {
        const msg = event.data;
        if (!msg || typeof msg !== "object") return;

        if (msg.command === "helm:statusResult") {
          const p = msg.prereqs || {};
          $("#hm-prereqs").innerHTML = [
            p.helm?.installed ? `<span class="badge ok">helm ✓ ${DT.esc(p.helm.version || "")}</span>` : `<span class="badge err">helm not found</span>`,
            p.kubectl?.installed ? `<span class="badge ok">kubectl ✓ ${DT.esc(p.kubectl.version || "")}</span>` : `<span class="badge err">kubectl missing</span>`,
          ].join("");

          const ctxInfo = msg.contexts || {};
          const sel = $("#hm-ctx");
          const prev = sel.value;
          const ctxs = ctxInfo.contexts || [];
          sel.innerHTML = ctxs.length
            ? ctxs.map(c => `<option value="${DT.esc(c)}" ${c === (prev || ctxInfo.currentContext) ? "selected" : ""}>${DT.esc(c)}${c === ctxInfo.currentContext ? " (active)" : ""}</option>`).join("")
            : `<option value="">(no contexts)</option>`;
          if (prev && ctxs.includes(prev)) sel.value = prev;

          const relRes = msg.releases || {};
          if (!relRes.ok) {
            $("#hm-releases").innerHTML = `<span class="hint">${DT.esc(relRes.error || "Unable to list releases.")}</span>`;
          } else if (!relRes.releases.length) {
            $("#hm-releases").innerHTML = `<span class="hint">No Helm releases installed on this cluster.</span>`;
          } else {
            $("#hm-releases").innerHTML = `<table class="kv"><thead><tr><th>Release</th><th>Namespace</th><th>Status</th><th>Chart</th><th>App</th><th></th></tr></thead><tbody>${relRes.releases.map(r => {
              const badgeCls = r.status === "deployed" ? "ok" : r.status === "failed" ? "err" : "warn";
              return `
                <tr>
                  <td class="k">${DT.esc(r.name)} <span class="hint">r${DT.esc(r.revision)}</span></td>
                  <td class="v">${DT.esc(r.namespace)}</td>
                  <td class="v"><span class="badge ${badgeCls}">${DT.esc(r.status)}</span></td>
                  <td class="v">${DT.esc(r.chart)}</td>
                  <td class="v">${DT.esc(r.app_version || "")}</td>
                  <td class="cp" style="white-space:nowrap">
                    <button class="mini" type="button" data-hvals="${DT.esc(r.name)}" data-hns="${DT.esc(r.namespace)}" data-hchart="${DT.esc((r.chart || "").replace(/-[0-9].*$/, ""))}">Values</button>
                    <button class="mini" type="button" data-hhist="${DT.esc(r.name)}" data-hns="${DT.esc(r.namespace)}">History</button>
                    <button class="mini" type="button" data-hman="${DT.esc(r.name)}" data-hns="${DT.esc(r.namespace)}">Manifest</button>
                    <button class="mini" type="button" data-hun="${DT.esc(r.name)}" data-hns="${DT.esc(r.namespace)}">Uninstall</button>
                  </td>
                </tr>
              `;
            }).join("")}</tbody></table>`;
          }

          const repoRes = msg.repos || {};
          if (repoRes.ok && repoRes.repos.length) {
            $("#hm-repos").innerHTML = `<table class="kv"><tbody>${repoRes.repos.map(rp => `
              <tr>
                <td class="k">${DT.esc(rp.name)}</td>
                <td class="v">${DT.esc(rp.url)}</td>
                <td class="cp"><button class="mini" type="button" data-hrdel="${DT.esc(rp.name)}">Remove</button></td>
              </tr>
            `).join("")}</tbody></table>`;
          } else {
            $("#hm-repos").innerHTML = `<span class="hint">No Helm repositories added.</span>`;
          }
        } else if (msg.command === "helm:valuesResult") {
          if (msg.ok) {
            $("#hm-vals").value = msg.yaml || "";
            $("#hm-out-lbl").textContent = `Values: ${msg.release || msg.chart}`;
            logEl.textContent = msg.yaml || "# (no custom values)";
            DT.status(stEl, "ok", `Loaded values into editor.`);
          } else {
            DT.status(stEl, "err", msg.error || "Failed to load values.");
          }
        } else if (msg.command === "helm:manifestResult") {
          if (msg.ok) {
            $("#hm-out-lbl").textContent = `Manifest: ${msg.release}`;
            logEl.textContent = msg.manifest || "";
          } else {
            DT.status(stEl, "err", msg.error || "Failed to load manifest.");
          }
        } else if (msg.command === "helm:historyResult") {
          if (!msg.ok) {
            DT.status(stEl, "err", msg.error || "Failed to load history.");
            return;
          }
          $("#hm-hist-box").hidden = false;
          $("#hm-hist-lbl").textContent = `Revision History: ${msg.release} (${msg.namespace})`;
          const rows = msg.history || [];
          $("#hm-hist").innerHTML = rows.length
            ? `<table class="kv"><tbody>${rows.slice().reverse().map(h => `
              <tr>
                <td class="k">rev ${DT.esc(h.revision)}</td>
                <td class="v">${DT.esc(h.status)} · ${DT.esc(h.chart)} · ${DT.esc(h.description || "")}</td>
                <td class="cp"><button class="mini" type="button" data-hrb="${DT.esc(h.revision)}" data-hrel="${DT.esc(msg.release)}" data-hns="${DT.esc(msg.namespace)}">Rollback</button></td>
              </tr>
            `).join("")}</tbody></table>`
            : `<span class="hint">No revision history.</span>`;
        } else if (msg.command === "helm:searchResult") {
          if (!msg.ok) {
            $("#hm-search-res").innerHTML = `<span class="hint">${DT.esc(msg.error || "Search failed.")}</span>`;
            return;
          }
          const rows = msg.results || [];
          $("#hm-search-res").innerHTML = rows.length
            ? `<table class="kv"><tbody>${rows.map(c => `
              <tr>
                <td class="k">${DT.esc(c.name)}</td>
                <td class="v">${DT.esc(c.version)} · ${DT.esc(c.description || "")}</td>
                <td class="cp"><button class="mini" type="button" data-husechart="${DT.esc(c.name)}" data-hver="${DT.esc(c.version)}">Use</button></td>
              </tr>
            `).join("")}</tbody></table>`
            : `<span class="hint">No charts matched.</span>`;
        } else if (msg.command === "helm:log") {
          logEl.textContent += msg.text;
          logEl.scrollTop = logEl.scrollHeight;
        } else if (msg.command === "helm:opDone") {
          busy = false;
          $("#hm-deploy").disabled = false;
          DT.status(stEl, msg.ok ? "ok" : "err", msg.ok ? (msg.message || "Done.") : (msg.error || "Operation failed."));
          refreshAll();
        } else if (msg.command === "helm:chartPicked" && msg.path) {
          $("#hm-chart").value = msg.path;
        } else if (msg.command === "helm:valuesLoaded" && typeof msg.yaml === "string") {
          $("#hm-vals").value = msg.yaml;
          DT.status(stEl, "ok", `Loaded ${msg.fileName || "values.yaml"}.`);
        }
      }

      window.addEventListener("message", onMessage);
      refreshAll();

      return () => {
        window.removeEventListener("message", onMessage);
      };
    },
  });
})();
