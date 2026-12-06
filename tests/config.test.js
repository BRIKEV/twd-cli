import { expect, describe, it, beforeEach, afterEach, vi } from 'vitest';
import { loadConfig, DEFAULT_RECORD, DEFAULT_REPORT, resolveReportOptions } from '../src/config.js';
import fs from 'fs';
import path from 'path';

vi.mock('fs');

describe('loadConfig', () => {
  const mockCwd = '/mock/project';
  const originalCwd = process.cwd;

  beforeEach(() => {
    process.cwd = vi.fn(() => mockCwd);
    vi.clearAllMocks();
  });

  afterEach(() => {
    process.cwd = originalCwd;
  });

  it('should load default config when no config file exists', () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);

    const config = loadConfig();

    expect(config).toEqual({
      url: 'http://localhost:5173',
      timeout: 10000,
      navigationTimeout: 30000,
      warmup: false,
      coverage: true,
      coverageDir: './coverage',
      nycOutputDir: './.nyc_output',
      headless: true,
      puppeteerArgs: ['--no-sandbox', '--disable-setuid-sandbox'],
      retryCount: 2,
      protocolTimeout: 300000,
      maxFailures: 10,
      chunkSize: 10,
      cpuThrottle: 1,
      viewport: { width: 1280, height: 800 },
      snapshotDir: '__twd_snapshots__',
      record: DEFAULT_RECORD,
      report: DEFAULT_REPORT,
    });
    expect(fs.existsSync).toHaveBeenCalledWith(path.resolve(mockCwd, 'twd.config.json'));
  });

  it('should merge user config with defaults when config file exists', () => {
    const userConfig = {
      url: 'http://localhost:3000',
      coverage: false,
    };

    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify(userConfig));

    const config = loadConfig();

    expect(config).toEqual({
      url: 'http://localhost:3000',
      timeout: 10000,
      navigationTimeout: 30000,
      warmup: false,
      coverage: false,
      coverageDir: './coverage',
      nycOutputDir: './.nyc_output',
      headless: true,
      puppeteerArgs: ['--no-sandbox', '--disable-setuid-sandbox'],
      retryCount: 2,
      protocolTimeout: 300000,
      maxFailures: 10,
      chunkSize: 10,
      cpuThrottle: 1,
      viewport: { width: 1280, height: 800 },
      snapshotDir: '__twd_snapshots__',
      record: DEFAULT_RECORD,
      report: DEFAULT_REPORT,
    });
    expect(fs.readFileSync).toHaveBeenCalledWith(
      path.resolve(mockCwd, 'twd.config.json'),
      'utf-8'
    );
  });

  it('should override all default values when user provides full config', () => {
    const userConfig = {
      url: 'http://localhost:8080',
      timeout: 20000,
      navigationTimeout: 90000,
      warmup: false,
      coverage: false,
      coverageDir: './custom-coverage',
      nycOutputDir: './custom-nyc',
      headless: false,
      puppeteerArgs: ['--disable-dev-shm-usage'],
      retryCount: 3,
      protocolTimeout: 600000,
      maxFailures: 5,
      chunkSize: 20,
      cpuThrottle: 6,
    };

    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify(userConfig));

    const config = loadConfig();

    expect(config).toEqual({
      ...userConfig,
      viewport: { width: 1280, height: 800 },
      snapshotDir: '__twd_snapshots__',
      record: DEFAULT_RECORD,
      report: DEFAULT_REPORT,
    });
  });

  it('should return defaults and warn when config file has invalid JSON', () => {
    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue('{ invalid json }');

    const config = loadConfig();

    expect(config).toEqual({
      url: 'http://localhost:5173',
      timeout: 10000,
      navigationTimeout: 30000,
      warmup: false,
      coverage: true,
      coverageDir: './coverage',
      nycOutputDir: './.nyc_output',
      headless: true,
      puppeteerArgs: ['--no-sandbox', '--disable-setuid-sandbox'],
      retryCount: 2,
      protocolTimeout: 300000,
      maxFailures: 10,
      chunkSize: 10,
      cpuThrottle: 1,
      viewport: { width: 1280, height: 800 },
      snapshotDir: '__twd_snapshots__',
      record: DEFAULT_RECORD,
      report: DEFAULT_REPORT,
    });
    expect(consoleWarnSpy).toHaveBeenCalledWith(
      expect.stringContaining('Warning: Could not parse twd.config.json'),
      expect.any(String)
    );

    consoleWarnSpy.mockRestore();
  });

  it('should allow user to configure retryCount', () => {
    const userConfig = {
      retryCount: 3,
    };

    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify(userConfig));

    const config = loadConfig();

    expect(config.retryCount).toBe(3);
    expect(config.url).toBe('http://localhost:5173');
  });

  it('should default protocolTimeout and allow user override', () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);
    expect(loadConfig().protocolTimeout).toBe(300000);

    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ protocolTimeout: 0 }));
    expect(loadConfig().protocolTimeout).toBe(0);
  });

  it('should default navigationTimeout to 30000 and allow user override', () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);
    expect(loadConfig().navigationTimeout).toBe(30000);

    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ navigationTimeout: 90000 }));
    expect(loadConfig().navigationTimeout).toBe(90000);
    expect(loadConfig().timeout).toBe(10000);
  });

  it('should leave warmup off by default and turn it on from the config', () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);
    expect(loadConfig().warmup).toBe(false);

    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ warmup: true }));
    expect(loadConfig().warmup).toBe(true);
  });

  it('should handle partial user config correctly', () => {
    const userConfig = {
      headless: false,
    };

    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify(userConfig));

    const config = loadConfig();

    expect(config.headless).toBe(false);
    expect(config.url).toBe('http://localhost:5173');
    expect(config.timeout).toBe(10000);
  });

  it('defaults maxFailures to 10 and chunkSize to 10', () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);
    const config = loadConfig();
    expect(config.maxFailures).toBe(10);
    expect(config.chunkSize).toBe(10);
  });

  it('defaults cpuThrottle to 1, which is full speed', () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);
    expect(loadConfig().cpuThrottle).toBe(1);
  });

  it('lets the user set cpuThrottle for a slowed CI job', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ cpuThrottle: 4 }));
    expect(loadConfig().cpuThrottle).toBe(4);
  });

  it('allows user to override maxFailures and chunkSize (0 disables bail)', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(
      JSON.stringify({ maxFailures: 0, chunkSize: 25 })
    );
    const config = loadConfig();
    expect(config.maxFailures).toBe(0);
    expect(config.chunkSize).toBe(25);
  });

  it('includes fully populated record defaults when no config file exists', () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);

    expect(loadConfig().record).toEqual({
      enabled: false,
      dir: null,
      filename: null,
      maxClips: 20,
      format: 'mp4',
      viewport: { width: 1280, height: 1600, deviceScaleFactor: 1 },
      fps: 30,
      speed: 1,
      pace: 300,
      preRoll: 0,
      postRoll: 500,
      hideSidebar: true,
      ffmpegPath: 'ffmpeg',
    });
  });

  it('merges a partial postRoll without dropping the other record defaults', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(
      JSON.stringify({ record: { postRoll: 0 } })
    );

    const { record } = loadConfig();

    expect(record.postRoll).toBe(0);
    expect(record.preRoll).toBe(0);
    expect(record.format).toBe('mp4');
    expect(record.viewport).toEqual({ width: 1280, height: 1600, deviceScaleFactor: 1 });
  });

  it('merges a partial record block instead of replacing it', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(
      JSON.stringify({ record: { enabled: true, format: 'webm' } })
    );

    const { record } = loadConfig();

    expect(record.enabled).toBe(true);
    expect(record.format).toBe('webm');
    // every other default must survive
    expect(record.dir).toBeNull();
    expect(record.fps).toBe(30);
    expect(record.speed).toBe(1);
    expect(record.hideSidebar).toBe(true);
    expect(record.ffmpegPath).toBe('ffmpeg');
    expect(record.viewport).toEqual({ width: 1280, height: 1600, deviceScaleFactor: 1 });
  });

  it('merges a partial record.viewport instead of replacing it', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(
      JSON.stringify({ record: { viewport: { width: 1920 } } })
    );

    expect(loadConfig().record.viewport).toEqual({
      width: 1920,
      height: 1600,
      deviceScaleFactor: 1,
    });
  });

  it('leaves record at defaults when the user config omits it', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ headless: false }));

    const config = loadConfig();

    expect(config.headless).toBe(false);
    expect(config.record.enabled).toBe(false);
    expect(config.record.format).toBe('mp4');
  });

  it('defaults record.pace to 300 so a plain --record run is watchable', () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);

    expect(loadConfig().record.pace).toBe(300);
  });

  it('merges a partial record.pace without dropping the other record defaults', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(
      JSON.stringify({ record: { pace: 500 } })
    );

    const { record } = loadConfig();

    expect(record.pace).toBe(500);
    expect(record.postRoll).toBe(500);
    expect(record.format).toBe('mp4');
    expect(record.viewport).toEqual({ width: 1280, height: 1600, deviceScaleFactor: 1 });
  });

  it('defaults maxClips to 20', () => {
    expect(DEFAULT_RECORD.maxClips).toBe(20);
  });

  it('defaults the report block', () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);
    expect(loadConfig().report).toEqual({ dir: './.twd/report', formats: ['html', 'markdown'] });
  });

  it('merges a partial report block over the defaults', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ report: { dir: 'out' } }));
    expect(loadConfig().report).toEqual({ dir: 'out', formats: ['html', 'markdown'] });
  });

  it('keeps "report": false', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ report: false }));
    expect(loadConfig().report).toBe(false);
  });

});
describe('loadConfig snapshot settings', () => {
  const mockCwd = '/mock/project';
  const originalCwd = process.cwd;

  beforeEach(() => {
    process.cwd = vi.fn(() => mockCwd);
    vi.clearAllMocks();
  });

  afterEach(() => {
    process.cwd = originalCwd;
  });

  const withConfig = (userConfig) => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify(userConfig));
  };

  it('defaults the viewport to 1280x800', () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);

    expect(loadConfig().viewport).toEqual({ width: 1280, height: 800 });
  });

  it('defaults snapshotDir to __twd_snapshots__', () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);

    expect(loadConfig().snapshotDir).toBe('__twd_snapshots__');
  });

  it('merges a partial viewport over the default instead of wiping it', () => {
    // A flat spread would drop `height` and hand puppeteer an undefined, so the
    // viewport gets the same two level merge record.viewport already has.
    withConfig({ viewport: { width: 375 } });

    expect(loadConfig().viewport).toEqual({ width: 375, height: 800 });
  });

  it('lets snapshotDir be overridden', () => {
    withConfig({ snapshotDir: 'snapshots' });

    expect(loadConfig().snapshotDir).toBe('snapshots');
  });

  it('keeps record.viewport independent of the top level viewport', () => {
    // record.viewport is the video's dimensions and means something different.
    withConfig({ viewport: { width: 375, height: 667 } });

    const config = loadConfig();
    expect(config.viewport).toEqual({ width: 375, height: 667 });
    expect(config.record.viewport).toEqual({ width: 1280, height: 1600, deviceScaleFactor: 1 });
  });
});

describe('resolveReportOptions', () => {
  it('defaults to .twd/report with html and markdown', () => {
    expect(resolveReportOptions(undefined)).toEqual({
      dir: './.twd/report', formats: ['html', 'markdown'], unknownFormats: [],
    });
  });

  it('is off for "report": false', () => {
    expect(resolveReportOptions(false)).toBeNull();
  });

  it('is off for --no-report even when config enables it', () => {
    expect(resolveReportOptions({ dir: 'x' }, { noReport: true })).toBeNull();
  });

  it('lets --report-dir win over report.dir', () => {
    expect(resolveReportOptions({ dir: 'x' }, { reportDir: 'y' }).dir).toBe('y');
  });

  it('separates formats it does not know', () => {
    const options = resolveReportOptions({ formats: ['html', 'junit'] });
    expect(options.formats).toEqual(['html']);
    expect(options.unknownFormats).toEqual(['junit']);
  });

  it('allows json-only by listing no derived formats', () => {
    expect(resolveReportOptions({ formats: [] }).formats).toEqual([]);
  });
});
