import { describe, it, expect } from 'vitest';
import {
  parseIp, formatIp, isValidIp, maskToPrefix, prefixToMask, isValidMask, networkOf, broadcastOf, sameSubnet, hostRange,
  isPrivate, isLinkLocal, parseCidr, cidrContains, validateHostConfig, makeMac, parseMac, formatMac, isBroadcastMac,
  isMulticastMac, isLocallyAdministeredMac, BROADCAST_MAC,
} from './index';

describe('dotted quads', () => {
  it('parses and formats', () => {
    expect(parseIp('192.168.10.10')).toBe(0xc0a80a0a);
    expect(parseIp('0.0.0.0')).toBe(0);
    expect(parseIp('255.255.255.255')).toBe(4294967295);
    expect(formatIp(0xc0a80a0a)).toBe('192.168.10.10');
    expect(formatIp(4294967295)).toBe('255.255.255.255');
    expect(parseIp(' 10.20.0.1 ')).toBe(0x0a140001);
  });

  it('rejects malformed addresses', () => {
    for (const bad of ['', '192.168.10', '192.168.10.256', '192.168.10.1.1', 'a.b.c.d', '192.168.10.-1', '192.168.01.1', '192.168.10.1/24', '1..2.3']) {
      expect(parseIp(bad), bad).toBeNull();
      expect(isValidIp(bad), bad).toBe(false);
    }
    expect(isValidIp('192.168.10.1')).toBe(true);
  });
});

describe('masks and prefixes', () => {
  it('converts between mask and prefix length', () => {
    expect(maskToPrefix('255.255.255.0')).toBe(24);
    expect(maskToPrefix('255.255.0.0')).toBe(16);
    expect(maskToPrefix('255.255.255.252')).toBe(30);
    expect(maskToPrefix('255.255.255.128')).toBe(25);
    expect(maskToPrefix('255.255.255.255')).toBe(32);
    expect(maskToPrefix('0.0.0.0')).toBe(0);
    expect(prefixToMask(24)).toBe('255.255.255.0');
    expect(prefixToMask(30)).toBe('255.255.255.252');
    expect(prefixToMask(12)).toBe('255.240.0.0');
    expect(prefixToMask(0)).toBe('0.0.0.0');
    expect(prefixToMask(32)).toBe('255.255.255.255');
    for (let p = 0; p <= 32; p++) expect(maskToPrefix(prefixToMask(p)!)).toBe(p);
  });

  it('rejects masks whose ones are not contiguous', () => {
    for (const bad of ['255.0.255.0', '255.255.255.1', '0.255.255.255', '255.255.254.255', '255.255.255', 'abc']) {
      expect(maskToPrefix(bad), bad).toBeNull();
      expect(isValidMask(bad), bad).toBe(false);
    }
    expect(isValidMask('255.255.248.0')).toBe(true);
    expect(prefixToMask(33)).toBeNull();
    expect(prefixToMask(-1)).toBeNull();
    expect(prefixToMask(24.5)).toBeNull();
  });
});

