// Regression tests for AH2: a password in a query name behind a user name that ends in a character outside ASCII. The URL
// parser writes such a character as percent-encoded UTF-8, and the masking saw a label in front of the colon only when the
// last byte began with a hex letter, so in a typed address "?kä:" was masked and "?kÄ:" was not. As written, no such
// character was a label, so a link target, an excerpt and the numbers of a finding showed the password behind both. Every
// test fails on 0.2.76, except those with "(control)" in the name, which pin what must stay as it was. The canary is a
// made-up value, no real credential, and the characters are built from code points, so no escape in this file has to survive
// an editor.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { displayText, maskEnteredValue, maskUrl, redactText, visibleNumbers } from '../src/normalize.js';

const CANARY = 'CANARYpw9';
const cp = (n: number): string => String.fromCodePoint(n);
const BASE = 'https://host.example/p';
const TAIL = `:${CANARY}@other.example/q`;
/** The address that is shown for the name "k" and the character: the name stays, the password is "***". */
const shown = (c: string): string => `${BASE}?${encodeURIComponent(`k${c}`)}%3A***%40other.example%2Fq=***`;
const NAMES: Array<[string, number]> = [
  ['U+00C4', 0xc4], ['U+00D6', 0xd6], ['U+00C5', 0xc5], ['U+00C9', 0xc9], ['U+03C9', 0x3c9], ['U+044F', 0x44f],
  ['U+6587', 0x6587], ['U+1F600', 0x1f600],
];

