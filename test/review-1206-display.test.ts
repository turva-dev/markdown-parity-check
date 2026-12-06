// Regression tests for the report masking fixes of the outside review of 2026-12-05 that were measured by the era 3
// meter (p1-mittari.mjs): F4 and F59 (raw run() findings), F5 (front matter excerpt), F19 (numeric credentials after
// U+2028, U+2029 and U+000B), F29 (LINK_MISSING), F33 (selector cut before masking), F37 (fenced code inside an open
// link), F40 (raw HTML excerpt), F44 (U+2028 and U+2029 around the user information), F57 (source address masking
// order). The cases are the meter's leak cases and controls. A leak test asserts that a canary secret of the compared
// page is absent, case-insensitively, from the run() findings and from renderJson and renderText (and from redactText
// where the meter checks it). A test whose name ends in "(control)" pins output that must not change, or a shape the
// README documents as shown ("Limits of the method": a plain space right after the colon is read as text). The last
// describe checks that the CLI does not mask the findings a second time after the worker thread. All secrets are
// canary values, no real credential.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { redactText } from '../src/normalize.js';
import { renderJson, renderText } from '../src/report.js';
import { run, type RunOptions, type SourceInput, type SourceMeta } from '../src/run.js';
import { CLI } from './helpers.js';

const cc = (n: number): string => String.fromCharCode(n);
const S = 'TOPSECRET';
const page = (body: string, head = '') => `<!doctype html><html><head>${head}</head><body><main>${body}</main></body></html>`;
const mk = (body: string, metaExtra: Record<string, unknown> = {}): SourceInput => ({
  meta: { kind: 'file', bytes: body.length, ...metaExtra } as unknown as SourceMeta,
  body,
  base: null,
});

type Shown = { raw: string; json: string; text: string };

const surfaces = (rep: ReturnType<typeof run>): Shown => ({ raw: JSON.stringify(rep.findings), json: renderJson(rep), text: renderText(rep) });
/** One comparison, three surfaces: the raw findings, renderJson and renderText. */
function compare(html: string, md: string, opts: Partial<RunOptions> = {}): Shown {
  return surfaces(run(mk(html), mk(md), { strict: false, mode: 'offline', ...opts } as RunOptions));
}
const all = (s: Shown): string => `${s.raw}\n${s.json}\n${s.text}`;
const has = (hay: string, needle: string): boolean => hay.toLowerCase().includes(needle.toLowerCase());
function assertAbsent(s: Shown, secrets: string[]): void {
  for (const secret of secrets) {
    for (const [name, hay] of Object.entries(s)) assert.ok(!has(hay, secret), `${name} shows ${JSON.stringify(secret)}: ${hay.slice(0, 600)}`);
  }
}
/** The text is plain Markdown prose after a paragraph that both sides share. */
const prose = (md: string): Shown => compare(page('<p>Hello</p>'), 'Hello\n\n' + md);
const H1 = (t: string) => `<html><body><main><h1>T</h1>${t}</main></body></html>`;

describe('F4: a footnote identifier is masked in the run() findings', () => {
  const H = '<html><body><main><h1>T</h1><p>Intro</p></main></body></html>';

  it('does not keep the password of an address used as a footnote identifier', () => {
    const id = 'https://user:SUPERSECRET@host.example/p';
    assertAbsent(compare(H, `# T\n\nIntro[^${id}]\n\n[^${id}]: note text\n`), ['SUPERSECRET']);
  });

  it('does not keep a bidi or C1 control character of the identifier in the raw message', () => {
    const id = 'a' + cc(0x202e) + 'b' + cc(0x9b) + 'c';
    assertAbsent(compare(H, `# T\n\nIntro[^${id}]\n\n[^${id}]: note\n`), [cc(0x202e), cc(0x9b)]);
  });
});

