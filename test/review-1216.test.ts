// Regression tests for release 0.2.67 (the Antigravity runs of 2026-12-16, verified): K1 the class of characters that
// hide user information between slashes, K2 an invisible character inside the host, K3 a literal "***@" in the target,
// K4 an address scheme followed by "//", K5 the CLI echoes of --output and of a refused --url, K6 the one masking
// function the hosted check imports. Every test that names a canary fails on 0.2.66. A test whose name ends in
// "(control)" pins a shape that must be shown as before. The secret is a made-up canary value, no real credential, and
// the unusual characters are built from code points, so no escape in this file has to survive an editor.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { main } from '../src/cli.js';
import * as core from '../src/core.js';
import { validateUrl } from '../src/fetch.js';
import { maskUrl, redactText } from '../src/normalize.js';
import { ROOT } from './helpers.js';

const CANARY = 'SECRET_CANARY';
const cp = (n: number): string => String.fromCodePoint(n);
const BS = String.fromCharCode(92);

describe('K1: a gap that is not an invisible character, between two slashes (0.2.67)', () => {
  const GAPS: Array<[string, number]> = [
    ['U+2003 em space', 0x2003],
    ['U+2002 en space', 0x2002],
    ['U+205F medium mathematical space', 0x205f],
    ['U+0301 combining acute accent', 0x0301],
    ['U+FFFD replacement character', 0xfffd],
    ['U+00A0 no-break space', 0x00a0],
    ['U+3000 ideographic space', 0x3000],
    ['U+1680 ogham space mark', 0x1680],
    ['U+0020 space', 0x20],
  ];
  for (const [name, n] of GAPS) {
    it(`maskUrl: a slash, ${name}, a slash and user:secret@host/x is shown as //***`, () => {
      const t = `/${cp(n)}/user:${CANARY}@host.example/x`;
      assert.ok(!maskUrl(t).includes(CANARY), maskUrl(t));
    });
  }
  // White space ends a word in running text, Unicode spaces included (docs/masking.md): "/ /user:secret@host" is two words,
  // and the second is a relative path. Making only ASCII white space end a word was measured and refused, because it
  // masked ordinary prose that joins words with U+00A0. So only the gaps that are no white space belong here.
  for (const [name, n] of GAPS.filter(([, c]) => !/\s/u.test(cp(c)))) {
    it(`redactText: a slash, ${name}, a slash and user:secret@host/x in running text is masked`, () => {
      const t = `see /${cp(n)}/user:${CANARY}@host.example/x ok`;
      assert.ok(!redactText(t).includes(CANARY), redactText(t));
    });
  }
  it('redactText: a Unicode space between the slashes ends the word, as the document says (control)', () => {
    const t = `see /${cp(0x2003)}/user:${CANARY}@host.example/x ok`;
    assert.equal(redactText(t), t);
  });
  it('a relative path with ASCII white space around the slash stays a path in running text (control)', () => {
    const t = `see /user:${CANARY}@host.example/x ok`;
    assert.equal(redactText(t), t);
  });
  it('ordinary text with an at sign is not changed (control)', () => {
    for (const t of ['Write to info@example.com or hello@turva.dev.', 'Nimi: Päivi Öström, päivi@esimerkki.fi', `Tel: 040${cp(0xa0)}1234567 ja${cp(0xa0)}erik@turva.dev`, 'see:the@docs and https://example.com/@user/post']) {
      assert.equal(redactText(t), t);
    }
  });
});

describe('K2: an invisible character inside the host of user:secret@host (0.2.67)', () => {
  const INSIDE: Array<[string, number]> = [
    ['U+200B zero width space', 0x200b],
    ['U+2800 braille blank', 0x2800],
    ['U+FFFC object replacement character', 0xfffc],
    ['U+FDD0 noncharacter', 0xfdd0],
    ['U+E0020 tag space (default ignorable)', 0xe0020],
  ];
  for (const [name, n] of INSIDE) {
    it(`${name} in the host does not show the password (maskUrl and redactText)`, () => {
      const t = `user:${CANARY}@host${cp(n)}.example/p`;
      assert.ok(!maskUrl(t).includes(CANARY), maskUrl(t));
      assert.ok(!redactText(`see ${t} ok`).includes(CANARY), redactText(`see ${t} ok`));
    });
  }
  it('a letter, a combining mark or U+FFFD in the host is text and is shown as written, as docs/masking.md says of a host with a letter outside ASCII (control)', () => {
    for (const host of ['h\u00f6st', `host${cp(0x0301)}`, `host${cp(0xfffd)}`]) {
      const t = `see user:${CANARY}@${host}.example/p ok`;
      assert.equal(redactText(t), t);
    }
  });
  it('the same address without the invisible character keeps its documented form (control)', () => {
    assert.equal(redactText(`see user:${CANARY}@host.example/p ok`), 'see user:***@host.example/p ok');
  });
});

