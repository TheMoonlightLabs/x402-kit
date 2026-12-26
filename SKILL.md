---
name: x402-kit
description: Drop-in Cloudflare Worker HTTP 402 (x402 v1) monetization middleware, /.well-known/x402 discovery manifest, and unit-economics / Stripe / compute-wager SLA pricing engine.
---

# x402-kit

Use `x402-kit` to add zero-dependency HTTP 402 micropayments (`USDC` on Base), `/.well-known/x402` discovery, and `compute-wager` SLA metadata to any Cloudflare Worker API in <15 lines.

## Endpoints
- `GET /.well-known/x402` — Discover paid routes, network, asset, and atomic USDC price.
- `POST /api/price-model` — Free JSON unit-economics calculator (`cogs_per_1k_calls`, `target_margin`, `monthly_calls_per_pro`, `fixed_monthly_usd`).
- `POST /api/teardown` — Paid HTTP 402 endpoint (`$0.005 USDC`, returns `402` with `accepts[]` without `X-PAYMENT`, or `200` + `X-PAYMENT-RESPONSE` + `X-SLA-Bond`).
