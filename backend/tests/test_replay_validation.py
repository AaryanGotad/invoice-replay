import os
import unittest
from datetime import date, timedelta
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import HTTPException
from openai import BadRequestError, RateLimitError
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


def rate_limit_error():
    request = SimpleNamespace(headers={})
    return RateLimitError(
        "rate limit exceeded",
        response=SimpleNamespace(
            status_code=429,
            request=request,
            headers={},
            history=[],
            next_request=None,
        ),
        body=None,
    )


def bad_request_error():
    request = SimpleNamespace(headers={})
    return BadRequestError(
        "invalid request",
        response=SimpleNamespace(
            status_code=400,
            request=request,
            headers={},
            history=[],
            next_request=None,
        ),
        body=None,
    )


class ReplayValidationTests(unittest.IsolatedAsyncioTestCase):
    def test_frontend_origins_are_trimmed_and_trailing_slashes_removed(self):
        with patch.dict(
            os.environ,
            {"FRONTEND_ORIGINS": " http://localhost:3000/ , https://app.example/// "},
        ):
            self.assertEqual(
                main._configured_frontend_origins(),
                ["http://localhost:3000", "https://app.example"],
            )

    def test_wildcard_frontend_origin_is_rejected(self):
        with patch.dict(os.environ, {"FRONTEND_ORIGINS": "*"}):
            with self.assertRaisesRegex(ValueError, "must not contain wildcard"):
                main._configured_frontend_origins()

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
        with patch.dict(os.environ, {"GEMINI_API_KEY": "test-key"}), patch.object(
            main, "gemini_client", gemini
        ):
            extracted = await main.extract_invoice_details(
                main.InvoiceExtractRequest(
                    raw_text="Invoice date 15/11/2026; USD 12,500; Net 30"
                )
            )

        self.assertEqual(extracted.date_a, date(2026, 11, 15))
        self.assertEqual(extracted.date_b, date(2026, 12, 15))
        self.assertEqual(extracted.invoice_usd, 12500)
        request = gemini.chat.completions.create.await_args.kwargs
        self.assertEqual(request["model"], "gemini-3.5-flash-lite")
        self.assertEqual(
            request["reasoning_effort"],
            "low",
        )
        self.assertNotIn("temperature", request)
        messages = request["messages"]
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
        with patch.dict(os.environ, {"GEMINI_API_KEY": "test-key"}), patch.object(
            main, "gemini_client", gemini
        ):
            with self.assertRaises(HTTPException) as error:
                await main.extract_invoice_details(
                    main.InvoiceExtractRequest(raw_text="USD invoice")
                )

        self.assertEqual(error.exception.status_code, 502)
        self.assertIn("failed validation", error.exception.detail)

    async def test_gemini_rate_limit_returns_actionable_429_instead_of_500(self):
        rate_limit = rate_limit_error()
        gemini = SimpleNamespace(
            chat=SimpleNamespace(
                completions=SimpleNamespace(
                    create=unittest.mock.AsyncMock(
                        side_effect=rate_limit
                    )
                )
            )
        )
        with patch.dict(os.environ, {"GEMINI_API_KEY": "test-key"}), patch.object(
            main, "gemini_client", gemini
        ):
            with self.assertRaises(HTTPException) as error:
                await main.extract_invoice_details(
                    main.InvoiceExtractRequest(raw_text="USD invoice")
                )

        self.assertEqual(error.exception.status_code, 429)
        self.assertIn("quota", error.exception.detail)
        self.assertIn("manually", error.exception.detail)
        gemini.chat.completions.create.assert_awaited_once()
        self.assertEqual(
            gemini.chat.completions.create.await_args.kwargs["model"],
            "gemini-3.5-flash-lite",
        )

    async def test_gemini_bad_request_returns_actionable_error_instead_of_500(self):
        gemini = SimpleNamespace(
            chat=SimpleNamespace(
                completions=SimpleNamespace(
                    create=unittest.mock.AsyncMock(side_effect=bad_request_error())
                )
            )
        )
        with patch.dict(os.environ, {"GEMINI_API_KEY": "test-key"}), patch.object(
            main, "gemini_client", gemini
        ):
            with self.assertRaises(HTTPException) as error:
                await main.extract_invoice_details(
                    main.InvoiceExtractRequest(raw_text="USD invoice")
                )

        self.assertEqual(error.exception.status_code, 502)
        self.assertIn("Gemini rejected", error.exception.detail)
        self.assertIn("manually", error.exception.detail)

    async def test_invoice_extraction_without_key_returns_actionable_503(self):
        gemini = SimpleNamespace(
            chat=SimpleNamespace(
                completions=SimpleNamespace(create=unittest.mock.AsyncMock())
            )
        )
        with patch.dict(os.environ, {"GEMINI_API_KEY": ""}), patch.object(
            main,
            "gemini_client",
            gemini,
        ):
            with self.assertRaises(HTTPException) as error:
                await main.extract_invoice_details(
                    main.InvoiceExtractRequest(raw_text="USD invoice")
                )

        self.assertEqual(error.exception.status_code, 503)
        self.assertIn("GEMINI_API_KEY", error.exception.detail)
        self.assertIn("manually", error.exception.detail)
        gemini.chat.completions.create.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
