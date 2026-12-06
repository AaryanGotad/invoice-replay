"use client";

import { useState } from "react";

interface TrendPoint {
  date: string;
  rate: number;
}

interface Scenario {
  effective_date: string;
  inr_per_usd: number;
  within_budget: boolean;
}

interface FxTrendChartProps {
  trendSeries: TrendPoint[];
  breakevenRate: number;
  scenarioA: Scenario;
  scenarioB: Scenario;
}

const chart = {
  width: 800,
  height: 260,
  left: 64,
  right: 24,
  top: 24,
  bottom: 36,
};

const plotWidth = chart.width - chart.left - chart.right;
const plotHeight = chart.height - chart.top - chart.bottom;

function getDateLabel(date: string, year = false) {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "2-digit",
    ...(year ? { year: "numeric" } : {}),
    timeZone: "UTC",
  });
}

function getSmoothPath(points: { x: number; y: number }[]) {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;

  return points.reduce((path, point, index) => {
    if (index === 0) return `M ${point.x} ${point.y}`;

    const previous = points[index - 1];
    const beforePrevious = points[index - 2] ?? previous;
    const next = points[index + 1] ?? point;
    const control1X = previous.x + (point.x - beforePrevious.x) / 6;
    const control1Y = previous.y + (point.y - beforePrevious.y) / 6;
    const control2X = point.x - (next.x - previous.x) / 6;
    const control2Y = point.y - (next.y - previous.y) / 6;

    return `${path} C ${control1X} ${control1Y}, ${control2X} ${control2Y}, ${point.x} ${point.y}`;
  }, "");
}

