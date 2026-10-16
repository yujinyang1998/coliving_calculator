# Deferred reference — WeChat tooling setup

No WeChat setup is required for current development. This file preserves historical
installation notes only. Focus on responsive web and future mobile apps using uni-app,
with billing logic and database persistence first. Do not resume these setup steps
unless WeChat work is explicitly requested. Existing tools are not removed or disabled.

## Installed desktop tools

WeChat Developer Tools 2.02.2609231 was installed using the winget package
Tencent.WeixinDevTools. Package metadata identified Tencent's qq.com installer and
SHA-256 9f5945b190106d0a2553b1637abfd3e75b92b42c4c7d7bf4d43bdac19e060aa1.
The installed version was independently confirmed through winget and the Windows
uninstall registry. No hash-verification bypass was used.

Location: `C:\Program Files (x86)\Tencent\微信web开发者工具`.

## Automation MCP: configured after explicit user request

Update: installed the missing build dependency TypeScript 5.9.3 with lifecycle scripts
disabled; build succeeded. A stdio MCP handshake and tool discovery succeeded, returning
nine tools (session management, usage guide, JavaScript execution, snapshot, tap, type,
and screenshot). Enabled `miniprogram-automator` in the user's Cline MCP settings with
an empty autoApprove list and a timestamped backup. Existing entries were verified
unchanged. No default project, login credential, or AppSecret was configured.
Dependency advisories described below remain unresolved. A live Developer Tools
session and mini-program interactions have not been verified. Refresh Cline's MCP
connections if the new tools do not appear.

### Initial inspection history

Source cloned to `%USERPROFILE%\.cline\mcp-tools\miniprogram-automator-source`:
`https://github.com/liqiha0/miniprogram-automator-mcp`
at commit `e5221591ccc4844a0403488a086f3fabf03b9275` (package 0.1.1, MIT).

Dependencies were downloaded with lifecycle scripts disabled. A local npm lockfile
was generated. The reviewed server uses stdio and exposes general JavaScript execution;
it should never receive automatic approval or be treated as a sandbox.

At the initial inspection, installation was incomplete: the build failed because TypeScript was absent. Production
dependency audit reported 10 affected package entries: 6 moderate, 1 high, 3 critical.
These include inherited findings in the automator's image-processing dependency tree;
counts are affected package entries, not ten independently exploitable vulnerabilities.
Reachability has not been assessed. No forced audit fix or downgrade was applied.
This is a preliminary source/build/advisory inspection, not a full supply-chain audit.

At the initial inspection the MCP was not configured. The later explicit installation
request resulted in the update above; no logged-in WeChat session was accessed.

## Future user actions (only if WeChat work resumes)

1. The user subsequently reported successful Developer Tools login. Re-check session
   validity if work resumes; reported login does not establish successful automation.
2. Prepare a mini-program AppID and appropriate developer access. Do not share passwords,
   QR login credentials, or the AppSecret in chat.
3. Enable local service-port access only when the reviewed automation integration is ready.
4. Keep a phone available for preview QR scanning and real-device testing.

The uni-app client now exists; the original unscaffolded status is obsolete. Recorded
build evidence does not establish live mini-program compatibility. If work resumes,
reassess dependencies and automation before use; no current delivery work depends on it.