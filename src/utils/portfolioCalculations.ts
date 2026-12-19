import type { Transaction, Asset, PortfolioSummary, AssetClass, AssetDefinition, Broker, CommissionType } from '../types';
export type { CommissionType };
import { CASH_TICKER_PREFIX, GROUP_TICKER_PREFIX, VBOND_TICKER_PREFIX, getCashTicker, isIncomeDirection, isVirtualBondTicker } from '../types';
import { PENSION_FUND_EQUITY_SHARE, PENSION_FUND_BOND_SHARE } from './macroAggregation';
export { CASH_TICKER_PREFIX, GROUP_TICKER_PREFIX, VBOND_TICKER_PREFIX, getCashTicker, isVirtualBondTicker };

export const calculateAssets = (
    transactions: Transaction[],
    targets: AssetDefinition[],
    marketData: Record<string, { price: number; lastUpdated: string }>
): { assets: Asset[], summary: PortfolioSummary } => {
    const assetMap = new Map<string, Asset>();

    // 1. Sort transactions by date (oldest first) to ensure correct history playback
    // Clone array to avoid mutating original
    const sortedTransactions = [...transactions].sort((a, b) => {
        const dateA = new Date(a.date).getTime();
        const dateB = new Date(b.date).getTime();
        return dateA - dateB;
    });

    // Process transactions to build assets
    sortedTransactions.forEach(tx => {
        // normalize ticker — but preserve case for virtual-bond placeholders,
        // whose id is a lowercase UUID that must match vb.id and allocation keys.
        const ticker = isVirtualBondTicker(tx.ticker) ? tx.ticker : tx.ticker.toUpperCase();
        const existing = assetMap.get(ticker);

        // Default to Buy if undefined (migration safety)
        const direction = tx.direction || 'Buy';

        // Skip income transactions — they don't affect holdings
        if (isIncomeDirection(direction)) return;

        // Ensure numbers
        const amount = Number(tx.amount);
        const price = Number(tx.price);

        if (existing) {
            let newQuantity = existing.quantity;
            let newAveragePrice = existing.averagePrice;

            if (direction === 'Buy') {
                const totalQuantity = existing.quantity + amount;
                // Weighted Average Price
                // Use epsilon for float safety comparison with 0
                if (Math.abs(totalQuantity) > 0.000001) {
                    newAveragePrice = ((existing.quantity * existing.averagePrice) + (amount * price)) / totalQuantity;
                } else {
                    newAveragePrice = 0;
                }
                newQuantity = totalQuantity;
            } else {
                // Sell
                newQuantity = existing.quantity - amount;
                // Average Price doesn't change on Sell, UNLESS we go to effectively 0
                if (Math.abs(newQuantity) < 0.000001) {
                    newQuantity = 0;
                    newAveragePrice = 0; // Reset average price if we sold everything
                }
            }

            assetMap.set(ticker, {
                ...existing,
                quantity: newQuantity,
                averagePrice: newAveragePrice,
                // Temporary currentValue, updated below
                currentValue: newQuantity * existing.averagePrice,
                currentPrice: price
            });
        } else {
            // New asset
            const quantity = direction === 'Buy' ? amount : -amount;
            // Fetch class from target logic will be done in the next step (assetsList mapping)
            // But we need a placeholder here for the map.
            assetMap.set(ticker, {
                ticker: ticker,
                label: undefined, // Will be filled below if target exists
                assetClass: 'Stock', // Default, superseded by target below
                assetSubClass: 'International', // Default
                quantity: quantity,
                averagePrice: price,
                currentValue: quantity * price,
                currentPrice: price
            });
        }
    });

    // 2. Add "Ghost Assets" from targets that haven't been touched by transactions yet
    targets.forEach(target => {
        const ticker = isVirtualBondTicker(target.ticker) ? target.ticker : target.ticker.toUpperCase();
        if (!assetMap.has(ticker)) {
            // Found a defined asset with no transactions
            assetMap.set(ticker, {
                ticker: ticker,
                label: target.label,
                assetClass: target.assetClass || 'Stock',
                assetSubClass: target.assetSubClass || 'International',
                quantity: 0,
                averagePrice: 0,
                currentValue: 0,
                currentPrice: 0
            });
        }
    });

    // Calculate final stats using Market Data if available
    const assetsList = Array.from(assetMap.values()).map(asset => {
        // Prefer market data if available
        const marketInfo = marketData[asset.ticker];
        const effectivePrice = marketInfo ? marketInfo.price : (asset.currentPrice || asset.averagePrice);
        const lastUpdated = marketInfo ? marketInfo.lastUpdated : undefined;

        // Inject data from target
        const target = targets.find(t => t.ticker === asset.ticker);
        const label = target?.label;
        const assetClass = target?.assetClass || 'Stock';
        const assetSubClass = target?.assetSubClass || 'International';

        const currentValue = asset.quantity * effectivePrice;
        const totalCost = asset.quantity * asset.averagePrice;
        const gain = currentValue - totalCost;
        const gainPercentage = totalCost !== 0 ? (gain / totalCost) * 100 : 0;

        return {
            ...asset,
            label,
            assetClass,
            assetSubClass,
            currentPrice: effectivePrice,
            currentValue,
            lastUpdated,
            gain,
            gainPercentage
        };
    });

    // Calculate totals
    const totalValue = assetsList.reduce((sum, asset) => sum + (asset.currentValue || 0), 0);
    const totalCost = assetsList.reduce((sum, asset) => sum + (asset.quantity * asset.averagePrice || 0), 0);
    const totalGain = totalValue - totalCost;
    const totalGainPercentage = totalCost !== 0 ? (totalGain / totalCost) * 100 : 0;

    // Calculate allocation
    const allocation: { [key in AssetClass]?: number } = {
        'Stock': 0,
        'Bond': 0,
        'Commodity': 0,
        'Crypto': 0
    };

    assetsList.forEach(asset => {
        if (asset.assetClass === 'PensionFund') {
            // PensionFund/Balanced splits 57% Stock, 43% Bond
            allocation['Stock']! += asset.currentValue * PENSION_FUND_EQUITY_SHARE;
            allocation['Bond']! += asset.currentValue * PENSION_FUND_BOND_SHARE;
        } else if (allocation[asset.assetClass] !== undefined) {
            allocation[asset.assetClass]! += asset.currentValue;
        }
    });

    // Convert to percentage
    if (totalValue > 0) {
        (Object.keys(allocation) as AssetClass[]).forEach(key => {
            allocation[key] = (allocation[key]! / totalValue) * 100;
        });
    }

    const summaryData: PortfolioSummary = {
        totalValue,
        totalCost,
        allocation,
        totalGain,
        totalGainPercentage
    };

    return { assets: assetsList, summary: summaryData };
};

