import React, { useState } from 'react';
import Swal from 'sweetalert2';
import type { WealthPlace } from '../../types';
import { usePortfolio } from '../../context/PortfolioContext';
import { suggestedPlace, WEALTH_LEVEL_LABEL, WEALTH_LEVELS, type WealthHolding } from '../../utils/wealthPyramid';
import type { WealthPyramidData } from './useWealthPyramid';
import { eur, LEVEL_COLOR, statusText } from './shared';

const PLACE_LABEL: Record<WealthPlace, string> = { ...WEALTH_LEVEL_LABEL, tray: 'To place', outside: 'Outside the pyramid' };
const PLACES: WealthPlace[] = [...WEALTH_LEVELS, 'tray', 'outside'];
const DRAG_TYPE = 'text/x-wealth-holding';

const PyramidTab: React.FC<{ data: WealthPyramidData }> = ({ data }) => {
    const { pyramid, settings } = data;
    const { updateWealthPlan } = usePortfolio();
    const [over, setOver] = useState<WealthPlace | null>(null);

    const place = (moves: { h: WealthHolding; to: WealthPlace }[]) => updateWealthPlan(prev => {
        const placements = { ...prev.placements };
        moves.forEach(({ h, to }) => {
            // Back on its default: nothing to remember.
            if (to === h.defaultPlace) delete placements[h.key]; else placements[h.key] = to;
        });
        return { ...prev, placements };
    });
    const all = [...WEALTH_LEVELS.flatMap(l => pyramid.levels[l].holdings), ...pyramid.tray, ...pyramid.outside];

    const startOver = async () => {
        const res = await Swal.fire({
            title: 'Start over?', text: 'Every holding placed by hand goes back to the level of its portfolio, or to the tray.',
            icon: 'question', showCancelButton: true, confirmButtonText: 'Start over',
        });
        if (res.isConfirmed) updateWealthPlan(prev => ({ ...prev, placements: {} }));
    };

    const dropZone = (to: WealthPlace) => ({
        onDragOver: (e: React.DragEvent) => { if (e.dataTransfer.types.includes(DRAG_TYPE)) { e.preventDefault(); setOver(to); } },
        onDragLeave: (e: React.DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null); },
        onDrop: (e: React.DragEvent) => {
            e.preventDefault();
            setOver(null);
            const h = all.find(x => x.key === e.dataTransfer.getData(DRAG_TYPE));
            if (h) place([{ h, to }]);
        },
    });
    const card = (h: WealthHolding) => (
        <HoldingCard key={h.key} holding={h} at={pyramid.placeOf[h.key]} byHand={settings.placements[h.key] !== undefined} onMove={to => place([{ h, to }])} />
    );
    const trayTotal = pyramid.tray.reduce((s, h) => s + h.value, 0);

    return (
        <>
            <section className={`wp-tray${over === 'tray' ? ' is-over' : ''}`} {...dropZone('tray')}>
                <div className="wp-card-head">
                    <div>
                        <h3>To place <span className="wp-count">{pyramid.tray.length}</span></h3>
                        <div className="wp-big">{eur(trayTotal)}</div>
                    </div>
                    <div className="wp-actions">
                        <button type="button" className="btn btn-sm btn-primary" disabled={pyramid.tray.length === 0}
                            title="Cash on Protection, bonds on Security, the rest on Growth"
                            onClick={() => place(pyramid.tray.map(h => ({ h, to: suggestedPlace(h) })))}>Sort for me</button>
                        <button type="button" className="btn btn-sm btn-secondary" disabled={Object.keys(settings.placements).length === 0} onClick={startOver}>Start over</button>
                    </div>
                </div>
                <p className="wp-muted">{pyramid.tray.length === 0
                    ? 'Every holding is on the pyramid. Drag one here to take it off its level.'
                    : 'Drag each holding onto its level, or pick the level from its menu.'}</p>
                <div className="wp-holdings wp-tray-list">{pyramid.tray.map(card)}</div>
            </section>

            <div className="wp-levels">
                {WEALTH_LEVELS.map(l => {
                    const r = pyramid.levels[l];
                    return (
                        <section key={l} className={`wp-level${over === l ? ' is-over' : ''}`} style={{ borderTopColor: LEVEL_COLOR[l] }} {...dropZone(l)}>
                            <div className="wp-card-head"><h3><i className="wp-dot" style={{ background: LEVEL_COLOR[l] }} />{WEALTH_LEVEL_LABEL[l]}</h3>{r.need > 0 && <span className="wp-count">{Math.round(r.percent)}%</span>}</div>
                            <div><b className="wp-value">{eur(r.value)}</b>{r.need > 0 && <span className="wp-muted"> of {eur(r.need)}</span>}</div>
                            <div className="wp-meter" role="img" aria-label={`${Math.round(r.percent)}% of what ${WEALTH_LEVEL_LABEL[l]} needs`}><span style={{ width: `${r.need > 0 ? r.percent : 0}%`, background: LEVEL_COLOR[l] }} /></div>
                            <div>{r.need === 0 ? <span className="wp-pill is-plain">Nothing to pay for here</span>
                                : r.missing > 0 ? <span className={`wp-pill is-${l === 'growth' ? 'plain' : 'bad'}`}>{eur(r.missing)} {l === 'growth' ? 'to build with the savings' : 'missing'}</span>
                                : <span className="wp-pill is-good">✓ Covered{r.value - r.need >= 1 ? ` · ${eur(r.value - r.need)} more` : ''}</span>}</div>
                            {r.needs.length > 0 && (
                                <div>
                                    <h4>Needs</h4>
                                    <ol className="wp-needs">
                                        {r.needs.map(n => {
                                            const st = statusText(n);
                                            return <li key={n.id} title={`${eur(n.funded)} set aside · ${st.text}`}><span>{n.name}</span><span className="wp-num"><i className={`wp-status is-${st.tone}`} aria-label={st.text}>{st.icon}</i>{eur(n.amount)}</span></li>;
                                        })}
                                    </ol>
                                </div>
                            )}
                            <div>
                                <h4>Holdings</h4>
                                <div className="wp-holdings">{r.holdings.length > 0 ? r.holdings.map(card) : <p className="wp-muted">Drop a holding here.</p>}</div>
                            </div>
                        </section>
                    );
                })}
            </div>

            <details className={`wp-card${over === 'outside' ? ' is-over' : ''}`} {...dropZone('outside')}>
                <summary>Outside the pyramid · {eur(pyramid.outside.reduce((s, h) => s + h.value, 0))} <span className="wp-muted">pension funds, operating cash, excluded portfolios</span></summary>
                <div className="wp-holdings wp-tray-list">{pyramid.outside.map(card)}</div>
            </details>
        </>
    );
};

