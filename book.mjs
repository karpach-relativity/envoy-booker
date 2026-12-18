// Books the day that just opened in Envoy's rolling window (today + daysAhead), plus any office day
// that opened in the last `catchUpDays` days and is still unbooked (for runs missed while the laptop was off).
// For each day:
//   1. "Schedule"   -> day becomes "Approved" with a "Book desk" button
//   2. "Book desk"  -> "Choose a desk" dialog with a floor map
//   3. pick the desk from config.desks (in order) on config.floor, then "Book desk" in the dialog
// Only weekdays in config.bookDays are ever booked.
//
//   node book.mjs                                real run
//   node book.mjs --dry-run                      list the target days and their state, click nothing
//   node book.mjs --test-desk --date 2026-12-10  on a day that is already Approved: open the desk
//                                                picker, find the desk, outline it, then Cancel
//   node book.mjs --date 2026-12-10              book just this day
//   node book.mjs --list-targets [--today 2027-01-14]  print which days a run would book, no browser
//   --headed                                     show the browser window
//
// Desk settings come from config.local.json (not in git); if they're missing, it asks for them.
//
// Problems are shown in an always-on-top window that waits for you. If the Envoy sign-in has
// expired, that window offers to open Edge so you can sign in, then books the same days again.
//
// Exit codes: 0 all good, 1 something not booked, 2 sign-in needed and you chose "Not now",
//             3 no desk set up (run `npm run setup`).
import { NotSetUp, askUser, loadConfig, log, logFile, screenshot, setup, signIn } from './lib.mjs';

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);

// Fail loudly on anything unexpected (e.g. a date without --date) instead of silently ignoring it.
{
  const FLAGS = ['--headed', '--dry-run', '--test-desk', '--list-targets'];
  const OPTIONS = ['--date', '--today'];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (FLAGS.includes(a)) continue;
    if (OPTIONS.includes(a)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(argv[i + 1] ?? '')) {
        console.error(`${a} needs a date like 2026-12-24`);
        process.exit(1);
      }
      i++;
      continue;
    }
    console.error(/^\d{4}-\d{2}-\d{2}$/.test(a)
      ? `Unexpected "${a}". Did you mean: --date ${a}`
      : `Unknown argument "${a}". Use: --dry-run, --test-desk, --headed, --date YYYY-MM-DD, --list-targets, --today YYYY-MM-DD`);
    process.exit(1);
  }
}

let cfg;
try {
  // --list-targets only needs the dates, so it never asks for a desk.
  cfg = flag('--list-targets') ? loadConfig() : await setup();
} catch (err) {
  if (!(err instanceof NotSetUp)) throw err;
  log(err.message);
  await askUser(err.message);
  process.exit(3);
}
const headed = flag('--headed');
const dryRun = flag('--dry-run');
const testDesk = flag('--test-desk');
const catchUpDays = cfg.catchUpDays ?? 0;

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function makeTarget(date, primary) {
  return {
    date,
    primary,
    dow: DOW[date.getDay()],
    day: date.getDate(),
    label: date.toDateString(),
    // The desk dialog says e.g. "Select a desk for Dec 4, 2026."
    dialogDate: date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
  };
}

/** Newest day first (most contested), then catch-up days oldest first. */
function pickTargets(today = new Date()) {
  if (option('--date')) {
    const [y, m, d] = option('--date').split('-').map(Number);
    return [makeTarget(new Date(y, m - 1, d), true)];
  }
  const base = new Date(today);
  base.setHours(0, 0, 0, 0);
  const at = (offset) => {
    const d = new Date(base);
    d.setDate(d.getDate() + offset);
    return d;
  };
  const targets = [];
  const newest = at(cfg.daysAhead);
  if (cfg.bookDays.includes(DOW[newest.getDay()])) targets.push(makeTarget(newest, true));
  if (!testDesk) {
    for (let offset = cfg.daysAhead - catchUpDays; offset < cfg.daysAhead; offset++) {
      const d = at(offset);
      if (cfg.bookDays.includes(DOW[d.getDay()])) targets.push(makeTarget(d, false));
    }
  }
  return targets;
}

