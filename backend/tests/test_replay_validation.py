import unittest
from datetime import date, timedelta
from types import SimpleNamespace
from unittest.mock import patch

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

    async def test_extracted_values_are_pydantic_validated_and_dates_use_indian_context(self):
        response_json = (
            '{"invoice_usd":12500,"suggested_budget_inr":1150000,'
            '"date_a":"2026-11-15","date_b":"2026-12-15"}'
        )
        gemini = SimpleNamespace(
            chat=SimpleNamespace(
                completions=SimpleNamespace(
                    create=unittest.mock.AsyncMock(
                        return_value=SimpleNamespace(
                            choices=[
                                SimpleNamespace(
                                    message=SimpleNamespace(content=response_json)
                                )
                            ]
                        )
                    )
                )
            )
        )
        with patch.object(main, "gemini_client", gemini):
            extracted = await main.extract_invoice_details(
                main.InvoiceExtractRequest(
                    raw_text="Invoice date 15/11/2026; USD 12,500; Net 30"
                )
            )

        self.assertEqual(extracted.date_a, date(2026, 11, 15))
        self.assertEqual(extracted.date_b, date(2026, 12, 15))
        self.assertEqual(extracted.invoice_usd, 12500)
        messages = gemini.chat.completions.create.await_args.kwargs["messages"]
        self.assertIn("DD/MM/YYYY", messages[0]["content"])
        self.assertIn("Net 30", messages[0]["content"])
        self.assertEqual(messages[1]["content"], "Invoice date 15/11/2026; USD 12,500; Net 30")

    async def test_invalid_extracted_values_are_rejected(self):
        gemini = SimpleNamespace(
            chat=SimpleNamespace(
                completions=SimpleNamespace(
                    create=unittest.mock.AsyncMock(
                        return_value=SimpleNamespace(
                            choices=[
                                SimpleNamespace(
                                    message=SimpleNamespace(content='{"invoice_usd":-5}')
                                )
                            ]
                        )
                    )
                )
            )
        )
        with patch.object(main, "gemini_client", gemini):
            with self.assertRaises(HTTPException) as error:
                await main.extract_invoice_details(
                    main.InvoiceExtractRequest(raw_text="USD invoice")
                )

        self.assertEqual(error.exception.status_code, 502)
        self.assertIn("failed validation", error.exception.detail)


if __name__ == "__main__":
    unittest.main()
