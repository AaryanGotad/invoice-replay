import asyncio
from datetime import date, timedelta

import pytest

from backend import main


class MockResponse:
    def __init__(self, status_code, payload):
        self.status_code = status_code
        self.payload = payload

    def json(self):
        return self.payload


class MockAsyncClient:
    def __init__(self, rates):
        self.rates = rates

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc_value, traceback):
        return False

    async def get(self, url, params, timeout):
        requested = url.rsplit("/", 1)[-1]
        if ".." in requested:
            return MockResponse(503, {})

        effective = date.fromisoformat(requested)
        while effective.weekday() >= 5:
            effective -= timedelta(days=1)

        rate = self.rates[effective.isoformat()]
        return MockResponse(
            200,
            {"date": effective.isoformat(), "rates": {"INR": rate}},
        )


@pytest.fixture
def mock_replay_dependencies(monkeypatch):
    def configure(rates):
        main.fx_rate_cache.clear()
        main.fx_rate_window_cache.clear()
        main._cached_window_point_count = 0
        main._last_cache_prune_date = date.today()
        monkeypatch.setattr(
            main.httpx,
            "AsyncClient",
            lambda: MockAsyncClient(rates),
        )

        async def fake_commentary(payload, fallback_insight):
            return fallback_insight

        monkeypatch.setattr(main, "generate_treasury_commentary", fake_commentary)

    return configure


def replay(rates, invoice_usd, budget_inr, date_a, date_b, configure):
    configure(rates)
    request = main.ReplayRequest(
        invoice_usd=invoice_usd,
        budget_inr=budget_inr,
        date_a=date_a,
        date_b=date_b,
    )
    return asyncio.run(main.replay_invoice_exposure(request))


def test_conversion_uses_mocked_rate(mock_replay_dependencies):
    result = replay(
        {"2025-01-02": 85.25, "2025-01-03": 86.0},
        1000,
        100000,
        "2025-01-02",
        "2025-01-03",
        mock_replay_dependencies,
    )

    assert result.scenario_a.converted_inr == 85250.0
    assert result.scenario_a.inr_per_usd == 85.25


def test_variance_is_budget_minus_converted_cost(mock_replay_dependencies):
    result = replay(
        {"2025-01-02": 85.25, "2025-01-03": 86.0},
        1000,
        90000,
        "2025-01-02",
        "2025-01-03",
        mock_replay_dependencies,
    )

    assert result.scenario_a.budget_variance_inr == 4750.0


def test_sunday_rate_rolls_back_to_friday(mock_replay_dependencies):
    result = replay(
        {"2026-11-25": 88.0, "2026-11-27": 89.0},
        1000,
        100000,
        "2026-11-25",
        "2026-11-29",
        mock_replay_dependencies,
    )

    assert result.scenario_b.requested_date == "2026-11-29"
    assert result.scenario_b.effective_date == "2026-11-27"
    assert result.scenario_b.is_fallback is True
    assert "prior business day 2026-11-27" in result.scenario_b.fallback_note


def test_budget_status_flips_when_one_date_exceeds_budget(mock_replay_dependencies):
    result = replay(
        {"2025-01-02": 85.0, "2025-01-03": 90.0},
        1000,
        87500,
        "2025-01-02",
        "2025-01-03",
        mock_replay_dependencies,
    )

    assert result.budget_status_flipped is True


def test_within_budget_flags_each_scenario(mock_replay_dependencies):
    result = replay(
        {"2025-01-02": 85.0, "2025-01-03": 90.0},
        1000,
        87500,
        "2025-01-02",
        "2025-01-03",
        mock_replay_dependencies,
    )

    assert result.scenario_a.within_budget is True
    assert result.scenario_b.within_budget is False
