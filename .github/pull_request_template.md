## Summary
What changed and why?

## Type of Change
- [ ] feat
- [ ] fix
- [ ] docs
- [ ] chore
- [ ] refactor
- [ ] test

## Scope
Main areas touched:
- [ ] data
- [ ] ui
- [ ] docs
- [ ] ci
- [ ] automation

## Instructions
How can a reviewer run and verify this change locally? Pick the stack(s) touched:

Node (see `CONTRIBUTING.md` for the full gate list):

```bash
pnpm install && pnpm build
pnpm -r typecheck && pnpm -r lint
pnpm test            # add pnpm test:integration with DATABASE_URL for DB suites
```

Python (from `apps/python/`, creates a venv if none exists):

```bash
python -m venv .venv && source .venv/bin/activate   # Windows: .venv\Scripts\Activate.ps1
pip install -r requirements.txt
streamlit run app.py
```

Add any issue-specific checks, env vars, or compile/test commands here.

## Validation
How was this tested?
- [ ] local run
- [ ] CI checks
- [ ] manual QA

## Screenshots (if UI)
Before / after screenshots or short notes.

## Risks
Any behavior changes, migrations, or known limitations.

## Checklist
- [ ] Conventional commit messages used
- [ ] README/docs updated (if needed)
- [ ] `CHANGELOG.md` updated for user-visible release changes
- [ ] No secrets added
- [ ] Ready for review
