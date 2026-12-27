"use client";

import React, { useEffect, useId, useRef, useState } from "react";
import FxTrendChart from "@/components/FxTrendChart";
import { API_BASE_URL } from "@/lib/config";

// TypeScript interfaces matching FastAPI's Pydantic response models

// For each date a projected Scenario
interface ScenarioResult {
  label: string;
  requested_date: string; // Original date
  effective_date: string; // Fallback date is inr conversion rate for original is not available
  is_fallback: boolean; // Whether conversion rate for requested_date is available or not
  fallback_note: string; 
  inr_per_usd: number; // Current rate of inr per usd
  converted_inr: number; // USD invoice amount converted to INR
  budget_variance_inr: number;
  within_budget: boolean; // Whether the converted amount is within budget
  hand_calc_formula: string;
}

interface TrendPoint {
  date: string;
  rate: number;
}

interface TreasuryAIInsight {
  headline: string;
  variance_explanation: string;
  hedging_recommendations: string[];
  model_used: string;
}

interface ReplayResponse {
  invoice_usd: number; // Invoice amount
  budget_inr: number; // Budget of the small buisness
  breakeven_rate: number;
  scenario_a: ScenarioResult; // Projection for date A
  scenario_b: ScenarioResult; // Projection for date B
  cost_difference_inr: number;
  rate_change_pct: number;
  budget_status_flipped: boolean;
  trend_series: TrendPoint[];
  ai_insight: TreasuryAIInsight;
}

interface InvoiceExtractResponse {
  invoice_usd?: number;
  suggested_budget_inr?: number;
  date_a?: string;
  date_b?: string;
}

const FIRST_RATE_DATE = "1999-01-04";
const HEALTH_CHECK_TIMEOUT_MS = 10_000;
const HEALTH_RETRY_INTERVAL_MS = 5_000;
const HEALTH_STARTUP_TIMEOUT_MS = 90_000;
const SAMPLE_INVOICE_TEXT =
  "Supplier: Acme Components\nInvoice amount: USD 12,500\nInvoice date: 15/11/2026\nPayment terms: Net 30\nBudget: INR 1,150,000";

const bankSpreads = [
  { value: 0, label: "0%", description: "Reference Rate" },
  { value: 1, label: "1%", description: "SME Bank Markup" },
  { value: 1.5, label: "1.5%", description: "Retail Wire Markup" },
];

const carryOptions = [
  { value: 0, label: "0% Off", description: "No carry" },
  { value: 7, label: "7% FD/Liquid", description: "Deposit yield" },
  { value: 10, label: "10% OD/CC", description: "Borrowing cost" },
];

const trancheOptions = [100, 50, 0].map((share) => ({
  value: share,
  label: `${share}/${100 - share}`,
  description: share === 100 ? "All on A" : share === 0 ? "All on B" : "Even split",
}));

const EASE = "ease-[cubic-bezier(0.22,1,0.36,1)]";
const SURFACE = "rounded-2xl border border-black/[0.06] bg-white";
const EYEBROW = "text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-500";

// Correctly format INR & USD amounts
const formatINR = (value: number) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(value);

const formatUSD = (value: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  }).format(value);

const formatPercent = (value: number) =>
  new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(value);

const getApiErrorMessage = (detail: unknown, fallback: string) => {
  if (typeof detail === "string") return detail;
  if (!Array.isArray(detail)) return fallback;

  const fieldLabels: Record<string, string> = {
    invoice_usd: "Invoice amount",
    budget_inr: "Total budget",
    date_a: "Payment date A",
    date_b: "Payment date B",
  };
  const messages = detail.flatMap((issue) => {
    if (
      typeof issue !== "object" ||
      issue === null ||
      !("msg" in issue) ||
      typeof issue.msg !== "string"
    ) {
      return [];
    }

    const location =
      "loc" in issue && Array.isArray(issue.loc)
        ? issue.loc[issue.loc.length - 1]
        : undefined;
    const label = typeof location === "string" ? fieldLabels[location] : undefined;
    return [`${label ? `${label}: ` : ""}${issue.msg}`];
  });

  return messages.length > 0 ? messages.join(" ") : fallback;
};

/* ---------- Primitives ---------- */

function FitBadge({ within, size = "md" }: { within: boolean; size?: "sm" | "md" }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full font-semibold transition-colors duration-500 ${EASE} ${
        size === "sm" ? "px-2 py-0.5 text-[10px]" : "px-2.5 py-1 text-[11px]"
      } ${within ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"}`}
    >
      <span
        aria-hidden="true"
        className={`h-1.5 w-1.5 rounded-full ${within ? "bg-emerald-500" : "bg-red-500"}`}
      />
      {within ? "Within Budget" : "Over Budget"}
    </span>
  );
}

function VarianceText({ variance, within }: { variance: number; within: boolean }) {
  return (
    <span className={`tabular-nums ${within ? "text-emerald-600" : "text-red-600"}`}>
      {variance === 0
        ? "At budget"
        : `${formatINR(Math.abs(variance))} ${within ? "under" : "over"}`}
    </span>
  );
}

interface SegmentOption {
  value: number;
  label: string;
  description?: string;
}

