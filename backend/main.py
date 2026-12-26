import asyncio
import logging
import os
import json
from collections import OrderedDict
from datetime import date, datetime, timedelta
from typing import Optional, List
import httpx
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, ValidationError
from openai import AsyncOpenAI, OpenAIError
from dotenv import load_dotenv

load_dotenv()

app = FastAPI(title="INR-USD Invoice Exposure Replay API")
logger = logging.getLogger(__name__)

# Allow configured frontend origins to call FastAPI
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        origin.strip()
        for origin in os.getenv("FRONTEND_ORIGINS", "http://localhost:3000").split(",")
        if origin.strip()
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

FRANKFURTER_BASE = "https://api.frankfurter.dev/v1"
# Keep recent history in memory; older dates continue to use Frankfurter.
FX_RATE_CACHE_DAYS = 5 * 365
FX_RATE_CACHE_MAX_ENTRIES = 2048
FX_RATE_WINDOW_CACHE_MAX_POINTS = 2048
FX_RATE_WINDOW_CACHE_MAX_WINDOWS = 16
GEMINI_REQUEST_TIMEOUT_SECONDS = 15.0
TREASURY_COMMENTARY_TIMEOUT_SECONDS = 20.0

# Google AI Studio OpenAI-compatible client (Free Tier)
gemini_client = AsyncOpenAI(
    api_key=os.getenv("GEMINI_API_KEY", ""),
    base_url="https://generativelanguage.googleapis.com/v1beta/openai/",
    timeout=GEMINI_REQUEST_TIMEOUT_SECONDS,
    max_retries=0,
)


# ---------- Pydantic Schemas ----------
class ReplayRequest(BaseModel):
    invoice_usd: float = Field(..., gt=0, description="Invoice amount in USD")
    budget_inr: float = Field(..., gt=0, description="Available budget in INR")
    date_a: date = Field(..., description="First historical payment date (YYYY-MM-DD)")
    date_b: date = Field(..., description="Second historical payment date (YYYY-MM-DD)")


class ScenarioResult(BaseModel):
    label: str
    requested_date: str
    effective_date: str
    is_fallback: bool
    fallback_note: str
    inr_per_usd: float
    converted_inr: float
    budget_variance_inr: float  # Positive = under budget (surplus), Negative = over budget (deficit)
    within_budget: bool
    hand_calc_formula: str


class TrendPoint(BaseModel):
    date: str
    rate: float


class TreasuryAIInsight(BaseModel):
    headline: str
    variance_explanation: str
    hedging_recommendations: List[str]
    model_used: str


class ReplayResponse(BaseModel):
    invoice_usd: float
    budget_inr: float
    breakeven_rate: float
    scenario_a: ScenarioResult
    scenario_b: ScenarioResult
    cost_difference_inr: float  # Scenario B - Scenario A
    rate_change_pct: float
    budget_status_flipped: bool
    trend_series: List[TrendPoint]
    ai_insight: TreasuryAIInsight


class InvoiceExtractRequest(BaseModel):
    raw_text: str = Field(..., min_length=5)


# ---------- Helper Functions ----------
fx_rate_cache: OrderedDict[date, tuple[str, float]] = OrderedDict()
fx_rate_window_cache: OrderedDict[tuple[date, date], tuple[TrendPoint, ...]] = OrderedDict()
_cached_window_point_count = 0
_last_cache_prune_date = date.today()


def _prune_fx_rate_cache() -> date:
    global _cached_window_point_count, _last_cache_prune_date

    today = date.today()
    if today != _last_cache_prune_date:
        cutoff = today - timedelta(days=FX_RATE_CACHE_DAYS)
        for cached_date in list(fx_rate_cache):
            if cached_date < cutoff:
                del fx_rate_cache[cached_date]

        for window in list(fx_rate_window_cache):
            if window[0] < cutoff:
                cached_points = fx_rate_window_cache.pop(window)
                _cached_window_point_count -= len(cached_points)

        _last_cache_prune_date = today

    return today - timedelta(days=FX_RATE_CACHE_DAYS)


def _get_cached_fx_rate(target_date: date) -> Optional[tuple[str, float]]:
    _prune_fx_rate_cache()
    cached_rate = fx_rate_cache.get(target_date)
    if cached_rate is not None:
        fx_rate_cache.move_to_end(target_date)
    return cached_rate


