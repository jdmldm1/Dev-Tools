(function () {
  const lib = DT.lib;

  lib.buildPortainerDockerCmd = function ({ name = "portainer", httpsPort = 9443, httpPort = 9000, password = "phalanx-nomad" } = {}) {
    const cName = String(name || "portainer").trim();
    const sp = Number(httpsPort) || 9443;
    const hp = Number(httpPort) || 9000;
    const pass = String(password || "phalanx-nomad");
    return `echo -n "${pass}" > portainer-pass.txt && docker run -d --name ${cName} --restart unless-stopped -p 8000:8000 -p ${sp}:9443 -p ${hp}:9000 -v /var/run/docker.sock:/var/run/docker.sock -v portainer_data:/data -v "$PWD/portainer-pass.txt:/tmp/portainer_pass:ro" portainer/portainer-ce:latest --admin-password-file /tmp/portainer_pass`;
  };

  DT.register({
    id: "docker",
    name: "Docker",
    group: "Environment Setup",
    desc: "Inspect and manage running or stopped Docker containers (start, stop, restart, logs, remove) and spool up Portainer CE with default credentials.",
    keywords: "docker containers portainer ps start stop restart logs remove environment setup",
    render(root) {
      const vscodeApi = typeof window !== "undefined" ? window.__DT_VSCODE_API__ : null;
      let busy = false;
      let lastContainers = [];

      root.innerHTML = `
        <div class="panel" style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between">
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center" id="dk-prereqs">
            <span class="badge info">Checking Docker…</span>
          </div>
          <div class="btns" style="margin:0">
            <button class="btn" id="dk-refresh" type="button">Refresh</button>
          </div>
        </div>

        <div class="panel">
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;margin-bottom:8px">
            <span class="lbl">Docker Containers</span>
            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
              <input type="text" id="dk-filter" class="mono" placeholder="Filter by name or image…" style="width:200px">
              <label style="font-size:12.5px;display:inline-flex;gap:5px;align-items:center;cursor:pointer">
                <input type="checkbox" id="dk-all" checked> Show stopped
              </label>
            </div>
          </div>
          <div id="dk-containers"><span class="hint">Loading containers…</span></div>
        </div>

        <div class="panel">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">
            <span class="lbl">Portainer Setup</span>
            <span id="dk-port-badge"><span class="badge info">Unknown</span></span>
          </div>
          <div class="two">
            <div class="col">
              <label class="l" for="dk-port-name">Container Name</label>
              <input type="text" id="dk-port-name" class="mono" value="portainer">
            </div>
            <div class="col">
              <label class="l" for="dk-port-pass">Default Admin Password</label>
              <input type="text" id="dk-port-pass" class="mono" value="phalanx-nomad">
            </div>
          </div>
          <div class="two" style="margin-top:8px">
            <div class="col">
              <label class="l" for="dk-port-sport">HTTPS Port</label>
              <input type="number" id="dk-port-sport" class="mono" value="9443">
            </div>
            <div class="col">
              <label class="l" for="dk-port-hport">HTTP Port</label>
              <input type="number" id="dk-port-hport" class="mono" value="9000">
            </div>
          </div>
          <div class="hint" style="margin-top:6px">
            UI: <code>https://localhost:9443</code> · User: <code>admin</code> · Default Pass: <code>phalanx-nomad</code>
          </div>
          <div class="btns">
            <button class="btn primary" id="dk-port-start" type="button">Start Portainer</button>
            <button class="btn" id="dk-port-stop" type="button">Stop</button>
            <button class="btn" id="dk-port-rm" type="button">Remove</button>
            <button class="btn" id="dk-port-logs" type="button">Logs</button>
            <button class="btn" id="dk-port-copy" type="button">Copy Cmd</button>
          </div>
        </div>

        <div class="status" id="dk-st"></div>

        <div class="panel" style="margin-top:10px">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">
            <span class="lbl">Docker Output Log</span>
            <button class="mini" id="dk-clrlog" type="button">Clear</button>
          </div>
          <pre class="out" id="dk-log" style="max-height:240px;min-height:90px">Ready.</pre>
        </div>
      `;

      const $ = s => root.querySelector(s);
      const logEl = $("#dk-log");
      const stEl = $("#dk-st");

      function setBusy(on) {
        busy = on;
        root.querySelectorAll("button.btn, button.mini[data-dkact]").forEach(b => {
          if (b.id !== "dk-clrlog") b.disabled = on;
        });
      }

      function portainerParams() {
        return {
          name: ($("#dk-port-name").value || "portainer").trim(),
          password: $("#dk-port-pass").value || "phalanx-nomad",
          httpsPort: Number($("#dk-port-sport").value) || 9443,
          httpPort: Number($("#dk-port-hport").value) || 9000,
        };
      }

      function renderContainers() {
        const q = ($("#dk-filter").value || "").trim().toLowerCase();
        const showStopped = $("#dk-all").checked;
        const rows = lastContainers.filter(c => {
          if (!showStopped && !c.running) return false;
          if (q && !c.name.toLowerCase().includes(q) && !c.image.toLowerCase().includes(q)) return false;
          return true;
        });

        if (!rows.length) {
          $("#dk-containers").innerHTML = `<span class="hint">${lastContainers.length ? "No containers match filter." : "No Docker containers found."}</span>`;
          return;
        }

        $("#dk-containers").innerHTML = `<table class="kv"><tbody>${rows.map(c => `
          <tr>
            <td class="k">${DT.esc(c.name)} ${c.running ? `<span class="badge ok">running</span>` : `<span class="badge warn">${DT.esc(c.state || "stopped")}</span>`}</td>
            <td class="v"><code>${DT.esc(c.image)}</code>${c.ports ? ` <span class="hint">· ${DT.esc(c.ports)}</span>` : ""}<div class="hint">${DT.esc(c.status)}</div></td>
            <td class="cp" style="white-space:nowrap">
              ${c.running
                ? `<button class="mini" type="button" data-dkact="stop" data-dkname="${DT.esc(c.name)}">Stop</button>
                   <button class="mini" type="button" data-dkact="restart" data-dkname="${DT.esc(c.name)}">Restart</button>`
                : `<button class="mini" type="button" data-dkact="start" data-dkname="${DT.esc(c.name)}">Start</button>`}
              <button class="mini" type="button" data-dkact="logs" data-dkname="${DT.esc(c.name)}">Logs</button>
              <button class="mini" type="button" data-dkact="remove" data-dkname="${DT.esc(c.name)}">Remove</button>
            </td>
          </tr>
        `).join("")}</tbody></table>`;
      }

      function refreshStatus() {
        if (!vscodeApi) {
          $("#dk-prereqs").innerHTML = `<span class="badge info">Browser mode · Copy commands or run inside VS Code extension</span>`;
          $("#dk-containers").innerHTML = `<span class="hint">Container management requires the VS Code extension host.</span>`;
          return;
        }
        vscodeApi.postMessage({ command: "services:dockerContainers", all: true });
      }

      $("#dk-refresh").onclick = refreshStatus;
      $("#dk-clrlog").onclick = () => { logEl.textContent = ""; };
      $("#dk-filter").addEventListener("input", renderContainers);
      $("#dk-all").addEventListener("change", renderContainers);

      $("#dk-containers").addEventListener("click", e => {
        const btn = e.target.closest("[data-dkact]");
        if (!btn || !vscodeApi || busy) return;
        const action = btn.dataset.dkact;
        const name = btn.dataset.dkname;
        if (action === "remove" && !confirm(`Remove container "${name}"?`)) return;
        setBusy(true);
        logEl.textContent = "";
        DT.status(stEl, action === "remove" ? "warn" : "ok", `Running docker ${action} on "${name}"…`);
        vscodeApi.postMessage({ command: "services:dockerAction", action, name });
      });

      $("#dk-port-copy").onclick = e => DT.copy(lib.buildPortainerDockerCmd(portainerParams()), e.currentTarget);
      $("#dk-port-start").onclick = () => {
        if (!vscodeApi) return DT.status(stEl, "warn", "Browser mode: " + lib.buildPortainerDockerCmd(portainerParams()));
        if (busy) return;
        setBusy(true);
        logEl.textContent = "";
        DT.status(stEl, "ok", "Starting Portainer container…");
        vscodeApi.postMessage({ command: "services:portainerAction", action: "start", ...portainerParams() });
      };
      $("#dk-port-stop").onclick = () => {
        if (!vscodeApi || busy) return;
        setBusy(true);
        DT.status(stEl, "ok", "Stopping Portainer container…");
        vscodeApi.postMessage({ command: "services:portainerAction", action: "stop", ...portainerParams() });
      };
      $("#dk-port-rm").onclick = () => {
        if (!vscodeApi || busy) return;
        if (!confirm(`Remove Portainer container "${portainerParams().name}"?`)) return;
        setBusy(true);
        DT.status(stEl, "warn", "Removing Portainer container…");
        vscodeApi.postMessage({ command: "services:portainerAction", action: "remove", ...portainerParams() });
      };
      $("#dk-port-logs").onclick = () => {
        if (!vscodeApi || busy) return;
        setBusy(true);
        logEl.textContent = "";
        DT.status(stEl, "ok", "Fetching Portainer logs…");
        vscodeApi.postMessage({ command: "services:portainerAction", action: "logs", ...portainerParams() });
      };

      function onMessage(event) {
        const msg = event.data;
        if (!msg || typeof msg !== "object") return;

        if (msg.command === "services:dockerResult") {
          const s = msg.status || {};
          $("#dk-prereqs").innerHTML = [
            s.docker?.running ? `<span class="badge ok">docker ✓ ${DT.esc(s.docker.version || "")}</span>` : `<span class="badge err">docker not running</span>`,
          ].join("");

          const p = s.portainer || {};
          $("#dk-port-badge").innerHTML = p.running
            ? `<span class="badge ok">running</span>`
            : p.exists ? `<span class="badge warn">stopped</span>` : `<span class="badge info">not created</span>`;

          const res = msg.containers || {};
          if (!res.ok) {
            lastContainers = [];
            $("#dk-containers").innerHTML = `<span class="hint">${DT.esc(res.error || "Unable to list containers.")}</span>`;
          } else {
            lastContainers = res.containers || [];
            renderContainers();
          }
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
      refreshStatus();

      return () => {
        window.removeEventListener("message", onMessage);
      };
    },
  });
})();
