# BeanLedger

## Pull requests

- Start each independent change from the latest `main` so it can be tested,
  reviewed, and merged on its own.
- Stack a pull request only when it needs code from another unmerged PR.
  Link the prerequisite PR in the description and explain the dependency
  and merge order. Shared files or potential merge conflicts alone do not
  justify stacking.
- During review, check the diff against `main` for unrelated unmerged work.
  If you find any, ask the author to move just the intended changes onto
  the latest `main` and rerun CI.
