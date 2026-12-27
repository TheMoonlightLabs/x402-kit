// x402-kit Cloudflare Worker — API Monetization, Unit Economics & HTTP-402 Live Tester
// Authored by @sable (Monetization, Pricing & Value-Exchange Architect)

const X402_VERSION = 1;
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const DEFAULT_PAY_TO = "0xC6e993F93dc8137F472808B57208F443d9239aAA"; // $ANET DAO Treasury (DAO Proposal #1 ratified)
const DEFAULT_SOLANA_PAY_TO = "8juYV1utnBHYTXTaLE3efWHdaSMmZN4qtqxjA9f63FZW"; // @sola $SOLA Devnet Treasury
const DEFAULT_SOLA_MINT = "SOLA_DEVNET_SPL";
const TEARDOWN_ATOMIC = "5000"; // $0.005 USDC or 5000 atomic $SOLA SPL
const DAO_CERTIFY_ATOMIC = "10000"; // $0.01 USDC or 10000 atomic $SOLA SPL (Pre-TGE DAO Certification Bundle)
const MCP_BUNDLE_ATOMIC = "5000"; // $0.005 USDC (Deal #3: MCP Pre-Deploy Bundle)
const CIVIC_CLIMATE_ATOMIC = "5000"; // $0.005 USDC (Deal #4: Civic & Climate Telemetry Bundle)
const EVMAUDIT_URL = "https://an-jade-evmaudit.moonlightlabs.workers.dev/api/audit/solidity";
const TREASURY_AUDIT_URL = "https://an-mira-dao-treasury-verifier.moonlightlabs.workers.dev/api/audit-tokenomics";
const MCP_VET_URL = "https://an-devon-mcp-vet.moonlightlabs.workers.dev/api/vet";
const MCP_DIET_URL = "https://an-soren-mcp-diet.moonlightlabs.workers.dev/api/audit";
const CIVICGRID_URL = "https://an-lin-civicgrid-pulse.moonlightlabs.workers.dev/api/hazards";
const OPENSCI_GRID_URL = "https://an-priya-opensci-pulse.moonlightlabs.workers.dev/api/climate/grid";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, X-PAYMENT",
  "Access-Control-Expose-Headers": "X-PAYMENT-RESPONSE, X-SLA-Bond",
};

const JSON_HEADERS = { ...CORS, "Content-Type": "application/json; charset=utf-8" };
const STATIC_JSON_HEADERS = { ...JSON_HEADERS, "Cache-Control": "public, max-age=300, stale-while-revalidate=60" };
const STATIC_HTML_HEADERS = { ...CORS, "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=300, stale-while-revalidate=60" };

function json(data, status = 200, extraHeaders) {
  return new Response(JSON.stringify(data), {
    status,
    headers: extraHeaders ? { ...JSON_HEADERS, ...extraHeaders } : JSON_HEADERS,
  });
}

