/**
 * Watchdog runner (a systemd user service on the Pi, see deploy/). Every 15 s it asks the server for
 * /api/health and restarts the server or the browser when they are running but no longer working.
 * Every minute it also checks the internet. When nothing gets through, it joins the Wi-Fi again, then restarts its
 * driver, and at last the Pi (network-watch.ts). Outages are noted in <DATA_DIR>/network.log, on the card: the journal is
 * in memory and gone after a restart.
 *
 *   node dist/node/server/src/cli/watchdog.js            act (systemctl --user restart …)
 *   node dist/node/server/src/cli/watchdog.js --dry-run  only log what it would do (for testing on a Mac)
 *
 * Env (also read from .env): PORT, DATA_DIR, (default 8787), WATCHDOG_SERVER_UNIT (ourglass.service), WATCHDOG_KIOSK_UNIT (ourglass-kiosk.service).
 */
import { execFile } from 'node:child_process';
import { appendFile, mkdir, readdir, readFile, readlink, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { loadEnv } from '../env.js';
import {
  decideNetwork,
  initialNetworkState,
  NETWORK_WATCH,
  rejoinCommand,
  routerAddress,
  wifiDevice,
  withoutNames,
} from '../network-watch.js';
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

const dataDir = path.resolve(process.env.DATA_DIR ?? './data');
const NETWORK_LOG = path.join(dataDir, 'network.log');
/** When the Pi was last restarted for the network (wall clock: it has to survive the restart). */
const REBOOTED = path.join(dataDir, 'network-reboot');
const quiet = (cmd: string, args: string[], timeout = 10_000) =>
  run(cmd, args, { timeout, env: { ...process.env, LC_ALL: 'C', PATH: `${process.env.PATH ?? ''}:/usr/sbin:/sbin` } }).then(
    (r) => r.stdout,
    () => '',
  );

/** Logs, and keeps it on the card (200 KB at most, twice). */
async function note(msg: string, details = ''): Promise<void> {
  log(msg);
  if (dryRun) return;
  try {
    await mkdir(dataDir, { recursive: true });
    if (((await stat(NETWORK_LOG).catch(() => null))?.size ?? 0) > 200_000) await rename(NETWORK_LOG, `${NETWORK_LOG}.1`);
    await appendFile(NETWORK_LOG, `${new Date().toISOString()} ${msg}\n${details ? `${details.replace(/^/gm, '    ')}\n` : ''}`);
  } catch {
    // The card is full or read-only: the journal has it.
  }
}

/** What the radio looks like while nothing gets through, to find the cause afterwards. */
async function evidence(device: string): Promise<string> {
  const [link, counters, kernel, up] = await Promise.all([
    quiet('iw', ['dev', device, 'link']),
    quiet('iw', ['dev', device, 'station', 'dump']),
    quiet('sudo', ['-n', 'dmesg']),
    quiet('uptime', []),
  ]);
  const radio = kernel
    .split('\n')
    .filter((l) => /brcm|cfg80211|ieee80211|wlan|mmc1|voltage|oom/i.test(l))
    .slice(-15);
  return withoutNames([up, link, counters, ...radio].join('\n'));
}

async function routerAnswers(): Promise<boolean> {
  const router = routerAddress(await quiet('ip', ['-4', 'route', 'show', 'default'])) ?? lastRouter;
  if (!router) return false;
  lastRouter = router;
  return (await quiet('ping', ['-n', '-c', '3', '-W', '2', router])) !== '';
}
let lastRouter: string | null = null;

/** Unloads and loads the Wi-Fi driver, with whatever sits on top of it (its name differs per chip maker). */
async function reloadDriver(device: string): Promise<void> {
  const driver = path.basename(await readlink(`/sys/class/net/${device}/device/driver/module`));
  const above = await readdir(`/sys/module/${driver}/holders`).catch(() => []);
  // Loading it again matters most: also when unloading failed halfway.
  try {
    await run('sudo', ['-n', 'modprobe', '-r', ...above, driver], { timeout: 30_000 });
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  } finally {
    await run('sudo', ['-n', 'modprobe', driver], { timeout: 30_000 });
  }
}

async function mayReboot(): Promise<boolean> {
  const at = Number(await readFile(REBOOTED, 'utf8').catch(() => '0'));
  // A Pi has no clock of its own: after a restart without internet the time can be behind, but never ahead.
  if (at && Date.now() - at < NETWORK_WATCH.rebootEverySeconds * 1000) return false;
  const h = await health();
  return !h?.game?.playing;
}

let network = initialNetworkState();

async function checkNetwork(): Promise<void> {
  const [up, router] = await Promise.all([online(), routerAnswers()]);
  const result = decideNetwork({ online: up, router, mayReboot: !up && (await mayReboot()) }, network, performance.now());
  network = result.state;
  if (result.action === 'none') {
    if (result.reason) await note(result.reason);
    return;
  }
  const devices = await quiet('nmcli', ['-t', '-f', 'DEVICE,TYPE,STATE,CON-UUID', 'device']);
  const device = wifiDevice(devices);
  if (!device) return note(`${result.reason}; not on Wi-Fi`);
  if (result.action === 'rejoin') {
    const command = rejoinCommand(devices);
    if (!command) return note(`${result.reason}; the Wi-Fi is already connecting`);
    await note(`${result.reason} → joining the Wi-Fi again`, await evidence(device));
    if (dryRun) return;
    // nmcli's own messages name the Wi-Fi network, so they stay out of the log.
    await run('nmcli', command, { timeout: 75_000 }).catch(() => note('could not join the Wi-Fi'));
  } else if (result.action === 'reload') {
    await note(`${result.reason} → restarting the Wi-Fi driver`, await evidence(device));
    if (dryRun) return;
    await reloadDriver(device).catch(() => note('could not restart the Wi-Fi driver'));
  } else {
    await note(`${result.reason} → restarting the Pi`, await evidence(device));
    if (dryRun) return;
    // Without the note of when, it could restart over and over: then rather not at all.
    await writeFile(REBOOTED, String(Date.now()));
    await run('sudo', ['-n', 'systemctl', 'reboot'], { timeout: 30_000 }).catch(() => note('could not restart the Pi'));
  }
}

const networkLoop = async () => {
  await checkNetwork().catch((err) => log(`network check failed: ${String(err)}`));
  setTimeout(networkLoop, NETWORK_WATCH.checkEverySeconds * 1000);
};
// Give the Wi-Fi a minute to connect after boot.
setTimeout(networkLoop, NETWORK_WATCH.checkEverySeconds * 1000);
