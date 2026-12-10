// Regression tests for the masking findings n15 = n51, n16 = n58, n52, n54, n55, n56, n59, n60 and n61 of the documentation
// reads of 2026-12-10 (the EGM review rounds 3 and 4 of this package, verified by the readers' scripts vb-n51 to vb-n61 and va-n15).
// Every leak is in a display text (an excerpt, a before, an after or a message), never in a comparison key, so each case also pins
// the finding codes and the result that 0.2.58 gave: the set of inputs that pass or fail did not move. A canary secret must be
// absent, case-insensitively, from the raw findings, renderJson and renderText. The negative controls pin output that must not
// change: the %20 path branch of an address (n53, docs/masking.md: a password that starts with a slash is a path) and the text
// after the last at sign of a rejected selector (n57, documented as shown). All secrets are canary values, no real credential.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { maskUrl } from '../src/core.js';
import { displayJoin, displayText } from '../src/normalize.js';
import { renderJson, renderText } from '../src/report.js';
import { run, type RunOptions, type SourceInput, type SourceMeta } from '../src/run.js';
import { CLI } from './helpers.js';
import { CASES, S, type Case } from './review-1210-egm-cases.js';

const mk = (body: string, metaExtra: Record<string, unknown> = {}): SourceInput => ({
  meta: { kind: 'file', bytes: body.length, ...metaExtra } as unknown as SourceMeta,
  body,
  base: null,
});

const has = (hay: string, needle: string): boolean => hay.toLowerCase().includes(needle.toLowerCase());

function compareCase(c: Case): ReturnType<typeof run> {
  return run(mk(c.html), mk(c.md), { strict: c.strict, mode: 'offline', ...(c.frontMatter ? { frontMatter: c.frontMatter } : {}) } as RunOptions);
}

// The finding codes and the result of 0.2.58 for every case, by the start of its name. Every case must match exactly one rule.
const RULES: Array<[RegExp, string]> = [
  [/^n51 code block|^n58 code block/, 'BLOCK_MISSING,BLOCK_MISSING,BLOCK_ADDED|fail'],
  [/^n51 front matter/, 'BLOCK_ADDED,MARKDOWN_POSSIBLE_FRONT_MATTER|fail'],
  [/^n51 raw html/, 'BLOCK_MISSING,BLOCK_ADDED,MARKDOWN_RAW_HTML_PARSED|fail'],
  [/^n52 footnote.*strict false$/, 'MARKDOWN_FOOTNOTE_NOT_COMPARED|pass'],
  [/^n52 footnote.*strict true$/, 'MARKDOWN_FOOTNOTE_NOT_COMPARED|fail'],
  [/^n52 raw html/, 'BLOCK_ADDED,MARKDOWN_RAW_HTML_PARSED|fail'],
  [/^n54 line break/, 'LINK_ADDED,LINK_ADDED,TEXT_CHANGED,ALIGNMENT_UNCERTAIN|fail'],
  [/^n54 (?:colon and slashes|numeric|hexadecimal)/, 'LINK_ADDED,TEXT_CHANGED,ALIGNMENT_UNCERTAIN|fail'],
  [/^n54 colon as a reference|^n58 paragraph|^n60 |^n61 text/, 'BLOCK_MISSING,BLOCK_ADDED|fail'],
  [/^n55 |^n61 link target/, 'LINK_MISSING|fail'],
  [/^n56 /, 'BLOCK_MISSING,LINK_ADDED,NUMBER_CHANGED|fail'],
  [/^n61 numbers/, 'LINK_ADDED,NUMBER_CHANGED|fail'],
];

describe('the masking cases of the documentation reads of 2026-12-10 (n15, n16, n51, n52, n54 to n56, n58, n60, n61)', () => {
  for (const c of CASES) {
    it(`${c.name}: no secret in the findings, renderJson or renderText, and the codes and the result of 0.2.58`, () => {
      const rules = RULES.filter(([re]) => re.test(c.name));
      assert.equal(rules.length, 1, `${c.name} matches ${rules.length} rules`);
      const rep = compareCase(c);
      const surfaces = { raw: JSON.stringify(rep.findings), json: renderJson(rep), text: renderText(rep) };
      for (const secret of c.secrets) {
        for (const [name, hay] of Object.entries(surfaces)) assert.ok(!has(hay, secret), `${name} shows ${JSON.stringify(secret)}: ${hay.slice(0, 700)}`);
      }
      assert.equal(`${rep.findings.map((f) => f.code).join(',')}|${rep.summary.result}`, rules[0]![1]);
    });
  }
});