export const calculatePortfolioPerformance = (
    transactions: Transaction[],
    marketData: Record<string, { price: number; lastUpdated: string }>
): {
    totalValue: number;
    totalCost: number;
    totalGain: number;
    totalGainPercentage: number;
    unrealizedGain: number;
    realizedGain: number;
    totalIncome: number;
    cagr: number;
    yearsElapsed: number;
} => {
    if (transactions.length === 0) {
        return { totalValue: 0, totalCost: 0, totalGain: 0, totalGainPercentage: 0, unrealizedGain: 0, realizedGain: 0, totalIncome: 0, cagr: 0, yearsElapsed: 0 };
    }

    // 1. Calculate current holdings value and cost basis of remaining shares
    const { summary } = calculateAssets(transactions, [], marketData);

    // 2. Total capital ever deployed = sum of all Buy transactions
    //    This is the correct denominator for total return, because it accounts
    //    for capital that was invested and then returned via sells.
    const totalBuyInvested = transactions
        .filter(t => (t.direction || 'Buy') === 'Buy')
        .reduce((sum, t) => sum + Number(t.amount) * Number(t.price), 0);

    // 3. Realized gain/loss from sell transactions (raw P/L, no commissions or taxes)
    //    calculateRealizedGains without brokers returns pure price gain only.
    const { totalRealized } = calculateRealizedGains(transactions);

    // 3b. Total income from dividends/coupons
    const { totalIncome } = calculateCashFlows(transactions);

    // 4. Effective total gain = unrealized (current holdings) + realized (from closed positions) + income
    const unrealizedGain = summary.totalGain;
    const realizedGain = totalRealized;
    const effectiveTotalGain = unrealizedGain + realizedGain + totalIncome;

    // 5. Use total capital deployed as cost base (more accurate than just current holdings cost
    //    when positions have been partially or fully sold)
    const effectiveTotalCost = totalBuyInvested > 0 ? totalBuyInvested : summary.totalCost;

    // 6. Find duration
    const dates = transactions.map(t => new Date(t.date).getTime());
    const minDate = Math.min(...dates);
    const now = Date.now();
    const diffMs = now - minDate;
    const daysElapsed = Math.max(1, diffMs / (1000 * 60 * 60 * 24));
    const yearsElapsed = daysElapsed / 365.25;

    // 7. Annualized return (CAGR approximation for DCA portfolios)
    //    Formula: (1 + totalReturn)^(1/years) - 1
    //    Note: for DCA this underestimates true IRR if capital was deployed recently,
    //    but it's consistent and easy to explain.
    let cagr = 0;
    if (effectiveTotalCost > 0) {
        const absoluteReturn = effectiveTotalGain / effectiveTotalCost;
        if (yearsElapsed < 1) {
            cagr = absoluteReturn; // Don't annualize if < 1 year (too volatile)
        } else {
            cagr = Math.pow(1 + absoluteReturn, 1 / yearsElapsed) - 1;
        }
    }

    const totalGainPercentage = effectiveTotalCost > 0 ? (effectiveTotalGain / effectiveTotalCost) * 100 : 0;

    return {
        totalValue: summary.totalValue,
        totalCost: effectiveTotalCost,
        totalGain: effectiveTotalGain,
        totalGainPercentage,
        unrealizedGain,
        realizedGain,
        totalIncome,
        cagr: cagr * 100, // Return as percentage (5.0 instead of 0.05)
        yearsElapsed
    };
};