describe('F5: the front matter excerpt is masked when white space follows "user:"', () => {
  const H = H1('<p>Intro</p>');
  const fmDoc = (sep: string) => `---\ntitle: x\nurl: https://user:${sep}SUPERSECRET@host.example/path\n---\n\n# T\n\nIntro\n`;
  const seps: [string, string][] = [['tab', '\t'], ['newline', '\n  '], ['crlf', '\r\n  ']];

  for (const [n, sep] of seps) {
    it(`does not show the password with ${n} after the colon, front matter stripped`, () => {
      assertAbsent(compare(H, fmDoc(sep), { strict: true, frontMatter: 'strip' }), ['SUPERSECRET']);
    });
  }
  for (const [n, sep] of seps) {
    it(`does not show the password with ${n} after the colon, front matter kept`, () => {
      assertAbsent(compare(H, fmDoc(sep), { strict: true, frontMatter: 'keep' }), ['SUPERSECRET']);
    });
  }

  it('does not show the password of an address without a separator (control)', () => {
    const md = `---\nurl: https://user:SUPERSECRET@host.example/p\n---\n\n# T\n\nIntro\n`;
    assertAbsent(compare(H, md, { strict: true, frontMatter: 'strip' }), ['SUPERSECRET']);
  });
});

describe('F19: numeric credentials after U+2028, U+2029 and U+000B in a changed number', () => {
  const sec = ['1234567', '99887766', '55443322', '7654321', '11223344', '66554433'];
  type Make = (a: string, b: string, c3: string, ws: string) => string;
  const url: Make = (a, b, c3, ws) => `https://user:${ws}${a}@host.example/p?token=${ws}${b}#frag${ws}${c3}`;
  const query: Make = (a, b, _c3, ws) => `https://host.example/p?token=${ws}${b}&k=${ws}${a}`;
  const t = (nl: Make, ws: string): Shown =>
    compare(
      H1(`<p>Visit ${nl('1234567', '99887766', '55443322', ws)} now and 10 more</p>`),
      `# T\n\nVisit ${nl('7654321', '11223344', '66554433', ws)} now and 11 more\n`,
      { strict: true },
    );

  it('shows no credential when no white space follows the colon (control)', () => {
    assertAbsent(t(url, ''), sec);
  });

  it('hides the credentials after U+2028 in the address', () => {
    assertAbsent(t(url, '\u2028'), sec);
  });

  it('hides the credentials after U+2029 in the address', () => {
    assertAbsent(t(url, '\u2029'), sec);
  });

  it('shows no credential in a query without white space (control)', () => {
    assertAbsent(t(query, ''), sec);
  });

  it('hides the query values after U+2028', () => {
    assertAbsent(t(query, '\u2028'), sec);
  });

  it('shows the values after U+000B as with a plain space, the documented shape (control)', () => {
    // The normalisation turns U+000B into a plain space, and a plain space right after the colon is read as text:
    // README, "Limits of the method". The shown output is pinned as it is; this is no leak to fix.
    const s = t(url, '\u000b');
    assert.ok(sec.some((x) => has(all(s), x)), all(s).slice(0, 600));
  });
});

