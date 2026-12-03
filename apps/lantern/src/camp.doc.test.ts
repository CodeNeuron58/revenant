import { describe, expect, it } from 'vitest';
import { campDoc, isDeliveryValue, isVolunteerValue } from './camp.doc';

// Requirement 1.1–1.5: every Camp_Schema field declares its merge policy.

describe('Camp_Schema policies', () => {
  const needs = campDoc.collections.needs.fields;

  it('declares the needs collection fields with their policies', () => {
    expect(Object.keys(needs).sort()).toEqual(['courier', 'needed', 'title', 'unit', 'urgency']);
    expect(needs.title.policy).toBe('lww');
    expect(needs.unit.policy).toBe('lww');
    expect(needs.needed.policy).toBe('counter');
    expect(needs.urgency.policy).toBe('max');
    expect(needs.courier.policy).toBe('claim');
  });

  it('gives title and unit a string default and no validator', () => {
    expect(needs.title.spec.default).toBe('');
    expect(needs.unit.spec.default).toBe('');
    expect(needs.title.spec.validate).toBeUndefined();
    expect(needs.unit.spec.validate).toBeUndefined();
  });

  it('defaults urgency to 0', () => {
    expect(needs.urgency.spec.default).toBe(0);
  });

  it('declares deliveries and volunteers as logs with their type guards', () => {
    expect(Object.keys(campDoc.fields).sort()).toEqual(['deliveries', 'volunteers']);
    expect(campDoc.fields.deliveries.policy).toBe('log');
    expect(campDoc.fields.volunteers.policy).toBe('log');
    expect(campDoc.fields.deliveries.spec.validate).toBe(isDeliveryValue);
    expect(campDoc.fields.volunteers.spec.validate).toBe(isVolunteerValue);
  });
});

describe('isDeliveryValue', () => {
  it('accepts the boundary quantities', () => {
    expect(isDeliveryValue({ needId: 'n', quantity: 1 })).toBe(true);
    expect(isDeliveryValue({ needId: 'n', quantity: 100000 })).toBe(true);
  });

  it('rejects out-of-range, non-integer and malformed values', () => {
    expect(isDeliveryValue({ needId: 'n', quantity: 0 })).toBe(false);
    expect(isDeliveryValue({ needId: 'n', quantity: 100001 })).toBe(false);
    expect(isDeliveryValue({ needId: 'n', quantity: 1.5 })).toBe(false);
    expect(isDeliveryValue({ needId: 'n', quantity: Number.NaN })).toBe(false);
    expect(isDeliveryValue({ needId: 'n', quantity: '3' })).toBe(false);
    expect(isDeliveryValue({ needId: '', quantity: 3 })).toBe(false);
    expect(isDeliveryValue({ quantity: 3 })).toBe(false);
    expect(isDeliveryValue(null)).toBe(false);
    expect(isDeliveryValue([])).toBe(false);
  });
});

describe('isVolunteerValue', () => {
  it('measures the trimmed length without changing the name', () => {
    const value = { name: '  Asha  ' };
    expect(isVolunteerValue(value)).toBe(true);
    expect(value.name).toBe('  Asha  ');
    expect(isVolunteerValue({ name: 'a'.repeat(40) })).toBe(true);
    expect(isVolunteerValue({ name: ` ${'a'.repeat(40)} ` })).toBe(true);
  });

  it('rejects empty, whitespace-only, too-long and malformed names', () => {
    expect(isVolunteerValue({ name: '' })).toBe(false);
    expect(isVolunteerValue({ name: ' \t\n ' })).toBe(false);
    expect(isVolunteerValue({ name: 'a'.repeat(41) })).toBe(false);
    expect(isVolunteerValue({ name: 7 })).toBe(false);
    expect(isVolunteerValue({})).toBe(false);
    expect(isVolunteerValue(null)).toBe(false);
    expect(isVolunteerValue(['Asha'])).toBe(false);
  });
});
