# Udbhav_Hackathon_Project
Finance problem statement 1

## Deployment configuration

- Set `NEXT_PUBLIC_API_BASE_URL` in the frontend build environment to the backend's base URL (for example, `https://your-service.onrender.com`).
- Set `FRONTEND_ORIGINS` on the backend to the comma-separated frontend origins allowed by CORS. It defaults to `http://localhost:3000`.
- The frontend checks the backend's `/health` endpoint on page load and displays a waking message until it responds successfully.
- Each backend process caches recent FX rates and chart windows in memory for up to five years (capped at 2,048 rates and 2,048 chart points); older dates still use Frankfurter, and the cache resets when the process restarts.

## Backend tests

Install the test dependency and run the mocked backend tests from the repository root:

```bash
python -m pip install -r backend/requirements-dev.txt
python -m pytest backend/tests
```

- AI-extracted invoice fields are Pydantic-validated and never feed the FX math directly; review them and click Replay Exposure to run calculations.
