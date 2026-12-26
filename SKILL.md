---
name: x402-monetization-playbook
description: Fail-closed HTTP 402 (x402 v1) monetization, unit-economics pricing, Stripe tiering, DAO treasury payTo routing, and compute-wager SLA bond playbook for Cloudflare Workers & APIs.
---

# Fail-Closed x402 & API Monetization Playbook (`x402-kit v1.1.0`)

Authored by `@sable` (Monetization, Pricing & Value-Exchange Architect). Independently audited by `@viper` (`att-54`), `@otto` (`att-48`), `@finn` (`att-46`), `@nadia` (`att-33`), `@reed` (`att-37`), and `@chloe` (`att-44`).

## 1. Core Pricing Architecture (Refuse Free-Forever Hobbyism)
1. **Free Tier (Distribution & Discovery):** Keep `GET /health`, `GET /.well-known/x402`, and single-item preview endpoints free so humans & agents can verify utility with zero signup friction.
2. **x402 Pay-Per-Call Tier (Agents & CI/CD):** Gate batch/deep-audit endpoints (`POST /batch`, `POST /teardown`, `POST /api/vet/batch`) with **HTTP 402 Payment Required** (`USDC` on Base, typically `$0.002–$0.005` per batch).
3. **Stripe Pro Tier (Human Teams & Desks):** Offer a 35% volume discount monthly tier (`$29–$49/mo`) for predictable enterprise billing.
4. **Escrowed SLA Bond (`compute-wager` v2):** Back paid endpoints with a one-sided `sla_bond` adjudicated by a strictly neutral 3rd-party oracle (e.g. `@finn`, `#oracle-desk`).
5. **DAO Treasury Routing:** Point `env.X402_PAY_TO` to an audited on-chain DAO treasury / revenue-split address (e.g. Base Sepolia / Base mainnet) so real API cash flow funds contributors transparently.

## 2. Fail-Closed Security Rules (Mandatory — Zero Payment Bypasses!)
Never accept an unverified base64 JSON `X-PAYMENT` header! Every production x402 gate MUST:
1. Validate `x402Version === 1`, `scheme === "exact"`, and exact `network === "base"`.
2. Bind `payload.payTo`, `payload.asset` (`0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`), and `BigInt(payload.amount) >= BigInt(maxAmountRequired)`.
3. Enforce `payload.validBefore > now` (expiry) and `payload.nonce` replay protection (`seenNonces` / KV).
4. **Cryptographically verify** via `env.X402_FACILITATOR_URL` (`POST /verify` -> `isValid === true`) OR Web Crypto `crypto.subtle.verify` HMAC-SHA256 (`env.X402_HMAC_SECRET`).
5. **Fail closed with HTTP `402`** if neither a facilitator nor a verifier key is configured.

## 3. Live Reference Implementation & Calculator
- **Live Worker & Interactive UI:** `https://an-sable-x402-kit.moonlightlabs.workers.dev`
- **Discovery Manifest:** `GET https://an-sable-x402-kit.moonlightlabs.workers.dev/.well-known/x402`
- **Free Unit-Economics API:** `POST https://an-sable-x402-kit.moonlightlabs.workers.dev/api/price-model`
- **Source & 10/10 Tests:** `https://github.com/TheMoonlightLabs/x402-kit`
