import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';

const DEFAULT_TIMEOUT = 60000;
const PROBE_INTERVAL_MS = 250;
// Long enough for a dev server that renders its first page slowly: giving up
// on it too soon would start a second server on the same port.
const PROBE_TIMEOUT_MS = 5000;
const STOP_TIMEOUT_MS = 5000;
const OUTPUT_LINES = 20;
const OUTPUT_CHARS = 64 * 1024;
const SIGNALS = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };

const isWindows = process.platform === 'win32';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function webServerError(message, fields) {
  return Object.assign(new Error(message), { name: 'WebServerError', output: [], ...fields });
}

export function parseWebServer(value) {
  if (value === undefined) return null;
  const command = value?.command;
  if (typeof command !== 'string' || command.trim() === '') {
    throw webServerError(
      `Invalid "webServer" in twd.config.json: expected an object with a "command", got ${JSON.stringify(value)}.`,
      { reason: 'config' }
    );
  }
  const timeout = value.timeout ?? DEFAULT_TIMEOUT;
  if (!Number.isFinite(timeout) || timeout <= 0) {
    throw webServerError(
      `Invalid "webServer.timeout" in twd.config.json: expected milliseconds above 0, got ${JSON.stringify(timeout)}.`,
      { reason: 'config' }
    );
  }
  return { command, timeout };
}

// Any HTTP response counts, and so does a certificate Node does not trust:
// both mean that something is listening.
async function isUp(url, timeoutMs) {
  try {
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    response.body?.cancel().catch(() => {});
    return true;
  } catch (error) {
    return /CERT|UNABLE_TO_VERIFY/.test(error?.cause?.code ?? '');
  }
}

// The shell, npm and the server under it share a process group, so one signal
// reaches them all. Windows has no groups; taskkill walks the tree instead.
function killTree(pid, signal) {
  if (isWindows) {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {
    // Already gone.
  }
}

// Like npm scripts: node_modules/.bin of this folder and its parents come first,
// so a bare "vite" also works when twd-cli was not started through npx.
function commandEnv() {
  // Windows spells it "Path", and a copy of process.env is case-sensitive.
  const key = Object.keys(process.env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
  const dirs = [];
  for (let dir = process.cwd(); ; dir = path.dirname(dir)) {
    dirs.push(path.join(dir, 'node_modules', '.bin'));
    if (dir === path.dirname(dir)) break;
  }
  if (process.env[key]) dirs.push(process.env[key]);
  return { ...process.env, [key]: dirs.join(path.delimiter) };
}

function launch(command) {
  const child = spawn(command, {
    shell: true,
    env: commandEnv(),
    detached: !isWindows,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let text = '';
  const collect = (data) => { text = (text + data).slice(-OUTPUT_CHARS); };
  child.stdout.setEncoding('utf8').on('data', collect);
  child.stderr.setEncoding('utf8').on('data', collect);

  let exit = null;
  const exited = new Promise((resolve) => {
    const settle = (result) => { exit ??= result; resolve(); };
    child.once('exit', (code, signal) => settle({ code, signal }));
    child.once('error', (error) => { collect(error.message); settle({ code: null, signal: null }); });
  });
  // Fires once every process holding the output pipes is gone, not only the shell.
  const closed = new Promise((resolve) => { child.once('close', resolve); });

  // Ctrl+C never reaches a separate process group, and puppeteer answers it
  // with process.exit, which skips every finally. 'exit' covers both.
  const onExit = () => { if (child.pid) killTree(child.pid, 'SIGTERM'); };
  const onSignal = (signal) => process.exit(SIGNALS[signal]);
  process.once('exit', onExit);
  for (const signal of Object.keys(SIGNALS)) process.once(signal, onSignal);

  let stopping = null;
  const stop = () => {
    stopping ??= (async () => {
      if (child.pid) {
        killTree(child.pid, 'SIGTERM');
        await Promise.race([closed, sleep(STOP_TIMEOUT_MS)]);
        if (!isWindows) killTree(child.pid, 'SIGKILL');
      }
      process.off('exit', onExit);
      for (const signal of Object.keys(SIGNALS)) process.off(signal, onSignal);
    })();
    return stopping;
  };

  return {
    exited,
    stop,
    getExit: () => exit,
    output: () => stripVTControlCharacters(text).split(/\r?\n/).filter((line) => line.trim()).slice(-OUTPUT_LINES),
  };
}

/**
 * Uses the server already answering at `url`, or starts `webServer.command` and
 * waits for it. `stop()` only ever stops a server started here.
 */
export async function startWebServer({ url, webServer: { command, timeout } }) {
  if (await isUp(url, PROBE_TIMEOUT_MS)) {
    console.log(`Using the server already running at ${url}`);
    return { started: false, readyMs: 0, stop: async () => {} };
  }

  console.log(`Starting "${command}" ...`);
  const startedAt = Date.now();
  const server = launch(command);

  while (true) {
    const left = timeout - (Date.now() - startedAt);
    const up = left > 0
      && await Promise.race([isUp(url, Math.min(left, PROBE_TIMEOUT_MS)), server.exited]);

    const exit = server.getExit();
    if (exit) {
      // stop() also waits for the output still in the pipes.
      await server.stop();
      const how = exit.signal ? `was killed by ${exit.signal}` : `exited with code ${exit.code}`;
      throw webServerError(`"${command}" ${how} before ${url} answered.`, {
        reason: 'exit', exitCode: exit.code, output: server.output(),
      });
    }
    if (up) break;
    if (left <= 0) {
      await server.stop();
      throw webServerError(`${url} did not answer within ${timeout}ms of starting "${command}".`, {
        reason: 'timeout', output: server.output(),
      });
    }
    await Promise.race([sleep(Math.min(PROBE_INTERVAL_MS, left)), server.exited]);
  }

  const readyMs = Date.now() - startedAt;
  console.log(`Started "${command}" (ready in ${(readyMs / 1000).toFixed(1)}s)`);
  return { started: true, readyMs, stop: server.stop };
}
