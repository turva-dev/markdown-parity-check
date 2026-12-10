// The comparison cases of review-1210-egm.test.ts, kept apart so that a script can run the same list against another build and
// print the finding codes (the codes in the test are those of 0.2.58). Every secret is a canary value, no real credential.

export const S = 'TOPSECRET';
export const S1 = 'SECRETONE';
export const S2 = 'SECRETTWO';
const T = '\t';
const B = String.fromCharCode(92);

export const page = (body: string, head = ''): string => `<!doctype html><html><head>${head}</head><body><main>${body}</main></body></html>`;

export interface Case {
  /** Unique name; the expected finding codes are keyed by it. */
  name: string;
  html: string;
  md: string;
  strict: boolean;
  frontMatter?: 'keep' | 'strip';
  /** Strings that must not appear, case-insensitively, in the raw findings, renderJson or renderText. */
  secrets: string[];
}

const H = page('<h1>T</h1><p>Hello</p>');
const HC = page('<h1>T</h1><p>Contact info for the server</p>');

export const CASES: Case[] = [];
const add = (c: Case): void => {
  CASES.push(c);
};

// n15 and n51: displayText ran no dropColonTabs, so a code block, a front matter value and a raw HTML block showed the secret.
const n51: Array<[string, string, string[]]> = [
  ['code block, user:<tab>secret@host/p', '```\nuser:' + T + S + '@host.example/p\n```\n', [S]],
  ['code block, Email:<tab>address with a path', '```\nEmail:' + T + 'bob@example.com/x\n```\n', ['bob@example.com']],
  ['code block, a colon and a tab with no label', '```\n:' + T + S + '@host.example/p\n```\n', [S]],
  ['code block, https:/user:<tab>secret', '```\nhttps:/user:' + T + S + '@host.example/x\n```\n', [S]],
  ['front matter kept, user:<tab>secret@host/p', '---\nurl: user:' + T + S + '@host.example/p\n---\n\n# T\n\nHello\n', [S]],
  ['raw html block, user:<tab>secret@host/p', 'Hello\n\n<div>user:' + T + S + '@host.example/p</div>\n', [S]],
  // A tab and then a plain space after the colon (0.2.59, QA of the fixes of 2026-12-10). A plain space and then a tab is prose
  // by the rule that a plain space after the colon ends the user information, as redactText reads it, and is not pinned.
  ['code block, https://user:<tab><space>secret@host/p', '```\nhttps://user:' + T + ' ' + S + '@host.example/p\n```\n', [S]],
  ['front matter kept, https://user:<tab><space>secret@host/p', '---\nurl: https://user:' + T + ' ' + S + '@host.example/p\n---\n\n# T\n\nHello\n', [S]],
  ['raw html block, https://user:<tab><space>secret@host/p', 'Hello\n\n<div>https://user:' + T + ' ' + S + '@host.example/p</div>\n', [S]],
];
for (const [name, md, secrets] of n51) add({ name: 'n51 ' + name, html: H, md, strict: true, frontMatter: 'keep', secrets });

// n16 and n58: a tab or an indented line after the colon, and a plain space inside the user information.
const n58: Array<[string, string]> = [
  ['tab then two words', `https://user:${T}${S1} ${S2}@host.example/p`],
  ['line break, two spaces, then two words', `https://user:\n  ${S1} ${S2}@host.example/p`],
  ['space in the user name, tab after the colon', `https://user name:${T}${S1}@host.example/p`],
  ['line break, tab, space, one word', `https://user:\n${T} ${S1}@host.example/p`],
];
for (const [name, para] of n58) {
  add({ name: 'n58 paragraph, ' + name, html: H, md: 'Hello\n\n' + para + '\n', strict: true, secrets: [S1, S2] });
  add({ name: 'n58 code block, ' + name, html: H, md: '```\n' + para + '\n```\n', strict: true, secrets: [S1, S2] });
}

// n52: the parts of a footnote or a raw HTML block joined with a space.
const n52: Array<[string, string, string[]]> = [
  ['footnote with a postgres address', `# T\n\nHello[^1]\n\n[^1]: postgres://user:${S}@host.example/db\n`, [S]],
  ['footnote with an https address', `# T\n\nHello[^1]\n\n[^1]: https://user:${S}@host.example/db\n`, [S]],
  ['footnote with an ftp address and words around it', `# T\n\nHello[^1]\n\n[^1]: see ftp://user:${S}@host.example/db for details\n`, [S]],
  ['raw html, password in a span', `# T\n\nHello\n\n<div>https://user:<span>${S}</span>@host.example/p</div>\n`, [S]],
  ['raw html, scheme-less, password in a span', `# T\n\nHello\n\n<div>user:<span>${S}</span>@host.example/p</div>\n`, [S]],
  ['raw html, password in a link', `# T\n\nHello\n\n<div>https://user:<a href="x">${S}</a>@host.example/p</div>\n`, [S]],
];
for (const [name, md, secrets] of n52) {
  for (const strict of [false, true]) add({ name: `n52 ${name}, strict ${strict}`, html: H, md, strict, secrets });
}

