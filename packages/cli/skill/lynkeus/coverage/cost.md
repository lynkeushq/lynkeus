# Cost: models, forks and briefs

The model and how the work forks are the person's choice; these are suggestions.

- Every token in the context is read again on each call: in long coverage sessions, cache reads are most of the bill. Keep the main context short: screens as text (`screen`), one-call jobs with `brief`, `why` after a failure instead of reading logs.
- Fork by area of the app, each fork in a fresh context with a short brief, not the whole conversation: its area and folder, the rules (walked screens only, data never blocks, never weaken a check, no global state outside `exclusive` cases, do not edit the config), and what to return (cases written, screens walked, each screen left with what was tried). Forks do not inherit rules you did not write in the brief.
- A cheaper model walks screens, writes plain flows and runs suites well; a stronger one pays off for building data context and diagnosing failures. Clients with subagents have `lynkeus-runner` and `lynkeus-setup` on a smaller model.
- The lead re-runs every fork's cases on the targets before counting them.
- Settle `build.env` before forking: changing it bundles every target again.
- More `jobs` than cores runs slower.
- To see a screen mid-case, `app.dump` there: a check made to fail costs a failed run each time, and its scroll can close the sheet. Add it to fork briefs.
