import { describe, it, expect } from 'vitest';
import {
  includesPlannedFeature,
  officePlans,
  previewOfficePlan,
} from './office-pricing.js';

describe('Office commercial preview', () => {
  it('keeps the proposed feature ladder separate from real access', () => {
    expect(officePlans.map((p) => p.agents)).toEqual([1, 3, 8, 20]);
    expect(officePlans.map((p) => p.credits)).toEqual([600, 2200, 4600, 14000]);
    expect(
      officePlans.map((p) => includesPlannedFeature(p.id, 'notify')),
    ).toEqual([false, true, true, true]);
    expect(
      officePlans.map((p) => includesPlannedFeature(p.id, 'externalChat')),
    ).toEqual([false, false, true, true]);
    expect(
      officePlans.map((p) => includesPlannedFeature(p.id, 'adFree')),
    ).toEqual([false, false, false, true]);
  });
  it('adds recurring items only, using the selected price book', () => {
    const extras = { seat: 2, room: 1, agent: 1, storage: 2, noAds: 1 };
    expect(previewOfficePlan('Business', 'USD', extras)).toMatchObject({
      billing: 'disabled',
      monthly: 256,
    });
    expect(previewOfficePlan('Business', 'JPY', extras)?.monthly).toBe(38860);
    expect(previewOfficePlan('Business', 'JPY')?.monthly).toBe(29800);
    expect(previewOfficePlan('Scale', 'USD')?.monthly).toBe(599);
  });
  it('rejects invalid options, ineligible upgrades and double charging', () => {
    for (const storage of [-1, 1.5, NaN, Infinity, 11])
      expect(previewOfficePlan('Solo', 'JPY', { storage })).toBeUndefined();
    expect(previewOfficePlan('Solo', 'USD', { agent: 1 })).toBeUndefined();
    expect(previewOfficePlan('Team', 'USD', { room: 1 })).toBeUndefined();
    expect(previewOfficePlan('Team', 'USD', { noAds: 2 })).toBeUndefined();
    expect(previewOfficePlan('Scale', 'USD', { noAds: 1 })).toBeUndefined();
    expect(previewOfficePlan('constructor', 'JPY')).toBeUndefined();
    expect(
      previewOfficePlan('Team', 'JPY', { ...{ unknown: 1 }, agent: 2 }),
    ).toBeUndefined();
  });
});
