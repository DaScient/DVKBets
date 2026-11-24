/**
 * Shared vocabulary for the DVK spec kernel.
 *
 * Every number the desk reasons with is one of:
 *  - an integer amount of money (`Cents`) — never a float dollar figure,
 *  - an integer amount of exposure (`Units`) — 1u == 10000 micro-units,
 *  - a probability in [0, 1] or a price in decimal form.
 *
 * Integer discipline is the whole point: the desk settles money on these
 * values, so they must not drift the way accumulating float math drifts.
 */

/** Money in cents. 2500 == $25.00 */
export type Cents = number;

/** Stake exposure in micro-units. 10000 == 1.00u */
export type Units = number;

/** Units per displayed "unit" of stake. */
export const UNITS_PER_U = 10_000;

/** Probability in [0, 1]. */
export type Probability = number;

/** American price, e.g. -110 / +145. */
export type AmericanPrice = number;

/** Decimal price, e.g. 1.9091. */
export type DecimalPrice = number;

export type OddsFormat = 'decimal' | 'american' | 'fractional';

/** `draw` only exists in three-way markets. */
export type Side = 'home' | 'draw' | 'away' | 'over' | 'under';

export type RuleSource = 'knowledge' | 'dvk' | 'derived';

/** How a port relates to the upstream implementation. */
export type ParityKind = 'ported' | 'reused' | 'bug-fixed' | 'divergence';

export interface Provenance {
  source: RuleSource;
  /** Repo directory under knowledge/, or "dvkbets" for house rules. */
  repoRef: string;
  /** file:line locator in the upstream dump. */
  locator: string;
  /** Commit/tag/dump pin, or "unpinned" when the dump carried no sha. */
  pinnedSha: string;
  parity: ParityKind;
  note: string;
}

export type DevigMethod = 'multiplicative' | 'additive' | 'power' | 'shin';

export const ODDS_EPSILON = 1e-9;
export const MIN_DECIMAL_PRICE = 1.0001;
