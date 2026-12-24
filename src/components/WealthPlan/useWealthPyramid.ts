import { useMemo } from 'react';
import { usePortfolio } from '../../context/PortfolioContext';
import type { PacFrequency, Transaction, WealthLevel, WealthPlace, WealthPlanSettings } from '../../types';
import { getVirtualBondId, isVirtualBondTicker } from '../../types';
import { calculateAssets } from '../../utils/portfolioCalculations';
import { resolveGroups } from '../../utils/allocationGroups';
import { planSavings } from '../../utils/paidGoals';
import { isToolGoal } from '../../utils/toolGoals';
import { pinnedAllocationCoverage } from '../../utils/goalAllocationCoverage';
import {
    buildWealthPyramid, suggestedPlace, WEALTH_LEVELS,
    type WealthEarmark, type WealthGoalInput, type WealthHolding, type WealthPac, type WealthPyramid,
} from '../../utils/wealthPyramid';
import { useSecurityBuffer } from '../Portfolios/useSecurityBuffer';
import { useSpendingFigures } from '../Home/useSpendingFigures';
import { useCashPlan } from '../YnabImport/useCashPlan';
import { useYnabCoverage } from '../YnabImport/useYnabCoverage';

const PER_YEAR: Record<PacFrequency, number> = { weekly: 52, biweekly: 26, monthly: 12, bimonthly: 6, quarterly: 4, semiannual: 2, annual: 1 };

const ROLE_PLACE: Record<string, WealthPlace> = {
    emergency: 'protection', goal: 'security', buffer: 'security', growth: 'growth', excluded: 'outside',
};

export interface WealthPyramidData {
    pyramid: WealthPyramid;
    settings: WealthPlanSettings;
    /** Fund target Expense Planning computes, €; 0 = none. */
    plannedFund: number;
    /** Where the monthly savings come from: Expense Planning, else the active PAC. */
    savingsFrom: 'expense-planning' | 'pac';
    /** Months averaged, when read from Expense Planning. */
    savingsMonths: number;
    /** Of the savings, what was assigned to goals and already spent on them, a month. */
    savingsOnGoals: number;
}

/**
 * The Goal Pyramid from the app's data, in the current counting scope:
 *  - holdings go where the Security Buffer role of their portfolio says, and
 *    to the tray when it has none;
 *  - each account's cash is split as the cash plan reads it: operating cash
 *    and money saved for something else stay out, fund cash is Protection,
 *    goal cash is Security, the free part is to place;
 *  - the monthly savings are Expense Planning's "Savings from income": spending
 *    paid from money set aside before is left out, as the plan spends the goals
 *    from their own funds. Without YNAB, what the active PAC invest;
 *  - goals are the active planned capex, read from YNAB or created here.
 */
