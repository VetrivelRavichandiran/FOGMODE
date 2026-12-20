import { describe, expect, it } from 'vitest';
import { assessConnection, DEFAULT_POLICY } from '../engine.js';
import { estimateTransfer } from '../transfer.js';
import type { InterchangeContext } from '../types.js';
import { baseInput, firstTrain, secondTrain } from './fixtures.js';

function interchange(over: Partial<InterchangeContext> = {}): InterchangeContext {
  return { code: 'BPL', name: 'Bhopal Junction', complexity: 'MEDIUM', ...over };
}

function estimate(over: {
  pA?: string | null;
  pB?: string | null;
  station?: Partial<InterchangeContext>;
  historical?: { meanMinutes: number; sdMinutes: number; samples: number } | null;
  extra?: number;
} = {}) {
  return estimateTransfer({
    platformFirst: over.pA === undefined ? '3' : over.pA,
    platformSecond: over.pB === undefined ? '5' : over.pB,
    interchange: interchange(over.station),
    policy: DEFAULT_POLICY,
    historicalTransfer: over.historical ?? null,
    transferExtraMinutes: over.extra ?? 0,
    firstTrainNumber: '12951',
    secondTrainNumber: '12627',
  });
}

function component(res: ReturnType<typeof estimate>, code: string) {
  return res.breakdown.components.find((c) => c.code === code);
}

describe('transfer estimate — default documented estimates', () => {
  it('uses policy walk time by complexity and labels it estimated', () => {
    for (const [complexity, walk] of [['LOW', 5], ['MEDIUM', 8], ['HIGH', 14]] as const) {
      const res = estimate({ station: { complexity } });
      expect(res.breakdown.basis).toBe('estimated');
      expect(component(res, 'WALK')!.minutes).toBe(walk);
      expect(component(res, 'WALK')!.basis).toBe('estimated');
      // walk + platform change (4) + boarding cutoff (2)
      expect(res.meanMinutes).toBe(walk + 4 + 2);
    }
  });

  it('never claims measured data without a measured source', () => {
    const res = estimate();
    const bases = res.breakdown.components.map((c) => c.basis);
    expect(bases).not.toContain('measured');
    expect(res.breakdown.basis).toBe('estimated');
  });

  it('labels a platform change as estimated when no measured platform time exists', () => {
    const res = estimate({ pA: '3', pB: '5' });
    expect(res.breakdown.platformChange).toBe('CHANGED');
    expect(component(res, 'PLATFORM_CHANGE')).toMatchObject({ minutes: 4, basis: 'estimated' });
    expect(res.factors.some((f) => f.code === 'PLATFORM_CHANGE')).toBe(true);
  });

  it('same platform adds no platform-change time', () => {
    const res = estimate({ pA: '3', pB: '3' });
    expect(res.breakdown.platformChange).toBe('SAME');
    expect(res.factors.some((f) => f.code === 'SAME_PLATFORM')).toBe(true);
    expect(res.meanMinutes).toBe(8 + 2);
  });

  it('unverified platform information is labelled unavailable with a safety allowance', () => {
    const res = estimate({ pA: null, pB: '5' });
    expect(res.breakdown.platformChange).toBe('UNKNOWN');
    const c = component(res, 'PLATFORM_UNKNOWN')!;
    expect(c.basis).toBe('unavailable');
    expect(c.minutes).toBe(DEFAULT_POLICY.platformUnknownExtraMinutes);
    expect(c.detail).toContain('not a measured');
    expect(res.meanMinutes).toBe(8 + 5 + 2);
    expect(res.fogMessages.length).toBeGreaterThan(0);
  });
});

describe('transfer estimate — measured station data', () => {
  it('uses measured walk minutes with measured provenance', () => {
    const res = estimate({ station: { measuredWalkMinutes: 6, transferSource: 'authorised station dataset' } });
    expect(component(res, 'WALK')).toMatchObject({ minutes: 6, basis: 'measured' });
    expect(res.breakdown.basis).toBe('measured');
    expect(res.meanMinutes).toBe(6 + 4 + 2);
    expect(res.factors.some((f) => f.code === 'MEASURED_WALK')).toBe(true);
  });

  it('converts a measured walking distance to an estimated walk time', () => {
    const res = estimate({ station: { walkingDistanceMetres: 600 } });
    const walk = component(res, 'WALK')!;
    expect(walk.basis).toBe('estimated');
    expect(walk.minutes).toBe(10); // ceil(600 / 60)
    expect(walk.detail).toContain('assumption');
    expect(res.breakdown.basis).toBe('estimated');
  });

  it('ignores an implausible walking distance and falls back to the policy estimate', () => {
    const res = estimate({ station: { walkingDistanceMetres: 999_999 } });
    expect(component(res, 'WALK')!.minutes).toBe(8);
  });

  it('uses a measured platform-to-platform time in the given direction', () => {
    const station: Partial<InterchangeContext> = {
      platformTransferMinutes: [
        { from: '3', to: '5', minutes: 7, basis: 'measured', source: 'station dataset' },
        { from: '5', to: '3', minutes: 9, basis: 'estimated' },
      ],
    };
    const forward = estimate({ pA: '3', pB: '5', station });
    expect(component(forward, 'PLATFORM_CHANGE')).toMatchObject({ minutes: 7, basis: 'measured' });
    expect(forward.meanMinutes).toBe(8 + 7 + 2);

    const reverse = estimate({ pA: '5', pB: '3', station });
    expect(component(reverse, 'PLATFORM_CHANGE')).toMatchObject({ minutes: 9, basis: 'estimated' });

    const missing = estimate({ pA: '1', pB: '2', station });
    expect(component(missing, 'PLATFORM_CHANGE')).toMatchObject({ minutes: 4, basis: 'estimated' });
  });

  it('rejects invalid platform transfer entries', () => {
    const station: Partial<InterchangeContext> = {
      platformTransferMinutes: [
        { from: '3', to: '5', minutes: -4, basis: 'measured' },
        { from: '3', to: '5', minutes: 500, basis: 'measured' },
      ],
    };
    const res = estimate({ pA: '3', pB: '5', station });
    expect(component(res, 'PLATFORM_CHANGE')!.minutes).toBe(DEFAULT_POLICY.platformChangeExtraMinutes);
  });
});

