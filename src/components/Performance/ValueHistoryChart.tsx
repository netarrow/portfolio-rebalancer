import React from 'react';
import Chart from 'react-apexcharts';
import type { ApexOptions } from 'apexcharts';
import type { ValuePoint } from '../../utils/performanceCalculations';
import { PURCHASE_TIERS, totalsByTier, type PurchaseDay } from '../../utils/purchaseTiming';
import { TIER_STYLE } from './purchaseTiers';

interface Props {
    name: string;
    series: ValuePoint[];
    height: number;
    /** Decimals on the value axis. */
    digits?: number;
    /** What the values are: euro (default) or a cumulative return in %. */
    unit?: 'eur' | 'pct';
    /** Days with buys, marked on the line and coloured by timing. */
    purchases?: PurchaseDay[];
}

/** Index of the last point on or before `date` (the first one if none is). */
function indexAt(series: ValuePoint[], date: string): number {
    let lo = 0, hi = series.length - 1, ans = 0;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (series[mid].date <= date) { ans = mid; lo = mid + 1; }
        else hi = mid - 1;
    }
    return ans;
}

const fmtEur = (v: number, digits: number) => `€${v.toLocaleString(undefined, { maximumFractionDigits: digits })}`;
const fmtDate = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** Value (or return) over time as an area chart. Shared by Performance and Stats. */
const ValueHistoryChart: React.FC<Props> = ({ name, series, height, digits = 0, unit = 'eur', purchases = [] }) => {
    const fmtValue = (v: number, d: number) => (unit === 'pct' ? `${v > 0 ? '+' : ''}${v.toFixed(d)}%` : fmtEur(v, d));
    const points = series.map(p => ({ x: p.date, y: Math.round(p.value * 100) / 100 }));
    const marks = series.length > 0 ? purchases.map(day => ({ day, index: indexAt(series, day.date) })) : [];
    const tiers = PURCHASE_TIERS.filter(tier => marks.some(m => m.day.tier === tier));

    // One series per tier on the same dates as the line (null where nothing was
    // bought), so markers get a legend and share the line's crosshair.
    const markSeries = tiers.map(tier => {
        const at = new Set(marks.filter(m => m.day.tier === tier).map(m => m.index));
        return {
            name: `Bought ${TIER_STYLE[tier].label.toLowerCase()}`.replace('Bought not classified', 'Bought, not classified'),
            type: 'line' as const,
            data: points.map((p, i) => ({ x: p.x, y: at.has(i) ? p.y : null })),
        };
    });
    const hasMarks = markSeries.length > 0;

    // Text of the tooltip per point. On a long range a day is less than a pixel
    // wide, so the days around a buy show it too.
    const reach = Math.round(points.length * 0.012);
    const tooltipRows = points.map(() => '');
    if (hasMarks) {
        const nearest = points.map(() => Infinity);
        for (const { index } of marks) {
            for (let i = Math.max(0, index - reach); i <= Math.min(points.length - 1, index + reach); i++) {
                if (Math.abs(i - index) < Math.abs(i - nearest[i])) nearest[i] = index;
            }
        }
        const rowsAt = new Map<number, string>();
        for (const { index, day } of marks) {
            // Numbers and dates only: nothing the user typed goes into this HTML.
            const rows = totalsByTier(day.purchases).map(t =>
                `<div><span style="color:${TIER_STYLE[t.tier].color}">${TIER_STYLE[t.tier].glyph}</span> ${fmtEur(t.cost, 0)} ${TIER_STYLE[t.tier].label.toLowerCase()}</div>`
            ).join('');
            rowsAt.set(index, `${rowsAt.get(index) ?? ''}<div style="margin-top:6px">Bought on ${fmtDate(day.date)}</div>${rows}`);
        }
        nearest.forEach((index, i) => { tooltipRows[i] = rowsAt.get(index) ?? ''; });
    }

    const chartOptions: ApexOptions = {
        chart: {
            background: 'transparent',
            toolbar: { show: false },
            animations: { enabled: false },
            // The chart keeps its initial frame: no drag/wheel/trackpad-pinch
            // zoom, so a scroll gesture over it scrolls the page instead.
            zoom: { enabled: false, allowMouseWheelZoom: false },
            selection: { enabled: false }
        },
        theme: { mode: 'dark' as const },
        colors: ['#3B82F6', ...tiers.map(t => TIER_STYLE[t].color)],
        fill: {
            type: hasMarks ? ['gradient', ...tiers.map(() => 'solid')] : 'gradient',
            gradient: { type: 'vertical', shadeIntensity: 0.6, opacityFrom: 0.35, opacityTo: 0.02 }
        },
        grid: { borderColor: 'rgba(148, 163, 184, 0.18)' },
        dataLabels: { enabled: false },
        stroke: { curve: 'straight' as const, width: hasMarks ? [2, ...tiers.map(() => 0)] : 2 },
        ...(hasMarks && {
            markers: {
                size: [0, ...tiers.map(() => 6)],
                shape: ['circle' as const, ...tiers.map(t => TIER_STYLE[t].shape)],
                strokeColors: '#334155',
                strokeWidth: 2,
                hover: { sizeOffset: 2 }
            },
        }),
        legend: {
            show: hasMarks,
            position: 'top' as const,
            horizontalAlign: 'left' as const,
            labels: { colors: '#cbd5e1' },
            onItemClick: { toggleDataSeries: false }
        },
        xaxis: {
            type: 'datetime' as const,
            labels: { style: { colors: '#9ca3af' } },
            tooltip: { enabled: false }
        },
        yaxis: {
            labels: {
                formatter: (val: number) => fmtValue(val, digits),
                style: { colors: '#9ca3af' }
            }
        },
        tooltip: {
            theme: 'dark',
            shared: true,
            intersect: false,
            x: { format: 'dd MMM yyyy' },
            // Called for the marker series too, which are null between buys.
            y: { formatter: (val: number | null) => (val === null ? '' : fmtValue(val, 2)) },
            ...(hasMarks && {
                custom: ({ dataPointIndex }: { dataPointIndex: number }) => {
                    const point = points[dataPointIndex];
                    if (!point) return '';
                    return `<div style="padding:8px 10px;font-size:12px"><div>${fmtDate(point.x)}</div><b>${fmtValue(point.y, 2)}</b>${tooltipRows[dataPointIndex]}</div>`;
                }
            })
        }
    };

    const chartSeries = [{ name, type: 'area' as const, data: points }, ...markSeries];

    // Remounted when the plotted data changes: the wrapper compares options
    // without their functions, so the tooltip would keep describing old points.
    const key = [name, unit, points.length, points[0]?.x, points[points.length - 1]?.x, points[points.length - 1]?.y,
        ...marks.map(m => `${m.index}:${m.day.tier}:${Math.round(m.day.cost)}`)].join('|');

    return <Chart key={key} options={chartOptions} series={chartSeries} type={hasMarks ? 'line' : 'area'} height={height} />;
};

export default ValueHistoryChart;
