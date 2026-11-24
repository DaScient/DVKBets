/**
 * Carrier fields — where a price hides inside someone else's row schema.
 *
 * OddsPortal renders the same market under different keys depending on the
 * sport and period (`1` vs `odds_1` vs `handicap_team_1`), so nothing may assume
 * a fixed position. Every read goes through an ordered candidate list and the
 * carrier that actually supplied the value is recorded, so a settlement can be
 * replayed against the exact field it used.
 */

export const PRICE_CARRIERS = {
  home: ['handicap_team_1', 'odds_1', '1', 'odds_home', 'home'],
  draw: ['odds_x', 'X', 'odds_draw', 'draw'],
  away: ['handicap_team_2', 'odds_2', '2', 'odds_away', 'away'],
  over: ['odds_over', 'Over', 'over'],
  under: ['odds_under', 'Under', 'under'],
} as const;

export type CarrierSide = keyof typeof PRICE_CARRIERS;

export const CARRIER_FIELD = 'price';

export interface CarriedPrice {
  price: number;
  field: string;
}

/** First candidate present with a usable price wins; null when none carries one. */
export function extractCarrier(row: Record<string, unknown>, side: CarrierSide): CarriedPrice | null {
  for (const field of PRICE_CARRIERS[side]) {
    const raw = row[field];
    if (raw == null) continue;
    const price = typeof raw === 'number' ? raw : Number(raw);
    if (Number.isFinite(price) && price > 1.0001) return { price, field };
  }
  return null;
}

/** Every carrier actually used in a row, for the replay ledger. */
export function carriersUsed(row: Record<string, unknown>): string[] {
  const used: string[] = [];
  for (const side of Object.keys(PRICE_CARRIERS) as CarrierSide[]) {
    const carried = extractCarrier(row, side);
    if (carried) used.push(carried.field);
  }
  return used;
}
