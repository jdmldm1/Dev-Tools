# Third-Party Notices

dev-tools' own source code is licensed under the [MIT License](LICENSE). It bundles the third-party
libraries below, each under its own license. This file does not change the license of dev-tools' own
code; follow the links for the exact terms.

## Bundled (`assets/vendor/`)

| Library | Version | License | Source |
|---|---|---|---|
| [js-yaml](https://github.com/nodeca/js-yaml) | 4.1.0 | MIT | <https://github.com/nodeca/js-yaml/blob/master/LICENSE> |
| [Prism](https://github.com/PrismJS/prism) C# language definition | | MIT | <https://github.com/PrismJS/prism/blob/master/LICENSE> |

The `dev-tools-1.4.0.vsix` VS Code extension packages the same files.

## Server and container

The local server in `docker/server` uses only the Go standard library (BSD-3-Clause). The container is
built from `golang:1.27-alpine` and ships as a single static binary on an empty (`scratch`) image;
UPX (GPL-2.0 with an exception for compressed programs) and zopfli (Apache-2.0) are used at build time
only.