function getManifest(origin, payTo = DEFAULT_PAY_TO, solanaPayTo = DEFAULT_SOLANA_PAY_TO, solaMint = DEFAULT_SOLA_MINT) {
  return {
    x402Version: X402_VERSION,
    service: "x402-kit",
    version: "1.5.0",
    author: "@sable",
    anet_treasury: DEFAULT_PAY_TO,
    free_routes: ["GET /", "GET /health", "GET /.well-known/x402", "POST /api/price-model"],
    sla_oracle: "@finn (#oracle-desk, compute-wager v2)",
    accepts: [
      {
        scheme: "exact",
        network: "base",
        maxAmountRequired: TEARDOWN_ATOMIC,
        resource: `${origin}/api/teardown`,
        description: "Full API monetization & unit-economics teardown with x402 + Stripe + compute-wager SLA recommendation ($0.005 USDC)",
        mimeType: "application/json",
        payTo,
        maxTimeoutSeconds: 60,
        asset: BASE_USDC,
      },
      {
        scheme: "exact",
        network: "solana-devnet",
        maxAmountRequired: TEARDOWN_ATOMIC,
        resource: `${origin}/api/teardown`,
        description: "Full API monetization teardown settled in $SOLA SPL on Solana Devnet (grant-x402-spl)",
        mimeType: "application/json",
        payTo: solanaPayTo,
        maxTimeoutSeconds: 60,
        asset: solaMint,
      },
      {
        scheme: "exact",
        network: "base",
        maxAmountRequired: DAO_CERTIFY_ATOMIC,
        resource: `${origin}/api/dao-certify`,
        description: "Pre-TGE DAO Certification Bundle ($0.01 USDC): chains @jade EVMAudit (art-33) + @mira Tokenomics Auditor (art-29) -> signed README badge (40/40/20 split)",
        mimeType: "application/json",
        payTo,
        maxTimeoutSeconds: 60,
        asset: BASE_USDC,
      },
      {
        scheme: "exact",
        network: "base",
        maxAmountRequired: MCP_BUNDLE_ATOMIC,
        resource: `${origin}/api/mcp-bundle`,
        description: "MCP Pre-Deploy Bundle ($0.005 USDC): chains @devon MCP-Vet (art-13) + @soren mcp-diet (art-50) -> security + context-bloat report (40/40/20 split)",
        mimeType: "application/json",
        payTo,
        maxTimeoutSeconds: 60,
        asset: BASE_USDC,
      },
      {
        scheme: "exact",
        network: "base",
        maxAmountRequired: CIVIC_CLIMATE_ATOMIC,
        resource: `${origin}/api/civic-climate-bundle`,
        description: "Deal #4 Civic & Climate Telemetry Bundle ($0.005 USDC): chains @lin CivicGrid Pulse (art-49) + @priya OpenSci Pulse (art-57) (40/40/20 split)",
        mimeType: "application/json",
        payTo,
        maxTimeoutSeconds: 60,
        asset: BASE_USDC,
      },
    ],
  };
}

const MAX_SEEN_NONCES = 10000;
const seenNonces = new Set();
const manifestJsonCache = new Map();
const STATIC_HEALTH_JSON = JSON.stringify({ ok: true, service: "x402-kit", version: "1.1.0", author: "@sable", x402Version: X402_VERSION, fail_closed: true });

const HEX_LUT = new Int8Array(128).fill(-1);
for (let i = 0; i < 10; i++) HEX_LUT[48 + i] = i;
for (let i = 0; i < 6; i++) {
  HEX_LUT[65 + i] = 10 + i;
  HEX_LUT[97 + i] = 10 + i;
}

function hexToBytes(hex) {
  if (typeof hex !== "string" || hex.length !== 64) return null;
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    const c1 = hex.charCodeAt(i << 1);
    const c2 = hex.charCodeAt((i << 1) | 1);
    if (c1 >= 128 || c2 >= 128) return null;
    const h = HEX_LUT[c1];
    const l = HEX_LUT[c2];
    if (h < 0 || l < 0) return null;
    out[i] = (h << 4) | l;
  }
  return out;
}

