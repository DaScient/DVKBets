import { describe, it, expect } from 'vitest';
import { serializeEventForClient } from '../server/eventSerializer.ts';
import { applyPostGateAuditToItem } from '../server/dvkMath.ts';
import type { PredictionItem, CalibratedAudit } from '../src/types/prediction.ts';

describe('Event Serializer & Calibration', () => {
  const mockItem: PredictionItem = {
    id: 'test_123',
    domain: 'soccer',
    status: { state: 'pre', completed: false },
    prediction: {
      market: 'total',
      pick: 'under',
      pickName: 'Under',
      line: 2.5,
      price: 120,
      american: '+120',
      prob: 0.5438,
      impliedProb: 0.4273,
      edge: 0.1165,
      ev: 0.196,
      confidence: 55,
      band: 'notable',
      verdict: 'lean',
      stakeUnits: 0,
      signals: [
        {
          key: 'totalAnchor',
          label: 'Total market anchor',
          weight: 0.5,
          quality: 0.9,
          prob: 0.431,
          agree: 'over',
          scope: 'total',
          market_type: 'total',
          detail: 'De-vigged over 57% / under 43% at 2.5 (vig 5.5%) · O/U -150 / +120.',
          samples: []
        }
      ],
      marketSignals: ['totalAnchor'],
      reasoning: [
        'Projected total 2.5 goals vs posted 2.5 (0 goals toward Under).',
        'De-vigged total market implies 43% for Under 2.5 at +120 vs model 54.4% (EV +19.6%).'
      ],
      conflicts: 0,
      dataQuality: 0.88,
      alternatives: [
        { market: '1x2', pick: 'draw', line: null, price: 295, implied: 0.2299, ev: 0.087 }
      ],
      validation: { passed: true, flagged_for_review: false, block_strong_conviction: false, card_market_type: 'total', bar_market_type: 'total', rationale_market_type: 'total', break_even_prob: 0.4545, reasons: [] }
    },
    markets: {
      total: {
        market_type: 'total',
        sport_key: 'soccer',
        period: 'full_game',
        scoring_unit: 'goals',
        selection: 'Under 2.5',
        selection_side: 'under',
        pick: 'under',
        odds: 120,
        american: '+120',
        posted_line: 2.5,
        model_prob: 0.5438,
        market_devigged_prob: 0.4273,
        edge_pct: 11.6,
        ev_pct: 19.6,
        stake_units: 0,
        confidence: 55,
        band: 'notable',
        verdict: 'lean',
        conflicts: 0,
        data_quality: 0.88,
        rationale: [
          'De-vigged total market implies 43% for Under 2.5 at +120 vs model 54.4% (EV +19.6%).'
        ]
      }
    }
  } as unknown as PredictionItem;

  const mockAudit: CalibratedAudit = {
    eventId: 'test_123',
    eventName: 'Test',
    domain: 'soccer',
    leagueName: 'Serie A',
    start: '2026-12-04T19:45:00.000Z',
    startTs: 1796413500000,
    pickLabel: 'Under 2.5',
    market: 'total',
    americanOdds: '+120',
    decimalOdds: 2.2,
    marketSource: 'DraftKings',
    marketProviderLabel: 'DraftKings',
    rawProb: 0.5438,
    temperatureCalibratedProb: 0.5438,
    deviggedImpliedProb: 0.4273,
    devigMethod: 'shin',
    modelOutputSpace: 'independent',
    marketVig: 0.055,
    shrinkageLambda: 1,
    calibratedProb: 0.4559,
    rawEdge: 0.1165,
    calibratedEdge: 0.0286,
    edgeThreshold: 0.035,
    rawEv: 0.196,
    calibratedEv: 0.003,
    riskAdjustedEv: null,
    confidence: 55,
    band: 'notable',
    dataQuality: 0.88,
    dataQualityDiagnostics: [],
    workerVerdict: 'lean',
    workerStakeUnits: 0,
    calibratedStakeUnits: 0,
    calibratedStakeDollars: 0,
    agreement: 'independent',
    auditedStatus: 'lean',
    refusalGates: ['BELOW_EDGE_THRESHOLD'],
    refusalReasons: ['Calibrated edge (+2.9 pp) is below the 3.5 pp threshold.'],
    canPush: false,
    isExpiredOrLive: false,
    signMismatchDetail: null,
    quoteTimestamp: '2026-12-02T09:05:37.647Z',
    activeMarketKey: 'total',
    validation: {
      passed: true,
      flagged_for_review: false,
      block_strong_conviction: false,
      card_market_type: 'total',
      bar_market_type: 'total',
      rationale_market_type: 'total',
      break_even_prob: 0.4545,
      reasons: []
    }
  };

  it('syncs rationale consistency during calibration', () => {
    const calibrated = applyPostGateAuditToItem(mockItem, mockAudit);
    
    // Assert numerical updates
    expect(calibrated.markets!.total!.model_prob).toBe(0.4559);
    expect(calibrated.markets!.total!.ev_pct).toBe(0.3);

    // Assert rationale strings match
    const rationaleStr = calibrated.markets!.total!.rationale![0];
    expect(rationaleStr).toContain('vs model 45.6%');
    expect(rationaleStr).toContain('(EV +0.3%)');

    // Assert prediction reasoning matches
    const reasonStr = calibrated.prediction!.reasoning![1];
    expect(reasonStr).toContain('vs model 45.6%');
    expect(reasonStr).toContain('(EV +0.3%)');
  });

  it('strips internal IP for free tier', () => {
    const calibrated = applyPostGateAuditToItem(mockItem, mockAudit);
    const serialized = serializeEventForClient(calibrated, 'free');

    // Ensure signals lack weights/probs
    expect((serialized.prediction!.signals![0] as any).weight).toBeUndefined();
    expect((serialized.prediction!.signals![0] as any).prob).toBeUndefined();
    expect((serialized.prediction!.signals![0] as any).quality).toBeUndefined();
    
    // Audit stripped
    expect((serialized.audit as any).rawProb).toBeUndefined();
    expect((serialized.audit as any).refusalReasons).toBeUndefined();

    // Alternatives removed
    expect((serialized.prediction as any).alternatives).toBeUndefined();
    
    // Gated markets
    expect((serialized.markets!.total as any).edge_pct).toBeUndefined();
    expect((serialized.markets!.total as any).ev_pct).toBeUndefined();
    expect((serialized.markets!.total as any).locked).toBe(true);
    
    // Free meta tag
    expect((serialized as any).meta.tier).toBe('free');
  });
});
