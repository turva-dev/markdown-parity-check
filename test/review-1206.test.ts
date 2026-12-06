// Regression tests for release 0.2.50: ten masking leaks found by the outside review of 2026-12-05 and checked by an
// independent verifier (D3). Each leak case asserts that a made-up canary secret from the compared page is in neither
// renderJson nor renderText, case-insensitively. A test whose name ends in "(control)" pins a shape that must be
// shown as before (README, "Limits of the method"). The secret is a canary value, no real credential.
// Findings: F43 and F54 (control character in a GFM e-mail autolink), F46 (quote or parenthesis in the user
// information), F47 ("]" read as the end of a host), F49 (host name of a file base), F50 (a shorter span licenses
// skipping the token reading), F51 (parenthesized user name and white space), F52 (maskUrl), F53 (DEL and C1 in a link
// target), F56 (a second URL in one token).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { maskUrl, redactText } from '../src/normalize.js';
import { renderJson, renderText } from '../src/report.js';
import { run, type RunOptions, type SourceInput } from '../src/run.js';

const opts: RunOptions = { strict: false, mode: 'offline' };
const src = (body: string, base: string | null = null): SourceInput => ({ meta: { kind: 'file', bytes: body.length, ...(base ? { baseUrl: base } : {}) }, body, base });
const S = 'TOPSECRET';
const LRM = String.fromCharCode(0x200e);
const BS = String.fromCharCode(92);
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const page = (body: string, head = '') => `<!doctype html><html><head>${head}</head><body><main>${body}</main></body></html>`;

/** What a report shows for one comparison: both formats in one string. */
const shown = (html: string, md: string, base: string | null = null): string => {
  const r = run(src(html, base), src(md, base), opts);
  return `${renderJson(r)}\n${renderText(r)}`;
};
/** The text is plain Markdown prose after a paragraph that both sides share. */
const prose = (md: string): string => shown(page('<p>Hello</p>'), 'Hello\n\n' + md);
/** The page carries the same text, so a GFM autolink in the Markdown is a LINK_ADDED finding. */
const autolink = (md: string): string => shown(page('<p>' + esc(md) + '</p>'), md);
const noSecret = (out: string, secret = S) => assert.ok(!out.toLowerCase().includes(secret.toLowerCase()), `the report shows ${secret}`);

describe('F43 and F54: a control character in a GFM e-mail autolink', () => {
  it('F43 a left-to-right mark after the port does not break the host', () => {
    noSecret(autolink(`user:${S}@host.example:8080${LRM}/p`));
  });
  it('F43 the same address without the mark is masked as before (control)', () => {
    const out = autolink(`user:${S}@host.example:8080/p`);
    noSecret(out);
    assert.ok(out.includes('***'));
    noSecret(autolink(`user:${S}@1.2.3.4${LRM}/p`));
    noSecret(autolink(`user:${S}@localhost${LRM}/p`));
  });
  it('F54 a mark in front of the colon', () => {
    noSecret(autolink(`${LRM}:${S}@host.example`));
  });
  it('F54 a mark and a tab after the colon, in the excerpt as well as in the link', () => {
    noSecret(autolink(`:${LRM}\t${S}@host.example/p`));
    noSecret(autolink(`:\t${S}@host.example/p`));
    noSecret(autolink(`user:\t${S}@host.example/p`));
  });
  it('F54 a BEL in front of the colon is still masked (control)', () => {
    noSecret(autolink(`${String.fromCharCode(7)}:${S}@host.example/p`));
  });
  it('F54 an e-mail address after a label is shown as it was (control)', () => {
    assert.ok(autolink('Note:\tjane@example.com').includes('jane@example.com'));
    assert.ok(prose('Contact:jane@example.com').includes('jane@example.com'));
  });
});

describe('F46: a quote or a parenthesis inside the user information', () => {
  for (const [name, pw] of [['apostrophe', `Super'${S}`], ['parenthesis', `Super(${S})`], ['double quote', `Super"${S}`]] as const) {
    it(`F46 ${name} in the password of user:pw@host/path`, () => {
      noSecret(prose(`user:${pw}@host.example/p`));
      noSecret(redactText(`user:${pw}@host.example/p`));
    });
  }
  it('F46 an apostrophe in an autolink', () => {
    noSecret(autolink(`user:Super'${S}@host.example/p`));
  });
  it('F46 the plain form and a label with no delimiter keep their output (control)', () => {
    assert.equal(redactText('see user:abc@host.tld/p now'), 'see user:***@host.tld/p now');
    assert.equal(redactText('Contact:jane@example.com'), 'Contact:jane@example.com');
    assert.equal(redactText(`He wrote "user:abc@host.tld/p" there`), 'He wrote "user:***@host.tld/p" there');
  });
});

describe('F47: a "]" is the end of a host only after a "["', () => {
  it('F47 a bracket in the password followed by a space', () => {
    noSecret(prose(`https://user:pass] ${S}@host.example/p`));
    noSecret(redactText(`https://user:pass] ${S}@host.example/p`));
  });
  it('F47 a bracket in the password followed by a tab', () => {
    noSecret(prose(`https://user:pass]\t${S}@host.example/p`));
  });
  it('F47 the end of a bracketed host keeps the text after it (control)', () => {
    assert.equal(redactText('Use https://[::1] or write to ops@example.org'), 'Use https://[::1]/ or write to ops@example.org');
    assert.equal(redactText('Use https://[::1]:8080 or write to ops@example.org'), 'Use https://[::1]:8080/ or write to ops@example.org');
  });
});