export const useWealthPyramid = (now: Date): WealthPyramidData => {
    const {
        portfolios, scopedTransactions, scopedBrokers, effectiveAssetSettings, marketData, virtualBonds,
        ynabGoals, ynabGoalAllocations, pacPlans, wealthPlanSettings: settings,
    } = usePortfolio();
    const { report: buffer } = useSecurityBuffer();
    const { report: coverage, settings: coverageSettings } = useYnabCoverage();
    const cashPlan = useCashPlan();
    const spending = useSpendingFigures();
    const fundPortfolios = (coverageSettings.emergencyPortfolioIds ?? []).join(',');

    return useMemo(() => {
        const illiquid = new Set(scopedBrokers.filter(b => b.illiquid).map(b => b.id));
        const funds = new Set(fundPortfolios.split(',').filter(Boolean));
        const placeOfPortfolio = (id: string): WealthPlace => {
            const role = buffer.roleOf[id];
            return role ? ROLE_PLACE[role] : funds.has(id) ? 'protection' : 'tray';
        };
        const emergencyIds = new Set(coverage.emergency.categoryIds);
        const goals: WealthGoalInput[] = [
            ...ynabGoals.filter(g => !g.archived && !emergencyIds.has(g.id) && (g.targetAmount ?? 0) > 0)
                .map(g => ({ id: g.id, name: g.name, amount: g.targetAmount!, targetDate: g.targetDate?.slice(0, 10), cycle: g.cycle, source: isToolGoal(g) ? 'tool' as const : 'capex' as const })),
        ];
        const goalIds = new Set(goals.map(g => g.id));

        const holdings: WealthHolding[] = [];
        const earmarks: WealthEarmark[] = [];
        // Portfolio → its placeable holdings, by ticker.
        const keysOf = new Map<string, Map<string, string>>();

        // ── Instruments ──
        const known = new Set(portfolios.map(p => p.id));
        const addAssets = (portfolioId: string, name: string, txs: Transaction[], locked: boolean) => {
            if (txs.length === 0) return;
            const base = locked ? 'outside' : placeOfPortfolio(portfolioId);
            calculateAssets(txs, effectiveAssetSettings, marketData).assets.filter(a => a.quantity > 0 && a.currentValue > 0).forEach(a => {
                const key = `${locked ? 'locked' : 'asset'}:${portfolioId}:${a.ticker}`;
                const vbond = isVirtualBondTicker(a.ticker) ? virtualBonds.find(v => v.id === getVirtualBondId(a.ticker)) : undefined;
                holdings.push({
                    key, kind: 'asset', where: name, value: a.currentValue, assetClass: vbond ? 'Bond' : a.assetClass,
                    label: vbond?.label || a.label || a.ticker, quantity: a.quantity, price: a.currentPrice, gain: a.gain, gainPercent: a.gainPercentage,
                    // A child of a growth portfolio is its buffer only for the part that is not equity.
                    defaultPlace: a.assetClass === 'PensionFund' ? 'outside'
                        : !locked && buffer.roleOf[portfolioId] === 'buffer' && suggestedPlace({ kind: 'asset', assetClass: vbond ? 'Bond' : a.assetClass }) === 'growth' ? 'growth' : base,
                });
                if (!locked) keysOf.set(portfolioId, (keysOf.get(portfolioId) ?? new Map<string, string>()).set(a.ticker, key));
            });
        };
        [...portfolios.map(p => ({ id: p.id, name: p.name })), { id: '', name: 'No portfolio' }].forEach(p => {
            const own = scopedTransactions.filter(t => p.id ? t.portfolioId === p.id : !t.portfolioId || !known.has(t.portfolioId));
            addAssets(p.id, p.name, own.filter(t => !t.brokerId || !illiquid.has(t.brokerId)), false);
            addAssets(p.id, p.name, own.filter(t => t.brokerId && illiquid.has(t.brokerId)), true);
        });

        // ── Cash, account by account ──
        scopedBrokers.filter(b => (b.currentLiquidity ?? 0) > 0).forEach(b => {
            const addCash = (part: string, label: string, value: number, defaultPlace: WealthPlace) => {
                const key = `cash:${b.id}:${part}`;
                if (value > 0) holdings.push({ key, kind: 'cash', label, where: b.name, value, assetClass: 'Cash', defaultPlace });
                return key;
            };
            const account = cashPlan?.accounts.find(a => a.brokerId === b.id);
            if (b.illiquid || !account) {
                addCash('free', 'Cash', b.currentLiquidity!, b.illiquid ? 'outside' : 'tray');
                return;
            }
            const parts = { operating: 0, reserved: 0, fund: 0, goals: 0, free: 0 };
            const forGoals: { goalId: string; amount: number }[] = [];
            account.layers.forEach(layer => {
                if (layer.kind === 'operating') { parts.operating += layer.covered; return; }
                let reach = layer.covered;
                layer.items.forEach(i => {
                    const amount = Math.min(reach, i.amount);
                    reach -= amount;
                    if (goalIds.has(i.id)) { parts.goals += amount; forGoals.push({ goalId: i.id, amount }); }
                    else if (layer.kind === 'emergency' || i.reason === 'fund') parts.fund += amount;
                    else if (i.reason === 'invest') parts.free += amount;
                    else parts.reserved += amount;
                });
                parts.free += reach;
            });
            addCash('operating', 'Operating cash', parts.operating, 'outside');
            addCash('reserved', 'Cash saved for other expenses', parts.reserved, 'outside');
            addCash('fund', 'Emergency fund cash', parts.fund, 'protection');
            addCash('free', 'Free cash', parts.free, 'tray');
            const goalKey = addCash('goals', 'Cash saved for the goals', parts.goals, 'security');
            forGoals.forEach(g => earmarks.push({ ...g, keys: [goalKey] }));
        });

        // ── Goal allocations ──
        const pinned = pinnedAllocationCoverage({
            portfolios, transactions: scopedTransactions, assetSettings: effectiveAssetSettings, marketData,
            allocations: ynabGoalAllocations, goals: ynabGoals, virtualBonds,
        });
        ynabGoalAllocations.filter(a => goalIds.has(a.ynabGoalId)).forEach(a => {
            const own = keysOf.get(a.portfolioId);
            const portfolio = portfolios.find(p => p.id === a.portfolioId);
            if (!own || !portfolio) return;
            const tickers = a.ticker ? resolveGroups(portfolio).groupById[a.ticker]?.members ?? [a.ticker] : [...own.keys()];
            const keys = tickers.map(t => own.get(t) ?? own.get(t.toUpperCase())).filter((k): k is string => !!k);
            earmarks.push({ goalId: a.ynabGoalId, amount: pinned.get(a.id) ?? a.amount, keys });
        });

        // ── PAC: how much a month, and to which level ──
        const today = now.toLocaleDateString('sv-SE');
        const placed = (h: WealthHolding) => settings.placements[h.key] ?? h.defaultPlace;
        const asLevel = (p: WealthPlace): WealthLevel | null => (WEALTH_LEVELS as WealthPlace[]).includes(p) ? p as WealthLevel : null;
        const pacs: WealthPac[] = pacPlans.filter(p => p.active !== false && (!p.endDate || p.endDate >= today)).map(p => {
            const price = marketData[p.ticker]?.price ?? marketData[p.ticker.toUpperCase()]?.price ?? 0;
            const once = p.mode === 'quantity' ? (p.quantity ?? 0) * price : p.amount ?? 0;
            const keys = new Set(p.ticker
                ? [`asset:${p.portfolioId}:${p.ticker.toUpperCase()}`]
                : [...(keysOf.get(p.portfolioId)?.values() ?? [])]);
            // A whole portfolio feeds the level most of it sits on.
            const main = holdings.filter(h => keys.has(h.key)).sort((x, y) => y.value - x.value)[0];
            const assetClass = effectiveAssetSettings.find(a => a.ticker.toUpperCase() === p.ticker.toUpperCase())?.assetClass;
            const byRole = placeOfPortfolio(p.portfolioId);
            return {
                planId: p.id, name: p.name || p.ticker, monthly: once * PER_YEAR[p.frequency] / 12,
                level: asLevel(main ? placed(main) : byRole !== 'tray' ? byRole : p.ticker ? suggestedPlace({ kind: 'asset', assetClass }) : 'tray'),
            };
        });
        const pacMonthly = Math.round(pacs.reduce((s, p) => s + p.monthly, 0) * 100) / 100;

        const plannedFund = coverage.emergency.target;
        const savings = spending ? planSavings(spending.analysis, new Set(ynabGoals.map(g => g.id))) : null;
        const pyramid = buildWealthPyramid({
            holdings, goals, earmarks, pacs, settings, now,
            emergencyTarget: settings.emergencyTarget ?? plannedFund,
            bufferTarget: buffer.groups.filter(g => g.childIds.length > 0).reduce((s, g) => s + (g.target?.target ?? 0), 0),
            monthlySavings: savings?.monthly ?? pacMonthly,
        });
        return { pyramid, settings, plannedFund, savingsFrom: spending ? 'expense-planning' as const : 'pac' as const, savingsMonths: spending?.months ?? 0, savingsOnGoals: savings?.onGoals ?? 0 };
    }, [portfolios, scopedTransactions, scopedBrokers, effectiveAssetSettings, marketData, virtualBonds, ynabGoals, ynabGoalAllocations,
        pacPlans, settings, buffer, coverage, cashPlan, spending, fundPortfolios, now]);
};
