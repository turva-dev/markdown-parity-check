// docs/masking.md promises only what this file runs (0.3.1): every row of its tables and every other sentence that can be checked.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CliError, parseCliArgs } from '../src/cli.js';
import { maskUrl, redactText, renderJson, renderText } from '../src/core.js';
import { run, type SourceInput } from '../src/run.js';

const doc = fs.readFileSync(fileURLToPath(new URL('../../docs/masking.md', import.meta.url)), 'utf8');
const section = (heading: string): string => {
  const at = doc.indexOf(`\n## ${heading}\n`);
  assert.ok(at >= 0, heading);
  const end = doc.indexOf('\n## ', at + 4);
  return doc.slice(at, end < 0 ? undefined : end);
};
/** The code spans of the first cell and the text of the second, for every row of the tables in a section. */
const rows = (heading: string): Array<[string, string]> => [...section(heading).matchAll(/^\| `([^`]+)` \| (.+) \|$/gm)].map((m) => [m[1]!, m[2]!]);

const input = (body: string, extra: object = {}): SourceInput => ({ body, base: null, meta: { kind: 'file', bytes: Buffer.byteLength(body, 'utf8'), baseUrl: null, ...extra } });
/** The one value that a report shows for a text that only the page has. */
const inReport = (text: string): string => {
  const report = run(input(`<main><p>same</p><p>${text.replace(/&/g, '&amp;')}</p></main>`), input('same\n'), { strict: false, mode: 'offline' });
  assert.equal(report.findings.length, 1, text);
  const shown = String(report.findings[0]!.before);
  assert.ok(renderText(report).includes(shown) && renderJson(report).includes(JSON.stringify(shown)), text);
  return shown;
};

describe('docs/masking.md, what is masked', () => {
  const masked = rows('What is masked');

  it('has its twelve rows', () => {
    assert.equal(masked.length, 12);
  });

  for (const [written, cell] of masked) {
    it(`${written} is shown as ${cell}`, () => {
      assert.equal(`\`${inReport(written)}\``, cell);
      assert.equal(`\`${redactText(written)}\``, cell);
      assert.equal(`\`${inReport(`See ${written} for more`)}\``, `\`See ${cell.slice(1, -1)} for more\``);
    });
  }

  it('an address typed on the command line is masked in an error message', () => {
    for (const flag of ['--base-url', '--timeout-ms']) {
      try {
        parseCliArgs(['--html-file', 'a.html', '--markdown-file', 'a.md', flag, 'ftp://user:password@host.example/x?code=SECRET']);
        assert.fail(flag);
      } catch (err) {
        if (!(err instanceof CliError)) throw err;
        assert.ok(!/password|SECRET/.test(err.message), err.message);
      }
    }
  });

  it('an address that a redirect leads to is masked in the report', () => {
    const report = run(
      { ...input('<main><p>a</p></main>'), meta: { kind: 'url', url: 'https://host.example/cb?code=SECRET#token', requestedUrl: 'https://host.example/a', status: 200, bytes: 1 } },
      input('a\n'), { strict: false, mode: 'url' });
    assert.ok(renderJson(report).includes('https://host.example/cb?code=***'));
    assert.ok(!/SECRET|token/.test(renderJson(report) + renderText(report)));
  });
});

describe('docs/masking.md, what is shown', () => {
  const shown = rows('What is shown');

  it('has its seven rows', () => {
    assert.equal(shown.length, 7);
  });

  for (const [written] of shown) {
    it(`${written} is shown as written`, () => {
      assert.equal(inReport(written), written);
      assert.equal(redactText(written), written);
    });
  }

  it('prose that looks like user information is masked', () => {
    assert.ok(section('What is shown').includes('`Meet 10:30@venue ok` is shown as `Meet *** ok`'));
    assert.equal(inReport('Meet 10:30@venue ok'), 'Meet *** ok');
  });
});

describe('docs/masking.md, the other sentences', () => {
  it('a number that differs in a masked part gives the finding without the values', () => {
    const at = (code: string): string => `See https://host.example/cb?code=${code} for more`;
    const report = run(input(`<main><p>${at('48151')}</p></main>`), input(`${at('62342')}\n`), { strict: false, mode: 'offline' });
    assert.ok(report.findings.some((f) => f.code === 'NUMBER_CHANGED' && f.severity === 'error'));
    assert.ok(!/48151|62342/.test(renderJson(report) + renderText(report)));
  });

  it('the library exports the two functions', () => {
    assert.equal(maskUrl('https://user:password@host.example/path'), 'https://host.example/path');
    assert.equal(redactText('At https://user:password@host.example/path now'), 'At https://host.example/path now');
  });
});