describe('F49: the host of a file base is not shown', () => {
  const HOST = 'secret-internal.corp';
  const base = `file://${HOST}/a@b/dir/`;
  const go = (href: string) => {
    const r = run(src(page(`<p><a href="${href}">x</a></p>`), base), src('[x](other)\n', base), opts);
    return `${JSON.stringify(r.findings)}\n${renderText(r)}`;
  };
  it('F49 file:/sub against a file base', () => {
    noSecret(go('file:/sub'), HOST);
  });
  it('F49 a relative target is shown as written (control)', () => {
    assert.ok(go('sub').includes('sub'));
  });
});

describe('F50: a shorter span does not license skipping the token reading', () => {
  const forms: Array<[string, string]> = [
    ['a', `https://user:${S}?a:b@host.example/p`],
    ['b', `https://CORP${BS}erik:${S}?a:b@host.example/p`],
    ['c', `file:///user:${S}?a:b@host.example/p`],
    ['d', `https:/user:${S}?a:b@host.example/p`],
    ['e', `gopher:user:${S}?a:b@host.example/p`],
    ['f', `user:${S}://a:b@host.example/p`],
  ];
  for (const [n, text] of forms) {
    it(`F50 form ${n}`, () => {
      noSecret(prose(text));
      noSecret(redactText(text));
    });
  }
  it('F50 a scheme in front of the user information keeps the masking of the authority rule (control)', () => {
    assert.equal(redactText('redirect_uri=https://u:abc@host.example/cb?state=1'), 'redirect_uri=https://***@host.example/cb?state=***');
    assert.equal(redactText('postgres://user:abc@host/db'), 'postgres://host/db');
  });
});

describe('F51: a parenthesized user name followed by white space', () => {
  it('F51 a password that ends at a space', () => {
    noSecret(prose(`https://(user):pass ${S}@host.example/p`));
    noSecret(redactText(`https://(user):pass ${S}@host.example/p`));
  });
  it('F51 a numeric password that ends at a space', () => {
    assert.ok(!redactText('https://(user):pass 987654@host.example/p').includes('987654'));
  });
  it('F51 the form with an at sign keeps its output (control)', () => {
    assert.equal(redactText('https://(user):abc@host.example/p'), 'https://host.example/p');
  });
});

describe('F52: maskUrl reads the shapes of the report', () => {
  const forms: Array<[string, string]> = [
    ['a', `https://user:${S}#x@host.example/p`],
    ['b', `https://user:${S}?x@host.example/p`],
    ['c', `https://CORP${BS}erik:${S}@host.example/p`],
    ['d', `file:///user:${S}@host.example/p`],
    ['e', `user:${S}@host.example/p`],
  ];
  for (const [n, url] of forms) {
    it(`F52 form ${n}`, () => {
      noSecret(maskUrl(url));
    });
  }
  it('F52 an ordinary address and an address scheme are shown as before (control)', () => {
    assert.equal(maskUrl(`https://user:abc@example.com/path?token=x#frag`), 'https://example.com/path?token=***');
    assert.equal(maskUrl('mailto:jane@example.com'), 'mailto:jane@example.com');
    assert.equal(maskUrl('https://example.com/@user/post'), 'https://example.com/@user/post');
  });
});

describe('F53: DEL and C1 characters in front of a link target', () => {
  const B = 'https://base.example/dir/';
  const go = (href: string) => shown(page(`<p><a href="${href}">x</a></p>`), '[x](other)\n', B);
  for (const [n, ch] of [['DEL', 0x7f], ['U+0080', 0x80], ['U+009B', 0x9b]] as const) {
    it(`F53 ${n} in front of //user:secret@host`, () => {
      noSecret(go(`${String.fromCharCode(ch)}//user:${S}@host.example/p`));
    });
  }
  it('F53 U+0085, a C0 control and a plain relative target are unchanged (control)', () => {
    noSecret(go(`${String.fromCharCode(0x85)}//user:${S}@host.example/p`));
    noSecret(go(`${String.fromCharCode(1)}//user:${S}@host.example/p`));
    assert.ok(go('sub').includes('sub'));
  });
});

describe('F56: a second URL in the same token', () => {
  const forms: Array<[string, string]> = [
    ['a', `example.com/a(https://site.example/cb#${S}_98765)`],
    ['b', `example.com/p(https:user:${S}@host.example/x)`],
    ['c', `https://ok.example/p(https:/user:${S}@host.example/x)`],
  ];
  for (const [n, text] of forms) {
    it(`F56 form ${n}`, () => {
      noSecret(prose(text));
      noSecret(redactText(text));
    });
  }
  it('F56 forms b and c as GFM autolinks', () => {
    noSecret(autolink(forms[1]![1]));
    noSecret(autolink(forms[2]![1]));
  });
  it('F56 an address with a parenthesis and a query value keeps its output (control)', () => {
    assert.equal(redactText('https://x.example/wiki/Foo_(bar)'), 'https://x.example/wiki/Foo_(bar)');
    assert.equal(redactText('https://x.example/p?next=(b.example/c)'), 'https://x.example/p?next=***');
    assert.equal(redactText('(https://example.com/?k=SECRET)'), '(https://example.com/?k=***)');
  });
  it('F56 a long chain of addresses in parentheses grows linearly (control)', () => {
    // Compared by growth, not by a fixed time limit: eight times the text may take far less than 24 times the time.
    const time = (n: number) => {
      const text = 'a.example/p('.repeat(n) + 'b.example/q)';
      const t0 = process.hrtime.bigint();
      redactText(text);
      return Number(process.hrtime.bigint() - t0);
    };
    time(1000);
    const small = Math.max(time(4000), 1e6);
    const large = time(32000);
    assert.ok(large < small * 24, `4000 pieces ${small} ns, 32000 pieces ${large} ns`);
  });
});
