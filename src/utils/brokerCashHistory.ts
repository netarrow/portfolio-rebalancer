import type { Broker, BrokerCashHistory, Transaction, YnabAccountMappings } from '../types';
import { CASH_TICKER_PREFIX, isVirtualBondTicker } from '../types';
import { mappingKey } from './ynabAccountMappings';

// Broker cash over time, rebuilt from the movements of the YNAB account each
// broker is linked to. The app itself only knows today's balance.

/** Cash of one broker: today's balance, plus its movements when YNAB has them. */
export interface BrokerCash {
    brokerId: string;
    current: number;
    movements?: Array<[string, number]>;
}

// YNAB may date a trade on its settlement, or on the day it was typed in.
const MATCH_DAYS = 7;
// A trade older than this and still missing from YNAB no longer explains why
// the two balances differ.
const PENDING_DAYS = 30;

const DAY = 86_400_000;
const daysApart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / DAY;

/** Room for the fee and a bond's accrued interest, neither part of the trade's price. */
const tolerance = (amount: number) => Math.abs(amount) * 0.03 + Math.min(20, Math.abs(amount) * 0.05);

interface TradeCash { date: string; amount: number }

/** Cash moved by the trades of a broker: buys negative, sells positive. */
function tradesOf(transactions: Transaction[], brokerId: string): TradeCash[] {
    const out: TradeCash[] = [];
    for (const tx of transactions) {
        const direction = tx.direction || 'Buy';
        if (tx.brokerId !== brokerId || (direction !== 'Buy' && direction !== 'Sell')) continue;
        if (tx.ticker.startsWith(CASH_TICKER_PREFIX) || isVirtualBondTicker(tx.ticker)) continue;
        const cost = (Number(tx.amount) || 0) * (Number(tx.price) || 0);
        const date = (tx.date || '').slice(0, 10);
        if (cost > 0 && date) out.push({ date, amount: direction === 'Sell' ? cost : -cost });
    }
    return out.sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Balance of a broker by date, ascending; null when it has no movements.
 *
 * Money leaves the cash on the day the securities enter the portfolio: a YNAB
 * movement that matches a trade takes the trade's date, otherwise the days in
 * between would count the same money twice (or not at all). Recent trades not
 * in YNAB yet are added. Whatever difference is left shifts the whole line, so
 * that it ends on `current` without a step that never happened.
 */
export function cashTimeline(cash: BrokerCash, transactions: Transaction[], today: string): Array<[string, number]> | null {
    if (!cash.movements || cash.movements.length === 0) return null;
    const moves = cash.movements.map(([date, amount]) => ({ date, amount, used: false }));

    const claim = (trade: TradeCash): boolean => {
        let best: (typeof moves)[number] | null = null;
        let bestScore = Infinity;
        for (const m of moves) {
            if (m.used || Math.sign(m.amount) !== Math.sign(trade.amount)) continue;
            const off = Math.abs(m.amount - trade.amount);
            const days = daysApart(m.date, trade.date);
            if (off > tolerance(trade.amount) || days > MATCH_DAYS) continue;
            const score = days + off / tolerance(trade.amount);
            if (score < bestScore) { best = m; bestScore = score; }
        }
        if (!best) return false;
        best.used = true;
        best.date = trade.date;
        return true;
    };

    // One by one first, then the trades of a day as the single movement they
    // may have been recorded as.
    const single = tradesOf(transactions, cash.brokerId).filter(t => !claim(t));
    const byDay = new Map<string, TradeCash[]>();
    for (const t of single) byDay.set(t.date, [...(byDay.get(t.date) ?? []), t]);
    const missing: TradeCash[] = [];
    for (const [date, trades] of byDay) {
        const sum = trades.reduce((s, t) => s + t.amount, 0);
        if (trades.length < 2 || !claim({ date, amount: sum })) missing.push(...trades);
    }

    let gap = cash.current - moves.reduce((s, m) => s + m.amount, 0);
    for (const t of missing.reverse()) {
        if (daysApart(t.date, today) > PENDING_DAYS) continue;
        if (Math.sign(gap) !== Math.sign(t.amount) || Math.abs(t.amount) > Math.abs(gap) + 0.01) continue;
        moves.push({ ...t, used: true });
        gap -= t.amount;
    }

    moves.sort((a, b) => a.date.localeCompare(b.date));
    const timeline: Array<[string, number]> = [];
    let balance = gap;
    for (const m of moves) {
        balance += m.amount;
        const last = timeline[timeline.length - 1];
        if (last && last[0] === m.date) last[1] = balance;
        else timeline.push([m.date, balance]);
    }
    return timeline;
}

/**
 * The brokers' cash as the value charts count it: once brokers are linked to
 * YNAB, only the cash of on-budget accounts. A tracking account may hold the
 * securities too, and a broker linked to nothing has no past to show.
 * Without any link the app's own figures are all there is, so they all count;
 * so does a linked broker's until its account has been read.
 *
 * `brokers` are the ones in scope: the family/person/illiquid chips drop a
 * broker's cash together with its trades.
 */
export function brokerCashOf(brokers: Broker[], history: BrokerCashHistory, mappings: YnabAccountMappings): BrokerCash[] {
    const usesYnab = Object.keys(mappings).length > 0;
    return brokers.flatMap((b): BrokerCash[] => {
        const mapping = mappings[b.id];
        if (usesYnab && !mapping) return [];
        const cash = { brokerId: b.id, current: b.currentLiquidity || 0 };
        const stored = history[b.id];
        // Read from an account the broker is no longer linked to: not its history.
        if (!stored || !mapping || stored.account !== mappingKey(mapping)) return [cash];
        return stored.onBudget ? [{ ...cash, movements: stored.movements }] : [];
    });
}
