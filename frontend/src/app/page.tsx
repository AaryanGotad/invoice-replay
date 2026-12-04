"use client";

import React, { useState } from "react";
import FxTrendChart from "@/components/FxTrendChart";

// TypeScript interfaces matching FastAPI's Pydantic response models
interface ScenarioResult {
  label: string;
  requested_date: string;
  effective_date: string;
  is_fallback: boolean;
  fallback_note: string;
  inr_per_usd: number;
  converted_inr: number;
  budget_variance_inr: number;
  within_budget: boolean;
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
  invoice_usd: number;
  budget_inr: number;
  breakeven_rate: number;
  scenario_a: ScenarioResult;
  scenario_b: ScenarioResult;
  cost_difference_inr: number;
  rate_change_pct: number;
  budget_status_flipped: boolean;
  trend_series: TrendPoint[];
  ai_insight: TreasuryAIInsight;
}

const API_BASE = "http://localhost:8000";

const bankSpreads = [
  { value: 0, label: "0.0%", description: "Reference Rate" },
  { value: 1, label: "1.0%", description: "SME Bank Markup" },
  { value: 1.5, label: "1.5%", description: "Retail Wire Markup" },
];

function TreasurySensitivityCard({ result }: { result: ReplayResponse }) {
  const [selectedSpread, setSelectedSpread] = useState(0);
  const [sensitivityRate, setSensitivityRate] = useState(result.scenario_b.inr_per_usd);
  const minRate = Math.min(
    result.scenario_a.inr_per_usd,
    result.scenario_b.inr_per_usd,
  ) - 1.5;
  const maxRate = Math.max(
    result.scenario_a.inr_per_usd,
    result.scenario_b.inr_per_usd,
  ) + 1.5;
  const simulatedCost = result.invoice_usd * sensitivityRate;
  const budgetVariance = simulatedCost - result.budget_inr;
  const withinBudget = simulatedCost <= result.budget_inr;

  const formatINR = (value: number) =>
    new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency: "INR",
      maximumFractionDigits: 2,
    }).format(value);

  return (
    <section className="bg-white rounded-2xl p-5 border border-neutral-200/70">
      <div className="mb-4">
        <p className="text-xs font-semibold uppercase tracking-wider text-neutral-400">
          Interactive Treasury Sensitivity
        </p>
        <h2 className="mt-1 text-lg font-semibold tracking-tight text-[#1D1D1F]">
          Bank spread &amp; rate preview
        </h2>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <div>
          <p className="mb-2 text-xs font-medium text-neutral-500">
            Bank TT spread
          </p>
          <div
            className="flex flex-wrap gap-1.5 rounded-xl bg-[#F5F5F7] p-1"
            role="group"
            aria-label="Bank TT spread"
          >
            {bankSpreads.map((spread) => (
              <button
                key={spread.value}
                type="button"
                aria-pressed={selectedSpread === spread.value}
                onClick={() => setSelectedSpread(spread.value)}
                className={`flex-1 rounded-lg px-2.5 py-2 text-left transition ${
                  selectedSpread === spread.value
                    ? "bg-white text-[#1D1D1F] shadow-sm"
                    : "text-neutral-500 hover:text-neutral-800"
                }`}
              >
                <span className="block text-xs font-semibold">{spread.label}</span>
                <span className="mt-0.5 block text-[10px] leading-tight">
                  {spread.description}
                </span>
              </button>
            ))}
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2">
            {[
              { label: "Scenario A", scenario: result.scenario_a },
              { label: "Scenario B", scenario: result.scenario_b },
            ].map(({ label, scenario }) => {
              const previewRate =
                scenario.inr_per_usd * (1 + selectedSpread / 100);
              const previewCost = result.invoice_usd * previewRate;
              const previewWithinBudget = previewCost <= result.budget_inr;
              const flippedOverBudget =
                scenario.within_budget && !previewWithinBudget;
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
                  className="rounded-xl border border-neutral-100 bg-white p-3"
                >
                  <p className="text-[11px] font-medium text-neutral-500">
                    {label} preview
                  </p>
                  <p className="mt-1 text-sm font-semibold text-[#1D1D1F]">
                    ₹{previewRate.toFixed(4)} / USD
                  </p>
                  <p className="mt-0.5 text-xs text-neutral-500">
                    {formatINR(previewCost)}
                  </p>
                  <p
                    className={`mt-1 text-[10px] font-semibold ${
                      flippedOverBudget || !previewWithinBudget
                        ? "text-red-600"
                        : "text-emerald-600"
                    }`}
                  >
                    {status}
                  </p>
                </div>
              );
            })}
          </div>
        </div>

        <div className="rounded-xl bg-[#F5F5F7] p-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-medium text-neutral-500">
                Interactive USD/INR rate
              </p>
              <p className="mt-1 text-xl font-semibold tracking-tight text-[#1D1D1F]">
                ₹{sensitivityRate.toFixed(2)}
              </p>
            </div>
            <span
              className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                withinBudget
                  ? "bg-emerald-50 text-emerald-700"
                  : "bg-red-50 text-red-700"
              }`}
            >
              {withinBudget ? "Within Budget" : "Over Budget"}
            </span>
          </div>
          <input
            type="range"
            min={minRate}
            max={maxRate}
            step="0.05"
            value={sensitivityRate}
            onChange={(event) => setSensitivityRate(Number(event.target.value))}
            aria-label="Simulated USD to INR exchange rate"
            className="mt-4 w-full accent-blue-600"
          />
          <div className="mt-1 flex justify-between text-[10px] text-neutral-400">
            <span>₹{minRate.toFixed(2)}</span>
            <span>₹{maxRate.toFixed(2)}</span>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-3 border-t border-neutral-200 pt-3">
            <div>
              <p className="text-[11px] text-neutral-500">Simulated cost</p>
              <p className="mt-0.5 text-sm font-semibold text-[#1D1D1F]">
                {formatINR(simulatedCost)}
              </p>
            </div>
            <div>
              <p className="text-[11px] text-neutral-500">Budget variance</p>
              <p
                className={`mt-0.5 text-sm font-semibold ${
                  withinBudget ? "text-emerald-600" : "text-red-600"
                }`}
              >
                {budgetVariance === 0
                  ? "At budget"
                  : `${formatINR(Math.abs(budgetVariance))} ${
                      withinBudget ? "under" : "over"
                    }`}
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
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

  // Extra AI Feature: Raw Invoice Text Extractor state
  const [rawInvoice, setRawInvoice] = useState<string>("");
  const [extracting, setExtracting] = useState<boolean>(false);

  const formatINR = (val: number) =>
    new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency: "INR",
      maximumFractionDigits: 2,
    }).format(val);

  const runSimulation = async (
    usd = invoiceUsd,
    budget = budgetInr,
    dA = dateA,
    dB = dateB
  ) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/api/replay`, {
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
      if (!res.ok) throw new Error(data.detail || "Failed to fetch FX replay.");
      setResult(data);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Unexpected error occurred.");
    } finally {
      setLoading(false);
    }
  };

  // One-click presets demonstrating PS1 required edge cases
  const applyPreset = (type: "budget_flip" | "weekend_fallback") => {
    if (type === "budget_flip") {
      // Jan 2, 2025 (~85.75 INR/USD -> ₹8,57,500 Under Budget) vs Feb 5, 2025 (~87.45 INR/USD -> ₹8,74,500 Over Budget)
      setInvoiceUsd("10000");
      setBudgetInr("865000");
      setDateA("2025-01-02");
      setDateB("2025-02-05");
      runSimulation("10000", "865000", "2025-01-02", "2025-02-05");
    } else {
      // Sunday Nov 29, 2026 -> rolls back to Friday Nov 27, 2026
      setInvoiceUsd("15000");
      setBudgetInr("1395000");
      setDateA("2026-11-25");
      setDateB("2026-11-29");
      runSimulation("15000", "1395000", "2026-11-25", "2026-11-29");
    }
  };

  const handleExtractInvoice = async () => {
    if (!rawInvoice.trim()) return;
    setExtracting(true);
    try {
      const res = await fetch(`${API_BASE}/api/extract-invoice`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ raw_text: rawInvoice }),
      });
      const data = await res.json();
      if (data.invoice_usd) setInvoiceUsd(String(data.invoice_usd));
      if (data.suggested_budget_inr) setBudgetInr(String(data.suggested_budget_inr));
      if (data.date_a) setDateA(data.date_a);
      if (data.date_b) setDateB(data.date_b);
    } catch {
      setError("Could not parse invoice text. Check backend API key.");
    } finally {
      setExtracting(false);
    }
  };

  return (
    <main className="min-h-screen bg-[#F5F5F7] text-[#1D1D1F] py-10 px-4 sm:px-8 font-sans">
      <div className="max-w-6xl mx-auto space-y-8">
        {/* Header */}
        <header className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-blue-600">
              Udbhav 2026 · Finance PS1
            </p>
            <h1 className="text-3xl sm:text-4xl font-semibold tracking-tight mt-1">
              INR–USD Invoice Exposure Replay
            </h1>
            <p className="text-sm text-neutral-500 mt-1">
              Historical FX settlement simulator with missing-date fallback & AI Treasury Copilot
            </p>
          </div>

          {/* Rubric Demo Presets */}
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => applyPreset("budget_flip")}
              className="px-3.5 py-2 text-xs font-medium rounded-full bg-white border border-neutral-200 shadow-xs hover:bg-neutral-50 transition"
            >
              Demo 1: Budget-Flipping Dates
            </button>
            <button
              onClick={() => applyPreset("weekend_fallback")}
              className="px-3.5 py-2 text-xs font-medium rounded-full bg-white border border-neutral-200 shadow-xs hover:bg-neutral-50 transition"
            >
              Demo 2: Sunday Weekend Fallback
            </button>
          </div>
        </header>

        {/* Extra AI Feature: Paste Raw Invoice to Auto-Populate */}
        <section className="bg-white rounded-2xl p-5 shadow-xs border border-neutral-200/70">
          <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center">
            <input
              type="text"
              value={rawInvoice}
              onChange={(e) => setRawInvoice(e.target.value)}
              placeholder="AI Auto-Fill: Paste supplier invoice snippet (e.g., 'Invoice #882 for $12,500 USD issued 2026-10-15, due 2026-11-29')..."
              className="flex-1 text-sm px-4 py-2.5 rounded-xl bg-[#F5F5F7] border border-transparent focus:border-blue-500 focus:bg-white outline-none transition"
            />
            <button
              onClick={handleExtractInvoice}
              disabled={extracting}
              className="px-4 py-2.5 rounded-xl bg-neutral-900 text-white text-xs font-medium hover:bg-neutral-800 disabled:opacity-50 transition whitespace-nowrap"
            >
              {extracting ? "Extracting..." : "✨ Auto-Fill with Gemini"}
            </button>
          </div>
        </section>

        {/* Main Input Form */}
        <section className="bg-white rounded-2xl p-6 shadow-xs border border-neutral-200/70">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label className="block text-xs font-medium text-neutral-500 mb-1.5">
                Supplier Invoice (USD)
              </label>
              <input
                type="number"
                value={invoiceUsd}
                onChange={(e) => setInvoiceUsd(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F5F5F7] text-sm font-medium outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-neutral-500 mb-1.5">
                Allocated Budget (INR)
              </label>
              <input
                type="number"
                value={budgetInr}
                onChange={(e) => setBudgetInr(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F5F5F7] text-sm font-medium outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-neutral-500 mb-1.5">
                Payment Date A
              </label>
              <input
                type="date"
                value={dateA}
                onChange={(e) => setDateA(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F5F5F7] text-sm font-medium outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-neutral-500 mb-1.5">
                Payment Date B
              </label>
              <input
                type="date"
                value={dateB}
                onChange={(e) => setDateB(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F5F5F7] text-sm font-medium outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>

          <div className="mt-5 flex items-center justify-between">
            <p className="text-xs text-neutral-400">
              Source: Central Bank Reference Rates via Frankfurter API · Weekend/Holiday Fallback: Prior Business Day
            </p>
            <button
              onClick={() => runSimulation()}
              disabled={loading}
              className="px-6 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 disabled:opacity-50 transition shadow-xs"
            >
              {loading ? "Simulating..." : "Replay Exposure"}
            </button>
          </div>

          {error && (
            <div className="mt-4 p-3 rounded-xl bg-red-50 text-red-700 text-xs font-medium">
              {error}
            </div>
          )}
        </section>

        {/* Results Dashboard */}
        {result && (
          <>
            {/* Top Summary Banner */}
            <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="bg-white rounded-2xl p-5 border border-neutral-200/70">
                <p className="text-xs text-neutral-500">Cost Difference (B vs A)</p>
                <p
                  className={`text-2xl font-semibold mt-1 ${
                    result.cost_difference_inr > 0 ? "text-red-600" : "text-emerald-600"
                  }`}
                >
                  {result.cost_difference_inr > 0 ? "+" : ""}
                  {formatINR(result.cost_difference_inr)}
                </p>
                <p className="text-xs text-neutral-400 mt-1">
                  FX Move: {result.rate_change_pct > 0 ? "+" : ""}
                  {result.rate_change_pct}%
                </p>
              </div>

              <div className="bg-white rounded-2xl p-5 border border-neutral-200/70">
                <p className="text-xs text-neutral-500">Breakeven USD/INR Rate</p>
                <p className="text-2xl font-semibold mt-1">
                  ₹{result.breakeven_rate.toFixed(4)}
                </p>
                <p className="text-xs text-neutral-400 mt-1">
                  Max rate before breaching {formatINR(result.budget_inr)}
                </p>
              </div>

              <div className="bg-white rounded-2xl p-5 border border-neutral-200/70">
                <p className="text-xs text-neutral-500">Budget Compliance Flip</p>
                <p className="text-2xl font-semibold mt-1">
                  {result.budget_status_flipped ? "Yes — Date Flips Fit" : "No Change in Fit"}
                </p>
                <p className="text-xs text-neutral-400 mt-1">
                  {result.budget_status_flipped
                    ? "Payment timing determines budget breach"
                    : "Both dates land on same side of budget"}
                </p>
              </div>
            </section>

            <TreasurySensitivityCard
              key={`${result.invoice_usd}-${result.budget_inr}-${result.scenario_a.inr_per_usd}-${result.scenario_b.inr_per_usd}`}
              result={result}
            />

            {/* Side-by-Side Scenario Cards */}
            <section className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {[result.scenario_a, result.scenario_b].map((scen) => (
                <div
                  key={scen.label}
                  className="bg-white rounded-2xl p-6 border border-neutral-200/70 space-y-4"
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="text-xs font-semibold uppercase tracking-wider text-neutral-400">
                        {scen.label}
                      </span>
                      <h2 className="text-xl font-semibold mt-0.5">
                        Requested: {scen.requested_date}
                      </h2>
                    </div>
                    <span
                      className={`px-3 py-1 rounded-full text-xs font-semibold ${
                        scen.within_budget
                          ? "bg-emerald-50 text-emerald-700"
                          : "bg-red-50 text-red-700"
                      }`}
                    >
                      {scen.within_budget ? "Within Budget" : "Over Budget"}
                    </span>
                  </div>

                  {/* Fallback Badge */}
                  <div
                    className={`p-3 rounded-xl text-xs ${
                      scen.is_fallback
                        ? "bg-amber-50 text-amber-800 border border-amber-200/60"
                        : "bg-[#F5F5F7] text-neutral-600"
                    }`}
                  >
                    <span className="font-semibold">
                      Effective Rate Date: {scen.effective_date}
                    </span>{" "}
                    — {scen.fallback_note}
                  </div>

                  <div className="grid grid-cols-2 gap-4 pt-1">
                    <div>
                      <p className="text-xs text-neutral-500">INR per USD</p>
                      <p className="text-lg font-semibold">₹{scen.inr_per_usd.toFixed(4)}</p>
                    </div>
                    <div>
                      <p className="text-xs text-neutral-500">Converted Invoice Cost</p>
                      <p className="text-lg font-semibold">{formatINR(scen.converted_inr)}</p>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-neutral-100 flex items-center justify-between text-xs">
                    <span className="text-neutral-500">Budget Variance:</span>
                    <span
                      className={`font-semibold ${
                        scen.budget_variance_inr >= 0 ? "text-emerald-600" : "text-red-600"
                      }`}
                    >
                      {scen.budget_variance_inr >= 0
                        ? `${formatINR(scen.budget_variance_inr)} under budget`
                        : `${formatINR(Math.abs(scen.budget_variance_inr))} over budget`}
                    </span>
                  </div>

                  {/* Hand-Calculation Audit Verification */}
                  <div className="bg-[#F5F5F7] rounded-xl p-3 text-xs font-mono text-neutral-600">
                    Audit Formula: {scen.hand_calc_formula}
                  </div>
                </div>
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

            {/* AI Treasury Copilot Panel */}
            <section className="bg-white rounded-2xl p-6 border border-blue-200/70 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-blue-600">
                  ✨ AI Treasury & Hedging Brief
                </span>
                <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-blue-50 text-blue-700 font-mono">
                  Model: {result.ai_insight.model_used}
                </span>
              </div>
              <h3 className="text-lg font-semibold">{result.ai_insight.headline}</h3>
              <p className="text-sm text-neutral-600 leading-relaxed">
                {result.ai_insight.variance_explanation}
              </p>
              <ul className="space-y-1.5 pt-2">
                {result.ai_insight.hedging_recommendations.map((rec, i) => (
                  <li key={i} className="text-xs text-neutral-700 flex items-start gap-2">
                    <span className="text-blue-600 font-bold">•</span>
                    <span>{rec}</span>
                  </li>
                ))}
              </ul>
            </section>
          </>
        )}

        {/* Mandatory Hackathon AI Disclosure Footer */}
        <footer className="text-xs text-neutral-400 border-t border-neutral-200 pt-4 flex flex-col sm:flex-row justify-between gap-2">
          <p>
            <strong>AI Disclosure:</strong> Deterministic FX conversion & fallback logic engineered in Python/FastAPI; treasury narrative & invoice extraction powered via Google AI Studio (<code>gemini-4-hydrogen</code> / <code>gemini-3.8-flash</code>).
          </p>
          <p>Dev Tools: VS Code + GitHub Copilot, Gemini, Claude</p>
        </footer>
      </div>
    </main>
  );
}