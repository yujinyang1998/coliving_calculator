---
name: insecure-defaults
description: Review authentication, configuration and access defaults for fallback secrets, fail-open behavior, debug leakage and permissive access.
---

## Cline/project adaptation (local modifications)

Follow the user's current Plan/Act mode and approval boundaries. Use available Cline
file/search/command tools in place of Read/Grep/Glob/Bash; use Windows-compatible
commands and absolute paths. Run only reviewed commands against authorized local or
staging targets. No upstream hooks, agents, or automatic execution are installed.
References to other skills/agents are optional: if unavailable, perform the described
analysis directly and report the limitation. Do not install extra skills implicitly.
Resolve {baseDir} to this skill directory. Use confirmed project dependencies only.
Do not disclose bills, tenant data, secrets, tokens, or private package names to remote
services. Redact diagnostics. Reports are advisory, not proof of security.
Do not delete or revert existing user work to satisfy a test-first instruction.
Only change files in Act mode; in Plan mode report findings in the response.
Read supporting scripts before running them. Bash examples require explicit adaptation
on Windows. Tool allowlists in upstream metadata are not enforced security controls.

# Insecure defaults — Cline adaptation

Derived from the pinned Trail of Bits insecure-defaults plugin and reference corpus.
The Claude Workflow pipeline is not installed or invoked. This is a manual review
adaptation, not a claim of equivalent automated coverage.

1. Confirm scope and inspect the local references directory.
2. Read the relevant category guidance: fallback-secrets, default-credentials,
   fail-open-security, weak-crypto, permissive-access, and debug-features.
3. Search configuration and code for candidates using read-only local tools.
4. Trace each candidate to a reachable security decision. Attempt to refute it by
   checking validation, production configuration, call sites, and tests.
5. Distinguish fixtures/examples from deployed behavior. Never print discovered secrets.
6. Report confirmed findings, refuted candidates, unassessed paths, evidence and fixes.
7. Do not claim absence of vulnerabilities from absence of matches. No live exploit
   requests or production changes without explicit scope and authorization.
