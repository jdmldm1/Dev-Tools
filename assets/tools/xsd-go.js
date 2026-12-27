/* XSD -> Go struct, enum, validator, helper & unit test generator.
   Pure functions on DT.lib; no DOM. Works on any XSD model (including the full UCI 2.6 schema). */
(function () {
  const lib = DT.lib;
  const local = n => (n || "").replace(/^[^:]+:/, "");

  const GO_KEYWORDS = new Set([
    "break", "case", "chan", "const", "continue", "default", "defer", "else",
    "fallthrough", "for", "func", "go", "goto", "if", "import", "interface",
    "map", "package", "range", "return", "select", "struct", "switch", "type", "var",
  ]);

  function sanitizeGoIdent(raw, fallback = "Field") {
    let s = String(raw || "").replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
    if (!s) s = fallback;
    if (/^[0-9]/.test(s)) s = "N" + s;
    s = s.charAt(0).toUpperCase() + s.slice(1);
    if (GO_KEYWORDS.has(s.toLowerCase())) s += "Field";
    return s;
  }

  function sanitizeEnumConst(typeName, rawVal) {
    let v = String(rawVal ?? "")
      .replace(/[^A-Za-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "");
    if (!v) v = "Empty";
    return `${typeName}_${v}`;
  }

  function goDoc(text, indent = "") {
    if (!text) return "";
    const cleaned = String(text).replace(/\r\n/g, "\n").trim();
    if (!cleaned) return "";
    const lines = cleaned.split("\n").map(l => l.trim()).filter(Boolean).slice(0, 6);
    return lines.map(l => `${indent}// ${l}`).join("\n") + "\n";
  }

  function mapBuiltinToGo(builtin, opts) {
    switch (local(builtin)) {
      case "boolean": return "bool";
      case "byte": return "int8";
      case "short": return "int16";
      case "int": return "int32";
      case "long":
      case "integer":
      case "negativeInteger":
      case "nonPositiveInteger": return "int64";
      case "unsignedByte": return "uint8";
      case "unsignedShort": return "uint16";
      case "unsignedInt": return "uint32";
      case "unsignedLong":
      case "nonNegativeInteger":
      case "positiveInteger": return "uint64";
      case "float": return "float32";
      case "double":
      case "decimal": return "float64";
      case "dateTime": return opts.dateTimeType === "time.Time" ? "time.Time" : "string";
      case "hexBinary":
      case "base64Binary": return opts.binaryType === "[]byte" ? "[]byte" : "string";
      default: return "string";
    }
  }

  function resolveSimpleGoBase(model, typeName, opts) {
    if (!typeName || lib.xsdIsBuiltin(typeName)) {
      return mapBuiltinToGo(typeName || "string", opts);
    }
    const info = lib.xsdSimpleInfo ? lib.xsdSimpleInfo(model, typeName) : null;
    if (info) {
      if (info.builtin === "list" || info.builtin === "union") return "string";
      return mapBuiltinToGo(info.builtin, opts);
    }
    const t = model.types.get(typeName);
    if (t && t.base) return resolveSimpleGoBase(model, t.base, opts);
    return "string";
  }

  function buildStructTag(xmlName, jsonName, { isAttr = false, isCharData = false, isXmlName = false, optional = false, opts }) {
    const parts = [];
    if (opts.xmlTags) {
      if (isXmlName) {
        parts.push(`xml:"${xmlName}"`);
      } else if (isCharData) {
        parts.push(`xml:",chardata"`);
      } else {
        const flags = [xmlName];
        if (isAttr) flags.push("attr");
        if (optional && opts.omitempty) flags.push("omitempty");
        parts.push(`xml:"${flags.join(",")}"`);
      }
    }
    if (opts.jsonTags) {
      if (isXmlName) {
        parts.push(`json:"-"`);
      } else {
        const flags = [jsonName || xmlName];
        if (optional && opts.omitempty) flags.push("omitempty");
        parts.push(`json:"${flags.join(",")}"`);
      }
    }
    return parts.length ? " `" + parts.join(" ") + "`" : "";
  }

  /* Collect target elements & types plus (optionally) all transitive schema dependencies. */
  function collectClosure(model, targets, includeDeps) {
    const rootElements = [];
    const typeOrder = [];
    const seenTypes = new Set();

    function visitType(tn) {
      if (!tn || seenTypes.has(tn) || lib.xsdIsBuiltin(tn) || !model.types.has(tn)) return;
      seenTypes.add(tn);
      const t = model.types.get(tn);
      if (includeDeps) {
        if (t.base && model.types.has(t.base)) visitType(t.base);
        if (t.itemType && model.types.has(t.itemType)) visitType(t.itemType);
        for (const mt of t.memberTypes || []) if (model.types.has(mt)) visitType(mt);
        for (const p of t.parts || []) {
          if (p.type && model.types.has(p.type)) visitType(p.type);
        }
      }
      typeOrder.push(tn);
    }

    for (const raw of targets) {
      const name = String(raw || "").trim();
      if (!name) continue;
      if (model.elements.has(name)) {
        const el = model.elements.get(name);
        if (!rootElements.some(e => e.name === el.name)) rootElements.push(el);
        if (el.type) visitType(el.type);
      } else if (model.types.has(name)) {
        visitType(name);
      }
    }

    return { rootElements, typeOrder, seenTypes };
  }

  /* Detect whether a non-slice field from `fromType` to `toType` creates a direct value cycle in Go. */
  function createsCycle(model, fromType, toType, includedSet, embedBase) {
    if (fromType === toType) return true;
    const visited = new Set();
    const stack = [toType];
    while (stack.length) {
      const cur = stack.pop();
      if (cur === fromType) return true;
      if (visited.has(cur) || !includedSet.has(cur)) continue;
      visited.add(cur);
      const t = model.types.get(cur);
      if (!t || t.kind !== "complex") continue;
      if (embedBase && t.base && t.derivation !== "restriction" && includedSet.has(t.base)) {
        stack.push(t.base);
      }
      const members = embedBase && t.derivation !== "restriction" ? (t.parts || []) : lib.xsdMembers(model, cur);
      for (const m of members) {
        if (m.kind !== "element") continue;
        if (m.max > 1) continue; // slices break value cycles in Go
        if (m.min === 0) continue; // optional pointers break cycles
        if (m.type && includedSet.has(m.type)) stack.push(m.type);
      }
    }
    return false;
  }

  /* Main generator: returns { code, stats: { structs, enums, messages, lines }, warnings } */
  lib.xsdToGo = function (model, targetNames, options = {}) {
    if (!model) throw new Error("Load an XSD schema first.");
    const targets = Array.isArray(targetNames) ? targetNames : [targetNames];
    const opts = {
      packageName: String(options.packageName || "uci").replace(/[^a-z0-9_]/gi, "").toLowerCase() || "uci",
      includeDeps: options.includeDeps !== false,
      embedBase: options.embedBase !== false,
      xmlTags: options.xmlTags !== false,
      jsonTags: options.jsonTags !== false,
      omitempty: options.omitempty !== false,
      optionalPointers: options.optionalPointers !== false,
      dateTimeType: options.dateTimeType === "time.Time" ? "time.Time" : "string",
      binaryType: options.binaryType === "[]byte" ? "[]byte" : "string",
      includeDocs: options.includeDocs !== false,
      includeEnums: options.includeEnums !== false,
      includeHelpers: options.includeHelpers !== false,
    };

    const { rootElements, typeOrder, seenTypes } = collectClosure(model, targets, opts.includeDeps);
    if (!rootElements.length && !typeOrder.length) {
      throw new Error(`No matching messages or types found for: ${targets.join(", ")}`);
    }

    // Build stable unique Go type name map
    const goTypeNameMap = new Map();
    const usedGoNames = new Set();
    const reserveName = (key, raw) => {
      let cand = sanitizeGoIdent(raw, "Type");
      let i = 2;
      while (usedGoNames.has(cand)) cand = `${sanitizeGoIdent(raw, "Type")}_${i++}`;
      usedGoNames.add(cand);
      goTypeNameMap.set(key, cand);
      return cand;
    };

    for (const el of rootElements) reserveName("el:" + el.name, el.name);
    for (const tn of typeOrder) reserveName("ty:" + tn, tn);

    const goTypeOf = (typeName, fallback = "string") => {
      if (!typeName) return fallback;
      if (lib.xsdIsBuiltin(typeName)) return mapBuiltinToGo(typeName, opts);
      if (seenTypes.has(typeName)) {
        const t = model.types.get(typeName);
        if (t && t.kind === "simple" && !(opts.includeEnums && t.facets && t.facets.enumeration && t.facets.enumeration.length)) {
          return resolveSimpleGoBase(model, typeName, opts);
        }
        return goTypeNameMap.get("ty:" + typeName) || sanitizeGoIdent(typeName);
      }
      return resolveSimpleGoBase(model, typeName, opts);
    };

    const isEnumType = tn => {
      if (!opts.includeEnums || !seenTypes.has(tn)) return false;
      const t = model.types.get(tn);
      return !!(t && t.kind === "simple" && t.facets && t.facets.enumeration && t.facets.enumeration.length);
    };

    let needsXmlImport = false;
    let needsTimeImport = false;
    let needsFmtImport = false;
    const blocks = [];
    const stats = { structs: 0, enums: 0, messages: rootElements.length, lines: 0 };
    const warnings = [];

    // 1. Emit enums first
    for (const tn of typeOrder) {
      if (!isEnumType(tn)) continue;
      const t = model.types.get(tn);
      const goName = goTypeNameMap.get("ty:" + tn);
      const vals = t.facets.enumeration;
      const usedConsts = new Set();
      const lines = [];
      if (opts.includeDocs && t.doc) lines.push(goDoc(t.doc).trimEnd());
      lines.push(`type ${goName} string`);
      lines.push("");
      lines.push("const (");
      const constNames = [];
      for (const v of vals) {
        let cname = sanitizeEnumConst(goName, v.value);
        let suffix = 2;
        while (usedConsts.has(cname)) cname = `${sanitizeEnumConst(goName, v.value)}_${suffix++}`;
        usedConsts.add(cname);
        constNames.push(cname);
        lines.push(`\t${cname} ${goName} = ${JSON.stringify(v.value)}`);
      }
      lines.push(")");

      if (opts.includeHelpers) {
        lines.push("");
        lines.push(`// IsValid reports whether v is a defined ${goName} enumeration value.`);
        lines.push(`func (v ${goName}) IsValid() bool {`);
        lines.push(`\tswitch v {`);
        lines.push(`\tcase ${constNames.join(", ")}:`);
        lines.push(`\t\treturn true`);
        lines.push(`\tdefault:`);
        lines.push(`\t\treturn false`);
        lines.push(`\t}`);
        lines.push(`}`);
      }
      blocks.push(lines.join("\n"));
      stats.enums++;
    }

    // 2. Emit complex structs (dependency order)
    for (const tn of typeOrder) {
      const t = model.types.get(tn);
      if (!t || t.kind !== "complex") continue;
      const goName = goTypeNameMap.get("ty:" + tn);
      const canEmbedBase = opts.embedBase && t.base && t.derivation !== "restriction" && !t.simpleContent &&
        seenTypes.has(t.base) && model.types.get(t.base)?.kind === "complex";

      const members = canEmbedBase
        ? (t.parts || [])
        : lib.xsdMembers(model, tn);

      const inheritedFieldNames = new Set();
      if (canEmbedBase) {
        for (const im of lib.xsdMembers(model, t.base)) {
          if (im.kind === "element" || im.kind === "attribute") {
            inheritedFieldNames.add(sanitizeGoIdent(im.name));
          }
        }
      }

      const lines = [];
      if (opts.includeDocs && t.doc) lines.push(goDoc(t.doc).trimEnd());
      lines.push(`type ${goName} struct {`);

      const usedFields = new Set();
      const validationChecks = [];

      if (canEmbedBase) {
        const baseGoName = goTypeNameMap.get("ty:" + t.base);
        lines.push(`\t${baseGoName}`);
        usedFields.add(baseGoName);
        if (opts.includeHelpers) {
          validationChecks.push(`\tif err := m.${baseGoName}.Validate(); err != nil {\n\t\treturn err\n\t}`);
        }
      }

      if (t.simpleContent) {
        const baseGo = resolveSimpleGoBase(model, t.base, opts);
        if (baseGo === "time.Time") needsTimeImport = true;
        const tag = buildStructTag("", "value", { isCharData: true, opts });
        lines.push(`\tValue ${baseGo}${tag}`);
        usedFields.add("Value");
      }

      // Deduplicate members by XML name (in flattened mode, later definitions win)
      const deduped = [];
      const seenMemberKeys = new Map();
      for (const m of members) {
        if (m.kind !== "element" && m.kind !== "attribute") continue;
        const key = `${m.kind}:${m.name}`;
        if (seenMemberKeys.has(key)) {
          deduped[seenMemberKeys.get(key)] = m;
        } else {
          seenMemberKeys.set(key, deduped.length);
          deduped.push(m);
        }
      }

      for (const m of deduped) {
        let fieldName = sanitizeGoIdent(m.name, "Field");
        if (fieldName === "XMLName" || fieldName === "Validate" || fieldName === "MarshalXMLBytes") {
          fieldName += "Value";
        }
        // Avoid colliding with embedded base field names
        if (canEmbedBase && inheritedFieldNames.has(fieldName)) {
          continue;
        }
        let fIdx = 2;
        while (usedFields.has(fieldName)) fieldName = `${sanitizeGoIdent(m.name, "Field")}_${fIdx++}`;
        usedFields.add(fieldName);

        let goType = goTypeOf(m.type, "string");
        if (goType === "time.Time") needsTimeImport = true;

        const isSlice = m.max > 1;
        const isChoice = !!m.choice;
        const isOptional = m.min === 0 || isChoice;
        const isComplexRef = m.type && seenTypes.has(m.type) && model.types.get(m.type)?.kind === "complex";
        const cyclic = !isSlice && isComplexRef && createsCycle(model, tn, m.type, seenTypes, opts.embedBase);

        let fullType = goType;
        let isPtr = false;
        if (isSlice) {
          fullType = `[]${goType}`;
        } else if ((isOptional && opts.optionalPointers) || cyclic) {
          if (!goType.startsWith("[]")) {
            fullType = `*${goType}`;
            isPtr = true;
          }
        }

        const tag = buildStructTag(m.name, m.name, {
          isAttr: m.kind === "attribute",
          optional: isOptional || isSlice,
          opts,
        });

        const docInline = opts.includeDocs && m.doc
          ? goDoc(m.doc.split("\n")[0].slice(0, 140), "\t")
          : "";
        if (docInline) lines.push(docInline.trimEnd());
        lines.push(`\t${fieldName} ${fullType}${tag}`);

        if (opts.includeHelpers) {
          const required = m.min >= 1 && !isChoice;
          if (required && isSlice) {
            needsFmtImport = true;
            validationChecks.push(`\tif len(m.${fieldName}) < ${m.min} {\n\t\treturn fmt.Errorf("${goName}.${fieldName}: expected at least ${m.min} item(s)")\n\t}`);
          } else if (required && isPtr) {
            needsFmtImport = true;
            validationChecks.push(`\tif m.${fieldName} == nil {\n\t\treturn fmt.Errorf("${goName}.${fieldName}: required field is nil")\n\t}`);
          } else if (required && goType === "string") {
            needsFmtImport = true;
            validationChecks.push(`\tif m.${fieldName} == "" {\n\t\treturn fmt.Errorf("${goName}.${fieldName}: required field is empty")\n\t}`);
          }

          if (isEnumType(m.type)) {
            needsFmtImport = true;
            if (isSlice) {
              validationChecks.push(`\tfor i, v := range m.${fieldName} {\n\t\tif !v.IsValid() {\n\t\t\treturn fmt.Errorf("${goName}.${fieldName}[%d]: invalid enum value %q", i, v)\n\t\t}\n\t}`);
            } else if (isPtr) {
              validationChecks.push(`\tif m.${fieldName} != nil && !m.${fieldName}.IsValid() {\n\t\treturn fmt.Errorf("${goName}.${fieldName}: invalid enum value %q", *m.${fieldName})\n\t}`);
            } else if (required) {
              validationChecks.push(`\tif !m.${fieldName}.IsValid() {\n\t\treturn fmt.Errorf("${goName}.${fieldName}: invalid enum value %q", m.${fieldName})\n\t}`);
            } else {
              validationChecks.push(`\tif m.${fieldName} != "" && !m.${fieldName}.IsValid() {\n\t\treturn fmt.Errorf("${goName}.${fieldName}: invalid enum value %q", m.${fieldName})\n\t}`);
            }
          } else if (isComplexRef) {
            if (isSlice) {
              validationChecks.push(`\tfor i := range m.${fieldName} {\n\t\tif err := m.${fieldName}[i].Validate(); err != nil {\n\t\t\treturn err\n\t\t}\n\t}`);
            } else if (isPtr) {
              validationChecks.push(`\tif m.${fieldName} != nil {\n\t\tif err := m.${fieldName}.Validate(); err != nil {\n\t\t\treturn err\n\t\t}\n\t}`);
            } else {
              validationChecks.push(`\tif err := m.${fieldName}.Validate(); err != nil {\n\t\treturn err\n\t}`);
            }
          }
        }
      }

      lines.push("}");

      if (opts.includeHelpers) {
        lines.push("");
        lines.push(`// Validate checks required fields and enum values on ${goName}.`);
        lines.push(`func (m *${goName}) Validate() error {`);
        lines.push(`\tif m == nil {\n\t\treturn nil\n\t}`);
        for (const chk of validationChecks) lines.push(chk);
        lines.push(`\treturn nil`);
        lines.push(`}`);
      }

      blocks.push(lines.join("\n"));
      stats.structs++;
    }

    // 3. Emit global message root wrappers with XMLName + namespace + Marshal/Unmarshal helpers
    for (const el of rootElements) {
      const goMsgName = goTypeNameMap.get("el:" + el.name);
      const innerGoType = el.type && seenTypes.has(el.type) ? goTypeNameMap.get("ty:" + el.type) : goTypeOf(el.type, "string");
      const ns = lib.xsdElementNs ? lib.xsdElementNs(model, el, true) : (model.targetNamespace || "");
      const xmlTagVal = ns ? `${ns} ${el.name}` : el.name;
      needsXmlImport = true;

      const lines = [];
      if (opts.includeDocs && el.doc) lines.push(goDoc(el.doc).trimEnd());
      lines.push(`// ${goMsgName} represents the root UCI <${el.name}> message.`);
      lines.push(`type ${goMsgName} struct {`);
      lines.push(`\tXMLName xml.Name${buildStructTag(xmlTagVal, "-", { isXmlName: true, opts })}`);
      if (el.type && seenTypes.has(el.type) && model.types.get(el.type)?.kind === "complex") {
        lines.push(`\t${innerGoType}`);
      } else {
        lines.push(`\tValue ${innerGoType}${buildStructTag("", "value", { isCharData: true, opts })}`);
      }
      lines.push("}");

      if (opts.includeHelpers) {
        lines.push("");
        lines.push(`// MarshalXMLBytes serializes ${goMsgName} as UTF-8 XML with an XML declaration.`);
        lines.push(`func (m *${goMsgName}) MarshalXMLBytes() ([]byte, error) {`);
        lines.push(`\tbody, err := xml.MarshalIndent(m, "", "  ")`);
        lines.push(`\tif err != nil {\n\t\treturn nil, err\n\t}`);
        lines.push(`\treturn append([]byte(xml.Header), body...), nil`);
        lines.push(`}`);
        lines.push("");
        lines.push(`// Unmarshal${goMsgName} decodes UTF-8 XML bytes into a ${goMsgName}.`);
        lines.push(`func Unmarshal${goMsgName}(data []byte) (*${goMsgName}, error) {`);
        lines.push(`\tvar out ${goMsgName}`);
        lines.push(`\tif err := xml.Unmarshal(data, &out); err != nil {\n\t\treturn nil, err\n\t}`);
        lines.push(`\treturn &out, nil`);
        lines.push(`}`);
      }

      blocks.push(lines.join("\n"));
      stats.structs++;
    }

    const imports = [];
    if (needsXmlImport) imports.push('"encoding/xml"');
    if (needsFmtImport) imports.push('"fmt"');
    if (needsTimeImport) imports.push('"time"');

    const header = [
      `// Code generated by dev-tools UCI Go Codegen. DO NOT EDIT manually unless customizing.`,
      `// Targets: ${targets.join(", ")}`,
      model.targetNamespace ? `// TargetNamespace: ${model.targetNamespace}` : "",
      `package ${opts.packageName}`,
      "",
    ].filter(Boolean);

    if (imports.length === 1) {
      header.push(`import ${imports[0]}`, "");
    } else if (imports.length > 1) {
      header.push("import (", ...imports.map(i => `\t${i}`), ")", "");
    }

    const code = header.join("\n") + blocks.join("\n\n") + "\n";
    stats.lines = code.split("\n").length;
    return { code, stats, warnings };
  };

  /* Generate a runnable Go _test.go file with XML & JSON round-trip and Validate() tests using schema-valid UCI sample XML. */
  lib.xsdToGoTest = function (model, targetNames, options = {}) {
    if (!model) throw new Error("Load an XSD schema first.");
    const targets = (Array.isArray(targetNames) ? targetNames : [targetNames]).map(s => String(s || "").trim()).filter(Boolean);
    const pkg = String(options.packageName || "uci").replace(/[^a-z0-9_]/gi, "").toLowerCase() || "uci";
    const elements = targets.filter(n => model.elements.has(n));
    if (!elements.length) {
      return `package ${pkg}\n\n// Select one or more UCI root messages (e.g. SystemStatus, PositionReport) to generate XML/JSON round-trip tests.\n`;
    }

    const tests = [];
    for (const name of elements) {
      const goName = sanitizeGoIdent(name);
      const skel = lib.xsdSkeleton(model, name, { hints: false, all: false });
      const rawXml = skel.xml.replace(/`/g, "` + \"`\" + `");
      tests.push([
        `func Test${goName}RoundTrip(t *testing.T) {`,
        `\tconst sampleXML = \`${rawXml}\``,
        "",
        `\tmsg, err := Unmarshal${goName}([]byte(sampleXML))`,
        `\tif err != nil {`,
        `\t\tt.Fatalf("Unmarshal${goName} failed: %v", err)`,
        `\t}`,
        options.includeHelpers !== false
          ? `\tif err := msg.Validate(); err != nil {\n\t\tt.Fatalf("Validate() failed on schema-valid sample: %v", err)\n\t}`
          : "",
        `\tencodedXML, err := msg.MarshalXMLBytes()`,
        `\tif err != nil {`,
        `\t\tt.Fatalf("MarshalXMLBytes failed: %v", err)`,
        `\t}`,
        `\tif _, err := Unmarshal${goName}(encodedXML); err != nil {`,
        `\t\tt.Fatalf("re-unmarshal XML failed: %v", err)`,
        `\t}`,
        options.jsonTags !== false
          ? [
              `\tencodedJSON, err := json.Marshal(msg)`,
              `\tif err != nil {`,
              `\t\tt.Fatalf("json.Marshal failed: %v", err)`,
              `\t}`,
              `\tvar fromJSON ${goName}`,
              `\tif err := json.Unmarshal(encodedJSON, &fromJSON); err != nil {`,
              `\t\tt.Fatalf("json.Unmarshal failed: %v", err)`,
              `\t}`,
            ].join("\n")
          : "",
        `}`,
      ].filter(Boolean).join("\n"));
    }

    const imports = options.jsonTags !== false
      ? `import (\n\t"encoding/json"\n\t"testing"\n)`
      : `import "testing"`;

    return [
      `// Code generated by dev-tools UCI Go Codegen.`,
      `package ${pkg}`,
      "",
      imports,
      "",
      tests.join("\n\n"),
      "",
    ].join("\n");
  };
})();
