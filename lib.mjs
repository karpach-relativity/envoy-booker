import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.dirname(fileURLToPath(import.meta.url));

export function loadConfig() {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  cfg.profileDir = path.resolve(ROOT, cfg.profileDir);
  return cfg;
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