// n54: an e-mail address that GFM reads out of user information the source writes with an indented line or character references.
const n54: Array<[string, string]> = [
  ['line break and two spaces', `https://user:\n  ${S}@host.example/p`],
  ['line break and one space', `https://user:\n ${S}@host.example/p`],
  ['line break and a tab', `https://user:\n${T}${S}@host.example/p`],
  ['line break and no indentation', `https://user:\n${S}@host.example/p`],
  ['colon and slashes as references', `https&colon;&sol;&sol;user&colon;${S}@host.example/p`],
  ['numeric references', `https&#58;&#47;&#47;user&#58;${S}@host.example/p`],
  ['hexadecimal references', `https&#x3a;&#x2f;&#x2f;user&#x3a;${S}@host.example/p`],
  ['colon as a reference', `https://user&colon;${S}@host.example/p`],
];
for (const [name, para] of n54) add({ name: 'n54 ' + name, html: HC, md: '# T\n\nContact info for the server ' + para + '\n', strict: false, secrets: [S] });

// n55: a link target of a scheme-less user:pass@host with a tab, a line feed or a carriage return, and a fragment that holds an equals sign.
for (const [wn, w] of [['tab', '&#9;'], ['line feed', '&#10;'], ['carriage return', '&#13;'], ['nothing', '']] as const) {
  for (const tail of ['#a=b', '/p', '?a=b', '/p#a=b']) {
    add({ name: `n55 ${wn} after the password, tail ${tail}`, html: page(`<h1>T</h1><p>Hi <a href="user:pass${w}${S}@host.example${tail}">x</a></p>`), md: '# T\n\nHi x\n', strict: false, secrets: [S] });
    add({ name: `n55 ${wn} after the colon, tail ${tail}`, html: page(`<h1>T</h1><p>Hi <a href="user:${w}${S}@host.example${tail}">x</a></p>`), md: '# T\n\nHi x\n', strict: false, secrets: [S] });
  }
}

// n56: the numbers of a number finding when the credential stands in the (-split backslash shapes of the fuzz of 2026-12-06.
const mkN56 = (n1: string): string[] => [
  'http://e/(s:' + B + B + n1 + '@?a=b',
  'http://e/(s:' + B + B + n1 + '@h.example/?a=b',
  'http://e/(DOMAIN' + B + 'xhttps:' + B + '/u:' + n1 + '@example.com/a?a=b',
];
export const N1 = '1234567';
export const N2 = '7654321';
mkN56(N1).forEach((u, i) => {
  const v = mkN56(N2)[i]!;
  add({ name: `n56 numbers in a split address ${i + 1}`, html: page(`<h1>T</h1><p>Visit ${u} now and 10 more</p>`), md: `Visit ${v} now and 11 more\n`, strict: true, secrets: [N1, N2] });
});

// n60: a parenthesized user name, and a password that ends at a parenthesis or a quote.
for (const [name, close] of [['closing parenthesis', ')'], ['apostrophe', "'"], ['double quote', '"'], ['opening parenthesis', '(']] as const) {
  add({ name: 'n60 ' + name, html: H, md: `Hello\n\nhttps://(user):a${close} ${S}@host.example/p\n`, strict: true, secrets: [S] });
}

// n61: a scheme-less user:secret@host whose query is not made of word characters before its equals sign, as text and as a link target.
for (const tail of ['?a+b=1', '?a*b=1', '?=1', '?flag&a=1', '?a b=1', '?[x]=1', '?a:b=1', '?a=1&b=2']) {
  const target = `user:${S}@host.example${tail}`;
  add({ name: `n61 text, tail ${tail}`, html: H, md: `Hello\n\n${target}\n`, strict: true, secrets: [S] });
  add({ name: `n61 link target, tail ${tail}`, html: page(`<h1>T</h1><p>Hi <a href="${target}">x</a></p>`), md: '# T\n\nHi x\n', strict: true, secrets: [S] });
}
add({ name: 'n61 numbers behind a flag-first query', html: page(`<h1>T</h1><p>Visit user:${N1}@host.example?flag&a=1 now and 10 more</p>`), md: `# T\n\nVisit user:${N2}@host.example?flag&a=1 now and 11 more\n`, strict: true, secrets: [N1, N2] });