describe('F29: LINK_MISSING does not show a password from <a><pre> or an iframe title', () => {
  const T = 'DummyToken123';
  const aPre = `<main><h1>T</h1><a href="https://other.example/x"><pre>https://user:\t${T}@host.example/p</pre></a></main>`;
  const frame = `<main><h1>T</h1><starlight-tabs><ul role="tablist"><li role="presentation"><a role="tab" id="t1" aria-selected="true" href="#p1">One</a></li></ul><div role="tabpanel" id="p1" aria-labelledby="t1"><iframe src="https://other.example/x" title="https://user:&#9;${T}@host.example/p"></iframe></div></starlight-tabs></main>`;

  it('masks a tab after the colon in a pre block inside a link', () => {
    assertAbsent(compare(aPre, '# T\n\n```\nhttps://user:\t' + T + '@host.example/p\n```\n', { strict: true }), [T]);
  });

  it('masks a tab entity after the colon in a starlight iframe title', () => {
    // The iframe block is aligned with a Markdown paragraph of the same shape, so LINK_MISSING names the iframe title.
    // The Markdown holds another password, so only the HTML title can show T. 0.2.49 showed "https://user/: T@...".
    assertAbsent(compare(frame, '# T\n\n- One\n\nhttps://user:\tOTHERPW@host.example/p\n', { strict: true, htmlProfile: 'starlight' }), [T, 'OTHERPW']);
  });

  it('shows a password after a plain space in the Markdown, the documented shape (control)', () => {
    // README, "Limits of the method": a plain space right after the colon is read as text, so the Markdown side
    // shows it. The shown output is pinned as it is.
    const s = compare(frame, `# T\n\n- One\n\nhttps://user: ${T}@host.example/p\n`, { strict: true, htmlProfile: 'starlight' });
    assert.ok(has(all(s), T), all(s).slice(0, 600));
  });

  it('masks a tab after the colon in an inline link text (control)', () => {
    const s = compare(
      `<main><h1>T</h1><p><a href="https://other.example/x">https://user:\t${T}@host.example/p</a></p></main>`,
      `# T\n\nhttps://user:\t${T}@host.example/p\n`,
      { strict: true },
    );
    assertAbsent(s, [T]);
    assert.ok(all(s).includes('***'), all(s).slice(0, 600));
  });
});

describe('F33: a selector is masked before it is cut', () => {
  const S2 = 'DummySecretXYZ';
  const sel = (n: number) => ({
    sel: `[data-x="${'a'.repeat(n)}example.com#${S2}=1"]`,
    html: `<main><p data-x="${'a'.repeat(n)}example.com#${S2}=1">Hello world</p></main>`,
  });

  it('does not keep the secret of a long selector in the strategy field', () => {
    const x = sel(85);
    assertAbsent(compare(x.html, 'Hello world\n', { selector: x.sel, strict: false }), [S2]);
  });

  it('shows no secret for a short selector (control)', () => {
    const x = sel(60);
    assertAbsent(compare(x.html, 'Hello world\n', { selector: x.sel, strict: false }), [S2]);
  });
});

describe('F37: LINK_ADDED does not show a password from fenced code inside an open <a>', () => {
  const T = 'TOPSECRET_CODE';

  it('masks a newline after the colon in a fenced block after an unclosed link', () => {
    const s = compare(
      '<main><h1>T</h1><pre>https://user:\n' + T + '@host.example/path</pre></main>',
      '# T\n\n<a href="https://other.example/x">\n\n```\nhttps://user:\n' + T + '@host.example/path\n```\n',
      { strict: true },
    );
    assertAbsent(s, [T]);
  });

  it('masks the same text in a paragraph (control)', () => {
    const s = compare(
      '<main><h1>T</h1><p>https://user:\n' + T + '@host.example/path</p></main>',
      '# T\n\n<a href="https://other.example/x">\n\nhttps://user:\n' + T + '@host.example/path\n',
      { strict: true },
    );
    assertAbsent(s, [T]);
    assert.ok(all(s).includes('***'), all(s).slice(0, 600));
  });
});

