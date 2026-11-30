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
