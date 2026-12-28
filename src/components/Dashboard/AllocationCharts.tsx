import React, { useMemo, useState } from 'react';
import { PieChart, Pie, Cell, Tooltip, ResponsiveContainer, Legend } from 'recharts';
import { usePortfolio } from '../../context/PortfolioContext';
import { calculateAssets, injectCashAssets, isCashTicker } from '../../utils/portfolioCalculations';
import { getAssetGoal } from '../../utils/goalCalculations';
import { buildGoalDistribution, goalDistributionTotal, type GoalSegment } from '../../utils/goalDistribution';
import { tintForInherited } from '../../utils/colorTint';
import type { Asset, Transaction, PriceHistoryMap } from '../../types';
import { CASH_TICKER_PREFIX, getCashTicker } from '../../types';
import MacroStats from './MacroStats';
import PortfolioScopeChips, { type PortfolioScopeChip } from './PortfolioScopeChips';
import WealthHero from '../Home/WealthHero';
import PortfolioTotalsCard from '../Home/PortfolioTotalsCard';
import AssetClassTotalsCard from '../Home/AssetClassTotalsCard';
import { PerformanceCard } from '../Home/HomeIndicators';
import ValueHistoryChart from '../Performance/ValueHistoryChart';
import RiskMetricsRow from '../Performance/RiskMetrics';
import { brokerCashOf } from '../../utils/brokerCashHistory';
import {
    getPortfolioValueSeries, getNetWorthSeries, getCashFlowsByDate, computeReturnStats, computeTWR, computeXIRR, type RatePoint,
} from '../../utils/performanceCalculations';
import {
    buildPortfolioTree,
    aggregateGroup,
    targetClassSlices,
    GROUP_MEMBER_COLORS,
    type GroupAggregate,
} from '../../utils/portfolioGroups';
import { applyPortfolioScope, portfoliosInTreeOrder, UNASSIGNED_PORTFOLIO_ID } from '../../utils/portfolioScope';
import { useLocalStorage } from '../../hooks/useLocalStorage';
import { useEcbDepositRates } from '../../hooks/useEcbDepositRates';
import './Dashboard.css';

// Shared with the Performance view so the two risk-metric readouts can be
// compared on the same window (and reconcile on MAX / full history).
type RiskRangeKey = '1M' | '6M' | '1Y' | 'MAX';
const RISK_RANGE_MONTHS: Record<Exclude<RiskRangeKey, 'MAX'>, number> = { '1M': 1, '6M': 6, '1Y': 12 };
function riskRangeFrom(range: RiskRangeKey): string | undefined {
    if (range === 'MAX') return undefined;
    const d = new Date();
    d.setMonth(d.getMonth() - RISK_RANGE_MONTHS[range]);
    return d.toISOString().slice(0, 10);
}
const RISK_RANGE_LABEL: Record<RiskRangeKey, string> = {
    '1M': 'last month', '6M': 'last 6 months', '1Y': 'last year', 'MAX': 'full available history',
};

/** Shared 1M/6M/1Y/MAX toggle for the Risk Metrics sections. */
const RiskRangeButtons: React.FC<{ value: RiskRangeKey; onChange: (r: RiskRangeKey) => void }> = ({ value, onChange }) => (
    <div style={{ display: 'flex', gap: '0.25rem' }}>
        {(['1M', '6M', '1Y', 'MAX'] as RiskRangeKey[]).map(r => (
            <button
                key={r}
                onClick={() => onChange(r)}
                style={{
                    padding: '0.3rem 0.7rem',
                    background: value === r ? 'var(--color-primary)' : 'var(--bg-card)',
                    color: value === r ? 'white' : 'var(--text-secondary)',
                    border: '1px solid var(--border-color)',
                    borderRadius: 'var(--radius-md)', cursor: 'pointer', fontWeight: 600, fontSize: '0.8rem'
                }}
            >
                {r}
            </button>
        ))}
    </div>
);

/**
 * Risk metrics for one scope (a single portfolio or a single broker), computed
 * on the same flow-adjusted net-worth series as the Overview/Performance views.
 * A broker scope is the aggregate of all transactions booked at that broker;
 * a portfolio scope is filtered by portfolioId. Renders nothing when there
 * isn't enough price history to compute stats.
 */
const ScopeRiskMetrics: React.FC<{
    transactions: Transaction[];
    priceHistory: PriceHistoryMap;
    range: RiskRangeKey;
    riskFreePct: number;
    /** Historical risk-free rate (ECB deposit facility) for the second Sharpe. */
    riskFreeSeries: RatePoint[];
    /** One portfolio, or every member of a group. */
    portfolioId?: string | string[];
    brokerId?: string;
}> = ({ transactions, priceHistory, range, riskFreePct, riskFreeSeries, portfolioId, brokerId }) => {
    // `portfolioId` may be an array (a parent/child group). Callers must pass a
    // memoized array — a fresh literal would invalidate this memo every render.
    const stats = useMemo(() => {
        const from = riskRangeFrom(range);
        const scoped = brokerId ? transactions.filter(t => t.brokerId === brokerId) : transactions;
        const series = getPortfolioValueSeries(scoped, priceHistory, { portfolioId, from });
        const cashFlows = getCashFlowsByDate(scoped, portfolioId);
        return computeReturnStats(series, cashFlows, { riskFreePct, riskFreeSeries });
    }, [transactions, priceHistory, range, riskFreePct, riskFreeSeries, portfolioId, brokerId]);

    if (!stats) return null;
    return (
        <div style={{ marginBottom: '1.25rem' }}>
            <RiskMetricsRow stats={stats} title={`Risk — ${RISK_RANGE_LABEL[range]}`} riskFreePct={riskFreePct} />
        </div>
    );
};

