# Envoy desk booker

On your office days (Wednesday and Thursday by default), this books the day that just opened in
Envoy's rolling 6-week window, along with your desk. It uses Playwright to drive Microsoft Edge
with a separate browser profile, and Windows Task Scheduler to start it. Everything runs on your
own PC under your own Envoy sign-in. It doesn't use an Envoy API key.

What a run does, the same way you'd do it by hand:

1. **Schedule** on the newly opened day (today + `daysAhead`). The day turns **Approved** and shows **Book desk**.
2. **Book desk**. The *Choose a desk* dialog opens. The script checks that the dialog shows the
   right date and picks your `floor`.
3. **Finds the desk on the map.** It looks for your `desk` by hovering the map markers and reading
   their tooltips (for example, `19B-072`). If that desk is taken, it tries your `backupDesk`.
   Then it clicks the desk. Before clicking **Book desk**, it checks that the map isn't showing a
   different desk as selected, since desks sit close together on the map. If one is showing, it
   doesn't book that desk.
4. **Checks the result.** It reloads the page and confirms the day reads, for example,
   `Desk 19B-072, Chicago - 19th Floor • All day`. If a different desk got booked, you get a
   message saying which one, so you can release it. Days that are already booked with a desk
   that isn't yours are reported too, and left alone.

## Settings

There are two settings files:

- `config.json` is shared by the team and is in git.
- `config.local.json` holds your own settings and is git-ignored. Its values override `config.json`.

### Your settings (`config.local.json`)

You don't need to create this file by hand. The first time you run `npm run login`, `npm run setup`
or any booking command in a terminal, the script asks for your desk and saves your answers here.
To change them later, run `npm run setup` again, or edit the file.

```json
{
  "desk": "19B-072",
  "backupDesk": "19B-070",
  "floor": "Chicago - 19th Floor"
}
```

| key | meaning |
|---|---|
| `desk` | The desk to book, named the way Envoy shows it on the map. Required. |
| `backupDesk` | The desk to try if `desk` is taken. Optional; leave it out if you don't want a backup. |
| `floor` | The floor, exactly as Envoy's floor dropdown shows it. The setup prompt suggests the team default from `config.json`. |

You can also override any shared setting just for yourself. For example, if your office days are
Monday and Tuesday, add `"bookDays": ["Mon", "Tue"]`, then re-run `.\register-task.ps1`.

If the scheduled task runs before you've set up a desk, it can't ask you. Instead it opens a
window telling you to run `npm run setup`, and exits with code 3.

### Shared settings (`config.json`)

| key | meaning |
|---|---|
| `floor` | Team default floor, used when your `config.local.json` doesn't set one: `"Chicago - 19th Floor"`. |
| `daysAhead` | How far ahead the newly opened day is: `41` (the furthest bookable day is today + 41). |
| `bookDays` | Only these weekdays are ever booked: `["Wed", "Thu"]`. |
| `catchUpDays` | `6`: each run also books any `bookDays` day that opened in the last 6 days and still shows **Schedule** or **Book desk**. This covers runs missed while the laptop was off. |
| `attempts`, `retryDelaySeconds` | How many times to retry, and how long to wait between tries, if the newly opened day isn't open yet. |
| `headless`, `browserChannel`, `profileDir`, `timeoutMs` | Browser settings. The defaults are a hidden Edge window and the `./profile` folder. |
| `signInWaitSeconds` | `120`: when Envoy sends the browser to Okta, how long to wait for the sign-in to finish, for example while you approve the Okta push on your phone. Envoy's own login page (the email box) isn't waited on. |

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
2. **Set your desk and sign in once.** This first asks for your desk, backup desk and floor (see
   [Your settings](#your-settings-configlocaljson)). Then sign in with SSO/MFA in the Edge window
   that opens. The window closes by itself once "Your schedule" shows:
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
   This opens the desk dialog, finds your desk (or your backup desk), selects it on the map and
   outlines it in the screenshot, then clicks **Cancel**. Selecting a desk doesn't book it:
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
   Also re-run it after updating this project, so the task picks up its latest settings.

## Day to day

- **Logs and screenshots:** each run writes them to `logs/`.
- **If something goes wrong,** an "Envoy desk booker" window opens on top of your other windows.
  It stays open until you answer it, also while the laptop sleeps or is locked, so it's there
  when you come back. It tells you when:
  - your sign-in expired (see below)
  - the day still isn't open after the retries
  - **neither your desk nor your backup desk is free.** The day stays scheduled (Approved), so you only need to pick a desk by hand.
  - no desk is set up yet
- **Okta push on your phone:** when the Envoy session has expired but your Okta session is
  still usable, Okta sends a push. Approve it within 2 minutes and the run carries on by itself.
- **Run by hand in a terminal:** questions are asked right in the terminal (Enter picks the
  first answer) instead of in a window.
- **Sign-in expired:** the window lists the days that weren't booked. Click **Sign in and book**:
  Edge opens on Envoy, you sign in, the Edge window closes by itself once your schedule shows,
  and the same days are booked again. If the sign-in still doesn't stick, the window comes back.
  **Not now** ends the run (Task Scheduler shows result 2). Later, run `npm run login` and start
  the task again with `Start-ScheduledTask -TaskName 'Envoy desk booker'`.
- **Unanswered window:** the next scheduled run closes it and takes over. Its catch-up covers
  the days the old run was waiting on.
- **Change your desk:** run `npm run setup`.
- **Day already booked:** if the target day already has a desk, the run just logs it and stops.
- **PC off or asleep:** the task wakes the PC if power settings allow it. On many laptops
  "Allow wake timers" is on only while plugged in, and some can't wake from hibernate at all.
  Otherwise it runs soon after the PC is back on and you sign in, and catch-up books the days
  it missed. See [Missed runs](#missed-runs-laptop-off). That later run books the new day hours
  after it opened, so your desk may be gone. Leaving the laptop plugged in and awake on run
  nights is the reliable option.

## Troubleshooting

- **The desk test says the desk isn't on the map** but you can see it: the markers may be built
  differently from what the script expects. Run `npm run record`, hover and click the desk in
  the recorder, and look at the selector it generates. Update `findDesk` in `book.mjs` to match.
- `profile/` holds your Envoy session cookies. Don't share or commit it. Like `config.local.json`
  and `logs/`, it's git-ignored.
