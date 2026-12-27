![Cover Image](static/cover.png)
# Invoice Replay

*See what an old exchange rate would have done to your invoice.*

I built this for Udbhav 2026's Finance PS1, the **INR-USD Invoice Exposure Replay** problem statement. A small business can owe a supplier in US dollars but plan its spending in rupees. This app compares the rupee cost of that same invoice on two past payment dates. It helps explain what happened; it does not predict what will happen next.

## 2. Live demo and video

- Live demo: [Open the app](https://invoice-replay.vercel.app/)
- Walkthrough video: [Watch the video] (To be updated soon)

The backend may be asleep on Render's free tier. The page shows a wake-up message while it checks the backend and offers a retry if it cannot connect within 90 seconds.

## 3. The problem I wanted to solve

Imagine I owe a supplier **$10,000** and have a budget of **₹865,000**. In the app's first demo, the historical rate on January 2, 2025 was **₹85.76 per USD**, making the invoice **₹857,600**. On February 5, it was **₹87.37 per USD**, making the same invoice **₹873,700**.

An exchange rate, also called a foreign-exchange or FX rate, tells me how many rupees one US dollar buys. That is a **₹16,100** difference from changing the payment date in this example. The first date fits the budget; the second does not. I wanted a small business to be able to replay that kind of change with real historical reference rates instead of guessing at a future rate.

## 4. What the app does

1. **Enter an invoice and two dates.** I can type the USD invoice amount, INR budget, and payment dates, or ask Gemini to read an invoice snippet and fill in suggested fields. The extractor checks its output, but I review the fields and click **Replay Exposure** myself.
2. **Compare the two dates.** Scenario A and Scenario B are the two dates I chose, not a forecast. Each card shows the rate, converted cost, budget fit, and the date the rate actually came from.
3. **Check the important numbers.** The **breakeven rate** is the USD/INR rate where this invoice would cost exactly my budget. In Demo 1, ₹865,000 divided by $10,000 is ₹86.50 per USD. The budget variance shows how much is left or how far over budget the cost lands.
4. **See the rate history.** A small chart shows available daily rates around the selected dates, with the breakeven rate and scenario points marked. Hover over or focus a point to read its date and rate.
5. **Try the Treasury Lab.** It makes separate what-if estimates in the browser; it does not change the Scenario A/B numbers calculated by the backend from reference rates. I call those backend results **audited numbers** to distinguish them from estimates or AI-written text.
   - A **bank TT selling spread** is a possible bank markup for a wire transfer; TT means telegraphic transfer. For example, a 1% spread on a ₹85/USD reference rate would make the estimate ₹85.85/USD; an actual bank quote can differ.
   - A **tranche split** means paying parts of the invoice on different dates, such as half on A and half on B. The lab estimates the blended rate and, when possible, the minimum share needed on the cheaper date to stay within budget.
   - **Cash carry** estimates interest on the earlier-date rupee amount over the calendar days between the effective rate dates, then subtracts that estimate from the FX cost gap. It is an assumption, not a bank or deposit quote.
6. **Read the treasury brief.** Gemini is prompted to turn the verified replay numbers into a short explanation and three suggestions. If that service is unavailable, the backend builds a rule-based brief from the same verified numbers.

An API is the connection the browser uses to ask the backend for data or calculations. An endpoint is one URL for one kind of request. The replay uses `POST /api/replay`; invoice text extraction uses `POST /api/extract-invoice`.

## 5. How it works

This picture shows where each part runs. The Python engine does the audited conversion math; Gemini reads invoice text or writes commentary.

```mermaid
flowchart LR
  Person[Business user] --> Browser[Browser and Next.js frontend]
  Browser --> API[FastAPI backend]
  API --> Engine[Python FX engine]
  Engine --> Rates[Frankfurter daily rates]
  Rates --> Engine
  Engine -->|Audited results| API
  API -->|Invoice text or verified results| Gemini[Gemini models]
  Gemini -->|Suggested fields or written brief| API
```

Notice that Gemini does not return the audited scenario conversions. The backend calculates those in Python.

This is what happens after I click **Replay Exposure**.

```mermaid
flowchart LR
  Submit[Submit two dates and invoice] --> Frontend[Frontend checks the form]
  Frontend --> Backend[Backend validates the request]
  Backend --> Rates[Frankfurter returns available rates]
  Rates --> Engine[Python calculates costs and budget fit]
  Engine --> Brief[Gemini brief or rule based fallback]
  Brief --> Response[Backend returns replay results]
  Response --> Cards[Frontend shows cards and chart]
```

The important boundary is that the rate lookup and rupee calculations happen before the optional written brief.

The Treasury Lab uses the replay as a starting point, then makes separate browser-side estimates.

```mermaid
flowchart LR
  Replay[Python replay results] --> Cards[Audited Scenario A and B cards]
  Replay --> Lab[Treasury Lab inputs]
  Lab --> Estimate[Separate what if estimates]
  Estimate -. does not update .-> Cards
```

The Lab can explore assumptions without rewriting the original results.

## 6. How I handle dates with no published rate

Frankfurter's daily endpoint can return the latest available rate on or before a requested date. So if the selected date is a weekend or market holiday, I keep the date the user asked for, use the earlier effective date returned by the API, and show both dates with a notice. Dates before **January 4, 1999** and future dates are rejected.

This decision flow shows the rule.

```mermaid
flowchart TD
  Pick[Choose a payment date] --> Future{Is the date in the future}
  Future -->|Yes| Reject[Show a date error]
  Future -->|No| First{Is it on or after January 4 1999}
  First -->|No| Reject
  First -->|Yes| Lookup[Ask Frankfurter for the date]
  Lookup --> Same{Did the returned rate use that date}
  Same -->|Yes| Direct[Use the published rate]
  Same -->|No| Earlier[Use the earlier effective rate date]
  Earlier --> Notice[Show requested and effective dates]
```

For **Demo 2**, November 29, 2026 is a Sunday. The app shows November 29 as the requested date and November 27, Friday, as the effective date. It does not silently treat the weekend as a new rate.

## 7. Proof that the numbers are right

I ran these replay examples through the local backend on **December 27, 2026**, with Gemini disabled so the examples use the deterministic fallback brief. The rates and costs below are the actual values returned by the replay endpoint.

**Demo 1**

- Scenario A: **$10,000 × ₹85.76/USD = ₹857,600.00**
- Scenario B: **$10,000 × ₹87.37/USD = ₹873,700.00**
- Difference: **₹873,700.00 − ₹857,600.00 = ₹16,100.00**
- Breakeven: **₹865,000 ÷ $10,000 = ₹86.50/USD**
- Scenario A is **₹7,400.00 under** budget; Scenario B is **₹8,700.00 over** budget.

**Demo 2**

- Scenario B's requested date is Sunday, November 29, 2026; its effective rate date is Friday, November 27.
- **$15,000 × ₹93.0000/USD = ₹1,395,000.00**
- That is exactly the **₹1,395,000** budget. The backend reports zero budget variance, not an overrun.

The app also shows a hand-calculation formula on each scenario card. Changing the spread or tranche controls in the Treasury Lab only changes its estimates; the audited Scenario A/B cards keep their original reference rates and costs.

## 8. The three demo cases

The buttons show **Demo 1**, **Demo 2**, and **Demo 3**. Hover, focus, or click one to see its full description and load its preset.

1. **Demo 1 — Budget-Flipping Dates:** Click **Demo 1**. It compares a **$10,000** invoice with an **₹865,000** budget on January 2 and February 5, 2025. In my verified run, the cost changes from **₹857,600.00** to **₹873,700.00**, so the payment date changes whether it fits the budget.
2. **Demo 2 — Sunday Weekend Fallback:** Click **Demo 2**. It compares November 25 with Sunday, November 29, 2026, for a **$15,000** invoice and **₹1,395,000** budget. The Sunday rate rolls back to Friday, November 27. In my verified run, that Friday rate is **₹93.00/USD**, exactly at budget.
3. **Demo 3 — Christmas Market Holiday:** Click **Demo 3**. It compares December 24 with Christmas Day, December 25, 2026, for a **$10,000** invoice and **₹920,000** budget. The holiday uses December 24's rate of **₹92.89/USD**; both dates cost **₹928,900.00**, which is **₹8,900.00 over** budget.

## 9. How I used AI

**While building:** I used Gemini and Claude web chats, GitHub Copilot in VS Code, and Vercel v0 for a UI pass. I chose the problem approach, the architecture, the separation between audited results and estimates, and the rule that Python computes the replay. I reviewed the outputs and added mocked tests for the backend calculations and date behavior.

**While running:** The invoice auto-fill uses only `gemini-3.5-flash-lite` with low reasoning effort, a setting for how much thinking the model should use. It reads pasted text and can suggest a budget at approximately ₹88 per USD when the invoice has no budget. Pydantic, the backend's input checker, validates the response before it is placed in the form for me to review; it does not provide the replay's converted costs or rates.

The treasury brief uses the following model fallback chain. If no model succeeds, or the overall commentary request times out, Python creates a deterministic brief from the replay results; deterministic means the same verified inputs follow the same fixed rules. Without a Gemini API key, it uses that brief directly.

```mermaid
flowchart LR
  Start[Create treasury brief] --> Primary[Try gemini helium]
  Primary -->|Unavailable| Secondary[Try gemini 4 hydrogen]
  Primary -->|Success| Done[Return the brief]
  Secondary -->|Unavailable| Third[Try gemini 3.8 flash]
  Secondary -->|Success| Done
  Third -->|Unavailable| Fallback[Build a rule based brief in Python]
  Third -->|Success| Done
```

Invoice extraction is different: it does not switch to another model. If it is unavailable or rate-limited, I can fill the fields manually and run the replay.

## 10. Tech stack and why I picked it

| Piece | Why I picked it | Trade-off |
| --- | --- | --- |
| Python and FastAPI | A small API keeps the replay rules and money calculations in one place. | The backend needs to be running before the frontend can fetch rates. |
| Pydantic | It checks that requests and extracted invoice fields have the expected shape and positive amounts. | A valid shape does not guarantee that an AI-suggested field is correct, so I still review it. |
| HTTPX | It lets the backend call the rate service asynchronously. | Historical lookups depend on Frankfurter being reachable. |
| Frankfurter API | It provides daily reference exchange-rate data without an API key. | It is not a bank's actual transfer quote. |
| Next.js, React, TypeScript, and Tailwind CSS | Next.js and React build the web page, TypeScript checks the code's data shapes, and Tailwind styles the layout. | The frontend needs Node.js and npm to run locally. |
| Google AI Studio Gemini through the OpenAI SDK | The SDK is a client library for sending chat requests; Gemini reads invoice text and writes the treasury brief. | Free-tier request limits and model availability can limit the AI features. |

## 11. Run it on your own computer

The backend and frontend each include a `.env.example` with safe local defaults. Copy the file to `.env` in the same folder and fill in only the values you need; never commit a real API key.

### Backend

From the repository root, create and activate a virtual environment. In Windows PowerShell:

```powershell
py -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r backend\requirements-dev.txt
Set-Location backend
$env:FRONTEND_ORIGINS = "http://localhost:3000"
uvicorn main:app --reload --port 8000
```

On macOS or Linux, use these equivalent setup commands:

```sh
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r backend/requirements-dev.txt
cd backend
export FRONTEND_ORIGINS="http://localhost:3000"
uvicorn main:app --reload --port 8000
```

The API listens on **port 8000**. Its health check is `http://localhost:8000/health`. `GEMINI_API_KEY` is optional: without it, treasury commentary uses the rule-based brief and invoice extraction returns a friendly message so you can enter fields manually. Copy `backend/.env.example` to `backend/.env` to set local values.

### Frontend

In another terminal, from the repository root:

```powershell
Set-Location frontend
npm ci
$env:NEXT_PUBLIC_API_BASE_URL = "http://localhost:8000"
npm run dev
```

On macOS or Linux, from the repository root in another terminal:

```sh
cd frontend
npm ci
NEXT_PUBLIC_API_BASE_URL="http://localhost:8000" npm run dev
```

The frontend runs on **port 3000**. `NEXT_PUBLIC_API_BASE_URL` defaults to `http://localhost:8000`; copy `frontend/.env.example` to `frontend/.env` to change it.

### Tests and checks

From the repository root with the Python virtual environment active:

```powershell
python -m pytest backend\tests
```

On macOS or Linux, use `python -m pytest backend/tests`.

The backend tests use fake HTTP responses so they can check conversions, budget variance, weekend rollback, the budget-flip flag, rate caching, and fallback insight text without relying on live market data. The frontend package also has `npm run lint` and `npm run build` scripts.

## 12. Deployment notes

The deployment target is Vercel for the frontend and Render for the backend. An inactive Render free-tier service may sleep, which is why the frontend checks `/health` when the page loads and shows a wake-up message while it waits. After 90 seconds without a successful health response, it shows a friendly error and a **Try again** button.

In Render, set the backend root directory to `backend` and the start command to `uvicorn main:app --host 0.0.0.0 --port $PORT`. Render supplies the port; the Python app does not hardcode one. Set `NEXT_PUBLIC_API_BASE_URL` in Vercel's build environment to the backend base URL before building the frontend. CORS is the browser's check that the backend allows a website to call it; set `FRONTEND_ORIGINS` on Render to the frontend origin. It accepts comma-separated origins, trims whitespace and trailing slashes, and defaults to `http://localhost:3000`. Add `GEMINI_API_KEY` to Render only if you want the Gemini features. No AI key belongs in the frontend.

Each backend process keeps a rolling five-year in-memory cache, or short-term storage, capped at 2,048 individual date rates and 2,048 chart points across up to 16 chart windows. Older dates can still be fetched from Frankfurter. The cache is cleared when that process restarts.

## 13. Honest limitations

- Frankfurter supplies daily reference cross-rates, meaning an exchange rate between two currencies based on published reference data. They are not RBI or FBIL fixing rates, which are official published benchmarks, and are not a real bank's TT selling quote.
- A weekend or holiday uses the most recent earlier date for which Frankfurter returns a rate; that is a useful historical fallback, not a prediction of when a real payment would settle.
- The cash-carry number is a simplified estimate. A real deposit or borrowing arrangement can have different terms, fees, and dates.
- Gemini depends on external service availability and free-tier limits. Treasury commentary can fall back to a deterministic brief; invoice extraction needs Gemini and can instead be done by hand.
- This is a learning and decision-support tool, not financial advice.

## 14. What I learned and what I'd do next

- This was my first time connecting an external AI API to one of my projects.
- I learned to keep the conversion math separate from AI-generated text and extracted form suggestions.
- I would like to compare these reference rates with real bank quotes while keeping those quotes clearly separate from the audited historical replay.

## 15. Acknowledgements

Thanks to the Frankfurter API for making historical rate data easy to try, Udbhav 2026 and the IIT Guwahati Coding Club for the hackathon, and Gemini, Claude, GitHub Copilot, and Vercel v0 for helping me explore and build.
