/* UCI Go Struct & Test Codegen UI. Uses lib.xsdToGo / lib.xsdToGoTest in xsd-go.js. */
(function () {
  const lib = DT.lib, esc = DT.esc;

  const PRESETS = [
    { id: "c2", label: "Core C2 Kit", desc: "SystemStatus, PositionReport, Entity", items: ["SystemStatus", "PositionReport", "Entity"] },
    { id: "tasking", label: "Tasking Lifecycle", desc: "Task, TaskCommand, TaskCommandStatus, TaskStatus", items: ["Task", "TaskCommand", "TaskCommandStatus", "TaskStatus"] },
    { id: "mission", label: "Mission Planning", desc: "MissionPlan, MissionPlanCommand, MissionPlanStatus, RoutePlan", items: ["MissionPlan", "MissionPlanCommand", "MissionPlanStatus", "RoutePlan"] },
    { id: "capability", label: "Capabilities", desc: "CapabilityStatus, CapabilityCommand, CapabilityAssessment", items: ["CapabilityStatus", "CapabilityCommand", "CapabilityAssessment"] },
  ];

  DT.register({
    id: "ucigo",
    name: "UCI Go Codegen",
    group: "UCI",
    desc: "Generate idiomatic, compile-ready Go structs, typed enums, XML/JSON tags, Validate() methods, and round-trip *_test.go files directly from your UCI XSD schema.",
    keywords: "uci go golang struct codegen xsd xml json enum validator test generator schema",
    render(root) {
      const $ = s => root.querySelector(s);
      const selected = new Set(["SystemStatus", "PositionReport"]);
      let activeTab = "code";
      let lastCode = "";
      let lastTest = "";
      let searchIdx = null;

      root.innerHTML = `
        <div class="panel">
          ${lib.schemaPanelHtml("UCI Go structs")}
        </div>

        <div class="panel">
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;margin-bottom:10px">
            <span class="lbl">Quick Bundles</span>
            <div class="chip-row" id="go-presets">
              ${PRESETS.map(p => `<button class="chip" type="button" data-preset="${p.id}" title="${esc(p.desc)}">${esc(p.label)}</button>`).join("")}
            </div>
          </div>

          <div class="xg" style="grid-template-columns:minmax(260px,360px) minmax(0,1fr)">
            <div class="left">
              <label class="l" for="go-q">Add UCI Messages or Types</label>
              <input type="search" id="go-q" class="mono" placeholder="Search SystemStatus, Entity, TaskCommand…" autocomplete="off">
              <div class="opts" style="margin:2px 0">
                <label><input type="radio" name="go-kind" value="element" checked> Messages</label>
                <label><input type="radio" name="go-kind" value="type"> Types</label>
                <label><input type="radio" name="go-kind" value="all"> All</label>
              </div>
              <div class="reslist" id="go-list" style="max-height:38vh"></div>
              <div style="margin-top:6px">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">
                  <span class="lbl">Selected (<span id="go-sel-n">0</span>)</span>
                  <button class="mini" id="go-sel-clr" type="button">Clear</button>
                </div>
                <div class="chip-row" id="go-selected"></div>
              </div>
            </div>

            <div class="col" style="gap:10px">
              <div class="panel" style="margin:0;padding:12px 14px">
                <div class="lbl" style="margin-bottom:8px">Generator Options</div>
                <div class="three">
                  <div class="col">
                    <label class="l" for="go-pkg">Package Name</label>
                    <input type="text" id="go-pkg" class="mono" value="uci">
                  </div>
                  <div class="col">
                    <label class="l" for="go-dt">DateTime Type</label>
                    <select id="go-dt" class="mono">
                      <option value="string" selected>string (exact XSD ISO 8601)</option>
                      <option value="time.Time">time.Time</option>
                    </select>
                  </div>
                  <div class="col">
                    <label class="l" for="go-bin">Binary Type</label>
                    <select id="go-bin" class="mono">
                      <option value="string" selected>string</option>
                      <option value="[]byte">[]byte</option>
                    </select>
                  </div>
                </div>
                <div class="opts" style="margin:8px 0 0">
                  <label><input type="checkbox" id="go-deps" checked> Include transitive dependencies</label>
                  <label><input type="checkbox" id="go-embed" checked> Embed base structs</label>
                  <label><input type="checkbox" id="go-ptrs" checked> Pointers for optional fields</label>
                  <label><input type="checkbox" id="go-xml" checked> XML tags</label>
                  <label><input type="checkbox" id="go-json" checked> JSON tags</label>
                  <label><input type="checkbox" id="go-enums" checked> Typed enums + IsValid()</label>
                  <label><input type="checkbox" id="go-helpers" checked> Validate() &amp; XML helpers</label>
                  <label><input type="checkbox" id="go-docs" checked> XSD doc comments</label>
                </div>
              </div>

              <div class="tabs" id="go-tabs" style="margin:0">
                <button class="tab on" type="button" data-gtab="code">uci_types.go</button>
                <button class="tab" type="button" data-gtab="test">uci_types_test.go</button>
                <div style="margin-left:auto;display:flex;gap:6px;align-items:center;padding-bottom:4px">
                  <button class="btn primary" id="go-gen" type="button">Generate</button>
                  <button class="btn" id="go-copy" type="button">Copy</button>
                  <button class="btn" id="go-dl" type="button">Save .go</button>
                </div>
              </div>

              <div class="status" id="go-st" style="margin:0"></div>
              <textarea id="go-out" readonly spellcheck="false" style="min-height:460px"></textarea>
            </div>
          </div>
        </div>
      `;

      DT.wire(root);

      function getOpts() {
        return {
          packageName: ($("#go-pkg").value || "uci").trim(),
          dateTimeType: $("#go-dt").value,
          binaryType: $("#go-bin").value,
          includeDeps: $("#go-deps").checked,
          embedBase: $("#go-embed").checked,
          optionalPointers: $("#go-ptrs").checked,
          xmlTags: $("#go-xml").checked,
          jsonTags: $("#go-json").checked,
          includeEnums: $("#go-enums").checked,
          includeHelpers: $("#go-helpers").checked,
          includeDocs: $("#go-docs").checked,
        };
      }

      function renderSelected() {
        const arr = [...selected];
        $("#go-sel-n").textContent = String(arr.length);
        $("#go-selected").innerHTML = arr.length
          ? arr.map(n => `<button class="chip" type="button" data-rm="${esc(n)}" title="Remove ${esc(n)}">${esc(n)} ×</button>`).join("")
          : `<span class="hint">Click messages or types above to select.</span>`;
      }

      function renderList() {
        const m = lib.sharedSchema.model;
        if (!m) {
          $("#go-list").innerHTML = `<div class="hint" style="padding:12px">Load your UCI XSD schema above to browse messages and types.</div>`;
          return;
        }
        if (!searchIdx) searchIdx = lib.xsdIndex(m);
        const q = ($("#go-q").value || "").trim();
        const kVal = root.querySelector('input[name="go-kind"]:checked')?.value || "element";
        const kinds = kVal === "all" ? new Set(["element", "type"]) : new Set([kVal]);
        const { results } = lib.xsdSearch(searchIdx, q, { kinds, limit: 150 });
        $("#go-list").innerHTML = results.map(e => {
          const on = selected.has(e.name) ? " on" : "";
          const badge = e.kind === "element" ? `<span class="kb k-message">msg</span>` : `<span class="kb k-${e.cat || "complex"}">${e.cat || "type"}</span>`;
          return `<div class="res${on}" data-toggle="${esc(e.name)}">${badge}<b>${esc(e.name)}</b><span class="sub">${esc(e.type || "")}</span></div>`;
        }).join("") || `<div class="hint" style="padding:10px">No matches.</div>`;
      }

      function generate() {
        const m = lib.sharedSchema.model;
        if (!m) {
          $("#go-out").value = "";
          DT.status($("#go-st"), "warn", "Load a UCI XSD schema to generate Go structs.");
          return;
        }
        // Keep only targets present in this schema (or fall back to first message)
        const validTargets = [...selected].filter(n => m.elements.has(n) || m.types.has(n));
        if (!validTargets.length) {
          $("#go-out").value = "";
          DT.status($("#go-st"), "warn", "Select at least one message or type from the loaded schema.");
          return;
        }
        try {
          const t0 = performance.now();
          const opts = getOpts();
          const res = lib.xsdToGo(m, validTargets, opts);
          lastCode = res.code;
          lastTest = lib.xsdToGoTest(m, validTargets, opts);
          $("#go-out").value = activeTab === "code" ? lastCode : lastTest;
          const ms = Math.round(performance.now() - t0);
          DT.status(
            $("#go-st"),
            "ok",
            `Generated ${res.stats.structs} struct${res.stats.structs === 1 ? "" : "s"}, ${res.stats.enums} enum${res.stats.enums === 1 ? "" : "s"} (${res.stats.lines.toLocaleString()} lines) in ${ms} ms.`
          );
        } catch (err) {
          $("#go-out").value = "";
          DT.status($("#go-st"), "err", err.message);
        }
      }

      // Check if another tool passed a target via DT.pendingGoTarget
      if (lib.pendingGoTarget) {
        selected.clear();
        selected.add(lib.pendingGoTarget);
        lib.pendingGoTarget = null;
      }

      const sp = lib.schemaPanel(root, m => {
        searchIdx = m ? lib.xsdIndex(m) : null;
        if (m) {
          // Prune defaults that aren't in this schema; keep first message if empty
          const kept = [...selected].filter(n => m.elements.has(n) || m.types.has(n));
          if (!kept.length && m.elements.size) {
            const first = [...m.elements.keys()][0];
            selected.clear();
            selected.add(first);
          }
        }
        renderSelected();
        renderList();
        generate();
      });

      $("#go-q").addEventListener("input", DT.debounce(renderList, 100));
      root.querySelectorAll('input[name="go-kind"]').forEach(r => r.addEventListener("change", renderList));
      $("#go-list").addEventListener("click", e => {
        const row = e.target.closest("[data-toggle]");
        if (!row) return;
        const n = row.dataset.toggle;
        if (selected.has(n)) selected.delete(n);
        else selected.add(n);
        renderSelected();
        renderList();
        generate();
      });
      $("#go-selected").addEventListener("click", e => {
        const btn = e.target.closest("[data-rm]");
        if (!btn) return;
        selected.delete(btn.dataset.rm);
        renderSelected();
        renderList();
        generate();
      });
      $("#go-sel-clr").onclick = () => { selected.clear(); renderSelected(); renderList(); generate(); };

      $("#go-presets").addEventListener("click", e => {
        const b = e.target.closest("[data-preset]");
        if (!b) return;
        const p = PRESETS.find(x => x.id === b.dataset.preset);
        if (!p) return;
        const m = lib.sharedSchema.model;
        selected.clear();
        p.items.forEach(item => {
          if (!m || m.elements.has(item) || m.types.has(item)) selected.add(item);
        });
        renderSelected();
        renderList();
        generate();
      });

      root.querySelectorAll("#go-pkg, #go-dt, #go-bin, #go-deps, #go-embed, #go-ptrs, #go-xml, #go-json, #go-enums, #go-helpers, #go-docs")
        .forEach(el => el.addEventListener("change", generate));

      $("#go-tabs").addEventListener("click", e => {
        const t = e.target.closest("[data-gtab]");
        if (!t) return;
        activeTab = t.dataset.gtab;
        root.querySelectorAll("#go-tabs .tab").forEach(x => x.classList.toggle("on", x === t));
        $("#go-out").value = activeTab === "code" ? lastCode : lastTest;
      });

      $("#go-gen").onclick = generate;
      $("#go-copy").onclick = e => DT.copy($("#go-out").value, e.target);
      $("#go-dl").onclick = () => {
        const pkg = ($("#go-pkg").value || "uci").trim() || "uci";
        const fname = activeTab === "code" ? `${pkg}_types.go` : `${pkg}_types_test.go`;
        DT.download(fname, $("#go-out").value, "text/plain");
      };

      renderSelected();
      sp.start();
    },
  });
})();
