# Development MCP setup

Current priority: business-logic verification, responsive web/phone browser checks
and secure database development. WeChat automation is deferred reference tooling,
not a prerequisite. uni-app remains selected for web and future mobile applications.
Setup results below are historical snapshots, not claims of current authorization.

Target configuration: `%USERPROFILE%/.cline/data/settings/cline_mcp_settings.json`.

Do not copy that configuration into the repository: existing entries may contain secrets. Preserve existing servers and keep automatic approval off for newly added servers.

## Tool purposes

| Server | Purpose | Access policy |
| --- | --- | --- |
| Context7 | Version-relevant package documentation | Preserve existing configuration; no personal data in queries |
| Playwright | Browser exploration and UI diagnosis | Isolated browser context; no personal browser profile |
| MarkItDown | Local PDF/Excel text extraction | Local STDIO; not formula or numerical authority |
| Cloudflare documentation | Official platform reference lookup | Public documentation only |
| Cloudflare observability | Staging logs and metrics | Authentication required; defer activation until staging/account authorization |
| GitHub | Repository, PR, issue, and CI inspection | Read-only initially; credentials/authorization required |

Local servers need actual runtime installation; hosted servers need endpoint registration rather than local installation. Credentialed servers must not be given dummy tokens. Historical installation versions and verification results follow; they do not establish current connectivity.

## Setup results — October 12, 2026

- Existing Context7 entry preserved without modifying credentials.
- Playwright MCP 0.0.83 installed in `%USERPROFILE%/.cline/mcp-tools/playwright`, with a lockfile and exact package version. Configured with an isolated headless browser and an explicit installed Chromium executable.
- MarkItDown MCP 0.0.1a7 installed in a uv-managed tool environment. Config uses `%USERPROFILE%/.local/bin/markitdown-mcp.exe` so PATH changes are unnecessary.
- Cloudflare documentation registered as an enabled Streamable HTTP server.
- Cloudflare observability registered but disabled pending account authorization and staging setup.
- GitHub registered but disabled, with read-only header enabled; authorize/configure a narrowly scoped credential before enabling. No placeholder token was written.
- All new entries have an empty automatic-approval list.
- Configuration uses the existing nested transport format, confirmed against the installed Cline extension. Existing entries were compared after the update and preserved.
- A timestamped backup was created beside the settings file. It contains the same secrets as the original; protect it and never commit it.

Verification completed using an MCP client, independently of Cline's UI:

| Check | Result |
| --- | --- |
| Playwright initialize/list tools | Passed; 25 tools |
| Playwright browser launch and about:blank navigation | Passed |
| MarkItDown initialize/list tools | Passed; 1 tool |
| MarkItDown local smoke-text conversion | Passed |
| Cloudflare documentation initialize/list tools | Passed; 2 tools |
| GitHub/observability authenticated connectivity | Not tested; intentionally disabled |

Verification script: `%USERPROFILE%/.cline/mcp-tools/verify.py`. Run with `%USERPROFILE%/AppData/Roaming/uv/tools/markitdown-mcp/Scripts/python.exe`.

MarkItDown emits a missing-ffmpeg warning for optional audio conversion; the local text smoke test passed. PDF/Excel source verification is still a separate task, not completed by this setup.

Open Cline's MCP panel and refresh/restart connections to confirm tool discovery in the host. If entries do not appear, use Configure MCP Servers to check that the host is reading the requested settings file; no alternate configuration was modified. Enable credentialed servers only after completing account setup. Do not paste tokens into chat.

## Safety and operating procedure

- Review calls; do not auto-approve production mutations.
- Do not send original bills, account identifiers, or secrets to remote documentation tools.
- MarkItDown runs with the local user's access rights; STDIO does not create a filesystem sandbox.
- Use narrow credentials and staging before production.
- Pin local package versions; deliberately review upgrades.
- MCP exploratory checks supplement committed scripts/tests, not replace them.
- Browser/remote login may require user interaction; configuration validation alone does not establish authenticated connectivity.
- Verify which configuration file Cline's MCP settings UI actually opens; IDE and CLI settings locations can differ.

Official references:

- https://github.com/microsoft/playwright-mcp
- https://github.com/microsoft/markitdown/tree/main/packages/markitdown-mcp
- https://github.com/cloudflare/mcp-server-cloudflare
- https://github.com/github/github-mcp-server/blob/main/docs/installation-guides/install-cline.md
- https://github.com/cline/cline/blob/main/docs/mcp/mcp-overview.mdx