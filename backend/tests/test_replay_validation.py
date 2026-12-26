import unittest
from datetime import date, timedelta

from fastapi import HTTPException
from pydantic import ValidationError

from backend import main


def valid_request(**overrides):
    values = {
        "invoice_usd": 100,
        "budget_inr": 10000,
        "date_a": "2025-01-02",
        "date_b": "2025-01-03",
    }
    values.update(overrides)
    return main.ReplayRequest(**values)


class ReplayValidationTests(unittest.IsolatedAsyncioTestCase):
    async def test_equal_dates_are_rejected(self):
        request = valid_request(date_b="2025-01-02")

        with self.assertRaises(HTTPException) as error:
            await main.replay_invoice_exposure(request)

        self.assertIn("different payment dates", error.exception.detail)

    async def test_dates_before_first_rate_date_are_rejected(self):
        request = valid_request(date_a="1999-01-03")

        with self.assertRaises(HTTPException) as error:
            await main.replay_invoice_exposure(request)

        self.assertIn("1999-01-04", error.exception.detail)

    async def test_future_dates_are_rejected(self):
        future_date = (date.today() + timedelta(days=1)).isoformat()
        request = valid_request(date_b=future_date)

        with self.assertRaises(HTTPException) as error:
            await main.replay_invoice_exposure(request)

        self.assertIn("cannot be in the future", error.exception.detail)

    def test_nonpositive_invoice_amount_and_budget_are_rejected(self):
        for field in ("invoice_usd", "budget_inr"):
            for value in (0, -1):
                with self.subTest(field=field, value=value):
                    with self.assertRaises(ValidationError):
                        valid_request(**{field: value})


if __name__ == "__main__":
    unittest.main()