const HoldingCard: React.FC<{ holding: WealthHolding; at: WealthPlace; byHand: boolean; onMove: (to: WealthPlace) => void }> = ({ holding: h, at, byHand, onMove }) => (
    <div className="wp-holding" draggable onDragStart={e => { e.dataTransfer.setData(DRAG_TYPE, h.key); e.dataTransfer.effectAllowed = 'move'; }}>
        <div className="wp-holding-main">
            <span className="wp-holding-name" title={h.label}>{h.label}</span>
            <span className="wp-num">{eur(h.value)}</span>
            <span className="wp-muted">{h.where}{byHand && ' · placed by hand'}</span>
            {h.kind === 'asset' && h.gain !== undefined && Math.abs(h.gain) >= 1 && (
                <span className={`wp-num wp-gain ${h.gain >= 0 ? 'is-good' : 'is-bad'}`}>{h.gain >= 0 ? '+' : '−'}{eur(Math.abs(h.gain))} ({(h.gainPercent ?? 0).toFixed(1)}%)</span>
            )}
        </div>
        <select className="wp-move" value={at} onChange={e => onMove(e.target.value as WealthPlace)} aria-label={`Level of ${h.label}`}>
            {PLACES.map(p => <option key={p} value={p}>{PLACE_LABEL[p]}</option>)}
        </select>
    </div>
);

export default PyramidTab;
