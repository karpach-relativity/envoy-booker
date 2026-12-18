// Opens Envoy in a dedicated browser profile so you can sign in once (SSO/MFA by hand).
// The booking script reuses this profile's session. Run again whenever the session expires.
// (When a booking run finds the sign-in expired, it offers to do this for you and then re-runs.)
import { NotSetUp, setup, signIn } from './lib.mjs';

let cfg;
try {
  cfg = await setup(); // asks for your desk first if it isn't set up yet
} catch (err) {
  if (!(err instanceof NotSetUp)) throw err;
  console.error(`\n${err.message}`);
  process.exit(3);
}

console.log('Sign in to Envoy in the browser window that just opened.');
console.log('The window closes by itself once "Your schedule" shows (or close it yourself).');
const ok = await signIn(cfg);
console.log(ok ? 'Saved. You can now run: npm run dry-run' : 'The window was closed before "Your schedule" showed. Run this again if you did not finish signing in.');
