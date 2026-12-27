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

const MIN_TIMESTAMP_MS = 946684800000;  // 2000-01-01T00:00:00Z
const MAX_TIMESTAMP_MS = 4102444800000; // 2100-01-01T00:00:00Z
const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function formatTimestampDetails(ms, unit, nowMs = Date.now()) {
  if (!Number.isFinite(ms) || ms < MIN_TIMESTAMP_MS || ms > MAX_TIMESTAMP_MS) return null;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  return {
    unit,
    ms,
    iso: d.toISOString(),
    local: d.toLocaleString(),
    relative: formatRelativeDelta(ms - nowMs),
  };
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
  return formatTimestampDetails(ms, isMs ? "milliseconds" : "seconds", nowMs);
}

/**
 * Decode a UUID v7 string and extract its embedded 48-bit Unix millisecond timestamp.
 */
function decodeUuidV7Token(token, nowMs = Date.now()) {
  const m = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.exec(token);
  if (!m) return null;
  const hex = token.replace(/-/g, "").slice(0, 12);
  const ms = parseInt(hex, 16);
  const ts = formatTimestampDetails(ms, "UUID v7", nowMs);
  if (!ts) return null;
  return { ...ts, version: 7, variant: "RFC 4122" };
}

/**
 * Decode a 26-character Crockford Base32 ULID and extract its 48-bit Unix millisecond timestamp.
 */
function decodeUlidToken(token, nowMs = Date.now()) {
  if (!/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/i.test(token)) return null;
  const upper = token.toUpperCase();
  let ms = 0;
  for (let i = 0; i < 10; i++) {
    const idx = CROCKFORD_ALPHABET.indexOf(upper[i]);
    if (idx < 0) return null;
    ms = ms * 32 + idx;
  }
  const ts = formatTimestampDetails(ms, "ULID", nowMs);
  if (!ts) return null;
  return { ...ts, ulid: upper };
}

/**
 * Parse an IPv4 CIDR block (e.g., 10.42.0.0/16) into network, broadcast, usable range, and counts.
 */
function decodeCidrToken(token) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(token);
  if (!m) return null;
  const octets = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  const prefix = Number(m[5]);
  if (octets.some(o => o < 0 || o > 255) || prefix < 0 || prefix > 32) return null;

  const ipInt = (((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0);
  const maskInt = prefix === 0 ? 0 : ((0xffffffff << (32 - prefix)) >>> 0);
  const netInt = (ipInt & maskInt) >>> 0;
  const bcastInt = (netInt | (~maskInt >>> 0)) >>> 0;
  const totalHosts = 2 ** (32 - prefix);

  const intToIp = (n) => `${(n >>> 24) & 255}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`;
  const usableHosts = prefix >= 31 ? totalHosts : Math.max(0, totalHosts - 2);
  const firstUsable = prefix >= 31 ? intToIp(netInt) : intToIp((netInt + 1) >>> 0);
  const lastUsable = prefix >= 31 ? intToIp(bcastInt) : intToIp((bcastInt - 1) >>> 0);

  return {
    cidr: `${intToIp(netInt)}/${prefix}`,
    network: intToIp(netInt),
    broadcast: intToIp(bcastInt),
    netmask: intToIp(maskInt),
    firstUsable,
    lastUsable,
    totalHosts,
    usableHosts,
  };
}

function isPrintableUtf8(str) {
  if (!str) return false;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code === 0xfffd) return false; // UTF-8 replacement character
    if (code < 32 && code !== 9 && code !== 10 && code !== 13) return false;
  }
  return true;
}

/**
 * Decode a Base64 string if it cleanly round-trips to printable UTF-8 text.
 */
function decodeBase64Preview(token) {
  const clean = String(token || "").trim();
  if (clean.length < 8 || clean.length % 4 !== 0) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) return null;
  try {
    const buf = Buffer.from(clean, "base64");
    if (!buf.length) return null;
    const text = buf.toString("utf8");
    if (!isPrintableUtf8(text)) return null;
    return { text, bytes: buf.length };
  } catch (_) {
    return null;
  }
}

/**
 * Decode a hex string (with optional 0x prefix) if it represents printable UTF-8 text.
 */