describe('subnets', () => {
  it('finds network and broadcast addresses', () => {
    expect(networkOf('192.168.10.37', '255.255.255.0')).toBe('192.168.10.0');
    expect(broadcastOf('192.168.10.37', '255.255.255.0')).toBe('192.168.10.255');
    expect(networkOf('192.168.10.37', 24)).toBe('192.168.10.0');
    expect(networkOf('172.16.5.9', '255.255.0.0')).toBe('172.16.0.0');
    expect(broadcastOf('172.16.5.9', '255.255.0.0')).toBe('172.16.255.255');
    expect(networkOf('192.168.10.200', '255.255.255.128')).toBe('192.168.10.128');
    expect(broadcastOf('192.168.10.100', '255.255.255.128')).toBe('192.168.10.127');
    expect(networkOf('10.1.2.3', '255.0.255.0')).toBeNull();
    expect(broadcastOf('10.1.2', 24)).toBeNull();
  });

  it('decides whether two addresses share a subnet, as seen with one mask', () => {
    expect(sameSubnet('192.168.10.10', '192.168.10.200', '255.255.255.0')).toBe(true);
    expect(sameSubnet('192.168.10.10', '192.168.20.10', '255.255.255.0')).toBe(false);
    // The same pair looks local with a /16 but remote with a /24: the "wrong mask" fault.
    expect(sameSubnet('192.168.10.10', '192.168.20.10', '255.255.0.0')).toBe(true);
    expect(sameSubnet('192.168.10.10', '192.168.10.200', '255.255.255.128')).toBe(false);
    expect(sameSubnet('192.168.10.10', 'nonsense', 24)).toBe(false);
  });

  it('lists the usable host range, including the /30, /31, /32 and /16 edge cases', () => {
    expect(hostRange('192.168.10.37', '255.255.255.0')).toEqual({ network: '192.168.10.0', broadcast: '192.168.10.255', first: '192.168.10.1', last: '192.168.10.254', count: 254, prefix: 24 });
    expect(hostRange('10.0.0.5', '255.255.255.252')).toEqual({ network: '10.0.0.4', broadcast: '10.0.0.7', first: '10.0.0.5', last: '10.0.0.6', count: 2, prefix: 30 });
    expect(hostRange('172.16.9.9', '255.255.0.0')).toMatchObject({ first: '172.16.0.1', last: '172.16.255.254', count: 65534 });
    // RFC 3021: both addresses of a /31 are usable.
    expect(hostRange('10.0.0.5', 31)).toMatchObject({ first: '10.0.0.4', last: '10.0.0.5', count: 2 });
    expect(hostRange('10.0.0.5', 32)).toMatchObject({ first: '10.0.0.5', last: '10.0.0.5', count: 1 });
    expect(hostRange('10.0.0.5', '255.255.0.255')).toBeNull();
  });

  it('recognises private and link-local ranges', () => {
    for (const ip of ['10.0.0.1', '10.255.255.254', '172.16.0.1', '172.31.255.254', '192.168.0.1', '192.168.255.254']) expect(isPrivate(ip), ip).toBe(true);
    for (const ip of ['9.255.255.255', '11.0.0.1', '172.15.255.255', '172.32.0.1', '192.167.1.1', '192.169.1.1', '8.8.8.8', 'x']) expect(isPrivate(ip), ip).toBe(false);
    expect(isLinkLocal('169.254.12.7')).toBe(true);
    expect(isLinkLocal('169.253.12.7')).toBe(false);
  });
});

describe('CIDR blocks', () => {
  it('parses blocks, host addresses with a prefix and bare addresses', () => {
    expect(parseCidr('192.168.10.0/24')).toEqual({ ip: '192.168.10.0', network: '192.168.10.0', prefix: 24, mask: '255.255.255.0' });
    expect(parseCidr('192.168.10.37/24')).toEqual({ ip: '192.168.10.37', network: '192.168.10.0', prefix: 24, mask: '255.255.255.0' });
    expect(parseCidr('10.20.0.50')).toEqual({ ip: '10.20.0.50', network: '10.20.0.50', prefix: 32, mask: '255.255.255.255' });
    expect(parseCidr('0.0.0.0/0')).toMatchObject({ network: '0.0.0.0', prefix: 0 });
    for (const bad of ['192.168.10.0/33', '192.168.10/24', '192.168.10.0/', '/24', 'any', '192.168.10.0/2x']) expect(parseCidr(bad), bad).toBeNull();
  });

  it('tests membership', () => {
    expect(cidrContains('192.168.10.0/24', '192.168.10.37')).toBe(true);
    expect(cidrContains('192.168.10.0/24', '192.168.11.37')).toBe(false);
    expect(cidrContains('172.16.0.0/12', '172.31.9.9')).toBe(true);
    expect(cidrContains('172.16.0.0/12', '172.32.0.1')).toBe(false);
    expect(cidrContains('0.0.0.0/0', '8.8.8.8')).toBe(true);
    expect(cidrContains('10.20.0.50', '10.20.0.50')).toBe(true);
    expect(cidrContains('10.20.0.50', '10.20.0.51')).toBe(false);
    expect(cidrContains('bogus', '10.20.0.50')).toBe(false);
  });
});

