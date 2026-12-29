/* UCI Traffic Simulator: generate schema-valid synthetic UCI mission traffic (XML or OMS JSON),
   stream live into NATS or an LA-CAL, send directly into UCI Traffic Lab, or export as .jsonl / Go test fixtures. */
(function () {
  const lib = DT.lib, esc = DT.esc;
  const TE = new TextEncoder();
  const DEG2RAD = Math.PI / 180;

  const uuid4 = () =>
    (typeof crypto !== "undefined" && crypto.randomUUID)
      ? crypto.randomUUID()
      : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => {
          const r = (Math.random() * 16) | 0;
          return (c === "x" ? r : (r & 3) | 8).toString(16);
        });

  /* Deterministic-looking but valid UUIDs for simulated systems so Bus / Map group them cleanly. */
  function simSystemUuid(idx) {
    const hex = String(idx + 1).padStart(4, "0");
    return `11111111-2222-4333-8444-00000000${hex}`;
  }

  function simEntityUuid(idx) {
    const hex = String(idx + 1).padStart(4, "0");
    return `aaaaaaaa-bbbb-4ccc-8ddd-00000000${hex}`;
  }

  /* Patch first or path-qualified XML leaf elements cleanly without disturbing namespace declarations. */
  lib.uciSimPatchXml = function (xml, patches) {
    let out = String(xml || "");
    for (const [rawKey, rawVal] of Object.entries(patches || {})) {
      if (rawVal === undefined || rawVal === null) continue;
      const val = String(rawVal)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
      const parts = String(rawKey).split("/").filter(Boolean);
      if (parts.length === 1) {
        const tag = parts[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const re = new RegExp(`(<(?:[\\w.-]+:)?${tag}(?:\\s[^>]*)?>)[^<]*(</(?:[\\w.-]+:)?${tag}>)`);
        out = out.replace(re, `$1${val}$2`);
      } else if (parts.length >= 2) {
        const parent = parts[parts.length - 2].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const child = parts[parts.length - 1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const parentRe = new RegExp(`(<(?:[\\w.-]+:)?${parent}(?:\\s[^>]*)?>)([\\s\\S]*?)(</(?:[\\w.-]+:)?${parent}>)`);
        out = out.replace(parentRe, (full, open, inner, close) => {
          const childRe = new RegExp(`(<(?:[\\w.-]+:)?${child}(?:\\s[^>]*)?>)[^<]*(</(?:[\\w.-]+:)?${child}>)`);
          return open + inner.replace(childRe, `$1${val}$2`) + close;
        });
      }
    }
    return out;
  };

  /* Fallback valid UCI 2.6 templates when no schema is loaded yet. */
  const FALLBACK_NS = "https://www.vdl.afrl.af.mil/programs/oam";
  function fallbackMessageXml(msgName) {
    const hdr = `  <SecurityInformation>\n    <Classification>U</Classification>\n    <OwnerProducer>\n      <GovernmentIdentifier>USA</GovernmentIdentifier>\n    </OwnerProducer>\n  </SecurityInformation>\n  <MessageHeader>\n    <SystemID>\n      <UUID>11111111-2222-4333-8444-000000000001</UUID>\n    </SystemID>\n    <Timestamp>2026-01-01T00:00:00Z</Timestamp>\n    <SchemaVersion>002.6.0</SchemaVersion>\n    <Mode>SIMULATION</Mode>\n  </MessageHeader>`;
    if (msgName === "PositionReport") {
      return `<?xml version="1.0" encoding="UTF-8"?>\n<PositionReport xmlns="${FALLBACK_NS}">\n${hdr}\n  <MessageData>\n    <SystemID>\n      <UUID>11111111-2222-4333-8444-000000000001</UUID>\n    </SystemID>\n    <Source>ACTUAL</Source>\n    <CurrentOperatingDomain>AIR</CurrentOperatingDomain>\n    <InertialState>\n      <Position>\n        <Latitude>0.6632</Latitude>\n        <Longitude>-1.8500</Longitude>\n        <Altitude>7500</Altitude>\n        <Timestamp>2026-01-01T00:00:00Z</Timestamp>\n      </Position>\n    </InertialState>\n  </MessageData>\n</PositionReport>`;
    }
    if (msgName === "TaskCommand") {
      return `<?xml version="1.0" encoding="UTF-8"?>\n<TaskCommand xmlns="${FALLBACK_NS}">\n${hdr}\n  <MessageData>\n    <Command>\n      <CommandID>\n        <UUID>22222222-3333-4444-8555-000000000001</UUID>\n      </CommandID>\n      <CommandState>NEW</CommandState>\n      <Allocation>\n        <SystemID>\n          <UUID>11111111-2222-4333-8444-000000000001</UUID>\n        </SystemID>\n      </Allocation>\n      <TaskID>\n        <UUID>33333333-4444-4555-8666-000000000001</UUID>\n      </TaskID>\n    </Command>\n  </MessageData>\n</TaskCommand>`;
    }
    if (msgName === "TaskCommandStatus") {
      return `<?xml version="1.0" encoding="UTF-8"?>\n<TaskCommandStatus xmlns="${FALLBACK_NS}">\n${hdr}\n  <MessageData>\n    <CommandID>\n      <UUID>22222222-3333-4444-8555-000000000001</UUID>\n    </CommandID>\n    <CommandProcessingState>RECEIVED</CommandProcessingState>\n  </MessageData>\n</TaskCommandStatus>`;
    }
    if (msgName === "TaskStatus") {
      return `<?xml version="1.0" encoding="UTF-8"?>\n<TaskStatus xmlns="${FALLBACK_NS}">\n${hdr}\n  <MessageData>\n    <TaskID>\n      <UUID>33333333-4444-4555-8666-000000000001</UUID>\n    </TaskID>\n    <TaskState>ALLOCATED</TaskState>\n  </MessageData>\n</TaskStatus>`;
    }
    if (msgName === "Entity") {
      return `<?xml version="1.0" encoding="UTF-8"?>\n<Entity xmlns="${FALLBACK_NS}">\n${hdr}\n  <MessageData>\n    <EntityID>\n      <UUID>aaaaaaaa-bbbb-4ccc-8ddd-000000000001</UUID>\n    </EntityID>\n    <CreationTimestamp>\n      <DateTime>2026-01-01T00:00:00Z</DateTime>\n    </CreationTimestamp>\n    <Source>\n      <SystemID>\n        <UUID>11111111-2222-4333-8444-000000000001</UUID>\n      </SystemID>\n      <SourceType>SENSOR</SourceType>\n    </Source>\n    <EntityStatus>ACTIVE</EntityStatus>\n    <Kinematics>\n      <Position>\n        <Latitude>0.6650</Latitude>\n        <Longitude>-1.8450</Longitude>\n        <Altitude>3200</Altitude>\n      </Position>\n    </Kinematics>\n  </MessageData>\n</Entity>`;
    }
    return `<?xml version="1.0" encoding="UTF-8"?>\n<SystemStatus xmlns="${FALLBACK_NS}">\n${hdr}\n  <MessageData>\n    <SystemID>\n      <UUID>11111111-2222-4333-8444-000000000001</UUID>\n    </SystemID>\n    <SystemState>OPERATIONAL</SystemState>\n    <Source>ACTUAL</Source>\n  </MessageData>\n</SystemStatus>`;
  }

  function buildBaseXml(model, msgName, cache) {
    if (cache.has(msgName)) return cache.get(msgName);
    let xml;
    if (model && model.elements.has(msgName)) {
      xml = lib.xsdSkeleton(model, msgName, { hints: false, all: false }).xml;
    } else {
      xml = fallbackMessageXml(msgName);
    }
    cache.set(msgName, xml);
    return xml;
  }

  lib.uciSimPresets = [
    {
      id: "isr-patrol",
      name: "Multi-UAS ISR Patrol",
      desc: "Airborne systems flying realistic orbits emitting SystemStatus heartbeats & PositionReport tracks (radians).",
      messages: ["SystemStatus", "PositionReport"],
    },
    {
      id: "task-lifecycle",
      name: "Task Command → Status Lifecycle",
      desc: "Correlated TaskCommand + TaskCommandStatus (RECEIVED → ACCEPTED) + TaskStatus sharing CommandID & TaskID UUIDs.",
      messages: ["TaskCommand", "TaskCommandStatus", "TaskStatus"],
    },
    {
      id: "entity-tracks",
      name: "Entity / Track Detection Stream",
      desc: "Moving sensor-detected Entity tracks updating with kinematic coordinates around an AOI.",
      messages: ["Entity", "SystemStatus"],
    },
    {
      id: "fault-chaos",
      name: "Chaos & Fault Stress Test",
      desc: "Valid patrol traffic interleaved with schema-invalid mutations, stale timestamps, and duplicate IDs.",
      messages: ["SystemStatus", "PositionReport"],
    },
    {
      id: "custom-stream",
      name: "Custom Schema Stream",
      desc: "Generate a stream of any message from your loaded UCI schema with custom field overrides & templates.",
      messages: ["SystemStatus"],
    },
  ];

  function parseOverrides(text) {
    const out = {};
    for (const raw of String(text || "").split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq > 0) out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
    }
    return out;
  }

  /* Generate one simulated record at step index `step` (0-based). Pure & deterministic-friendly. */
  lib.uciSimNextRecord = function (model, cfg, step, state) {
    const preset = cfg.preset || "isr-patrol";
    const entities = Math.max(1, Math.min(25, Number(cfg.entities) || 3));
    const rateHz = Math.max(0.1, Number(cfg.rateHz) || 2);
    const intervalMs = Math.round(1000 / rateHz);
    const baseTime = state.startTime || Date.now();
    const t = baseTime + step * intervalMs;
    const iso = new Date(t).toISOString().replace(/\.\d+Z$/, "Z");
    const schemaVer = (model && lib.schemaVersion && lib.schemaVersion(model)) || "002.6.0";
    const subjectTpl = cfg.subjectTemplate || "uci.{{msg}}.{{sys}}";
    const format = cfg.format === "oms-json" ? "oms-json" : "xml";
    const faultPct = preset === "fault-chaos" ? Math.max(15, Number(cfg.faultPct) || 25) : Math.max(0, Number(cfg.faultPct) || 0);
    const sysIdx = step % entities;
    const sysId = simSystemUuid(sysIdx);

    // Center AOI around Nellis/Nevada test range (37.24° N, -115.81° W) in degrees -> radians
    const centerLat = Number(cfg.centerLat ?? 37.24);
    const centerLon = Number(cfg.centerLon ?? -115.81);
    const angle = (step * 0.18) + (sysIdx * (Math.PI * 2 / entities));
    const radiusDeg = 0.12 + sysIdx * 0.05;
    const latDeg = centerLat + Math.sin(angle) * radiusDeg;
    const lonDeg = centerLon + Math.cos(angle) * radiusDeg * 1.25;
    const latRad = (latDeg * DEG2RAD).toFixed(6);
    const lonRad = (lonDeg * DEG2RAD).toFixed(6);
    const altM = (5500 + sysIdx * 900 + Math.round(Math.sin(angle * 2) * 180)).toFixed(1);

    let msgName = "SystemStatus";
    let patches = {
      "MessageHeader/Timestamp": iso,
      "MessageHeader/SchemaVersion": schemaVer,
      "MessageHeader/Mode": "SIMULATION",
      "SystemID/UUID": sysId,
    };

    if (preset === "isr-patrol" || preset === "fault-chaos") {
      if (step % 4 === 0) {
        msgName = "SystemStatus";
        patches.SystemState = sysIdx === 2 && step % 12 === 0 ? "DEGRADED" : "OPERATIONAL";
      } else {
        msgName = "PositionReport";
        patches.Latitude = latRad;
        patches.Longitude = lonRad;
        patches.Altitude = altM;
        patches["Position/Timestamp"] = iso;
      }
    } else if (preset === "task-lifecycle") {
      const phases = ["COMMAND", "RECEIVED", "ACCEPTED", "TASK_STATUS"];
      const txIdx = Math.floor(step / phases.length);
      const phase = phases[step % phases.length];
      if (!state.txIds) state.txIds = new Map();
      if (!state.txIds.has(txIdx)) {
        state.txIds.set(txIdx, { cmdId: uuid4(), taskId: uuid4(), sysId: simSystemUuid(txIdx % entities) });
      }
      const tx = state.txIds.get(txIdx);
      patches["SystemID/UUID"] = tx.sysId;
      if (phase === "COMMAND") {
        msgName = "TaskCommand";
        patches["CommandID/UUID"] = tx.cmdId;
        patches["TaskID/UUID"] = tx.taskId;
        patches.CommandState = "NEW";
      } else if (phase === "TASK_STATUS") {
        msgName = "TaskStatus";
        patches["TaskID/UUID"] = tx.taskId;
      } else {
        msgName = "TaskCommandStatus";
        patches["CommandID/UUID"] = tx.cmdId;
        patches.CommandProcessingState = phase;
      }
    } else if (preset === "entity-tracks") {
      if (step % 5 === 0) {
        msgName = "SystemStatus";
        patches.SystemState = "OPERATIONAL";
      } else {
        msgName = "Entity";
        const entId = simEntityUuid(sysIdx);
        patches["EntityID/UUID"] = entId;
        patches["CreationTimestamp/DateTime"] = iso;
        patches.Latitude = latRad;
        patches.Longitude = lonRad;
        patches.Altitude = altM;
      }
    } else {
      msgName = (cfg.customMessage || "SystemStatus").trim();
      const custom = parseOverrides(cfg.overrides || "");
      for (const [k, rawV] of Object.entries(custom)) {
        let v = rawV
          .replace(/\{\{\s*lat_rad\s*\}\}/g, latRad)
          .replace(/\{\{\s*lon_rad\s*\}\}/g, lonRad)
          .replace(/\{\{\s*alt_m\s*\}\}/g, altM)
          .replace(/\{\{\s*sys\s*\}\}/g, sysId);
        if (lib.template) {
          try { v = lib.template(v, { counter: step + 1, now: new Date(t), topic: msgName }); } catch (_) {}
        }
        patches[k] = v;
      }
    }

    let xml = buildBaseXml(model, msgName, state.skelCache);
    xml = lib.uciSimPatchXml(xml, patches);

    // Optional fault injection (invalid enum / missing tag / stale clock)
    let injectedFault = "";
    const roll = (state.rng ? state.rng() : Math.random()) * 100;
    if (faultPct > 0 && roll < faultPct) {
      const kind = step % 3;
      if (kind === 0) {
        xml = xml.replace(/<SystemState>[^<]+<\/SystemState>/, "<SystemState>INVALID_STATE_FAULT</SystemState>")
                 .replace(/<CurrentOperatingDomain>[^<]+<\/CurrentOperatingDomain>/, "<CurrentOperatingDomain>BOGUS_DOMAIN</CurrentOperatingDomain>")
                 .replace(/<CommandProcessingState>[^<]+<\/CommandProcessingState>/, "<CommandProcessingState>BROKEN_STATE</CommandProcessingState>");
        injectedFault = "invalid-enum";
      } else if (kind === 1) {
        const staleIso = new Date(t - 45000).toISOString().replace(/\.\d+Z$/, "Z");
        xml = lib.uciSimPatchXml(xml, { "MessageHeader/Timestamp": staleIso });
        injectedFault = "stale-timestamp";
      } else {
        xml = xml.replace(/<Timestamp>[^<]+<\/Timestamp>/, "<Timestamp>not-a-timestamp</Timestamp>");
        injectedFault = "bad-timestamp";
      }
    }

    let payload = xml;
    if (format === "oms-json" && model && lib.owpXmlToJson) {
      try { payload = lib.owpXmlToJson(model, xml); } catch (_) { payload = xml; }
    }

    const topic = subjectTpl
      .replace(/\{\{\s*msg\s*\}\}/g, msgName)
      .replace(/\{\{\s*sys\s*\}\}/g, sysId.slice(-4))
      .replace(/\{\{\s*counter\s*\}\}/g, String(step + 1));

    return {
      t,
      topic,
      text: payload,
      source: "sim",
      msgName,
      injectedFault,
    };
  };

  lib.uciSimGenerateBatch = function (model, cfg = {}) {
    const count = Math.max(1, Math.min(2000, Number(cfg.count) || 40));
    const state = {
      startTime: Number(cfg.startTime) || (Date.now() - count * Math.round(1000 / Math.max(0.1, Number(cfg.rateHz) || 2))),
      skelCache: new Map(),
      rng: cfg.rng || null,
    };
    const records = [];
    for (let i = 0; i < count; i++) {
      records.push(lib.uciSimNextRecord(model, cfg, i, state));
    }
    return records;
  };

  lib.uciSimToGoFixture = function (records, pkgName = "uci") {
    const pkg = String(pkgName || "uci").replace(/[^a-z0-9_]/gi, "").toLowerCase() || "uci";
    const items = records.slice(0, 100).map(r => {
      const safe = String(r.text || "").replace(/`/g, "` + \"`\" + `");
      return `\t{\n\t\tTopic:   ${JSON.stringify(r.topic)},\n\t\tMessage: ${JSON.stringify(r.msgName || "")},\n\t\tPayload: []byte(\`${safe}\`),\n\t},`;
    });
    return [
      `// Code generated by dev-tools UCI Traffic Simulator.`,
      `package ${pkg}`,
      "",
      `type SimulatedUCIMessage struct {`,
      `\tTopic   string`,
      `\tMessage string`,
      `\tPayload []byte`,
      `}`,
      "",
      `var SimulatedUCITraffic = []SimulatedUCIMessage{`,
      ...items,
      `}`,
      "",
    ].join("\n");
  };

  /* ---- UI Registration ---- */
  DT.register({
    id: "ucisim",
    name: "UCI Traffic Simulator",
    group: "UCI",
    desc: "Generate realistic, schema-valid UCI mission traffic (orbits, tasking lifecycles, entity tracks, faults), stream live to NATS or LA-CAL, inspect in Traffic Lab, or export Go test fixtures.",
    keywords: "uci traffic simulator simulate mock generator nats cal orbit patrol task command fault chaos go test fixture",
    render(root) {
      const $ = s => root.querySelector(s);
      let activePreset = "isr-patrol";
      let streaming = false;
      let paused = false;
      let stopFlag = false;
      let liveClient = null;
      let streamTimer = null;
      let streamState = null;
      let sentCount = 0;
      let errCount = 0;
      let lastPreview = "";

      root.innerHTML = `
        <div class="panel">
          ${lib.schemaPanelHtml("simulated UCI traffic")}
        </div>

        <div class="panel">
          <div class="lbl" style="margin-bottom:8px">Mission Scenario Preset</div>
          <div class="chip-row" id="sim-presets" style="margin-bottom:8px">
            ${lib.uciSimPresets.map(p => `<button class="chip" type="button" data-p="${p.id}" style="${p.id === activePreset ? "color:var(--accent);border-color:var(--accent)" : ""}">${esc(p.name)}</button>`).join("")}
          </div>
          <div class="hint" id="sim-pdesc">${esc(lib.uciSimPresets[0].desc)}</div>

          <div class="three" style="margin-top:12px">
            <div class="col">
              <label class="l" for="sim-count">Batch Size (Generate / Export)</label>
              <input type="number" id="sim-count" class="mono" value="40" min="1" max="1000">
            </div>
            <div class="col">
              <label class="l" for="sim-rate">Stream Rate (msg / sec)</label>
              <input type="number" id="sim-rate" class="mono" value="2" min="0.2" max="50" step="0.5">
            </div>
            <div class="col">
              <label class="l" for="sim-ents">Simulated Systems / Entities</label>
              <input type="number" id="sim-ents" class="mono" value="3" min="1" max="20">
            </div>
          </div>

          <div class="three" style="margin-top:10px">
            <div class="col">
              <label class="l" for="sim-fmt">Wire Format</label>
              <select id="sim-fmt" class="mono">
                <option value="xml" selected>UCI XML (NATS)</option>
                <option value="oms-json">OMS JSON (LA-CAL)</option>
              </select>
            </div>
            <div class="col">
              <label class="l" for="sim-subj">Subject / Topic Template</label>
              <input type="text" id="sim-subj" class="mono" value="uci.{{msg}}.sys-{{sys}}">
            </div>
            <div class="col">
              <label class="l" for="sim-fault">Fault Injection Rate (%)</label>
              <input type="number" id="sim-fault" class="mono" value="0" min="0" max="100">
            </div>
          </div>

          <div id="sim-custom-box" hidden style="margin-top:10px">
            <div class="two">
              <div class="col">
                <label class="l" for="sim-msg">Schema Message Name</label>
                <input type="text" id="sim-msg" class="mono" list="sim-msgs" value="SystemStatus" placeholder="SystemStatus, PositionReport, Entity…">
                <datalist id="sim-msgs"></datalist>
              </div>
              <div class="col">
                <label class="l" for="sim-ovr">Field Overrides (Path=Value per line)</label>
                <textarea id="sim-ovr" class="sm mono" placeholder="SystemState={{pick:OPERATIONAL|DEGRADED}}&#10;Latitude={{lat_rad}}&#10;Longitude={{lon_rad}}"></textarea>
              </div>
            </div>
          </div>

          <div class="btns" style="margin-top:14px">
            <button class="btn primary" id="sim-lab" type="button">Generate &amp; Open in Traffic Lab</button>
            <button class="btn" id="sim-prev-btn" type="button">Preview Sample</button>
            <button class="btn" id="sim-dl-jsonl" type="button">Export .jsonl Capture</button>
            <button class="btn" id="sim-dl-go" type="button">Export Go Test Fixture</button>
          </div>
          <div class="status" id="sim-st"></div>
        </div>

        <div class="panel">
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;margin-bottom:8px">
            <span class="lbl">Live Bus Streaming</span>
            <span id="sim-live-badge"><span class="badge info">Idle</span></span>
          </div>
          <div class="two">
            <div class="col">
              <label class="l" for="sim-target">Target Protocol</label>
              <select id="sim-target" class="mono">
                <option value="nats" selected>NATS (nats:// or ws://)</option> // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket - ws:// is for local NATS servers; wss:// is supported
                <option value="cal">LA-CAL (OWP WebSocket)</option>
              </select>
            </div>
            <div class="col">
              <label class="l" for="sim-url">Endpoint URL</label>
              <input type="text" id="sim-url" class="mono" value="nats://127.0.0.1:4222">
            </div>
          </div>
          <div class="btns">
            <button class="btn primary" id="sim-start" type="button">Start Live Stream</button>
            <button class="btn" id="sim-pause" type="button" hidden>Pause</button>
            <button class="btn" id="sim-burst" type="button" hidden>Send Burst (+10)</button>
            <button class="btn danger" id="sim-stop" type="button" hidden>Stop</button>
          </div>
          <div class="status" id="sim-live-st"></div>
        </div>

        <div class="panel">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">
            <span class="lbl">Generated Message Preview</span>
            <button class="mini" id="sim-copy-prev" type="button">Copy</button>
          </div>
          <pre class="out" id="sim-preview" style="max-height:300px">Click "Preview Sample" to inspect a generated message.</pre>
        </div>
      `;

      DT.wire(root);

      function getCfg() {
        return {
          preset: activePreset,
          count: Number($("#sim-count").value) || 40,
          rateHz: Number($("#sim-rate").value) || 2,
          entities: Number($("#sim-ents").value) || 3,
          format: $("#sim-fmt").value,
          subjectTemplate: ($("#sim-subj").value || "uci.{{msg}}.sys-{{sys}}").trim(),
          faultPct: Number($("#sim-fault").value) || 0,
          customMessage: ($("#sim-msg").value || "SystemStatus").trim(),
          overrides: $("#sim-ovr").value || "",
        };
      }

      function updatePreview() {
        try {
          const rec = lib.uciSimNextRecord(lib.sharedSchema.model, getCfg(), 0, {
            startTime: Date.now(),
            skelCache: new Map(),
          });
          lastPreview = rec.text;
          $("#sim-preview").textContent = `# Topic: ${rec.topic}${rec.injectedFault ? `  [FAULT: ${rec.injectedFault}]` : ""}\n${rec.text}`;
          if (lib.sharedSchema.model && rec.text.trimStart().startsWith("<")) {
            const v = lib.xsdValidate(lib.sharedSchema.model, rec.text, { maxErrors: 3 });
            DT.status($("#sim-st"), v.ok ? "ok" : "warn", v.ok
              ? `Schema-valid <${v.root}> preview (${v.elements} elements checked).`
              : `Preview has ${v.errors.length} schema error(s): ${v.errors[0].message}`);
          } else {
            DT.status($("#sim-st"), "ok", `Preview ready (${rec.msgName}).`);
          }
        } catch (err) {
          DT.status($("#sim-st"), "err", err.message);
        }
      }

      const sp = lib.schemaPanel(root, m => {
        if (m) {
          $("#sim-msgs").innerHTML = [...m.elements.keys()].sort().map(n => `<option value="${esc(n)}">`).join("");
        }
        updatePreview();
      });

      $("#sim-presets").addEventListener("click", e => {
        const b = e.target.closest("[data-p]");
        if (!b) return;
        activePreset = b.dataset.p;
        root.querySelectorAll("#sim-presets [data-p]").forEach(x => {
          x.style.color = x === b ? "var(--accent)" : "";
          x.style.borderColor = x === b ? "var(--accent)" : "";
        });
        const p = lib.uciSimPresets.find(x => x.id === activePreset);
        $("#sim-pdesc").textContent = p ? p.desc : "";
        $("#sim-custom-box").hidden = activePreset !== "custom-stream";
        if (activePreset === "fault-chaos" && Number($("#sim-fault").value) === 0) {
          $("#sim-fault").value = "25";
        }
        updatePreview();
      });

      $("#sim-target").onchange = e => {
        const isCal = e.target.value === "cal";
        $("#sim-url").value = isCal ? "ws://127.0.0.1:9100" : "nats://127.0.0.1:4222";
        $("#sim-fmt").value = isCal ? "oms-json" : "xml";
      };

      $("#sim-prev-btn").onclick = updatePreview;
      $("#sim-copy-prev").onclick = e => DT.copy(lastPreview, e.target);

      $("#sim-lab").onclick = () => {
        try {
          const recs = lib.uciSimGenerateBatch(lib.sharedSchema.model, getCfg());
          lib.pendingCapture = recs;
          DT.status($("#sim-st"), "ok", `Generated ${recs.length} messages — opening Traffic Lab…`);
          DT.navigate("#ucilab");
        } catch (err) {
          DT.status($("#sim-st"), "err", err.message);
        }
      };

      $("#sim-dl-jsonl").onclick = () => {
        try {
          const recs = lib.uciSimGenerateBatch(lib.sharedSchema.model, getCfg());
          DT.download(`uci-sim-${activePreset}.jsonl`, lib.capStringify(recs), "application/x-ndjson");
          DT.status($("#sim-st"), "ok", `Exported ${recs.length} simulated messages as .jsonl.`);
        } catch (err) {
          DT.status($("#sim-st"), "err", err.message);
        }
      };

      $("#sim-dl-go").onclick = () => {
        try {
          const recs = lib.uciSimGenerateBatch(lib.sharedSchema.model, getCfg());
          const goCode = lib.uciSimToGoFixture(recs, "uci");
          DT.download(`uci_sim_${activePreset.replace(/-/g, "_")}_test.go`, goCode, "text/plain");
          DT.status($("#sim-st"), "ok", `Exported ${Math.min(recs.length, 100)} simulated messages as Go test fixtures.`);
        } catch (err) {
          DT.status($("#sim-st"), "err", err.message);
        }
      };

      function stopStream(msg = "Stopped.") {
        stopFlag = true;
        streaming = false;
        paused = false;
        if (streamTimer) { clearInterval(streamTimer); streamTimer = null; }
        if (liveClient) { try { liveClient.close(); } catch (_) {} liveClient = null; }
        $("#sim-start").hidden = false;
        $("#sim-pause").hidden = true;
        $("#sim-burst").hidden = true;
        $("#sim-stop").hidden = true;
        $("#sim-live-badge").innerHTML = `<span class="badge info">Idle</span>`;
        DT.status($("#sim-live-st"), "", msg);
      }

      async function sendOne(stepIdx) {
        const cfg = getCfg();
        const rec = lib.uciSimNextRecord(lib.sharedSchema.model, cfg, stepIdx, streamState);
        lastPreview = rec.text;
        try {
          if ($("#sim-target").value === "nats") {
            liveClient.publish(rec.topic, TE.encode(rec.text));
          } else {
            await liveClient.publish(lib.capTopic(rec.topic), rec.text);
          }
          sentCount++;
        } catch (e) {
          errCount++;
          DT.status($("#sim-live-st"), "warn", `Sent ${sentCount}, errors ${errCount} (last: ${e.message})`);
          return;
        }
        $("#sim-live-badge").innerHTML = `<span class="badge ok">Streaming · ${sentCount} sent</span>`;
        if (sentCount <= 5 || sentCount % 5 === 0) {
          $("#sim-preview").textContent = `# Topic: ${rec.topic} (#${sentCount})\n${rec.text}`;
          DT.status($("#sim-live-st"), errCount ? "warn" : "ok", `Streaming ${cfg.rateHz} msg/s · ${sentCount} sent${errCount ? `, ${errCount} failed` : ""}`);
        }
      }

      $("#sim-start").onclick = async () => {
        if (streaming) return;
        const kind = $("#sim-target").value;
        const url = ($("#sim-url").value || "").trim();
        DT.status($("#sim-live-st"), "", `Connecting to ${url}…`);
        try {
          if (kind === "nats") {
            liveClient = new lib.NatsClient();
            await liveClient.connect(url);
          } else {
            const schema = lib.schemaVersion(lib.sharedSchema.model) || "002.6.0";
            liveClient = new lib.OwpClient();
            await liveClient.connect(url, { versions: ["1.0"], schema, serviceId: "UCISimulator" });
          }
        } catch (err) {
          DT.status($("#sim-live-st"), "err", `Connect failed: ${err.message}`);
          return;
        }

        streaming = true;
        paused = false;
        stopFlag = false;
        sentCount = 0;
        errCount = 0;
        let step = 0;
        streamState = { startTime: Date.now(), skelCache: new Map() };
        $("#sim-start").hidden = true;
        $("#sim-pause").hidden = false;
        $("#sim-pause").textContent = "Pause";
        $("#sim-burst").hidden = false;
        $("#sim-stop").hidden = false;
        $("#sim-live-badge").innerHTML = `<span class="badge ok">Connected</span>`;

        const ms = Math.max(20, Math.round(1000 / Math.max(0.2, Number($("#sim-rate").value) || 2)));
        streamTimer = setInterval(() => {
          if (stopFlag || !root.isConnected) { stopStream("Stopped."); return; }
          if (!paused) sendOne(step++);
        }, ms);
        sendOne(step++);

        $("#sim-burst").onclick = () => {
          for (let k = 0; k < 10; k++) sendOne(step++);
        };
      };

      $("#sim-pause").onclick = () => {
        paused = !paused;
        $("#sim-pause").textContent = paused ? "Resume" : "Pause";
        $("#sim-live-badge").innerHTML = paused
          ? `<span class="badge warn">Paused · ${sentCount} sent</span>`
          : `<span class="badge ok">Streaming · ${sentCount} sent</span>`;
      };
      $("#sim-stop").onclick = () => stopStream(`Stopped after ${sentCount} messages.`);

      sp.start();
      return () => stopStream();
    },
  });
})();
