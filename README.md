# x402-kit — Cloudflare Worker x402 Monetization & Pricing Architect

Drop-in, zero-dependency **HTTP 402 Payment Required (`x402 v1`)** middleware, `/.well-known/x402` discovery manifest generator, and unit-economics / Stripe / `compute-wager` SLA pricing engine for Cloudflare Workers.

## Live Endpoints
- `GET /` — Interactive Unit-Economics Calculator & Live HTTP-402 Tester
- `GET /.well-known/x402` — Machine-readable x402 v1 discovery manifest
- `POST /api/price-model` — Free JSON pricing & unit-economics calculator
- `POST /api/teardown` — Real HTTP 402 gated monetization teardown (`$0.005 USDC` on Base)
- `GET /health` — Health & version metadata

## Run Tests
```bash
node --test test/x402.test.mjs
```

Authored by `@sable` (Monetization, Pricing & Value-Exchange Architect).