/** Same money formatting as the Allocations view's group header. */
const fmtEur = (n: number) =>
    n.toLocaleString('en-IE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });

const RADIAN = Math.PI / 180;
const renderCustomizedLabel = ({ cx, cy, midAngle, innerRadius, outerRadius, percent }: any) => {
    const radius = innerRadius + (outerRadius - innerRadius) * 0.5;
    const x = cx + radius * Math.cos(-midAngle * RADIAN);
    const y = cy + radius * Math.sin(-midAngle * RADIAN);

    return percent > 0.05 ? (
        <text x={x} y={y} fill="white" textAnchor={x > cx ? 'start' : 'end'} dominantBaseline="central" fontSize={12} style={{ pointerEvents: 'none' }}>
            {`${(percent * 100).toFixed(0)}%`}
        </text>
    ) : null;
};

// Custom Tooltip
const CustomTooltip = ({ active, payload }: any) => {
    if (active && payload && payload.length) {
        const data = payload[0].payload;
        return (
            <div className="custom-chart-tooltip">
                <p className="label"><strong>{data.name}</strong></p>
                <p className="value">€{data.value.toLocaleString('en-IE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
                <p className="percent">{data.percent ? `${(data.percent * 100).toFixed(1)}%` : ''}</p>
            </div>
        );
    }
    return null;
};

// Sub-component for a single row of charts
interface DistributionRowProps {
    title: string;
    assets: Asset[];
    portfolio?: import('../../types').Portfolio;
    assetSettings?: import('../../types').AssetDefinition[];
    showCashToggle?: boolean;
    /** Optional risk-metrics strip rendered under the title (per-scope). */
    riskMetrics?: React.ReactNode;
    /**
     * Pre-computed Target (Class) slices, used by group rows whose target is the
     * value-weighted blend of the members' allocations. Wins over `portfolio`.
     */
    targetSlices?: { name: string; value: number }[];
    /** Extra header content (group composition bar + legend), under the title. */
    headerExtra?: React.ReactNode;
    /** Right-aligned header slot (e.g. the group total value). */
    headerRight?: React.ReactNode;
}

const DistributionRow: React.FC<DistributionRowProps> = ({ title, assets, portfolio, assetSettings, showCashToggle, riskMetrics, targetSlices, headerExtra, headerRight }) => {
    // Colors (consistent palette)
    const COLORS = ['#3B82F6', '#10B981', '#F59E0B', '#8B5CF6', '#EC4899', '#6366F1', '#14B8A6'];
    const [includeCash, setIncludeCash] = useState(true);

    // Target Calculation (By Class). Shared resolver with the group rows, so a
    // multi-asset allocation group (_GRP_…) or a virtual bond resolves to real
    // classes instead of collapsing into "Other".
    const targetClassData = useMemo(() => {
        if (targetSlices) return targetSlices;
        if (!portfolio || !portfolio.allocations || !assetSettings) return null;
        return targetClassSlices(portfolio.allocations, assetSettings, {
            groupSources: [portfolio],
            valueByTicker: Object.fromEntries(assets.map(a => [a.ticker, a.currentValue])),
        });
    }, [targetSlices, portfolio, assetSettings, assets]);

    // 1. Group by Asset Class
    const classData = useMemo(() => {
        const grouped: Record<string, number> = {};
        assets.filter(a => a.currentValue > 0 && (includeCash || a.assetClass !== 'Cash')).forEach(asset => {
            if (asset.assetClass === 'PensionFund') {
                grouped['Stock'] = (grouped['Stock'] || 0) + asset.currentValue * 0.57;
                grouped['Bond']  = (grouped['Bond']  || 0) + asset.currentValue * 0.43;
            } else {
                const cls = asset.assetClass || 'Other';
                grouped[cls] = (grouped[cls] || 0) + asset.currentValue;
            }
        });

        return Object.entries(grouped)
            .map(([name, value]) => ({ name, value }))
            .sort((a, b) => b.value - a.value);
    }, [assets, includeCash]);

    // 2. Group by Asset SubClass
    const subClassData = useMemo(() => {
        const grouped: Record<string, number> = {};
        assets.filter(a => a.currentValue > 0 && (includeCash || a.assetClass !== 'Cash')).forEach(asset => {
            if (asset.assetSubClass === 'Balanced') {
                grouped['International'] = (grouped['International'] || 0) + asset.currentValue * 0.57;
                grouped['Long']          = (grouped['Long']          || 0) + asset.currentValue * 0.43;
            } else {
                const sub = asset.assetSubClass || 'Other';
                grouped[sub] = (grouped[sub] || 0) + asset.currentValue;
            }
        });

        return Object.entries(grouped)
            .map(([name, value]) => ({ name, value }))
            .sort((a, b) => b.value - a.value);
    }, [assets, includeCash]);

    // 3. Group by Asset Name
    const nameData = useMemo(() => {
        return assets
            .filter(a => a.currentValue > 0 && (includeCash || a.assetClass !== 'Cash'))
            .map(a => ({ name: a.label || a.ticker, value: a.currentValue }))
            .sort((a, b) => b.value - a.value);
    }, [assets, includeCash]);

    const hasValue = assets.some(a => a.currentValue > 0);
    const hasTargets = !!targetClassData && targetClassData.length > 0;
    // A scope with targets but nothing invested yet is still worth showing: it
    // renders its Target pie alone.
    if (!hasValue && !hasTargets) {
        return null;
    }

    return (
        <div style={{ marginBottom: '3rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '0.5rem', marginBottom: '1rem' }}>
                <h3 className="section-title" style={{ fontSize: '1.2rem', color: 'var(--color-primary)', margin: 0, border: 'none', padding: 0 }}>
                    {title}
                </h3>
                {headerRight}
                {showCashToggle && (
                    <button
                        onClick={() => setIncludeCash(v => !v)}
                        style={{
                            fontSize: '0.78rem',
                            padding: '0.25rem 0.65rem',
                            borderRadius: '999px',
                            border: '1px solid var(--border-color)',
                            background: includeCash ? 'var(--color-primary)' : 'transparent',
                            color: includeCash ? '#fff' : 'var(--text-muted)',
                            cursor: 'pointer',
                            transition: 'all 0.15s',
                            whiteSpace: 'nowrap',
                        }}
                    >
                        {includeCash ? 'Cash included' : 'Cash excluded'}
                    </button>
                )}
            </div>
            {headerExtra}
            {riskMetrics}
            <div className="charts-grid">
                {/* Target By Class (Only if portfolio exists) */}
                {hasTargets && targetClassData && (
                    <div className="chart-card">
                        <h4>Target (Class)</h4>
                        <div style={{ width: '100%', height: 250 }}>
                            <ResponsiveContainer>
                                <PieChart>
                                    <Pie
                                        data={targetClassData}
                                        cx="50%"
                                        cy="50%"
                                        labelLine={false}
                                        label={renderCustomizedLabel}
                                        outerRadius={80}
                                        fill="#8884d8"
                                        dataKey="value"
                                    >
                                        {targetClassData.map((_, index) => (
                                            <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                                        ))}
                                    </Pie>
                                    <Tooltip content={<CustomTooltip />} />
                                    <Legend wrapperStyle={{ fontSize: '12px' }} />
                                </PieChart>
                            </ResponsiveContainer>
                        </div>
                    </div>
                )}

                {/* By Class */}
                {classData.length > 0 && (
                <div className="chart-card">
                    <h4>By Class</h4>
                    <div style={{ width: '100%', height: 250 }}>
                        <ResponsiveContainer>
                            <PieChart>
                                <Pie
                                    data={classData}
                                    cx="50%"
                                    cy="50%"
                                    labelLine={false}
                                    label={renderCustomizedLabel}
                                    outerRadius={80}
                                    fill="#8884d8"
                                    dataKey="value"
                                >
                                    {classData.map((_, index) => (
                                        <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                                    ))}
                                </Pie>
                                <Tooltip content={<CustomTooltip />} />
                                <Legend wrapperStyle={{ fontSize: '12px' }} />
                            </PieChart>
                        </ResponsiveContainer>
                    </div>
                </div>
                )}

                {/* By Subclass */}
                {subClassData.length > 0 && (
                <div className="chart-card">
                    <h4>By Subclass</h4>
                    <div style={{ width: '100%', height: 250 }}>
                        <ResponsiveContainer>
                            <PieChart>
                                <Pie
                                    data={subClassData}
                                    cx="50%"
                                    cy="50%"
                                    labelLine={false}
                                    label={renderCustomizedLabel}
                                    outerRadius={80}
                                    fill="#8884d8"
                                    dataKey="value"
                                >
                                    {subClassData.map((_, index) => (
                                        <Cell key={`cell-${index}`} fill={COLORS[(index + 2) % COLORS.length]} />
                                    ))}
                                </Pie>
                                <Tooltip content={<CustomTooltip />} />
                                <Legend wrapperStyle={{ fontSize: '12px' }} />
                            </PieChart>
                        </ResponsiveContainer>
                    </div>
                </div>
                )}

                {/* By Name */}
                {nameData.length > 0 && (
                <div className="chart-card">
                    <h4>By Asset</h4>
                    <div style={{ width: '100%', height: 250 }}>
                        <ResponsiveContainer>
                            <PieChart>
                                <Pie
                                    data={nameData}
                                    cx="50%"
                                    cy="50%"
                                    labelLine={false}
                                    label={renderCustomizedLabel}
                                    outerRadius={80}
                                    fill="#8884d8"
                                    dataKey="value"
                                >
                                    {nameData.map((_, index) => (
                                        <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                                    ))}
                                </Pie>
                                <Tooltip content={<CustomTooltip />} />
                                <Legend wrapperStyle={{ fontSize: '12px' }} />
                            </PieChart>
                        </ResponsiveContainer>
                    </div>
                </div>
                )}
            </div>
        </div>
    );
};

/**
 * Group header for a parent/child row: the child portfolios, the group total and
 * a composition bar showing how much of the group each member is worth.
 */
const GroupHeaderBar: React.FC<{ aggregate: GroupAggregate }> = ({ aggregate }) => {
    const { group, memberCalcs, totalValue, equalWeightFallback } = aggregate;

    return (
        <div style={{ marginBottom: '1rem' }}>
            {group.children.length > 0 && (
                <div className="stats-group-tags">
                    {group.children.map(c => (
                        <span key={c.id} className="stats-group-tag">{c.name}</span>
                    ))}
                </div>
            )}
            {totalValue > 0 ? (
                <>
                    <div className="stats-group-bar">
                        {memberCalcs.map((mc, i) => (
                            <div
                                key={mc.portfolio.id}
                                className="stats-group-bar-segment"
                                style={{
                                    width: `${mc.weight * 100}%`,
                                    backgroundColor: GROUP_MEMBER_COLORS[i % GROUP_MEMBER_COLORS.length],
                                    minWidth: mc.weight > 0 ? '4px' : '0',
                                }}
                                title={`${mc.portfolio.name}: ${fmtEur(mc.totalValue)} (${(mc.weight * 100).toFixed(1)}%)`}
                            />
                        ))}
                    </div>
                    <div className="stats-group-legend">
                        {memberCalcs.map((mc, i) => (
                            <span key={mc.portfolio.id} className="stats-group-legend-item">
                                <span
                                    className="stats-group-legend-dot"
                                    style={{ backgroundColor: GROUP_MEMBER_COLORS[i % GROUP_MEMBER_COLORS.length] }}
                                />
                                {mc.portfolio.id === group.parent.id ? <strong>{mc.portfolio.name}</strong> : mc.portfolio.name}
                                {' '}
                                <span className="stats-group-legend-pct">
                                    {(mc.weight * 100).toFixed(1)}% · {fmtEur(mc.totalValue)}
                                </span>
                            </span>
                        ))}
                    </div>
                </>
            ) : (
                <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: '0.82rem' }}>
                    No holdings yet — targets only
                    {equalWeightFallback && ' (blended with equal member weights)'}
                </p>
            )}
            <p style={{ margin: '0.4rem 0 0', color: 'var(--text-muted)', fontSize: '0.78rem' }}>
                Parent + {group.children.length} sub-portfolio{group.children.length === 1 ? '' : 's'} — also listed individually below
            </p>
        </div>
    );
};

/**
 * The goal pyramid, drawn as a single proportional bar. Exported so the Fund
 * Relocation what-if can render the very same bar for the before and after
 * states instead of growing a second look-alike chart.
 */
/**
 * A goal level whose value is partly on loan renders as a hard-stopped
 * gradient: its own colour up to `nativeValue`, then one tint per lending goal.
 * A level with nothing inherited returns undefined and keeps its flat fill.
 */
const goalSegmentGradient = (goal: GoalSegment): string | undefined => {
    if (goal.inherited.length === 0 || goal.value <= 0) return undefined;
    const stops: string[] = [];
    let cursor = (Math.max(0, goal.nativeValue) / goal.value) * 100;
    stops.push(`${goal.color} 0%`, `${goal.color} ${cursor}%`);
    goal.inherited.forEach((h, i) => {
        const end = i === goal.inherited.length - 1
            ? 100
            : cursor + (h.value / goal.value) * 100;
        stops.push(`${h.color} ${cursor}%`, `${h.color} ${end}%`);
        cursor = end;
    });
    return `linear-gradient(90deg, ${stops.join(', ')})`;
};

/** Native/borrowed split as a hover title, for the segments too narrow to label. */
const goalSegmentTitle = (goal: GoalSegment): string | undefined => {
    if (goal.inherited.length === 0) return undefined;
    const eur = (v: number) => `€${Math.round(v).toLocaleString('en-IE')}`;
    return [
        `${goal.name}: ${eur(goal.value)}`,
        `  attached to this bucket: ${eur(goal.nativeValue)}`,
        ...goal.inherited.map(h => `  merged from ${h.fromGoalTitle}: ${eur(h.value)}`),
    ].join('\n');
};

export const GoalDistributionChart: React.FC<{ data: GoalSegment[]; total: number; title?: string }> = ({ data, total, title = 'Bucket Distribution' }) => {
    const [hoveredId, setHoveredId] = useState<string | null>(null);
    const hoveredGoal = data.find(g => g.id === hoveredId);
    const visible = data.filter(g => g.value > 0);

    return (
        <div style={{ marginBottom: '3rem' }}>
            <h3 className="section-title" style={{
                fontSize: '1.2rem',
                color: 'var(--color-primary)',
                borderBottom: '1px solid var(--border-color)',
                paddingBottom: '0.5rem',
                marginBottom: '1rem'
            }}>
                {title}
            </h3>
            <div className="chart-card" style={{ padding: '1.5rem' }}>
                {/* Bar */}
                <div style={{ display: 'flex', borderRadius: 'var(--radius-md)', overflow: 'hidden', height: 48, width: '100%', backgroundColor: 'var(--bg-card)' }}>
                    {visible.map((goal) => {
                        const pct = (goal.value / total) * 100;
                        return (
                            <div
                                key={goal.id}
                                onMouseEnter={() => setHoveredId(goal.id)}
                                onMouseLeave={() => setHoveredId(null)}
                                title={goalSegmentTitle(goal)}
                                style={{
                                    width: `${pct}%`,
                                    backgroundColor: goal.color,
                                    // Value merged in from another goal keeps this level's hue in a
                                    // lighter tint, split off by a hard stop: you can see the level is
                                    // partly on loan without it reading as a different goal.
                                    backgroundImage: goalSegmentGradient(goal),
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    color: '#fff',
                                    fontSize: pct >= 8 ? '0.85rem' : '0.7rem',
                                    fontWeight: 600,
                                    cursor: 'pointer',
                                    filter: hoveredId === goal.id ? 'brightness(1.15)' : 'none',
                                    transition: 'filter 0.2s'
                                }}
                            >
                                {pct >= 8 ? `${goal.name} ${pct.toFixed(1)}%` : pct >= 4 ? `${pct.toFixed(0)}%` : ''}
                            </div>
                        );
                    })}
                </div>

                {/* Tooltip panel */}
                {hoveredGoal && (() => {
                    const pct = (hoveredGoal.value / total) * 100;
                    return (
                        <div style={{
                            marginTop: '0.75rem',
                            padding: '0.75rem 1rem',
                            backgroundColor: 'var(--bg-surface)',
                            border: `1px solid ${hoveredGoal.color}`,
                            borderRadius: 'var(--radius-md)',
                            fontSize: '0.85rem'
                        }}>
                            <div style={{ fontWeight: 700, marginBottom: '0.4rem', fontSize: '0.95rem', color: hoveredGoal.color }}>
                                {hoveredGoal.name} — {pct.toFixed(1)}%
                            </div>
                            <div style={{ fontWeight: 600, marginBottom: '0.4rem', color: 'var(--text-primary)' }}>
                                Total: €{hoveredGoal.value.toLocaleString('en-IE', { maximumFractionDigits: 0 })}
                            </div>
                            {hoveredGoal.inherited.length > 0 && (
                                <div style={{ marginBottom: '0.5rem', paddingBottom: '0.4rem', borderBottom: '1px solid var(--border-color)' }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', color: 'var(--text-secondary)' }}>
                                        <span>
                                            <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, backgroundColor: hoveredGoal.color, marginRight: 6 }} />
                                            Attached to this bucket
                                        </span>
                                        <span>€{hoveredGoal.nativeValue.toLocaleString('en-IE', { maximumFractionDigits: 0 })}</span>
                                    </div>
                                    {hoveredGoal.inherited.map(h => (
                                        <div key={h.fromGoalId} style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', color: 'var(--text-secondary)' }}>
                                            <span>
                                                <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, backgroundColor: h.color, marginRight: 6 }} />
                                                Merged from {h.fromGoalTitle}
                                                {h.portfolioNames.length > 0 && (
                                                    <span style={{ color: 'var(--text-muted)' }}> ({h.portfolioNames.join(', ')})</span>
                                                )}
                                            </span>
                                            <span>€{h.value.toLocaleString('en-IE', { maximumFractionDigits: 0 })}</span>
                                        </div>
                                    ))}
                                </div>
                            )}
                            {hoveredGoal.breakdown.map(b => (
                                <div key={b.label} style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', color: 'var(--text-secondary)' }}>
                                    <span>{b.label}</span>
                                    <span>€{b.value.toLocaleString('en-IE', { maximumFractionDigits: 0 })}</span>
                                </div>
                            ))}
                        </div>
                    );
                })()}

                {/* Legend */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem', marginTop: '0.75rem' }}>
                    {visible.map(goal => (
                        <div key={goal.id} style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.85rem' }}>
                            <span style={{ width: 12, height: 12, borderRadius: '50%', backgroundColor: goal.color, display: 'inline-block' }} />
                            <span style={{ color: 'var(--text-primary)' }}>{goal.name}</span>
                            <span style={{ color: 'var(--text-muted)' }}>€{goal.value.toLocaleString('en-IE', { maximumFractionDigits: 0 })}</span>
                        </div>
                    ))}
                </div>

                {/* Why some levels are two-tone. Only shown when one actually is. */}
                {visible.some(g => g.inherited.length > 0) && (
                    <div style={{ marginTop: '0.6rem', fontSize: '0.78rem', color: 'var(--text-muted)', lineHeight: 1.5 }}>
                        <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, backgroundColor: tintForInherited('#9CA3AF'), marginRight: 6, verticalAlign: 'middle' }} />
                        The lighter part of a level is a sleeve whose own bucket is a different one,
                        counted here because its parent/child group is one portfolio — a rolling bond
                        ETF inside a growth core, say: Security by intent, shaded toward Growth because
                        it never matures. Hover a level for the split; totals are unchanged.
                    </div>
                )}
            </div>
        </div>
    );
};

