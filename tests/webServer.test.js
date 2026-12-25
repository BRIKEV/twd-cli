import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { parseWebServer, startWebServer } from '../src/webServer.js';

const freePort = async () => {
  const probe = net.createServer().listen(0);
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  await once(probe, 'close');
  return port;
};

const nodeCommand = (code) => `"${process.execPath}" -e "${code}"`;
const serverCommand = (port, status = 200) =>
  nodeCommand(`require('http').createServer((q,s)=>{s.statusCode=${status};s.end()}).listen(${port})`);

const answers = (url) => fetch(url).then(() => true, () => false);

describe('parseWebServer', () => {
  it('returns null without the key', () => {
    expect(parseWebServer(undefined)).toBeNull();
  });

  it('applies the default timeout', () => {
    expect(parseWebServer({ command: 'npm run dev' })).toEqual({ command: 'npm run dev', timeout: 60000 });
  });

  it('keeps a given timeout', () => {
    expect(parseWebServer({ command: 'npm run dev', timeout: 5000 }).timeout).toBe(5000);
  });

  it.each([['npm run dev'], [null], [[]], [{}], [{ command: '  ' }], [{ command: 3 }]])(
    'refuses %j, naming the key',
    (value) => {
      expect(() => parseWebServer(value)).toThrow(/"webServer" in twd\.config\.json/);
    }
  );

  it.each([[0], [-1], ['5000'], [NaN]])('refuses a timeout of %j', (timeout) => {
    expect(() => parseWebServer({ command: 'x', timeout })).toThrow(/"webServer\.timeout" in twd\.config\.json/);
  });
});

describe('startWebServer', () => {
  let log;
  let port;
  let url;
  let server;
  let existing;

  beforeEach(async () => {
    log = vi.spyOn(console, 'log').mockImplementation(() => {});
    port = await freePort();
    url = `http://localhost:${port}`;
  });

  afterEach(async () => {
    await server?.stop();
    server = null;
    if (existing) {
      existing.closeAllConnections();
      existing.close();
      existing = null;
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const start = (command, timeout = 10000) => startWebServer({ url, webServer: { command, timeout } });
  const printed = () => log.mock.calls.map(([line]) => line);

  it.each([[200], [404], [302]])('uses a server that already answers %i, and leaves it running', async (status) => {
    existing = http.createServer((req, res) => {
      res.writeHead(status, status === 302 ? { location: 'http://localhost:1/' } : {});
      res.end();
    }).listen(port);
    await once(existing, 'listening');

    server = await start(nodeCommand('process.exit(9)'));

    expect(server.started).toBe(false);
    expect(printed()).toEqual([`Using the server already running at ${url}`]);
    await server.stop();
    expect(existing.listening).toBe(true);
  });

  it('counts a certificate it does not trust as an answer', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(
      Object.assign(new TypeError('fetch failed'), { cause: { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' } })
    ));
    server = await start(nodeCommand('process.exit(9)'));
    expect(server.started).toBe(false);
  });

  it('starts the command, waits for the url and stops it', async () => {
    const command = serverCommand(port, 404);
    server = await start(command);

    expect(server.started).toBe(true);
    expect(server.readyMs).toBeGreaterThanOrEqual(0);
    expect(printed()[0]).toBe(`Starting "${command}" ...`);
    expect(printed()[1]).toMatch(/^Started ".*" \(ready in \d+\.\ds\)$/);
    expect(printed()).toHaveLength(2);

    await server.stop();
    expect(await answers(url)).toBe(false);
  });

  it.each([['the project', '.'], ['a parent folder', 'apps/web']])(
    'finds a command installed in node_modules/.bin of %s',
    async (_where, cwd) => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'twd-web-server-'));
      try {
        const bin = path.join(root, 'node_modules/.bin');
        fs.mkdirSync(bin, { recursive: true });
        fs.mkdirSync(path.join(root, cwd), { recursive: true });
        fs.writeFileSync(path.join(bin, 'twd-fake-server'), `#!/bin/sh\nexec ${serverCommand(port)}\n`, { mode: 0o755 });
        vi.spyOn(process, 'cwd').mockReturnValue(path.join(root, cwd));

        server = await start('twd-fake-server');

        expect(server.started).toBe(true);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
  );

  it('stops the processes under the command too', async () => {
    // The shell stays as the parent of a server that is not its last command.
    server = await start(`${serverCommand(port)} && echo done`);
    await server.stop();
    expect(await answers(url)).toBe(false);
  });

  it('removes its process listeners when it stops', async () => {
    const count = () => ['SIGINT', 'SIGTERM', 'SIGHUP', 'exit'].map((e) => process.listenerCount(e));
    const before = count();
    server = await start(serverCommand(port));
    expect(count()).toEqual(before.map((n) => n + 1));
    await server.stop();
    expect(count()).toEqual(before);
  });

  it('fails with the exit code and the output when the command exits early', async () => {
    const error = await start(nodeCommand("console.log('\\u001b[31mport in use\\u001b[39m');process.exit(3)"))
      .catch((e) => e);

    expect(error.name).toBe('WebServerError');
    expect(error.reason).toBe('exit');
    expect(error.message).toMatch(/exited with code 3 before .* answered/);
    expect(error.output).toEqual(['port in use']);
  });

  it('keeps only the last lines of the output', async () => {
    const error = await start(nodeCommand('for(let i=1;i<=50;i++)console.log(i);process.exitCode=1')).catch((e) => e);
    expect(error.output).toHaveLength(20);
    expect(error.output.at(-1)).toBe('50');
  });

  it('fails after the timeout and stops the command', async () => {
    const other = await freePort();
    const command = nodeCommand(
      `require('http').createServer((q,s)=>s.end()).listen(${other},()=>console.log('up on another port'))`
    );
    const error = await start(command, 1500).catch((e) => e);

    expect(error.reason).toBe('timeout');
    expect(error.message).toContain(`${url} did not answer within 1500ms`);
    expect(error.output).toEqual(['up on another port']);
    expect(await answers(`http://localhost:${other}`)).toBe(false);
  });

  it.skipIf(process.platform === 'win32').each([['SIGINT', 130], ['SIGTERM', 143]])(
    'stops the server when twd-cli gets %s',
    async (signal, code) => {
      const child = spawn(process.execPath, [
        '--input-type=module', '-e',
        `import { startWebServer } from './src/webServer.js';
         await startWebServer(${JSON.stringify({ url, webServer: { command: serverCommand(port), timeout: 10000 } })});
         console.log('READY'); setInterval(() => {}, 1000);`,
      ], { cwd: fileURLToPath(new URL('..', import.meta.url)) });
      let out = '';
      await new Promise((resolve, reject) => {
        child.stdout.on('data', (d) => { out += d; if (out.includes('READY')) resolve(); });
        child.once('exit', () => reject(new Error(`exited early: ${out}`)));
      });

      child.kill(signal);
      const [exitCode] = await once(child, 'exit');

      expect(exitCode).toBe(code);
      await vi.waitFor(async () => expect(await answers(url)).toBe(false), { timeout: 3000 });
    }
  );
});
