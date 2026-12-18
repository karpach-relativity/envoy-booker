# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A Playwright script that books the user's Envoy desk (dashboard.envoy.com) on the day that just
opened in Envoy's rolling window. It runs from Windows Task Scheduler on the user's laptop. There is
no Envoy API key: everything goes through the web UI, using a persistent Edge profile the user
signed into by hand.

## Ground rules

- **Never run `book.mjs` (other than `--list-targets`) or `login.mjs` yourself.** They act on the
  user's real Envoy account and can book or change real desks. The org also blocks
  dashboard.envoy.com in Claude's built-in browser, so don't open it there or work around the block.
  Ask the user to run the command with `--headed`, then read the logs and screenshots in `logs/`.
- `profile/` holds the user's Envoy session cookies. Don't read it, copy it or commit it.
  `config.local.json` (the user's own desk settings), `logs/` and `node_modules/` are git-ignored too.
- npm installs come from the company Artifactory registry (set in `~/.npmrc`). An `E401` from
  `npm install` means the user's Artifactory token expired, not that the project is broken. The
  user renews the token themselves.

## Commands

The project has no build, lint or test suite. To check a change without touching Envoy:

```powershell
node --check book.mjs                                   # syntax check
node book.mjs --list-targets --today 2026-12-03         # which days a run on that date would book
```

`--list-targets` exits before Playwright is imported, so it works even when `npm install` hasn't been run.

These commands are for the user to run (they need the signed-in profile):

| Command | What it does |
|---|---|
| `npm run setup` | Asks for desk, backup desk and floor, and saves them to `config.local.json` |
| `npm run login` | Runs setup first if no desk is set, then opens a headed Edge window on the profile so the user can sign in with SSO/MFA. The window closes itself once "Your schedule" shows |
| `npm run dry-run` | Finds the target days and outlines their buttons in red. Clicks nothing |
| `node book.mjs --test-desk --date YYYY-MM-DD --headed` | On a day that is Approved but has no desk: opens the picker, finds the desk, then clicks Cancel |
| `node book.mjs --date YYYY-MM-DD --headed` | Really books that one day |
| `npm run record` | Playwright codegen against the profile, for finding selectors |
| `.\register-task.ps1` (`-Remove`, `-At HH:mm`) | Registers or removes the scheduled task |

Exit codes: `0` everything booked, `1` something wasn't booked, `2` sign-in expired and the user chose "Not now", `3` no desk set up.

## How it fits together

- **Config has two layers.** `config.json` holds the team's shared settings and is in git.
  `config.local.json` holds each person's own settings and is git-ignored. `loadConfig` in `lib.mjs`
  merges them, with the local file winning, and builds `cfg.desks` from the local `desk` and
  `backupDesk`. `setup()` prompts for desk, backup desk and floor when no desk is set (or always,
  via `npm run setup`) and writes the local file. When stdin isn't a TTY, as in the scheduled
  task, it throws `NotSetUp` instead; `book.mjs` then shows a dialog and exits with code 3.
  `--list-targets` skips setup. The keys:
  - `desk` / `backupDesk` are the desks to try, in that order.
  - `floor` is the floor to pick in the desk dialog. The shared value is the team default.
  - `bookDays` limits booking to Wed/Thu.
  - `daysAhead` is how far ahead the newly opened day is. It was measured as 41: on Mon Nov 30 2026 the furthest bookable day was Sun Jan 10.
  - `catchUpDays` controls catch-up for missed runs.
- **`register-task.ps1`** applies the same local override and refuses to register a task while no
  desk is set. It works out the task's run days as `bookDays − daysAhead` (mod 7). With 41, it
  runs Thu/Fri at 00:05. The task uses WakeToRun and StartWhenAvailable and an Interactive logon, so
  it only runs while the user is signed in. Its time limit is 7 days with `MultipleInstances
  StopExisting`, because a run can sit on an unanswered dialog; the next run replaces it.
  **Re-register the task after changing `daysAhead`, `bookDays` or the task settings.**
  The user's laptop can only hibernate (Device Guard disables S3), and they keep wake timers
  off on battery on purpose (laptop in a backpack). Don't turn them back on.
- **`lib.mjs`** loads the config and resolves `profileDir`. It also handles logging: `log()` writes to
  both the console and a timestamped file in `logs/`, and `screenshot(page, name)` saves a
  full-page screenshot next to it. `askUser(text, buttons)` shows an always-on-top WinForms window
  through Windows PowerShell and resolves to the clicked label (text goes in through env vars).
  `signIn(cfg)` opens a headed Edge on the profile and closes it once "Your schedule" shows;
  `login.mjs` and `book.mjs` both use it.
- **`book.mjs`** does the booking:
  1. `pickTargets` chooses the days to book. The first is today + `daysAhead`, if that day is a
     book day. Then come catch-up days: book days in the previous `catchUpDays` days.
     `--date` replaces all of that with a single day. Dates are local time.
  2. `processDay` treats each day row as a state machine, keyed by the row's action button:
     - **Schedule** (open): click it, then poll until the row shows **Book desk**.
     - **Book desk** (Approved, no desk): open the desk picker.
     - **View desk** (desk booked): nothing to do.

     `readDays` finds day rows by those button names. It climbs from each button to the nearest
     ancestor whose text has a `Wed 13`-style label, and scrolls until the lazy-loaded list stops
     growing.
  3. `bookDesk` takes over in the "Choose a desk" dialog:
     - It checks that the dialog text includes the target date (`Dec 24, 2026` format).
     - `chooseFloor` switches the floor, which defaults to another floor such as 20th. Envoy only lists floors that have free desks.
     - `findDesk` finds the desk on the map. It first tries attribute selectors, then falls back to hovering each marker until a tooltip with the desk name appears.
     - It clicks the desk and waits for the dialog's **Book desk** button to become enabled.
  4. It reloads the page and checks that the row reads `Desk <name>, ... • All day`.
- Only the newly opened day is retried (`attempts` × `retryDelaySeconds`), because it may open a few
  minutes late. Catch-up days get one try. All problems are collected into a single `askUser`
  window. On `SignInNeeded`, `runTargets` stops and the window offers **Sign in and book**:
  `signIn`, then the same targets again, looping until it works or the user picks **Not now**
  (exit 2).

## What has been verified

Real runs have confirmed these steps: signing in with the saved profile, reading the day rows,
clicking Schedule, and the switch to Approved. The selectors in `floorControl` and `findDesk`, and
the final confirm/verify step, were written from screenshots and haven't been confirmed yet. When
one of these steps fails, look at the latest `floor-picker`, `no-desk` or `test-desk`
screenshot in `logs/` before changing the selectors.
