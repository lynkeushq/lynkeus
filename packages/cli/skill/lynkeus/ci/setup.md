# Set up CI on pull requests: ci_setup

`ci_setup` (CLI `lynkeus ci setup`) answers a plan: the CI it found, what each pull request would run, the runner, about how long, whether a backend is needed, and the secrets with the commands that set them. Show it to the person; call it with `write: true` only after they agree.

- Writes `.github/workflows/lynkeus.yml`: `lynkeus ci --affected`, the run as an artifact, and one comment updated per push (what broke and which change caused it, expected vs on screen, steps, how to reproduce). Existing files are left alone.
- A plan that starts with `⚠ … would fail at install` names a version CI's registry lacks; `write` refuses until it is published or the app depends on one that is.
- Other CIs (GitLab, CircleCI, Bitrise, EAS): it says what to add; adding it is theirs.
- Secrets: give the person the commands. Never ask for, read or print a value.
- Report links, failure pictures and the GIF before a failure need runs pushed (`reports` setup, `report.push.ci`); whether films and GIFs are kept depends on the organization's plan.
- `base_frames: true` (ask first: one more job per merge) shows a failure beside the same step on the default branch.
- `status` says whether CI runs the cases and how the last run ended (with `gh`).
