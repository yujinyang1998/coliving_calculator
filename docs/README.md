# Documentation map and maintenance

Each topic has one authoritative document. Link to detailed policies instead of
copying status lists, setup procedures or test counts into multiple documents.

| Document | Owns |
| --- | --- |
| [Cline guide](../CLINE.md) | Agent development guardrails; loaded through the project rule pointer |
| [Project plan](PROJECT_PLAN.md) | Scope, priorities, requirements, milestones and unresolved decisions |
| [Engineering plan](ENGINEERING_PLAN.md) | Architecture, migration policy and verification strategy |
| [Settlement plan](SETTLEMENT_PLAN.md) | Dates, charges, bill payers, reimbursements and persistence semantics |
| [Implementation status](IMPLEMENTATION_STATUS.md) | Actual capabilities, integration gaps and recorded test evidence |
| [Cloud setup](CLOUD_SETUP.md) | Local and hosted provisioning/deployment procedures |
| [MCP setup](MCP_SETUP.md) | Tool purposes, access safeguards and historical installation evidence |
| [Skills setup](SKILLS_SETUP.md) | Inventory, adaptations, provenance and maintenance |
| [WeChat tooling](WECHAT_TOOLING.md) | Deferred tool-installation and account-session history |
| [WeChat development](WECHAT_DEVELOPMENT.md) | Deferred client build/runtime troubleshooting evidence |

The root README is a short entry point and command guide. Skills are operational
checklists, not alternative product roadmaps; pinned third-party guidance is not
rewritten to match every product change.

## Updating records

- Keep proposed policy, implemented behavior and verified behavior distinct.
- Record verification command, date, scope, result and revision where available.
- Label historical records whose dates or revisions cannot be recovered; never invent them.
- Credential status and local login are observations at a point in time, not permanent facts.
- Preserve intentional distinctions: signed workbook credits versus unsupported settlement
  refunds, and display-rounded room totals versus reconciled individual payable cents.
- Keep private fixtures, bill contents, tokens and account identifiers out of documentation.
- Safety reminders may repeat beside dangerous commands; detailed procedures should not.

The documentation cleanup did not rerun application/browser tests, create a hosted
database or verify current account authorization. The keyword inventory script is
not a semantic consistency or comprehensive Markdown-link validator.