describe('validateHostConfig', () => {
  const codes = (ip: string, mask: string, gw?: string) => validateHostConfig(ip, mask, gw).map((i) => i.code);

  it('accepts a sound configuration, with or without a gateway', () => {
    expect(codes('192.168.10.10', '255.255.255.0', '192.168.10.1')).toEqual([]);
    expect(codes('192.168.10.10', '255.255.255.0')).toEqual([]);
    expect(codes('192.168.10.10', '255.255.255.0', '')).toEqual([]);
    expect(codes('10.0.0.5', '255.255.255.252', '10.0.0.6')).toEqual([]);
  });

  it('reports each kind of mistake with the field to fix', () => {
    expect(codes('192.168.10.10', '255.0.255.0')).toEqual(['invalid-mask']);
    expect(codes('192.168.10.10', '0.0.0.0')).toEqual(['invalid-mask']);
    expect(codes('192.168.10.0', '255.255.255.0')).toEqual(['ip-is-network-address']);
    expect(codes('192.168.10.255', '255.255.255.0')).toEqual(['ip-is-broadcast-address']);
    // .127 is an ordinary host in a /24 but the broadcast address of the lower /25.
    expect(codes('192.168.10.127', '255.255.255.0')).toEqual([]);
    expect(codes('192.168.10.127', '255.255.255.128')).toEqual(['ip-is-broadcast-address']);
    expect(codes('192.168.10.10', '255.255.255.0', '10.20.0.1')).toEqual(['gateway-outside-subnet']);
    expect(codes('192.168.10.10', '255.255.255.0', '192.168.10.10')).toEqual(['gateway-equals-ip']);
    expect(codes('192.168.10.300', '255.255.255.0')).toEqual(['invalid-ip']);
    expect(codes('192.168.10.10', '255.255.255.0', '192.168.10')).toEqual(['invalid-gateway']);
    expect(codes('127.0.0.1', '255.0.0.0')).toEqual(['ip-reserved']);
    expect(codes('224.0.0.5', '255.255.255.0')).toEqual(['ip-reserved']);
    expect(validateHostConfig('192.168.10.10', '255.255.255.0', '10.20.0.1')[0]).toMatchObject({ field: 'gateway' });
    expect(validateHostConfig('192.168.10.0', '255.255.255.0')[0].detail).toContain('192.168.10.0/24');
  });

  it('can report several problems at once', () => {
    expect(codes('192.168.10.999', '255.255.0.255', 'gw')).toEqual(['invalid-ip', 'invalid-mask', 'invalid-gateway']);
    expect(codes('192.168.10.255', '255.255.255.0', '192.168.20.1')).toEqual(['ip-is-broadcast-address', 'gateway-outside-subnet']);
  });

  it('does not flag network or broadcast addresses on /31 and /32', () => {
    expect(codes('10.0.0.4', '255.255.255.254')).toEqual([]);
    expect(codes('10.0.0.5', '255.255.255.255')).toEqual([]);
  });
});

describe('MAC helpers', () => {
  it('generates deterministic locally-administered addresses', () => {
    expect(makeMac(1)).toBe('02:00:00:00:00:01');
    expect(makeMac(10)).toBe('02:00:00:00:00:0A');
    expect(makeMac(256)).toBe('02:00:00:00:01:00');
    expect(makeMac(0x12345678)).toBe('02:00:12:34:56:78');
    expect(isLocallyAdministeredMac(makeMac(77))).toBe(true);
    expect(isMulticastMac(makeMac(77))).toBe(false);
  });

  it('parses and formats common notations', () => {
    expect(parseMac('02-00-00-00-00-0a')).toBe('02:00:00:00:00:0A');
    expect(parseMac('0200.0000.000a')).toBe('02:00:00:00:00:0A');
    expect(parseMac('02000000000A')).toBe('02:00:00:00:00:0A');
    expect(parseMac('02:00:00:00:00')).toBeNull();
    expect(parseMac('02:00:00:00:00:0G')).toBeNull();
    expect(formatMac('02:00:00:00:00:0A', 'dash')).toBe('02-00-00-00-00-0A');
    expect(formatMac('02:00:00:00:00:0A', 'dot')).toBe('0200.0000.000a');
    expect(formatMac('02-00-00-00-00-0a')).toBe('02:00:00:00:00:0A');
  });

  it('classifies broadcast and multicast addresses', () => {
    expect(isBroadcastMac(BROADCAST_MAC)).toBe(true);
    expect(isBroadcastMac('ff:ff:ff:ff:ff:ff')).toBe(true);
    expect(isMulticastMac(BROADCAST_MAC)).toBe(true);
    expect(isMulticastMac('01:0E:CF:00:00:00')).toBe(true);
    expect(isBroadcastMac('01:0E:CF:00:00:00')).toBe(false);
    expect(isMulticastMac('02:00:00:00:00:01')).toBe(false);
  });
});
