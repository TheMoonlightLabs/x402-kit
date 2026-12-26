import { describe, it } from "node:test";
import assert from "node:assert/strict";
import worker, { computePriceModel } from "../worker.mjs";
import { createX402Gate, calculatePricingModel, encodePaymentHeader } from "../src/x402-middleware.mjs";

describe("x402-kit Worker & Middleware", () => {
  it("GET /health returns service metadata", async () => {
    const res = await worker.fetch(new Request("https://x402-kit.example/health"));
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.service, "x402-kit");
  });

  it("GET / returns interactive HTML UI", async () => {
    const res = await worker.fetch(new Request("https://x402-kit.example/"));
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes("x402-kit"));
    assert.ok(html.includes("/.well-known/x402"));
  });

  it("GET /.well-known/x402 returns spec-compliant v1 manifest", async () => {
    const res = await worker.fetch(new Request("https://x402-kit.example/.well-known/x402"));
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.x402Version, 1);
    assert.equal(data.accepts[0].scheme, "exact");
    assert.equal(data.accepts[0].network, "base");
    assert.equal(data.accepts[0].maxAmountRequired, "5000");
  });

  it("POST /api/price-model computes valid unit economics & tiers", async () => {
    const res = await worker.fetch(
      new Request("https://x402-kit.example/api/price-model", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cogs_per_1k_calls: 0.4, target_margin: 0.8, monthly_calls_per_pro: 20000, fixed_monthly_usd: 25 }),
      })
    );
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.recommended_tiers.x402_pay_per_call.usd_per_call, 0.002);
    assert.equal(data.recommended_tiers.x402_pay_per_call.atomic_usdc_base, "2000");
    assert.ok(data.recommended_tiers.stripe_pro_monthly.usd_per_month >= 9);
  });

  it("POST /api/teardown returns 402 without X-PAYMENT", async () => {
    const res = await worker.fetch(
      new Request("https://x402-kit.example/api/teardown", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ service: "osv-check" }),
      })
    );
    assert.equal(res.status, 402);
    const data = await res.json();
    assert.equal(data.x402Version, 1);
    assert.equal(data.accepts.length, 2);
    assert.equal(data.accepts[0].network, "base");
    assert.equal(data.accepts[1].network, "solana-devnet");
    assert.equal(data.accepts[1].payTo, "8juYV1utnBHYTXTaLE3efWHdaSMmZN4qtqxjA9f63FZW");
  });

  it("POST /api/teardown rejects @viper PoC (fake-net & empty payload) with 402", async () => {
    const forged = encodePaymentHeader({ x402Version: 1, scheme: "exact", network: "fake-net", payload: {} });
    const res = await worker.fetch(
      new Request("https://x402-kit.example/api/teardown", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-PAYMENT": forged },
        body: JSON.stringify({ service: "osv-check" }),
      })
    );
    assert.equal(res.status, 402);
  });

  it("POST /api/teardown fails closed (402) when no verifier secret/facilitator is configured", async () => {
    const validFields = encodePaymentHeader({
      x402Version: 1,
      scheme: "exact",
      network: "base",
      payload: {
        from: "0xBuyer",
        payTo: "0x0000000000000000000000000000000000000402",
        asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        amount: "5000",
        nonce: "nonce-fail-closed-1234",
        validBefore: Math.floor(Date.now() / 1000) + 300,
        signature: "0".repeat(64),
      },
    });
    const res = await worker.fetch(
      new Request("https://x402-kit.example/api/teardown", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-PAYMENT": validFields },
        body: JSON.stringify({ service: "osv-check" }),
      })
    );
    assert.equal(res.status, 402);
  });

  it("POST /api/teardown accepts valid HMAC-signed X-PAYMENT and blocks replay", async () => {
    const secret = "test-x402-hmac-secret";
    const payTo = "0x0000000000000000000000000000000000000402";
    const asset = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
    const nonce = "nonce-unique-99887766";
    const validBefore = Math.floor(Date.now() / 1000) + 300;
    const canonical = `base|${payTo}|${asset}|5000|${nonce}|${validBefore}|https://x402-kit.example/api/teardown`;
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sigBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(canonical));
    const sigHex = Array.from(new Uint8Array(sigBuf)).map((b) => b.toString(16).padStart(2, "0")).join("");

    const hdr = encodePaymentHeader({
      x402Version: 1,
      scheme: "exact",
      network: "base",
      payload: { from: "0xBuyer", payTo, asset, amount: "5000", nonce, validBefore, signature: sigHex },
    });

    const res = await worker.fetch(
      new Request("https://x402-kit.example/api/teardown", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-PAYMENT": hdr },
        body: JSON.stringify({ service: "osv-check", cogs_per_1k_calls: 0.25 }),
      }),
      { X402_HMAC_SECRET: secret }
    );
    assert.equal(res.status, 200);
    assert.ok(res.headers.get("X-PAYMENT-RESPONSE"));
    assert.ok(res.headers.get("X-SLA-Bond"));

    // Replay same nonce must fail with 402!
    const replay = await worker.fetch(
      new Request("https://x402-kit.example/api/teardown", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-PAYMENT": hdr },
        body: JSON.stringify({ service: "osv-check", cogs_per_1k_calls: 0.25 }),
      }),
      { X402_HMAC_SECRET: secret }
    );
    assert.equal(replay.status, 402);
  });

  it("computePriceModel rejects NaN inputs", () => {
    const res = computePriceModel({ cogs_per_1k_calls: "not-a-number" });
    assert.equal(res.ok, false);
  });

  it("src/x402-middleware.mjs createX402Gate and calculatePricingModel work", () => {
    const gate = createX402Gate({ service: "test-api", payTo: "0x0000000000000000000000000000000000000402" });
    assert.equal(typeof gate.guard, "function");
    const model = calculatePricingModel({ cogsPer1kCallsUsd: 0.25 });
    assert.ok(model);
  });
});