export const calculateRequiredLiquidityForOnlyBuy = (
    assets: Asset[],
    allocations: Record<string, number>
): number => {
    // 1. Identify constraint
    // We need to find the "Implied Total Value" for each asset if it were to match its target perfect.
    // ImpliedTotal = AssetValue / (Target% / 100)
    // The Max(ImpliedTotal) is the Minimum Portfolio Size required to satisfy ALL asset targets by only adding value.

    let maxImpliedTotal = 0;
    let currentTotalAssetsValue = 0;

    assets.forEach(asset => {
        const targetPerc = allocations[asset.ticker] || 0;
        const currentValue = asset.currentValue;
        currentTotalAssetsValue += currentValue;

        if (targetPerc > 0) {
            const impliedTotal = currentValue / (targetPerc / 100);
            if (impliedTotal > maxImpliedTotal) {
                maxImpliedTotal = impliedTotal;
            }
        }
        // If targetPerc is 0 and currentValue > 0, we can't solve this with "Only Buy" 
        // because we can never reduce the weight to 0 without selling.
        // We will ignore this constraint for the "Buy Only" calculation on OTHER assets,
        // effectively accepting that this 0% target asset will drift down but never reach 0%.
    });

    // If no assets have targets, or all targets are 0 with no value, 0 needed.
    if (maxImpliedTotal === 0) return 0;

    // However, the MaxImpliedTotal might be LESS than current total value if we have assets with 0% target but High Value?
    // specific edge case:
    // A: Val 100, Target 50% -> Implied 200
    // B: Val 100, Target 50% -> Implied 200
    // MaxImplied = 200. CurrentTotal = 200. ReqLiquidity = 0. Correct.

    // A: Val 150, Target 50% -> Implied 300
    // B: Val 50,  Target 50% -> Implied 100
    // MaxImplied = 300. CurrentTotal = 200. ReqLiquidity = 100.
    // Result: A->150 (50% of 300), B needs to be 150 (Buy 100). Total 300. Correct.

    // Constraint: MaxImpliedTotal must be at least CurrentTotal (plus existing liquidity? No, the function signature doesn't know existing liquidity yet. 
    // It usually works on Assets Value. 
    // Wait, the User wants to know "Liquidity to Invest".
    // If we have existing liquidity, say 50. And we need 100 MORE.
    // Actually this function should return the "Additional Cash Needed on top of Current Asset Value".
    // So if function returns 100, and we have 50 cash, we need to deposit 50 more.
    // The caller can subtract existing liquidity.

    // Safety check: maxImpliedTotal should be >= currentTotalAssetsValue (mathematically it should be if sum(targets)=100%)
    // But if sum(targets) < 100%? e.g. Target A 40%, Target B 40% (Total 80%).
    // A: 100 -> Implied 250.
    // B: 100 -> Implied 250.
    // MaxImplied 250.
    // New allocations: A (100 is 40% of 250), B (100 is 40% of 250). Total used 200. Unallocated 50.
    // So logic holds.

    const requiredLiquidity = maxImpliedTotal - currentTotalAssetsValue;
    return Math.max(0, requiredLiquidity);
};

