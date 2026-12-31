# BeanLedger

## Pull requests

- Start each independent change from the latest `main` so it can be tested,
  reviewed, and merged on its own.
- Stack a pull request only when it needs code from another unmerged PR.
  Link the prerequisite PR in the description and explain the dependency
  and merge order. Shared files or potential merge conflicts alone do not
  justify stacking.
- Flag likely conflicts in the PR description. Once one PR lands, merge
  the updated `main` into the other branch, resolve conflicts while
  preserving both changes, and rerun CI.
- Keep review fixes in new commits. Don't rewrite history during review
  unless a reviewer asks, for example to unstack a PR.
- During review, check the diff against `main` for unrelated unmerged work.
  If you find any, ask the author to move just the intended changes onto
  the latest `main` and rerun CI.