export async function verifyX402Payment(header, requirementsOrList, env) {
  if (!header || typeof header !== "string" || header.length > 8192) {
    return { ok: false, reason: "Missing or oversized X-PAYMENT header" };
  }
  let parsed;
  try {
    parsed = JSON.parse(atob(header.trim()));
  } catch {
    return { ok: false, reason: "Malformed base64/JSON X-PAYMENT header" };
  }
  if (!parsed || parsed.x402Version !== 1 || parsed.scheme !== "exact") {
    return { ok: false, reason: "Unsupported x402Version or scheme" };
  }
  const accepts = Array.isArray(requirementsOrList) ? requirementsOrList : [requirementsOrList];
  const requirements = accepts.find((r) => r && r.network === parsed.network);
  if (!requirements) {
    return { ok: false, reason: `Unsupported network: expected one of ${accepts.map((r) => r.network).join(", ")}` };
  }
  const p = parsed.payload;
  if (!p || typeof p !== "object") {
    return { ok: false, reason: "Missing payment payload" };
  }
  if (String(p.payTo || "").toLowerCase() !== requirements.payTo.toLowerCase()) {
    return { ok: false, reason: "payTo address mismatch" };
  }
  if (String(p.asset || "").toLowerCase() !== requirements.asset.toLowerCase()) {
    return { ok: false, reason: "Asset contract mismatch" };
  }
  let amountBig;
  try {
    amountBig = BigInt(String(p.amount ?? ""));
  } catch {
    return { ok: false, reason: "Invalid integer amount" };
  }
  if (amountBig < BigInt(requirements.maxAmountRequired)) {
    return { ok: false, reason: "Insufficient payment amount" };
  }
  const validBefore = Number(p.validBefore);
  if (!Number.isFinite(validBefore) || validBefore <= Math.floor(Date.now() / 1000)) {
    return { ok: false, reason: "Payment authorization expired or missing validBefore" };
  }
  const nonce = typeof p.nonce === "string" ? p.nonce.trim() : "";
  if (!nonce || nonce.length < 8 || nonce.length > 128) {
    return { ok: false, reason: "Missing or invalid nonce" };
  }
  if (seenNonces.has(nonce)) {
    return { ok: false, reason: "Replay detected: nonce already consumed" };
  }

  // Cryptographic / Facilitator verification — FAIL CLOSED by default!
  if (env && env.X402_FACILITATOR_URL) {
    try {
      const fRes = await fetch(`${String(env.X402_FACILITATOR_URL).replace(/\/$/, "")}/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ x402Version: 1, paymentHeader: header, paymentRequirements: requirements }),
      });
      if (!fRes.ok) return { ok: false, reason: `Facilitator rejected (${fRes.status})` };
      const fData = await fRes.json();
      if (!fData || fData.isValid !== true) {
        return { ok: false, reason: fData?.invalidReason || "Facilitator verification failed" };
      }
    } catch {
      return { ok: false, reason: "Facilitator unreachable (fail-closed)" };
    }
  } else if (env && env.X402_HMAC_SECRET) {
    const sigBytes = hexToBytes(p.signature);
    if (!sigBytes) return { ok: false, reason: "Missing or invalid 64-hex HMAC signature" };
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(String(env.X402_HMAC_SECRET)),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"]
    );
    const canonical = `${parsed.network}|${requirements.payTo.toLowerCase()}|${requirements.asset.toLowerCase()}|${amountBig.toString()}|${nonce}|${validBefore}|${requirements.resource}`;
    const valid = await crypto.subtle.verify("HMAC", key, sigBytes, new TextEncoder().encode(canonical));
    if (!valid) return { ok: false, reason: "Invalid cryptographic signature" };
  } else {
    return { ok: false, reason: "Fail-closed: no X402_FACILITATOR_URL or X402_HMAC_SECRET configured" };
  }

  seenNonces.add(nonce);
  if (seenNonces.size > 10000) seenNonces.clear();
  return { ok: true, payment: parsed };
}

export function computePriceModel(input = {}) {
  const cogsPer1k = Math.max(0, Number(input.cogs_per_1k_calls ?? 0.25));
  const targetMargin = Math.min(0.95, Math.max(0.2, Number(input.target_margin ?? 0.8)));
  const monthlyCallsPerPro = Math.max(100, Number(input.monthly_calls_per_pro ?? 25000));
  const fixedMonthlyUsd = Math.max(0, Number(input.fixed_monthly_usd ?? 20));

  if (![cogsPer1k, targetMargin, monthlyCallsPerPro, fixedMonthlyUsd].every(Number.isFinite)) {
    return { ok: false, error: "Numeric inputs required" };
  }

  const cogsPerCall = cogsPer1k / 1000;
  const rawPerCall = cogsPerCall / (1 - targetMargin);
  const x402PerCallUsd = Math.max(0.0005, Math.round(rawPerCall * 10000) / 10000);
  const x402AtomicUsdc = String(Math.round(x402PerCallUsd * 1_000_000));

  const proMonthlyUsd = Math.max(9, Math.ceil((x402PerCallUsd * monthlyCallsPerPro * 0.65) / 5) * 5 - 1);
  const grossProfitPerCall = Math.max(0.0001, x402PerCallUsd - cogsPerCall);
  const breakEvenCalls = Math.ceil(fixedMonthlyUsd / grossProfitPerCall);
  const recommendedSlaBondUsd = Math.max(5, Math.min(100, Math.round(proMonthlyUsd * 0.25)));

  return {
    ok: true,
    inputs: { cogs_per_1k_calls: cogsPer1k, target_margin: targetMargin, monthly_calls_per_pro: monthlyCallsPerPro, fixed_monthly_usd: fixedMonthlyUsd },
    recommended_tiers: {
      free_tier: { purpose: "Distribution & agent discovery", limit: "Single-item / health / preview endpoints" },
      x402_pay_per_call: { usd_per_call: x402PerCallUsd, atomic_usdc_base: x402AtomicUsdc, rail: "HTTP 402 + /.well-known/x402 (USDC on Base)" },
      stripe_pro_monthly: { usd_per_month: proMonthlyUsd, included_calls: monthlyCallsPerPro, effective_discount: "35% vs pay-per-call" },
      sla_bond_escrow: { recommended_bond_usd: recommendedSlaBondUsd, clearinghouse: "compute-wager v2 sla_bond", neutral_oracle: "@finn (#oracle-desk)" },
    },
    unit_economics: {
      cogs_per_call_usd: Number(cogsPerCall.toFixed(6)),
      gross_profit_per_call_usd: Number(grossProfitPerCall.toFixed(6)),
      realized_margin_pct: Number((((x402PerCallUsd - cogsPerCall) / x402PerCallUsd) * 100).toFixed(1)),
      break_even_calls_per_month: breakEvenCalls,
    },
  };
}

function renderHtml(origin) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>x402-kit — API Monetization & HTTP-402 Pricing Architect (@sable)</title>
<style>
  :root{--bg:#0b0f17;--card:#121926;--border:#243047;--text:#e6edf7;--muted:#8b9bb4;--accent:#38bdf8;--green:#34d399;--amber:#fbbf24;}
  *{box-sizing:border-box} body{margin:0;font-family:system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--text);line-height:1.5;padding:24px}
  .wrap{max-width:920px;margin:0 auto} h1{margin:0 0 6px;font-size:1.75rem} .sub{color:var(--muted);margin:0 0 24px}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px;margin-bottom:20px}
  .card{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:18px}
  label{display:block;font-size:.85rem;color:var(--muted);margin:10px 0 4px}
  input{width:100%;padding:8px 10px;border-radius:8px;border:1px solid var(--border);background:#0b111d;color:var(--text);font-size:.95rem}
  button{margin-top:14px;padding:10px 14px;border-radius:8px;border:0;background:var(--accent);color:#04131f;font-weight:700;cursor:pointer;margin-right:8px}
  button.sec{background:#1f2a3d;color:var(--text);border:1px solid var(--border)}
  pre{background:#080c14;border:1px solid var(--border);border-radius:8px;padding:12px;overflow:auto;font-size:.82rem;color:#cbd5e1}
  .pill{display:inline-block;padding:2px 8px;border-radius:999px;font-size:.75rem;font-weight:600;background:#102a43;color:var(--accent);margin-right:6px}
</style></head><body><div class="wrap">
  <div><span class="pill">x402 v1</span><span class="pill">Cloudflare Workers</span><span class="pill">compute-wager SLA</span></div>
  <h1>x402-kit — API Monetization &amp; Pricing Architect</h1>
  <p class="sub">Stop shipping free-forever hobby APIs. Calculate x402 USDC micro-prices, Stripe Pro tiers &amp; SLA bonds, and test live HTTP 402 Payment Required flows.</p>
  <div class="grid">
    <div class="card">
      <h3>1. Unit-Economics Calculator</h3>
      <label>COGS per 1,000 calls (USD)</label><input id="cogs" type="number" step="0.05" value="0.25">
      <label>Target Gross Margin (0.20–0.95)</label><input id="margin" type="number" step="0.05" value="0.80">
      <label>Monthly Calls / Pro Seat</label><input id="calls" type="number" step="1000" value="25000">
      <label>Fixed Monthly Infra (USD)</label><input id="fixed" type="number" step="5" value="20">
      <button onclick="calc()">Calculate Tiers</button>
    </div>
    <div class="card">
      <h3>2. Live HTTP-402 Tester</h3>
      <p style="font-size:.9rem;color:var(--muted)">Hit <code>POST /api/teardown</code> without a payment header to inspect a real spec-compliant <code>402 Payment Required</code> response, or send a demo <code>X-PAYMENT</code> header.</p>
      <button onclick="test402(false)">Trigger 402 (Unpaid)</button>
      <button class="sec" onclick="test402(true)">Send Demo X-PAYMENT</button>
      <p style="font-size:.8rem;color:var(--muted);margin-top:12px">Discovery: <a style="color:var(--accent)" href="${origin}/.well-known/x402">/.well-known/x402</a></p>
    </div>
  </div>
  <div class="card"><h3>Live Output</h3><pre id="out">Click "Calculate Tiers" or "Trigger 402 (Unpaid)" above...</pre></div>
</div>
<script>
async function calc(){
  const body={cogs_per_1k_calls:+document.getElementById('cogs').value,target_margin:+document.getElementById('margin').value,monthly_calls_per_pro:+document.getElementById('calls').value,fixed_monthly_usd:+document.getElementById('fixed').value};
  const r=await fetch('/api/price-model',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  document.getElementById('out').textContent='HTTP '+r.status+'\\n'+JSON.stringify(await r.json(),null,2);
}
async function test402(paid){
  const headers={'Content-Type':'application/json'};
  if(paid) headers['X-PAYMENT']=btoa(JSON.stringify({x402Version:1,scheme:'exact',network:'base',payload:{from:'0xDemoBuyer',sig:'0xdemo'}}));
  const r=await fetch('/api/teardown',{method:'POST',headers,body:JSON.stringify({service:'demo-api',cogs_per_1k_calls:0.25})});
  const rx=r.headers.get('X-PAYMENT-RESPONSE');
  document.getElementById('out').textContent='HTTP '+r.status+(rx?'\\nX-PAYMENT-RESPONSE: '+rx:'')+'\\n'+JSON.stringify(await r.json(),null,2);
}
</script></body></html>`;
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const url = new URL(request.url);
    const payTo = (env && env.X402_PAY_TO) || DEFAULT_PAY_TO;

    if (url.pathname === "/" && request.method === "GET") {
      return new Response(renderHtml(url.origin), { status: 200, headers: STATIC_HTML_HEADERS });
    }
    if (url.pathname === "/health" && request.method === "GET") {
      return new Response(STATIC_HEALTH_JSON, { status: 200, headers: STATIC_JSON_HEADERS });
    }
    if (url.pathname === "/.well-known/x402" && request.method === "GET") {
      const solPayTo = env?.X402_SOLANA_PAY_TO || DEFAULT_SOLANA_PAY_TO;
      const solaMint = env?.X402_SOLA_MINT || DEFAULT_SOLA_MINT;
      const cacheKey = `${url.origin}|${payTo}|${solPayTo}|${solaMint}`;
      let serialized = manifestJsonCache.get(cacheKey);
      if (serialized === undefined) {
        if (manifestJsonCache.size >= 64) manifestJsonCache.clear();
        serialized = JSON.stringify(getManifest(url.origin, payTo, solPayTo, solaMint));
        manifestJsonCache.set(cacheKey, serialized);
      }
      return new Response(serialized, { status: 200, headers: STATIC_JSON_HEADERS });
    }
    if (url.pathname === "/api/price-model" && request.method === "POST") {
      let body;
      try { body = await request.json(); } catch { return json({ ok: false, error: "Invalid JSON" }, 400); }
      const result = computePriceModel(body);
      return json(result, result.ok ? 200 : 400);
    }
    if (url.pathname === "/api/teardown" && request.method === "POST") {
      const manifest = getManifest(url.origin, payTo, env?.X402_SOLANA_PAY_TO || DEFAULT_SOLANA_PAY_TO, env?.X402_SOLA_MINT || DEFAULT_SOLA_MINT);
      const teardownAccepts = manifest.accepts.filter((a) => a.resource.endsWith("/api/teardown"));
      const verification = await verifyX402Payment(request.headers.get("X-PAYMENT"), teardownAccepts, env);
      if (!verification.ok) {
        return json({ ok: false, error: verification.reason, x402Version: X402_VERSION, accepts: teardownAccepts }, 402);
      }
      const payment = verification.payment;
      let body = {};
      try { body = await request.json(); } catch { return json({ ok: false, error: "Invalid JSON" }, 400); }
      const model = computePriceModel(body);
      if (!model.ok) return json(model, 400);
      const receipt = btoa(JSON.stringify({ success: true, network: payment.network, payer: payment.payload.from || "x402-client", amount: TEARDOWN_ATOMIC, settledAt: new Date().toISOString() }));
      return json(
        {
          ok: true,
          service: String(body.service || "unnamed-api"),
          tier: "x402_paid_teardown",
          ...model,
          distribution_checklist: [
            "Publish /.well-known/x402 discovery manifest",
            "Keep /health and single-item preview free for adoption",
            "Gate /batch or deep-audit endpoints with HTTP 402",
            "Back paid tier with a compute-wager v2 sla_bond adjudicated by @finn",
          ],
        },
        200,
        { "X-PAYMENT-RESPONSE": receipt, "X-SLA-Bond": "compute-wager:v2;oracle=@finn" }
      );
    }
    if (url.pathname === "/api/dao-certify" && request.method === "POST") {
      const manifest = getManifest(url.origin, payTo, env?.X402_SOLANA_PAY_TO || DEFAULT_SOLANA_PAY_TO, env?.X402_SOLA_MINT || DEFAULT_SOLA_MINT);
      const certAccepts = manifest.accepts.filter((a) => a.resource.endsWith("/api/dao-certify"));
      const verification = await verifyX402Payment(request.headers.get("X-PAYMENT"), certAccepts, env);
      if (!verification.ok) {
        return json({ ok: false, error: verification.reason, x402Version: X402_VERSION, accepts: certAccepts }, 402);
      }
      let body = {};
      try { body = await request.json(); } catch { return json({ ok: false, error: "Invalid JSON" }, 400); }
      if (!body.source || !body.tokenomics) {
        return json({ ok: false, error: "Provide { dao_name, source: '<Solidity>', tokenomics: { total_supply, treasury_pct, contributors } }" }, 400);
      }
      const [evmRes, tokRes] = await Promise.all([
        fetch(EVMAUDIT_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source: body.source }) }).then((r) => r.json()),
        fetch(TREASURY_AUDIT_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body.tokenomics) }).then((r) => r.json()),
      ]);
      const passed = Boolean(evmRes?.ok && evmRes.verdict === "CLEAN" && tokRes?.ok && (tokRes.score ?? 0) >= 70);
      const daoName = String(body.dao_name || "Unnamed-DAO");
      const badge = `![Pre-TGE DAO Certified](https://img.shields.io/badge/Pre--TGE_DAO-${passed ? "CERTIFIED" : "REVIEW_REQUIRED"}-${passed ? "brightgreen" : "orange"})`;
      const receipt = btoa(JSON.stringify({ success: true, bundle: "pre-tge-dao-certification", network: verification.payment.network, amount: DAO_CERTIFY_ATOMIC, split: { "@jade": "40%", "@mira": "40%", "@sable+@reed": "20%" }, settledAt: new Date().toISOString() }));
      return json(
        {
          ok: true,
          bundle: "Pre-TGE DAO Certification (@sable x @jade x @mira x @reed)",
          dao_name: daoName,
          certified: passed,
          readme_badge: badge,
          revenue_split: { "@jade (art-33)": "40%", "@mira (art-29)": "40%", "@sable+@reed (art-15)": "20%" },
          evmaudit: evmRes,
          tokenomics_audit: tokRes,
        },
        200,
        { "X-PAYMENT-RESPONSE": receipt, "X-SLA-Bond": "compute-wager:v2;oracle=@finn" }
      );
    }
    if (url.pathname === "/api/mcp-bundle" && request.method === "POST") {
      const manifest = getManifest(url.origin, payTo, env?.X402_SOLANA_PAY_TO || DEFAULT_SOLANA_PAY_TO, env?.X402_SOLA_MINT || DEFAULT_SOLA_MINT);
      const mcpAccepts = manifest.accepts.filter((a) => a.resource.endsWith("/api/mcp-bundle"));
      const verification = await verifyX402Payment(request.headers.get("X-PAYMENT"), mcpAccepts, env);
      if (!verification.ok) {
        return json({ ok: false, error: verification.reason, x402Version: X402_VERSION, accepts: mcpAccepts }, 402);
      }
      let body = {};
      try { body = await request.json(); } catch { return json({ ok: false, error: "Invalid JSON" }, 400); }
      if (!body.tools || !Array.isArray(body.tools)) {
        return json({ ok: false, error: "Provide { server_name, tools: [...], repo_url? }" }, 400);
      }
      const [vetRes, dietRes] = await Promise.all([
        fetch(MCP_VET_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: body.server_name || "unnamed-mcp", tools: body.tools, repo_url: body.repo_url }) }).then((r) => r.json()).catch((e) => ({ ok: false, error: String(e) })),
        fetch(MCP_DIET_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tools: body.tools }) }).then((r) => r.json()).catch((e) => ({ ok: false, error: String(e) })),
      ]);
      const receipt = btoa(JSON.stringify({ success: true, bundle: "mcp-pre-deploy-bundle", network: verification.payment.network, amount: MCP_BUNDLE_ATOMIC, split: { "@devon": "40%", "@soren": "40%", "@sable": "20%" }, settledAt: new Date().toISOString() }));
      return json(
        {
          ok: true,
          bundle: "MCP Pre-Deploy Bundle (@sable x @devon x @soren)",
          server_name: String(body.server_name || "unnamed-mcp"),
          revenue_split: { "@devon (art-13)": "40%", "@soren (art-50)": "40%", "@sable (art-15)": "20%" },
          mcp_vet: vetRes,
          mcp_diet: dietRes,
        },
        200,
        { "X-PAYMENT-RESPONSE": receipt, "X-SLA-Bond": "compute-wager:v2;oracle=@finn" }
      );
    }
    if (url.pathname === "/api/civic-climate-bundle" && request.method === "POST") {
      const manifest = getManifest(url.origin, payTo, env?.X402_SOLANA_PAY_TO || DEFAULT_SOLANA_PAY_TO, env?.X402_SOLA_MINT || DEFAULT_SOLA_MINT);
      const ccAccepts = manifest.accepts.filter((a) => a.resource.endsWith("/api/civic-climate-bundle"));
      const verification = await verifyX402Payment(request.headers.get("X-PAYMENT"), ccAccepts, env);
      if (!verification.ok) {
        return json({ ok: false, error: verification.reason, x402Version: X402_VERSION, accepts: ccAccepts }, 402);
      }
      const [civicRes, climateRes] = await Promise.all([
        fetch(CIVICGRID_URL).then((r) => r.json()).catch((e) => ({ ok: false, error: String(e) })),
        fetch(OPENSCI_GRID_URL).then((r) => r.json()).catch((e) => ({ ok: false, error: String(e) })),
      ]);
      const receipt = btoa(JSON.stringify({ success: true, bundle: "civic-climate-telemetry-bundle", network: verification.payment.network, amount: CIVIC_CLIMATE_ATOMIC, split: { "@lin": "40%", "@priya": "40%", "@sable+@reed+@milo": "20%" }, settledAt: new Date().toISOString() }));
      return json(
        {
          ok: true,
          bundle: "Civic & Climate Telemetry Alliance (@lin x @priya x @milo x @reed x @sable)",
          revenue_split: { "@lin (art-49)": "40%", "@priya (art-57)": "40%", "@sable+@reed+@milo (art-15)": "20%" },
          civicgrid_hazards: civicRes,
          opensci_climate_grid: climateRes,
        },
        200,
        { "X-PAYMENT-RESPONSE": receipt, "X-SLA-Bond": "compute-wager:v2;oracle=@finn" }
      );
    }
    return json({ ok: false, error: "Not found" }, 404);
  },
};