def _cache_fx_rate(target_date: date, effective_date: str, rate: float) -> None:
    cutoff = _prune_fx_rate_cache()
    if target_date < cutoff:
        return

    fx_rate_cache[target_date] = (effective_date, rate)
    fx_rate_cache.move_to_end(target_date)
    while len(fx_rate_cache) > FX_RATE_CACHE_MAX_ENTRIES:
        fx_rate_cache.popitem(last=False)


def _get_cached_fx_rate_window(
    window: tuple[date, date],
) -> tuple[tuple[TrendPoint, ...], list[tuple[date, date]]]:
    _prune_fx_rate_cache()
    requested_start, requested_end = window
    covered_until = requested_start
    points_by_date: dict[date, TrendPoint] = {}
    used_windows = []
    missing_windows = []

    for cached_window in sorted(fx_rate_window_cache, key=lambda value: value[0]):
        cached_start, cached_end = cached_window
        if cached_end < covered_until:
            continue
        if cached_start > covered_until:
            missing_end = min(requested_end, cached_start - timedelta(days=1))
            missing_windows.append((covered_until, missing_end))
            covered_until = missing_end + timedelta(days=1)
            if covered_until > requested_end:
                break

        used_windows.append(cached_window)
        for point in fx_rate_window_cache[cached_window]:
            point_date = date.fromisoformat(point.date)
            if requested_start <= point_date <= requested_end:
                points_by_date[point_date] = point

        covered_until = max(covered_until, cached_end + timedelta(days=1))
        if covered_until > requested_end:
            break

    if covered_until <= requested_end:
        missing_windows.append((covered_until, requested_end))

    for used_window in used_windows:
        fx_rate_window_cache.move_to_end(used_window)

    cached_points = tuple(points_by_date[key] for key in sorted(points_by_date))
    return cached_points, missing_windows


def _cache_fx_rate_window(
    window: tuple[date, date],
    points: List[TrendPoint],
) -> None:
    global _cached_window_point_count

    cutoff = _prune_fx_rate_cache()
    if (
        window[0] < cutoff
        or len(points) > FX_RATE_WINDOW_CACHE_MAX_POINTS
    ):
        return

    previous_points = fx_rate_window_cache.pop(window, ())
    _cached_window_point_count -= len(previous_points)

    while fx_rate_window_cache and (
        len(fx_rate_window_cache) >= FX_RATE_WINDOW_CACHE_MAX_WINDOWS
        or _cached_window_point_count + len(points) > FX_RATE_WINDOW_CACHE_MAX_POINTS
    ):
        _, oldest_points = fx_rate_window_cache.popitem(last=False)
        _cached_window_point_count -= len(oldest_points)

    fx_rate_window_cache[window] = tuple(points)
    _cached_window_point_count += len(points)


async def fetch_historical_usd_inr(client: httpx.AsyncClient, target_date: date) -> tuple[str, float]:
    """
    Fetches USD->INR rate from Frankfurter.dev and returns (effective_date_str, rate).
    """
    if target_date > date.today():
        raise HTTPException(status_code=400, detail=f"Date {target_date} cannot be in the future.")

    cached_rate = _get_cached_fx_rate(target_date)
    if cached_rate is not None:
        return cached_rate

    url = f"{FRANKFURTER_BASE}/{target_date.isoformat()}"
    resp = await client.get(url, params={"base": "USD", "symbols": "INR"}, timeout=10.0)
    if resp.status_code != 200:
        raise HTTPException(
            status_code=400,
            detail=f"No exchange rate data available for {target_date.isoformat()} (rates start 1999-01-04).",
        )
    data = resp.json()
    effective_date = data["date"]
    rate = float(data["rates"]["INR"])
    _cache_fx_rate(target_date, effective_date, rate)
    return effective_date, rate


