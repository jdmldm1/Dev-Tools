(() => {
  const lib = DT.lib;

  function resolveRef(root, ref) {
    if (typeof ref !== "string" || !ref.startsWith("#/")) return null;
    const parts = ref.slice(2).split("/").map(p => p.replace(/~1/g, "/").replace(/~0/g, "~"));
    let cur = root;
    for (const part of parts) {
      if (cur && typeof cur === "object" && Object.prototype.hasOwnProperty.call(cur, part)) {
        cur = cur[part]; // nosemgrep: javascript.lang.security.audit.prototype-pollution.prototype-pollution-loop.prototype-pollution-loop - read-only lookup; nothing is assigned
      } else {
        return null;
      }
    }
    return cur;
  }

  function jsonTypeOf(val) {
    if (val === null) return "null";
    if (Array.isArray(val)) return "array";
    if (typeof val === "number") return Number.isInteger(val) ? "integer" : "number";
    return typeof val;
  }

  function matchesType(val, expected) {
    const actual = jsonTypeOf(val);
    if (expected === "number") return actual === "number" || actual === "integer";
    return actual === expected;
  }

  function checkFormat(val, fmt) {
    if (typeof val !== "string") return true;
    if (fmt === "email") return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val);
    if (fmt === "uuid") return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(val);
    if (fmt === "uri") return /^[a-z][a-z0-9+.-]*:\/\/\S+$/i.test(val);
    if (fmt === "date-time") return !Number.isNaN(Date.parse(val)) && /\d{4}-\d{2}-\d{2}T/.test(val);
    if (fmt === "ipv4") return /^(\d{1,3}\.){3}\d{1,3}$/.test(val) && val.split(".").every(o => Number(o) <= 255);
    return true;
  }

  /**
   * Validate a JSON value against a JSON Schema (draft-07 / 2020-12 core subset).
   */
  lib.validateJsonSchema = function (schema, data, { maxErrors = 50 } = {}) {
    const errors = [];
    const pushErr = (path, message) => {
      if (errors.length < maxErrors) errors.push({ path: path || "$", message });
    };

    function walk(node, val, path, depth) {
      if (errors.length >= maxErrors || depth > 40) return;
      if (node === true) return;
      if (node === false) { pushErr(path, "value is disallowed by false schema"); return; }
      if (!node || typeof node !== "object") return;

      if (node.$ref) {
        const target = resolveRef(schema, node.$ref);
        if (!target) { pushErr(path, `unresolved $ref "${node.$ref}"`); return; }
        walk(target, val, path, depth + 1);
        return;
      }

      if (node.type !== undefined) {
        const allowed = Array.isArray(node.type) ? node.type : [node.type];
        if (!allowed.some(t => matchesType(val, t))) {
          pushErr(path, `expected type ${allowed.join(" | ")}, got ${jsonTypeOf(val)}`);
          return;
        }
      }

      if (node.const !== undefined && JSON.stringify(val) !== JSON.stringify(node.const)) {
        pushErr(path, `must equal ${JSON.stringify(node.const)}`);
      }
      if (Array.isArray(node.enum) && !node.enum.some(e => JSON.stringify(e) === JSON.stringify(val))) {
        pushErr(path, `must be one of: ${node.enum.map(e => JSON.stringify(e)).join(", ")}`);
      }

      if (typeof val === "string") {
        if (typeof node.minLength === "number" && val.length < node.minLength) pushErr(path, `length ${val.length} < minLength ${node.minLength}`);
        if (typeof node.maxLength === "number" && val.length > node.maxLength) pushErr(path, `length ${val.length} > maxLength ${node.maxLength}`);
        if (typeof node.pattern === "string" && !new RegExp(node.pattern).test(val)) pushErr(path, `does not match pattern /${node.pattern}/`); // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp - user-supplied patterns are the tool's purpose and run only in the user's own browser
        if (typeof node.format === "string" && !checkFormat(val, node.format)) pushErr(path, `invalid "${node.format}" format`);
      }

      if (typeof val === "number") {
        if (typeof node.minimum === "number" && val < node.minimum) pushErr(path, `${val} < minimum ${node.minimum}`);
        if (typeof node.maximum === "number" && val > node.maximum) pushErr(path, `${val} > maximum ${node.maximum}`);
        if (typeof node.exclusiveMinimum === "number" && val <= node.exclusiveMinimum) pushErr(path, `${val} <= exclusiveMinimum ${node.exclusiveMinimum}`);
        if (typeof node.exclusiveMaximum === "number" && val >= node.exclusiveMaximum) pushErr(path, `${val} >= exclusiveMaximum ${node.exclusiveMaximum}`);
        if (typeof node.multipleOf === "number" && node.multipleOf > 0 && Math.abs(val / node.multipleOf - Math.round(val / node.multipleOf)) > 1e-9) {
          pushErr(path, `${val} is not a multiple of ${node.multipleOf}`);
        }
      }

      if (Array.isArray(val)) {
        if (typeof node.minItems === "number" && val.length < node.minItems) pushErr(path, `array length ${val.length} < minItems ${node.minItems}`);
        if (typeof node.maxItems === "number" && val.length > node.maxItems) pushErr(path, `array length ${val.length} > maxItems ${node.maxItems}`);
        if (node.uniqueItems) {
          const seen = new Set();
          for (let i = 0; i < val.length; i++) {
            const k = JSON.stringify(val[i]);
            if (seen.has(k)) { pushErr(`${path}[${i}]`, "duplicate item violates uniqueItems"); break; }
            seen.add(k);
          }
        }
        if (node.items && typeof node.items === "object") {
          for (let i = 0; i < val.length; i++) walk(node.items, val[i], `${path}[${i}]`, depth + 1);
        }
      }

      if (val && typeof val === "object" && !Array.isArray(val)) {
        if (Array.isArray(node.required)) {
          for (const req of node.required) {
            if (!Object.prototype.hasOwnProperty.call(val, req)) pushErr(`${path}.${req}`, `missing required property "${req}"`);
          }
        }
        const props = node.properties || {};
        for (const [k, v] of Object.entries(val)) {
          if (Object.prototype.hasOwnProperty.call(props, k)) {
            walk(props[k], v, `${path}.${k}`, depth + 1);
          } else if (node.additionalProperties === false) {
            pushErr(`${path}.${k}`, `additional property "${k}" is not allowed`);
          } else if (node.additionalProperties && typeof node.additionalProperties === "object") {
            walk(node.additionalProperties, v, `${path}.${k}`, depth + 1);
          }
        }
      }

      if (Array.isArray(node.allOf)) {
        for (const sub of node.allOf) walk(sub, val, path, depth + 1);
      }
      if (Array.isArray(node.anyOf)) {
        const okAny = node.anyOf.some(sub => lib.validateJsonSchema(sub, val, { maxErrors: 1 }).ok);
        if (!okAny) pushErr(path, "value does not match anyOf schemas");
      }
      if (Array.isArray(node.oneOf)) {
        const hits = node.oneOf.filter(sub => lib.validateJsonSchema(sub, val, { maxErrors: 1 }).ok).length;
        if (hits !== 1) pushErr(path, `expected exactly 1 oneOf match, got ${hits}`);
      }
      if (node.not && lib.validateJsonSchema(node.not, val, { maxErrors: 1 }).ok) {
        pushErr(path, "value must not match 'not' schema");
      }
    }

    walk(schema, data, "$", 0);
    return { ok: errors.length === 0, errors };
  };

  /**
   * Generate a representative sample JSON value from a JSON Schema.
   */
  lib.generateFromJsonSchema = function (schema, depth = 0, root = schema) {
    if (!schema || typeof schema !== "object" || depth > 8) return null;
    if (schema.example !== undefined) return schema.example;
    if (schema.default !== undefined) return schema.default;
    if (schema.const !== undefined) return schema.const;
    if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0];
    if (schema.$ref) {
      const target = resolveRef(root, schema.$ref);
      return target ? lib.generateFromJsonSchema(target, depth + 1, root) : null;
    }
    if (Array.isArray(schema.allOf) && schema.allOf.length) {
      const merged = {};
      for (const s of schema.allOf) {
        const v = lib.generateFromJsonSchema(s, depth + 1, root);
        if (v && typeof v === "object" && !Array.isArray(v)) Object.assign(merged, v);
      }
      return merged;
    }
    if (Array.isArray(schema.anyOf) && schema.anyOf.length) return lib.generateFromJsonSchema(schema.anyOf[0], depth + 1, root);
    if (Array.isArray(schema.oneOf) && schema.oneOf.length) return lib.generateFromJsonSchema(schema.oneOf[0], depth + 1, root);

    const t = Array.isArray(schema.type) ? schema.type[0] : (schema.type || (schema.properties ? "object" : schema.items ? "array" : "string"));
    if (t === "null") return null;
    if (t === "boolean") return true;
    if (t === "integer" || t === "number") {
      const min = typeof schema.minimum === "number" ? schema.minimum : (typeof schema.exclusiveMinimum === "number" ? schema.exclusiveMinimum + 1 : 1);
      return t === "integer" ? Math.ceil(min) : Number(min);
    }
    if (t === "string") {
      if (schema.format === "email") return "user@example.com";
      if (schema.format === "uuid") return "01937c6e-9b2a-7000-8000-000000000001";
      if (schema.format === "uri") return "https://example.com/resource";
      if (schema.format === "date-time") return "2026-01-15T12:00:00Z";
      if (schema.format === "ipv4") return "10.42.0.10";
      return "sample";
    }
    if (t === "array") {
      const count = Math.max(1, Math.min(3, schema.minItems || 1));
      const itemSchema = schema.items || { type: "string" };
      return Array.from({ length: count }, () => lib.generateFromJsonSchema(itemSchema, depth + 1, root));
    }
    if (t === "object") {
      const out = {};
      const props = schema.properties || {};
      for (const [k, propSchema] of Object.entries(props)) {
        out[k] = lib.generateFromJsonSchema(propSchema, depth + 1, root);
      }
      if (Array.isArray(schema.required)) {
        for (const req of schema.required) {
          if (!Object.prototype.hasOwnProperty.call(out, req)) out[req] = "value";
        }
      }
      return out;
    }
    return null;
  };

  const SAMPLE_SCHEMA = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    required: ["id", "service", "port", "endpoints"],
    additionalProperties: false,
    properties: {
      id: { type: "string", format: "uuid" },
      service: { type: "string", minLength: 2, maxLength: 40 },
      port: { type: "integer", minimum: 1, maximum: 65535 },
      mode: { type: "string", enum: ["LIVE", "SIMULATED", "TEST"] },
      endpoints: {
        type: "array",
        minItems: 1,
        items: { type: "string", format: "uri" },
      },
    },
  };

  DT.register({
    id: "jsonschema",
    name: "JSON Schema Validator & Generator",
    group: "Format & Validate",
    blurb: "Validate JSON payloads against a JSON Schema and generate sample JSON.",
    render(root) {
      root.innerHTML = `
        <div class="btns" style="margin-bottom:8px">
          <button class="btn primary" id="js-val" type="button">Validate</button>
          <button class="btn" id="js-gen" type="button">Generate Sample</button>
          <button class="btn" id="js-ex" type="button">Load Example</button>
          <button class="btn" id="js-copy" type="button">Copy Payload</button>
        </div>
        <div class="status" id="js-st"></div>
        <div class="two">
          <div class="col">
            <label class="l">JSON Schema</label>
            <textarea id="js-sch" class="mono" rows="16" spellcheck="false" placeholder="Paste JSON Schema here..."></textarea>
          </div>
          <div class="col">
            <label class="l">JSON Payload</label>
            <textarea id="js-pay" class="mono" rows="16" spellcheck="false" placeholder="Paste JSON payload to validate..."></textarea>
          </div>
        </div>
        <div id="js-errs" class="panel" style="margin-top:8px" hidden></div>
      `;
      const $ = s => root.querySelector(s);

      function runValidate() {
        let sch, pay;
        try { sch = JSON.parse($("#js-sch").value); }
        catch (e) { DT.status($("#js-st"), "err", "Invalid JSON Schema: " + e.message); $("#js-errs").hidden = true; return; }
        try { pay = JSON.parse($("#js-pay").value); }
        catch (e) { DT.status($("#js-st"), "err", "Invalid JSON Payload: " + e.message); $("#js-errs").hidden = true; return; }

        const res = lib.validateJsonSchema(sch, pay);
        if (res.ok) {
          DT.status($("#js-st"), "ok", "Valid: payload satisfies the JSON Schema.");
          $("#js-errs").hidden = true;
        } else {
          DT.status($("#js-st"), "err", `${res.errors.length} validation error${res.errors.length === 1 ? "" : "s"} found.`);
          $("#js-errs").hidden = false;
          $("#js-errs").innerHTML = res.errors
            .map(e => `<div><code class="mono">${DT.esc(e.path)}</code> — ${DT.esc(e.message)}</div>`)
            .join("");
        }
      }

      $("#js-val").onclick = runValidate;
      $("#js-gen").onclick = () => {
        try {
          const sch = JSON.parse($("#js-sch").value);
          $("#js-pay").value = JSON.stringify(lib.generateFromJsonSchema(sch), null, 2);
          runValidate();
        } catch (e) {
          DT.status($("#js-st"), "err", "Invalid JSON Schema: " + e.message);
        }
      };
      $("#js-ex").onclick = () => {
        $("#js-sch").value = JSON.stringify(SAMPLE_SCHEMA, null, 2);
        $("#js-pay").value = JSON.stringify(lib.generateFromJsonSchema(SAMPLE_SCHEMA), null, 2);
        runValidate();
      };
      $("#js-copy").onclick = e => DT.copy($("#js-pay").value, e.target);
      $("#js-ex").click();
    },
  });
})();
