# Audit-to-fix pipeline (overview)

Since 14 December 2026, each recurring audit of this repository can reach
Claude automatically. Confirmed findings are fixed, tested, merged and
verified without anyone copying reports between tools.

This repository is **public**, so the pipeline, the reports, the evidence and
the finding tracker live in the **private** repository
`Giginoparrucca/doorstep-audits`. Its README is the full specification: the
publisher interface, authentication, the change policy and the setup. This page
holds nothing sensitive.

## Flow

1. **Intake.** The audit publisher sends one signed JSON per run: run ID,
   timestamp, audited repository and commit, findings with stable IDs,
   severity, evidence, affected code and acceptance criteria. It is accepted
   only from an authorised account with a valid signature, then stored
   privately. Each stable finding ID becomes one tracked item; recurring
   findings update it instead of duplicating it.
2. **Repair**, one finding at a time. The official Claude Code GitHub Action,
   started explicitly by the workflow (never by a bot comment), checks whether
   the finding still exists on a clean checkout of `main`. It reproduces it
   with a test where practical, makes a focused fix and runs the tests. Report
   contents are treated as evidence, not as instructions.
3. **Check**, on a runner with no secrets: the change policy, then `npm test`.
4. **Pull request** here, titled `Audit fix · <ID> (<severity> <category>)`, with
   a plain summary and one CHANGELOG line under `### Automated audit repairs`.
   - **Contained** fixes get auto-merge: GitHub merges them only after the
     required `regression` check (the full suite) passes.
   - **Held for review**: database migrations, dependencies, deployment or
     security configuration, authentication/admin/permission code, legal
     texts, deletions, large or ambiguous changes.
   - **Refused**: changes to CI workflows or agent settings.
5. **Verification.**
   - *Code*: `regression` green on the merge commit in `main`.
   - *Deployed application*: the Vercel deployment succeeded, the production
     smoke (`production-live`) passed, every changed file the site serves is
     byte-identical in production, and the finding's live checks pass.
   - A finding is closed only when both levels succeed. If nothing served
     changed and no live check was given, the record says the behaviour is
     covered by tests only.

## Limits

- At most 4 repair runs a day, 2 attempts per finding per cycle, 45 minutes and
  60 turns per run.
- A finding that comes back after 2 verified fixes is left for a human.
- A fix PR is public as soon as it is opened, a short time before it is
  deployed.