describe('K3: a literal "***@" in the target does not switch the shape mask off (0.2.67)', () => {
  for (const t of [
    `my_app://user:${CANARY}@host.example/***@`,
    `1app://user:${CANARY}@host.example/***@`,
    `file:///user:${CANARY}@host.example/***@`,
    `/${cp(0x200b)}/user:${CANARY}@host.example/***@`,
  ]) {
    it(`${JSON.stringify(t)} is masked`, () => {
      assert.ok(!maskUrl(t).includes(CANARY), maskUrl(t));
    });
  }
  it('an address that maskHref has masked by hand keeps its output (control)', () => {
    assert.equal(maskUrl(`https://user:${CANARY}@host.example/***@`), 'https://host.example/***@');
  });
  it('maskUrl is idempotent on its own output (control)', () => {
    for (const t of [`https://user:${CANARY}@host.example/x`, `my_app://user:${CANARY}@host.example/x`, `my_app://user:${CANARY}@host.example/***@`]) {
      const once = maskUrl(t);
      assert.equal(maskUrl(once), once);
    }
  });
});

describe('K4: an address scheme followed by two slashes is read as an authority (0.2.67)', () => {
  for (const t of [
    `sip:///user:${CANARY}@host.example/x`,
    `sips:///user:${CANARY}@host.example/x`,
    `mailto:///user:${CANARY}@host.example/x`,
    `mailto://user:pa?${CANARY}@host.example/x`,
    `xmpp://user:pa${BS}${CANARY}@host.example/x`,
    `sip:${BS}${BS}user:pa?${CANARY}@host.example/x`,
  ]) {
    it(`${JSON.stringify(t)} is masked by maskUrl and redactText`, () => {
      assert.ok(!maskUrl(t).includes(CANARY), maskUrl(t));
      assert.ok(!redactText(t).includes(CANARY), redactText(t));
    });
  }
  it('an address after mailto: stays as written (control)', () => {
    assert.equal(maskUrl('mailto:jane@example.com'), 'mailto:jane@example.com');
    assert.equal(redactText('write to mailto:jane@example.com now'), 'write to mailto:jane@example.com now');
  });
});

