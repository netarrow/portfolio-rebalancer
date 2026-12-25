import type { Transaction, PriceHistoryMap } from '../types';
import { CASH_TICKER_PREFIX, isVirtualBondTicker } from '../types';
import { priceAtDetailed } from './priceHistory';

// How well-timed each buy was: the instrument's close on the purchase day
// against the highest close of the year before it. Both sides come from the
// price history, never from the price paid: bond history is the clean price
// while a fill may include accrued interest, so mixing them would be wrong.

/** 'unknown' = not enough price history to tell. */
export type PurchaseTier = 'high' | 'dip' | 'deep' | 'unknown';

/** Within this distance (%) of the high, a buy counts as made at the high. */
export const NEAR_HIGH_PCT = 2;
/** From this distance (%) below the high, a buy counts as a deep dip. */
export const DEEP_DIP_PCT = 10;

const HIGH_WINDOW_DAYS = 365;
// Less history than this before a buy and "the high" would mostly be the
// purchase day itself, which would read as bought at the top.
const MIN_LOOKBACK_DAYS = 90;
// Oldest close still accepted as the price of the purchase day.
const MAX_STALE_DAYS = { D: 10, M: 45 };

export interface Purchase {
    id: string;
    date: string; // YYYY-MM-DD
    ticker: string;
    quantity: number;
    price: number;
    /** Money spent, commissions excluded. */
    cost: number;
    tier: PurchaseTier;
    /** ≤ 0: distance (%) of that day's close from the high; null when unknown. */
    fromHighPct: number | null;
}

export interface PurchaseDay {
    date: string;
    cost: number;
    /** The tier most of that day's money went into. */
    tier: PurchaseTier;
    purchases: Purchase[];
}

export interface TierTotal {
    tier: PurchaseTier;
    cost: number;
    /** Share (%) of all the money spent. */
    pct: number;
    count: number;
}

export const PURCHASE_TIERS: PurchaseTier[] = ['high', 'dip', 'deep', 'unknown'];

function addDays(date: string, days: number): string {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

/** First day of the window whose high a buy on `date` is measured against. */
export function highWindowStart(date: string): string {
    return addDays(date, -HIGH_WINDOW_DAYS);
}

function fromHigh(priceHistory: PriceHistoryMap, ticker: string, date: string): number | null {
    const history = priceHistory[ticker];
    const close = priceAtDetailed(history, date);
    if (!history || !close || close.price <= 0) return null;
    if (close.asOfDate < addDays(date, -MAX_STALE_DAYS[history.granularity])) return null;
    if (history.points[0][0] > addDays(date, -MIN_LOOKBACK_DAYS)) return null;
    const start = highWindowStart(date);
    let high = 0;
    for (const [d, price] of history.points) {
        if (d > date) break;
        if (d >= start && price > high) high = price;
    }
    // Rounded so that float noise can't push an exact 10% to the wrong side.
    return high > 0 ? Math.round((close.price / high - 1) * 1e8) / 1e6 : null;
}

function tierOf(fromHighPct: number | null): PurchaseTier {
    if (fromHighPct === null) return 'unknown';
    if (fromHighPct > -NEAR_HIGH_PCT) return 'high';
    return fromHighPct > -DEEP_DIP_PCT ? 'dip' : 'deep';
}

/** Every buy, oldest first. Cash and virtual bonds have no market price: left out. */
export function analyzePurchases(transactions: Transaction[], priceHistory: PriceHistoryMap): Purchase[] {
    const out: Purchase[] = [];
    for (const tx of transactions) {
        if ((tx.direction || 'Buy') !== 'Buy') continue;
        const ticker = tx.ticker.toUpperCase();
        if (ticker.startsWith(CASH_TICKER_PREFIX) || isVirtualBondTicker(tx.ticker)) continue;
        const date = (tx.date || '').slice(0, 10);
        const quantity = Number(tx.amount) || 0;
        const price = Number(tx.price) || 0;
        const cost = quantity * price;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || cost <= 0) continue;
        const fromHighPct = fromHigh(priceHistory, ticker, date);
        out.push({ id: tx.id, date, ticker, quantity, price, cost, tier: tierOf(fromHighPct), fromHighPct });
    }
    return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** Money spent per tier, in PURCHASE_TIERS order; empty tiers are left out. */
export function totalsByTier(purchases: Purchase[]): TierTotal[] {
    const total = purchases.reduce((sum, p) => sum + p.cost, 0);
    return PURCHASE_TIERS.map(tier => {
        const inTier = purchases.filter(p => p.tier === tier);
        const cost = inTier.reduce((sum, p) => sum + p.cost, 0);
        return { tier, cost, pct: total > 0 ? (cost / total) * 100 : 0, count: inTier.length };
    }).filter(t => t.count > 0);
}

/** One entry per day with buys, for a single chart marker per day. */
export function groupPurchasesByDay(purchases: Purchase[]): PurchaseDay[] {
    const byDay = new Map<string, Purchase[]>();
    for (const p of purchases) {
        const list = byDay.get(p.date);
        if (list) list.push(p); else byDay.set(p.date, [p]);
    }
    return Array.from(byDay, ([date, list]) => ({
        date,
        cost: list.reduce((sum, p) => sum + p.cost, 0),
        tier: totalsByTier(list).reduce((a, b) => (b.cost > a.cost ? b : a)).tier,
        purchases: list,
    }));
}
