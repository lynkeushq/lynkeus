# Cost: turns, models and context

The model is the person's choice; these are suggestions.

- What costs is the number of turns: each reads the whole context again, and in long sessions those reads are most of the bill. Send every call that does not wait for another in one turn: several `case_run`, `guide` or `map_show` calls, one shell command that reads five files, the cases of an area written together and run in one `case_run` with `files`.
- Keep the context short: screens as text (`screen`), one-call jobs with `brief`, `why` after a failure instead of reading logs.
- A cheaper model walks screens, writes plain flows and runs suites well; a stronger one pays off for building data context and diagnosing failures. Clients with subagents have `lynkeus-runner` and `lynkeus-setup` on a smaller model.
- More `jobs` than cores runs slower.
- To see a screen mid-case, `app.dump` there: a check made to fail costs a failed run each time, and its scroll can close the sheet.
- Splitting an app among subagents: the `split` section of this topic.
