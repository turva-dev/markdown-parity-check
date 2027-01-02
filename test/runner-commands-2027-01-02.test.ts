// Regression tests for release 0.3.4. CI runners act on "##vso[" (Azure Pipelines) and "##[" (GitHub Actions) anywhere in
// a line of the job log. Up to 0.3.3 the command line repeated both as the page or the argument had them. The library is
// not a log, so what run, renderText and renderJson return keeps the original text.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { main, type FetchFn } from '../src/cli.js';
import { renderJson, renderText, run, type SourceInput } from '../src/core.js';
import { CLI } from './helpers.js';

const AZURE = '##vso[task.setvariable variable=x]y';
const ACTIONS = '##[error]z';
const COMMAND = /##(?:vso)?\[/;
const HTML = `<!doctype html><html><body><main><h1>T</h1><p>A ${AZURE} and ###[group]</p></main></body></html>`;
const MD = `# T\n\nB ${ACTIONS}\n`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-runner-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
fs.writeFileSync(path.join(dir, 'page.html'), HTML);
fs.writeFileSync(path.join(dir, 'page.md'), MD);

function cli(...args: string[]): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8' });
  assert.doesNotMatch(r.stdout, COMMAND);
  assert.doesNotMatch(r.stderr, COMMAND);
  return r;
}
const files = ['--html-file', 'page.html', '--markdown-file', 'page.md'];

const src = (body: string): SourceInput => ({ meta: { kind: 'file', bytes: body.length }, body, base: null });
/** What the library gives for the same pair of documents. */
const report = run(src(HTML), src(MD), { strict: false, mode: 'offline' });

/** Every string of a parsed JSON report, joined, so a value can be looked for wherever the report has it. */
function values(json: string): string {
  const out: string[] = [];
  JSON.parse(json, (_key, value: unknown) => {
    if (typeof value === 'string') out.push(value);
    return value;
  });
  return out.join('\n');
}

describe('0.3.4: the command line breaks the command sequences of CI runners', () => {
  it('in the text report', () => {
    const r = cli(...files);
    assert.equal(r.status, 1);
    assert.ok(r.stdout.includes('A # #vso[task.setvariable variable=x]y and ## #[group]'), r.stdout);
    assert.ok(r.stdout.includes('B # #[error]z'), r.stdout);
  });

  it('in the JSON report, whose parsed values stay the same', () => {
    const r = cli(...files, '--format', 'json');
    assert.equal(r.status, 1);
    const text = values(r.stdout);
    for (const original of [AZURE, ACTIONS, '###[group]']) assert.ok(text.includes(original), original);
    const expected = JSON.parse(renderJson(report)) as { findings: unknown };
    assert.deepEqual((JSON.parse(r.stdout) as { findings: unknown }).findings, expected.findings);
  });

  for (const format of ['text', 'json']) {
    it(`in the ${format} file of --output and in the line that names it`, () => {
      const name = `out##[x.${format}`;
      const r = cli(...files, '--format', format, '--output', name);
      assert.equal(r.status, 1);
      assert.ok(r.stderr.startsWith(`Report written to out# #[x.${format} (FAIL`), r.stderr);
      const written = fs.readFileSync(path.join(dir, name), 'utf8');
      assert.doesNotMatch(written, COMMAND);
      if (format === 'json') assert.ok(values(written).includes(AZURE), written);
      else assert.ok(written.includes('# #vso[task'), written);
    });
  }

  const errors: [string, string[], string][] = [
    ['a file that cannot be read', ['--html-file', `no${ACTIONS}`, '--markdown-file', 'page.md'], `no${ACTIONS}`],
    ['an invalid selector', [...files, '--selector', '##[x]'], '##[x]'],
    ['a report that cannot be written', [...files, '--output', `no${ACTIONS}/report`], `no${ACTIONS}/report`],
    ['an error report that cannot be written', ['--html-file', 'missing.html', '--markdown-file', 'page.md', '--output', `no${ACTIONS}/report`], `no${ACTIONS}/report`],
  ];
  for (const [name, args, original] of errors) {
    it(`in the error for ${name}`, () => {
      const shown = original.replace('##', '# #');
      const text = cli(...args);
      assert.equal(text.status, 2);
      assert.ok(text.stderr.includes(shown), text.stderr);
      const json = cli(...args, '--format', 'json');
      assert.equal(json.status, 2);
      assert.ok(json.stderr.includes(shown), json.stderr);
      assert.ok((JSON.parse(json.stdout) as { summary: { error: string } }).summary.error.includes(original), json.stdout);
    });
  }

  it('in an argument error', () => {
    // The values of the other options lose everything from the number sign on, so the file name is the argument that
    // can carry a sequence into an argument error.
    const name = `in${ACTIONS}.html`;
    fs.writeFileSync(path.join(dir, name), HTML);
    const r = cli('--html-file', name, '--markdown-file', 'page.md', '--output', name, '--format', 'json');
    assert.equal(r.status, 2);
    assert.ok(r.stderr.includes('input file (in# #[error]z.html)'), r.stderr);
    assert.ok((JSON.parse(r.stdout) as { summary: { error: string } }).summary.error.includes(ACTIONS), r.stdout);
  });

  for (const format of ['text', 'json']) {
    it(`in the Content-Type of a response, format ${format}`, async () => {
      const fetch: FetchFn = async (url, options) => {
        const markdown = options.accept === 'text/markdown';
        const body = markdown ? MD : HTML;
        return { requestedUrl: url, finalUrl: url, status: 200, contentType: `text/plain; x="${ACTIONS}"`, body, bytes: body.length, redirects: 0, accept: options.accept };
      };
      let stdout = '';
      let stderr = '';
      const code = await main(['--url', 'https://example.com/page', '--format', format], { stdout: (s) => (stdout += s), stderr: (s) => (stderr += s) }, { fetch });
      assert.equal(code, 1, stderr);
      assert.doesNotMatch(stdout + stderr, COMMAND);
      if (format === 'json') assert.ok(values(stdout).includes(`x="${ACTIONS}"`), stdout);
      else assert.ok(stdout.includes('x="# #[error]z"'), stdout);
    });
  }
});

describe('0.3.4: the library keeps the original text', () => {
  it('run returns it in the findings', () => {
    const text = values(JSON.stringify(report.findings));
    for (const original of [AZURE, ACTIONS]) assert.ok(text.includes(original), original);
  });

  it('renderText and renderJson write it as it is', () => {
    for (const out of [renderText(report), renderJson(report)]) {
      for (const original of [AZURE, ACTIONS]) assert.ok(out.includes(original), original);
    }
  });
});
