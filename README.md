dev-tools

Offline, browser-only toolbox.

```bash
docker build -t dev-tools .
docker run --rm -p 9999:8080 dev-tools
```


```bash
docker build -t dev-tools .
docker run --rm -p 9998:8080 \
  --add-host=host.docker.internal:host-gateway \
  dev-tools
```

Note: host gateway is required for nats:\\ connections

Then open `http://localhost:9998/toolbox.html#nats` and connect to `nats://host.docker.internal:4222`.

 * UCI & Schemas: XSD explorer, schema diff, message builder.
 * Bus Telemetry: NATS & LA-CAL live feeds, JetStream, KV.
 * Traffic Lab: Replay, fault injection, bridge compare.
 * Dev Toolbox: Converters, regex, crypto, cheat sheets.

## VS Code Extension

`dev-tools` can also be run directly inside Visual Studio Code.

### Features
* **Activity Bar & Sidebar**:
  * **Cheat Sheets Tree**: Grouped by category (CLI & DevOps, Shell & System, Languages & Data, Web, XML & Mission Systems). Clicking any cheat sheet opens an interactive dark/light cheat sheet editor tab.
  * **Developer Tools Tree**: Grouped by category (Format & Validate, Encode & Decode, Translate, Generate, Time & Numbers, Text, UCI, Network & Security). Clicking opens the tool inside the VS Code editor panel.
  * **Quick Access**: Fast one-click shortcuts to top tools and cheat sheets.
* **Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`)**:
  * `Dev Tools: Open Developer Toolbox`
  * `Dev Tools: Open Cheat Sheet...`
  * `Dev Tools: Open Tool...`
  * `Dev Tools: Search Tools & Sheets...`
* **In-Editor Text Utilities & Context Menu**:
  * Format / Minify JSON (selection or whole document)
  * Base64 & URL Encode / Decode
  * Case Conversion (camelCase, snake_case, kebab-case, PascalCase, CONSTANT_CASE, Title Case)
  * Insert UUID v4, UUID v7, ULID, and current timestamps
  * Hash selection (SHA-256, MD5, SHA-1, SHA-512)
  * HTML / XML entity escape & unescape

### Running in VS Code
1. Open this repository in VS Code.
2. Press `F5` to start the Extension Development Host window.

### Packaging & Installing
Package as a `.vsix` file:
```bash
npm run vscode:package
```

Install into your local VS Code:
```bash
npm run vscode:install
```