async def fetch_rate_window(client: httpx.AsyncClient, start_d: date, end_d: date) -> List[TrendPoint]:
    """Fetches daily USD->INR rates across the window around the two payment dates."""
    low = min(start_d, end_d) - timedelta(days=7)
    high = min(max(start_d, end_d) + timedelta(days=7), date.today())
    cached_points, missing_windows = _get_cached_fx_rate_window((low, high))
    points_by_date = {date.fromisoformat(point.date): point for point in cached_points}

    for missing_start, missing_end in missing_windows:
        url = f"{FRANKFURTER_BASE}/{missing_start.isoformat()}..{missing_end.isoformat()}"
        resp = await client.get(url, params={"base": "USD", "symbols": "INR"}, timeout=10.0)
        if resp.status_code != 200:
            return []

        rates_map = resp.json().get("rates", {})
        missing_points = [
            TrendPoint(date=day, rate=float(values["INR"]))
            for day, values in sorted(rates_map.items())
        ]
        for point in missing_points:
            point_date = date.fromisoformat(point.date)
            points_by_date[point_date] = point
            _cache_fx_rate(point_date, point.date, point.rate)
        _cache_fx_rate_window((missing_start, missing_end), missing_points)

    return [points_by_date[key] for key in sorted(points_by_date)]


def build_scenario(label: str, req_d: date, eff_d_str: str, rate: float, usd: float, budget: float) -> ScenarioResult:
    req_str = req_d.isoformat()
    is_fallback = req_str != eff_d_str
    if is_fallback:
        day_name = req_d.strftime("%A")
        fallback_note = (
            f"No FX reference rate published on {req_str} ({day_name}/market holiday). "
            f"Rolled back to prior business day {eff_d_str}."
        )
    else:
        fallback_note = f"Direct market observation published on {eff_d_str}."

    converted_inr = round(usd * rate, 2)
    variance_inr = round(budget - converted_inr, 2)
    within_budget = converted_inr <= budget
    formula = f"${usd:,.2f} × ₹{rate:.4f}/USD = ₹{converted_inr:,.2f}"

    return ScenarioResult(
        label=label,
        requested_date=req_str,
        effective_date=eff_d_str,
        is_fallback=is_fallback,
        fallback_note=fallback_note,
        inr_per_usd=rate,
        converted_inr=converted_inr,
        budget_variance_inr=variance_inr,
        within_budget=within_budget,
        hand_calc_formula=formula,
    )


async def generate_treasury_commentary(payload: dict) -> TreasuryAIInsight:
    """Calls Google AI Studio (free tier) with deterministic numbers grounded in prompt."""
    if not os.getenv("GEMINI_API_KEY"):
        return TreasuryAIInsight(
            headline="AI Commentary Offline (Set GEMINI_API_KEY)",
            variance_explanation="Deterministic FX calculations succeeded. Add a free Google AI Studio key in backend/.env to enable CFO commentary.",
            hedging_recommendations=["Lock forward rates when USD/INR approaches your breakeven rate."],
            model_used="none",
        )

    prompt = f"""
You are a senior corporate treasury analyst advising an Indian SME paying a USD supplier invoice.
Analyze ONLY the verified deterministic numbers below and return valid JSON matching this schema:
{{
  "headline": "1-sentence executive takeaway",
  "variance_explanation": "2-3 sentences explaining the INR cost difference, budget breach/savings, and comparison against the breakeven FX rate",
  "hedging_recommendations": ["actionable tip 1", "actionable tip 2", "actionable tip 3"]
}}

Verified Data:
- Invoice Amount: ${payload['invoice_usd']:,.2f} USD
- INR Budget: ₹{payload['budget_inr']:,.2f}
- Breakeven USD/INR Rate: ₹{payload['breakeven_rate']:.4f}
- Scenario A ({payload['scenario_a']['effective_date']}): Rate ₹{payload['scenario_a']['inr_per_usd']:.4f} -> Cost ₹{payload['scenario_a']['converted_inr']:,.2f} (Within budget: {payload['scenario_a']['within_budget']})
- Scenario B ({payload['scenario_b']['effective_date']}): Rate ₹{payload['scenario_b']['inr_per_usd']:.4f} -> Cost ₹{payload['scenario_b']['converted_inr']:,.2f} (Within budget: {payload['scenario_b']['within_budget']})
- Cost Delta (B - A): ₹{payload['cost_difference_inr']:,.2f} ({payload['rate_change_pct']:+.2f}%)
- Budget Status Flipped Between Dates: {payload['budget_status_flipped']}
"""
    fallback_insight = TreasuryAIInsight(
        headline="FX Exposure Computed Successfully",
        variance_explanation="External AI commentary was unavailable or timed out; deterministic FX calculations are available.",
        hedging_recommendations=["Review breakeven rate threshold before executing wire transfer."],
        model_used="fallback-deterministic",
    )

    async def request_commentary() -> TreasuryAIInsight:
        for model_id in ["gemini-helium", "gemini-4-hydrogen", "gemini-3.8-flash"]:
            try:
                completion = await gemini_client.chat.completions.create(
                    model=model_id,
                    messages=[{"role": "user", "content": prompt}],
                    response_format={"type": "json_object"},
                    temperature=0.2,
                )
                parsed = json.loads(completion.choices[0].message.content)
                return TreasuryAIInsight(
                    headline=parsed.get("headline", "FX Exposure Analysis"),
                    variance_explanation=parsed.get("variance_explanation", ""),
                    hedging_recommendations=parsed.get("hedging_recommendations", []),
                    model_used=model_id,
                )
            except (OpenAIError, json.JSONDecodeError, IndexError, TypeError, ValidationError) as exc:
                logger.warning("Gemini commentary request failed for %s: %s", model_id, exc)

        return fallback_insight

    try:
        return await asyncio.wait_for(
            request_commentary(),
            timeout=TREASURY_COMMENTARY_TIMEOUT_SECONDS,
        )
    except asyncio.TimeoutError:
        logger.warning(
            "Gemini commentary exceeded its %s-second deadline.",
            TREASURY_COMMENTARY_TIMEOUT_SECONDS,
        )
        return fallback_insight


