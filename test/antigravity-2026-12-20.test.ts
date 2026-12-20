// Regression tests for the verified findings of the outside review of 2026-12-20 (M1 and M2). Behaviour only: every test
// calls the masking functions or runs the command line and reads what they show. The secrets are made-up canary values.
// Control characters are built from code points, never written into the source.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { maskEnteredValue, maskUrl } from '../src/normalize.js';
import { CLI } from './helpers.js';

const PW = 'CANARY_PW';
const Q = 'CANARY_Q';
const F = 'CANARY_F';

// The invisible characters that a scheme-less host may hold and that the masking takes out when it reads the shape.
const INVISIBLE = [0x200b, 0x2800, 0x00ad, 0x2060, 0x200c, 0x200d].map((n) => String.fromCodePoint(n));

const written = (c: string): string => `user:${PW}@host${c}.example/p?tok=${Q}#tok=${F}`;

describe('M2: a scheme-less host that holds an invisible character masks the query and drops the fragment', () => {
  for (const c of INVISIBLE) {
    const name = `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;

    it(`maskUrl shows what it shows without the character (${name})`, () => {
      const shown = maskUrl(written(c));
      assert.equal(shown, maskUrl(written('')));
      for (const secret of [PW, Q, F]) assert.ok(!shown.includes(secret), `${secret} is shown in ${shown}`);
    });

    it(`maskEnteredValue(address) shows no password, query value or fragment (${name})`, () => {
      const shown = maskEnteredValue(written(c), 'address');
      for (const secret of [PW, Q, F]) assert.ok(!shown.includes(secret), `${secret} is shown in ${shown}`);
      assert.ok(shown.includes('host.example/p'), shown);
    });
  }

  it('the control without the character is masked as before', () => {
    assert.equal(maskUrl(written('')), 'user:***@host.example/p?tok=***');
  });
});

describe('M1: a file name echoed on stderr carries no control character', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-ag-'));
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const md = path.join(dir, 'ok.md');
  fs.writeFileSync(md, 'same\n');

  const CONTROLS: Array<[string, number]> = [
    ['ESC', 0x1b],
    ['U+202E', 0x202e],
    ['U+009B', 0x9b],
    ['tag character U+E0041', 0xe0041],
    ['VT', 0x0b],
  ];
  const CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\u{e0000}-\u{e007f}]/u;

  for (const [label, cp] of CONTROLS) {
    it(`${label} in a --html-file name is not echoed`, () => {
      const name = `${String.fromCodePoint(cp)}missing#red.html`;
      const r = spawnSync(process.execPath, [CLI, '--html-file', path.join(dir, name), '--markdown-file', md], { encoding: 'utf8', timeout: 20000 });
      assert.equal(r.status, 2);
      assert.ok(r.stderr.includes('Cannot read'), r.stderr);
      assert.ok(!CONTROL_RE.test(r.stderr), `a control character reached stderr: ${JSON.stringify(r.stderr)}`);
      assert.ok(r.stderr.includes('missing#red.html'), r.stderr);
    });
  }

  it('a name with a number sign and no control character is still shown whole', () => {
    const r = spawnSync(process.execPath, [CLI, '--html-file', path.join(dir, 'q#a.txt'), '--markdown-file', md], { encoding: 'utf8', timeout: 20000 });
    assert.equal(r.status, 2);
    assert.ok(r.stderr.includes('q#a.txt'), r.stderr);
  });
});
