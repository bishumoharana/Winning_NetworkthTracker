import React from 'react';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from 'recharts';

export interface ChartDataPoint {
  timestamp: number;
  speedUp:   number;
  speedDown: number;
}

interface SpeedChartProps {
  data:        ChartDataPoint[];
  adapterName: string;
  rangeLabel:  string;
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatSpeedAxis(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)}M`;
  if (bytes >= 1_000)     return `${(bytes / 1_000).toFixed(0)}K`;
  return `${bytes.toFixed(0)}`;
}

function formatSpeedFull(bytes: number): string {
  if (bytes >= 1_073_741_824) return `${(bytes / 1_073_741_824).toFixed(2)} GB/s`;
  if (bytes >= 1_048_576)     return `${(bytes / 1_048_576).toFixed(2)} MB/s`;
  if (bytes >= 1_024)         return `${(bytes / 1_024).toFixed(2)} KB/s`;
  return `${bytes.toFixed(0)} B/s`;
}

interface CustomTooltipProps {
  active?:  boolean;
  payload?: Array<{ name: string; value: number; color: string }>;
  label?:   number;
}

const CustomTooltip = React.memo(function CustomTooltip({
  active,
  payload,
  label,
}: CustomTooltipProps) {
  if (!active || !payload?.length) return null;
  return (
    <div className="chart-tooltip">
      <p className="chart-tooltip-time">{label ? formatTime(label) : ''}</p>
      {payload.map((p) => (
        <p key={p.name} style={{ color: p.color }}>
          {p.name === 'speedUp' ? '↑ Upload' : '↓ Download'}: {formatSpeedFull(p.value)}
        </p>
      ))}
    </div>
  );
});

// Stable module-level objects so Recharts props don't change identity
// on every render (#31).
const CHART_MARGIN = { top: 8, right: 24, bottom: 8, left: 16 };
const X_DOMAIN: [string, string] = ['dataMin', 'dataMax'];
const LEGEND_WRAPPER_STYLE = { fontSize: 12, paddingTop: 8 };
const legendFormatter = (val: string): string =>
  val === 'speedUp' ? '↑ Upload' : '↓ Download';

/**
 * Memoised (#31): App re-renders every live-metric tick (~1s), but chart
 * data only changes on historical fetch — skip re-rendering Recharts
 * unless data/adapterName/rangeLabel actually change.
 */
const SpeedChart = React.memo(function SpeedChart({
  data,
  adapterName,
  rangeLabel,
}: SpeedChartProps) {
  if (data.length === 0) {
    return (
      <div className="chart-empty">
        <span className="chart-empty-icon">📊</span>
        <p>No historical data yet for <strong>{adapterName}</strong>.</p>
        <p className="chart-empty-sub">Data will appear once the aggregation cycle has run.</p>
      </div>
    );
  }

  return (
    <div className="chart-card">
      <div className="chart-card-header">
        <span className="chart-adapter-label">{adapterName}</span>
        <span className="chart-range-label">{rangeLabel}</span>
      </div>
      <ResponsiveContainer width="100%" height={260}>
        <LineChart data={data} margin={CHART_MARGIN}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
          <XAxis
            dataKey="timestamp"
            type="number"
            domain={X_DOMAIN}
            tickFormatter={formatTime}
            tick={{ fill: 'var(--text-secondary)', fontSize: 11 }}
            tickLine={false}
            axisLine={{ stroke: 'var(--border)' }}
            scale="time"
          />
          <YAxis
            tickFormatter={formatSpeedAxis}
            tick={{ fill: 'var(--text-secondary)', fontSize: 11 }}
            tickLine={false}
            axisLine={false}
            width={48}
          />
          <Tooltip content={<CustomTooltip />} />
          <Legend
            formatter={legendFormatter}
            wrapperStyle={LEGEND_WRAPPER_STYLE}
          />
          <Line
            type="monotone"
            dataKey="speedUp"
            stroke="var(--speed-up)"
            strokeWidth={2}
            dot={false}
            activeDot={{ r: 4 }}
            isAnimationActive={false}
          />
          <Line
            type="monotone"
            dataKey="speedDown"
            stroke="var(--speed-down)"
            strokeWidth={2}
            dot={false}
            activeDot={{ r: 4 }}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
});

export default SpeedChart;
