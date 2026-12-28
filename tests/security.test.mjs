import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

test('Vercel sends browser security headers', () => {
  const config = JSON.parse(read('vercel.json'));
  const headers = Object.fromEntries(config.headers[0].headers.map(({ key, value }) => [key, value]));
  assert.equal(config.headers[0].source, '/(.*)');
  assert.equal(headers['X-Frame-Options'], 'DENY');
  assert.equal(headers['X-Content-Type-Options'], 'nosniff');
  assert.equal(headers['Referrer-Policy'], 'strict-origin-when-cross-origin');
  assert.match(headers['Permissions-Policy'], /camera=\(\)/);
  assert.match(headers['Content-Security-Policy'], /frame-ancestors 'none'/);
  assert.match(headers['Content-Security-Policy'], /object-src 'none'/);
});

test('quote form clears legacy drafts and does not persist form data', () => {
  const html = read('request-quote.html');
  assert.doesNotMatch(html, /localStorage\.setItem\(DRAFT_KEY/);
  const load = html.match(/function loadDraft\(\) \{[\s\S]*?\n\}\r?\n/)[0];
  const removed = [];
  const state = {};
  vm.runInNewContext(`${load}; loadDraft();`, {
    DRAFT_KEY: 'esc-quote-draft-v1',
    localStorage: { removeItem: (key) => removed.push(key) },
    URLSearchParams, location: { search: '?service=heat_pump' },
    SERVICES: [{ key: 'heat_pump' }], state
  });
  assert.deepEqual(removed, ['esc-quote-draft-v1']);
  assert.equal(state.requestedService, 'heat_pump');
});

test('inline page scripts parse', () => {
  for (const file of ['index.html', 'admin.html', 'request-quote.html', 'privacy.html']) {
    const scripts = [...read(file).matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
    for (const [, script] of scripts) {
      if (script.trim()) assert.doesNotThrow(() => new vm.Script(script, { filename: file }));
    }
  }
});
