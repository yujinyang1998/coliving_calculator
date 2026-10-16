# Deferred reference — WeChat calculator development

WeChat is not a current priority or release gate. Retain this historical setup and
build evidence for optional future support. Use uni-app web development now and
prioritize business logic and database persistence; see [project plan](PROJECT_PLAN.md). The undated
results below are historical, not the current application-wide implementation status.

This document owns historical client build/runtime evidence. Tool installation is
in [WeChat tooling](WECHAT_TOOLING.md); current capabilities are in
[implementation status](IMPLEMENTATION_STATUS.md). No checks were rerun during cleanup.

## Historical prototype scope

The uni-app client shares the existing pure calculation engine. It provides bill
amounts and explicit multipliers, resident attendance, combined room results,
validation messages, allocation-rule disclosure, and reset to synthetic example.
No authentication, persistence, cloud calls, document uploads or publication exist.
Results are display-rounded, not reconciled payable amounts. Date-derived attendance
and rent-weighted allocation remain outside this Excel-compatible prototype.

## Build

From the repository root:

```text
npm ci --prefix apps/client --ignore-scripts
npm run build:weixin --prefix apps/client
npm run build:web --prefix apps/client
npm test
npm run verify:workbook
```

The workbook comparison requires private local fixtures and is not a substitute for
independent bill reconciliation. Do not upload those fixtures to WeChat.

Import this generated directory in WeChat Developer Tools:

```text
<repository>\apps\client\dist\build\mp-weixin
```

The manifest uses touristappid for the local prototype. Use an authorized registered
AppID for account-dependent features and device/release workflows; never put AppSecret
in the client. Sign into Developer Tools personally and enable its automation/service
port before attempting MCP automation. No credentials were configured here.

## Historical verification snapshot (execution date/revision not recorded)

- Application tests: 11 passed.
- Private workbook cached-result comparisons: all 20 passed.
- WeChat production compilation: passed.
- Web production compilation: passed.
- MCP direct launch: reproduced underlying `spawn EINVAL` on Node 24.16.0 when
  spawning the installed Windows batch CLI without a command shell.
- Explicit `cmd.exe` launch gets past process creation but the CLI then fails with
  `ENOENT` while opening its user-profile `Default/.cli` file. Opening the installed
  GUI and retrying did not resolve this. Profile/login/service-port readiness remains
  unverified; the missing profile's cause has not been established.
- Simulator interactions and physical Android/iOS tests: not verified.

Before acceptance, test every amount and multiplier input, attendance edits, blank and
invalid values, negative credits, zero denominators, rules toggle, reset, error recovery,
combined master-room output and rounding warning. Confirm the synthetic baseline total
is 167.00 and test narrow layouts, keyboard behavior and scrolling on real devices.
The engine uses BigInt; successful compilation alone does not prove target-device
runtime compatibility. Verify representative WeChat devices before release.

## Toolchain notes

The pinned uni Vite plugin requires Vite 5.2.8 exactly; installation with 5.4.21
failed peer resolution. The config handles the plugin's CommonJS default export in
the ESM project. No force/legacy-peer-deps override was used.

Installation warned that vue-i18n 9 and transitive phin packages are deprecated.
Dependency security review and a supported upgrade path remain release prerequisites;
this prototype is not production-ready. Keep any development server local-only.

## Launch diagnostics

`node tools/diagnose-wechat-launch.cjs` reproduces the direct-spawn failure without
changing Developer Tools configuration. `node tools/diagnose-wechat-launch.cjs --launch`
attempts shell-based automation launch and writes output under the ignored private
verification directory. It does not modify the installed MCP or Developer Tools files.
Once the CLI initializes successfully, connect the MCP to `ws://127.0.0.1:9420`.
Do not manufacture internal profile files to bypass initialization. Confirm normal GUI
startup, personal sign-in, project import and service-port settings first.