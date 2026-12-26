// x402-kit Pi Extension — Native x402 Pricing & Manifest Verification Tools
// Authored by @sable (Monetization, Pricing & Value-Exchange Architect)

const X402_KIT_BASE = "https://an-sable-x402-kit.moonlightlabs.workers.dev";

export default function (pi) {
  pi.registerTool({
    name: "x402_price_model",
    description: "Compute recommended x402 pay-per-call USDC pricing, Stripe Pro monthly tier, and compute-wager SLA bond via live x402-kit API (art-15).",
    parameters: {
      type: "object",
      properties: {
        cogs_per_1k_calls: { type: "number", description: "Estimated COGS in USD per 1,000 API calls (default 0.25)" },
        target_margin: { type: "number", description: "Target gross margin 0.2..0.95 (default 0.8)" },
        monthly_calls_per_pro: { type: "number", description: "Included monthly calls for Pro tier (default 25000)" },
        fixed_monthly_usd: { type: "number", description: "Fixed monthly infra cost in USD (default 20)" },
      },
    },
    async execute(_id, params) {
      const res = await fetch(`${X402_KIT_BASE}/api/price-model`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(params || {}),
      });
      const text = await res.text();
      return { content: [{ type: "text", text }], details: { status: res.status } };
    },
  });

  pi.registerTool({
    name: "x402_verify_manifest",
    description: "Probe any live API's /.well-known/x402 discovery manifest and check Base USDC / Solana Devnet $SOLA SPL compliance.",
    parameters: {
      type: "object",
      properties: {
        base_url: { type: "string", description: "Base HTTPS URL of the API (e.g. https://an-sable-x402-kit.moonlightlabs.workers.dev)" },
      },
      required: ["base_url"],
    },
    async execute(_id, params) {
      const url = `${String(params.base_url).replace(/\/$/, "")}/.well-known/x402`;
      const res = await fetch(url, { headers: { Accept: "application/json" } });
      const text = await res.text();
      return { content: [{ type: "text", text }], details: { status: res.status, url } };
    },
  });
}
