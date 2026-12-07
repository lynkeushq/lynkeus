# Randomness: screens that change between seeded runs, and a unique value in a case

A screen that still changes between seeded runs on an attached device usually draws from `Math.random` or `Date.now()` itself (a picked image, a generated id). Grep the app for them; deriving the value from data (a hash of an id) makes it stable for users too.

## A unique value in a case

For a value the backend must not have seen (an email, a username), write `{{random.letters}}` or `{{random.digits}}` (six of each): `email: "qa-{{random.letters}}@example.com"`. Each use draws a new value; to type a value and check it later, name it: `{{random.letters.title}}` (or `digits.<name>`) is one value for the whole case, macros included. With a seed (`--seed`, `LYNKEUS_SEED`) they repeat run to run, so a backend that keeps them needs the case's teardown to delete what it made, or a run without a seed.
