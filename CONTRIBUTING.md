# Contributing

Thanks for helping improve **develop-chatbot**. Anyone can read, clone, install and use this skill under the MIT licence. Changes reach the repository only through a pull request that the owner reviews and merges.

## How access works

| You want to | What to do | Needs permission? |
|---|---|---|
| Use the skill | `git clone https://github.com/niharika-dhande/develop-chatbot ~/.claude/skills/develop-chatbot` | No |
| Get updates | `git -C ~/.claude/skills/develop-chatbot pull` | No |
| Report a bug or suggest an idea | Open an issue | No |
| Change something | Fork, make a branch, open a pull request | Merged only after owner review |
| Push to this repository | Not possible without collaborator access | Yes |

The `main` branch is protected: no direct pushes, no force pushes, no deletion, and every pull request needs an approving review from the code owner.

## Making a change

1. Open an issue first for anything larger than a typo, so we can agree on the approach.
2. Fork the repository and create a branch: `git checkout -b fix/short-description`.
3. Keep the change focused. Follow the existing style: plain English, short sentences, no invented numbers.
4. If you touch the reference implementation, check a fresh scaffold:
   ```bash
   node scripts/scaffold.mjs --dest /tmp/cb-test --tenant test --site-url https://example.com
   cd /tmp/cb-test && npm install && npm run typecheck && npm run build
   ```
5. Open a pull request against `main` and fill in the template.

## What gets accepted

- New connectors that follow `references/connectors.md` (read-only credentials, access lists captured, deny by default).
- Fixes to the pipeline, checks, evals or docs that keep the nine non-negotiables in `SKILL.md`.
- Clearer explanations and diagrams.

Changes that weaken a guardrail, a governance control or an eval gate are not accepted without a strong reason in the issue.

## Security

Do not report security problems in a public issue. Use **Security → Report a vulnerability** on the repository page.
