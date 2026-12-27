(() => {
  const lib = DT.lib;

  const CLAUSE_KEYWORDS = [
    "SELECT", "FROM", "WHERE", "LEFT JOIN", "RIGHT JOIN", "INNER JOIN", "FULL JOIN", "CROSS JOIN", "JOIN",
    "ON", "GROUP BY", "ORDER BY", "HAVING", "LIMIT", "OFFSET", "UNION ALL", "UNION",
    "INSERT INTO", "VALUES", "UPDATE", "SET", "DELETE FROM", "RETURNING", "WITH",
  ];
  const UPPER_KEYWORDS = new Set([
    ...CLAUSE_KEYWORDS.flatMap(k => k.split(" ")),
    "AND", "OR", "NOT", "IN", "IS", "NULL", "AS", "DISTINCT", "CASE", "WHEN", "THEN", "ELSE", "END",
    "ASC", "DESC", "EXISTS", "BETWEEN", "LIKE", "ILIKE", "COUNT", "SUM", "AVG", "MIN", "MAX",
  ]);

  function tokenizeSql(sql) {
    const tokens = [];
    let i = 0;
    while (i < sql.length) {
      if (/\s/.test(sql[i])) {
        while (i < sql.length && /\s/.test(sql[i])) i++;
        tokens.push({ type: "ws", text: " " });
      } else if (sql[i] === "-" && sql[i + 1] === "-") {
        const end = sql.indexOf("\n", i);
        const text = end < 0 ? sql.slice(i) : sql.slice(i, end);
        tokens.push({ type: "comment", text });
        i += text.length;
      } else if (sql[i] === "'" || sql[i] === '"') {
        const q = sql[i];
        let j = i + 1;
        while (j < sql.length) {
          if (sql[j] === q && sql[j + 1] === q) { j += 2; continue; }
          if (sql[j] === q) { j++; break; }
          j++;
        }
        tokens.push({ type: "str", text: sql.slice(i, j) });
        i = j;
      } else if (/[(),;]/.test(sql[i])) {
        tokens.push({ type: "punct", text: sql[i] });
        i++;
      } else if (/[A-Za-z_][A-Za-z0-9_$]*/.test(sql[i])) {
        const m = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(sql.slice(i));
        tokens.push({ type: "word", text: m[0] });
        i += m[0].length;
      } else {
        const m = /^[^\s(),;'"]+/.exec(sql.slice(i));
        tokens.push({ type: "other", text: m[0] });
        i += m[0].length;
      }
    }
    return tokens;
  }

  /**
   * Format a SQL query with clean clause line breaks and optional keyword uppercasing.
   */
  lib.formatSql = function (sql, { uppercase = true } = {}) {
    const tokens = tokenizeSql(String(sql || "").trim());
    const out = [];
    let depth = 0;

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.type === "ws") {
        if (out.length && !out[out.length - 1].endsWith("\n") && !out[out.length - 1].endsWith(" ")) {
          out.push(" ");
        }
        continue;
      }
      if (tok.type === "punct" && tok.text === "(") {
        depth++;
        out.push("(");
        continue;
      }
      if (tok.type === "punct" && tok.text === ")") {
        depth = Math.max(0, depth - 1);
        out.push(")");
        continue;
      }
      if (tok.type === "punct" && tok.text === ";") {
        out.push(";\n");
        continue;
      }

      if (tok.type === "word") {
        const up = tok.text.toUpperCase();
        const nextNonWs = tokens.slice(i + 1).find(t => t.type !== "ws");
        const twoWord = nextNonWs && nextNonWs.type === "word" ? `${up} ${nextNonWs.text.toUpperCase()}` : "";

        if (depth === 0 && twoWord && CLAUSE_KEYWORDS.includes(twoWord)) {
          if (out.length && !out[out.length - 1].endsWith("\n")) out.push("\n");
          out.push(uppercase ? twoWord : `${tok.text} ${nextNonWs.text}`);
          // Skip whitespace and the second word
          while (i + 1 < tokens.length && tokens[i + 1].type === "ws") i++;
          i++;
          continue;
        }
        if (depth === 0 && CLAUSE_KEYWORDS.includes(up)) {
          if (out.length && !out[out.length - 1].endsWith("\n")) out.push("\n");
          out.push(uppercase ? up : tok.text);
          continue;
        }
        if (depth === 0 && (up === "AND" || up === "OR")) {
          out.push(`\n  ${uppercase ? up : tok.text}`);
          continue;
        }
        out.push(uppercase && UPPER_KEYWORDS.has(up) ? up : tok.text);
        continue;
      }

      out.push(tok.text);
    }

    return out.join("").replace(/ +\n/g, "\n").trim();
  };

  function sqlLiteral(val) {
    if (val === null || val === undefined) return "NULL";
    if (typeof val === "number") return Number.isFinite(val) ? String(val) : "NULL";
    if (typeof val === "boolean") return val ? "TRUE" : "FALSE";
    if (typeof val === "object") return `'${JSON.stringify(val).replace(/'/g, "''")}'`;
    return `'${String(val).replace(/'/g, "''")}'`;
  }

  /**
   * Interpolate `$1` / `?` / `:name` parameters into SQL safely as literals for debugging.
   */
  lib.bindSqlParams = function (sql, params) {
    if (!params) return sql;
    if (Array.isArray(params)) {
      let qIdx = 0;
      return String(sql)
        .replace(/\$(\d+)\b/g, (m, n) => {
          const idx = Number(n) - 1;
          return idx >= 0 && idx < params.length ? sqlLiteral(params[idx]) : m;
        })
        .replace(/\?/g, () => (qIdx < params.length ? sqlLiteral(params[qIdx++]) : "?"));
    }
    if (typeof params === "object") {
      return String(sql).replace(/:([A-Za-z_][A-Za-z0-9_]*)\b/g, (m, key) =>
        Object.prototype.hasOwnProperty.call(params, key) ? sqlLiteral(params[key]) : m
      );
    }
    return sql;
  };

  DT.register({
    id: "sqlfmt",
    name: "SQL Formatter & Param Binder",
    group: "Translate",
    blurb: "Format SQL queries and bind $1, ?, or :named parameters for debugging.",
    render(root) {
      root.innerHTML = `
        <div class="opts" style="margin-bottom:8px">
          <button class="btn primary" id="sq-fmt" type="button">Format &amp; Bind</button>
          <label><input type="checkbox" id="sq-up" checked> Uppercase keywords</label>
          <button class="btn" id="sq-copy" type="button">Copy Output</button>
        </div>
        <div class="status" id="sq-st"></div>
        <div class="two">
          <div class="col">
            <label class="l">SQL Query</label>
            <textarea id="sq-in" class="mono" rows="10" spellcheck="false">select id, service_name, status from deployments where env = $1 and replicas >= $2 order by updated_at desc limit 20;</textarea>
            <label class="l" style="margin-top:8px">Parameters (optional JSON array or object)</label>
            <textarea id="sq-par" class="mono" rows="4" spellcheck="false">["production", 3]</textarea>
          </div>
          <div class="col">
            <label class="l">Formatted SQL</label>
            <pre id="sq-out" class="out" style="min-height:260px"></pre>
          </div>
        </div>
      `;
      const $ = s => root.querySelector(s);

      function run() {
        let params = null;
        const rawPar = $("#sq-par").value.trim();
        if (rawPar) {
          try { params = JSON.parse(rawPar); }
          catch (e) { DT.status($("#sq-st"), "err", "Invalid JSON parameters: " + e.message); return; }
        }
        const formatted = lib.formatSql($("#sq-in").value, { uppercase: $("#sq-up").checked });
        $("#sq-out").textContent = params ? lib.bindSqlParams(formatted, params) : formatted;
        DT.status($("#sq-st"), "ok", params ? "Formatted and bound parameters." : "Formatted SQL.");
      }

      $("#sq-fmt").onclick = run;
      $("#sq-up").onchange = run;
      $("#sq-in").addEventListener("input", DT.debounce(run, 120));
      $("#sq-par").addEventListener("input", DT.debounce(run, 120));
      $("#sq-copy").onclick = e => DT.copy($("#sq-out").textContent, e.target);
      run();
    },
  });
})();
