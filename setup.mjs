// Asks for your desk, backup desk and floor, and saves them to config.local.json (not in git).
// Run it again any time to change them.
import { NotSetUp, setup } from './lib.mjs';

try {
  await setup({ force: true });
} catch (err) {
  if (!(err instanceof NotSetUp)) throw err;
  console.error(`\n${err.message}`);
  process.exit(3);
}
