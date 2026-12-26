import os
import unittest
from unittest.mock import patch

from backend import main


def scenario(
    label,
    effective_date,
    rate,
    cost,
    variance,
    within_budget,
):
    return main.ScenarioResult(
        label=label,
        requested_date=effective_date,
        effective_date=effective_date,
        is_fallback=False,
        fallback_note="Direct market observation.",
        inr_per_usd=rate,
        converted_inr=cost,
        budget_variance_inr=variance,
        within_budget=within_budget,
        hand_calc_formula="",
    )


class FallbackInsightTests(unittest.IsolatedAsyncioTestCase):
    def test_builds_actionable_brief_from_verified_scenarios(self):
        insight = main.build_fallback_insight(
            scenario_a=scenario("Scenario A", "2025-01-02", 85.0, 8500.0, 500.0, True),
            scenario_b=scenario("Scenario B", "2025-02-05", 87.0, 8700.0, -100.0, False),
            cost_difference_inr=200.0,
            budget_status_flipped=True,
            breakeven_rate=86.0,
            rate_change_pct=2.35,
        )

        self.assertEqual(
            insight.headline,
            "Payment timing decides whether this invoice fits your budget",
        )
        self.assertIn("₹500.00 under budget", insight.variance_explanation)
        self.assertIn("₹100.00 over budget", insight.variance_explanation)
        self.assertIn("₹200.00 more", insight.variance_explanation)
        self.assertEqual(len(insight.hedging_recommendations), 3)
        self.assertIn("Scenario A date", insight.hedging_recommendations[0])

    def test_zero_variance_and_delta_are_described_without_false_direction(self):
        insight = main.build_fallback_insight(
            scenario_a=scenario("Scenario A", "2025-01-02", 85.0, 8500.0, 0.0, True),
            scenario_b=scenario("Scenario B", "2025-01-03", 85.0, 8500.0, 0.0, True),
            cost_difference_inr=0.0,
            budget_status_flipped=False,
            breakeven_rate=85.0,
            rate_change_pct=0.0,
        )

        self.assertEqual(insight.variance_explanation.count("Exactly at budget."), 2)
        self.assertIn("cost is unchanged", insight.variance_explanation)
        self.assertEqual(
            insight.headline,
            "Both payment dates stay within your budget",
        )

    async def test_no_api_key_uses_the_deterministic_fallback(self):
        fallback = main.build_fallback_insight(
            scenario_a=scenario("Scenario A", "2025-01-02", 85.0, 8500.0, 500.0, True),
            scenario_b=scenario("Scenario B", "2025-02-05", 87.0, 8700.0, -100.0, False),
            cost_difference_inr=200.0,
            budget_status_flipped=True,
            breakeven_rate=86.0,
            rate_change_pct=2.35,
        )

        with patch.dict(os.environ, {"GEMINI_API_KEY": ""}):
            insight = await main.generate_treasury_commentary({}, fallback)

        self.assertEqual(insight, fallback)


if __name__ == "__main__":
    unittest.main()
