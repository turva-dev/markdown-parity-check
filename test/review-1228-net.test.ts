// Address policy findings of the outside review of 2026-12-26: the exported checks read only literals that ipVersion
// reads, and the Teredo block is refused whole.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { expandIPv6, ipVersion, isPublicAddress, isPublicIPv4, isPublicIPv6 } from '../src/netguard.js';

describe('the exported address checks refuse what is not a literal', () => {
  it('isPublicIPv4 is false for octal, short, out of range and empty strings', () => {
    for (const ip of ['0177.0.0.1', '012.0.0.1', '1.2.3', '1.2.3.4.5', '256.1.1.1', '8.8.8.08', '0x8.8.8.8', ' 8.8.8.8', '8.8.8.8 ', '8.8.8.8%eth0', '']) {
      assert.equal(ipVersion(ip), 0, ip);
      assert.equal(isPublicIPv4(ip), false, ip);
    }
    assert.equal(isPublicIPv4('8.8.8.8'), true);
  });
  it('isPublicIPv6 and expandIPv6 do not read a malformed dotted tail as a decimal quad', () => {
    for (const ip of ['::ffff:012.0.0.1', '::ffff:0177.0.0.1', '64:ff9b::0177.0.0.1', '2606:4700::08.8.8.8', '2606:4700::999.1.1.1']) {
      assert.equal(ipVersion(ip), 0, ip);
      assert.equal(expandIPv6(ip), null, ip);
      assert.equal(isPublicIPv6(ip), false, ip);
    }
  });
  it('a zone id is still cut before the address is read (control)', () => {
    assert.deepEqual(expandIPv6('2606:4700::1%eth0'), [0x2606, 0x4700, 0, 0, 0, 0, 0, 1]);
    assert.equal(isPublicIPv6('2606:4700::1%a b'), true);
    assert.equal(isPublicIPv6('fe80::1%eth0'), false);
  });
});

describe('Teredo, 2001::/32, is refused whole', () => {
  it('whatever server and client address it embeds', () => {
    // Client 8.8.8.8 (inverted, f7f7:f7f7) behind a server on loopback, link local, private and public addresses.
    for (const ip of ['2001:0:7f00:1::f7f7:f7f7', '2001:0:a9fe:a9fe::f7f7:f7f7', '2001:0:a00:1::f7f7:f7f7', '2001:0:808:808::f7f7:f7f7', '2001::f7f7:f7f7']) {
      assert.equal(isPublicIPv6(ip), false, ip);
      assert.equal(isPublicAddress(ip), false, ip);
    }
  });
  it('the public blocks beside it stay public (control)', () => {
    for (const ip of ['2001:4860:4860::8888', '2001:3::1', '2001:200::1', '2001:1::1']) assert.equal(isPublicIPv6(ip), true, ip);
  });
});
