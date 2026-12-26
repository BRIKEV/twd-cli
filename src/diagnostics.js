const NET_ERRORS = ['ERR_CONNECTION_REFUSED', 'ERR_NAME_NOT_RESOLVED', 'ERR_ADDRESS_UNREACHABLE'];

export function isProtocolTimeout(error) {
  const message = error && error.message ? error.message : '';
  return (
    (error && error.name === 'ProtocolError' && /timed out/i.test(message)) ||
    /protocolTimeout/i.test(message)
  );
}

const WEB_SERVER_EXAMPLE = '"webServer": { "command": "npm run dev" }';

function explainWebServerError({ reason, exitCode, output }) {
  if (reason === 'config') return `Write it as ${WEB_SERVER_EXAMPLE}.`;

  const wrote = output.length > 0
    ? `Last lines of its output:\n${output.map((line) => `  ${line}`).join('\n')}`
    : 'The command wrote no output.';
  if (reason === 'timeout') {
    return (
      `${wrote}\n\n` +
      'If the server came up on another port, free the port or fix "url" in twd.config.json\n' +
      '(Vite moves to the next free port unless it has --strictPort).\n' +
      'If it is only slow, raise "webServer.timeout" in twd.config.json.'
    );
  }
  return exitCode === 0
    ? `${wrote}\n\nThe command has to keep running while the tests run, not start the server in the background.`
    : wrote;
}

export function explainError(error, config = {}) {
  if (!error || typeof error.message !== 'string') return null;
  const message = error.message;

  if (error.name === 'WebServerError') return explainWebServerError(error);

  const netMatch = message.match(/net::(ERR_[A-Z_]+)/);
  if (netMatch && NET_ERRORS.includes(netMatch[1])) {
    return (
      `Could not reach ${config.url} (${netMatch[1]}).\n` +
      'Is your dev server running? Start it (e.g. `npm run dev`) or fix "url" in twd.config.json.' +
      (config.webServer ? '' : `\nTo let twd-cli start it for you, add ${WEB_SERVER_EXAMPLE} to twd.config.json.`)
    );
  }

  if (error.name === 'TimeoutError' && message.includes('#twd-sidebar-root')) {
    return (
      `Page loaded but the TWD sidebar (#twd-sidebar-root) did not appear within ${config.timeout}ms.\n` +
      'Ensure twd-js is initialized in your app and your tests are registered.\n' +
      'If the app is slow to start, raise "timeout" in twd.config.json.'
    );
  }

  if (error.name === 'TimeoutError' && /Navigation timeout/i.test(message)) {
    return (
      `${config.url} did not finish loading within ${config.navigationTimeout}ms.\n` +
      'The dev server answered, so it is up but slow, which is common on a cold start in CI.\n' +
      'Raise "navigationTimeout" in twd.config.json (0 = no timeout).'
    );
  }

  if (isProtocolTimeout(error)) {
    return (
      'A single chunk of tests exceeded Puppeteer\'s protocolTimeout — usually one very\n' +
      'slow or hanging test. Any results printed above are partial (from chunks that\n' +
      'finished). Raise "protocolTimeout" in twd.config.json (0 = no timeout), or lower\n' +
      '"chunkSize" so less work rides on each call.'
    );
  }

  if (/Could not find Chrome|Failed to launch the browser process/.test(message)) {
    return (
      'Puppeteer could not launch Chrome.\n' +
      'Run `npx puppeteer browsers install chrome`, or adjust "puppeteerArgs" in twd.config.json.'
    );
  }

  return null;
}