describe('what the excerpts show now (n15, n51, n16, n58)', () => {
  const excerptsOf = (name: string): string[] => {
    const c = CASES.find((x) => x.name === name)!;
    return compareCase(c).findings.map((f) => f.markdown?.excerpt ?? '').filter((e) => e !== '');
  };
  it('a code block with a tab after the colon is shown as a paragraph is', () => {
    assert.deepEqual(excerptsOf('n51 code block, user:<tab>secret@host/p'), ['user:***@host.example/p']);
    assert.deepEqual(excerptsOf('n51 code block, https:/user:<tab>secret'), ['https://***/']);
  });
  it('a password that holds a space after a tab is shown without the user information', () => {
    assert.deepEqual(excerptsOf('n58 paragraph, tab then two words'), ['https://host.example/p']);
    assert.deepEqual(excerptsOf('n58 code block, line break, two spaces, then two words'), ['https://host.example/p']);
  });
  it('a footnote and a raw HTML block that split a postgres address show it masked', () => {
    assert.deepEqual(excerptsOf('n52 footnote with a postgres address, strict true'), ['postgres://host.example /db']);
    // The block and the note about the parsed raw HTML both show it.
    assert.deepEqual(excerptsOf('n52 raw html, password in a span, strict true'), ['https://host.example/p', 'https://host.example/p']);
  });
});

describe('prose that 0.2.58 showed is shown as before (QA of the fixes of 2026-12-10)', () => {
  it('an address that ends a line, or an indented sentence behind it, is not read as user information', () => {
    for (const text of [
      'Visit https://example.com:\n  and mail me @ noon',
      'Open https://a.b:\n    indented text, ping bob@corp.com',
      'ssh://host:\n\t- item one\n\t- jane@x.org',
      'Server http://localhost:\n\tport 80 @ host',
    ]) {
      const shown = displayText(text);
      assert.ok(!shown.includes('***'), JSON.stringify([text, shown]));
      assert.ok(shown.includes('@'), JSON.stringify([text, shown]));
    }
  });
  it('a tab and then a space after the colon are masked, as redactText reads them', () => {
    assert.equal(displayText(`https://user:\t ${S}@host.example/p`), 'https://host.example/p');
  });
  it('the parts of a footnote keep their spaces unless the joined text is itself masked', () => {
    assert.equal(displayJoin(['l', 'key: value']), 'l key: value');
    assert.equal(displayJoin(['Ping', '<b>', 'Bob', '</b>', ':bob@corp.com', 'or', '<i>', 'Al', '</i>', '@home']), 'Ping <b> Bob </b> :bob@corp.com or <i> Al </i> @home');
    assert.equal(displayJoin(['Email', 'me', ':jane@example.com']), 'Email me :jane@example.com');
    assert.equal(displayJoin(['https://user:', '<span>', `${S}`, '</span>', '@host.example/p']).includes('<'), false);
    assert.equal(displayText(displayJoin(['https://user:', S, '@host.example/p'])), 'https://host.example/p');
  });
});

describe('maskUrl and maskHref (n55, n59, n61)', () => {
  it('masks a scheme-less target with a tab, a line feed or a carriage return in the password and a fragment that holds an equals sign (n55)', () => {
    for (const ws of ['\t', '\n', '\r']) {
      assert.equal(maskUrl(`user:pass${ws}${S}@host.example#a=b`), 'user:***@host.example');
      assert.equal(maskUrl(`user:${ws}${S}@host.example#a=b`), 'user:***@host.example');
    }
  });
  it('masks a scheme-less target whose query holds a value after a name that is not made of word characters (n61)', () => {
    for (const tail of ['?a+b=1', '?a*b=1', '?=1', '?flag&a=1', '?a b=1', '?[x]=1', '?a:b=1']) {
      assert.ok(!has(maskUrl(`user:${S}@host.example${tail}`), S), tail);
    }
  });
  it('masks the two addresses whose first pass leaves a password in front of a "***@" (n59)', () => {
    assert.equal(maskUrl(`https://user:${S}?a:b@host.example/p`), 'https://***');
    assert.equal(maskUrl(`https://CORP${String.fromCharCode(92)}erik:${S}@host.example/***@`), 'https://***');
  });
  it('keeps the output of an address that is masked already, and of the ordinary shapes (control)', () => {
    const expected: Array<[string, string]> = [
      ['https://***@host.example/p', 'https://host.example/p'],
      ['https://***@host.example/p?q=1', 'https://host.example/p?q=***'],
      ['user:***@host.example/p', 'user:***@host.example/p'],
      ['https://host.example/p', 'https://host.example/p'],
      [`https://user:${S}@host.example/p?q=1`, 'https://host.example/p?q=***'],
      [`user:${S}@host.example/p`, 'user:***@host.example/p'],
      ['https://example.com/***@x', 'https://example.com/***@x'],
      ['https://a.example/?u=https://***@b.example/', 'https://a.example/?u=***'],
    ];
    for (const [input, out] of expected) assert.equal(maskUrl(input), out, input);
  });
});

