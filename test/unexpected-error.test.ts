// An unexpected exception (not a FetchError, CliError or RunError) must not put its stack or a secret from its
// message into the report or on stderr. Before 0.2.70 the whole stack went out as "Unexpected error: <stack>".

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { main } from '../src/cli.js';

const SECRET_URL = 'https://user:pass@example.com/?token=abc';

async function runWithUnexpectedError(format: 'json' | 'text'): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await main(
    ['--url', 'https://example.com/page', '--format', format],
    { stdout: (s) => void (out += s), stderr: (s) => void (err += s) },
    {
      fetch: async () => {
        // A plain Error whose message names a credentialed URL; its stack repeats the message and adds frames.
        throw new Error(`internal failure while reading ${SECRET_URL}`);
      },
    },
  );
  return { code, out, err };
}

describe('an unexpected error', () => {
  for (const format of ['json', 'text'] as const) {
    it(`reports no stack frames and no raw secret in the ${format} report or on stderr`, async () => {
      const r = await runWithUnexpectedError(format);
      assert.equal(r.code, 2);
      assert.match(r.out + r.err, /Unexpected error: (Error: )?internal failure/);
      for (const text of [r.out, r.err]) {
        // The frames may be printed with real or escaped line breaks, so both forms are read.
        assert.doesNotMatch(text, /(?:\n|\\n)\s*at \S/, 'a stack frame was printed');
        assert.doesNotMatch(text, /file:\/\/|dist[\\/]/, 'a local path was printed');
        assert.doesNotMatch(text, /user:pass/);
        assert.doesNotMatch(text, /token=abc/);
      }
    });
  }
});
