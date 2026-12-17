import { describe, expect, it } from 'vitest';
import {
  firstWins,
  NO_RECORD,
  readBackendId,
  readBackendNumber,
} from '../../src/domain/anpr-record.js';
import { plateAgreement, samePlate, scanCheck } from '../../src/domain/scan-check.js';

describe('scanCheck', () => {
  it.each([
    ['ab24', 'ab24', 'SAME'],
    ['ab24', '  AB24 ', 'SAME'],
    ['ab24', 'cd99', 'DIFFERENT'],
    [null, 'cd99', 'NO_EXPECTED_ID'],
    ['ab24', undefined, 'NO_SCANNED_ID'],
    ['ab24', null, 'NO_SCANNED_ID'],
    ['ab24', '   ', 'NO_SCANNED_ID'],
    ['ab24', true, 'NO_SCANNED_ID'],
    ['ab24', 'x'.repeat(101), 'NO_SCANNED_ID'],
    [null, undefined, 'NO_SCANNED_ID'],
    ['1234', 1234, 'SAME'],
  ] as const)('expected %j, scanned %j gives %s', (expected, scanned, result) => {
    expect(scanCheck(expected, scanned)).toBe(result);
  });
});

describe('plateAgreement', () => {
  it.each([
    ['3422', '3422YB', 'digits'],
    ['3422', '3422 yb', 'digits'],
    ['MH12AB1234', 'mh12-ab-1234', 'exact'],
    ['3422', '3422', 'exact'],
    ['3422', '5058YB', 'disagree'],
    ['MH12AB1234', 'MH12AB1235', 'disagree'],
    ['3422', '---', null],
  ] as const)('camera %s, backend %s gives %s', (camera, backend, result) => {
    expect(plateAgreement(camera, backend)).toBe(result);
  });
});

describe('samePlate (the kiosk callback against the cycle)', () => {
  it.each([
    ['4739', '4739', true],
    ['4739', '4739MK', true],
    ['4739', 'MK4739', true],
    ['4739', '04739MK', true],
    ['4739', '4738MK', false],
    ['4739', '14739MK', false],
    ['4739', '47390', false],
    ['AB123', 'AB123', true],
    ['AB123', 'AB123X', false],
    ['AB123', '123', false],
    ['4739', '', false],
    ['4739', 'MK', false],
  ])('cycle %s, kiosk %s: %s', (cycleKey, kioskKey, result) => {
    expect(samePlate(cycleKey, kioskKey)).toBe(result);
  });
});

describe('reading the ANPR fields', () => {
  it.each([
    ['abc', 'abc'],
    ['  abc ', 'abc'],
    [42, '42'],
    ['', null],
    ['   ', null],
    [null, null],
    [undefined, null],
    [true, null],
    [{}, null],
    [1.5, null],
    ['x'.repeat(101), null],
  ])('backendId %j reads as %j', (raw, id) => {
    expect(readBackendId(raw)).toBe(id);
  });

  it.each([
    ['3422YB', '3422YB'],
    [' 3422YB ', '3422YB'],
    ['', null],
    [7, null],
    ['x'.repeat(31), null],
    ['---', null],
  ])('backendVehicleNumber %j reads as %j', (raw, number) => {
    expect(readBackendNumber(raw)).toBe(number);
  });

  it('the first value of each field wins, an empty one is filled', () => {
    const a = { backendId: 'a', vehicleNumber: null };
    const b = { backendId: 'b', vehicleNumber: '3422YB' };
    expect(firstWins(a, b)).toEqual({ backendId: 'a', vehicleNumber: '3422YB' });
    expect(firstWins(NO_RECORD, b)).toEqual(b);
  });
});