function Segmented({
  options,
  value,
  onChange,
  ariaLabel,
}: {
  options: SegmentOption[];
  value: number;
  onChange: (value: number) => void;
  ariaLabel: string;
}) {
  const activeIndex = options.findIndex((option) => option.value === value);
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className="relative grid rounded-xl bg-[#F5F5F7] p-1"
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute inset-y-1 left-1 rounded-lg bg-white shadow-[0_1px_2px_rgba(0,0,0,0.06),0_2px_8px_rgba(0,0,0,0.04)] transition-[transform,opacity] duration-500 ${EASE}`}
        style={{
          width: `calc((100% - 0.5rem) / ${options.length})`,
          transform: `translateX(${Math.max(activeIndex, 0) * 100}%)`,
          opacity: activeIndex < 0 ? 0 : 1,
        }}
      />
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={`relative z-10 rounded-lg px-2.5 py-2 text-left transition-colors duration-300 ${EASE} focus-visible:outline-2 focus-visible:outline-blue-500 ${
              active ? "text-[#1D1D1F]" : "text-slate-500 hover:text-[#1D1D1F]"
            }`}
          >
            <span className="block text-xs font-semibold tabular-nums">{option.label}</span>
            {option.description && (
              <span className="mt-0.5 block truncate text-[10px] leading-tight text-slate-500">
                {option.description}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function Stat({
  label,
  children,
  align = "left",
}: {
  label: string;
  children: React.ReactNode;
  align?: "left" | "right";
}) {
  return (
    <div className={align === "right" ? "text-right" : undefined}>
      <p className="text-[11px] text-slate-500">{label}</p>
      <p className="mt-0.5 text-sm font-semibold text-[#1D1D1F] tabular-nums">{children}</p>
    </div>
  );
}

function UtilizationBar({ cost, budget }: { cost: number; budget: number }) {
  const ratio = budget > 0 ? cost / budget : 0;
  const scaleMax = 1.2;
  const fill = Math.min(ratio, scaleMax) / scaleMax;
  const within = cost <= budget;
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between text-[11px]">
        <span className="text-slate-500">Budget utilization</span>
        <span className="font-semibold text-[#1D1D1F] tabular-nums">
          {formatPercent(ratio * 100)}%
        </span>
      </div>
      <div
        className="relative h-1.5 rounded-full bg-[#F5F5F7]"
        role="meter"
        aria-label="Converted cost as a share of budget"
        aria-valuemin={0}
        aria-valuemax={120}
        aria-valuenow={Number((ratio * 100).toFixed(2))}
      >
        <div
          className={`h-full rounded-full transition-[width] duration-700 ${EASE} ${
            within ? "bg-emerald-500" : "bg-red-500"
          }`}
          style={{ width: `${fill * 100}%` }}
        />
        <span
          aria-hidden="true"
          className="absolute -top-1 h-3.5 w-px bg-[#1D1D1F]/40"
          style={{ left: `${(1 / scaleMax) * 100}%` }}
        />
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-slate-400 tabular-nums">
        <span>0%</span>
        <span>Tick = 100% of budget</span>
        <span>120%</span>
      </div>
    </div>
  );
}

/* ---------- Scenario card ---------- */

function ScenarioCard({ scenario, budget }: { scenario: ScenarioResult; budget: number }) {
  return (
    <article className={`${SURFACE} flex flex-col gap-5 p-6`}>
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className={EYEBROW}>{scenario.label}</p>
          <h3 className="mt-1 text-lg font-semibold tracking-tight tabular-nums">
            {scenario.requested_date}
          </h3>
          <p className="text-xs text-slate-500">Requested payment date</p>
        </div>
        <FitBadge within={scenario.within_budget} />
      </div>

      {scenario.is_fallback ? (
        <div className="rounded-xl border border-amber-200/70 bg-amber-50 p-3 text-xs text-amber-900">
          <p className="font-semibold">
            Fallback applied · Effective rate date{" "}
            <span className="tabular-nums">{scenario.effective_date}</span>
          </p>
          <p className="mt-0.5 leading-relaxed text-amber-800">{scenario.fallback_note}</p>
        </div>
      ) : (
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs">
          <span className="text-slate-500">
            Effective date{" "}
            <span className="font-medium text-[#1D1D1F] tabular-nums">
              {scenario.effective_date}
            </span>
          </span>
          <span className="text-slate-400">{scenario.fallback_note}</span>
        </div>
      )}

      <div className="grid grid-cols-2 gap-4 border-t border-black/[0.06] pt-4">
        <div>
          <p className="text-[11px] text-slate-500">INR per USD</p>
          <p className="mt-0.5 text-xl font-semibold tracking-tight tabular-nums">
            ₹{scenario.inr_per_usd.toFixed(4)}
          </p>
        </div>
        <div className="text-right">
          <p className="text-[11px] text-slate-500">Converted invoice cost</p>
          <p className="mt-0.5 text-xl font-semibold tracking-tight tabular-nums">
            {formatINR(scenario.converted_inr)}
          </p>
        </div>
      </div>

      <div className="flex items-center justify-between text-xs">
        <span className="text-slate-500">Budget variance</span>
        <span className="font-semibold">
          <VarianceText
            variance={-scenario.budget_variance_inr}
            within={scenario.budget_variance_inr >= 0}
          />
        </span>
      </div>

      <UtilizationBar cost={scenario.converted_inr} budget={budget} />

      <div className="rounded-xl bg-[#F5F5F7] p-3">
        <p className="mb-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">
          Audit Formula · 0.0% reference
        </p>
        <p className="break-words font-mono text-xs leading-relaxed text-slate-700 tabular-nums">
          {scenario.hand_calc_formula}
        </p>
      </div>
    </article>
  );
}

/* ---------- Treasury Lab ---------- */

const labTabs = [
  { id: "sensitivity", label: "Rate Sensitivity" },
  { id: "tranche", label: "Tranche Split" },
  { id: "carry", label: "Cash Carry" },
] as const;

type LabTab = (typeof labTabs)[number]["id"];

function TreasuryLab({ result }: { result: ReplayResponse }) {
  const tabsId = useId();
  const [activeTab, setActiveTab] = useState<LabTab>("sensitivity");
  const [selectedSpread, setSelectedSpread] = useState(0);
  const [sensitivityRate, setSensitivityRate] = useState(result.scenario_b.inr_per_usd);
  const [dateAShare, setDateAShare] = useState(50);
  const [carryYieldPct, setCarryYieldPct] = useState(0);

  const minRate =
    Math.min(result.scenario_a.inr_per_usd, result.scenario_b.inr_per_usd) - 1.5;
  const maxRate =
    Math.max(result.scenario_a.inr_per_usd, result.scenario_b.inr_per_usd) + 1.5;
  const simulatedCost = result.invoice_usd * sensitivityRate;
  const budgetVariance = simulatedCost - result.budget_inr;
  const withinBudget = simulatedCost <= result.budget_inr;
  const rateA = result.scenario_a.inr_per_usd * (1 + selectedSpread / 100);
  const rateB = result.scenario_b.inr_per_usd * (1 + selectedSpread / 100);
  const breakeven = result.budget_inr / result.invoice_usd;
  const dateAShareFraction = dateAShare / 100;
  const blendedRate = dateAShareFraction * rateA + (1 - dateAShareFraction) * rateB;
  const trancheCost = result.invoice_usd * blendedRate;
  const trancheVariance = trancheCost - result.budget_inr;
  const trancheWithinBudget = trancheCost <= result.budget_inr;
  const ratesStraddleBreakeven =
    (rateA <= breakeven && rateB > breakeven) || (rateB <= breakeven && rateA > breakeven);
  const lowerRate = Math.min(rateA, rateB);
  const higherRate = Math.max(rateA, rateB);
  const minimumCheaperDateShare = ratesStraddleBreakeven
    ? Math.ceil(((higherRate - breakeven) / (higherRate - lowerRate)) * 100)
    : null;
  const cheaperDateLabel = rateA < rateB ? "Date A" : "Date B";
  const effectiveDateATime = Date.parse(`${result.scenario_a.effective_date}T00:00:00Z`);
  const effectiveDateBTime = Date.parse(`${result.scenario_b.effective_date}T00:00:00Z`);
  const daysBetweenEffectiveDates = Math.round(
    Math.abs(effectiveDateATime - effectiveDateBTime) / 86_400_000,
  );
  const earlierCost =
    result.invoice_usd * (effectiveDateATime <= effectiveDateBTime ? rateA : rateB);
  const absoluteCostGap = Math.abs(result.invoice_usd * (rateA - rateB));
  const cashCarry = earlierCost * (carryYieldPct / 100) * (daysBetweenEffectiveDates / 365);
  const netTimingImpact = absoluteCostGap - cashCarry;

  const breakevenPosition = ((breakeven - minRate) / (maxRate - minRate)) * 100;
  const breakevenOnSlider = breakeven >= minRate && breakeven <= maxRate;

  return (
    <section className={`${SURFACE} overflow-hidden`} aria-labelledby="treasury-lab-title">
      <div className="flex flex-col gap-1 p-6 pb-5">
        <p className={EYEBROW}>Treasury Lab</p>
        <h2 id="treasury-lab-title" className="text-lg font-semibold tracking-tight">
          Stress-test the payment before you wire it
        </h2>
        <p className="text-sm leading-relaxed text-slate-500">
          The bank spread applies to tranche and carry estimates. Scenario cards above stay on the
          raw reference rate.
        </p>
      </div>

      {/* Bank spread: shared modifier */}
      <div className="grid gap-5 border-y border-black/[0.06] bg-[#FBFBFD] p-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <div>
          <p className="mb-2 text-xs font-medium text-slate-500">Bank TT spread</p>
          <Segmented
            options={bankSpreads}
            value={selectedSpread}
            onChange={setSelectedSpread}
            ariaLabel="Bank TT spread"
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          {[
            { label: "Scenario A", scenario: result.scenario_a },
            { label: "Scenario B", scenario: result.scenario_b },
          ].map(({ label, scenario }) => {
            const previewRate = scenario.inr_per_usd * (1 + selectedSpread / 100);
            const previewCost = result.invoice_usd * previewRate;
            const previewWithinBudget = previewCost <= result.budget_inr;
            const flippedOverBudget = scenario.within_budget && !previewWithinBudget;
            const status = flippedOverBudget
              ? "Markup flips over budget"
              : previewWithinBudget
                ? "Stays within budget"
                : scenario.within_budget
                  ? "Over budget"
                  : "Already over budget";

            return (
              <div
                key={label}
                className={`rounded-xl border bg-white p-3 transition-colors duration-500 ${EASE} ${
                  flippedOverBudget ? "border-red-200" : "border-black/[0.06]"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11px] font-medium text-slate-500">{label}</p>
                  <span
                    aria-hidden="true"
                    className={`h-1.5 w-1.5 rounded-full ${
                      previewWithinBudget ? "bg-emerald-500" : "bg-red-500"
                    }`}
                  />
                </div>
                <p className="mt-1 text-sm font-semibold tabular-nums">
                  ₹{previewRate.toFixed(4)} / USD
                </p>
                <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                  {formatINR(previewCost)}
                </p>
                <p
                  className={`mt-1.5 text-[11px] font-semibold ${
                    previewWithinBudget ? "text-emerald-600" : "text-red-600"
                  }`}
                >
                  {status}
                </p>
              </div>
            );
          })}
        </div>
      </div>

      {/* Tabs */}
      <div className="p-6">
        <div
          role="tablist"
          aria-label="Treasury Lab tools"
          className="relative grid grid-cols-3 rounded-xl bg-[#F5F5F7] p-1 sm:max-w-md"
        >
          <span
            aria-hidden="true"
            className={`pointer-events-none absolute inset-y-1 left-1 w-[calc((100%-0.5rem)/3)] rounded-lg bg-white shadow-[0_1px_2px_rgba(0,0,0,0.06),0_2px_8px_rgba(0,0,0,0.04)] transition-transform duration-500 ${EASE}`}
            style={{
              transform: `translateX(${labTabs.findIndex((tab) => tab.id === activeTab) * 100}%)`,
            }}
          />
          {labTabs.map((tab) => {
            const selected = tab.id === activeTab;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                id={`${tabsId}-${tab.id}-tab`}
                aria-selected={selected}
                aria-controls={`${tabsId}-${tab.id}-panel`}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={(event) => {
                  if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
                  const index = labTabs.findIndex((item) => item.id === activeTab);
                  const delta = event.key === "ArrowRight" ? 1 : -1;
                  const next = labTabs[(index + delta + labTabs.length) % labTabs.length];
                  setActiveTab(next.id);
                  document.getElementById(`${tabsId}-${next.id}-tab`)?.focus();
                }}
                className={`relative z-10 rounded-lg px-2 py-2 text-xs font-semibold transition-colors duration-300 ${EASE} focus-visible:outline-2 focus-visible:outline-blue-500 ${
                  selected ? "text-[#1D1D1F]" : "text-slate-500 hover:text-[#1D1D1F]"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="mt-6">
          {activeTab === "sensitivity" && (
            <div
              role="tabpanel"
              id={`${tabsId}-sensitivity-panel`}
              aria-labelledby={`${tabsId}-sensitivity-tab`}
              className="grid gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]"
            >
              <div>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-xs font-medium text-slate-500">Simulated USD/INR rate</p>
                    <p className="mt-1 text-3xl font-semibold tracking-tight tabular-nums">
                      ₹{sensitivityRate.toFixed(2)}
                    </p>
                  </div>
                  <FitBadge within={withinBudget} />
                </div>
                <div className="relative mt-5">
                  {breakevenOnSlider && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute -top-1 h-5 w-px border-l border-dashed border-amber-500"
                      style={{ left: `${breakevenPosition}%` }}
                    />
                  )}
                  <input
                    type="range"
                    min={minRate}
                    max={maxRate}
                    step="0.05"
                    value={sensitivityRate}
                    onChange={(event) => setSensitivityRate(Number(event.target.value))}
                    aria-label="Simulated USD to INR exchange rate"
                    aria-valuetext={`₹${sensitivityRate.toFixed(2)} per USD`}
                    className="relative w-full accent-blue-600"
                  />
                </div>
                <div className="mt-1 flex justify-between text-[10px] text-slate-400 tabular-nums">
                  <span>₹{minRate.toFixed(2)}</span>
                  {breakevenOnSlider && (
                    <span className="text-amber-700">Breakeven ₹{breakeven.toFixed(4)}</span>
                  )}
                  <span>₹{maxRate.toFixed(2)}</span>
                </div>
              </div>
              <div className="grid grid-cols-2 content-start gap-4 rounded-xl bg-[#F5F5F7] p-4">
                <Stat label="Simulated cost">{formatINR(simulatedCost)}</Stat>
                <div className="text-right">
                  <p className="text-[11px] text-slate-500">Budget variance</p>
                  <p className="mt-0.5 text-sm font-semibold">
                    <VarianceText variance={budgetVariance} within={withinBudget} />
                  </p>
                </div>
                <div className="col-span-2 border-t border-black/[0.06] pt-3">
                  <UtilizationBar cost={simulatedCost} budget={result.budget_inr} />
                </div>
              </div>
            </div>
          )}

          {activeTab === "tranche" && (
            <div
              role="tabpanel"
              id={`${tabsId}-tranche-panel`}
              aria-labelledby={`${tabsId}-tranche-tab`}
              className="grid gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]"
            >
              <div>
                <div className="mb-2 flex items-center justify-between gap-3">
                  <p className="text-xs font-medium text-slate-500">
                    Invoice share paid on Date A
                  </p>
                  <span className="text-sm font-semibold tabular-nums">
                    {dateAShare}% A · {100 - dateAShare}% B
                  </span>
                </div>
                <Segmented
                  options={trancheOptions}
                  value={dateAShare}
                  onChange={setDateAShare}
                  ariaLabel="Tranche split presets"
                />
                <input
                  type="range"
                  min="0"
                  max="100"
                  step="1"
                  value={dateAShare}
                  onChange={(event) => setDateAShare(Number(event.target.value))}
                  aria-label="Percentage paid on Date A"
                  aria-valuetext={`${dateAShare}% on Date A`}
                  className="mt-4 w-full accent-blue-600"
                />
                <div className="flex justify-between text-[10px] text-slate-400 tabular-nums">
                  <span>0% Date A</span>
                  <span>100% Date A</span>
                </div>
                <p
                  className={`mt-4 rounded-xl p-3 text-xs leading-relaxed ${
                    minimumCheaperDateShare === null
                      ? "bg-[#F5F5F7] text-slate-600"
                      : "border border-amber-200/70 bg-amber-50 text-amber-900"
                  }`}
                >
                  {minimumCheaperDateShare === null ? (
                    "No split changes budget fit at the active spread."
                  ) : (
                    <>
                      At least{" "}
                      <span className="font-semibold tabular-nums">
                        {minimumCheaperDateShare}%
                      </span>{" "}
                      must be paid on the cheaper {cheaperDateLabel} to stay within budget.
                    </>
                  )}
                </p>
              </div>
              <div className="grid grid-cols-2 content-start gap-4 rounded-xl bg-[#F5F5F7] p-4">
                <Stat label="Blended rate">₹{blendedRate.toFixed(4)} / USD</Stat>
                <Stat label="Total INR cost" align="right">
                  {formatINR(trancheCost)}
                </Stat>
                <div>
                  <p className="text-[11px] text-slate-500">Budget variance</p>
                  <p className="mt-0.5 text-sm font-semibold">
                    <VarianceText variance={trancheVariance} within={trancheWithinBudget} />
                  </p>
                </div>
                <div className="flex items-end justify-end">
                  <FitBadge within={trancheWithinBudget} />
                </div>
                <div className="col-span-2 border-t border-black/[0.06] pt-3">
                  <UtilizationBar cost={trancheCost} budget={result.budget_inr} />
                </div>
              </div>
            </div>
          )}

          {activeTab === "carry" && (
            <div
              role="tabpanel"
              id={`${tabsId}-carry-panel`}
              aria-labelledby={`${tabsId}-carry-tab`}
              className="grid gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]"
            >
              <div>
                <p className="mb-2 text-xs font-medium text-slate-500">
                  INR cash-carry yield (annualised)
                </p>
                <Segmented
                  options={carryOptions}
                  value={carryYieldPct}
                  onChange={setCarryYieldPct}
                  ariaLabel="Cash-carry yield"
                />
                <p className="mt-4 text-xs leading-relaxed text-slate-500">
                  Carry is earned on the earlier-date INR outlay over the calendar days between the
                  two effective rate dates, then netted against the absolute FX cost gap.
                </p>
              </div>
              <div className="flex flex-col gap-2.5 rounded-xl bg-[#F5F5F7] p-4 text-xs">
                <div className="flex justify-between gap-3">
                  <span className="text-slate-500">Effective-date gap</span>
                  <span className="font-medium tabular-nums">
                    {daysBetweenEffectiveDates} calendar days
                  </span>
                </div>
                {carryYieldPct > 0 && daysBetweenEffectiveDates > 0 ? (
                  <>
                    <div className="flex justify-between gap-3">
                      <span className="text-slate-500">Earlier-date cost</span>
                      <span className="font-medium tabular-nums">{formatINR(earlierCost)}</span>
                    </div>
                    <div className="flex justify-between gap-3">
                      <span className="text-slate-500">
                        Estimated carry (<span className="tabular-nums">{carryYieldPct}%</span>{" "}
                        p.a.)
                      </span>
                      <span className="font-medium tabular-nums">{formatINR(cashCarry)}</span>
                    </div>
                    <div className="flex items-baseline justify-between gap-3 border-t border-black/[0.06] pt-2.5">
                      <span className="text-slate-500">Net economic timing impact</span>
                      <span className="text-base font-semibold tabular-nums">
                        {formatINR(netTimingImpact)}
                      </span>
                    </div>
                    <p className="text-[10px] leading-relaxed text-slate-400 tabular-nums">
                      Absolute FX cost gap {formatINR(absoluteCostGap)} less cash carry.
                    </p>
                  </>
                ) : (
                  <p className="leading-relaxed text-slate-500">
                    No carry applied; select a positive yield with dates more than 0 days apart.
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

/* ---------- Page ---------- */

const inputClass = `w-full rounded-xl border border-transparent bg-[#F5F5F7] px-3.5 py-2.5 text-sm font-medium text-[#1D1D1F] tabular-nums outline-none transition-[background-color,border-color,box-shadow] duration-300 ${EASE} hover:bg-[#EFEFF2] focus:border-blue-500/60 focus:bg-white focus:shadow-[0_0_0_4px_rgba(37,99,235,0.12)]`;

function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 flex items-baseline justify-between text-xs">
        <span className="font-medium text-slate-600">{label}</span>
        {hint && <span className="text-[10px] text-slate-400">{hint}</span>}
      </label>
      {children}
    </div>
  );
}

export default function InvoiceExposurePage() {
  // Form state (initialized to a demo case where payment date flips budget fit)
  const [invoiceUsd, setInvoiceUsd] = useState<string>("10000");
  const [budgetInr, setBudgetInr] = useState<string>("860000");
  const [dateA, setDateA] = useState<string>("2025-01-02");
  const [dateB, setDateB] = useState<string>("2025-02-05");

  // UI & API state
  const [result, setResult] = useState<ReplayResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [serverWaking, setServerWaking] = useState<boolean>(true);
  const [healthError, setHealthError] = useState<boolean>(false);
  const [healthRetryAttempt, setHealthRetryAttempt] = useState(0);
  const simulationRequestId = useRef(0);

  // Extra AI Feature: Raw Invoice Text Extractor state
  const [rawInvoice, setRawInvoice] = useState<string>("");
  const [extracting, setExtracting] = useState<boolean>(false);
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [activePreset, setActivePreset] = useState<
    "budget_flip" | "weekend_fallback" | "market_holiday" | null
  >(null);
  const [expandedDemo, setExpandedDemo] = useState<
    "budget_flip" | "weekend_fallback" | "market_holiday" | null
  >(null);

  useEffect(() => {
    let cancelled = false;
    let retryTimeout: ReturnType<typeof setTimeout> | undefined;
    let activeController: AbortController | null = null;
    const deadline = Date.now() + HEALTH_STARTUP_TIMEOUT_MS;

    const checkServerHealth = async () => {
      const controller = new AbortController();
      activeController = controller;
      const requestTimeout = setTimeout(
        () => controller.abort(),
        HEALTH_CHECK_TIMEOUT_MS,
      );

      try {
        const response = await fetch(`${API_BASE_URL}/health`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error("Health check failed.");
        }

        if (!cancelled) {
          setServerWaking(false);
          setHealthError(false);
        }
      } catch {
        if (cancelled) return;
        if (Date.now() >= deadline) {
          setServerWaking(false);
          setHealthError(true);
          return;
        }

        retryTimeout = setTimeout(
          () => void checkServerHealth(),
          Math.min(HEALTH_RETRY_INTERVAL_MS, deadline - Date.now()),
        );
      } finally {
        clearTimeout(requestTimeout);
        if (activeController === controller) activeController = null;
      }
    };

    void checkServerHealth();
    return () => {
      cancelled = true;
      if (retryTimeout !== undefined) clearTimeout(retryTimeout);
      activeController?.abort();
    };
  }, [healthRetryAttempt]);

  const clearCurrentScenario = () => {
    simulationRequestId.current += 1;
    setResult(null);
    setError(null);
    setLoading(false);
  };

  const runSimulation = async (
    usd = invoiceUsd,
    budget = budgetInr,
    dA = dateA,
    dB = dateB,
  ) => {
    const requestId = ++simulationRequestId.current;
    setResult(null);
    setError(null);
    const today = new Date().toISOString().slice(0, 10);
    const invoiceAmount = Number(usd);
    const budgetAmount = Number(budget);

    if (!Number.isFinite(invoiceAmount) || invoiceAmount <= 0) {
      setError("Invoice amount must be greater than zero.");
      setLoading(false);
      return;
    }
    if (!Number.isFinite(budgetAmount) || budgetAmount <= 0) {
      setError("Total budget must be greater than zero.");
      setLoading(false);
      return;
    }

    for (const [label, selectedDate] of [
      ["Payment date A", dA],
      ["Payment date B", dB],
    ]) {
      if (!selectedDate) {
        setError(`${label} is required.`);
        setLoading(false);
        return;
      }
      if (selectedDate < FIRST_RATE_DATE) {
        setError(
          `${label} must be on or after January 4, 1999, when Frankfurter FX history begins.`,
        );
        setLoading(false);
        return;
      }
      if (selectedDate > today) {
        setError(`${label} cannot be in the future.`);
        setLoading(false);
        return;
      }
    }
    if (dA === dB) {
      setError("Choose two different payment dates to compare FX exposure.");
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/replay`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          invoice_usd: parseFloat(usd),
          budget_inr: parseFloat(budget),
          date_a: dA,
          date_b: dB,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(
          getApiErrorMessage(data.detail, "Failed to fetch FX replay."),
        );
      }
      if (requestId === simulationRequestId.current) setResult(data);
    } catch (err: unknown) {
      if (requestId === simulationRequestId.current) {
        setError(err instanceof Error ? err.message : "Unexpected error occurred.");
      }
    } finally {
      if (requestId === simulationRequestId.current) setLoading(false);
    }
  };

  // One-click presets demonstrating FX and budget edge cases
  const applyPreset = (
    type: "budget_flip" | "weekend_fallback" | "market_holiday",
  ) => {
    setActivePreset(type);
    if (type === "budget_flip") {
      // Jan 2, 2025 (~85.75 INR/USD -> ₹8,57,500 Under Budget) vs Feb 5, 2025 (~87.45 INR/USD -> ₹8,74,500 Over Budget)
      setInvoiceUsd("10000");
      setBudgetInr("865000");
      setDateA("2025-01-02");
      setDateB("2025-02-05");
      runSimulation("10000", "865000", "2025-01-02", "2025-02-05");
    } else if (type === "weekend_fallback") {
      // Sunday Nov 29, 2026 -> rolls back to Friday Nov 27, 2026
      setInvoiceUsd("15000");
      setBudgetInr("1395000");
      setDateA("2026-11-25");
      setDateB("2026-11-29");
      runSimulation("15000", "1395000", "2026-11-25", "2026-11-29");
    } else {
      // Christmas Day is a market holiday; Frankfurter should roll back to Dec 24.
      setInvoiceUsd("10000");
      setBudgetInr("920000");
      setDateA("2026-12-24");
      setDateB("2026-12-25");
      runSimulation("10000", "920000", "2026-12-24", "2026-12-25");
    }
  };

  const handleExtractInvoice = async () => {
    if (!rawInvoice.trim()) return;
    clearCurrentScenario();
    const requestId = simulationRequestId.current;
    setExtracting(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/extract-invoice`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ raw_text: rawInvoice }),
      });
      const body: unknown = await res.json();
      if (!res.ok) {
        const detail =
          typeof body === "object" && body !== null && "detail" in body
            ? body.detail
            : undefined;
        throw new Error(
          getApiErrorMessage(detail, "Could not parse invoice text. Check the backend."),
        );
      }

      const data = body as InvoiceExtractResponse;
      if (requestId === simulationRequestId.current) {
        if (data.invoice_usd !== undefined) setInvoiceUsd(String(data.invoice_usd));
        if (data.suggested_budget_inr !== undefined) {
          setBudgetInr(String(data.suggested_budget_inr));
        }
        if (data.date_a !== undefined) setDateA(data.date_a);
        if (data.date_b !== undefined) setDateB(data.date_b);
      }
    } catch (err: unknown) {
      if (requestId === simulationRequestId.current) {
        setError(
          err instanceof Error
            ? err.message
            : "Could not parse invoice text. Check the backend.",
        );
      }
    } finally {
      setExtracting(false);
    }
  };

  const retryServerHealth = () => {
    setServerWaking(true);
    setHealthError(false);
    setHealthRetryAttempt((attempt) => attempt + 1);
  };

  const presets = [
    { id: "budget_flip" as const, number: 1, description: "Budget-Flipping Dates" },
    { id: "weekend_fallback" as const, number: 2, description: "Sunday Weekend Fallback" },
    { id: "market_holiday" as const, number: 3, description: "Christmas Market Holiday" },
  ];

  return (
    <main className="min-h-screen bg-[#F5F5F7] px-4 py-10 font-sans text-[#1D1D1F] antialiased sm:px-8 sm:py-14">
      <div className="mx-auto flex max-w-6xl flex-col gap-8">
        {serverWaking && (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center gap-2 rounded-xl border border-amber-200/70 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800"
          >
            <span
              aria-hidden="true"
              className="h-3 w-3 animate-spin rounded-full border-2 border-amber-300 border-t-amber-800"
            />
            Waking the server, about 30 seconds on the first visit.
          </div>
        )}
        {healthError && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200/70 bg-red-50 px-3 py-2 text-xs text-red-800"
          >
            <span>
              We couldn&apos;t reach the backend. It may still be starting; please try again.
            </span>
            <button
              type="button"
              onClick={retryServerHealth}
              className="rounded-lg border border-red-300 px-3 py-1.5 font-semibold hover:bg-red-100 focus-visible:outline-2 focus-visible:outline-red-600"
            >
              Try again
            </button>
          </div>
        )}
        {/* Header */}
        <header className="flex flex-col justify-between gap-5 md:flex-row md:items-end">
          <div className="max-w-2xl">
            <p className="text-xs font-semibold uppercase tracking-[0.12em] text-blue-600">
              Udbhav 2026 · Finance PS1 · Problem: INR-USD Invoice Exposure Replay
            </p>
            <h1 className="mt-2 text-balance text-3xl font-semibold tracking-tight sm:text-4xl">
              Invoice Replay
            </h1>
            <p className="mt-2 text-pretty text-sm leading-relaxed text-slate-500 sm:text-base">
              See what an old exchange rate would have done to your invoice.
            </p>
          </div>

          <div className="flex flex-wrap gap-2" aria-label="Demo presets">
            {presets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => {
                  setExpandedDemo((current) => current === preset.id ? null : preset.id);
                  applyPreset(preset.id);
                }}
                aria-pressed={activePreset === preset.id}
                aria-expanded={expandedDemo === preset.id}
                aria-label={`Demo ${preset.number}: ${preset.description}`}
                title={`Demo ${preset.number}: ${preset.description}`}
                className={`group inline-flex items-center gap-0 overflow-hidden rounded-full border px-3.5 py-2 text-xs font-medium transition-[background-color,border-color,color,transform] duration-300 ${EASE} active:scale-[0.97] ${
                  activePreset === preset.id
                    ? "border-[#1D1D1F] bg-[#1D1D1F] text-white"
                    : "border-black/[0.08] bg-white text-[#1D1D1F] hover:border-black/[0.16]"
                }`}
              >
                <span className="shrink-0">Demo {preset.number}</span>
                <span
                  aria-hidden="true"
                  className={`overflow-hidden whitespace-nowrap transition-[max-width,margin,opacity] duration-300 ${
                    expandedDemo === preset.id
                      ? "ml-2 max-w-56 opacity-100"
                      : "ml-0 max-w-0 opacity-0 group-hover:ml-2 group-hover:max-w-56 group-hover:opacity-100 group-focus-visible:ml-2 group-focus-visible:max-w-56 group-focus-visible:opacity-100"
                  }`}
                >
                  {preset.description}
                </span>
              </button>
            ))}
          </div>
        </header>

        {/* Input workspace */}
        <section className={SURFACE} aria-labelledby="inputs-title">
          <h2 id="inputs-title" className="sr-only">
            Invoice inputs
          </h2>

          {/* Gemini auto-fill drawer */}
          <div className="border-b border-black/[0.06]">
            <button
              type="button"
              onClick={() => setDrawerOpen((open) => !open)}
              aria-expanded={drawerOpen}
              aria-controls="autofill-drawer"
              className={`flex w-full items-center justify-between gap-3 rounded-t-2xl px-6 py-3.5 text-left transition-colors duration-300 ${EASE} hover:bg-[#FBFBFD]`}
            >
              <span className="flex items-center gap-2.5 text-xs">
                <span className="rounded-md bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
                  Gemini
                </span>
                <span className="font-medium text-[#1D1D1F]">Auto-fill from raw invoice text</span>
                <span className="hidden text-slate-400 sm:inline">
                  Optional · paste a supplier snippet
                </span>
              </span>
              <svg
                aria-hidden="true"
                viewBox="0 0 16 16"
                className={`h-4 w-4 text-slate-400 transition-transform duration-500 ${EASE} ${
                  drawerOpen ? "rotate-180" : ""
                }`}
              >
                <path
                  d="M4 6l4 4 4-4"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
            <div
              id="autofill-drawer"
              className={`grid transition-[grid-template-rows] duration-500 ${EASE} ${
                drawerOpen ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
              }`}
            >
              <div className="overflow-hidden" inert={!drawerOpen}>
                <div className="flex flex-col items-stretch gap-3 px-6 pb-4 sm:flex-row sm:items-start">
                  <label htmlFor="raw-invoice" className="sr-only">
                    Raw invoice text
                  </label>
                  <textarea
                    id="raw-invoice"
                    rows={3}
                    value={rawInvoice}
                    onChange={(e) => {
                      clearCurrentScenario();
                      setRawInvoice(e.target.value);
                    }}
                    placeholder="Include invoice amount, invoice date, payment terms (e.g. Net 30), and budget if known."
                    className={`${inputClass} min-h-20 flex-1 resize-y`}
                  />
                  <div className="flex shrink-0 gap-2 sm:flex-col">
                    <button
                      type="button"
                      onClick={() => {
                        clearCurrentScenario();
                        setRawInvoice(SAMPLE_INVOICE_TEXT);
                      }}
                      disabled={extracting}
                      className={`whitespace-nowrap rounded-xl border border-black/[0.08] bg-white px-3 py-2.5 text-xs font-medium text-[#1D1D1F] transition-colors duration-300 ${EASE} hover:border-black/[0.16] disabled:opacity-40`}
                    >
                      Use sample
                    </button>
                    <button
                      type="button"
                      onClick={handleExtractInvoice}
                      disabled={extracting || !rawInvoice.trim()}
                      className={`whitespace-nowrap rounded-xl bg-[#1D1D1F] px-4 py-2.5 text-xs font-medium text-white transition-[background-color,opacity] duration-300 ${EASE} hover:bg-black disabled:opacity-40`}
                    >
                      {extracting ? "Extracting…" : "Auto-Fill with Gemini"}
                    </button>
                  </div>
                </div>
                <p className="px-6 pb-4 text-[11px] leading-relaxed text-slate-500">
                  Gemini only fills Pydantic-validated fields. Review them, then click Replay
                  Exposure to run the FX calculations.
                </p>
              </div>
            </div>
          </div>

          <form
            className="p-6"
            onSubmit={(event) => {
              event.preventDefault();
              setActivePreset(null);
              runSimulation();
            }}
          >
            <div className="grid gap-6 lg:grid-cols-2 lg:gap-0">
              <fieldset className="lg:pr-6">
                <legend className={`${EYEBROW} mb-3`}>Invoice</legend>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field id="invoice-usd" label="Supplier invoice" hint="USD">
                    <input
                      id="invoice-usd"
                      type="number"
                      inputMode="decimal"
                      value={invoiceUsd}
                      onChange={(e) => {
                        clearCurrentScenario();
                        setInvoiceUsd(e.target.value);
                      }}
                      className={inputClass}
                    />
                  </Field>
                  <Field id="budget-inr" label="Allocated budget" hint="INR">
                    <input
                      id="budget-inr"
                      type="number"
                      inputMode="decimal"
                      value={budgetInr}
                      onChange={(e) => {
                        clearCurrentScenario();
                        setBudgetInr(e.target.value);
                      }}
                      className={inputClass}
                    />
                  </Field>
                </div>
              </fieldset>
              <fieldset className="lg:border-l lg:border-black/[0.06] lg:pl-6">
                <legend className={`${EYEBROW} mb-3`}>Payment dates</legend>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field id="date-a" label="Payment date A">
                    <input
                      id="date-a"
                      type="date"
                      value={dateA}
                      onChange={(e) => {
                        clearCurrentScenario();
                        setDateA(e.target.value);
                      }}
                      className={inputClass}
                    />
                  </Field>
                  <Field id="date-b" label="Payment date B">
                    <input
                      id="date-b"
                      type="date"
                      value={dateB}
                      onChange={(e) => {
                        clearCurrentScenario();
                        setDateB(e.target.value);
                      }}
                      className={inputClass}
                    />
                  </Field>
                </div>
              </fieldset>
            </div>

            <div className="mt-6 flex flex-col-reverse gap-4 border-t border-black/[0.06] pt-5 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="text-xs leading-relaxed text-slate-500">
                  Source: Central Bank Reference Rates via Frankfurter API · Weekend/Holiday
                  Fallback: Prior Business Day
                </p>
                {loading && (
                  <p
                    role="status"
                    aria-live="polite"
                    className="mt-2 flex items-center gap-2 text-xs font-medium text-blue-700"
                  >
                    <span
                      aria-hidden="true"
                      className="h-3 w-3 animate-spin rounded-full border-2 border-blue-200 border-t-blue-700"
                    />
                    Fetching FX data and waiting for AI Treasury insights…
                  </p>
                )}
              </div>
              <button
                type="submit"
                disabled={loading}
                className={`shrink-0 rounded-xl bg-blue-600 px-6 py-2.5 text-sm font-medium text-white shadow-[0_1px_2px_rgba(37,99,235,0.3)] transition-[background-color,transform,opacity] duration-300 ${EASE} hover:bg-blue-700 active:scale-[0.98] disabled:opacity-50`}
              >
                {loading ? "Replaying…" : "Replay Exposure"}
              </button>
            </div>

            {error && (
              <div
                role="alert"
                className="mt-4 rounded-xl border border-red-200/70 bg-red-50 p-3 text-xs font-medium text-red-700"
              >
                {error}
              </div>
            )}
          </form>
        </section>

        {/* Results Dashboard */}
        {result && (
          <>
            {/* KPI strip */}
            {result.scenario_a.effective_date === result.scenario_b.effective_date && (
              <div
                role="status"
                className="rounded-xl border border-blue-200/70 bg-blue-50 px-4 py-3 text-sm text-blue-800"
              >
                Both payment dates use the same available FX rate date (
                {result.scenario_a.effective_date}), so their converted costs match and the
                difference is ₹0.00.
              </div>
            )}
            <section className="grid gap-4 md:grid-cols-3" aria-label="Key results">
              <div className={`${SURFACE} p-5`}>
                <p className="text-xs text-slate-500">Cost difference (B − A)</p>
                <p className="mt-2 text-2xl font-semibold tracking-tight tabular-nums">
                  {result.cost_difference_inr > 0 ? "+" : ""}
                  {formatINR(result.cost_difference_inr)}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  FX move{" "}
                  <span className="font-medium text-[#1D1D1F] tabular-nums">
                    {result.rate_change_pct > 0 ? "+" : ""}
                    {formatPercent(result.rate_change_pct)}%
                  </span>{" "}
                  on {formatUSD(result.invoice_usd)}
                </p>
              </div>

              <div className={`${SURFACE} p-5`}>
                <p className="flex items-center gap-2 text-xs text-slate-500">
                  <span
                    aria-hidden="true"
                    className="w-4 border-t-2 border-dashed border-amber-500"
                  />
                  Breakeven USD/INR rate
                </p>
                <p className="mt-2 text-2xl font-semibold tracking-tight tabular-nums">
                  ₹{result.breakeven_rate.toFixed(4)}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Max rate before breaching{" "}
                  <span className="tabular-nums">{formatINR(result.budget_inr)}</span>
                </p>
              </div>

              <div className={`${SURFACE} p-5`}>
                <p className="text-xs text-slate-500">Budget compliance flip</p>
                <p className="mt-2 text-2xl font-semibold tracking-tight">
                  {result.budget_status_flipped ? "Yes — Date Flips Fit" : "No Change in Fit"}
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500">
                  <span className="font-semibold">A</span>
                  <FitBadge within={result.scenario_a.within_budget} size="sm" />
                  <span aria-hidden="true" className="text-slate-300">
                    →
                  </span>
                  <span className="font-semibold">B</span>
                  <FitBadge within={result.scenario_b.within_budget} size="sm" />
                </div>
              </div>
            </section>

            {/* Side-by-Side Scenario Cards */}
            <section className="grid gap-4 md:grid-cols-2" aria-label="Payment scenarios">
              {[result.scenario_a, result.scenario_b].map((scen) => (
                <ScenarioCard key={scen.label} scenario={scen} budget={result.budget_inr} />
              ))}
            </section>

            {result.trend_series.length > 0 && (
              <FxTrendChart
                trendSeries={result.trend_series}
                breakevenRate={result.breakeven_rate}
                scenarioA={result.scenario_a}
                scenarioB={result.scenario_b}
              />
            )}

            <TreasuryLab
              key={`${result.invoice_usd}-${result.budget_inr}-${result.scenario_a.inr_per_usd}-${result.scenario_b.inr_per_usd}`}
              result={result}
            />

            {/* AI Treasury Copilot Panel */}
            <section className={`${SURFACE} p-6`} aria-labelledby="ai-brief-title">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-blue-600">
                  AI Treasury &amp; Hedging Brief
                </p>
                <span className="rounded-full border border-black/[0.06] bg-[#F5F5F7] px-2.5 py-1 font-mono text-[11px] text-slate-600">
                  Model: {result.ai_insight.model_used}
                </span>
              </div>
              <div className="mt-4 grid gap-6 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
                <div>
                  <h3
                    id="ai-brief-title"
                    className="text-pretty text-lg font-semibold tracking-tight"
                  >
                    {result.ai_insight.headline}
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-slate-600">
                    {result.ai_insight.variance_explanation}
                  </p>
                </div>
                <div className="rounded-xl bg-[#F5F5F7] p-4">
                  <p className="mb-2 text-xs font-medium text-slate-500">Hedging moves</p>
                  <ul className="flex flex-col gap-2">
                    {result.ai_insight.hedging_recommendations.map((rec, i) => (
                      <li key={i} className="flex items-start gap-2.5 text-sm leading-relaxed">
                        <span
                          aria-hidden="true"
                          className="mt-2 h-1 w-1 shrink-0 rounded-full bg-blue-600"
                        />
                        <span className="text-[#1D1D1F]">{rec}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </section>
          </>
        )}

        {/* Mandatory Hackathon AI Disclosure Footer */}
        <footer className="flex flex-col justify-between gap-2 border-t border-black/[0.08] pt-5 text-xs leading-relaxed text-slate-500 sm:flex-row">
          <p className="max-w-3xl">
            <strong className="font-semibold text-slate-600">Invoice Replay AI Disclosure:</strong>{" "}
            Python/FastAPI fetches historical rates and calculates the replay costs. Treasury
            commentary uses Google AI Studio (
            <code className="font-mono">gemini-helium</code> /{" "}
            <code className="font-mono">gemini-4-hydrogen</code> /{" "}
            <code className="font-mono">gemini-3.8-flash</code>); invoice extraction uses only{" "}
            <code className="font-mono">gemini-3.5-flash-lite</code>. Review extracted fields
            before running the replay.
          </p>
          <p className="shrink-0">Dev Tools: VS Code + GitHub Copilot, Gemini, Claude</p>
        </footer>
      </div>
    </main>
  );
}
