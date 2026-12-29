(() => {
  const lib = DT.lib;

  function parseLiteral(raw) {
    const t = raw.trim();
    if ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"'))) return t.slice(1, -1);
    if (t === "true") return true;
    if (t === "false") return false;
    if (t === "null") return null;
    const n = Number(t);
    return Number.isNaN(n) ? t : n;
  }

  function evalFilter(item, expr) {
    const clauses = expr.split(/\s*\|\|\s*/);
    return clauses.some(orPart => {
      const andParts = orPart.split(/\s*&&\s*/);
      return andParts.every(cond => {
        const cmp = /^@\.([A-Za-z0-9_.-]+)\s*(==|!=|<=|>=|<|>)\s*(.+)$/.exec(cond.trim());
        if (cmp) {
          const [, propPath, op, rhsRaw] = cmp;
          let lhs = item;
          for (const k of propPath.split(".")) {
            if (lhs && typeof lhs === "object") lhs = lhs[k]; // nosemgrep: javascript.lang.security.audit.prototype-pollution.prototype-pollution-loop.prototype-pollution-loop - read-only lookup; nothing is assigned
            else { lhs = undefined; break; }
          }
          const rhs = parseLiteral(rhsRaw);
          if (op === "==") return lhs === rhs;
          if (op === "!=") return lhs !== rhs;
          if (op === "<") return lhs < rhs;
          if (op === "<=") return lhs <= rhs;
          if (op === ">") return lhs > rhs;
          if (op === ">=") return lhs >= rhs;
        }
        const exists = /^@\.([A-Za-z0-9_.-]+)$/.exec(cond.trim());
        if (exists) {
          let cur = item;
          for (const k of exists[1].split(".")) {
            if (cur && typeof cur === "object" && Object.prototype.hasOwnProperty.call(cur, k)) cur = cur[k]; // nosemgrep: javascript.lang.security.audit.prototype-pollution.prototype-pollution-loop.prototype-pollution-loop - read-only lookup; nothing is assigned
            else return false;
          }
          return cur !== undefined && cur !== null;
        }
        return false;
      });
    });
  }

  function tokenizePath(expr) {
    const s = String(expr || "").trim();
    if (!s.startsWith("$")) throw new Error("JSONPath must start with '$'");
    const tokens = [];
    let i = 1;
    while (i < s.length) {
      if (s[i] === "." && s[i + 1] === ".") {
        i += 2;
        const m = /^([A-Za-z0-9_$-]+|\*)/.exec(s.slice(i));
        if (!m) throw new Error(`Expected property name after '..' at index ${i}`);
        tokens.push({ type: "recurse", key: m[1] });
        i += m[1].length;
      } else if (s[i] === ".") {
        i++;
        const m = /^([A-Za-z0-9_$-]+|\*)/.exec(s.slice(i));
        if (!m) throw new Error(`Expected property name after '.' at index ${i}`);
        tokens.push({ type: m[1] === "*" ? "wildcard" : "prop", key: m[1] });
        i += m[1].length;
      } else if (s[i] === "[") {
        const close = s.indexOf("]", i);
        if (close < 0) throw new Error("Unclosed '[' in JSONPath");
        const inner = s.slice(i + 1, close).trim();
        if (inner === "*") {
          tokens.push({ type: "wildcard" });
        } else if (inner.startsWith("?(") && inner.endsWith(")")) {
          tokens.push({ type: "filter", expr: inner.slice(2, -1) });
        } else if (/^-?\d*:-?\d*$/.test(inner)) {
          const [a, b] = inner.split(":");
          tokens.push({ type: "slice", start: a === "" ? null : Number(a), end: b === "" ? null : Number(b) });
        } else if (/^-?\d+$/.test(inner)) {
          tokens.push({ type: "index", index: Number(inner) });
        } else if ((inner.startsWith("'") && inner.endsWith("'")) || (inner.startsWith('"') && inner.endsWith('"'))) {
          tokens.push({ type: "prop", key: inner.slice(1, -1) });
        } else {
          throw new Error(`Unsupported bracket expression: [${inner}]`);
        }
        i = close + 1;
      } else {
        throw new Error(`Unexpected character '${s[i]}' at index ${i}`);
      }
    }
    return tokens;
  }

  /**
   * Evaluate a JSONPath expression against parsed JSON data.
   */
  lib.evalJsonPath = function (data, expr) {
    const tokens = tokenizePath(expr);
    let current = [{ path: "$", value: data }];

    for (const tok of tokens) {
      const next = [];
      for (const node of current) {
        const v = node.value;
        if (tok.type === "prop") {
          if (v && typeof v === "object" && !Array.isArray(v) && Object.prototype.hasOwnProperty.call(v, tok.key)) {
            next.push({ path: `${node.path}.${tok.key}`, value: v[tok.key] });
          }
        } else if (tok.type === "index") {
          if (Array.isArray(v)) {
            const idx = tok.index < 0 ? v.length + tok.index : tok.index;
            if (idx >= 0 && idx < v.length) next.push({ path: `${node.path}[${idx}]`, value: v[idx] });
          }
        } else if (tok.type === "slice") {
          if (Array.isArray(v)) {
            const start = tok.start === null ? 0 : (tok.start < 0 ? Math.max(0, v.length + tok.start) : tok.start);
            const end = tok.end === null ? v.length : (tok.end < 0 ? Math.max(0, v.length + tok.end) : tok.end);
            for (let i = start; i < Math.min(end, v.length); i++) {
              next.push({ path: `${node.path}[${i}]`, value: v[i] });
            }
          }
        } else if (tok.type === "wildcard") {
          if (Array.isArray(v)) {
            v.forEach((item, idx) => next.push({ path: `${node.path}[${idx}]`, value: item }));
          } else if (v && typeof v === "object") {
            for (const [k, val] of Object.entries(v)) next.push({ path: `${node.path}.${k}`, value: val });
          }
        } else if (tok.type === "filter") {
          if (Array.isArray(v)) {
            v.forEach((item, idx) => {
              if (item && typeof item === "object" && evalFilter(item, tok.expr)) {
                next.push({ path: `${node.path}[${idx}]`, value: item });
              }
            });
          }
        } else if (tok.type === "recurse") {
          const visit = (val, p) => {
            if (Array.isArray(val)) {
              val.forEach((item, idx) => visit(item, `${p}[${idx}]`));
            } else if (val && typeof val === "object") {
              for (const [k, child] of Object.entries(val)) {
                const cp = `${p}.${k}`;
                if (tok.key === "*" || k === tok.key) next.push({ path: cp, value: child });
                visit(child, cp);
              }
            }
          };
          visit(v, node.path);
        }
      }
      current = next;
    }

    return {
      ok: true,
      matches: current,
      values: current.map(m => m.value),
    };
  };

  const SAMPLE_JSON = {
    store: {
      book: [
        { category: "reference", author: "Nigel Rees", title: "Sayings of the Century", price: 8.95 },
        { category: "fiction", author: "Evelyn Waugh", title: "Sword of Honour", price: 12.99 },
        { category: "fiction", author: "Herman Melville", title: "Moby Dick", isbn: "0-553-21311-3", price: 8.99 },
      ],
      bicycle: { color: "red", price: 399 },
    },
  };

  DT.register({
    id: "jsonpath",
    name: "JSONPath Query Playground",
    group: "Format & Validate",
    blurb: "Filter and extract JSON fields interactively with JSONPath expressions.",
    render(root) {
      root.innerHTML = `
        <div class="row" style="gap:8px;margin-bottom:8px">
          <input type="text" id="jp-expr" class="mono" style="flex:1" value="$.store.book[?(@.price < 10)].title" placeholder="$.store.book[*].author">
          <button class="btn primary" id="jp-run" type="button">Run</button>
          <button class="btn" id="jp-copy" type="button">Copy Result</button>
        </div>
        <div class="chip-row" id="jp-chips" style="margin-bottom:8px">
          <span class="chip" data-q="$..author">$..author</span>
          <span class="chip" data-q="$.store.book[*].title">$.store.book[*].title</span>
          <span class="chip" data-q="$.store.book[?(@.price < 10)]">price &lt; 10</span>
          <span class="chip" data-q="$.store.book[?(@.isbn)].title">has isbn</span>
          <span class="chip" data-q="$.store.book[-1]">last book</span>
        </div>
        <div class="status" id="jp-st"></div>
        <div class="two">
          <div class="col">
            <label class="l">JSON Input</label>
            <textarea id="jp-in" class="mono" rows="16" spellcheck="false"></textarea>
          </div>
          <div class="col">
            <label class="l">Matched Values</label>
            <pre id="jp-out" class="out" style="min-height:280px"></pre>
          </div>
        </div>
      `;
      const $ = s => root.querySelector(s);

      function evaluate() {
        let data;
        try { data = JSON.parse($("#jp-in").value); }
        catch (e) { DT.status($("#jp-st"), "err", "Invalid JSON: " + e.message); return; }
        try {
          const res = lib.evalJsonPath(data, $("#jp-expr").value);
          DT.status($("#jp-st"), "ok", `${res.matches.length} match${res.matches.length === 1 ? "" : "es"}`);
          $("#jp-out").textContent = JSON.stringify(res.values, null, 2);
        } catch (e) {
          DT.status($("#jp-st"), "err", e.message);
          $("#jp-out").textContent = "";
        }
      }

      $("#jp-in").value = JSON.stringify(SAMPLE_JSON, null, 2);
      $("#jp-run").onclick = evaluate;
      $("#jp-expr").addEventListener("input", DT.debounce(evaluate, 120));
      $("#jp-in").addEventListener("input", DT.debounce(evaluate, 150));
      $("#jp-chips").onclick = e => {
        const chip = e.target.closest(".chip");
        if (!chip) return;
        $("#jp-expr").value = chip.dataset.q;
        evaluate();
      };
      $("#jp-copy").onclick = e => DT.copy($("#jp-out").textContent, e.target);
      evaluate();
    },
  });
})();
