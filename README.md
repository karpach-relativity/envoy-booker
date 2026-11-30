# Envoy desk booker

Every Wednesday and Thursday, this books the day that just opened in Envoy's rolling 6-week
window, along with your desk. It uses Playwright to drive Microsoft Edge with a separate
browser profile, and Windows Task Scheduler to start it. Claude isn't involved once it's set up.

What a run does, the same way you'd do it by hand:

1. **Schedule** on the newly opened day (today + `daysAhead`). The day turns **Approved** and shows **Book desk**.
2. **Book desk**. The *Choose a desk* dialog opens. The script checks that the dialog shows the
   right date and picks `floor`.
3. **Finds the desk on the map.** It looks for each desk in `desks`, in order, by hovering the
   map markers and reading their tooltips (for example, `19B-072`). If the first desk is taken,
   it tries the next one. Then it clicks the desk and clicks **Book desk**.
4. **Checks the result.** It reloads the page and confirms the day reads `Desk 19B-072, Chicago - 19th Floor • All day`.

## Settings (`config.json`)

| key | meaning |
|---|---|
| `desks` | Desks to try, in order: `["19B-072", "19B-070"]`. 19B-072 first; 19B-070 is the backup. |
| `floor` | `"Chicago - 19th Floor"` |
| `daysAhead` | How far ahead the newly opened day is: `41` (the furthest bookable day is today + 41). |
| `bookDays` | Only these weekdays are ever booked: `["Wed", "Thu"]`. |
| `catchUpDays` | `6`: each run also books any `bookDays` day that opened in the last 6 days and still shows **Schedule** or **Book desk**. This covers runs missed while the laptop was off. |
| `attempts`, `retryDelaySeconds` | How many times to retry, and how long to wait between tries, if the newly opened day isn't open yet. |

### Missed runs (laptop off)

Windows runs a missed task once, soon after you turn the laptop on and sign in. Each run books
the day that opened today and also catches up on recent office days. For example:

| Run on | Books |
|---|---|
| Thu | The Wednesday 6 weeks out (new), plus last week's Thursday if it's still open |
| Fri | The Thursday 6 weeks out (new), plus the Wednesday that opened yesterday if it's still open |
| Sat (the missed Friday run) | Both the Wednesday and the Thursday that opened this week |

Check what a run on a given date would book, without opening a browser:
```powershell
node book.mjs --list-targets --today 2026-12-04
```

The catch-up only looks back `catchUpDays` (6) days. If you un-book a Wednesday or Thursday
within 6 days of it opening, the next run will book it again. To keep a day free, cancel it
later than that, or set `catchUpDays` to `0` (which turns catch-up off).

## One-time setup (run in this folder)

1. **Install Playwright** (uses your installed Edge, so it doesn't download a browser):
   ```powershell
   npm install
   ```
2. **Sign in once.** Sign in with SSO/MFA in the Edge window that opens, wait for "Your schedule", then close the window:
   ```powershell
   npm run login
   ```
3. **Dry run** (clicks nothing). This finds today + 41 days and any catch-up days, outlines their
   buttons in red and saves screenshots to `logs/`:
   ```powershell
   npm run dry-run
   ```
   The log shows the *furthest* day on the page. If that isn't today + 41, adjust `daysAhead`.
4. **Desk test** (books nothing). Use a day that shows **Book desk**: scheduled, but no desk yet.
   This opens the desk dialog, finds the first free desk from `desks`, outlines it in the
   screenshot, then clicks **Cancel**:
   ```powershell
   npm run test-desk -- --date 2026-12-11
   ```
5. **Schedule it** (00:05 by default):
   ```powershell
   .\register-task.ps1
   ```
   The script works out the run days from `bookDays` minus `daysAhead`: with 41 it runs
   Thursday and Friday (with 42 it would run Wednesday and Thursday). Re-run it if you change
   either setting. Change the time with `-At 06:30`. Remove the task with `-Remove`.

## Day to day

- **Logs and screenshots:** each run writes them to `logs/`.
- **If something goes wrong,** a Windows message box pops up and stays until you dismiss it:
  - your sign-in expired
  - the day still isn't open after the retries
  - **none of your desks is free.** The day stays scheduled (Approved), so you only need to pick a desk by hand.
- **Sign-in expired:** run `npm run login` again.
- **Day already booked:** if the target day already has a desk, the run just logs it and stops.
- **PC off or asleep:** the task wakes the PC if power settings allow it (check with
  `powercfg /waketimers`). Otherwise it runs soon after the PC is back on and you sign in, and
  catch-up books the days it missed. See [Missed runs](#missed-runs-laptop-off).

## Troubleshooting

- **The desk test says the desk isn't on the map** but you can see it: the markers may be built
  differently from what the script expects. Run `npm run record`, hover and click the desk in
  the recorder, and look at the selector it generates. Update `findDesk` in `book.mjs` to match.
- `profile/` holds your Envoy session cookies. Don't share or commit it.