class SignInNeeded extends Error {}

async function openSchedule(page) {
  await page.goto(cfg.url, { waitUntil: 'domcontentloaded' });
  try {
    await page.getByText('Your schedule', { exact: true }).first().waitFor({ timeout: cfg.timeoutMs });
  } catch {
    throw new SignInNeeded(`Not signed in (landed on ${page.url()})`);
  }
}

/**
 * Day rows with their "Wed 13" label and action:
 *   "Schedule"  - open, not scheduled yet
 *   "Book desk" - scheduled (Approved), no desk yet
 *   "View desk" - desk booked; rowText reads e.g. "Desk 19B-072, Chicago - 19th Floor • All day"
 */
async function readDays(page, t) {
  const actions = /^(Schedule|Book desk|View desk)$/;
  const buttons = page.getByRole('button', { name: actions }).or(page.getByRole('link', { name: actions }));
  await buttons.first().waitFor({ timeout: cfg.timeoutMs }).catch(() => {});

  // The list lazy-loads further weeks (30 rows at first, then 42), sometimes slower than a second.
  // Keep scrolling the last row into view until the target day shows up, or until the count has
  // stayed the same for 4 checks in a row.
  const label = t ? `\\b${t.dow}\\s+${t.day}\\b` : null;
  const hasLabel = () =>
    page.evaluate((re) => new RegExp(re).test(document.body.innerText), label).catch(() => false);
  let prev = -1;
  let still = 0;
  for (let i = 0; i < 30 && still < 4; i++) {
    const count = await buttons.count();
    if (count === 0) break;
    if (label && (await hasLabel())) break;
    still = count === prev ? still + 1 : 0;
    prev = count;
    await buttons.last().scrollIntoViewIfNeeded().catch(() => {});
    await page.waitForTimeout(1000);
  }

  const days = [];
  for (const btn of await buttons.all()) {
    const info = await btn.evaluate((el) => {
      // Climb to the smallest ancestor that contains a day label like "Wed\n13".
      for (let n = el, i = 0; n && i < 10; n = n.parentElement, i++) {
        const m = (n.innerText || '').match(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+(\d{1,2})\b/);
        if (m) return { dow: m[1], day: Number(m[2]), kind: el.innerText.trim(), rowText: n.innerText.slice(0, 300) };
      }
      return null;
    });
    if (info) days.push({ btn, ...info });
  }
  return days;
}

const findDay = (days, kind, t) =>
  days.filter((d) => d.dow === t.dow && d.day === t.day && d.kind === kind).at(-1);

const outline = (locator) =>
  locator.evaluate((el) => (el.style.outline = '4px solid red')).catch(() => {});

