(function () {
  const lib = DT.lib;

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

  DT.register({
    id: "zarf",
    name: "Zarf",
    group: "Environment Setup",
    desc: "List Kubernetes contexts (kind & other clusters), check Zarf initialization status, initialize or destroy Zarf, deploy/remove packages, inspect credentials, and run Zarf tools.",
    keywords: "zarf kubernetes k8s init destroy package airgap registry git-server creds k9s",
    render(root) {
      const vscodeApi = typeof window !== "undefined" ? window.__DT_VSCODE_API__ : null;
      let busy = false;

      root.innerHTML = `
        <div class="panel" style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between">
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center" id="zf-prereqs">
            <span class="badge info">Checking Zarf environment…</span>
          </div>
          <div class="btns" style="margin:0">
            <button class="btn" id="zf-top-dlinit" type="button">Pull Init Package</button>
            <button class="btn" id="zf-refresh" type="button">Refresh</button>
          </div>
        </div>

        <div class="panel">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">
            <span class="lbl">Clusters (Kubeconfig Contexts)</span>
            <span class="hint" id="zf-ctx"></span>
          </div>
          <div id="zf-clusters"><span class="hint">Loading contexts…</span></div>
        </div>

        <details class="panel">
          <summary class="lbl" style="cursor:pointer">Init &amp; Destroy Options</summary>
          <div class="opts" style="margin-top:10px">
            <label><input type="checkbox" id="zf-git"> Include internal Git server (<code>--components=git-server</code>)</label>
            <label for="zf-regmode">Registry mode:</label>
            <select id="zf-regmode" style="width:auto">
              <option value="">default (nodeport)</option>
              <option value="nodeport">nodeport</option>
              <option value="proxy">proxy</option>
              <option value="external">external</option>
            </select>
            <label><input type="checkbox" id="zf-rmcomp"> On destroy: also remove deployed components (<code>--remove-components</code>)</label>
          </div>
          <div style="display:flex;gap:8px;align-items:center;margin-top:6px">
            <label class="l" for="zf-initsrc" style="white-space:nowrap">Custom Init Package (optional):</label>
            <input type="text" id="zf-initsrc" class="mono" placeholder="Path to zarf-init-*.tar.zst or oci://...">
            <button class="btn" id="zf-browse-init" type="button">Browse…</button>
          </div>
        </details>

        <div class="two" style="align-items:start">
          <div class="col" style="gap:10px">
            <div class="panel" style="margin:0">
              <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">
                <span class="lbl">Deployed Packages (Active Context)</span>
                <button class="mini" id="zf-pkg-refresh" type="button">Refresh</button>
              </div>
              <div id="zf-pkgs"><span class="hint">Select an initialized cluster to view deployed packages.</span></div>
              <div style="display:flex;gap:6px;margin-top:10px;align-items:center">
                <input type="text" id="zf-pkg-src" class="mono" placeholder="Path to zarf-package-*.tar.zst or oci://..." aria-label="Package path or OCI URL">
                <button class="btn" id="zf-pkg-browse" type="button">Browse…</button>
                <button class="btn primary" id="zf-pkg-deploy" type="button">Deploy</button>
              </div>
            </div>

            <div class="panel" style="margin:0">
              <div class="lbl" style="margin-bottom:8px">Zarf Utilities</div>
              <div class="btns" style="margin:0">
                <button class="btn" id="zf-creds" type="button">Get Credentials</button>
                <button class="btn" id="zf-monitor" type="button">Open K9s Monitor</button>
                <button class="btn" id="zf-dlinit" type="button">Download Init Package</button>
                <button class="btn" id="zf-clrcache" type="button">Clear Zarf Cache</button>
              </div>
            </div>

            <div class="panel" style="margin:0">
              <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">
                <span class="lbl">Container Registry (Zarf)</span>
                <div style="display:flex;gap:6px">
                  <button class="mini" id="zf-reg-cat" type="button">List Repos</button>
                  <button class="mini" id="zf-reg-prune" type="button">Prune Unused</button>
                </div>
              </div>
              <div style="display:flex;gap:6px;margin-bottom:8px;align-items:center">
                <input type="text" id="zf-reg-url" class="mono" placeholder="Registry (blank = active Zarf internal registry)" aria-label="Registry address">
              </div>
              <div id="zf-reg-repos"><span class="hint">Click "List Repos" to browse images in the Zarf registry.</span></div>
              <div id="zf-reg-tags" style="margin-top:8px" hidden></div>
              <div style="display:flex;gap:6px;margin-top:10px;align-items:center">
                <input type="text" id="zf-reg-src" class="mono" placeholder="Source image (e.g. nginx:alpine)" aria-label="Source image">
                <span class="hint">→</span>
                <input type="text" id="zf-reg-dst" class="mono" placeholder="Dest in Zarf registry" aria-label="Destination image">
                <button class="btn" id="zf-reg-copy" type="button">Copy</button>
              </div>
            </div>
          </div>

          <div class="panel" style="margin:0">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">
              <span class="lbl">Zarf Output Log</span>
              <button class="mini" id="zf-clrlog" type="button">Clear</button>
            </div>
            <div class="status" id="zf-st"></div>
            <pre class="out" id="zf-log" style="max-height:320px;min-height:140px">Ready.</pre>
          </div>
        </div>
      `;

      const $ = s => root.querySelector(s);
      const logEl = $("#zf-log");
      const stEl = $("#zf-st");

      function initOptions() {
        return {
          components: $("#zf-git").checked ? ["git-server"] : [],
          registryMode: $("#zf-regmode").value,
          packageSource: ($("#zf-initsrc").value || "").trim(),
        };
      }

      function setBusy(nextBusy, statusText = "", kind = "ok") {
        busy = nextBusy;
        if (statusText) DT.status(stEl, kind, statusText);
      }

      function refreshAll() {
        if (!vscodeApi) {
          $("#zf-prereqs").innerHTML = `<span class="badge info">Browser mode · Run inside VS Code to manage clusters &amp; Zarf</span>`;
          $("#zf-clusters").innerHTML = `<span class="hint">Cluster and Zarf CLI commands require the VS Code extension host.</span>`;
          return;
        }
        vscodeApi.postMessage({ command: "zarf:status" });
      }

      $("#zf-refresh").onclick = refreshAll;
      $("#zf-pkg-refresh").onclick = () => vscodeApi && vscodeApi.postMessage({ command: "zarf:packages" });
      $("#zf-clrlog").onclick = () => { logEl.textContent = ""; };

      $("#zf-browse-init").onclick = () => vscodeApi && vscodeApi.postMessage({ command: "zarf:pickFile", target: "init" });
      $("#zf-pkg-browse").onclick = () => vscodeApi && vscodeApi.postMessage({ command: "zarf:pickFile", target: "package" });

      $("#zf-pkg-deploy").onclick = () => {
        if (!vscodeApi || busy) return;
        const source = ($("#zf-pkg-src").value || "").trim();
        if (!source) {
          DT.status(stEl, "err", "Enter or browse for a Zarf package (.tar.zst or oci://).");
          return;
        }
        logEl.textContent = "";
        setBusy(true, `Deploying ${source}…`, "ok");
        vscodeApi.postMessage({ command: "zarf:deployPackage", source });
      };

      $("#zf-creds").onclick = () => vscodeApi && vscodeApi.postMessage({ command: "zarf:getCreds" });
      $("#zf-monitor").onclick = () => vscodeApi && vscodeApi.postMessage({ command: "zarf:monitor" });
      $("#zf-clrcache").onclick = () => vscodeApi && vscodeApi.postMessage({ command: "zarf:clearCache" });
      const pullInit = () => {
        if (!vscodeApi || busy) return;
        logEl.textContent = "";
        setBusy(true, "Pulling Zarf init package…", "ok");
        vscodeApi.postMessage({ command: "zarf:downloadInit" });
      };
      $("#zf-dlinit").onclick = pullInit;
      $("#zf-top-dlinit").onclick = pullInit;

      $("#zf-clusters").addEventListener("click", e => {
        if (!vscodeApi) return;

        const useBtn = e.target.closest("[data-zuse]");
        if (useBtn) {
          vscodeApi.postMessage({ command: "zarf:useContext", context: useBtn.dataset.zuse });
          return;
        }

        const initBtn = e.target.closest("[data-zinit]");
        if (initBtn) {
          if (busy) return;
          const context = initBtn.dataset.zinit;
          logEl.textContent = "";
          setBusy(true, `Initializing Zarf on "${context}"…`, "ok");
          vscodeApi.postMessage({
            command: "zarf:init",
            context,
            ...initOptions(),
          });
          return;
        }

        const destBtn = e.target.closest("[data-zdestroy]");
        if (destBtn) {
          if (busy) return;
          const context = destBtn.dataset.zdestroy;
          if (!confirm(`Destroy Zarf on cluster "${context}"?`)) return;
          logEl.textContent = "";
          setBusy(true, `Destroying Zarf on "${context}"…`, "warn");
          vscodeApi.postMessage({
            command: "zarf:destroy",
            context,
            removeComponents: $("#zf-rmcomp").checked,
          });
        }
      });

      $("#zf-pkgs").addEventListener("click", e => {
        if (!vscodeApi || busy) return;
        const rmBtn = e.target.closest("[data-zrmpkg]");
        if (!rmBtn) return;
        const name = rmBtn.dataset.zrmpkg;
        if (!confirm(`Remove Zarf package "${name}"?`)) return;
        logEl.textContent = "";
        setBusy(true, `Removing package "${name}"…`, "warn");
        vscodeApi.postMessage({ command: "zarf:removePackage", name });
      });

      // Registry management
      const listRegistry = () => {
        if (!vscodeApi) return;
        $("#zf-reg-repos").innerHTML = `<span class="hint">Loading registry catalog…</span>`;
        vscodeApi.postMessage({ command: "zarf:regCatalog", registry: ($("#zf-reg-url").value || "").trim() });
      };
      $("#zf-reg-cat").onclick = listRegistry;
      $("#zf-reg-prune").onclick = () => {
        if (!vscodeApi || busy) return;
        if (!confirm("Prune all unused images from the Zarf registry?")) return;
        logEl.textContent = "";
        setBusy(true, "Pruning unused images from Zarf registry…", "warn");
        vscodeApi.postMessage({ command: "zarf:regPrune" });
      };
      $("#zf-reg-copy").onclick = () => {
        if (!vscodeApi || busy) return;
        const src = ($("#zf-reg-src").value || "").trim();
        const dst = ($("#zf-reg-dst").value || "").trim();
        if (!src || !dst) return DT.status(stEl, "err", "Enter both source and destination image references.");
        logEl.textContent = "";
        setBusy(true, `Copying ${src} → ${dst}…`, "ok");
        vscodeApi.postMessage({ command: "zarf:regCopy", src, dst });
      };
      $("#zf-reg-repos").addEventListener("click", e => {
        const b = e.target.closest("[data-zregtags]");
        if (!b || !vscodeApi) return;
        const repo = b.dataset.zregtags;
        $("#zf-reg-tags").hidden = false;
        $("#zf-reg-tags").innerHTML = `<span class="hint">Loading tags for ${DT.esc(repo)}…</span>`;
        vscodeApi.postMessage({ command: "zarf:regTags", repo });
      });
      $("#zf-reg-tags").addEventListener("click", e => {
        if (!vscodeApi) return;
        const manBtn = e.target.closest("[data-zregman]");
        if (manBtn) {
          vscodeApi.postMessage({ command: "zarf:regManifest", ref: manBtn.dataset.zregman });
          return;
        }
        const delBtn = e.target.closest("[data-zregdel]");
        if (delBtn) {
          const ref = delBtn.dataset.zregdel;
          if (!confirm(`Delete image "${ref}" from the Zarf registry?`)) return;
          DT.status(stEl, "warn", `Deleting ${ref}…`);
          vscodeApi.postMessage({ command: "zarf:regDelete", ref });
        }
      });

      function onMessage(event) {
        const msg = event.data;
        if (!msg || typeof msg !== "object") return;

        if (msg.command === "zarf:statusResult") {
          const p = msg.prereqs || {};
          $("#zf-prereqs").innerHTML = [
            p.zarf?.installed ? `<span class="badge ok">zarf ✓ ${DT.esc(p.zarf.version || "")}</span>` : `<span class="badge err">zarf not found</span>`,
            p.kubectl?.installed ? `<span class="badge ok">kubectl ✓ ${DT.esc(p.kubectl.version || "")}</span>` : `<span class="badge err">kubectl missing</span>`,
            p.initPackage?.found
              ? `<span class="badge ok" title="${DT.esc(p.initPackage.path || "")}">init pkg ✓</span>`
              : `<span class="badge warn">init pkg not cached (auto-pulls on init)</span>`,
          ].join("");

          const cl = msg.contexts || {};
          $("#zf-ctx").textContent = cl.currentContext ? `Current context: ${cl.currentContext}` : "";
          if (!cl.ok) {
            $("#zf-clusters").innerHTML = `<span class="hint">${DT.esc(cl.error || "Unable to list kubeconfig contexts.")}</span>`;
          } else if (!cl.contexts.length) {
            $("#zf-clusters").innerHTML = `<span class="hint">No kubeconfig contexts found. Create a cluster in Environment Setup → Cluster Setup first.</span>`;
          } else {
            $("#zf-clusters").innerHTML = `<table class="kv"><tbody>${cl.contexts.map(c => {
              const statusBadge = !c.reachable
                ? `<span class="badge warn">Unreachable</span>`
                : c.initialized
                  ? `<span class="badge ok">Initialized ✓</span>`
                  : `<span class="badge info">Not Initialized</span>`;
              const actionBtn = !c.reachable
                ? ""
                : c.initialized
                  ? `<button class="mini" type="button" data-zdestroy="${DT.esc(c.name)}">Destroy Zarf</button>`
                  : `<button class="mini" type="button" data-zinit="${DT.esc(c.name)}">Initialize Zarf</button>`;
              const details = !c.reachable
                ? (c.error || "Cluster not responding")
                : c.initialized
                  ? [c.distro, c.architecture, c.registryUrl ? `registry: ${c.registryUrl}` : ""].filter(Boolean).join(" · ") || "zarf namespace active"
                  : "Ready for zarf init";
              return `
                <tr>
                  <td class="k">${DT.esc(c.name)} ${c.isCurrent ? `<span class="badge ok">active</span>` : ""}</td>
                  <td class="v">${statusBadge} <span class="hint" style="margin-left:6px">${DT.esc(details)}</span></td>
                  <td class="cp">
                    ${!c.isCurrent ? `<button class="mini" type="button" data-zuse="${DT.esc(c.name)}">use context</button>` : ""}
                    ${actionBtn}
                  </td>
                </tr>
              `;
            }).join("")}</tbody></table>`;
          }

          if (msg.packages) {
            renderPackages(msg.packages);
          }
        } else if (msg.command === "zarf:packagesResult") {
          renderPackages(msg.packages);
        } else if (msg.command === "zarf:log") {
          logEl.textContent += msg.text;
          logEl.scrollTop = logEl.scrollHeight;
        } else if (msg.command === "zarf:opDone") {
          setBusy(false, msg.ok ? (msg.message || "Done.") : (msg.error || "Operation failed."), msg.ok ? "ok" : "err");
          refreshAll();
        } else if (msg.command === "zarf:credsResult") {
          if (msg.ok) {
            logEl.textContent = msg.output || "(no credentials)";
            DT.status(stEl, "ok", "Loaded Zarf credentials.");
          } else {
            DT.status(stEl, "err", msg.error || "Failed to load credentials.");
          }
        } else if (msg.command === "zarf:filePicked" && msg.path) {
          if (msg.target === "init") $("#zf-initsrc").value = msg.path;
          else if (msg.target === "package") $("#zf-pkg-src").value = msg.path;
        } else if (msg.command === "zarf:regCatalogResult") {
          if (!msg.ok) {
            $("#zf-reg-repos").innerHTML = `<span class="hint">${DT.esc(msg.error || "Unable to list registry catalog.")}</span>`;
            return;
          }
          const repos = msg.repos || [];
          $("#zf-reg-repos").innerHTML = repos.length
            ? `<div style="max-height:180px;overflow:auto"><table class="kv"><tbody>${repos.map(r => `
              <tr>
                <td class="v">${DT.esc(r)}</td>
                <td class="cp"><button class="mini" type="button" data-zregtags="${DT.esc(r)}">Tags</button></td>
              </tr>
            `).join("")}</tbody></table></div>`
            : `<span class="hint">Registry is empty.</span>`;
        } else if (msg.command === "zarf:regTagsResult") {
          if (!msg.ok) {
            $("#zf-reg-tags").innerHTML = `<span class="hint">${DT.esc(msg.error || "Failed to load tags.")}</span>`;
            return;
          }
          const tags = msg.tags || [];
          $("#zf-reg-tags").innerHTML = `<div class="lbl" style="margin-bottom:4px">Tags: ${DT.esc(msg.repo)}</div>` +
            (tags.length
              ? `<table class="kv"><tbody>${tags.map(t => {
                const ref = `${msg.repo}:${t}`;
                return `
                  <tr>
                    <td class="k">${DT.esc(t)}</td>
                    <td class="cp">
                      <button class="mini" type="button" data-zregman="${DT.esc(ref)}">Manifest</button>
                      <button class="mini" type="button" data-zregdel="${DT.esc(ref)}">Delete</button>
                    </td>
                  </tr>
                `;
              }).join("")}</tbody></table>`
              : `<span class="hint">No tags found.</span>`);
        }
      }

      function renderPackages(res) {
        if (!res || !res.ok) {
          $("#zf-pkgs").innerHTML = `<span class="hint">${DT.esc(res?.error || "No Zarf packages found on active context.")}</span>`;
          return;
        }
        const pkgs = res.packages || [];
        if (!pkgs.length) {
          $("#zf-pkgs").innerHTML = `<span class="hint">No Zarf packages deployed on the active context.</span>`;
          return;
        }
        $("#zf-pkgs").innerHTML = `<table class="kv"><tbody>${pkgs.map(p => {
          const name = p.name || p.metadata?.name || "unknown";
          const ver = p.metadata?.version || p.version || "";
          const comps = Array.isArray(p.deployedComponents) ? p.deployedComponents.map(c => c.name).join(", ") : "";
          return `
            <tr>
              <td class="k">${DT.esc(name)}</td>
              <td class="v">${DT.esc(ver)}${comps ? ` · ${DT.esc(comps)}` : ""}</td>
              <td class="cp"><button class="mini" type="button" data-zrmpkg="${DT.esc(name)}">Remove</button></td>
            </tr>
          `;
        }).join("")}</tbody></table>`;
      }

      window.addEventListener("message", onMessage);
      refreshAll();

      return () => {
        window.removeEventListener("message", onMessage);
      };
    },
  });
})();