export default function FxTrendChart({
  trendSeries,
  breakevenRate,
  scenarioA,
  scenarioB,
}: FxTrendChartProps) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  const rates = [
    ...trendSeries.map((point) => point.rate),
    scenarioA.inr_per_usd,
    scenarioB.inr_per_usd,
  ];
  const dataMin = Math.min(...rates);
  const dataMax = Math.max(...rates);
  const dataRange = dataMax - dataMin;
  const padding = dataRange === 0 ? Math.max(Math.abs(dataMin) * 0.12, 1) : dataRange * 0.12;
  const minRate = dataMin - padding;
  const maxRate = dataMax + padding;
  const rateRange = maxRate - minRate;

  const xForIndex = (index: number) =>
    chart.left +
    (trendSeries.length === 1 ? plotWidth / 2 : (index / (trendSeries.length - 1)) * plotWidth);
  const yForRate = (rate: number) =>
    chart.top + ((maxRate - rate) / rateRange) * plotHeight;
  const points = trendSeries.map((point, index) => ({
    ...point,
    x: xForIndex(index),
    y: yForRate(point.rate),
  }));
  const linePath = getSmoothPath(points);
  const areaPath =
    points.length > 0
      ? `${linePath} L ${points[points.length - 1].x} ${chart.top + plotHeight} L ${points[0].x} ${chart.top + plotHeight} Z`
      : "";
  const breakevenY = yForRate(breakevenRate);
  const breakevenInRange = breakevenRate >= minRate && breakevenRate <= maxRate;
  const activePoint = hoveredIndex === null ? null : points[hoveredIndex];
  const tooltipWidth = 190;
  const tooltipHeight = 62;
  const tooltipX = activePoint
    ? Math.max(
        chart.left,
        Math.min(activePoint.x - tooltipWidth / 2, chart.width - chart.right - tooltipWidth),
      )
    : 0;
  const tooltipY = activePoint
    ? Math.max(chart.top + 6, activePoint.y - tooltipHeight - 12)
    : 0;
  const xLabelIndexes = Array.from(
    new Set([0, Math.floor((trendSeries.length - 1) / 2), trendSeries.length - 1]),
  );
  const gridValues = Array.from(
    { length: 4 },
    (_, index) => maxRate - (rateRange * index) / 3,
  );

  const renderScenarioMarker = (scenario: Scenario, label: string) => {
    const index = trendSeries.findIndex((point) => point.date === scenario.effective_date);
    if (index < 0) return null;

    const point = points[index];
    const color = scenario.within_budget ? "#059669" : "#DC2626";
    const labelY = Math.max(chart.top + 12, point.y - 17);

    return (
      <g key={label} aria-label={`Scenario ${label}, ${scenario.within_budget ? "within" : "over"} budget`}>
        <circle
          cx={point.x}
          cy={yForRate(scenario.inr_per_usd)}
          r="6"
          fill={color}
          stroke="white"
          strokeWidth="2"
        />
        <rect
          x={point.x - 9}
          y={labelY - 13}
          width="18"
          height="16"
          rx="8"
          fill={color}
        />
        <text
          x={point.x}
          y={labelY - 1}
          textAnchor="middle"
          fill="white"
          fontSize="10"
          fontWeight="700"
        >
          {label}
        </text>
      </g>
    );
  };

  return (
    <section className="bg-white rounded-2xl p-6 border border-black/[0.06]">
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-500">
            Historical FX Trend
          </p>
          <h2 className="mt-1 text-lg font-semibold tracking-tight text-[#1D1D1F]">
            INR per USD
          </h2>
        </div>
        {breakevenInRange ? (
          <div className="flex items-center gap-2 text-xs text-slate-500 tabular-nums">
            <span className="h-0.5 w-5 border-t-2 border-dashed border-amber-500" />
            Breakeven ₹{breakevenRate.toFixed(4)}
          </div>
        ) : (
          <span className="self-start rounded-full bg-[#F5F5F7] px-3 py-1.5 text-[11px] font-medium text-slate-500 tabular-nums sm:max-w-[55%] sm:text-right">
            Breakeven Rate: ₹{breakevenRate.toFixed(4)} (outside window range)
          </span>
        )}
      </div>

      <svg
        viewBox="0 0 800 260"
        className="w-full h-auto overflow-visible tabular-nums"
        role="img"
        aria-label="Historical INR per USD trend chart with breakeven and scenario markers"
        onMouseLeave={() => setHoveredIndex(null)}
      >
        <title>Historical INR per USD trend</title>
        <desc>
          FX rates over time, including the breakeven threshold and payment scenarios A and B.
        </desc>
        <defs>
          <linearGradient id="fx-trend-area" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="#2563EB" stopOpacity="0.12" />
            <stop offset="100%" stopColor="#2563EB" stopOpacity="0" />
          </linearGradient>
        </defs>

        {gridValues.map((value, index) => {
          const y = chart.top + (plotHeight * index) / 3;
          return (
            <g key={index}>
              <line
                x1={chart.left}
                x2={chart.width - chart.right}
                y1={y}
                y2={y}
                stroke="#000000"
                strokeOpacity="0.06"
                strokeWidth="1"
              />
              <text
                x={chart.left - 10}
                y={y + 4}
                textAnchor="end"
                fill="#6E6E73"
                fontSize="11"
                fontWeight="500"
              >
                ₹{value.toFixed(2)}
              </text>
            </g>
          );
        })}

        {breakevenInRange && (
          <g>
            <line
              x1={chart.left}
              x2={chart.width - chart.right}
              y1={breakevenY}
              y2={breakevenY}
              stroke="#F59E0B"
              strokeWidth="1.5"
              strokeDasharray="6 4"
            />
            <rect
              x={chart.width - chart.right - 174}
              y={Math.max(chart.top + 2, Math.min(breakevenY - 12, chart.top + plotHeight - 26))}
              width="170"
              height="21"
              rx="10.5"
              fill="white"
              stroke="#FDE68A"
            />
            <text
              x={chart.width - chart.right - 89}
              y={Math.max(chart.top + 16, Math.min(breakevenY + 2, chart.top + plotHeight - 12))}
              textAnchor="middle"
              fill="#B45309"
              fontSize="10"
              fontWeight="600"
            >
              Breakeven: ₹{breakevenRate.toFixed(4)}
            </text>
          </g>
        )}

        {areaPath && <path d={areaPath} fill="url(#fx-trend-area)" />}
        {linePath && (
          <path
            d={linePath}
            fill="none"
            stroke="#2563EB"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}

        {activePoint && (
          <line
            x1={activePoint.x}
            x2={activePoint.x}
            y1={chart.top}
            y2={chart.top + plotHeight}
            stroke="#1D1D1F" strokeOpacity="0.25"
            strokeWidth="1"
            strokeDasharray="3 4"
          />
        )}

        {renderScenarioMarker(scenarioA, "A")}
        {renderScenarioMarker(scenarioB, "B")}

        {activePoint && (
          <circle
            cx={activePoint.x}
            cy={activePoint.y}
            r="5"
            fill="#2563EB"
            stroke="white"
            strokeWidth="2"
          />
        )}

        {points.map((point, index) => {
          const leftEdge =
            index === 0 ? chart.left : (points[index - 1].x + point.x) / 2;
          const rightEdge =
            index === points.length - 1
              ? chart.width - chart.right
              : (point.x + points[index + 1].x) / 2;

          return (
            <rect
              key={`${point.date}-${index}`}
              x={leftEdge}
              y={chart.top}
              width={rightEdge - leftEdge}
              height={plotHeight}
              fill="transparent"
              tabIndex={0}
              role="button"
              aria-label={`${getDateLabel(point.date, true)}: ₹${point.rate.toFixed(4)} per USD`}
              onMouseEnter={() => setHoveredIndex(index)}
              onFocus={() => setHoveredIndex(index)}
              onBlur={() => setHoveredIndex(null)}
            />
          );
        })}

        {activePoint && (
          <g pointerEvents="none">
            <rect
              x={tooltipX}
              y={tooltipY}
              width={tooltipWidth}
              height={tooltipHeight}
              rx="10"
              fill="white"
              stroke="#000000" strokeOpacity="0.08"
              filter="drop-shadow(0 3px 8px rgb(15 23 42 / 0.12))"
            />
            <text
              x={tooltipX + 12}
              y={tooltipY + 19}
              fill="#6E6E73"
              fontSize="10"
              fontWeight="500"
            >
              {getDateLabel(activePoint.date, true)}
            </text>
            <text
              x={tooltipX + 12}
              y={tooltipY + 39}
              fill="#1D1D1F"
              fontSize="12"
              fontWeight="700"
            >
              ₹{activePoint.rate.toFixed(4)} / USD
            </text>
            <text
              x={tooltipX + 12}
              y={tooltipY + 53}
              fill={activePoint.rate <= breakevenRate ? "#059669" : "#DC2626"}
              fontSize="9"
              fontWeight="600"
            >
              {activePoint.rate < breakevenRate
                ? "Under breakeven"
                : activePoint.rate > breakevenRate
                  ? "Over breakeven"
                  : "At breakeven"}
            </text>
          </g>
        )}

        {xLabelIndexes.map((index) => (
          <text
            key={index}
            x={points[index].x}
            y={chart.height - 9}
            textAnchor="middle"
            fill="#6E6E73"
            fontSize="11"
            fontWeight="500"
          >
            {getDateLabel(points[index].date)}
          </text>
        ))}
      </svg>
    </section>
  );
}