/**
 * Injects virtual Cash assets into the assets array based on broker liquidity allocations.
 * Each broker that has allocated liquidity to the given portfolio generates a synthetic
 * Cash asset with ticker `_CASH_{brokerId}`.
 */
export const injectCashAssets = (
    assets: Asset[],
    brokers: Broker[],
    portfolioId: string
): Asset[] => {
    const cashAssets: Asset[] = [];

    brokers.forEach(broker => {
        const allocated = broker.liquidityAllocations?.[portfolioId];
        if (allocated && allocated > 0) {
            cashAssets.push({
                ticker: getCashTicker(broker.id),
                label: `Cash (${broker.name})`,
                assetClass: 'Cash',
                assetSubClass: '',
                quantity: 1,
                averagePrice: allocated,
                currentPrice: allocated,
                currentValue: allocated,
                gain: 0,
                gainPercentage: 0,
            });
        }
    });

    return [...assets, ...cashAssets];
};

/** Check if a ticker is a virtual cash liquidity ticker */
export const isCashTicker = (ticker: string): boolean => ticker.startsWith(CASH_TICKER_PREFIX);

/** Check if an allocation key is a multi-asset group id (rather than a real ticker) */
export const isGroupKey = (key: string): boolean => key.startsWith(GROUP_TICKER_PREFIX);