describe('F40: the excerpt of MARKDOWN_RAW_HTML_PARSED is masked', () => {
  const T = 'TOPSECRET_RAW';
  const h = '<main><h1>T</h1><p>Plain.</p></main>';
  for (const [n, sep] of [['a tab', '\t'], ['a newline', '\n']] as [string, string][]) {
    it(`does not show the password with ${n} after the colon`, () => {
      assertAbsent(compare(h, `# T\n\n<div>https://user:${sep}${T}@host.example/path</div>\n\nPlain.\n`, { strict: true }), [T]);
    });
  }

  it('shows the address without the password when no separator follows the colon (control)', () => {
    const s = compare(h, `# T\n\n<div>https://user:${T}@host.example/path</div>\n\nPlain.\n`, { strict: true });
    assertAbsent(s, [T]);
    // Every address token of the three surfaces, compared whole with ===: the expected token is the masked address
    // without the user information. (A substring check on a URL literal is CodeQL's
    // js/incomplete-url-substring-sanitization pattern, alert #9, although this is a test expectation.)
    const shown = all(s).match(/https?:\/\/[^\s"\\]+/g) ?? [];
    assert.ok(shown.some((u) => u === 'https://host.example/path'), all(s).slice(0, 600));
  });
});

describe('F44: U+2028 and U+2029 around the user information do not hide a password', () => {
  const cases: [string, string][] = [
    ['U+2028 before the colon', `https://user\u2028:\t${S}@host.example/p`],
    ['U+2028 after the tab', `https://user:\t\u2028${S}@host.example/p`],
    ['U+2029 after a newline', `https://user:\n\u2029${S}@host.example/p`],
  ];
  for (const [n, md] of cases) {
    it(`masks the password with ${n}`, () => {
      assertAbsent(prose(md), [S]);
      assert.ok(!has(redactText(md), S), redactText(md));
    });
  }
});

describe('F57: a source address is masked before it is shortened', () => {
  const go = (u: string): Shown => {
    const meta = { kind: 'url', url: u, requestedUrl: u, baseUrl: u };
    return surfaces(run(mk(page('<p>x</p>'), meta), mk('x\n', { ...meta, status: 200, contentType: 'text/markdown' }), { strict: false, mode: 'url' }));
  };

  it('hides the password of an unmasked scheme-less address with a fragment and no path', () => {
    assertAbsent(go(`user:${S}@host.example#a=b`), [S]);
  });

  it('hides the password of a scheme-less address with a path (control)', () => {
    assertAbsent(go(`user:${S}@host.example/p#a=b`), [S]);
  });

  it('hides the password of an address with a scheme (control)', () => {
    assertAbsent(go(`https://user:${S}@host.example/p#a=b`), [S]);
  });
});

describe('F59: run() findings carry no raw secret or control character', () => {
  const urlHtml = () => mk(page('<p>x</p>'), { kind: 'url', url: 'https://a.example/', status: 200, contentType: 'text/html' });
  const ctRun = (): Shown => {
    const ct = `text/plain; x=${cc(0x1b)}[31mRED user:${S}@host.example/p`;
    const m = mk('x\n', { kind: 'url', url: 'https://a.example/', status: 200, contentType: ct });
    return surfaces(run(urlHtml(), m, { strict: false, mode: 'url' }));
  };

  it('masks a password inside a Content-Type header value in the raw findings', () => {
    assertAbsent(ctRun(), [S]);
  });

  it('keeps an ESC character out of the raw findings, as a character and as a JSON escape', () => {
    assertAbsent(ctRun(), ['\\u001b', cc(0x1b)]);
  });

  it('masks the password of a footnote identifier in the raw findings', () => {
    const rep = run(mk(page('<p>x</p>')), mk(`x[^user:${S}@host.example/p]\n\n[^user:${S}@host.example/p]: note\n`), { strict: false, mode: 'offline' });
    assertAbsent(surfaces(rep), [S]);
  });
});

describe('CLI double masking (independent check of 2026-12-06)', () => {
  let dir: string;
  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-display-'));
  });
  after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // A sandbox without delete permission leaves the temp folder behind; that is not a test failure.
    }
  });

  it('prints the same findings as run() and renderJson in process', () => {
    const html = '<main><p>x.com/\t)http://#frag\tuser@ and :http://user(?a=b(@ end</p></main>';
    const md = 'something else\n';
    const htmlPath = path.join(dir, 'a.html');
    const mdPath = path.join(dir, 'a.md');
    fs.writeFileSync(htmlPath, html);
    fs.writeFileSync(mdPath, md);

    const r = spawnSync(process.execPath, [CLI, '--html-file', htmlPath, '--markdown-file', mdPath, '--format', 'json'], { encoding: 'utf8', timeout: 60000 });
    assert.equal(r.error, undefined, String(r.error));
    const viaCli = (JSON.parse(r.stdout) as { findings: unknown }).findings;

    const rep = run(mk(html), mk(md), { strict: false, mode: 'offline' });
    const inProcess = (JSON.parse(renderJson(rep)) as { findings: unknown }).findings;

    assert.ok(Array.isArray(viaCli) && viaCli.length > 0, r.stdout.slice(0, 600));
    assert.deepEqual(viaCli, inProcess);
  });
});

