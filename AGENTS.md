# BeanLedger

## Pull requests

- Use one branch per independent change, starting from the latest `main`.
- Stack PRs only when one needs code from another. Link the prerequisite
  and explain why. Ask authors to unstack unrelated changes during review.
- If a PR conflicts with `main`, merge `main` into the branch, resolve the
  conflicts, and rerun CI.
- Add review fixes as new commits. Don't rewrite history during review
  unless a reviewer asks.