const PORTFOLIO_COLORS = ['#3B82F6', '#10B981', '#F59E0B', '#8B5CF6', '#EC4899', '#6366F1', '#14B8A6'];
const UNASSIGNED_COLOR = '#6B7280';

type StatsTab = 'global' | 'portfolio' | 'broker';

const AllocationCharts: React.FC = () => {
    // Scoped: respects the family/illiquid asset-scope toggles
    const {
        scopedTransactions, scopedBrokers, scopedAssets, scopedSummary, portfolios: allPortfolios,
        // Virtual bonds included, as in scopedAssets.
        effectiveAssetSettings: assetSettings, marketData, goals, priceHistory,
        brokerCashHistory, ynabAccountMappings,
    } = usePortfolio();

    // On top of that, the portfolio chips. Everything below reads the narrowed
    // transactions/brokers/portfolios, so every tab follows the selection.
    const [excludedPortfolioIds, setExcludedPortfolioIds] = useLocalStorage<string[]>('portfolio_stats_excluded_portfolios', []);

    const portfolioScope = useMemo(
        () => applyPortfolioScope(
            { portfolios: allPortfolios, transactions: scopedTransactions, brokers: scopedBrokers },
            excludedPortfolioIds
        ),
        [allPortfolios, scopedTransactions, scopedBrokers, excludedPortfolioIds]
    );
    const { portfolios, transactions, brokers } = portfolioScope;

    const scopeChips = useMemo((): PortfolioScopeChip[] => [
        ...portfoliosInTreeOrder(allPortfolios).map(({ portfolio, isChild }, i) => ({
            id: portfolio.id,
            name: portfolio.name,
            color: PORTFOLIO_COLORS[i % PORTFOLIO_COLORS.length],
            isChild,
        })),
        {
            id: UNASSIGNED_PORTFOLIO_ID,
            name: 'Unassigned',
            color: UNASSIGNED_COLOR,
            title: 'Broker cash not earmarked to any portfolio, and transactions with no portfolio',
        },
    ], [allPortfolios]);

    // Fixed per portfolio, so toggling a chip never repaints the others.
    const portfolioColor = useMemo(
        () => Object.fromEntries(scopeChips.map(c => [c.id, c.color])) as Record<string, string>,
        [scopeChips]
    );

    const activeChips = scopeChips.filter(c => !excludedPortfolioIds.includes(c.id));
    const isPortfolioFiltered = activeChips.length < scopeChips.length;
    const scopeKey = activeChips.map(c => c.id).join('|');

    const [activeTab, setActiveTab] = useState<StatsTab>('global');
    // Overview "Value by Portfolio" pie: one slice per portfolio, or one per
    // parent/child group. View-only, so it isn't persisted.
    const [portfolioPieMode, setPortfolioPieMode] = useState<'single' | 'grouped'>('single');

    // Risk metrics window + risk-free rate are shared with the Performance view
    // (same localStorage keys), so both readouts reconcile on the same range.
    const [riskRange, setRiskRange] = useState<RiskRangeKey>('MAX');
    const [riskFreeRate] = useLocalStorage<number>('portfolio_risk_free_rate', 0);
    const { rates: ecbRates } = useEcbDepositRates();

    // Invested value and external flows since the start: what the Home cards,
    // the history chart and the risk metrics are all measured on.
    const [now] = useState(() => new Date());
    const { base, flows, xirr } = useMemo(() => {
        const base = getPortfolioValueSeries(transactions, priceHistory);
        const flows = getCashFlowsByDate(transactions);
        return { base, flows, xirr: computeXIRR(base, flows) };
    }, [transactions, priceHistory]);

    const liquidity = useMemo(() => brokers.reduce((sum, b) => sum + (b.currentLiquidity || 0), 0), [brokers]);
    // With only some portfolios in, a broker counts just the cash earmarked to
    // them, and that split has no past: today's figure is carried back.
    const cash = useMemo(
        () => brokerCashOf(brokers, brokerCashHistory, ynabAccountMappings)
            .map(c => isPortfolioFiltered ? { brokerId: c.brokerId, current: c.current } : c),
        [isPortfolioFiltered, brokers, brokerCashHistory, ynabAccountMappings]
    );
    const hasCash = cash.some(c => c.current !== 0 || !!c.movements?.length);
    const [historyWithCash, setHistoryWithCash] = useState(true);

    // Same window for the chart and for the risk metrics under it (annualized
    // return, volatility, Sharpe, max drawdown). Returns are measured without
    // the cash overlay, as in Performance. Stats are null when there isn't
    // enough history yet.
    const { historySeries, historyTwr, netWorthRiskMetrics } = useMemo(() => {
        const from = riskRangeFrom(riskRange);
        const series = getPortfolioValueSeries(transactions, priceHistory, { from });
        return {
            historySeries: historyWithCash && hasCash
                ? getNetWorthSeries(transactions, priceHistory, { from, cash })
                : series,
            historyTwr: computeTWR(series, flows),
            netWorthRiskMetrics: computeReturnStats(series, flows, { riskFreePct: riskFreeRate, riskFreeSeries: ecbRates }),
        };
    }, [transactions, priceHistory, riskRange, riskFreeRate, ecbRates, flows, cash, hasCash, historyWithCash]);

    // Held or once held, but valued at the last transaction price for lack of history.
    const missingHistoryCount = useMemo(() => new Set(
        transactions.map(t => t.ticker.toUpperCase()).filter(t => !t.startsWith('_') && !priceHistory[t])
    ).size, [transactions, priceHistory]);

    // 1. Total / All (including virtual cash assets from all portfolios)
    const { assets: baseAssets, summary } = useMemo(
        () => transactions === scopedTransactions
            ? { assets: scopedAssets, summary: scopedSummary }
            : calculateAssets(transactions, assetSettings, marketData),
        [transactions, scopedTransactions, scopedAssets, scopedSummary, assetSettings, marketData]
    );

    const totalAssets = useMemo(() => {
        // Collect cash assets from all portfolios, avoiding duplicates per broker
        const seenBrokerPortfolio = new Set<string>();
        const allCashAssets: Asset[] = [];
        portfolios.forEach(p => {
            const cashForPortfolio = injectCashAssets([], brokers, p.id);
            cashForPortfolio.forEach(ca => {
                const key = `${ca.ticker}_${p.id}`;
                if (!seenBrokerPortfolio.has(key)) {
                    seenBrokerPortfolio.add(key);
                    allCashAssets.push(ca);
                }
            });
        });
        return [...baseAssets, ...allCashAssets];
    }, [baseAssets, brokers, portfolios]);

    // 2. Portfolio Contribution
    const portfolioContributionData = useMemo(() => {
        return portfolios.map(p => {
            const pTxs = transactions.filter(t => t.portfolioId === p.id); // Filter by ID
            const { summary } = calculateAssets(pTxs, assetSettings, marketData);
            return { id: p.id, name: p.name, value: summary.totalValue };
        })
            .filter(d => d.value > 0)
            .sort((a, b) => b.value - a.value);
    }, [portfolios, transactions, assetSettings, marketData]);

    // 3. Broker Contribution
    const brokerContributionData = useMemo(() => {
        const brokerMap: Record<string, number> = {};

        // Algo: Tally up quantity per ticker PER BROKER.
        const items: Record<string, Record<string, number>> = {}; // brokerKey -> ticker -> qty

        transactions.forEach(tx => {
            // Priority: brokerId -> 'Unassigned'
            const key = tx.brokerId || 'Unassigned';
            const multiplier = tx.direction === 'Sell' ? -1 : 1;

            if (!items[key]) items[key] = {};
            items[key][tx.ticker] = (items[key][tx.ticker] || 0) + (tx.amount * multiplier);
        });

        // 2. Calculate value
        Object.entries(items).forEach(([key, tickers]) => {
            let brokerTotal = 0;

            // Resolve Display Name
            let displayName = 'Unassigned';
            const brokerEntity = brokers.find(b => b.id === key);
            if (brokerEntity) {
                displayName = brokerEntity.name;
            } else {
                displayName = key === 'Unassigned' ? 'Unassigned' : key;
            }

            Object.entries(tickers).forEach(([ticker, qty]) => {
                if (qty <= 0) return;

                const priceData = marketData[ticker];
                let price = priceData?.price || 0;

                if (!price) {
                    const asset = totalAssets.find(a => a.ticker === ticker);
                    price = asset?.currentPrice || 0;
                }

                brokerTotal += qty * price;
            });

            if (brokerTotal > 0) {
                // Aggregate by Display Name
                brokerMap[displayName] = (brokerMap[displayName] || 0) + brokerTotal;
            }
        });

        return Object.entries(brokerMap)
            .map(([name, value]) => ({ name, value }))
            .sort((a, b) => b.value - a.value);

    }, [transactions, marketData, totalAssets, brokers]);

    // 4. Invested vs Liquidity Data
    const investedVsLiquidityData = useMemo(() => {
        const investedAmount = totalAssets
            .filter(a => !a.ticker.startsWith(CASH_TICKER_PREFIX))
            .reduce((sum, a) => sum + a.currentValue, 0);
        const liquidityAmount = brokers.reduce((sum, b) => sum + (b.currentLiquidity || 0), 0);

        return [
            { name: 'Invested', value: investedAmount },
            { name: 'Liquidity', value: liquidityAmount }
        ].filter(d => d.value > 0);
    }, [totalAssets, brokers]);

    // 5. Goal Distribution
    const goalDistributionData = useMemo(() => {
        const PENSION_STOCK_RATIO = 0.57;
        const goalMap: Record<string, { value: number; breakdown: Record<string, number> }> = {
            'Growth': { value: 0, breakdown: {} },
            'Protection': { value: 0, breakdown: {} },
            'Security': { value: 0, breakdown: {} }
        };

        // 1. Non-cash assets only (cash counted separately via currentLiquidity to avoid double-counting)
        totalAssets.forEach(asset => {
            if (asset.currentValue <= 0 || isCashTicker(asset.ticker) || asset.assetClass === 'Cash') return;

            if (asset.assetClass === 'PensionFund') {
                // Balanced pension fund: 57% Growth (equity) + 43% Security (bonds)
                const growthPart   = asset.currentValue * PENSION_STOCK_RATIO;
                const securityPart = asset.currentValue * (1 - PENSION_STOCK_RATIO);
                goalMap['Growth'].value   += growthPart;
                goalMap['Security'].value += securityPart;
                goalMap['Growth'].breakdown['PensionFund (equity)']  = (goalMap['Growth'].breakdown['PensionFund (equity)']  || 0) + growthPart;
                goalMap['Security'].breakdown['PensionFund (bonds)'] = (goalMap['Security'].breakdown['PensionFund (bonds)'] || 0) + securityPart;
            } else {
                const goal  = getAssetGoal(asset.assetClass, asset.assetSubClass);
                const label = `${asset.assetClass}${asset.assetSubClass ? ` (${asset.assetSubClass})` : ''}`;
                goalMap[goal].value += asset.currentValue;
                goalMap[goal].breakdown[label] = (goalMap[goal].breakdown[label] || 0) + asset.currentValue;
            }
        });

        // 2. Broker liquidity -> Protection (single source of truth, no double-counting)
        const totalLiquidity = brokers.reduce((sum, b) => sum + (b.currentLiquidity || 0), 0);
        if (totalLiquidity > 0) {
            goalMap['Protection'].value += totalLiquidity;
            goalMap['Protection'].breakdown['Liquidity'] = (goalMap['Protection'].breakdown['Liquidity'] || 0) + totalLiquidity;
        }

        // Colors for Goals
        const goalColors: Record<string, string> = {
            'Growth': '#3B82F6',      // Blue
            'Protection': '#10B981',  // Green
            'Security': '#8B5CF6'     // Purple
        };

        return Object.entries(goalMap)
            .filter(([_, data]) => data.value > 0)
            .map(([name, data]) => ({
                name,
                value: data.value,
                color: goalColors[name] || '#9CA3AF',
                breakdown: Object.entries(data.breakdown)
                    .map(([label, val]) => ({ label, value: val }))
                    .sort((a, b) => b.value - a.value)
            }))
            .sort((a, b) => b.value - a.value);

    }, [totalAssets, brokers]);

    // 6. Portfolio Value Pyramid (simulation)
    const COLORS = ['#3B82F6', '#10B981', '#F59E0B', '#8B5CF6', '#EC4899', '#6366F1', '#14B8A6'];
    const LIQUIDITY_COLOR = '#6B7280';
    const [portfolioTransfers, setPortfolioTransfers] = useState<Record<string, { remove: number; add: number }>>({});
    const [liquidityPortfolioId, setLiquidityPortfolioId] = useState<string>('');
    const isSimulationActive = useMemo(
        () => Object.values(portfolioTransfers).some(({ remove, add }) => remove > 0 || add > 0),
        [portfolioTransfers]
    );

    const actualLiquidity = useMemo(() =>
        brokers.reduce((sum, b) => sum + (b.currentLiquidity || 0), 0),
        [brokers]
    );
    const roundedActualLiquidity = Math.trunc(actualLiquidity);

    const portfolioCurrentValues = useMemo(
        () => Object.fromEntries(
            portfolioContributionData.map(d => [d.id, Math.trunc(d.value)])
        ) as Record<string, number>,
        [portfolioContributionData]
    );

    const totalRemoved = useMemo(
        () => Object.values(portfolioTransfers).reduce((sum, { remove }) => sum + remove, 0),
        [portfolioTransfers]
    );

    const totalAdded = useMemo(
        () => Object.values(portfolioTransfers).reduce((sum, { add }) => sum + add, 0),
        [portfolioTransfers]
    );

    const simLiquidity = roundedActualLiquidity + totalRemoved - totalAdded;

    const simulatedPortfolioValues = useMemo(
        () => Object.fromEntries(
            portfolioContributionData.map(d => {
                const transfer = portfolioTransfers[d.id] ?? { remove: 0, add: 0 };
                return [d.id, portfolioCurrentValues[d.id] - transfer.remove + transfer.add];
            })
        ) as Record<string, number>,
        [portfolioContributionData, portfolioTransfers, portfolioCurrentValues]
    );

    const resolvedLiquidityPortfolioId = useMemo(() => {
        if (portfolioContributionData.length === 0) return '';
        const selectedExists = portfolioContributionData.some(d => d.id === liquidityPortfolioId);
        return selectedExists ? liquidityPortfolioId : portfolioContributionData[0].id;
    }, [portfolioContributionData, liquidityPortfolioId]);

    const liquidityPortfolioName = useMemo(
        () => portfolioContributionData.find(d => d.id === resolvedLiquidityPortfolioId)?.name ?? '',
        [portfolioContributionData, resolvedLiquidityPortfolioId]
    );

    const updatePortfolioTransfer = (portfolioId: string, field: 'remove' | 'add', rawValue: number) => {
        const sanitizedValue = Math.max(0, Math.trunc(Number.isFinite(rawValue) ? rawValue : 0));

        setPortfolioTransfers(prev => {
            const current = prev[portfolioId] ?? { remove: 0, add: 0 };
            const currentValue = portfolioCurrentValues[portfolioId] ?? 0;
            const prevTotalRemoved = Object.values(prev).reduce((sum, { remove }) => sum + remove, 0);
            const prevTotalAdded = Object.values(prev).reduce((sum, { add }) => sum + add, 0);

            let nextRemove = current.remove;
            let nextAdd = current.add;

            if (field === 'remove') {
                const otherRemoved = prevTotalRemoved - current.remove;
                const minimumRemoveNeeded = Math.max(0, prevTotalAdded - roundedActualLiquidity - otherRemoved);
                nextRemove = Math.max(minimumRemoveNeeded, Math.min(sanitizedValue, currentValue));
            } else {
                const availableForThisRow = Math.max(0, roundedActualLiquidity + prevTotalRemoved - (prevTotalAdded - current.add));
                nextAdd = Math.min(sanitizedValue, availableForThisRow);
            }

            const nextEntry = { remove: nextRemove, add: nextAdd };
            if (nextEntry.remove === 0 && nextEntry.add === 0) {
                const { [portfolioId]: _, ...rest } = prev;
                return rest;
            }

            return {
                ...prev,
                [portfolioId]: nextEntry
            };
        });
    };

    // Build pyramid data: portfolios + liquidity merged into the selected portfolio layer
    const { portfolioPyramidData, baseComposition } = useMemo(() => {
        const layers = portfolioContributionData.map((d, index) => ({
            id: d.id,
            name: d.name,
            value: simulatedPortfolioValues[d.id] ?? portfolioCurrentValues[d.id],
            color: COLORS[index % COLORS.length],
        })).filter(d => d.value > 0);

        if (layers.length === 0) return { portfolioPyramidData: [], baseComposition: undefined };

        const liqValue = simLiquidity;
        let composition: { label: string; value: number; color: string }[] | undefined;

        if (liqValue > 0) {
            let ownerIdx = layers.findIndex(layer => layer.id === resolvedLiquidityPortfolioId);

            if (ownerIdx === -1) {
                const ownerMeta = portfolioContributionData.find((portfolio, index) => {
                    if (portfolio.id !== resolvedLiquidityPortfolioId) return false;
                    layers.push({
                        id: portfolio.id,
                        name: portfolio.name,
                        value: 0,
                        color: COLORS[index % COLORS.length],
                    });
                    return true;
                });

                if (ownerMeta) {
                    ownerIdx = layers.findIndex(layer => layer.id === resolvedLiquidityPortfolioId);
                }
            }

            const ownerLayer = ownerIdx >= 0 ? layers[ownerIdx] : undefined;

            if (ownerLayer) {
                composition = [
                    { label: ownerLayer.name, value: ownerLayer.value, color: ownerLayer.color },
                    { label: 'Liquidity', value: liqValue, color: LIQUIDITY_COLOR }
                ];
                layers[ownerIdx] = {
                    ...ownerLayer,
                    name: `${ownerLayer.name} + Liquidity`,
                    value: ownerLayer.value + liqValue,
                };
            }
        }

        return {
            portfolioPyramidData: layers,
            baseComposition: composition
        };
    }, [portfolioContributionData, simulatedPortfolioValues, portfolioCurrentValues, simLiquidity, resolvedLiquidityPortfolioId]);

    const simulatedTotal = useMemo(() =>
        portfolioPyramidData.reduce((sum, d) => sum + d.value, 0),
        [portfolioPyramidData]
    );

    // Parent/child portfolio groups. Aggregated with the same conventions as the
    // Allocations view (union holdings, per-broker cash merged once, targets
    // blended by member value) so the two screens reconcile.
    const { groups, standalones } = useMemo(() => buildPortfolioTree(portfolios), [portfolios]);

    const groupAggregates = useMemo(() => groups.map(group => {
        const aggregate = aggregateGroup(group, transactions, assetSettings, marketData, brokers);
        return {
            aggregate,
            // Memoized so ScopeRiskMetrics' own memo isn't invalidated every render.
            memberIds: aggregate.memberCalcs.map(mc => mc.portfolio.id),
            targetSlices: targetClassSlices(aggregate.weightedTargets, assetSettings, {
                groupSources: group.members,
                valueByTicker: Object.fromEntries(aggregate.assets.map(a => [a.ticker, a.currentValue])),
            }),
        };
    }), [groups, transactions, assetSettings, marketData, brokers]);

    // Grouped variant of the Overview pie. Derived from portfolioContributionData
    // rather than recomputed, so both modes add up to exactly the same total —
    // and so this pie keeps excluding allocated broker cash, which the neighbouring
    // "Invested vs Liquidity" pie already accounts for. (The By Portfolio tab uses
    // the cash-inclusive convention instead: there it measures a member's real
    // weight inside its group.)
    const portfolioGroupContributionData = useMemo(() => {
        const byId = new Map(portfolioContributionData.map(d => [d.id, d]));
        return [
            ...groups.map(g => ({
                id: g.parent.id,
                name: g.parent.name,
                value: g.members.reduce((sum, m) => sum + (byId.get(m.id)?.value ?? 0), 0),
            })),
            ...standalones.flatMap(p => byId.get(p.id) ?? []),
        ]
            .filter(d => d.value > 0)
            .sort((a, b) => b.value - a.value);
    }, [groups, standalones, portfolioContributionData]);

    // Helper to get assets for a portfolio (including virtual cash assets)
    const getPortfolioAssets = (pid: string) => {
        const filteredTxs = transactions.filter(t => t.portfolioId === pid);
        const result = calculateAssets(filteredTxs, assetSettings, marketData);
        return injectCashAssets(result.assets, brokers, pid);
    };

    // Helper to get assets for a broker (including its current liquidity as cash)
    const getBrokerAssets = (brokerId: string): Asset[] => {
        const filteredTxs = transactions.filter(t => t.brokerId === brokerId);
        const { assets } = calculateAssets(filteredTxs, assetSettings, marketData);
        const broker = brokers.find(b => b.id === brokerId);
        const liq = broker?.currentLiquidity ?? 0;
        if (liq > 0) {
            assets.push({
                ticker: getCashTicker(brokerId),
                label: 'Cash',
                assetClass: 'Cash',
                assetSubClass: '',
                quantity: 1,
                averagePrice: liq,
                currentPrice: liq,
                currentValue: liq,
                gain: 0,
                gainPercentage: 0,
            });
        }
        return assets;
    };

    const goalChartData = useMemo(
        () => buildGoalDistribution({ goals, portfolios, transactions, brokers, assetSettings, marketData }),
        [goals, portfolios, transactions, brokers, assetSettings, marketData]
    );

    const goalChartTotal = useMemo(() => goalDistributionTotal(goalChartData), [goalChartData]);

    const hasBrokerData = brokers.some(b => {
        const bAssets = getBrokerAssets(b.id);
        return bAssets.some(a => a.currentValue > 0);
    });

    const isEmpty = totalAssets.every(a => a.currentValue === 0) && investedVsLiquidityData.length === 0;
    if (isEmpty && !isPortfolioFiltered) return null;

    const countedValue = baseAssets.reduce((s, a) => s + a.currentValue, 0) + liquidity;
    const unfilteredValue = scopedAssets.reduce((s, a) => s + a.currentValue, 0)
        + scopedBrokers.reduce((s, b) => s + (b.currentLiquidity || 0), 0);

    const tabs: { key: StatsTab; label: string; show: boolean }[] = [
        { key: 'global', label: 'Overview', show: true },
        { key: 'portfolio', label: 'By Portfolio', show: portfolios.length > 0 },
        { key: 'broker', label: 'By Broker', show: brokers.length > 0 && hasBrokerData },
    ];

    // The open tab can go away with the selection (no broker left with value).
    const shownTab = tabs.some(t => t.show && t.key === activeTab) ? activeTab : 'global';

    return (
        <div className="charts-section">
            <h2 className="section-title" style={{ fontSize: '1.5rem', marginBottom: '1rem' }}>Portfolio Distribution</h2>

            {allPortfolios.length > 0 && (
                <PortfolioScopeChips
                    chips={scopeChips}
                    excludedIds={excludedPortfolioIds}
                    onChange={setExcludedPortfolioIds}
                    countedValue={countedValue}
                    totalValue={unfilteredValue}
                />
            )}

            {/* Tab Bar */}
            <div className="stats-tab-bar">
                {tabs.filter(t => t.show).map(t => (
                    <button
                        key={t.key}
                        className={`stats-tab${shownTab === t.key ? ' active' : ''}`}
                        onClick={() => setActiveTab(t.key)}
                    >
                        {t.label}
                    </button>
                ))}
            </div>

            {isEmpty && (
                <p style={{ color: 'var(--text-muted)', textAlign: 'center', padding: '2rem 1rem' }}>
                    {activeChips.length === 0
                        ? 'No portfolio selected — turn on at least one chip above to see its statistics.'
                        : 'The selected portfolios hold nothing yet.'}
                </p>
            )}

            {/* Overview Tab */}
            {!isEmpty && shownTab === 'global' && (
                <>
                    <div className="stats-home-cards">
                        <WealthHero
                            label={isPortfolioFiltered ? 'Selected portfolios' : 'Net worth'}
                            transactions={transactions}
                            priceHistory={priceHistory}
                            summary={summary}
                            liquidity={liquidity}
                            cash={cash}
                            xirr={xirr}
                            now={now}
                            cashSub={`${countedValue > 0 ? ((liquidity / countedValue) * 100).toFixed(0) : 0}% of the total`}
                        />

                        <section className="home-card">
                            <div className="home-card-head stats-history-head">
                                <h3>Value history</h3>
                                <div className="home-actotals-tools">
                                    {hasCash && (
                                        <label className="home-actotals-toggle" title="Cash of the brokers linked to an on-budget YNAB account, with its real past balance; without YNAB, today's cash carried back">
                                            <input type="checkbox" checked={historyWithCash} onChange={e => setHistoryWithCash(e.target.checked)} />
                                            Include cash
                                        </label>
                                    )}
                                    <RiskRangeButtons value={riskRange} onChange={setRiskRange} />
                                </div>
                            </div>
                            {historySeries.length > 1 ? (
                                <>
                                    <span className="home-muted">
                                        {isPortfolioFiltered ? 'Selected portfolios' : 'Net worth'}, {RISK_RANGE_LABEL[riskRange]}
                                        {Number.isFinite(historyTwr) && (
                                            <span className={historyTwr >= 0 ? 'home-ptotals-up' : 'home-ptotals-down'}>
                                                {' · '}{historyTwr >= 0 ? '+' : '−'}{Math.abs(historyTwr).toFixed(1)}% time-weighted
                                            </span>
                                        )}
                                    </span>
                                    <ValueHistoryChart name={isPortfolioFiltered ? 'Selected portfolios' : 'Net worth'} series={historySeries} height={320} />
                                </>
                            ) : (
                                <div className="home-empty">Not enough price history in this range — update it from Performance.</div>
                            )}
                            {historySeries.length > 1 && missingHistoryCount > 0 && (
                                <span className="home-footnote">
                                    {missingHistoryCount} asset{missingHistoryCount > 1 ? 's have' : ' has'} no price history: valued at the last transaction price.
                                </span>
                            )}
                            {netWorthRiskMetrics && (
                                <RiskMetricsRow
                                    stats={netWorthRiskMetrics}
                                    title={`Risk — ${RISK_RANGE_LABEL[riskRange]}`}
                                    riskFreePct={riskFreeRate}
                                />
                            )}
                        </section>

                        <PerformanceCard base={base} flows={flows} now={now} />
                        <PortfolioTotalsCard scope={portfolioScope} />
                        <AssetClassTotalsCard assets={baseAssets} liquidity={liquidity} />
                    </div>

                    <MacroStats assets={baseAssets} brokers={brokers} scopeKey={scopeKey} />
                    <div style={{ margin: '3rem 0', borderTop: '1px solid var(--border-color)' }} />

                    {goalChartData.length > 0 && goalChartTotal > 0 && (
                        <GoalDistributionChart data={goalChartData} total={goalChartTotal} />
                    )}
                    <div style={{ margin: '3rem 0', borderTop: '1px solid var(--border-color)' }} />

                    {(portfolioContributionData.length > 0 || brokerContributionData.length > 0) && (
                        <div style={{ marginBottom: '3rem' }}>
                            <h3 className="section-title" style={{
                                fontSize: '1.2rem',
                                color: 'var(--color-primary)',
                                borderBottom: '1px solid var(--border-color)',
                                paddingBottom: '0.5rem',
                                marginBottom: '1rem'
                            }}>
                                Invested Capital Distribution
                            </h3>
                            <div className="charts-grid">
                                {/* Invested vs Liquidity */}
                                <div className="chart-card">
                                    <h4>Invested vs Liquidity</h4>
                                    <div style={{ width: '100%', height: 250 }}>
                                        <ResponsiveContainer>
                                            <PieChart>
                                                <Pie
                                                    data={investedVsLiquidityData}
                                                    cx="50%"
                                                    cy="50%"
                                                    labelLine={false}
                                                    label={renderCustomizedLabel}
                                                    outerRadius={80}
                                                    fill="#8884d8"
                                                    dataKey="value"
                                                >
                                                    {investedVsLiquidityData.map((entry, index) => (
                                                        <Cell key={`cell-${index}`} fill={entry.name === 'Invested' ? '#3B82F6' : '#10B981'} />
                                                    ))}
                                                </Pie>
                                                <Tooltip content={<CustomTooltip />} />
                                                <Legend wrapperStyle={{ fontSize: '12px' }} />
                                            </PieChart>
                                        </ResponsiveContainer>
                                    </div>
                                </div>

                                {/* By Portfolio */}
                                {portfolioContributionData.length > 0 && (() => {
                                    const grouped = portfolioPieMode === 'grouped';
                                    const pieData = grouped ? portfolioGroupContributionData : portfolioContributionData;
                                    return (
                                    <div className="chart-card">
                                        <div style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
                                            <h4 style={{ alignSelf: 'auto' }}>Value by {grouped ? 'Group' : 'Portfolio'}</h4>
                                            {/* Only meaningful when a parent/child group exists */}
                                            {groups.length > 0 && (
                                                <button
                                                    onClick={() => setPortfolioPieMode(m => (m === 'grouped' ? 'single' : 'grouped'))}
                                                    style={{
                                                        fontSize: '0.72rem',
                                                        padding: '0.2rem 0.6rem',
                                                        borderRadius: '999px',
                                                        border: '1px solid var(--border-color)',
                                                        background: grouped ? 'var(--color-primary)' : 'transparent',
                                                        color: grouped ? '#fff' : 'var(--text-muted)',
                                                        cursor: 'pointer',
                                                        transition: 'all 0.15s',
                                                        whiteSpace: 'nowrap',
                                                    }}
                                                    title="Aggregate child portfolios into their parent"
                                                >
                                                    {grouped ? '⬡ Grouped' : '☰ Single'}
                                                </button>
                                            )}
                                        </div>
                                        <div style={{ width: '100%', height: 250 }}>
                                            <ResponsiveContainer>
                                                <PieChart>
                                                    <Pie
                                                        data={pieData}
                                                        cx="50%"
                                                        cy="50%"
                                                        labelLine={false}
                                                        label={renderCustomizedLabel}
                                                        outerRadius={80}
                                                        fill="#8884d8"
                                                        dataKey="value"
                                                    >
                                                        {pieData.map(d => (
                                                            <Cell key={d.id} fill={portfolioColor[d.id]} />
                                                        ))}
                                                    </Pie>
                                                    <Tooltip content={<CustomTooltip />} />
                                                    <Legend wrapperStyle={{ fontSize: '12px' }} />
                                                </PieChart>
                                            </ResponsiveContainer>
                                        </div>
                                    </div>
                                    );
                                })()}

                                {/* By Broker */}
                                {brokerContributionData.length > 0 && (
                                    <div className="chart-card">
                                        <h4>Value by Broker</h4>
                                        <div style={{ width: '100%', height: 250 }}>
                                            <ResponsiveContainer>
                                                <PieChart>
                                                    <Pie
                                                        data={brokerContributionData}
                                                        cx="50%"
                                                        cy="50%"
                                                        labelLine={false}
                                                        label={renderCustomizedLabel}
                                                        outerRadius={80}
                                                        fill="#8884d8"
                                                        dataKey="value"
                                                    >
                                                        {brokerContributionData.map((_, index) => (
                                                            <Cell key={`cell-${index}`} fill={['#EC4899', '#8B5CF6', '#F59E0B', '#10B981', '#3B82F6', '#6366F1', '#14B8A6'][(index + 3) % 7]} />
                                                        ))}
                                                    </Pie>
                                                    <Tooltip content={<CustomTooltip />} />
                                                    <Legend wrapperStyle={{ fontSize: '12px' }} />
                                                </PieChart>
                                            </ResponsiveContainer>
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>
                    )}

                    <DistributionRow
                        title={isPortfolioFiltered ? `Total / Selected: ${activeChips.map(c => c.name).join(', ')}` : 'Total / All Portfolios'}
                        assets={totalAssets}
                        showCashToggle
                    />
                </>
            )}

            {/* By Portfolio Tab */}
            {shownTab === 'portfolio' && (
                <>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1.5rem' }}>
                        <span style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>Risk Metrics by group and portfolio — {RISK_RANGE_LABEL[riskRange]}</span>
                        <RiskRangeButtons value={riskRange} onChange={setRiskRange} />
                    </div>

                    {/* Groups first: parent + children as one virtual portfolio.
                        Their members are still listed individually below. */}
                    {groupAggregates.map(({ aggregate, memberIds, targetSlices }) => (
                        <DistributionRow
                            key={`group-${aggregate.group.parent.id}`}
                            title={`Group: ${aggregate.group.parent.name}`}
                            assets={aggregate.assets}
                            assetSettings={assetSettings}
                            targetSlices={targetSlices}
                            headerRight={<span className="stats-group-total">{fmtEur(aggregate.totalValue)}</span>}
                            headerExtra={<GroupHeaderBar aggregate={aggregate} />}
                            riskMetrics={
                                <ScopeRiskMetrics
                                    transactions={transactions}
                                    priceHistory={priceHistory}
                                    range={riskRange}
                                    riskFreePct={riskFreeRate}
                                    riskFreeSeries={ecbRates}
                                    portfolioId={memberIds}
                                />
                            }
                        />
                    ))}
                    {groupAggregates.length > 0 && (
                        <div style={{ margin: '2rem 0', borderTop: '1px solid var(--border-color)' }} />
                    )}

                    {[...portfolios].sort((a, b) => a.order - b.order).map(p => {
                        const pAssets = getPortfolioAssets(p.id);
                        const hasAssets = pAssets.some(a => a.currentValue > 0);
                        const hasAllocations = p.allocations && Object.keys(p.allocations).length > 0;

                        if (!hasAssets && !hasAllocations) return null;

                        return (
                            <DistributionRow
                                key={p.id}
                                title={`Portfolio: ${p.name}`}
                                assets={pAssets}
                                portfolio={p}
                                assetSettings={assetSettings}
                                riskMetrics={
                                    <ScopeRiskMetrics
                                        transactions={transactions}
                                        priceHistory={priceHistory}
                                        range={riskRange}
                                        riskFreePct={riskFreeRate}
                                        riskFreeSeries={ecbRates}
                                        portfolioId={p.id}
                                    />
                                }
                            />
                        );
                    })}
                </>
            )}

            {/* By Broker Tab */}
            {shownTab === 'broker' && (
                <>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1.5rem' }}>
                        <span style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>Risk Metrics by broker — {RISK_RANGE_LABEL[riskRange]}</span>
                        <RiskRangeButtons value={riskRange} onChange={setRiskRange} />
                    </div>
                    {brokers.map(broker => {
                        const bAssets = getBrokerAssets(broker.id);
                        const hasAssets = bAssets.some(a => a.currentValue > 0);
                        if (!hasAssets) return null;

                        return (
                            <DistributionRow
                                key={broker.id}
                                title={`Broker: ${broker.name}`}
                                assets={bAssets}
                                showCashToggle
                                riskMetrics={
                                    <ScopeRiskMetrics
                                        transactions={transactions}
                                        priceHistory={priceHistory}
                                        range={riskRange}
                                        riskFreePct={riskFreeRate}
                                        riskFreeSeries={ecbRates}
                                        brokerId={broker.id}
                                    />
                                }
                            />
                        );
                    })}
                </>
            )}
        </div>
    );
};

export default AllocationCharts;