describe('negative controls that must not change', () => {
  const mkUrl = (body: string, base: string | null, meta: Record<string, unknown> = {}): SourceInput => ({ meta: { kind: 'url', bytes: body.length, ...meta } as unknown as SourceMeta, body, base });

  it('a %20 in the path of a source address is a path and is shown as written, as docs/masking.md says (n53, control)', () => {
    const shown = (tail: string): { url: string; requested: string; base: string } => {
      const addr = `https://example.com${tail}`;
      const html = '<html><body><main><h1>T</h1><p>Hi <a href="rel.html">x</a></p></main></body></html>';
      const rep = run(mkUrl(html, addr, { url: addr, requestedUrl: addr, baseUrl: addr }), mkUrl('# T\n\nHi\n', null, { url: addr }), { strict: false, mode: 'url' } as RunOptions);
      const j = JSON.parse(renderJson(rep)) as { sources: { html: { url: string; requestedUrl: string; baseUrl: string } } };
      return { url: j.sources.html.url, requested: j.sources.html.requestedUrl, base: j.sources.html.baseUrl };
    };
    const cases: Array<[string, string]> = [
      [`/p%20user:${S}@other.example/q/`, `https://example.com/p%20user:${S}@other.example/q/`],
      [`/p%20user:${S}@other.example/q?a=1`, `https://example.com/p%20user:${S}@other.example/q?a=***`],
      [`/p%20user:${S}@other.example/q#a=b`, `https://example.com/p%20user:${S}@other.example/q`],
      [`/p?x=1%20user:${S}@other.example/q#a=b`, 'https://example.com/p?x=***'],
      [`%20user:${S}@other.example/q`, 'https://other.example/q'],
    ];
    for (const [tail, expected] of cases) assert.deepEqual(shown(tail), { url: expected, requested: expected, base: expected }, tail);
    // The same address with a space, a tab, a line feed or a carriage return in place of the %20 is masked.
    for (const ws of [' ', '\t', '\n', '\r']) {
      const out = shown(`/p${ws}user:${S}@other.example/q/`);
      assert.ok(!has(JSON.stringify(out), S), JSON.stringify(ws));
    }
  });

  describe('a rejected selector shows the text after its last at sign as written (n57, control)', () => {
    let dir = '';
    before(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-1210-'));
      fs.writeFileSync(path.join(dir, 'a.html'), '<html><body><main><h1>T</h1><p>Hi</p></main></body></html>');
      fs.writeFileSync(path.join(dir, 'a.md'), '# T\n\nHi\n');
    });
    after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const errorValue = (selector: string): string => {
      const r = spawnSync(process.execPath, [CLI, '--html-file', path.join(dir, 'a.html'), '--markdown-file', path.join(dir, 'a.md'), '--selector', selector, '--format', 'json'], { encoding: 'utf8' });
      assert.equal(r.status, 2, r.stderr);
      return (JSON.parse(r.stdout) as { summary: { errorValue: string } }).summary.errorValue;
    };
    it('shows a fragment and the part after a space, which the docs name', () => {
      assert.equal(errorValue(`https://user:PW@example.com/path#${S}`), `***@example.com/path#${S}`);
      assert.equal(errorValue(`https://user:PW@example.com/path?token=a ${S}`), `***@example.com/path?token=*** ${S}`);
    });
    it('masks a query that holds a value, and a fragment that holds an equals sign', () => {
      assert.equal(errorValue(`https://user:PW@example.com/path?flag&token=${S}`), '***@example.com/path?flag=***&token=***');
      assert.equal(errorValue(`https://user:PW@example.com/path#a=${S}`), '***@example.com/path');
      assert.equal(errorValue(`a[href="https://user:PW@example.com/path#${S}"]`), '***');
    });
  });
});
