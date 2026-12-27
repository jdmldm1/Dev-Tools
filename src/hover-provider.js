function decodeBase64UrlJson(part) {
  const norm = part.replace(/-/g, "+").replace(/_/g, "/");
  const pad = norm.length % 4 ? "=".repeat(4 - (norm.length % 4)) : "";
  const text = Buffer.from(norm + pad, "base64").toString("utf8");
  return JSON.parse(text);
}

function formatRelativeDelta(msDiff) {
  const abs = Math.abs(msDiff);
  const future = msDiff > 0;
  const sec = Math.round(abs / 1000);
  let label;
  if (sec < 60) label = `${sec}s`;
  else if (sec < 3600) label = `${Math.round(sec / 60)}m`;
  else if (sec < 86400) label = `${(sec / 3600).toFixed(1).replace(/\.0$/, "")}h`;
  else label = `${(sec / 86400).toFixed(1).replace(/\.0$/, "")}d`;
  return future ? `in ${label}` : `${label} ago`;
}

function decodeJwtToken(token, nowMs = Date.now()) {
  if (!/^[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*$/.test(token)) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const header = decodeBase64UrlJson(parts[0]);
    const payload = decodeBase64UrlJson(parts[1]);
    if (!header || typeof header !== "object" || !payload || typeof payload !== "object") return null;
    if (!header.alg && !header.typ) return null;

    let expiryStatus = "";
    if (typeof payload.exp === "number" && Number.isFinite(payload.exp)) {
      const expMs = payload.exp * 1000;
      const expIso = new Date(expMs).toISOString();
      expiryStatus = expMs > nowMs
        ? `Valid (expires ${formatRelativeDelta(expMs - nowMs)} · ${expIso})`
        : `Expired (${formatRelativeDelta(expMs - nowMs)} · ${expIso})`;
    }
    return { header, payload, expiryStatus };
  } catch (_) {
    return null;
  }
}

function decodeTimestampToken(token, nowMs = Date.now()) {
  if (!/^\d{10}$|^\d{13}$/.test(token)) return null;
  const num = Number(token);
  const isMs = token.length === 13;
  const ms = isMs ? num : num * 1000;
  // Reasonable timestamp range: 2000-01-01 to 2100-01-01
  const MIN_MS = 946684800000;
  const MAX_MS = 4102444800000;
  if (ms < MIN_MS || ms > MAX_MS) return null;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  return {
    unit: isMs ? "milliseconds" : "seconds",
    iso: d.toISOString(),
    local: d.toLocaleString(),
    relative: formatRelativeDelta(ms - nowMs),
  };
}

function describeCronField(val, unit, names) {
  if (val === "*") return `every ${unit}`;
  const stepMatch = /^\*\/(\d+)$/.exec(val);
  if (stepMatch) return `every ${stepMatch[1]} ${unit}s`;
  if (names) {
    const mapped = val.replace(/\b(\d+)\b/g, m => names[Number(m)] || m);
    return `${unit} ${mapped}`;
  }
  return `${unit} ${val}`;
}

