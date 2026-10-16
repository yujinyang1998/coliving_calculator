"""Install reviewed upstream snapshots from local clones; no network or script execution."""
import hashlib
import json
import re
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SOURCES = Path.home() / '.cline' / 'skill-sources'
DEST = ROOT / '.cline' / 'skills'
SPECS = [
    ('frontend-design', 'frontend-design', 'frontend-design', 'https://github.com/Junaid-PK/frontend-design-skill', '5623a21235aa7949b3968dd48f54e147d31ce2b2', 'Apache-2.0'),
    *[(n, 'superpowers', 'skills/' + n, 'https://github.com/obra/superpowers', 'bb92a77741419a4ab5f06e711a283343f1ada0c3', 'MIT') for n in ('test-driven-development', 'systematic-debugging', 'verification-before-completion')],
    *[(n, 'trailofbits', 'plugins/' + n + '/skills/' + n, 'https://github.com/trailofbits/skills', '442fc9d6c89b1e937e6f7a477e7071ea75fcbea4', 'CC-BY-SA-4.0') for n in ('property-based-testing', 'sharp-edges', 'differential-review', 'supply-chain-risk-auditor')],
    ('insecure-defaults', 'trailofbits', 'plugins/insecure-defaults', 'https://github.com/trailofbits/skills', '442fc9d6c89b1e937e6f7a477e7071ea75fcbea4', 'CC-BY-SA-4.0'),
]
GUIDANCE = '''## Cline/project adaptation (local modifications)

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

'''
MINIMAL = '''## Minimal calculator UI contract

Use one system-font family with Chinese/English fallbacks, neutral surfaces, dark
readable text, and one action color. No gradients, decorative illustrations, entrance
animations, marketing sections, confetti, or unnecessary charts. Use labelled fields,
compact tables on wide screens and stacked rows on phones. Show validation, save,
conflict, and publication states. Collapse advanced allocation settings. No visual-only
dependencies. Keep calculations out of components. Prioritize accessible focus, contrast,
keyboard operation and clear totals over visual novelty. Do not invent product policies.

'''
INSECURE = '''---
name: insecure-defaults
description: Review authentication, configuration and access defaults for fallback secrets, fail-open behavior, debug leakage and permissive access.
---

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
'''

def main():
    for name, repo, rel, url, revision, license_name in SPECS:
        base = SOURCES / repo
        actual = subprocess.check_output(['git', '-C', str(base), 'rev-parse', 'HEAD'], text=True).strip()
        if actual != revision:
            raise RuntimeError('Unexpected source revision: ' + repo)
        if (DEST / name).exists():
            raise RuntimeError('Refusing overwrite: ' + name)
        if not (base / rel).is_dir():
            raise RuntimeError('Missing source: ' + rel)
    manifest = []
    for name, repo, rel, url, revision, license_name in SPECS:
        base, target = SOURCES / repo, DEST / name
        if name == 'insecure-defaults':
            target.mkdir(parents=True)
            shutil.copytree(base / rel / 'references', target / 'references')
            (target / 'SKILL.md').write_text(INSECURE, encoding='utf-8')
        else:
            shutil.copytree(base / rel, target, ignore=shutil.ignore_patterns('agents', '__pycache__', '.pyc'))
        skill = target / 'SKILL.md'
        text = skill.read_text(encoding='utf-8')
        parts = text.split('---', 2)
        header = re.sub(r'^(allowed-tools|effort):.*\n?', '', parts[1], flags=re.M)
        text = '---' + header.replace('Codex', 'Cline') + '---\n\n' + GUIDANCE
        if name == 'frontend-design':
            text += MINIMAL
        if name == 'supply-chain-risk-auditor':
            text += ('Network collector sends package names/versions to external registries and advisory services. '
                     'Obtain approval before any private dependency metadata leaves the machine. '
                     'No application dependency audit is possible until manifests exist.\n\n')
        text += parts[2].lstrip()
        skill.write_text(text, encoding='utf-8')
        shutil.copy2(base / 'LICENSE', target / 'LICENSE')
        for notice in base.glob('NOTICE*'):
            shutil.copy2(notice, target / notice.name)
        provenance = (f'# Provenance\n\nSource: {url}\nCommit: `{revision}`\nSource directory: `{rel}`\n'
                      f'License: {license_name}; retained in LICENSE.\n\n'
                      'Local modifications: Cline/Windows guidance, removed client-specific frontmatter, '
                      'privacy and non-destructive safeguards; minimal UI brief for frontend-design; '
                      'manual workflow for insecure-defaults. Agents and plugin hooks not installed. '
                      'Other supporting resources retained. Adapted Trail of Bits material remains CC-BY-SA-4.0.\n')
        (target / 'PROVENANCE.md').write_text(provenance, encoding='utf-8')
        hashes = {p.relative_to(target).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
                  for p in sorted(target.rglob('*')) if p.is_file()}
        manifest.append(dict(name=name, source=url, commit=revision, source_directory=rel,
                             license=license_name, files=hashes))
    (ROOT / '.cline' / 'skills-lock.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
    print('Installed', len(manifest), 'pinned upstream skills; no supporting scripts executed.')

if __name__ == '__main__':
    main()