describe('K5: the CLI echoes (0.2.67)', () => {
  let tmp: string;
  before(() => {
    fs.mkdirSync(path.join(ROOT, '.tmp'), { recursive: true });
    tmp = fs.mkdtempSync(path.join(ROOT, '.tmp', 'r1216-'));
    fs.writeFileSync(path.join(tmp, 'a.html'), '<main><p>Hello</p></main>');
    fs.writeFileSync(path.join(tmp, 'a.md'), 'Hello\n');
  });
  after(() => {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      // A sandbox without delete permission leaves the temp folder behind; that is not a test failure.
    }
  });
  async function cli(args: string[]): Promise<{ code: number; out: string; err: string }> {
    let out = '';
    let err = '';
    const code = await main(args, { stdout: (s) => (out += s), stderr: (s) => (err += s) });
    return { code, out, err };
  }
  it('the success line of --output does not repeat a credential-shaped path', async () => {
    const r = await cli(['--html-file', path.join(tmp, 'a.html'), '--markdown-file', path.join(tmp, 'a.md'), '--output', path.join(tmp, `out user#${CANARY}@host.example`)]);
    assert.equal(r.code, 0, r.err);
    assert.ok(!r.err.includes(CANARY), r.err);
    assert.match(r.err, /Report written to /);
  });
  it('the success line marks a masked path, so the masked text is not read as the file that was written', async () => {
    const r = await cli(['--html-file', path.join(tmp, 'a.html'), '--markdown-file', path.join(tmp, 'a.md'), '--output', path.join(tmp, `out2-${CANARY}@host.example.json`)]);
    assert.equal(r.code, 0, r.err);
    assert.ok(!r.err.includes(CANARY), r.err);
    assert.match(r.err, /Report written to \*\*\*@host\.example\.json \[name masked\] \(PASS, exit 0\)\./);
  });
  it('a file name with a number sign is shown whole, because it is the name that was written (D2 of the check of 2026-12-16)', async () => {
    for (const name of ['q#a.txt', 'r#1.json', 'plain#x.json']) {
      const file = path.join(tmp, name);
      const r = await cli(['--html-file', path.join(tmp, 'a.html'), '--markdown-file', path.join(tmp, 'a.md'), '--format', 'json', '--output', file]);
      assert.equal(r.code, 0, r.err);
      assert.ok(fs.existsSync(file), name);
      assert.ok(r.err.includes(`Report written to ${file} (PASS, exit 0).`), r.err);
    }
  });
  it('a path that holds a query or a fragment with a value is still masked, and marked', async () => {
    const r = await cli(['--html-file', path.join(tmp, 'a.html'), '--markdown-file', path.join(tmp, 'a.md'), '--output', path.join(tmp, `o3#token=${CANARY}.json`)]);
    assert.equal(r.code, 0, r.err);
    assert.ok(!r.err.includes(CANARY), r.err);
    assert.match(r.err, /\[name masked\]/);
  });
  it('an unreadable --html-file with a number sign in its name is named whole', async () => {
    const r = await cli(['--html-file', path.join(tmp, 'missing#1.html'), '--markdown-file', path.join(tmp, 'a.md')]);
    assert.notEqual(r.code, 0);
    assert.ok(r.err.includes(path.join(tmp, 'missing#1.html')), r.err);
  });
  it('a path that starts with a slash keeps its number sign on stderr too (CI of 0.2.67 on ubuntu-latest)', async () => {
    // stderr goes through redactText, which read "/dir/q#a.txt" as a link target and cut it to "/dir/q". A path without a
    // drive letter is the Linux shape, and on Windows it resolves on the current drive, so the case runs everywhere.
    const posix = tmp.replace(/^[A-Za-z]:/, '').replace(/\\/g, '/');
    const file = `${posix}/s#b.txt`;
    const r = await cli(['--html-file', path.join(tmp, 'a.html'), '--markdown-file', path.join(tmp, 'a.md'), '--format', 'json', '--output', file]);
    assert.equal(r.code, 0, r.err);
    assert.ok(r.err.includes(`Report written to ${file} (PASS, exit 0).`), r.err);
    const missing = `${posix}/gone#2.html`;
    const m = await cli(['--html-file', missing, '--markdown-file', path.join(tmp, 'a.md')]);
    assert.notEqual(m.code, 0);
    assert.ok(m.err.includes(`Cannot read ${missing}:`), m.err);
  });
  it('a slash path whose name is masked still hides the secret on stderr (control)', async () => {
    const posix = tmp.replace(/^[A-Za-z]:/, '').replace(/\\/g, '/');
    const r = await cli(['--html-file', path.join(tmp, 'a.html'), '--markdown-file', path.join(tmp, 'a.md'), '--output', `${posix}/t#k=${CANARY}.json`]);
    assert.equal(r.code, 0, r.err);
    assert.ok(!r.err.includes(CANARY), r.err);
    assert.match(r.err, /\[name masked\]/);
  });
  it('a name echoed by an earlier call does not shield a later line of another call (independent check of the fix, F1)', async () => {
    const posix = tmp.replace(/^[A-Za-z]:/, '').replace(/\\/g, '/');
    const name = `${posix}/p?token`;
    await cli(['--html-file', name, '--markdown-file', path.join(tmp, 'a.md')]);
    let err = '';
    const code = await main(['--url', 'https://example.com/'], { stdout: () => {}, stderr: (s) => (err += s) }, {
      fetch: async () => {
        throw new Error(`upstream said ${name}=${CANARY} and ${name} ${name}?token=${CANARY}`);
      },
    });
    assert.notEqual(code, 0);
    assert.ok(!err.includes(CANARY), err);
  });
  it('the success line of an ordinary --output path is shown as it is (control)', async () => {
    const file = path.join(tmp, 'report.json');
    const r = await cli(['--html-file', path.join(tmp, 'a.html'), '--markdown-file', path.join(tmp, 'a.md'), '--format', 'json', '--output', file]);
    assert.equal(r.code, 0, r.err);
    assert.ok(r.err.includes(`Report written to ${file} (PASS, exit 0).`), r.err);
  });
  it('--url with a credential-shaped value that is no URL does not repeat it', async () => {
    const r = await cli(['--url', `${CANARY}@host.example/x`]);
    assert.equal(r.code, 2);
    assert.ok(!(r.out + r.err).includes(CANARY), r.err);
    assert.match(r.err, /Not a valid absolute URL/);
  });
  it('--markdown-url likewise', async () => {
    const r = await cli(['--url', 'https://example.com/', '--markdown-url', `${CANARY}@host.example/x`]);
    assert.equal(r.code, 2);
    assert.ok(!(r.out + r.err).includes(CANARY), r.err);
  });
  it('validateUrl itself does not put the credential-shaped value into its message', () => {
    assert.throws(
      () => validateUrl(`${CANARY}@host.example/x`),
      (err: Error) => /Not a valid absolute URL/.test(err.message) && !err.message.includes(CANARY),
    );
  });
  it('validateUrl names an ordinary invalid value as before (control)', () => {
    assert.throws(() => validateUrl('not a url'), /Not a valid absolute URL: not a url/);
  });
});

