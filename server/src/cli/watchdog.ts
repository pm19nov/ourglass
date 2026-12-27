/**
 * Watchdog runner (a systemd user service on the Pi, see deploy/). Every 15 s it asks the server for
 * /api/health and restarts the server or the browser when they are running but no longer working.
 * Every minute it also checks the internet, and joins the Wi-Fi again when nothing gets through (network-watch.ts).
 *
 *   node dist/node/server/src/cli/watchdog.js            act (systemctl --user restart …)
 *   node dist/node/server/src/cli/watchdog.js --dry-run  only log what it would do (for testing on a Mac)
 *
 * Env (also read from .env): PORT (default 8787), WATCHDOG_SERVER_UNIT (ourglass.service), WATCHDOG_KIOSK_UNIT (ourglass-kiosk.service).
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { loadEnv } from '../env.js';
import { decideNetwork, initialNetworkState, NETWORK_WATCH, rejoinCommand } from '../network-watch.js';
import { decide, type HealthSnapshot, initialWatchState } from '../watchdog.js';

// The server's port lives in .env; without this a custom PORT would make every check fail.
loadEnv();

const run = promisify(execFile);
const dryRun = process.argv.includes('--dry-run');
const port = Number(process.env.PORT ?? 8787);
const units = {
  'restart-server': process.env.WATCHDOG_SERVER_UNIT ?? 'ourglass.service',
  'restart-kiosk': process.env.WATCHDOG_KIOSK_UNIT ?? 'ourglass-kiosk.service',
} as const;
const CHECK_EVERY_MS = 15_000;

async function health(): Promise<HealthSnapshot | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(5_000) });
    if (!res.ok) return null;
    const body = (await res.json()) as HealthSnapshot;
    return typeof body.uptimeSeconds === 'number' ? body : null;
  } catch {
    return null;
  }
}

let state = initialWatchState(Date.now());
const log = (msg: string) => console.log(`[watchdog] ${msg}`);
log(`watching http://127.0.0.1:${port}${dryRun ? ' (dry run)' : ''}`);

async function check(): Promise<void> {
  const result = decide(await health(), state, Date.now());
  state = result.state;
  if (result.action === 'none') {
    if (result.reason !== 'healthy') log(result.reason);
    return;
  }
  const unit = units[result.action];
  log(`${result.reason} → restarting ${unit}`);
  if (dryRun) return;
  try {
    await run('systemctl', ['--user', 'restart', unit], { timeout: 30_000 });
  } catch (err) {
    log(`could not restart ${unit}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

const loop = async () => {
  await check().catch((err) => log(`check failed: ${String(err)}`));
  setTimeout(loop, CHECK_EVERY_MS);
};
void loop();

/** Small pages made for this question. By name, so a router that no longer answers DNS counts as offline too. */
const PROBES = [
  { url: 'http://connectivitycheck.gstatic.com/generate_204', status: 204 },
  { url: 'http://detectportal.firefox.com/success.txt', status: 200 },
];

async function online(): Promise<boolean> {
  for (const { url, status } of PROBES) {
    try {
      const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
      await res.body?.cancel();
      if (res.status === status) return true;
    } catch {
      // try the next one
    }
  }
  return false;
}

let network = initialNetworkState();

async function checkNetwork(): Promise<void> {
  const result = decideNetwork(await online(), network, performance.now());
  network = result.state;
  if (result.action === 'none') {
    if (result.reason) log(result.reason);
    return;
  }
  // nmcli's own messages name the Wi-Fi network, so they stay out of the log.
  let command: string[] | null;
  try {
    const { stdout } = await run('nmcli', ['-t', '-f', 'DEVICE,TYPE,STATE,CON-UUID', 'device'], {
      timeout: 10_000,
      env: { ...process.env, LC_ALL: 'C' }, // the states in English
    });
    command = rejoinCommand(stdout);
  } catch {
    log(`${result.reason}; can't check the Wi-Fi (no NetworkManager)`);
    return;
  }
  if (!command) {
    log(`${result.reason}; not on Wi-Fi, or it is already connecting`);
    return;
  }
  log(`${result.reason} → joining the Wi-Fi again`);
  if (dryRun) return;
  try {
    await run('nmcli', command, { timeout: 75_000 });
  } catch {
    log('could not join the Wi-Fi; trying again later');
  }
}

const networkLoop = async () => {
  await checkNetwork().catch((err) => log(`network check failed: ${String(err)}`));
  setTimeout(networkLoop, NETWORK_WATCH.checkEverySeconds * 1000);
};
// Give the Wi-Fi a minute to connect after boot.
setTimeout(networkLoop, NETWORK_WATCH.checkEverySeconds * 1000);