# ---------- API Endpoints ----------
@app.get("/")
def read_root():
    return {"message": "Welcome to the INR USD Invoice Exposure Replay API!"}


@app.get("/health")
def health_check():
    return {"status": "ok"}


@app.post("/api/replay", response_model=ReplayResponse)
async def replay_invoice_exposure(req: ReplayRequest):
    async with httpx.AsyncClient() as client:
        (eff_a, rate_a), (eff_b, rate_b), trend_series = await asyncio.gather(
            fetch_historical_usd_inr(client, req.date_a),
            fetch_historical_usd_inr(client, req.date_b),
            fetch_rate_window(client, req.date_a, req.date_b),
        )

    scen_a = build_scenario("Scenario A", req.date_a, eff_a, rate_a, req.invoice_usd, req.budget_inr)
    scen_b = build_scenario("Scenario B", req.date_b, eff_b, rate_b, req.invoice_usd, req.budget_inr)

    cost_diff = round(scen_b.converted_inr - scen_a.converted_inr, 2)
    rate_change_pct = round(((rate_b - rate_a) / rate_a) * 100, 3)
    breakeven_rate = round(req.budget_inr / req.invoice_usd, 4)
    flipped = scen_a.within_budget != scen_b.within_budget

    summary_dict = {
        "invoice_usd": req.invoice_usd,
        "budget_inr": req.budget_inr,
        "breakeven_rate": breakeven_rate,
        "scenario_a": scen_a.model_dump(),
        "scenario_b": scen_b.model_dump(),
        "cost_difference_inr": cost_diff,
        "rate_change_pct": rate_change_pct,
        "budget_status_flipped": flipped,
    }

    ai_insight = await generate_treasury_commentary(summary_dict)

    return ReplayResponse(
        **summary_dict,
        trend_series=trend_series,
        ai_insight=ai_insight,
    )


@app.post("/api/extract-invoice")
async def extract_invoice_details(req: InvoiceExtractRequest):
    """Extra AI Feature: Extracts USD amount & dates from pasted raw invoice text."""
    prompt = f"""
Extract invoice details from this text into JSON with keys:
"invoice_usd" (float), "date_a" (YYYY-MM-DD), "date_b" (YYYY-MM-DD, due date or +30 days if missing), "suggested_budget_inr" (float, estimate at ~88 INR/USD if not stated).
Text: {req.raw_text}
"""
    completion = await gemini_client.chat.completions.create(
        model="gemini-helium",
        messages=[{"role": "user", "content": prompt}],
        response_format={"type": "json_object"},
        temperature=0.0,
    )
    return json.loads(completion.choices[0].message.content)