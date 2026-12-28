// Regressions for the outside review of 2026-12-26: values that a report showed although they belong to an address (0.3.1).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deliveryFindings, redactText, renderJson, renderText } from '../src/core.js';
import { FetchError, validateUrl } from '../src/fetch.js';
import { run, type SourceInput } from '../src/run.js';

const SECRET = 'hunter2secret';
const LEAD = 'Please read the setup notes for the billing service before you deploy it to production today and then';
const input = (body: string): SourceInput => ({ body, base: null, meta: { kind: 'file', bytes: Buffer.byteLength(body, 'utf8'), baseUrl: null } });
const report = (html: string, md: string) => run(input(`<html><body>${html}</body></html>`), input(md), { strict: false, mode: 'offline' });
const findings = (html: string, md: string): string => {
  const found = report(html, md).findings;
  assert.ok(found.length > 0, 'the pair gives no finding, so nothing is shown');
  return JSON.stringify(found);
};

describe('an address that GFM links in the middle of a longer one', () => {
  it('is masked when a quotation line, an emphasis or a tag cuts the source', () => {
    for (const [html, md] of [
      [`<blockquote><p>${LEAD} https://user: ${SECRET}@host.example now</p></blockquote>`, `> ${LEAD} https://user:\n> ${SECRET}@host.example now`],
      [`<p>${LEAD} user:${SECRET}@host.example/p</p>`, `${LEAD} user:*${SECRET}@host.example*/p`],
      [`<p>${LEAD} user:${SECRET}@host.example/p</p>`, `${LEAD} user:<span>${SECRET}@host.example</span>/p`],
      [`<p>${LEAD} https://example.com/?token=x</p>`, `${LEAD} https://example.com/?token=<b></b>https://${SECRET}.example/p`],
    ] as const) assert.ok(!findings(html, md).includes(SECRET), md);
  });

  it('in a heading and in a table cell as well', () => {
    const text = `user:${SECRET}@host.example/p`;
    assert.ok(!findings(`<h2>Use ${text}</h2>`, `## Use user:*${SECRET}@host.example*/p\n`).includes(SECRET));
    assert.ok(!findings(`<table><tr><th>a</th></tr><tr><td>${text}</td></tr></table>`, `| a |\n| - |\n| user:*${SECRET}@host.example*/p |\n`).includes(SECRET));
  });

  it('controls: an ordinary email address and an ordinary address stay readable', () => {
    assert.match(findings('<p>Write to us.</p>', 'Write to *info@host.example* today.\n'), /info@host\.example/);
    assert.match(findings('<p>See.</p>', 'See *https://host.example/guide* today.\n'), /https:\/\/host\.example\/guide/);
  });
});

describe('an address without a scheme in front of another address', () => {
  const hidden = [
    `example.com/a'https:user:${SECRET}@host.example/p`,
    `["example.com/a","https://site.example/cb#${SECRET}"]`,
    `example.com/a?x=1(https://site.example/cb#${SECRET})`,
    `(example.com/a)https:/user:${SECRET}@b.example/y`,
    `app.example.com?flag#access_token=${SECRET}`,
    `app.example.com?#access_token=${SECRET}`,
  ];

  it('the value of the second one is masked', () => {
    for (const text of hidden) assert.ok(!redactText(text).includes(SECRET), `${text} -> ${redactText(text)}`);
  });

  it('a value that the first one holds stays masked', () => {
    for (const text of [
      `example.com/a#k=${SECRET}")example.org/b`,
      `example.com/a(b)#k=${SECRET}.example.org/`,
      `example.com/a?flag"token=${SECRET}=http:10.0.0.1?x=1`,
    ]) assert.ok(!redactText(text).includes(SECRET), `${text} -> ${redactText(text)}`);
  });

  it('controls: an anchor, a query without a value and a path stay readable', () => {
    for (const text of ['example.com/docs/guide#step-3', 'example.com?flag', 'example.com?flag#top', '"example.com/a","example.org/b"']) assert.equal(redactText(text), text);
  });
});

describe('a character reference named like a property of every object', () => {
  it('ends the masking no earlier than any unknown name', () => {
    const show = (name: string): string => {
      const text = `user&#58;&${name};${SECRET}@host.example/p`;
      return findings(`<p>x</p><p>${text}</p>`, `${text}\n`);
    };
    for (const name of ['foo', 'valueOf', 'constructor', 'toString']) assert.ok(!show(name).includes(SECRET), name);
  });
});

describe('findings that did not come from the comparison', () => {
  const message = `https://user:${SECRET}@host.example/p`;

  it('one that a caller adds to the array of a report is masked', () => {
    const r = report('<p>a</p>', 'b');
    const before = renderJson(r);
    r.findings.push({ code: 'TEXT_CHANGED', severity: 'info', direction: 'both', message });
    assert.ok(!renderJson(r).includes(SECRET));
    assert.ok(!renderText(r).includes(SECRET));
    // What was in the array before is written as it was.
    for (const line of JSON.stringify(JSON.parse(before).findings[0], null, 1).split('\n').slice(1, -1)) assert.ok(JSON.stringify(JSON.parse(renderJson(r)).findings, null, 1).includes(line.trim()), line);
  });

  it('deliveryFindings masks what it returns', () => {
    const contentType = `application/x-bad; x=https://user:${SECRET}@host.example/p?token=${SECRET}`;
    const found = deliveryFindings({ kind: 'url', status: 200, contentType, bytes: 3 }, '# t');
    assert.ok(found.length > 0);
    assert.ok(!JSON.stringify(found).includes(SECRET));
  });
});

describe('the message about a scheme that is not fetched', () => {
  const messageOf = (url: string): string => {
    try {
      validateUrl(url);
    } catch (err) {
      if (err instanceof FetchError) return err.message;
      throw err;
    }
    return '';
  };

  it('does not repeat a user name that stands where the scheme would', () => {
    assert.equal(messageOf(`${SECRET}:x@host.example/p`), 'Only http and https URLs are fetched.');
  });

  it('control: names an ordinary scheme', () => {
    assert.equal(messageOf('ftp://host.example/p'), 'Only http and https URLs are fetched (got ftp:).');
  });
});
