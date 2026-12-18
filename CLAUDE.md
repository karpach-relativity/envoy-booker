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
| `node book.mjs --test-desk --date YYYY-MM-DD --headed` | On a day that is Approved but has no desk: opens the picker, finds and selects the desk, runs the selection check, then clicks Cancel |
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
  When stdin is a TTY (run by hand) it asks in the terminal instead. A user once sat on a run
  that was quietly waiting for a window they hadn't noticed.
  `signIn(cfg)` opens a headed Edge on the profile and closes it once "Your schedule" shows;
  `login.mjs` and `book.mjs` both use it.
- **`openSchedule`** decides whether the user is signed in. If "Your schedule" doesn't show
  within `timeoutMs`, it checks the URL:
  - `/login` on Envoy (the email box) means the session has expired.
  - Another host (Okta, `kcura.okta.com`, which sends a push to the user's phone) means it waits
    up to `signInWaitSeconds`.
  - Any other Envoy path (after the SSO round trip Envoy lands on `/`, still showing a spinner)
    means it goes back to the schedule and keeps waiting.
  Throwing `SignInNeeded` on the first timeout gave false "not signed in" results.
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
     - The map is Leaflet. This was checked against the dialog's HTML on Dec 18 2026, before and
       after selecting a desk:
       - Each desk is a `div.leaflet-marker-icon`. Its `aria-describedby` points at its own
         `leaflet-tooltip-N`, but Leaflet only sets that attribute once the tooltip has been
         opened, so don't select markers by it. Filtering on it once found "0 of 0" desks.
       - The tooltip holds `<span data-test-desk-marker-tooltip>19B-072</span>` only while the
         marker is hovered.
       - When a desk is selected, its class changes from `desk-icon` to `selected-group-desk-icon`.
     - `findDesk` sends a hover to each marker element and reads that marker's own tooltip
       (`markerName`), so it never goes by screen position.
     - Markers overlap on the zoomed-out map: 19B-074 covers 19B-072 (`isTopmost` is false for
       072). A click by position lands on the neighbour, which is how Jan 27 got booked as 19B-074.
       `clickMarker` clicks normally only when the marker is on top. Otherwise it dispatches the
       events on the element itself, and that does select 072. Never add a `force: true` click back.
     - Before clicking, it tags the marker `data-booker-target`. After **Book desk** becomes
       enabled, `selectedDesks` lists the `[class*="selected"]` markers. It books only if the tagged
       marker is selected and no other one is. If another desk is selected, it doesn't book and
       moves on to the backup. If none is (Envoy changed its markup), it books, and the check after
       booking is what catches a wrong desk.
  4. It reloads the page and checks that the row reads `Desk <name>, ... • All day`. A different
     desk there is reported as "Booked X instead of Y". A day already booked with a desk that isn't
     one of yours is reported too (`otherDesk`) and left alone.
  - `readDays(page, t)` keeps scrolling until the target day's row appears or the count stops
    changing for 4 seconds. The list loads 30 rows first, then 42, and the 1-second check it used
    to do missed the later ones. That made the verify step fail on desks that had in fact been booked.
- Only the newly opened day is retried (`attempts` × `retryDelaySeconds`), because it may open a few
  minutes late. Catch-up days get one try. All problems are collected into a single `askUser`
  window. On `SignInNeeded`, `runTargets` stops and the window offers **Sign in and book**:
  `signIn`, then the same targets again, looping until it works or the user picks **Not now**
  (exit 2).

## What has been verified

Real runs have confirmed these steps:
- signing in with the saved profile, reading the day rows, clicking Schedule and the switch to Approved
- the floor switch (from 20th to 19th)
- booking the desk and the verify step after it

On Dec 18 2026 a `--test-desk` run captured the map's HTML. It showed the Leaflet marker,
tooltip and selected-class markup described above, and that the dispatched click selects a covered
marker. The new `findDesk`, `markerName` and `selectedDesks` were checked against that saved HTML
but haven't had a live run yet. When one of these steps fails, look at the latest `floor-picker`,
`no-desk`, `wrong-desk` or `test-desk` screenshot in `logs/` before changing the selectors.