function decodeHexPreview(token) {
  const clean = String(token || "").replace(/^0x/i, "");
  if (clean.length < 8 || clean.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(clean)) return null;
  try {
    const buf = Buffer.from(clean, "hex");
    if (!buf.length) return null;
    const text = buf.toString("utf8");
    if (!isPrintableUtf8(text)) return null;
    return { text, bytes: buf.length };
  } catch (_) {
    return null;
  }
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

/**
 * Find the first regex match on `lineText` that spans `character` and passes `decodeFn`.
 */
function findTokenMatch(lineText, character, regex, kind, decodeFn) {
  for (const m of lineText.matchAll(regex)) {
    const start = m.index;
    const end = start + m[0].length;
    if (character < start || character > end) continue;
    const decoded = decodeFn(m[0], m);
    if (decoded) {
      return { kind, start, end, value: m[0], decoded };
    }
  }
  return null;
}

function inspectHoverLine(lineText, character, nowMs = Date.now()) {
  if (!lineText || character < 0 || character > lineText.length) return null;

  // Ordered from most specific to most general to avoid false positives.
  const jwtHit = findTokenMatch(
    lineText,
    character,
    /[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g,
    "jwt",
    tok => decodeJwtToken(tok, nowMs)
  );
  if (jwtHit) return jwtHit;

  const uuidHit = findTokenMatch(
    lineText,
    character,
    /\b[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi,
    "uuidv7",
    tok => decodeUuidV7Token(tok, nowMs)
  );
  if (uuidHit) return uuidHit;

  const ulidHit = findTokenMatch(
    lineText,
    character,
    /\b[0-7][0-9A-HJKMNP-TV-Z]{25}\b/gi,
    "ulid",
    tok => decodeUlidToken(tok, nowMs)
  );
  if (ulidHit) return ulidHit;

  const cidrHit = findTokenMatch(
    lineText,
    character,
    /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\/\d{1,2}\b/g,
    "cidr",
    tok => decodeCidrToken(tok)
  );
  if (cidrHit) return cidrHit;

  // Quoted 5-field cron expressions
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

  const tsHit = findTokenMatch(
    lineText,
    character,
    /\b(\d{10}|\d{13})\b/g,
    "timestamp",
    tok => decodeTimestampToken(tok, nowMs)
  );
  if (tsHit) return tsHit;

  const hexHit = findTokenMatch(
    lineText,
    character,
    /\b0x[0-9a-f]{8,}\b/gi,
    "hex",
    tok => decodeHexPreview(tok)
  );
  if (hexHit) return hexHit;

  // Base64 strings (at least 8 chars, padded if needed, inside quotes or standalone)
  const b64Hit = findTokenMatch(
    lineText,
    character,
    /(?<![A-Za-z0-9+/=])[A-Za-z0-9+/]{8,}={0,2}(?![A-Za-z0-9+/=])/g,
    "base64",
    tok => decodeBase64Preview(tok)
  );
  if (b64Hit) return b64Hit;

  return null;
}

function appendTimestampMarkdown(md, title, decoded) {
  md.appendMarkdown(`**Dev Tools · ${title}** _(${decoded.unit})_\n\n`);
  md.appendMarkdown(`- **UTC (ISO 8601):** \`${decoded.iso}\`\n`);
  md.appendMarkdown(`- **Local:** \`${decoded.local}\`\n`);
  md.appendMarkdown(`- **Relative:** ${decoded.relative}\n`);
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
        appendTimestampMarkdown(md, "Unix Timestamp", hit.decoded);
      } else if (hit.kind === "uuidv7") {
        appendTimestampMarkdown(md, "UUID v7", hit.decoded);
      } else if (hit.kind === "ulid") {
        appendTimestampMarkdown(md, "ULID", hit.decoded);
      } else if (hit.kind === "cidr") {
        const c = hit.decoded;
        md.appendMarkdown(`**Dev Tools · CIDR Subnet** (\`${c.cidr}\`)\n\n`);
        md.appendMarkdown(`- **Network:** \`${c.network}\` · **Broadcast:** \`${c.broadcast}\`\n`);
        md.appendMarkdown(`- **Usable Range:** \`${c.firstUsable}\` – \`${c.lastUsable}\`\n`);
        md.appendMarkdown(`- **Netmask:** \`${c.netmask}\` · **Hosts:** ${c.usableHosts.toLocaleString()} usable (${c.totalHosts.toLocaleString()} total)\n`);
      } else if (hit.kind === "cron") {
        md.appendMarkdown(`**Dev Tools · Cron Schedule**\n\n`);
        md.appendMarkdown(`\`${hit.value}\` → **${hit.summary}**\n`);
      } else if (hit.kind === "base64" || hit.kind === "hex") {
        const label = hit.kind === "base64" ? "Base64 Decoded" : "Hex Decoded";
        const preview = hit.decoded.text.length > 200 ? `${hit.decoded.text.slice(0, 200)}…` : hit.decoded.text;
        md.appendMarkdown(`**Dev Tools · ${label}** _(${hit.decoded.bytes} bytes)_\n\n`);
        md.appendCodeblock(preview, "text");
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
  decodeBase64Preview,
  decodeCidrToken,
  decodeHexPreview,
  decodeJwtToken,
  decodeTimestampToken,
  decodeUlidToken,
  decodeUuidV7Token,
  describeCronToken,
  inspectHoverLine,
};
