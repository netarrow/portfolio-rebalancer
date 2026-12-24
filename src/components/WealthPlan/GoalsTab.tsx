import React, { useState } from 'react';
import type { WealthLevel } from '../../types';
import { usePortfolio } from '../../context/PortfolioContext';
import { BUFFER_GOAL_ID, WEALTH_LEVEL_LABEL, WEALTH_LEVELS, wealthMonthLabel, type WealthNeed } from '../../utils/wealthPyramid';
import type { WealthPyramidData } from './useWealthPyramid';
import GoalEditor from './GoalEditor';
import { eur, LEVEL_COLOR, statusText } from './shared';

interface Props { data: WealthPyramidData; now: Date; onOpenExpenses: () => void }

const NEW = 'new';

const GoalsTab: React.FC<Props> = ({ data, now, onOpenExpenses }) => {
    const { pyramid, settings } = data;
    const { ynabConfig } = usePortfolio();
    const unlinked = ynabConfig ? pyramid.needs.filter(n => n.source === 'tool') : [];
    const [editing, setEditing] = useState<string | null>(null);
    const groupTitle: Record<WealthLevel, string> = {
        protection: 'Emergency fund', security: `Within ${settings.horizonYears} years`, growth: `Beyond ${settings.horizonYears} years`,
    };
    const dated = pyramid.needs.filter(n => n.targetDate);
    const onTime = dated.filter(n => n.status !== 'late' && n.status !== 'never').length;
    const byDate = [...dated].sort((a, b) => a.targetDate!.localeCompare(b.targetDate!));
    const today = now.toLocaleDateString('sv-SE');
    const next = byDate.find(n => n.targetDate! >= today);

    return (
        <>
            <section className="wp-card">
                <div className="wp-card-head">
                    <h3>What the money is for</h3>
                    <button type="button" className="btn btn-sm btn-primary" onClick={() => setEditing(NEW)}>+ Add a goal</button>
                </div>
                {editing === NEW && <GoalEditor onClose={() => setEditing(null)} />}
                {unlinked.length > 0 && (
                    <div className="wp-notice">
                        <b>{unlinked.length} goal{unlinked.length === 1 ? '' : 's'} not linked to YNAB</b>: no sync and no writeback until linked to a category.
                        <span>{unlinked.map(n => <button key={n.id} type="button" className="wp-link" onClick={() => setEditing(n.id)}>{n.name}</button>)}</span>
                    </div>
                )}
                {pyramid.needs.length === 0
                    ? <p className="wp-muted">No goal yet. Add one here, or plan your capex in <button type="button" className="wp-link" onClick={onOpenExpenses}>Expense Planning</button>: they show up by themselves.</p>
                    : (
                        <div className="wp-goals">
                            <Donut needs={pyramid.needs} total={pyramid.total} />
                            <div className="wp-goal-groups">
                                {WEALTH_LEVELS.filter(l => pyramid.levels[l].needs.length > 0).map(l => (
                                    <div key={l} className="wp-goal-group">
                                        <div className="wp-goal-group-head">
                                            <span><i className="wp-dot" style={{ background: LEVEL_COLOR[l] }} /><b>{groupTitle[l]}</b>
                                                <span className="wp-muted"> {Math.round(pyramid.levels[l].need / pyramid.total * 100)}% of the total</span></span>
                                            <b className="wp-num">{eur(pyramid.levels[l].need)}</b>
                                        </div>
                                        {pyramid.levels[l].needs.map(n => editing === n.id
                                            ? <GoalEditor key={n.id} need={n} plannedFund={data.plannedFund} onClose={() => setEditing(null)} />
                                            : <GoalRow key={n.id} need={n} unlinked={unlinked.includes(n)} onEdit={() => setEditing(n.id)} />)}
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
            </section>

            {byDate.length > 0 && (
                <section className="wp-card">
                    <h3>When</h3>
                    <Timeline needs={byDate} horizonYears={settings.horizonYears} now={now} />
                    <div className="wp-stats">
                        <div><span className="wp-label">On time</span><b>{onTime} of {dated.length}</b></div>
                        <div><span className="wp-label">Next</span><b>{next ? next.targetDate!.slice(0, 4) : '—'}</b><span className="wp-muted">{next?.name ?? 'Every date has passed'}</span></div>
                        <div><span className="wp-label">Last</span><b>{byDate[byDate.length - 1].targetDate!.slice(0, 4)}</b><span className="wp-muted">{byDate[byDate.length - 1].name}</span></div>
                    </div>
                </section>
            )}
        </>
    );
};

const GoalRow: React.FC<{ need: WealthNeed; unlinked: boolean; onEdit: () => void }> = ({ need: n, unlinked, onEdit }) => {
    const st = statusText(n);
    // Counted as set aside, but still to be moved to the goal's own level.
    const toMove = WEALTH_LEVELS.filter(l => l !== n.level && n.fundedFrom[l] >= 1);
    return (
        <div className="wp-goal">
            <div className="wp-goal-main">
                <div>{n.name}{n.priority && <span className="wp-label"> {n.priority}</span>}{n.source === 'capex' && <span className="wp-tag" title="Planned capex read from YNAB">YNAB</span>}{unlinked && <button type="button" className="wp-tag is-unlinked" title="No YNAB category yet: click to link it" onClick={onEdit}>not linked</button>}</div>
                <div className="wp-muted">
                    {[eur(n.amount), n.targetDate && wealthMonthLabel(n.targetDate), n.flexYears > 0 && `± ${n.flexYears}y`,
                        n.source === 'buffer' && 'never spent', n.cycle && `↻ every ${n.cycle.years}y`, n.funded > 0 && n.gap > 0 && `${eur(n.funded)} set aside`].filter(Boolean).join(' · ')}
                </div>
                {toMove.length > 0 && (
                    <div className="wp-muted">Of which still on {toMove.map(l => `${WEALTH_LEVEL_LABEL[l]} ${eur(n.fundedFrom[l])}`).join(', ')}</div>
                )}
                {n.why && <div className="wp-muted">Why it matters: {n.why}</div>}
            </div>
            <span className={`wp-pill is-${st.tone}`}>{st.icon} {st.text}</span>
            {n.id !== BUFFER_GOAL_ID && <button type="button" className="btn btn-sm btn-secondary" onClick={onEdit} aria-label={`Edit ${n.name}`}>Edit</button>}
        </div>
    );
};

const Donut: React.FC<{ needs: WealthNeed[]; total: number }> = ({ needs, total }) => {
    const r = 74, c = 2 * Math.PI * r, gap = needs.length > 1 ? 2 : 0;
    const arcs = needs.map((n, i) => ({
        n, length: n.amount / total * c, offset: needs.slice(0, i).reduce((s, x) => s + x.amount, 0) / total * c,
    }));
    return (
        <svg className="wp-donut" viewBox="0 0 200 200" role="img" aria-label={`Goals by amount, ${eur(total)} in total`}>
            <g transform="rotate(-90 100 100)">
                {arcs.map(({ n, length, offset }) => (
                    <circle key={n.id} cx="100" cy="100" r={r} fill="none" stroke={LEVEL_COLOR[n.level]} strokeWidth="24"
                        strokeDasharray={`${Math.max(0.5, length - gap)} ${c}`} strokeDashoffset={-offset}>
                        <title>{`${n.name}: ${eur(n.amount)} (${Math.round(n.amount / total * 100)}%)`}</title>
                    </circle>
                ))}
            </g>
            <text x="100" y="92" textAnchor="middle" className="wp-donut-label">Total</text>
            <text x="100" y="114" textAnchor="middle" className="wp-donut-value">{eur(total)}</text>
        </svg>
    );
};

const Timeline: React.FC<{ needs: WealthNeed[]; horizonYears: number; now: Date }> = ({ needs, horizonYears, now }) => {
    const years = (iso: string) => (Number(iso.slice(0, 4)) - now.getFullYear()) + (Number(iso.slice(5, 7)) - 1 - now.getMonth()) / 12;
    const span = Math.max(horizonYears + 1, ...needs.map(n => years(n.targetDate!) + n.flexYears + 1));
    const pct = (y: number) => Math.min(100, Math.max(0, y / span * 100));
    const step = span > 24 ? 10 : 5;
    const ticks = Array.from({ length: Math.floor(span / step) }, (_, i) => (i + 1) * step);
    return (
        <div className="wp-timeline">
            <div className="wp-timeline-plot">
                <div className="wp-timeline-near" style={{ width: `${pct(horizonYears)}%` }}><span>{horizonYears} years</span></div>
                {ticks.map(t => <i key={t} className="wp-tick" style={{ left: `${pct(t)}%` }} />)}
                {needs.map(n => {
                    const at = years(n.targetDate!);
                    const from = pct(at - n.flexYears), to = pct(at + n.flexYears);
                    const flip = to > 60;
                    return (
                        <div key={n.id} className="wp-timeline-row" title={`${n.name}: ${eur(n.amount)}, ${wealthMonthLabel(n.targetDate!)}${n.flexYears ? ` ± ${n.flexYears} years` : ''}. ${statusText(n).text}`}>
                            <span className={`wp-bar${n.priority === 'enhancement' ? ' is-enhancement' : ''}`} style={{ left: `${from}%`, width: `max(14px, ${to - from}%)`, '--c': LEVEL_COLOR[n.level] } as React.CSSProperties} />
                            <span className="wp-bar-label" style={flip ? { right: `calc(${100 - from}% + 8px)` } : { left: `calc(max(${to}%, ${from}% + 14px) + 8px)` }}>
                                <b>{n.name}</b> {eur(n.amount)}
                            </span>
                        </div>
                    );
                })}
            </div>
            <div className="wp-axis"><span style={{ left: 0 }}>Today</span>{ticks.map(t => <span key={t} style={{ left: `${pct(t)}%`, transform: 'translateX(-50%)' }}>{now.getFullYear() + t}</span>)}</div>
            <div className="wp-legend">
                <span><i className="wp-dot" style={{ background: LEVEL_COLOR.security }} />Within {horizonYears} years</span>
                <span><i className="wp-dot" style={{ background: LEVEL_COLOR.growth }} />Beyond</span>
                <span><i className="wp-bar is-enhancement is-key" style={{ '--c': 'var(--text-secondary)' } as React.CSSProperties} />Enhancement</span>
            </div>
        </div>
    );
};

export default GoalsTab;