/** Finds a desk marker on the floor map by its name (shown as a tooltip on hover). */
async function findDesk(page, dialog, name) {
  const q = name.replace(/"/g, '\\"');
  const labelled = dialog.locator(
    `[aria-label*="${q}" i], [title*="${q}" i], [alt*="${q}" i], [data-tooltip*="${q}" i], [data-name*="${q}" i]`,
  );
  if (await labelled.count()) return labelled.first();

  // Otherwise hover every marker and see whose tooltip shows the desk name.
  let markers = await dialog
    .locator('.leaflet-marker-icon, .leaflet-interactive, [class*="marker" i], [class*="pin" i]')
    .all();
  if (markers.length === 0) markers = await dialog.locator('img, svg').all();
  const tooltip = page.getByText(name, { exact: true }).first();

  for (const marker of markers) {
    await marker.dispatchEvent('mouseover').catch(() => {});
    await marker.dispatchEvent('mouseenter').catch(() => {});
    await marker.hover({ force: true, timeout: 1000 }).catch(() => {});
    await page.waitForTimeout(150);
    if (await tooltip.isVisible().catch(() => false)) return marker;
    await marker.dispatchEvent('mouseout').catch(() => {});
    await marker.dispatchEvent('mouseleave').catch(() => {});
  }
  return null;
}

async function waitEnabled(locator, ms = 5000) {
  for (let t = 0; t < ms; t += 250) {
    if (await locator.isEnabled().catch(() => false)) return true;
    await locator.page().waitForTimeout(250);
  }
  return false;
}

/** The floor dropdown: a native <select>, or a custom trigger that shows the selected floor. */
async function floorControl(dialog) {
  const select = dialog.locator('select');
  if (await select.count()) return { select: select.first() };
  const trigger = dialog
    .locator('[role="combobox"], [aria-haspopup="listbox"], .ember-power-select-trigger, [class*="select-trigger" i]')
    .filter({ hasText: /Floor/ })
    .first();
  if (await trigger.count()) return { trigger };
  // Fallback: the smallest element whose own text is the selected "... Floor" value.
  return { trigger: dialog.getByText(/^\s*.+ - \d+\w* Floor\s*$/).first() };
}

async function selectedFloor(ctl) {
  if (ctl.select) return ctl.select.evaluate((s) => s.options[s.selectedIndex]?.text?.trim() ?? '');
  return ((await ctl.trigger.innerText().catch(() => '')) || '').trim();
}

async function chooseFloor(page, dialog) {
  if (!cfg.floor) return true;
  const ctl = await floorControl(dialog);
  const current = await selectedFloor(ctl);
  if (current.includes(cfg.floor)) {
    log(`Floor already "${current}"`);
    return true;
  }
  log(`Floor is "${current || '?'}"; switching to "${cfg.floor}"`);
  try {
    if (ctl.select) {
      await ctl.select.selectOption({ label: cfg.floor });
    } else {
      await ctl.trigger.click();
      const option = page
        .getByRole('option', { name: cfg.floor, exact: true })
        .or(page.locator('.ember-power-select-option, [role="option"], li').filter({ hasText: cfg.floor }))
        .last();
      await option.click({ timeout: 5000 });
    }
  } catch {
    await screenshot(page, 'floor-picker');
    log(`Floor "${cfg.floor}" is not offered (Envoy only lists floors with free desks).`);
    return false;
  }
  const now = await selectedFloor(await floorControl(dialog));
  if (!now.includes(cfg.floor)) {
    await screenshot(page, 'floor-picker');
    log(`Tried to pick "${cfg.floor}", but the floor still reads "${now}".`);
    return false;
  }
  log(`Floor is now "${now}"`);
  return true;
}

/** Opens the desk picker from the day's "Book desk" button and books the first available desk from config.desks. */
async function bookDesk(page, bookDeskButton, t) {
  await bookDeskButton.click();
  // Innermost element that holds both the title and the Cancel button = the dialog.
  const dialog = page
    .locator('div')
    .filter({ has: page.getByText('Choose a desk', { exact: true }) })
    .filter({ has: page.getByRole('button', { name: 'Cancel', exact: true }) })
    .last();
  await dialog.waitFor({ timeout: cfg.timeoutMs });
  const cancel = () => dialog.getByRole('button', { name: 'Cancel', exact: true }).click().catch(() => {});

  if (!(await dialog.innerText()).includes(t.dialogDate)) {
    await screenshot(page, 'wrong-date');
    await cancel();
    throw new Error(`Desk dialog is not for ${t.dialogDate}`);
  }
  if (!(await chooseFloor(page, dialog))) {
    await screenshot(page, 'no-floor');
    await cancel();
    return null;
  }
  await page.waitForTimeout(1500); // let the map and its markers render

  for (const name of cfg.desks) {
    const desk = await findDesk(page, dialog, name);
    if (!desk) {
      log(`Desk ${name}: not on the map (taken, or not on this floor).`);
      continue;
    }
    await outline(desk);

    if (testDesk) {
      await screenshot(page, 'test-desk');
      log(`TEST: found desk ${name} (outlined in the screenshot). Cancelling without booking.`);
      await cancel();
      return name;
    }

    await desk.click({ timeout: 3000 }).catch(() =>
      desk.click({ force: true, timeout: 3000 }).catch(() => desk.dispatchEvent('click')),
    );
    const confirm = dialog.getByRole('button', { name: 'Book desk', exact: true });
    if (!(await waitEnabled(confirm))) {
      log(`Desk ${name}: clicked it, but "Book desk" stayed disabled (probably taken).`);
      continue;
    }
    await screenshot(page, 'desk-selected');
    log(`Booking desk ${name}`);
    await confirm.click();
    await dialog.waitFor({ state: 'hidden', timeout: cfg.timeoutMs });
    return name;
  }

  await screenshot(page, 'no-desk');
  await cancel();
  return null;
}

/** @returns {Promise<'notOpen' | 'done' | 'noDesk'>} */
async function processDay(page, t) {
  await openSchedule(page);
  const days = await readDays(page);
  const last = days.at(-1);
  log(`[${t.label}] rows found: ${days.length}; furthest: ${last ? `${last.dow} ${last.day} (${last.kind})` : 'none'}`);

  const alreadyBooked = findDay(days, 'View desk', t);
  if (alreadyBooked) {
    log(`[${t.label}] already has a desk: ${alreadyBooked.rowText.split('\n').find((l) => l.startsWith('Desk')) ?? '(see screenshot)'}`);
    if (testDesk) log('--test-desk needs a day that is Approved but has no desk yet (shows "Book desk").');
    return 'done';
  }

  let row = findDay(days, 'Book desk', t);
  if (row) {
    log(`[${t.label}] already scheduled (Approved); going straight to the desk.`);
  } else {
    const open = findDay(days, 'Schedule', t);
    if (!open) {
      log(`[${t.label}] no Schedule/Book desk button (not open yet, or handled some other way).`);
      return 'notOpen';
    }
    if (dryRun || testDesk) {
      await open.btn.scrollIntoViewIfNeeded();
      await outline(open.btn);
      await screenshot(page, `dry-run-${t.dow}-${t.day}`);
      log(`[${t.label}] DRY RUN: would click Schedule, then book desk ${cfg.desks.join(' / ')}.`);
      return 'done';
    }
    log(`[${t.label}] clicking Schedule`);
    await open.btn.click();
    for (let i = 0; i < 20 && !row; i++) {
      await page.waitForTimeout(500);
      row = findDay(await readDays(page), 'Book desk', t);
    }
    if (!row) throw new Error(`Clicked Schedule for ${t.label}, but no "Book desk" button appeared`);
    log(`[${t.label}] scheduled (Approved).`);
  }

  if (dryRun) {
    log(`[${t.label}] DRY RUN: would open the desk picker and book ${cfg.desks.join(' / ')}.`);
    return 'done';
  }

  await row.btn.scrollIntoViewIfNeeded();
  const desk = await bookDesk(page, row.btn, t);
  if (!desk) return 'noDesk';
  if (testDesk) return 'done';

  // Verify: after a reload the day should read "Desk <name>, ... • All day" with "View desk".
  await openSchedule(page);
  const booked = findDay(await readDays(page), 'View desk', t);
  if (!booked || !booked.rowText.includes(`Desk ${desk}`)) {
    await screenshot(page, 'verify-failed');
    throw new Error(`Clicked Book desk for ${desk}, but ${t.label} does not show "Desk ${desk}"`);
  }
  await screenshot(page, `booked-${t.dow}-${t.day}`);
  log(`[${t.label}] BOOKED desk ${desk}`);
  return 'done';
}

// ---------------------------------------------------------------------------------------------

let today = new Date();
if (option('--today')) {
  const [y, m, d] = option('--today').split('-').map(Number);
  today = new Date(y, m - 1, d);
}
const targets = pickTargets(today);

if (flag('--list-targets')) {
  console.log(`Run on ${today.toDateString()} would book:`);
  for (const t of targets) console.log(`  ${t.label}${t.primary ? '  (newly opened)' : '  (catch-up)'}`);
  if (!targets.length) console.log('  nothing');
  process.exit(0);
}

const { chromium } = await import('playwright');
log(`Targets: ${targets.length ? targets.map((t) => t.label + (t.primary ? ' (new)' : ' (catch-up)')).join(', ') : 'none'}` +
  `; desks: ${cfg.desks.join(', ')}` + (dryRun ? ' [dry run]' : testDesk ? ' [desk test]' : ''));
if (!targets.length) {
  log(`No ${cfg.bookDays.join('/')} to book from this run. Nothing to do.`);
  process.exit(0);
}

/** One pass over all targets. Stops early, with signInNeeded set, if Envoy shows its login page. */
async function runTargets() {
  const context = await chromium.launchPersistentContext(cfg.profileDir, {
    channel: cfg.browserChannel,
    headless: headed ? false : cfg.headless,
    viewport: { width: 1600, height: 1000 },
  });
  const page = context.pages()[0] ?? (await context.newPage());
  const problems = [];
  let signInNeeded = false;
  try {
    for (const t of targets) {
      let result;
      try {
        // Only the newly opened day is retried (it may open a few minutes late);
        // catch-up days are already open, so one look is enough.
        const attempts = t.primary && !dryRun && !testDesk ? cfg.attempts : 1;
        for (let n = 1; n <= attempts; n++) {
          if (attempts > 1) log(`[${t.label}] attempt ${n}/${attempts}`);
          result = await processDay(page, t);
          if (result !== 'notOpen') break;
          if (n < attempts) await page.waitForTimeout(cfg.retryDelaySeconds * 1000);
        }
      } catch (err) {
        if (err instanceof SignInNeeded) {
          await screenshot(page, 'sign-in');
          log(err.message);
          signInNeeded = true;
          break;
        }
        await screenshot(page, `error-${t.dow}-${t.day}`);
        log(`[${t.label}] ERROR: ${err.stack ?? err}`);
        problems.push(`${t.label}: ${err.message}`);
        continue;
      }
      if (result === 'noDesk') {
        log(`[${t.label}] scheduled, but none of ${cfg.desks.join(', ')} could be booked.`);
        problems.push(`${t.label} is scheduled, but desk ${cfg.desks.join('/')} was not available. Pick a desk by hand.`);
      } else if (result === 'notOpen' && t.primary) {
        await screenshot(page, 'not-found');
        problems.push(`${t.label} did not open (or could not be found).`);
      }
    }
  } finally {
    await context.close();
  }
  return { problems, signInNeeded };
}

const SIGN_IN = 'Sign in and book';
let run = await runTargets();
// The window waits for you (across sleep too) and re-runs the same days once you've signed in.
while (run.signInNeeded) {
  const choice = await askUser(
    `Your Envoy sign-in has expired, so nothing was booked:\n${targets.map((t) => `  - ${t.label}`).join('\n')}\n\n` +
      `"${SIGN_IN}" opens Envoy in Edge. Sign in there; the window closes by itself once ` +
      `your schedule shows, and booking runs again.`,
    [SIGN_IN, 'Not now'],
  );
  if (choice !== SIGN_IN) {
    log('Sign-in skipped. Run "npm run login", then start the task again.');
    break;
  }
  log('Opening Edge to sign in again.');
  log((await signIn(cfg)) ? 'Signed in. Running the booking again.' : 'Sign-in window closed. Trying the booking again anyway.');
  run = await runTargets();
}

let exitCode = 0;
if (run.signInNeeded) {
  exitCode = 2;
} else if (run.problems.length) {
  exitCode = 1;
  await askUser(`Not everything was booked:\n\n${run.problems.map((p) => `- ${p}`).join('\n')}\n\nLog: ${logFile}`);
}
process.exit(exitCode);