describe('transfer estimate — accessibility', () => {
  it('adds nothing extra when no access need is set', () => {
    const res = estimate({ station: { accessibilityNeed: 'NONE', stepFree: false } });
    expect(component(res, 'ACCESSIBILITY')).toBeUndefined();
    expect(res.meanMinutes).toBe(8 + 4 + 2);
  });

  it('adds no time when step-free access is confirmed', () => {
    const res = estimate({ station: { accessibilityNeed: 'STEP_FREE', stepFree: true, transferSource: 'station dataset' } });
    const c = component(res, 'ACCESSIBILITY')!;
    expect(c.minutes).toBe(0);
    expect(c.basis).toBe('measured');
    expect(res.meanMinutes).toBe(8 + 4 + 2);
    expect(res.factors.some((f) => f.code === 'ACCESSIBILITY_STEP_FREE')).toBe(true);
  });

  it('ignores an unknown access need value', () => {
    const res = estimate({ station: { accessibilityNeed: 'WHEELCHAIR' as never, stepFree: false } });
    expect(res.breakdown.components.some((c) => c.code === 'ACCESSIBILITY')).toBe(false);
  });

  it('adds documented extra time when the station is confirmed not step-free', () => {
    const base = estimate();
    const res = estimate({ station: { accessibilityNeed: 'ASSISTANCE', stepFree: false } });
    const c = component(res, 'ACCESSIBILITY')!;
    expect(c.minutes).toBe(DEFAULT_POLICY.accessibilityExtraMinutes);
    expect(c.basis).toBe('measured');
    expect(res.meanMinutes).toBe(base.meanMinutes + DEFAULT_POLICY.accessibilityExtraMinutes);
    expect(res.sigmaMinutes).toBeGreaterThan(base.sigmaMinutes);
    expect(res.factors.some((f) => f.code === 'ACCESSIBILITY_EXTRA_TIME')).toBe(true);
  });

  it('adds an allowance labelled unavailable when step-free status is not verified', () => {
    const base = estimate();
    const res = estimate({ station: { accessibilityNeed: 'STEP_FREE', stepFree: null } });
    const c = component(res, 'ACCESSIBILITY')!;
    expect(c.minutes).toBe(DEFAULT_POLICY.accessibilityUnknownExtraMinutes);
    expect(c.basis).toBe('unavailable');
    expect(res.meanMinutes).toBe(base.meanMinutes + DEFAULT_POLICY.accessibilityUnknownExtraMinutes);
    expect(res.sigmaMinutes).toBe(base.sigmaMinutes + DEFAULT_POLICY.accessibilitySigmaMinutes);
    expect(res.factors.some((f) => f.code === 'ACCESSIBILITY_UNCONFIRMED')).toBe(true);
  });
});

describe('transfer estimate — historical and what-if', () => {
  it('uses observed transfer times when enough samples exist', () => {
    const res = estimate({ historical: { meanMinutes: 22, sdMinutes: 5, samples: 30 } });
    expect(component(res, 'HISTORICAL')).toMatchObject({ minutes: 22, basis: 'measured' });
    expect(res.breakdown.basis).toBe('measured');
    expect(res.meanMinutes).toBe(22 + 4 + 2);
    expect(res.sigmaMinutes).toBeCloseTo(5 + 0.5, 6);
  });

  it('ignores historical samples below the minimum', () => {
    const res = estimate({ historical: { meanMinutes: 22, sdMinutes: 5, samples: 3 } });
    expect(component(res, 'HISTORICAL')).toBeUndefined();
    expect(res.meanMinutes).toBe(8 + 4 + 2);
  });

  it('adds what-if transfer minutes transparently', () => {
    const res = estimate({ extra: 6 });
    expect(component(res, 'WHAT_IF_TRANSFER')).toMatchObject({ minutes: 6, basis: 'estimated' });
    expect(res.meanMinutes).toBe(8 + 4 + 6 + 2);
  });

  it('is consistent with the full engine assessment', () => {
    const a = assessConnection(
      baseInput({
        interchange: interchange({ measuredWalkMinutes: 6, platformTransferMinutes: [{ from: '3', to: '5', minutes: 3, basis: 'measured' }] }),
      }),
    );
    expect(a.requiredInterchangeMinutes).toBe(6 + 3 + 2);
    const tb = a.transferBreakdown!;
    expect(tb.basis).toBe('measured');
    expect(tb.components.find((c) => c.code === 'PLATFORM_CHANGE')!.basis).toBe('measured');
    expect(tb.components.reduce((s, c) => s + c.minutes, 0)).toBeCloseTo(a.requiredInterchangeMinutes!, 1);
  });
});