describe('F56: a moved user information that opens after a "(" (fuzz of 2026-12-06)', () => {
  // 0.2.49 read the whole token as one URL and masked the password; the first 0.2.50 build split the token at the "("
  // and read the second address with the URL rule alone, which keeps a scheme-less label in front of a backslash.
  const B = String.fromCharCode(92);
  const secret = 'CANARY1';

  it('masks a moved user information after a split in redactText', () => {
    for (const s of [
      'http://e.example/(x:https:' + B + 'u:' + secret + '@h.example/?a=b',
      'http://e.example/(x:https:' + B + 'u:' + secret + '@h.example/p',
      'http://e.example/(x:https://u:' + secret + '@h.example/?a=b',
      'http://e.example/(https:' + B + 'u:' + secret + '@h.example/?a=b',
    ]) assert.ok(!redactText(s).includes(secret), s + ' -> ' + redactText(s));
  });

  it('masks it in a Markdown paragraph in every report', () => {
    const md = 'http://e.example/(x:https:' + B + B + 'u:' + secret + '@h.example/?a=b\n';
    const rep = run(mk('<main><p>other</p></main>'), mk(md), { strict: true, mode: 'offline' });
    for (const out of [JSON.stringify(rep.findings), renderJson(rep), renderText(rep)]) assert.ok(!out.includes(secret), out.slice(0, 600));
  });

  it('keeps a second address without user information as before (control)', () => {
    assert.equal(redactText('http://e.example/(https://h.example/p)'), 'http://e.example/(https://h.example/p)');
  });
});

describe('F56: a user information behind a backslash after a split (fuzz rerun and third check of 2026-12-06)', () => {
  // 0.2.49 masked these only because the report masked findings twice: the URL parser turned the backslashes after the
  // "(" into "//" and the second pass hid the user name. 0.2.50 masks them in one pass.
  const B = String.fromCharCode(92);
  const secret = 'CANARY1';
  const cases = [
    'http://e/(s:' + B + B + secret + '@?a=b',
    'http://e/(s:' + B + B + secret + '@h.example/?a=b',
    'http://e/(x:' + B + B + secret + '@?a=b',
    'http://e/(x:' + B + B + secret + '@h.example/?a=b',
    'http://e/(DOMAIN' + B + 'xhttps:' + B + '/u:' + secret + '@example.com/a?a=b',
  ];

  it('masks them in redactText', () => {
    for (const s of cases) assert.ok(!redactText(s).includes(secret), s + ' -> ' + redactText(s));
  });

  it('masks them in a Markdown paragraph in every report', () => {
    for (const s of cases) {
      // The address is a GFM autolink literal, where a backslash is kept as written.
      const md = 'Visit ' + s + ' now\n';
      const rep = run(mk('<main><p>other</p></main>'), mk(md), { strict: true, mode: 'offline' });
      for (const out of [JSON.stringify(rep.findings), renderJson(rep), renderText(rep)]) assert.ok(!out.includes(secret), s + ': ' + out.slice(0, 600));
    }
  });

  it('keeps a second address without user information after a backslash label (control)', () => {
    const s = 'http://e.example/(see:https://h.example/p)';
    assert.equal(redactText(s), s);
  });
});
