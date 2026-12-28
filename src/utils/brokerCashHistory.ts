import type { Broker, BrokerCashHistory, Transaction, YnabAccountMappings, YnabTrackingConfig, YnabWriteLogEntry } from '../types';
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

/** What the charts make of the account a broker is linked to. */
export interface BrokerCashSource {
    /** False for a capex goal's account: that money is not the broker's cash. */
    counted: boolean;
    /** Its cash movements; absent when not read, or when they are not only cash. */
    movements?: Array<[string, number]>;
}
export type BrokerCashSources = Record<string, BrokerCashSource>;

/** Everything up to `date` as one opening balance. */
function openingAt(movements: Array<[string, number]>, date: string): Array<[string, number]> {
    const before = movements.filter(([d]) => d <= date);
    if (before.length === 0) return movements;
    return [[date, before.reduce((s, [, amount]) => s + amount, 0)], ...movements.filter(([d]) => d > date)];
}

/**
 * Which linked accounts count as cash, and with which past.
 *
 * An on-budget account always counts. An off-budget one counts too, unless the
 * off-budget map uses it for a goal. Off budget the same account may also hold
 * securities, whose movements are not cash: a portfolio's account, or the
 * broker's own one until its migration moves them out. Those count with
 * today's cash only; after a migration, with the movements since.
 */
export function brokerCashSources(input: {
    history: BrokerCashHistory;
    mappings: YnabAccountMappings;
    tracking: YnabTrackingConfig;
    writeLog: YnabWriteLogEntry[];
    /** The budget the off-budget map belongs to. */
    budgetId?: string;
}): BrokerCashSources {
    const { history, mappings, tracking, writeLog, budgetId } = input;
    const usedAs = (accountId: string, kind: string) =>
        Object.entries(tracking.destinationAccounts).some(([key, id]) => id === accountId && key.startsWith(kind));
    const out: BrokerCashSources = {};
    for (const [brokerId, mapping] of Object.entries(mappings)) {
        const stored = history[brokerId];
        // Read from an account the broker is no longer linked to: not its history.
        const read = stored && stored.account === mappingKey(mapping) ? stored : undefined;
        const all: BrokerCashSource = { counted: true, ...(read ? { movements: read.movements } : {}) };
        if (read?.onBudget || mapping.budgetId !== budgetId) { out[brokerId] = all; continue; }
        const { accountId } = mapping;
        if (usedAs(accountId, 'goal:')) out[brokerId] = { counted: false };
        else if (usedAs(accountId, 'portfolio:')) out[brokerId] = { counted: true };
        else if (Object.values(tracking.brokerSources).includes(accountId)) {
            const migrated = writeLog
                .filter(e => e.kind === 'migration' && e.budgetId === budgetId && e.status === 'applied'
                    && e.transactions.some(t => t.accountId === accountId || t.transferAccountId === accountId))
                .map(e => e.date).sort().pop();
            out[brokerId] = { counted: true, ...(read && migrated ? { movements: openingAt(read.movements, migrated) } : {}) };
        } else out[brokerId] = all;
    }
    return out;
}

/**
 * The brokers' cash as the value charts count it: once brokers are linked to
 * YNAB, that of the linked accounts that count (see brokerCashSources).
 * Without any link the app's own figures are all there is, so they all count.
 *
 * `brokers` are the ones in scope: the family/person/illiquid chips drop a
 * broker's cash together with its trades.
 */
export function brokerCashOf(brokers: Broker[], sources: BrokerCashSources): BrokerCash[] {
    const usesYnab = Object.keys(sources).length > 0;
    return brokers.flatMap((b): BrokerCash[] => {
        const source = sources[b.id];
        if (usesYnab && !source?.counted) return [];
        return [{ brokerId: b.id, current: b.currentLiquidity || 0, ...(source?.movements ? { movements: source.movements } : {}) }];
    });
}
