import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

export const ROOT = path.dirname(fileURLToPath(import.meta.url));

// config.json holds the team's shared settings (in git).
// config.local.json holds each person's own settings (git-ignored): desk, backupDesk, floor,
// and optionally any other key from config.json to override it (e.g. bookDays).
export const LOCAL_CONFIG = path.join(ROOT, 'config.local.json');

export class NotSetUp extends Error {}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const readLocal = () => (fs.existsSync(LOCAL_CONFIG) ? readJson(LOCAL_CONFIG) : {});

export function loadConfig() {
  const cfg = { ...readJson(path.join(ROOT, 'config.json')), ...readLocal() };
  cfg.desks = [cfg.desk, cfg.backupDesk].map((d) => (d ?? '').trim()).filter(Boolean);
  cfg.profileDir = path.resolve(ROOT, cfg.profileDir);
  return cfg;
}

/**
 * Returns the config, asking for the desk settings first if they aren't set up yet (or always,
 * with force) and saving the answers to config.local.json. When nobody can answer (the scheduled
 * task), it throws NotSetUp instead of waiting forever.
 */
export async function setup({ force = false } = {}) {
  const cfg = loadConfig();
  if (cfg.desks.length && !force) return cfg;
  if (!process.stdin.isTTY) {
    throw new NotSetUp(`No desk is set up. Run "npm run setup" in ${ROOT}.`);
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const lines = rl[Symbol.asyncIterator](); // buffers lines, so typed-ahead answers aren't lost
  const ask = async (question, current) => {
    process.stdout.write(current ? `${question} [${current}]: ` : `${question}: `);
    const { value, done } = await lines.next();
    if (done) {
      rl.close();
      throw new NotSetUp('Setup was cancelled; nothing was saved.');
    }
    return value.trim() || current || '';
  };

  console.log(`Desk settings are saved to ${path.basename(LOCAL_CONFIG)} (not in git). Press Enter to keep the value in [brackets].`);
  let desk;
  while (!(desk = await ask('Desk to book, as Envoy names it (e.g. 19B-072)', cfg.desk))) {
    console.log('A desk is required.');
  }
  let backupDesk = await ask('Backup desk, if the first one is taken (Enter to skip, - for none)', cfg.backupDesk);
  if (backupDesk === '-') backupDesk = '';
  const floor = await ask('Floor, exactly as Envoy shows it (e.g. Chicago - 19th Floor)', cfg.floor);
  rl.close();

  const local = { ...readLocal(), desk, backupDesk: backupDesk || undefined, floor };
  fs.writeFileSync(LOCAL_CONFIG, JSON.stringify(local, null, 2) + '\n');
  console.log(`Saved to ${LOCAL_CONFIG}`);
  return loadConfig();
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const logDir = path.join(ROOT, 'logs');
fs.mkdirSync(logDir, { recursive: true });
export const logFile = path.join(logDir, `${stamp}.log`);

export function log(msg) {
  const line = `[${new Date().toLocaleString()}] ${msg}`;
  console.log(line);
  fs.appendFileSync(logFile, line + '\n');
}

export async function screenshot(page, name) {
  const file = path.join(logDir, `${stamp}-${name}.png`);
  await page.screenshot({ path: file, fullPage: true }).catch(() => {});
  log(`Screenshot: ${file}`);
}

// A small always-on-top WinForms window. The text and button labels come in through environment
// variables, so nothing in them is ever parsed as PowerShell.
const DIALOG_PS = String.raw`
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object System.Windows.Forms.Form
$form.Text = 'Envoy desk booker'
$form.TopMost = $true
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.AutoSize = $true
$form.AutoSizeMode = 'GrowAndShrink'
$form.Padding = New-Object System.Windows.Forms.Padding 16
$form.Font = New-Object System.Drawing.Font('Segoe UI', 10)
$layout = New-Object System.Windows.Forms.FlowLayoutPanel
$layout.FlowDirection = 'TopDown'
$layout.AutoSize = $true
$label = New-Object System.Windows.Forms.Label
$label.Text = $env:ENVOY_DIALOG_TEXT
$label.AutoSize = $true
$label.MaximumSize = New-Object System.Drawing.Size 520, 0
$label.Margin = New-Object System.Windows.Forms.Padding 0, 0, 0, 16
$layout.Controls.Add($label)
$row = New-Object System.Windows.Forms.FlowLayoutPanel
$row.AutoSize = $true
$row.Anchor = 'Right'
foreach ($text in ($env:ENVOY_DIALOG_BUTTONS -split '\|')) {
  $button = New-Object System.Windows.Forms.Button
  $button.Text = $text
  $button.AutoSize = $true
  $button.Padding = New-Object System.Windows.Forms.Padding 8, 2, 8, 2
  $button.Add_Click({ $script:choice = $this.Text; $this.FindForm().Close() })
  $row.Controls.Add($button)
}
$layout.Controls.Add($row)
$form.Controls.Add($layout)
if ([int]$env:ENVOY_DIALOG_TIMEOUT -gt 0) {
  $timer = New-Object System.Windows.Forms.Timer
  $timer.Interval = [int]$env:ENVOY_DIALOG_TIMEOUT * 1000
  $timer.Add_Tick({ $form.Close() })
  $timer.Start()
}
$form.Add_Shown({ $form.Activate() })
[void]$form.ShowDialog()
[Console]::Out.Write($script:choice)
`;

/**
 * Shows a window on top of everything else and waits until it's answered. It stays open until
 * then, also across sleep, so it's there when you come back to the laptop. Returns the label of
 * the button clicked, or null if the window was closed without one (or couldn't be shown).
 * timeoutSeconds closes it unanswered; it exists for testing the window.
 */
export async function askUser(text, buttons = ['OK'], { timeoutSeconds = 0 } = {}) {
  // Run by hand in a terminal: ask right there, where you're already looking.
  if (process.stdin.isTTY && !timeoutSeconds) return askInTerminal(text, buttons);
  log(`Waiting for an answer in the "Envoy desk booker" window (${buttons.join(' / ')}).`);
  return showDialog(text, buttons, timeoutSeconds);
}

async function askInTerminal(text, buttons) {
  console.log(`\n${text}\n`);
  if (buttons.length === 1) {
    return buttons[0];
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (;;) {
      buttons.forEach((b, i) => console.log(`  ${i + 1}. ${b}${i === 0 ? '  (Enter)' : ''}`));
      const answer = (await rl.question('> ')).trim();
      if (!answer) return buttons[0];
      const picked = buttons[Number(answer) - 1] ?? buttons.find((b) => b.toLowerCase().startsWith(answer.toLowerCase()));
      if (picked) return picked;
    }
  } finally {
    rl.close();
  }
}

function showDialog(text, buttons, timeoutSeconds) {
  const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const encoded = Buffer.from(DIALOG_PS, 'utf16le').toString('base64');
  return new Promise((resolve) => {
    execFile(
      powershell,
      ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      {
        windowsHide: true,
        env: {
          ...process.env,
          ENVOY_DIALOG_TEXT: text,
          ENVOY_DIALOG_BUTTONS: buttons.join('|'),
          ENVOY_DIALOG_TIMEOUT: String(timeoutSeconds),
        },
      },
      (err, stdout) => {
        if (err) {
          log(`Could not show the dialog: ${err.message}`);
          return resolve(null);
        }
        resolve(stdout.trim() || null);
      },
    );
  });
}

/**
 * Opens Envoy in a visible Edge window on the booking profile so you can sign in (SSO/MFA).
 * The window closes by itself once "Your schedule" shows; closing it yourself also finishes.
 * @returns {Promise<boolean>} whether "Your schedule" was seen
 */
export async function signIn(cfg) {
  const { chromium } = await import('playwright');
  const context = await chromium.launchPersistentContext(cfg.profileDir, {
    channel: cfg.browserChannel,
    headless: false,
    viewport: null,
  });
  const closed = new Promise((resolve) => context.on('close', resolve));
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto(cfg.url).catch(() => {});
  await page.bringToFront().catch(() => {});
  const signedIn = page
    .getByText('Your schedule', { exact: true })
    .first()
    .waitFor({ timeout: 0 })
    .then(() => true, () => false);
  const ok = await Promise.race([signedIn, closed.then(() => false)]);
  if (ok) {
    await page.waitForTimeout(3000).catch(() => {}); // let Envoy finish storing its session
    await context.close().catch(() => {});
  }
  await closed;
  return ok;
}