function describeCronToken(expr) {
  const clean = String(expr || "").trim();
  const parts = clean.split(/\s+/);
  if (parts.length !== 5) return null;
  const fieldRe = /^(\*|\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*)(\/\d+)?$/;
  if (!parts.every(p => fieldRe.test(p))) return null;
  // Require at least one wildcard/step/range or non-trivial cron pattern so plain numbers aren't matched
  if (!clean.includes("*") && !clean.includes("/") && !clean.includes("-") && !clean.includes(",")) {
    return null;
  }

  const [min, hour, dom, mon, dow] = parts;
  const months = ["", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

  if (clean === "* * * * *") return "Every minute";
  let m;
  if ((m = /^\*\/(\d+) \* \* \* \*$/.exec(clean))) return `Every ${m[1]} minutes`;
  if ((m = /^0 \*\/(\d+) \* \* \*$/.exec(clean))) return `Every ${m[1]} hours at minute 0`;
  if ((m = /^(\d+) (\d+) \* \* \*$/.exec(clean))) {
    return `Daily at ${m[2].padStart(2, "0")}:${m[1].padStart(2, "0")}`;
  }
  if ((m = /^(\d+) (\d+) \* \* ([0-7,-]+)$/.exec(clean))) {
    const dStr = m[3].replace(/\b(\d+)\b/g, tok => days[Number(tok)] || tok);
    return `At ${m[2].padStart(2, "0")}:${m[1].padStart(2, "0")} on ${dStr}`;
  }

  const pieces = [];
  if (min !== "*" || hour !== "*") {
    pieces.push(describeCronField(min, "minute"));
    pieces.push(describeCronField(hour, "hour"));
  } else {
    pieces.push("every minute");
  }
  if (dom !== "*") pieces.push(`on day-of-month ${dom}`);
  if (mon !== "*") pieces.push(`in ${describeCronField(mon, "month", months)}`);
  if (dow !== "*") pieces.push(`on ${describeCronField(dow, "weekday", days)}`);
  return pieces.join(", ");
}

function inspectHoverLine(lineText, character, nowMs = Date.now()) {
  if (!lineText || character < 0 || character > lineText.length) return null;

  // 1. Check JWT token around cursor
  const jwtRe = /[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g;
  for (const m of lineText.matchAll(jwtRe)) {
    const start = m.index;
    const end = start + m[0].length;
    if (character >= start && character <= end) {
      const decoded = decodeJwtToken(m[0], nowMs);
      if (decoded) {
        return { kind: "jwt", start, end, value: m[0], decoded };
      }
    }
  }

  // 2. Check quoted 5-field cron expression around cursor
  const quotedRe = /(["'`])((?:\\.|(?!\1)[^\\\r\n])*)\1/g;
  for (const m of lineText.matchAll(quotedRe)) {
    const start = m.index + 1;
    const end = start + m[2].length;
    if (character >= m.index && character <= m.index + m[0].length && m[2].length >= 9 && m[2].length <= 60) {
      const summary = describeCronToken(m[2]);
      if (summary) {
        return { kind: "cron", start, end, value: m[2].trim(), summary };
      }
    }
  }

  // 3. Check Unix timestamp (10 or 13 digits) around cursor
  const tsRe = /\b(\d{10}|\d{13})\b/g;
  for (const m of lineText.matchAll(tsRe)) {
    const start = m.index;
    const end = start + m[0].length;
    if (character >= start && character <= end) {
      const decoded = decodeTimestampToken(m[0], nowMs);
      if (decoded) {
        return { kind: "timestamp", start, end, value: m[0], decoded };
      }
    }
  }

  return null;
}

function createDevToolsHoverProvider(vscode) {
  return {
    provideHover(document, position) {
      const cfg = vscode.workspace && vscode.workspace.getConfiguration
        ? vscode.workspace.getConfiguration("dev-tools")
        : null;
      if (cfg && cfg.get("enableHoverDecoders", true) === false) {
        return null;
      }

      const line = document.lineAt(position.line).text;
      const hit = inspectHoverLine(line, position.character);
      if (!hit) return null;

      const md = new vscode.MarkdownString();
      md.isTrusted = false;

      if (hit.kind === "jwt") {
        md.appendMarkdown(`**Dev Tools · JWT Decoded**\n\n`);
        if (hit.decoded.expiryStatus) {
          md.appendMarkdown(`Status: \`${hit.decoded.expiryStatus}\`\n\n`);
        }
        md.appendMarkdown(`Header:\n`);
        md.appendCodeblock(JSON.stringify(hit.decoded.header, null, 2), "json");
        md.appendMarkdown(`Payload:\n`);
        md.appendCodeblock(JSON.stringify(hit.decoded.payload, null, 2), "json");
      } else if (hit.kind === "timestamp") {
        md.appendMarkdown(`**Dev Tools · Unix Timestamp** _(${hit.decoded.unit})_\n\n`);
        md.appendMarkdown(`- **UTC (ISO 8601):** \`${hit.decoded.iso}\`\n`);
        md.appendMarkdown(`- **Local:** \`${hit.decoded.local}\`\n`);
        md.appendMarkdown(`- **Relative:** ${hit.decoded.relative}\n`);
      } else if (hit.kind === "cron") {
        md.appendMarkdown(`**Dev Tools · Cron Schedule**\n\n`);
        md.appendMarkdown(`\`${hit.value}\` → **${hit.summary}**\n`);
      }

      const range = new vscode.Range(
        new vscode.Position(position.line, hit.start),
        new vscode.Position(position.line, hit.end)
      );
      return new vscode.Hover(md, range);
    },
  };
}

module.exports = {
  createDevToolsHoverProvider,
  decodeJwtToken,
  decodeTimestampToken,
  describeCronToken,
  inspectHoverLine,
};
