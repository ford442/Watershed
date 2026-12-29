/** The invite and the answer as links (#671): what they carry, and what a stranger's text cannot do. */
import { describe, expect, it } from 'vitest';
import { encodePayload } from '../systems/share/payloadCodec';
import { encodeRaceSignal, raceFragment, raceLink, readRaceLink, type RaceSignal } from './raceLink';
import { MAX_CANDIDATES, isPackedSdp, packSdp, unpackSdp } from './sdp';
import { SDP } from '../testing/raceTestKit';

/** As Chromium writes one (a data channel, mDNS host and reflexive candidates; a TCP one to drop). */
const CHROME = [
  'v=0',
  'o=- 4611731400430051336 2 IN IP4 127.0.0.1',
  's=-',
  't=0 0',
  'a=group:BUNDLE 0',
  'a=extmap-allow-mixed',
  'a=msid-semantic: WMS',
  'm=application 57310 UDP/DTLS/SCTP webrtc-datachannel',
  'c=IN IP4 203.0.113.9',
  'a=candidate:2391350457 1 udp 2113937151 0b2b1c9e-5d2c-4c0a-8a57-6a3c1d2e4f5a.local 57310 typ host generation 0 network-cost 999',
  'a=candidate:842163049 1 udp 1677729535 203.0.113.9 57310 typ srflx raddr 0.0.0.0 rport 0 generation 0 network-cost 999',
  'a=candidate:99 1 tcp 1518280447 192.168.1.20 9 typ host tcptype active generation 0',
  'a=ice-ufrag:Yq+/',
  'a=ice-pwd:3nq1Zc7bqM0y1mH4c8m0rVYX',
  'a=ice-options:trickle',
  `a=fingerprint:sha-256 ${'AB:'.repeat(31)}CD`,
  'a=setup:actpass',
  'a=mid:0',
  'a=sctp-port:5000',
  'a=max-message-size:262144',
  '',
].join('\r\n');

const signal: RaceSignal = { kind: 'offer', room: '0a1b2c3d', build: '16.abc.def', sdp: SDP };
const page = { origin: 'https://game.test', pathname: '/watershed/' };

describe('packSdp', () => {
  it('keeps what a friend needs, and unpacks to a description that packs the same', () => {
    const packed = packSdp(CHROME);
    expect(packed).toEqual({
      u: 'Yq+/',
      p: '3nq1Zc7bqM0y1mH4c8m0rVYX',
      f: `${'ab'.repeat(31)}cd`,
      s: 'actpass',
      c: [
        ['0b2b1c9e-5d2c-4c0a-8a57-6a3c1d2e4f5a.local', 57310, 2113937151, 'host'],
        ['203.0.113.9', 57310, 1677729535, 'srflx'],
      ],
    });
    expect(packSdp(unpackSdp(packed))).toEqual(packed);
  });

  it('refuses a description without a data connection in it', () => {
    expect(() => packSdp('v=0\r\ns=-\r\n')).toThrow();
  });

  it('takes no field that could write a line of its own', () => {
    expect(isPackedSdp(SDP)).toBe(true);
    for (const bad of [
      { u: 'abcd\r\na=x' },
      { p: 'short' },
      { f: 'zz'.repeat(32) },
      { s: 'holdconn' },
      { c: [['evil.example', 1, 1, 'host']] },
      { c: [['10.0.0.1\r\na=x', 1, 1, 'host']] },
      { c: [['10.0.0.1', 70_000, 1, 'host']] },
      { c: [['10.0.0.1', 1, 1, 'host\r\na=x']] },
      { c: Array.from({ length: MAX_CANDIDATES + 1 }, () => SDP.c[0]) },
    ]) {
      expect(isPackedSdp({ ...SDP, ...bad }), JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('a race link', () => {
  it('survives the trip: as an address, a fragment or the bare code', () => {
    const link = raceLink(signal, page);
    expect(link.startsWith('https://game.test/watershed/#race=')).toBe(true);
    for (const text of [link, `  ${link}\n`, link.slice(link.indexOf('#')), encodeRaceSignal(signal)]) {
      expect(readRaceLink(text)).toEqual({ ok: true, signal });
    }
  });

  it('fits a QR code', () => {
    expect(raceLink({ ...signal, sdp: packSdp(CHROME) }, page).length).toBeLessThan(700);
  });

  it('says a cut or foreign text is damaged, and another version is that', () => {
    const link = raceLink(signal, page);
    for (const text of ['', 'hello', link.slice(0, -20), 'https://game.test/#river=abc']) {
      expect(readRaceLink(text), text).toEqual({ ok: false, problem: 'damaged' });
    }
    expect(readRaceLink(encodePayload({ v: 2 }))).toEqual({ ok: false, problem: 'version' });
    expect(readRaceLink(encodePayload({ v: 1, k: 'o', r: 'nope', b: '', s: SDP }))).toEqual({ ok: false, problem: 'damaged' });
  });

  it('is not found in an address without one', () => {
    expect(raceFragment('')).toBeNull();
    expect(raceFragment('#river=abc')).toBeNull();
  });
});
