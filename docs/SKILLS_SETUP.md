# Project-local development skills

Apply these skills to business logic first: bill data/dates, eligible days, costs,
member/household totals, payer reimbursements and database correctness. Use the UI
skill for a minimal responsive uni-app webpage/mobile interface. WeChat is deferred.
Pinned, locally adapted third-party guidance is not a product roadmap and is
preserved during product-documentation updates. Installation adaptations are listed below.

Installed under the workspace's `.cline/skills` directory: nine pinned upstream
skills and four project-authored skills. No MCP settings, credentials, global skills,
application dependencies or production resources were changed.

## Inventory

| Skill | Source / purpose |
| --- | --- |
| frontend-design | Junaid-PK; minimal utility-app UI, with local design brief |
| test-driven-development | obra/superpowers; failing test before implementation |
| systematic-debugging | obra/superpowers; investigate root cause |
| verification-before-completion | obra/superpowers; fresh evidence before completion claims |
| property-based-testing | Trail of Bits; domain invariants and independent oracles |
| sharp-edges | Trail of Bits; misuse-resistant API/configuration review |
| differential-review | Trail of Bits; security-focused change review |
| insecure-defaults | Trail of Bits references; locally adapted manual Cline workflow |
| supply-chain-risk-auditor | Trail of Bits; dependency metadata/advisory review |
| coliving-architecture | Project-authored; calculation/UI/persistence boundaries |
| household-security-review | Project-authored; household isolation and authorization |
| database-change-review | Project-authored; migration and data-preservation checks |
| billing-fixture-verification | Project-authored; private workbook/bill verification |

The previously proposed Anthropic/Vercel UI skills and other UI alternatives are
not installed. Document upload and OCR remain deferred.

## Provenance and licensing

Exact revisions and SHA-256 hashes of all vendored files are recorded in
`.cline/skills-lock.json`. Each upstream skill retains LICENSE and PROVENANCE.md.

| Source | Pinned commit | License |
| --- | --- | --- |
| Junaid-PK/frontend-design-skill | 5623a21235aa7949b3968dd48f54e147d31ce2b2 | Apache-2.0 |
| obra/superpowers | bb92a77741419a4ab5f06e711a283343f1ada0c3 | MIT |
| trailofbits/skills | 442fc9d6c89b1e937e6f7a477e7071ea75fcbea4 | CC-BY-SA-4.0 |

Local adaptations to Trail of Bits material retain CC-BY-SA-4.0. Preserve notices
and attribution when sharing skills. These are third-party skill materials, not
a selection of a license for the application itself.

## Adaptations and limitations

- Added Cline/Windows tool mapping and Plan/Act boundaries to each upstream entry point.
- Removed agent-specific allowed-tools/effort frontmatter; no plugin hooks or agents installed.
- Preserved supporting references and example scripts; installation did not execute them.
- Added privacy, non-destructive testing and redacted-diagnostic safeguards.
- References to unavailable agents/skills are optional; perform analysis directly and report gaps.
- The current insecure-defaults plugin depends on Claude's Workflow tool. Its reference
  corpus is retained with a manual candidate/refutation/report workflow, not the automated pipeline.
- The supply-chain collector performs network requests with package metadata and may use gh
  credentials. Review scripts and obtain approval before transmitting private dependency names.
- Bash helper scripts are not Windows-native. Adapt commands deliberately, never run blindly.
- Source entry points and selected executable paths were inspected. This is not a comprehensive
  security audit of all supporting code or a guarantee of skill output quality.
- Differential review needs a real baseline. The workspace was not a Git repository at install
  time; no Git initialization, commit or remote creation was performed.

## Activation

Cline's documented project skill location is `.cline/skills`, with one SKILL.md per
skill directory. Open the Skills tab in Cline's rules/skills panel to confirm discovery
and enable desired skills; reload the VS Code window if needed. Actual UI activation
has not been verified by the installation script. Global same-name skills can take
precedence; avoid conflicting global installations.

Documentation source: `https://github.com/cline/cline/blob/main/docs/customization/skills.mdx`

## Verification and maintenance

From the workspace run:

```cmd
python tools\skills\verify_skills.py
```

Checks: expected skill inventory, frontmatter fields, vendored-file hashes, local
links from SKILL.md, and Python syntax. These checks do not execute audits, certify
Cline activation, check every prose reference, or validate the calculator.

The install script in tools/skills records the reviewed source selection and adaptations.
It uses local clones under the user's `.cline/skill-sources` directory, verifies commits
and refuses to overwrite existing skills. It is not an automatic updater.

For updates: review upstream diffs and licenses, stage new copies separately, retain local
adaptations, inspect scripts and references, update provenance/hashes deliberately, and rerun
verification. Do not silently track latest branches or regenerate hashes to hide changes.