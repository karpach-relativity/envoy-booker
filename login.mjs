// Opens Envoy in a dedicated browser profile so you can sign in once (SSO/MFA by hand).
// The booking script reuses this profile's session. Run again whenever the session expires.
import { chromium } from 'playwright';
import { NotSetUp, setup } from './lib.mjs';

let cfg;
try {
  cfg = await setup(); // asks for your desk first if it isn't set up yet
} catch (err) {
  if (!(err instanceof NotSetUp)) throw err;
  console.error(`\n${err.message}`);
  process.exit(3);
}
const context = await chromium.launchPersistentContext(cfg.profileDir, {
  channel: cfg.browserChannel,
  headless: false,
  viewport: null,
});
const page = context.pages()[0] ?? (await context.newPage());
await page.goto(cfg.url);

console.log('Sign in to Envoy in the browser window that just opened.');
console.log('When you can see "Your schedule", close the browser window to finish.');
await new Promise((resolve) => context.on('close', resolve));
console.log('Saved. You can now run: npm run dry-run');
