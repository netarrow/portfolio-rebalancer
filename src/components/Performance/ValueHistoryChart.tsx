import React from 'react';
import Chart from 'react-apexcharts';
import type { ValuePoint } from '../../utils/performanceCalculations';

interface Props {
    name: string;
    series: ValuePoint[];
    height: number;
    /** Decimals on the value axis. */
    digits?: number;
}

/** Euro value over time as an area chart. Shared by Performance and Stats. */
const ValueHistoryChart: React.FC<Props> = ({ name, series, height, digits = 0 }) => {
    const chartOptions = {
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
        colors: ['#3B82F6'],
        fill: {
            type: 'gradient',
            gradient: { shadeIntensity: 0.6, opacityFrom: 0.35, opacityTo: 0.02 }
        },
        grid: { borderColor: 'rgba(148, 163, 184, 0.18)' },
        dataLabels: { enabled: false },
        stroke: { curve: 'straight' as const, width: 2 },
        xaxis: {
            type: 'datetime' as const,
            labels: { style: { colors: '#9ca3af' } }
        },
        yaxis: {
            labels: {
                formatter: (val: number) => `€${val.toLocaleString(undefined, { maximumFractionDigits: digits })}`,
                style: { colors: '#9ca3af' }
            }
        },
        tooltip: {
            theme: 'dark',
            x: { format: 'dd MMM yyyy' },
            y: {
                formatter: (val: number) => `€${val.toLocaleString(undefined, { maximumFractionDigits: 2 })}`
            }
        }
    };

    const chartSeries = [{
        name,
        data: series.map(p => ({ x: p.date, y: Math.round(p.value * 100) / 100 }))
    }];

    return <Chart options={chartOptions} series={chartSeries} type="area" height={height} />;
};

export default ValueHistoryChart;