describe('K9: the publish step asks npm for the provenance attestation (0.2.67)', () => {
  it('release.yml publishes with --provenance, as the validator does', () => {
    const yml = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
    assert.match(yml, /npm publish "\.\/release-pack\/\$TARBALL" --provenance --access public/);
  });
});

describe('N1 and N5 of the check of 2026-12-16: what the documentation says of a typed value', () => {
  it('a value that reads as a link target once its white space is removed is shown without the white space', () => {
    assert.equal(core.maskEnteredValue(`see https://user:${CANARY}@host.example/x and more`), 'seehttps://***');
  });
  it('a value that is no URL and holds an @ is shown as ***@ and the text after the last @', () => {
    assert.equal(core.maskEnteredValue('jane@example.com'), '***@example.com');
  });
});

describe('K6: one masking function for a value that was typed in (0.2.67)', () => {
  const mask = (core as unknown as Record<string, unknown>)['maskEnteredValue'] as ((value: string, kind?: 'address' | 'selector') => string) | undefined;
  it('is exported from the library entry point', () => {
    assert.equal(typeof mask, 'function');
  });
  it('selector kind: a URL-shaped selector with a path that holds user information shows no password', () => {
    for (const t of [`https://turva.dev/user:${CANARY}@host.example?k=v`, `HTTPS://turva.dev/user:${CANARY}@host.example?k=v`, `my_app://user:${CANARY}@host.example/***@#x`]) {
      assert.ok(!mask!(t, 'selector').includes(CANARY), mask!(t, 'selector'));
    }
  });
  it('address kind: a value with a space and a second address shows no password', () => {
    const t = `https://turva.dev/tools user:${CANARY}@other.example`;
    assert.ok(!mask!(t, 'address').includes(CANARY), mask!(t, 'address'));
    assert.ok(!mask!(t).includes(CANARY), 'the default kind is address');
  });
  it('address kind: a query value is masked and an ordinary URL keeps its text (control)', () => {
    assert.equal(mask!('https://example.com/p?token=abc'), 'https://example.com/p?token=***');
    assert.equal(mask!('https://example.com/docs'), 'https://example.com/docs');
  });
  it('selector kind: a selector without an at sign is returned unchanged (control)', () => {
    for (const s of ['main > p', 'a[href^="https://example.com/p?x=1"]', 'article .title']) assert.equal(mask!(s, 'selector'), s);
  });
  it('selector kind: an at sign alone is masked up to the last one (control)', () => {
    assert.equal(mask!(`a[href="${CANARY}@host.example"]`, 'selector'), '***@host.example"]');
  });
});
