(function () {
  const lib = DT.lib;

  lib.buildNatsDockerCmd = function ({ name = "nats", clientPort = 4222, httpPort = 8222, jetstream = true } = {}) {
    const cName = String(name || "nats").trim();
    const cp = Number(clientPort) || 4222;
    const hp = Number(httpPort) || 8222;
    return `docker run -d --name ${cName} --restart unless-stopped -p ${cp}:4222 -p ${hp}:8222 -p 6222:6222 nats:latest -m 8222${jetstream ? " -js" : ""}`;
  };

  const DEFAULT_TOOLS = [
    { id: "nats", label: "NATS CLI", exe: "nats.exe" },
    { id: "zarf", label: "Zarf CLI + Init Package", exe: "zarf.exe" },
    { id: "kind", label: "kind", exe: "kind.exe" },
    { id: "helm", label: "Helm", exe: "helm.exe" },
    { id: "k9s", label: "k9s", exe: "k9s.exe" },
    { id: "kubectl", label: "kubectl", exe: "kubectl.exe" },
  ];

  DT.register({
    id: "coreservices",
    name: "Core Services",
    group: "Environment Setup",
    desc: "Start NATS in Docker and download/install core Windows CLI tools (nats, zarf + init package, kind, helm, k9s, kubectl) into PATH.",
    keywords: "nats docker cli windows path zarf kind helm k9s kubectl core services environment setup",
    render(root) {
      const vscodeApi = typeof window !== "undefined" ? window.__DT_VSCODE_API__ : null;
      let busy = false;

      root.innerHTML = `
        <div class="panel" style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between">
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center" id="core-prereqs">
            <span class="badge info">Checking environment…</span>
          </div>
          <div class="btns" style="margin:0">
            <button class="btn" id="core-refresh" type="button">Refresh</button>
          </div>
        </div>

        <div class="panel">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">
            <span class="lbl">NATS (Docker)</span>
            <span id="core-nats-badge"><span class="badge info">Unknown</span></span>
          </div>
          <div class="two">
            <div class="col">
              <label class="l" for="core-nats-name">Container Name</label>
              <input type="text" id="core-nats-name" class="mono" value="nats">
            </div>
            <div class="col">
              <label class="l" for="core-nats-cport">Client Port</label>
              <input type="number" id="core-nats-cport" class="mono" value="4222">
            </div>
          </div>
          <div class="two" style="margin-top:8px">
            <div class="col">
              <label class="l" for="core-nats-hport">Monitoring Port</label>
              <input type="number" id="core-nats-hport" class="mono" value="8222">
            </div>
            <div class="col" style="justify-content:end">
              <label style="display:inline-flex;gap:6px;align-items:center;cursor:pointer;margin-bottom:6px">
                <input type="checkbox" id="core-nats-js" checked> Enable JetStream (<code>-js</code>)
              </label>
            </div>
          </div>
          <div class="hint" style="margin-top:6px">Client: <code>nats://localhost:4222</code> · Monitor: <code>http://localhost:8222</code></div>
          <div class="btns">
            <button class="btn primary" id="core-nats-start" type="button">Start NATS</button>
            <button class="btn" id="core-nats-stop" type="button">Stop</button>
            <button class="btn" id="core-nats-rm" type="button">Remove</button>
            <button class="btn" id="core-nats-logs" type="button">Logs</button>
            <button class="btn" id="core-nats-copy" type="button">Copy Cmd</button>
          </div>
        </div>

        <div class="panel">
          <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;margin-bottom:8px">
            <span class="lbl">Windows CLI Tools &amp; PATH Installer</span>
            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
              <span id="core-path-badge"></span>
              <button class="btn primary" id="core-dl-all" type="button">Download &amp; Install All</button>
            </div>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:10px">
            <label class="l" for="core-bindir" style="white-space:nowrap">Install Directory:</label>
            <input type="text" id="core-bindir" class="mono" style="flex:1;min-width:220px" placeholder="%USERPROFILE%\.dev-tools\bin">
            <button class="btn" id="core-add-path" type="button">Add Dir to User PATH</button>
          </div>
          <div id="core-tools-list"></div>
        </div>

        <div class="status" id="core-st"></div>

        <div class="panel" style="margin-top:10px">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">
            <span class="lbl">Core Services Output Log</span>
            <button class="mini" id="core-clrlog" type="button">Clear</button>
          </div>
          <pre class="out" id="core-log" style="max-height:240px;min-height:90px">Ready.</pre>
        </div>
      `;

      const $ = s => root.querySelector(s);
      const logEl = $("#core-log");
      const stEl = $("#core-st");

      function setBusy(on) {
        busy = on;
        root.querySelectorAll("button.btn, button.mini[data-inst]").forEach(b => {
          if (b.id !== "core-clrlog") b.disabled = on;
        });
      }

      function natsParams() {
        return {
          name: ($("#core-nats-name").value || "nats").trim(),
          clientPort: Number($("#core-nats-cport").value) || 4222,
          httpPort: Number($("#core-nats-hport").value) || 8222,
          jetstream: $("#core-nats-js").checked,
        };
      }

      function renderToolsTable(tools, zarfInit) {
        const list = tools && tools.length ? tools : DEFAULT_TOOLS.map(t => ({ ...t, installed: false, path: "" }));
        $("#core-tools-list").innerHTML = `<table class="kv"><tbody>${list.map(t => {
          let extra = "";
          if (t.id === "zarf" && zarfInit) {
            extra = zarfInit.found
              ? ` <span class="badge ok">init pkg ✓</span>`
              : ` <span class="badge warn">init pkg missing</span>`;
          }
          const badge = t.installed
            ? `<span class="badge ok">installed</span>`
            : `<span class="badge warn">missing</span>`;
          return `
            <tr>
              <td class="k">${DT.esc(t.label)}</td>
              <td class="v">${badge}${extra}${t.path ? ` <span class="hint">${DT.esc(t.path)}</span>` : ""}</td>
              <td class="cp">
                <button class="mini" type="button" data-inst="${DT.esc(t.id)}">${t.installed ? "Update" : "Install"}</button>
              </td>
            </tr>
          `;
        }).join("")}</tbody></table>`;
      }

      function refreshStatus() {
        if (!vscodeApi) {
          $("#core-prereqs").innerHTML = `<span class="badge info">Browser mode · Copy commands or run inside VS Code extension</span>`;
          renderToolsTable(null, null);
          return;
        }
        vscodeApi.postMessage({
          command: "services:status",
          binDir: ($("#core-bindir").value || "").trim() || undefined,
        });
      }

      function runOp(msg, statusText) {
        if (busy) return;
        setBusy(true);
        DT.status(stEl, "ok", statusText);
        vscodeApi.postMessage(msg);
      }

      $("#core-refresh").onclick = refreshStatus;
      $("#core-clrlog").onclick = () => { logEl.textContent = ""; };

      $("#core-nats-copy").onclick = e => DT.copy(lib.buildNatsDockerCmd(natsParams()), e.currentTarget);
      $("#core-nats-start").onclick = () => {
        if (!vscodeApi) return DT.status(stEl, "warn", "Browser mode: " + lib.buildNatsDockerCmd(natsParams()));
        logEl.textContent = "";
        runOp({ command: "services:natsAction", action: "start", ...natsParams() }, "Starting NATS container…");
      };
      $("#core-nats-stop").onclick = () => {
        if (!vscodeApi) return DT.status(stEl, "warn", "Run in VS Code to manage Docker containers.");
        runOp({ command: "services:natsAction", action: "stop", ...natsParams() }, "Stopping NATS container…");
      };
      $("#core-nats-rm").onclick = () => {
        if (!vscodeApi) return DT.status(stEl, "warn", "Run in VS Code to manage Docker containers.");
        if (!confirm(`Remove NATS container "${natsParams().name}"?`)) return;
        runOp({ command: "services:natsAction", action: "remove", ...natsParams() }, "Removing NATS container…");
      };
      $("#core-nats-logs").onclick = () => {
        if (!vscodeApi) return DT.status(stEl, "warn", "Run in VS Code to view Docker logs.");
        logEl.textContent = "";
        runOp({ command: "services:natsAction", action: "logs", ...natsParams() }, "Fetching NATS logs…");
      };

      $("#core-add-path").onclick = () => {
        if (!vscodeApi) return DT.status(stEl, "warn", "Run in VS Code on Windows to modify User PATH.");
        runOp({ command: "services:addPath", binDir: ($("#core-bindir").value || "").trim() }, "Adding directory to Windows User PATH…");
      };
      $("#core-dl-all").onclick = () => {
        if (!vscodeApi) return DT.status(stEl, "warn", "Run in VS Code on Windows to download and install CLI tools.");
        logEl.textContent = "";
        runOp({ command: "services:installTool", toolId: "all", binDir: ($("#core-bindir").value || "").trim() }, "Downloading and installing all Windows CLI tools…");
      };
      $("#core-tools-list").addEventListener("click", e => {
        const btn = e.target.closest("[data-inst]");
        if (!btn) return;
        const toolId = btn.dataset.inst;
        if (!vscodeApi) return DT.status(stEl, "warn", "Run in VS Code on Windows to download and install CLI tools.");
        runOp({ command: "services:installTool", toolId, binDir: ($("#core-bindir").value || "").trim() }, `Downloading and installing ${toolId}…`);
      });

      function onMessage(event) {
        const msg = event.data;
        if (!msg || typeof msg !== "object") return;

        if (msg.command === "services:statusResult") {
          const s = msg.status || {};
          $("#core-prereqs").innerHTML = [
            s.docker?.running ? `<span class="badge ok">docker ✓</span>` : `<span class="badge err">docker not running</span>`,
            s.nats?.running ? `<span class="badge ok">nats ✓</span>` : `<span class="badge info">nats stopped</span>`,
            s.platform === "win32"
              ? (s.inUserPath ? `<span class="badge ok">User PATH ✓</span>` : `<span class="badge warn">not in User PATH</span>`)
              : `<span class="badge info">${DT.esc(s.platform || "")}</span>`,
          ].join("");

          if (s.binDir && !$("#core-bindir").value) {
            $("#core-bindir").value = s.binDir;
          }
          if (s.platform === "win32") {
            $("#core-path-badge").innerHTML = s.inUserPath
              ? `<span class="badge ok">in User PATH ✓</span>`
              : `<span class="badge warn">not in User PATH</span>`;
          } else {
            $("#core-path-badge").innerHTML = `<span class="badge info">Windows only (${DT.esc(s.platform || "")})</span>`;
          }

          const n = s.nats || {};
          $("#core-nats-badge").innerHTML = n.running
            ? `<span class="badge ok">running</span>`
            : n.exists ? `<span class="badge warn">stopped</span>` : `<span class="badge info">not created</span>`;

          renderToolsTable(s.tools, s.zarfInit);
        } else if (msg.command === "services:log") {
          logEl.textContent += msg.text;
          logEl.scrollTop = logEl.scrollHeight;
        } else if (msg.command === "services:opDone") {
          setBusy(false);
          DT.status(stEl, msg.ok ? "ok" : "err", msg.ok ? (msg.message || "Done.") : (msg.error || "Operation failed."));
          refreshStatus();
        }
      }

      window.addEventListener("message", onMessage);
      renderToolsTable(null, null);
      refreshStatus();

      return () => {
        window.removeEventListener("message", onMessage);
      };
    },
  });
})();
