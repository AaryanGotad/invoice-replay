import unittest
from datetime import date, timedelta
from unittest.mock import patch

from backend import main


class FakeResponse:
    status_code = 200

    def __init__(self, data):
        self.data = data

    def json(self):
        return self.data


class FakeClient:
    def __init__(self):
        self.calls = []

    async def get(self, url, params, timeout):
        self.calls.append(url)
        path = url.rsplit("/", 1)[-1]
        if ".." in path:
            start_text, end_text = path.split("..")
            current = date.fromisoformat(start_text)
            end = date.fromisoformat(end_text)
            rates = {}
            while current <= end:
                if current.weekday() < 5:
                    rates[current.isoformat()] = {"INR": self._rate_for(current)}
                current += timedelta(days=1)
            return FakeResponse({"rates": rates})

        requested = date.fromisoformat(path)
        effective = requested
        while effective.weekday() >= 5:
            effective -= timedelta(days=1)
        return FakeResponse(
            {"date": effective.isoformat(), "rates": {"INR": self._rate_for(effective)}}
        )

    @staticmethod
    def _rate_for(value):
        return 80 + value.day / 100


class FxRateCacheTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        main.fx_rate_cache.clear()
        main.fx_rate_window_cache.clear()
        main._cached_window_point_count = 0
        main._last_cache_prune_date = date.today()
        self.client = FakeClient()

    async def test_recent_historical_date_is_fetched_once(self):
        target = date.today() - timedelta(days=120)
        while target.weekday() >= 5:
            target -= timedelta(days=1)

        first = await main.fetch_historical_usd_inr(self.client, target)
        second = await main.fetch_historical_usd_inr(self.client, target)

        self.assertEqual(first, second)
        self.assertEqual(len(self.client.calls), 1)

    async def test_rate_window_is_reused_and_populates_date_cache(self):
        start = date.today() - timedelta(days=30)
        while start.weekday() >= 5:
            start -= timedelta(days=1)
        end = start + timedelta(days=4)

        first_window = await main.fetch_rate_window(self.client, start, end)
        calls_after_first_window = len(self.client.calls)
        second_start, second_end = start + timedelta(days=1), end - timedelta(days=1)
        second_window = await main.fetch_rate_window(self.client, second_start, second_end)
        self.assertEqual(len(self.client.calls), calls_after_first_window)
        rate = await main.fetch_historical_usd_inr(self.client, start)

        expected_window = [
            point
            for point in first_window
            if second_start - timedelta(days=7)
            <= date.fromisoformat(point.date)
            <= second_end + timedelta(days=7)
        ]
        self.assertEqual(expected_window, second_window)

        extended_start, extended_end = start - timedelta(days=1), end + timedelta(days=1)
        extended_window = await main.fetch_rate_window(
            self.client,
            extended_start,
            extended_end,
        )
        self.assertEqual(len(self.client.calls), calls_after_first_window + 2)

        expected_dates = []
        current = extended_start - timedelta(days=7)
        final_date = extended_end + timedelta(days=7)
        while current <= final_date:
            if current.weekday() < 5:
                expected_dates.append(current.isoformat())
            current += timedelta(days=1)
        self.assertEqual([point.date for point in extended_window], expected_dates)

        calls_after_extension = len(self.client.calls)
        rate = await main.fetch_historical_usd_inr(self.client, start)
        self.assertEqual(rate, (start.isoformat(), FakeClient._rate_for(start)))
        self.assertEqual(len(self.client.calls), calls_after_extension)

    async def test_dates_outside_rolling_cache_window_are_not_cached(self):
        old_date = date(1999, 1, 4)

        await main.fetch_historical_usd_inr(self.client, old_date)
        await main.fetch_historical_usd_inr(self.client, old_date)

        self.assertEqual(len(self.client.calls), 2)

    def test_rate_cache_evicts_least_recently_used_entry_at_capacity(self):
        target = date.today() - timedelta(days=30)
        with patch.object(main, "FX_RATE_CACHE_MAX_ENTRIES", 2):
            first = target
            second = target + timedelta(days=1)
            third = target + timedelta(days=2)
            main._cache_fx_rate(first, first.isoformat(), 80.0)
            main._cache_fx_rate(second, second.isoformat(), 80.0)
            main._get_cached_fx_rate(first)
            main._cache_fx_rate(third, third.isoformat(), 80.0)

        self.assertEqual(len(main.fx_rate_cache), 2)
        self.assertIn(first, main.fx_rate_cache)
        self.assertNotIn(second, main.fx_rate_cache)


if __name__ == "__main__":
    unittest.main()