describe('a password in a query name behind a character outside ASCII (AH2)', () => {
  for (const [name, n] of NAMES) {
    it(`is masked in a typed value, in its parsed form and by maskUrl (${name})`, () => {
      const typed = `${BASE}?k${cp(n)}${TAIL}`;
      assert.equal(maskEnteredValue(typed), shown(cp(n)));
      assert.equal(maskEnteredValue(new URL(typed).href), shown(cp(n)));
      assert.equal(maskUrl(typed), shown(cp(n)));
    });
  }

  it('is masked for every code point from U+0080 to U+024F', () => {
    for (let n = 0x80; n <= 0x24f; n++) {
      // A C1 control and the soft hyphen are left out of what is shown, and a no-break space is white space.
      const expected = n === 0xa0 ? '***@other.example/q' : shown(n <= 0x9f || n === 0xad ? '' : cp(n));
      assert.equal(maskEnteredValue(`${BASE}?k${cp(n)}${TAIL}`), expected, n.toString(16));
    }
  });

  it('is masked whatever stands before the character', () => {
    for (const before of ['', '1', '1k', '-', '+', '.', 'k1', 'k_', 'Mr.', '/', cp(0xc4)]) {
      for (const n of [0xc4, 0xe4, 0x6587, 0x1f600]) {
        const typed = `${BASE}?${before}${cp(n)}${TAIL}`;
        assert.ok(!maskEnteredValue(typed).includes(CANARY) && !maskUrl(typed).includes(CANARY), JSON.stringify(typed));
      }
    }
  });

  it('is masked in full when it holds an equals sign, an ampersand or a space', () => {
    for (const n of [0xc4, 0xe4, 0x6587]) {
      const name = encodeURIComponent(`k${cp(n)}`);
      for (const [password, expected] of [[`${CANARY}=x`, `${name}%3A***=***`], [`x=${CANARY}`, `${name}%3A***=***`],
        [`${CANARY}&x`, `${name}%3A***%40other.example%2Fq=***`], [`x&${CANARY}`, `${name}%3A***%40other.example%2Fq=***`]] as const) {
        assert.equal(maskUrl(`${BASE}?k${cp(n)}:${password}@other.example/q`), `${BASE}?${expected}`, password);
      }
      assert.ok(!maskUrl(`${BASE}?k${cp(n)}:x ${CANARY}@other.example/q`).includes(CANARY));
    }
  });

  it('is masked in running text, in an address without a scheme and after mailto:', () => {
    const slash = cp(0x5c);
    for (const n of [0xc4, 0xe4, 0x416, 0x1f600]) {
      for (const before of [BASE, '//host.example/p', `${slash}${slash}host.example/p`, 'mailto:jane@host.example', 'foo://host.example/p']) {
        const typed = `${before}?k${cp(n)}${TAIL}`;
        assert.ok(redactText(`Open ${typed} first`).includes('***'), typed);
        assert.ok(!redactText(`Open ${typed} first`).includes(CANARY) && !maskUrl(typed).includes(CANARY), typed);
      }
    }
  });

  it('gives none of its numbers to a finding', () => {
    for (const last of ['a', cp(0xc4), cp(0xe4), '%C3%84', '%C3%A4']) {
      for (const password of ['98765432', '987-654', '1234=5678', '1234&5678']) {
        // The digits of a percent-encoded name are shown, as the name is.
        const numbers = visibleNumbers(`Open ${BASE}?k${last}:${password}@other.example/q in 2026`);
        assert.ok(numbers.includes('2026') && !numbers.some((x) => password.includes(x.replace('-', ''))), `${last} ${password} ${numbers.join(' ')}`);
      }
    }
  });

  it('is masked in an address without a scheme when a tab or a space stands in it or in the name', () => {
    for (const n of [0xc4, 0xe4]) {
      assert.equal(maskUrl(`//host.example/p?k${cp(n)}:x${cp(9)}${CANARY}@other.example/q`), `//host.example/p?k${cp(n)}:***@other.example/q=***`);
      assert.equal(maskUrl(`//host.example/p?k ${cp(n)}${TAIL}`), `//host.example/p?k ${cp(n)}:***@other.example/q=***`);
    }
  });

  it('is masked in an excerpt when a tab follows the colon', () => {
    for (const last of ['a', cp(0xc4), cp(0xe4), '%C3%84']) {
      for (const before of [BASE, '//host.example/p', 'mailto:jane@host.example']) {
        for (const gap of [cp(9), `1:${cp(9)}`, `${cp(0x200e)}${cp(7)}${cp(9)}`]) {
          const text = displayText(`Open ${before}?k${last}:${gap}${CANARY}@other.example/q first`);
          assert.ok(text.includes('***') && !text.includes(CANARY), JSON.stringify([gap, text]));
        }
      }
    }
  });

  it('a tab that keeps an earlier text hidden stays (control)', () => {
    for (const rest of [`?${cp(0xe4)}:x`, `#${cp(0xe4)}:x`]) {
      for (const last of ['a', cp(0xe4)]) {
        const text = displayText(`Open ${BASE}?k${last}:${cp(9)}${CANARY}${rest}@other.example/q first`);
        assert.ok(!text.includes(CANARY), text);
      }
    }
  });

  it('a second pass over a masked text hides what it hid before (control)', () => {
    // A report masks an excerpt twice. The first pass leaves a "***@", and the second one reads the invisible character.
    for (const n of [0x2800, 0xfffc]) {
      const once = redactText(`Open /_a${cp(n)}:${CANARY}:z@10.0.0.1/q first`);
      assert.ok(once.includes('***@') && !redactText(once).includes(CANARY), n.toString(16));
    }
    assert.ok(!maskUrl(`a:***@h.example/q?b:${CANARY}${cp(9)}x@other.example/q`).includes(CANARY));
  });

  it('leaves what another rule hides as it was (control)', () => {
    const [quote, tab, name] = [cp(0x22), cp(9), cp(0xc4)];
    // The rule that hides a whole token still does, a password behind a tab is still found, and so is one behind a slash.
    assert.equal(redactText(`@x//y?/:%84:${CANARY}@h.example@z${quote}:${CANARY}@h.example/`), `***${quote}***`);
    assert.equal(redactText(`see k?x=1&n${quote}&m${name}:${CANARY}@localhost/q`), `see k?x=***&n${quote}***=***`);
    for (const typed of [`mailto:?u/n%80:x@localhost:0/p/${name}k:y]${tab}:${CANARY}@h.example/q`, `http://a.example:81/ ka:${CANARY}@h.example${tab}x/q?n%84:x@localhost/@k=`]) {
      assert.ok(!maskUrl(typed).includes(CANARY), typed);
    }
    assert.equal(maskUrl(`${BASE}?n/%C3%A4${TAIL}`), `${BASE}?n%2F%C3%A4%3A***%40other.example%2Fq=***`);
  });

  it('is shown in a path and where nothing follows the host name, as behind an ASCII name (control)', () => {
    for (const last of ['a', cp(0xc4)]) {
      assert.ok(maskUrl(`https://host.example/k${last}${TAIL}`).includes(CANARY));
      assert.ok(maskUrl(`${BASE}?k${last}:${CANARY}@other.example`).includes(CANARY));
    }
  });

  it('an at sign or a colon that is typed percent-encoded is read as it is behind an ASCII name (control)', () => {
    for (const last of ['a', cp(0xc4), cp(0xe4)]) {
      const name = encodeURIComponent(`k${last}`);
      assert.equal(maskUrl(`${BASE}?k${last}:x%40other.example/q`), `${BASE}?${name}%3Ax%40other.example%2Fq=***`);
      assert.equal(maskUrl(`${BASE}?k${last}%3Ax@other.example/q`), `${BASE}?${name}%3Ax%40other.example%2Fq=***`);
    }
  });

  it('a name that ends in an ASCII character stays as it was (control)', () => {
    assert.equal(maskEnteredValue(`${BASE}?ka${TAIL}`), `${BASE}?ka%3A***%40other.example%2Fq=***`);
    assert.equal(maskEnteredValue(`${BASE}?k_${TAIL}`), `${BASE}?k_%3A${CANARY}%40other.example%2Fq=***`);
    assert.equal(maskEnteredValue(`${BASE}?${cp(0xc4)}@other.example/q`), `${BASE}?%C3%84%40other.example%2Fq=***`);
  });
});
