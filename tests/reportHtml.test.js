import { describe, it, expect } from 'vitest';
import { renderHtml } from '../src/reportHtml.js';
import { report, contractResult, invalid } from './reportFixtures.js';

describe('renderHtml', () => {
  it('shows the viewport of a failed test as a chip', () => {
    const html = renderHtml(report({
      tests: [{ id: 't1', status: 'fail', error: 'boom', viewport: 'mobile' }],
    }));
    expect(html).toContain('<span class="chip">mobile</span>');
  });

  it('shows the app ready and tests split next to the duration', () => {
    expect(renderHtml(report())).not.toContain('app ready');
    const html = renderHtml(report({ appReadyMs: 5_000 }));
    expect(html).toContain('12.4s (app ready 5.0s, tests 7.4s) · http://localhost:5173');
  });

  it('shows the warm-up in the split when the run warmed up', () => {
    const html = renderHtml(report({ appReadyMs: 5_000, warmupMs: 3_000 }));
    expect(html).toContain('12.4s (app ready 5.0s, warm-up 3.0s, tests 4.4s) · http://localhost:5173');
  });

  it('shows the dev server start apart from the duration', () => {
    expect(renderHtml(report())).not.toContain('dev server start');
    const html = renderHtml(report({ appReadyMs: 5_000, webServerMs: 8_200 }));
    expect(html).toContain('dev server start 8.2s + 12.4s (app ready 5.0s, tests 7.4s) · http://localhost:5173');
  });

  it('shows how long each test took in the all-tests list', () => {
    const html = renderHtml(report({ tests: [
      { id: 't1', status: 'pass', durationMs: 840 },
      { id: 't2', status: 'pass', durationMs: 2_340 },
      { id: 't3', status: 'skip' },
    ] }));
    expect(html).toContain('Invoices &gt; shows empty state <span class="muted">840ms</span>');
    expect(html).toContain('Invoices &gt; loads <span class="muted">2.3s</span>');
    expect(html).toContain('Invoices &gt; matches layout</li>');
  });

  it('is one self-contained document', () => {
    const html = renderHtml(report());
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).not.toMatch(/<link|<script src|https?:\/\/(?!localhost)/);
  });

  it('shows the verdict and counts', () => {
    const html = renderHtml(report({ tests: [
      { id: 't1', status: 'pass' },
      { id: 't2', status: 'pass' },
      { id: 't3', status: 'fail', error: 'e' }
    ]}));
    expect(html).toContain('class="badge failed">FAILED<');
    expect(html).toMatch(/<b>2<\/b> passed/);
    expect(html).toMatch(/<b>1<\/b> failed/);
  });

  it('has no needs-attention section on a green run', () => {
    const html = renderHtml(report());
    expect(html).toContain('class="badge passed">PASSED<');
    expect(html).not.toContain('Needs attention');
  });

  it('shows a flaky test under needs attention with its pass count', () => {
    const html = renderHtml(report({
      repeat: 10,
      tests: [{ id: 't1', status: 'fail', error: 'boom', runs: 10, passes: 8, skips: 0 }],
    }));
    expect(html).toContain('Needs attention (1)');
    expect(html).toContain('flaky · 8/10 passed');
    expect(html).toContain('>10<');
  });

  it('shows a pass count for a test that failed every round without calling it flaky', () => {
    const html = renderHtml(report({
      tests: [{ id: 't1', status: 'fail', error: 'boom', runs: 10, passes: 0, skips: 0 }],
    }));
    expect(html).toContain('0/10 passed');
    expect(html).not.toContain('flaky');
  });

  it('puts a contract error next to test failures', () => {
    const html = renderHtml(report({ contracts: { results: [contractResult({ validation: invalid() })] } }));
    expect(html).toContain('Needs attention (1)');
    expect(html).toContain('GET /invoices 200');
    expect(html).toContain('used by Invoices &gt; loads');
  });

  it('embeds a snapshot diff from images', () => {
    const html = renderHtml(
      report({ snapshots: [{ name: 'form', file: 'snapshots/form.failed.png' }] }),
      { images: { 'snapshots/form.failed.png': 'data:image/png;base64,AAAA' } },
    );
    expect(html).toContain('src="data:image/png;base64,AAAA"');
  });

  it('says so when a snapshot image could not be read', () => {
    const html = renderHtml(report({ snapshots: [{ name: 'form', file: 'snapshots/form.failed.png' }] }));
    expect(html).toContain('could not be read');
  });

  it('links a per-test recording with a relative path', () => {
    const html = renderHtml(report({ tests: [{ id: 't1', status: 'fail', error: 'e', recording: 'recordings/a.mp4' }] }));
    expect(html).toContain('<video controls preload="none" src="recordings/a.mp4">');
  });

  it('escapes author-controlled text', () => {
    const handlers = [{ id: 'h', name: '<script>alert(1)</script>', parent: null, type: 'test' }];
    const html = renderHtml(report({ handlers, allTestIds: ['h'], executed: 1, tests: [{ id: 'h', status: 'fail', error: '<b>x</b>' }] }));
    expect(html).not.toContain('<script>alert');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
  });

  it('shows the error and diagnostic for an interrupted run', () => {
    const html = renderHtml(report({ tests: [], executed: 0, error: { message: 'boom', diagnostic: 'Is your dev server running?' } }));
    expect(html).toContain('class="badge interrupted">INTERRUPTED<');
    expect(html).toContain('boom');
    expect(html).toContain('Is your dev server running?');
  });

  it('preserves line breaks in the interrupted diagnostic without coloring it as an error', () => {
    const html = renderHtml(report({
      tests: [], executed: 0,
      error: { message: 'boom', diagnostic: 'Line one\nLine two' },
    }));
    expect(html).toContain('<div class="diag">Line one\nLine two</div>');
    expect(html).toContain('.diag { white-space:pre-wrap');
  });

  it('escapes outcome and every summary value from an untrusted run.json', () => {
    const malicious = {
      outcome: '"><script>alert(1)</script>',
      summary: {
        passed: '"><img src=x onerror=alert(2)>', failed: 0, skipped: 0, notRun: 0,
        contracts: { passed: 0, errors: '"><b>x</b>', warnings: 0, skipped: 0 },
      },
      run: { url: 'http://x', startedAt: 't', durationMs: 0 },
      error: null,
      tests: [],
      snapshots: [],
      recordings: [],
      contracts: { configured: true, results: [], skipped: [] },
      coverage: null,
    };
    const html = renderHtml(malicious);
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('<img src=x onerror=alert(2)>');
    expect(html).not.toContain('<b>x</b>');
  });

  it('lists every test in the collapsed section', () => {
    const html = renderHtml(report());
    expect(html).toContain('All tests (3)');
    expect(html).toContain('Invoices &gt; loads');
  });

  it('groups contract warnings by spec', () => {
    const html = renderHtml(report({
      contracts: {
        results: [
          contractResult({
            specSource: 'openapi.json',
            mode: 'warn',
            validation: { valid: true, errors: [], warnings: [{ message: 'type mismatch' }] }
          }),
          contractResult({
            specSource: 'asyncapi.json',
            mode: 'warn',
            validation: { valid: true, errors: [], warnings: [{ message: 'missing field' }] }
          })
        ]
      }
    }));
    expect(html).toContain('openapi.json');
    expect(html).toContain('asyncapi.json');
    expect(html).toContain('type mismatch');
    expect(html).toContain('missing field');
  });
});