/** Generate a new unique allocation group id */
export const makeGroupId = (): string =>
    `${GROUP_TICKER_PREFIX}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/**
 * Calculates the estimated commission for a transaction given a broker's commission plan.
 * Returns undefined if the broker has no commission plan configured.
 */
export const calculateCommission = (transaction: Transaction, broker: Broker | undefined): number | undefined => {
    if (!broker || !broker.commissionType) return undefined;

    const total = Number(transaction.amount) * Number(transaction.price);

    if (broker.commissionType === 'fixed') {
        return broker.commissionFixed ?? undefined;
    }

    if (broker.commissionType === 'percent') {
        if (broker.commissionPercent === undefined) return undefined;
        let fee = total * (broker.commissionPercent / 100);
        if (broker.commissionMin !== undefined) fee = Math.max(fee, broker.commissionMin);
        if (broker.commissionMax !== undefined) fee = Math.min(fee, broker.commissionMax);
        return fee;
    }

    return undefined;
};

export interface TradeCostEstimate {
    /** Absolute traded value (|shares| × price). */
    value: number;
    /** Spread % loaded for the asset, or null when not available. */
    spreadPercent: number | null;
    /** Implicit cost of crossing half the bid/ask spread on a single market order. */
    spreadCost: number;
    /** Estimated broker commission, or null when the broker is unknown. */
    commission: number | null;
    /** True when the resolved broker has an actual commission plan configured. */
    hasCommissionPlan: boolean;
    /** Name of the broker the commission was simulated against, if any. */
    brokerName: string | null;
    /** spreadCost + commission (commission counted as 0 when unknown). */
    totalCost: number;
    /** totalCost as a % of the traded value. */
    totalCostPercent: number;
}

/**
 * Estimates what a single buy/sell action would actually cost, combining:
 *  - the implicit spread cost (half the bid/ask spread loaded for the asset), and
 *  - the explicit broker commission, simulated from the broker's commission plan.
 *
 * This lets two interchangeable instruments be compared — e.g. a commission-bearing
 * VWCE vs a commission-free ALLW with a wider spread — to see which is cheaper to trade.
 */
export const estimateTradeCost = (params: {
    shares: number;
    price: number;
    spreadPercent?: number | null;
    broker?: Broker;
}): TradeCostEstimate => {
    const { shares, price, spreadPercent, broker } = params;
    const qty = Math.abs(shares);
    const value = qty * price;
    const sp = spreadPercent ?? null;
    // Half the spread is the slippage from mid-price on one market fill.
    const spreadCost = sp != null ? (value * (sp / 100)) / 2 : 0;

    let commission: number | null = null;
    if (broker) {
        // Broker known → simulate its plan. No plan configured ⇒ commission-free (0).
        commission = calculateCommission({ amount: qty, price } as Transaction, broker) ?? 0;
    }
    const hasCommissionPlan = !!broker?.commissionType;
    const totalCost = spreadCost + (commission ?? 0);
    const totalCostPercent = value > 0 ? (totalCost / value) * 100 : 0;

    return {
        value,
        spreadPercent: sp,
        spreadCost,
        commission,
        hasCommissionPlan,
        brokerName: broker?.name ?? null,
        totalCost,
        totalCostPercent,
    };
};

export interface RealizedTickerDetail {
    ticker: string;
    realized: number;
    /** Weighted avg cost basis across all sell events for this ticker */
    avgBuyPrice: number;
    /** Weighted avg sell price across all sell events for this ticker */
    avgSellPrice: number;
    totalSoldQty: number;
    /** Total commissions paid (buy + sell) for this ticker */
    commissions: number;
    /** Applicable tax rate: 0.125 for Bond, 0.26 for others */
    taxRate: number;
    /** Theoretical tax on positive realized gain */
    tax: number;
}

/**
 * Calculates realized gains/losses from sell transactions.
 * Uses weighted average cost basis (FIFO-compatible via avg cost tracking).
 * For each Sell, realized gain = (sell price - avg cost at time of sale) * quantity sold.
 * Optionally computes commissions and taxes when brokers and assetSettings are provided.
 */
export const calculateRealizedGains = (
    transactions: Transaction[],
    brokers?: Broker[],
    assetSettings?: { ticker: string; assetClass?: AssetClass }[]
): { totalRealized: number; byTicker: Record<string, number>; details: RealizedTickerDetail[]; totalCommissions: number; totalTax: number } => {
    const sortedTxs = [...transactions].sort(
        (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime()
    );

    const costBasisMap = new Map<string, { quantity: number; avgPrice: number }>();
    const sellDataMap = new Map<string, { totalSoldQty: number; totalSellProceeds: number; totalCostAtSale: number }>();
    const commissionsMap = new Map<string, number>();
    const byTicker: Record<string, number> = {};
    let totalRealized = 0;

    sortedTxs.forEach(tx => {
        const ticker = tx.ticker.toUpperCase();
        const amount = Number(tx.amount);
        const price = Number(tx.price);
        const direction = tx.direction || 'Buy';

        // Skip income transactions — not capital gains
        if (isIncomeDirection(direction)) return;

        // Accumulate commissions per ticker (buy + sell)
        if (brokers && !tx.freeCommission) {
            const broker = brokers.find(b => b.id === tx.brokerId);
            const fee = calculateCommission(tx, broker);
            if (fee !== undefined && fee > 0) {
                commissionsMap.set(ticker, (commissionsMap.get(ticker) || 0) + fee);
            }
        }

        const existing = costBasisMap.get(ticker) || { quantity: 0, avgPrice: 0 };

        if (direction === 'Buy') {
            const newQuantity = existing.quantity + amount;
            const newAvgPrice = newQuantity > 0.000001
                ? (existing.quantity * existing.avgPrice + amount * price) / newQuantity
                : price;
            costBasisMap.set(ticker, { quantity: newQuantity, avgPrice: newAvgPrice });
        } else {
            // Sell: realize gain = (sell price - cost basis) * qty sold
            const realized = (price - existing.avgPrice) * amount;
            byTicker[ticker] = (byTicker[ticker] || 0) + realized;
            totalRealized += realized;

            // Accumulate sell stats for tooltip detail
            const prev = sellDataMap.get(ticker) || { totalSoldQty: 0, totalSellProceeds: 0, totalCostAtSale: 0 };
            sellDataMap.set(ticker, {
                totalSoldQty: prev.totalSoldQty + amount,
                totalSellProceeds: prev.totalSellProceeds + price * amount,
                totalCostAtSale: prev.totalCostAtSale + existing.avgPrice * amount,
            });

            const newQuantity = existing.quantity - amount;
            costBasisMap.set(ticker, {
                quantity: Math.max(0, newQuantity),
                avgPrice: newQuantity > 0.000001 ? existing.avgPrice : 0
            });
        }
    });

    const details: RealizedTickerDetail[] = Array.from(sellDataMap.entries()).map(([ticker, data]) => {
        const realized = byTicker[ticker] || 0;
        const assetDef = assetSettings?.find(s => s.ticker.toUpperCase() === ticker);
        const taxRate = assetDef?.assetClass === 'Bond' ? 0.125 : 0.26;
        const tax = realized > 0 ? realized * taxRate : 0;
        return {
            ticker,
            realized,
            avgBuyPrice: data.totalSoldQty > 0 ? data.totalCostAtSale / data.totalSoldQty : 0,
            avgSellPrice: data.totalSoldQty > 0 ? data.totalSellProceeds / data.totalSoldQty : 0,
            totalSoldQty: data.totalSoldQty,
            commissions: commissionsMap.get(ticker) || 0,
            taxRate,
            tax,
        };
    }).sort((a, b) => b.realized - a.realized);

    const totalCommissions = details.reduce((sum, d) => sum + d.commissions, 0);
    const totalTax = details.reduce((sum, d) => sum + d.tax, 0);

    return { totalRealized, byTicker, details, totalCommissions, totalTax };
};

// ─── Cash Flow (Dividend / Coupon) tracking ────────────────────────────

export interface CashFlowDetail {
    ticker: string;
    totalDividends: number;
    totalCoupons: number;
    totalIncome: number;
    events: { date: string; direction: 'Dividend' | 'Coupon'; amount: number }[];
}

export const calculateCashFlows = (
    transactions: Transaction[]
): { totalIncome: number; totalDividends: number; totalCoupons: number; byTicker: CashFlowDetail[] } => {
    const map = new Map<string, CashFlowDetail>();
    let totalDividends = 0;
    let totalCoupons = 0;

    transactions.forEach(tx => {
        const dir = tx.direction;
        if (dir !== 'Dividend' && dir !== 'Coupon') return;

        const ticker = tx.ticker.toUpperCase();
        const eurAmount = Number(tx.amount) * Number(tx.price);

        if (!map.has(ticker)) {
            map.set(ticker, { ticker, totalDividends: 0, totalCoupons: 0, totalIncome: 0, events: [] });
        }
        const entry = map.get(ticker)!;

        if (dir === 'Dividend') {
            entry.totalDividends += eurAmount;
            totalDividends += eurAmount;
        } else {
            entry.totalCoupons += eurAmount;
            totalCoupons += eurAmount;
        }
        entry.totalIncome += eurAmount;
        entry.events.push({ date: tx.date, direction: dir, amount: eurAmount });
    });

    const byTicker = Array.from(map.values()).sort((a, b) => b.totalIncome - a.totalIncome);
    return { totalIncome: totalDividends + totalCoupons, totalDividends, totalCoupons, byTicker };
};
