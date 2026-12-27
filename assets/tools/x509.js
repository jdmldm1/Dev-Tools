(() => {
  const lib = DT.lib;

  const OIDS = {
    "2.5.4.3": "CN",
    "2.5.4.6": "C",
    "2.5.4.7": "L",
    "2.5.4.8": "ST",
    "2.5.4.10": "O",
    "2.5.4.11": "OU",
    "1.2.840.113549.1.1.1": "RSA",
    "1.2.840.113549.1.1.5": "sha1WithRSAEncryption",
    "1.2.840.113549.1.1.11": "sha256WithRSAEncryption",
    "1.2.840.113549.1.1.12": "sha384WithRSAEncryption",
    "1.2.840.113549.1.1.13": "sha512WithRSAEncryption",
    "1.2.840.10045.2.1": "EC Public Key",
    "1.2.840.10045.3.1.7": "P-256 (prime256v1)",
    "1.3.132.0.34": "P-384 (secp384r1)",
    "1.2.840.10045.4.3.2": "ecdsa-with-SHA256",
    "1.2.840.10045.4.3.3": "ecdsa-with-SHA384",
    "1.3.101.112": "Ed25519",
    "2.5.29.14": "subjectKeyIdentifier",
    "2.5.29.15": "keyUsage",
    "2.5.29.17": "subjectAltName",
    "2.5.29.19": "basicConstraints",
    "2.5.29.35": "authorityKeyIdentifier",
    "2.5.29.37": "extKeyUsage",
  };

  function decodeOid(bytes) {
    if (!bytes.length) return "";
    const out = [Math.floor(bytes[0] / 40), bytes[0] % 40];
    let val = 0;
    for (let i = 1; i < bytes.length; i++) {
      val = (val << 7) | (bytes[i] & 0x7f);
      if ((bytes[i] & 0x80) === 0) { out.push(val); val = 0; }
    }
    return out.join(".");
  }

  function decodeUtcOrGenTime(bytes, tag) {
    const s = String.fromCharCode(...bytes);
    if (tag === 0x17) {
      const yy = Number(s.slice(0, 2));
      const year = yy >= 50 ? 1900 + yy : 2000 + yy;
      return new Date(Date.UTC(year, Number(s.slice(2, 4)) - 1, Number(s.slice(4, 6)), Number(s.slice(6, 8)), Number(s.slice(8, 10)), Number(s.slice(10, 12) || 0)));
    }
    return new Date(Date.UTC(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8)), Number(s.slice(8, 10)), Number(s.slice(10, 12)), Number(s.slice(12, 14) || 0)));
  }

  /**
   * Minimal ASN.1 DER parser for X.509 certificates.
   */
  lib.parseAsn1 = function (bytes, offset = 0) {
    const tag = bytes[offset];
    const constructed = (tag & 0x20) !== 0;
    let lenByte = bytes[offset + 1];
    let headerLen = 2;
    let length = lenByte;
    if (lenByte & 0x80) {
      const numBytes = lenByte & 0x7f;
      length = 0;
      for (let i = 0; i < numBytes; i++) length = (length << 8) | bytes[offset + 2 + i];
      headerLen = 2 + numBytes;
    }
    const start = offset + headerLen;
    const end = start + length;
    const slice = bytes.subarray(start, end);
    const node = { tag, constructed, length, bytes: slice, children: [] };
    if (constructed) {
      let pos = start;
      while (pos < end) {
        const child = lib.parseAsn1(bytes, pos);
        node.children.push(child);
        pos += child._totalLen;
      }
    }
    node._totalLen = headerLen + length;
    return node;
  };

  function readName(seqNode) {
    const parts = [];
    for (const rdn of seqNode.children || []) {
      const atv = rdn.children && rdn.children[0];
      if (!atv || atv.children.length < 2) continue;
      const oid = decodeOid(atv.children[0].bytes);
      const val = new TextDecoder().decode(atv.children[1].bytes);
      parts.push(`${OIDS[oid] || oid}=${val}`);
    }
    return parts.join(", ");
  }

  function hexBytes(bytes, sep = ":") {
    return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join(sep);
  }

  function parseExtensions(extWrapper) {
    const result = { sans: [], isCa: null };
    if (!extWrapper || !extWrapper.children[0]) return result;
    for (const ext of extWrapper.children[0].children) {
      const oid = decodeOid(ext.children[0].bytes);
      const octets = ext.children[ext.children.length - 1].bytes;
      if (oid === "2.5.29.17") {
        const sanSeq = lib.parseAsn1(octets, 0);
        for (const item of sanSeq.children) {
          const t = item.tag & 0x1f;
          if (t === 2) result.sans.push(`DNS:${new TextDecoder().decode(item.bytes)}`);
          else if (t === 7 && item.bytes.length === 4) result.sans.push(`IP:${Array.from(item.bytes).join(".")}`);
        }
      } else if (oid === "2.5.29.19") {
        const bcSeq = lib.parseAsn1(octets, 0);
        result.isCa = !!(bcSeq.children[0] && bcSeq.children[0].tag === 0x01 && bcSeq.children[0].bytes[0] !== 0);
      }
    }
    return result;
  }

  /**
   * Parse a PEM-encoded X.509 certificate into structured metadata.
   */
  lib.parseX509Pem = function (pem) {
    const m = /-----BEGIN ([A-Z0-9 ]+)-----([\s\S]+?)-----END \1-----/.exec(String(pem || ""));
    if (!m) throw new Error("No valid PEM block found (expected -----BEGIN CERTIFICATE-----).");
    const label = m[1].trim();
    const b64 = m[2].replace(/\s+/g, "");
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);

    const cert = lib.parseAsn1(bytes, 0);
    const tbs = cert.children[0];
    if (!tbs || !tbs.children.length) throw new Error("Invalid X.509 TBSCertificate structure.");

    let idx = 0;
    let version = 1;
    if ((tbs.children[0].tag & 0xe0) === 0xa0) {
      version = (tbs.children[0].children[0].bytes[0] || 0) + 1;
      idx = 1;
    }
    const serialHex = hexBytes(tbs.children[idx++].bytes);
    const sigAlgOid = decodeOid(tbs.children[idx++].children[0].bytes);
    const issuer = readName(tbs.children[idx++]);
    const validityNode = tbs.children[idx++];
    const notBefore = decodeUtcOrGenTime(validityNode.children[0].bytes, validityNode.children[0].tag);
    const notAfter = decodeUtcOrGenTime(validityNode.children[1].bytes, validityNode.children[1].tag);
    const subject = readName(tbs.children[idx++]);
    const spki = tbs.children[idx++];
    const pubAlgOid = decodeOid(spki.children[0].children[0].bytes);
    const pubCurveOid = spki.children[0].children[1] && spki.children[0].children[1].tag === 0x06
      ? decodeOid(spki.children[0].children[1].bytes)
      : "";

    let extInfo = { sans: [], isCa: null };
    for (let j = idx; j < tbs.children.length; j++) {
      if ((tbs.children[j].tag & 0xe0) === 0xa0 && (tbs.children[j].tag & 0x1f) === 3) {
        extInfo = parseExtensions(tbs.children[j]);
      }
    }

    return {
      label,
      version: `v${version}`,
      serial: serialHex,
      signatureAlgorithm: OIDS[sigAlgOid] || sigAlgOid,
      issuer,
      subject,
      notBefore: notBefore.toISOString(),
      notAfter: notAfter.toISOString(),
      daysRemaining: Math.round((notAfter.getTime() - Date.now()) / 86400000),
      publicKeyAlgorithm: OIDS[pubAlgOid] || pubAlgOid,
      publicKeyCurve: pubCurveOid ? (OIDS[pubCurveOid] || pubCurveOid) : "",
      sans: extInfo.sans,
      isCa: extInfo.isCa,
      derBytes: bytes,
    };
  };

  DT.register({
    id: "x509",
    name: "X.509 / PEM Certificate Inspector",
    group: "Network & Security",
    blurb: "Inspect PEM/DER certificates: subject, issuer, SANs, validity, and fingerprints.",
    render(root) {
      root.innerHTML = `
        <div class="btns" style="margin-bottom:8px">
          <button class="btn primary" id="x5-parse" type="button">Inspect PEM</button>
          <label class="btn" style="cursor:pointer">Load .pem / .crt<input type="file" id="x5-file" accept=".pem,.crt,.cer" hidden></label>
        </div>
        <div class="col">
          <label class="l">PEM Certificate</label>
          <textarea id="x5-in" class="mono" rows="8" spellcheck="false" placeholder="-----BEGIN CERTIFICATE-----&#10;...&#10;-----END CERTIFICATE-----"></textarea>
        </div>
        <div class="status" id="x5-st" style="margin-top:8px"></div>
        <div id="x5-out" class="panel" style="margin-top:8px" hidden></div>
      `;
      const $ = s => root.querySelector(s);

      async function inspect() {
        const pem = $("#x5-in").value.trim();
        if (!pem) { $("#x5-out").hidden = true; DT.status($("#x5-st"), "", ""); return; }
        try {
          const info = lib.parseX509Pem(pem);
          let sha256 = "";
          if (typeof crypto !== "undefined" && crypto.subtle) {
            const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", info.derBytes));
            sha256 = hexBytes(digest).toUpperCase();
          }
          const expired = info.daysRemaining < 0;
          DT.status(
            $("#x5-st"),
            expired ? "err" : "ok",
            expired
              ? `Certificate expired ${Math.abs(info.daysRemaining)} day(s) ago.`
              : `Valid certificate (${info.daysRemaining} day(s) remaining).`
          );
          const rows = [
            ["Subject", info.subject || "(empty)"],
            ["Issuer", info.issuer || "(empty)"],
            ["Serial", info.serial],
            ["Version", info.version],
            ["Signature Alg", info.signatureAlgorithm],
            ["Public Key", info.publicKeyCurve ? `${info.publicKeyAlgorithm} (${info.publicKeyCurve})` : info.publicKeyAlgorithm],
            ["Not Before", info.notBefore],
            ["Not After", info.notAfter],
          ];
          if (info.isCa !== null) rows.push(["CA", info.isCa ? "true" : "false"]);
          if (info.sans.length) rows.push(["SANs", info.sans.join(", ")]);
          if (sha256) rows.push(["SHA-256", sha256]);
          $("#x5-out").hidden = false;
          $("#x5-out").innerHTML = DT.kv(rows);
        } catch (e) {
          $("#x5-out").hidden = true;
          DT.status($("#x5-st"), "err", e.message);
        }
      }

      $("#x5-parse").onclick = inspect;
      $("#x5-in").addEventListener("input", DT.debounce(inspect, 150));
      $("#x5-file").onchange = async e => {
        const f = e.target.files[0];
        if (!f) return;
        $("#x5-in").value = await f.text();
        inspect();
      };
    },
  });
})();
