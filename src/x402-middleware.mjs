/**
 * x402-kit — Zero-dependency HTTP 402 (x402 v1) middleware & unit-economics pricing engine.
 * Runs identically in Cloudflare Workers and Node.js 20+.
 */

export const X402_VERSION = 1;
export const BASE_USDC_ASSET = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const DEFAULT_NETWORK = "base";
export const DEFAULT_SCHEME = "exact";
export const DEFAULT_MAX_TIMEOUT_SECONDS = 300;
export const MAX_PAYMENT_HEADER_BYTES = 16384;

const EVM_NETWORKS = new Set([
  "base",
  "base-sepolia",
  "ethereum",
  "sepolia",
  "optimism",
  "arbitrum",
  "polygon",
]);

const EVM_ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;
const HEX_SIGNATURE_RE = /^0x[a-fA-F0-9]{64,260}$/;
const INTEGER_STRING_RE = /^\d+$/;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

export function encodeBase64Json(value) {
  const json = JSON.stringify(value);
  const bytes = textEncoder.encode(json);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function decodeBase64Json(encoded) {
  if (typeof encoded !== "string" || encoded.trim().length === 0) {
    throw new Error("Base64 header value must be a non-empty string");
  }
  const trimmed = encoded.trim();
  if (trimmed.length > MAX_PAYMENT_HEADER_BYTES) {
    throw new Error(`Header exceeds maximum length of ${MAX_PAYMENT_HEADER_BYTES} bytes`);
  }

  // Normalize URL-safe base64 to standard base64 and restore padding.
  let normalized = trimmed.replace(/-/g, "+").replace(/_/g, "/");
  const remainder = normalized.length % 4;
  if (remainder === 1) {
    throw new Error("Invalid base64 length");
  }
  if (remainder > 0) {
    normalized += "=".repeat(4 - remainder);
  }
  if (!BASE64_RE.test(normalized)) {
    throw new Error("Invalid base64 encoding");
  }

  let binary;
  try {
    binary = atob(normalized);
  } catch {
    throw new Error("Failed to decode base64 payload");
  }

  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }

  let jsonText;
  try {
    jsonText = textDecoder.decode(bytes);
  } catch {
    throw new Error("Decoded base64 payload is not valid UTF-8");
  }

  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error("Decoded X-PAYMENT payload is not valid JSON");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Decoded X-PAYMENT JSON must be an object");
  }
  return parsed;
}

export function encodePaymentHeader(payload) {
  return encodeBase64Json(payload);
}

export function parsePaymentHeader(headerValue) {
  return decodeBase64Json(headerValue);
}

/**
 * Convert a USD amount to 6-decimal atomic USDC units as an exact integer string.
 * Rounds up to prevent margin erosion on micro-priced calls.
 */
export function usdToAtomicUsdc(usdAmount) {
  if (typeof usdAmount !== "number" || !Number.isFinite(usdAmount) || usdAmount <= 0) {
    return "0";
  }
  // Use fixed 9-decimal string scaling with BigInt so large inputs never emit scientific notation.
  const scaledStr = usdAmount.toFixed(9);
  const [wholePart, fracPart = "000000000"] = scaledStr.split(".");
  const microPart = fracPart.slice(0, 6);
  const subMicroPart = fracPart.slice(6, 9);
  let atomic = BigInt(wholePart) * 1_000_000n + BigInt(microPart);
  if (BigInt(subMicroPart) > 0n) {
    atomic += 1n;
  }
  return atomic.toString();
}

export function atomicUsdcToUsd(atomicUnits) {
  const str = String(atomicUnits ?? "0").trim();
  if (!INTEGER_STRING_RE.test(str)) {
    return 0;
  }
  const n = BigInt(str);
  const whole = n / 1_000_000n;
  const frac = (n % 1_000_000n).toString().padStart(6, "0");
  return Number(`${whole}.${frac}`);
}

/**
 * Format SLA bond metadata into a compact structured header value for `X-SLA-Bond`.
 */
export function formatSlaBondHeader(slaBond) {
  if (!slaBond || typeof slaBond !== "object") {
    return null;
  }
  const parts = [];
  const platform = sanitizeHeaderToken(slaBond.platform || "compute-wager");
  if (platform) parts.push(`platform=${platform}`);
  if (slaBond.bondUsdc !== undefined && slaBond.bondUsdc !== null) {
    const bond = Number(slaBond.bondUsdc);
    if (Number.isFinite(bond) && bond >= 0) {
      parts.push(`bondUsdc=${bond}`);
    }
  }
  if (slaBond.oracle) {
    parts.push(`oracle=${sanitizeHeaderToken(slaBond.oracle)}`);
  }
  if (slaBond.slaUptimePct !== undefined && slaBond.slaUptimePct !== null) {
    const uptime = Number(slaBond.slaUptimePct);
    if (Number.isFinite(uptime) && uptime > 0) {
      parts.push(`uptimePct=${uptime}`);
    }
  }
  if (slaBond.maxLatencyMs !== undefined && slaBond.maxLatencyMs !== null) {
    const latency = Number(slaBond.maxLatencyMs);
    if (Number.isFinite(latency) && latency > 0) {
      parts.push(`maxLatencyMs=${Math.round(latency)}`);
    }
  }
  if (slaBond.contractId) {
    parts.push(`contractId=${sanitizeHeaderToken(slaBond.contractId)}`);
  }
  return parts.length > 0 ? parts.join("; ") : null;
}

function sanitizeHeaderToken(value) {
  return String(value).replace(/[\r\n;=]/g, "").trim();
}

async function sha256Hex(input) {
  const bytes = textEncoder.encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const view = new Uint8Array(digest);
  let hex = "0x";
  for (let i = 0; i < view.length; i++) {
    hex += view[i].toString(16).padStart(2, "0");
  }
  return hex;
}

function parseUnsignedBigInt(value, fieldName) {
  if (typeof value === "bigint") {
    if (value < 0n) throw new Error(`${fieldName} must be non-negative`);
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error(`${fieldName} must be a non-negative integer`);
    }
    return BigInt(value);
  }
  if (typeof value === "string" && INTEGER_STRING_RE.test(value.trim())) {
    return BigInt(value.trim());
  }
  throw new Error(`${fieldName} must be a non-negative integer string`);
}

function normalizeRouteRequirement(gateConfig, routePricing, requestUrl) {
  const network = routePricing.network || gateConfig.network || DEFAULT_NETWORK;
  const scheme = routePricing.scheme || gateConfig.scheme || DEFAULT_SCHEME;
  const asset = routePricing.asset || gateConfig.asset || BASE_USDC_ASSET;
  const payTo = routePricing.payTo || gateConfig.payTo;
  const maxTimeoutSeconds = Number.isFinite(Number(routePricing.maxTimeoutSeconds))
    ? Math.max(10, Math.round(Number(routePricing.maxTimeoutSeconds)))
    : gateConfig.maxTimeoutSeconds;

  let maxAmountRequired;
  if (routePricing.maxAmountRequired !== undefined && routePricing.maxAmountRequired !== null) {
    const parsed = parseUnsignedBigInt(routePricing.maxAmountRequired, "maxAmountRequired");
    maxAmountRequired = parsed.toString();
  } else if (routePricing.priceUsd !== undefined && routePricing.priceUsd !== null) {
    maxAmountRequired = usdToAtomicUsdc(Number(routePricing.priceUsd));
  } else {
    throw new Error("routePricing requires either maxAmountRequired or priceUsd");
  }

  const resource = routePricing.resource || requestUrl;
  const description = routePricing.description || "Paid API endpoint protected by x402";
  const mimeType = routePricing.mimeType || "application/json";

  const requirement = {
    scheme,
    network,
    maxAmountRequired,
    resource,
    description,
    mimeType,
    payTo,
    maxTimeoutSeconds,
    asset,
  };

  if (routePricing.extra && typeof routePricing.extra === "object") {
    requirement.extra = routePricing.extra;
  } else if (gateConfig.extra && typeof gateConfig.extra === "object") {
    requirement.extra = gateConfig.extra;
  } else if (asset.toLowerCase() === BASE_USDC_ASSET.toLowerCase()) {
    requirement.extra = { name: "USD Coin", version: "2" };
  }

  return requirement;
}

function validatePaymentStructure(payment, requirement, nowSec) {
  if (payment.x402Version !== X402_VERSION) {
    return {
      ok: false,
      error: `Unsupported x402Version: expected ${X402_VERSION}, got ${String(payment.x402Version)}`,
    };
  }
  if (payment.scheme !== requirement.scheme) {
    return {
      ok: false,
      error: `Invalid payment scheme: expected "${requirement.scheme}", got "${String(payment.scheme)}"`,
    };
  }
  if (payment.network !== requirement.network) {
    return {
      ok: false,
      error: `Invalid payment network: expected "${requirement.network}", got "${String(payment.network)}"`,
    };
  }
  if (!payment.payload || typeof payment.payload !== "object" || Array.isArray(payment.payload)) {
    return {
      ok: false,
      error: "Payment payload object is required",
    };
  }

  const { signature, authorization } = payment.payload;
  if (typeof signature !== "string" || !HEX_SIGNATURE_RE.test(signature)) {
    return {
      ok: false,
      error: "Payment payload.signature must be a 0x-prefixed hex signature (64-260 hex chars)",
    };
  }
  if (!authorization || typeof authorization !== "object" || Array.isArray(authorization)) {
    return {
      ok: false,
      error: "Payment payload.authorization object is required",
    };
  }

  const isEvm = EVM_NETWORKS.has(String(requirement.network).toLowerCase());
  if (typeof authorization.from !== "string" || authorization.from.trim() === "") {
    return { ok: false, error: "authorization.from is required" };
  }
  if (isEvm && !EVM_ADDRESS_RE.test(authorization.from)) {
    return { ok: false, error: "authorization.from must be a valid 0x EVM address" };
  }

  if (typeof authorization.to !== "string" || authorization.to.trim() === "") {
    return { ok: false, error: "authorization.to is required" };
  }
  if (isEvm && !EVM_ADDRESS_RE.test(authorization.to)) {
    return { ok: false, error: "authorization.to must be a valid 0x EVM address" };
  }
  if (authorization.to.toLowerCase() !== requirement.payTo.toLowerCase()) {
    return {
      ok: false,
      error: `authorization.to (${authorization.to}) does not match payTo (${requirement.payTo})`,
    };
  }

  let valueBigInt;
  let requiredBigInt;
  try {
    valueBigInt = parseUnsignedBigInt(authorization.value, "authorization.value");
    requiredBigInt = parseUnsignedBigInt(requirement.maxAmountRequired, "maxAmountRequired");
  } catch (err) {
    return { ok: false, error: err.message };
  }

  if (valueBigInt < requiredBigInt) {
    return {
      ok: false,
      error: `Insufficient payment value: sent ${valueBigInt.toString()}, required at least ${requiredBigInt.toString()}`,
    };
  }

  if (authorization.validAfter !== undefined && authorization.validAfter !== null) {
    let validAfter;
    try {
      validAfter = parseUnsignedBigInt(authorization.validAfter, "authorization.validAfter");
    } catch (err) {
      return { ok: false, error: err.message };
    }
    if (validAfter > BigInt(nowSec + 60)) {
      return { ok: false, error: "Payment authorization is not yet valid (validAfter is in the future)" };
    }
  }

  if (authorization.validBefore !== undefined && authorization.validBefore !== null) {
    let validBefore;
    try {
      validBefore = parseUnsignedBigInt(authorization.validBefore, "authorization.validBefore");
    } catch (err) {
      return { ok: false, error: err.message };
    }
    if (validBefore <= BigInt(nowSec)) {
      return { ok: false, error: "Payment authorization has expired (validBefore <= current time)" };
    }
  }

  if (typeof authorization.nonce !== "string" || authorization.nonce.trim().length < 2) {
    return { ok: false, error: "authorization.nonce must be a non-empty string" };
  }

  return {
    ok: true,
    normalized: {
      from: authorization.from,
      to: authorization.to,
      value: valueBigInt.toString(),
      nonce: authorization.nonce.trim(),
      signature,
    },
  };
}

/**
 * Create a reusable x402 HTTP-402 payment gate.
 *
 * @param {object} config
 * @param {string} config.payTo - Recipient address (e.g. Base 0x address)
 * @param {string} [config.serviceName="x402-kit"]
 * @param {string} [config.serviceVersion="1.0.0"]
 * @param {string} [config.baseUrl]
 * @param {string} [config.network="base"]
 * @param {string} [config.scheme="exact"]
 * @param {string} [config.asset=BASE_USDC_ASSET]
 * @param {number} [config.maxTimeoutSeconds=300]
 * @param {Array<object>} [config.routes=[]] - Paid route descriptors for /.well-known/x402
 * @param {Array<object>} [config.freeRoutes=[]] - Free discovery/calculator route descriptors
 * @param {object|null} [config.slaBond=null] - Optional compute-wager SLA bond metadata
 * @param {string|null} [config.facilitatorUrl=null] - Optional HTTP facilitator base URL
 * @param {Function|null} [config.verifyPayment=null] - Optional async (payment, requirement, request) => { valid, reason?, transaction? }
 * @param {Function} [config.now] - Optional clock returning unix seconds (for deterministic testing)
 */
export function createX402Gate(config = {}) {
  if (!config || typeof config !== "object") {
    throw new Error("createX402Gate requires a config object");
  }
  const network = config.network || DEFAULT_NETWORK;
  const payTo = config.payTo;
  if (typeof payTo !== "string" || payTo.trim() === "") {
    throw new Error("createX402Gate requires a non-empty payTo address");
  }
  if (EVM_NETWORKS.has(network.toLowerCase()) && !EVM_ADDRESS_RE.test(payTo)) {
    throw new Error(`Invalid EVM payTo address for network "${network}": ${payTo}`);
  }

  const gateConfig = {
    serviceName: config.serviceName || "x402-kit",
    serviceVersion: config.serviceVersion || "1.0.0",
    baseUrl: config.baseUrl ? String(config.baseUrl).replace(/\/+$/, "") : "",
    network,
    scheme: config.scheme || DEFAULT_SCHEME,
    asset: config.asset || BASE_USDC_ASSET,
    maxTimeoutSeconds: Number.isFinite(Number(config.maxTimeoutSeconds))
      ? Math.max(10, Math.round(Number(config.maxTimeoutSeconds)))
      : DEFAULT_MAX_TIMEOUT_SECONDS,
    payTo,
    extra: config.extra || null,
    slaBond: config.slaBond || null,
    routes: Array.isArray(config.routes) ? config.routes : [],
    freeRoutes: Array.isArray(config.freeRoutes) ? config.freeRoutes : [],
    facilitatorUrl: config.facilitatorUrl ? String(config.facilitatorUrl).replace(/\/+$/, "") : null,
    verifyPayment: typeof config.verifyPayment === "function" ? config.verifyPayment : null,
    now: typeof config.now === "function" ? config.now : () => Math.floor(Date.now() / 1000),
  };

  function buildCommonHeaders(slaBondOverride) {
    const headers = {
      "X-402-Version": String(X402_VERSION),
    };
    const effectiveSla = slaBondOverride !== undefined ? slaBondOverride : gateConfig.slaBond;
    const slaHeader = formatSlaBondHeader(effectiveSla);
    if (slaHeader) {
      headers["X-SLA-Bond"] = slaHeader;
    }
    return headers;
  }

  function make402Response(requirement, errorMessage, slaBondOverride) {
    const body = {
      x402Version: X402_VERSION,
      error: errorMessage,
      accepts: [requirement],
    };
    const headers = {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...buildCommonHeaders(slaBondOverride),
    };
    return {
      ok: false,
      error: errorMessage,
      requirement,
      headers,
      response: new Response(JSON.stringify(body, null, 2), {
        status: 402,
        statusText: "Payment Required",
        headers,
      }),
    };
  }

  function wellKnownManifest(originOverride) {
    const origin = originOverride
      ? String(originOverride).replace(/\/+$/, "")
      : gateConfig.baseUrl;

    const endpoints = gateConfig.routes.map((route) => {
      const path = route.path || "/";
      const resource = route.resource || (origin ? `${origin}${path}` : path);
      const req = normalizeRouteRequirement(gateConfig, { ...route, resource }, resource);
      return {
        method: (route.method || "POST").toUpperCase(),
        path,
        priceUsd: atomicUsdcToUsd(req.maxAmountRequired),
        accepts: [req],
      };
    });

    const manifest = {
      x402Version: X402_VERSION,
      service: {
        name: gateConfig.serviceName,
        version: gateConfig.serviceVersion,
      },
      payment: {
        scheme: gateConfig.scheme,
        network: gateConfig.network,
        asset: gateConfig.asset,
        assetSymbol: gateConfig.asset.toLowerCase() === BASE_USDC_ASSET.toLowerCase() ? "USDC" : "TOKEN",
        decimals: 6,
        payTo: gateConfig.payTo,
        facilitatorUrl: gateConfig.facilitatorUrl,
      },
      endpoints,
      freeEndpoints: gateConfig.freeRoutes,
    };

    if (gateConfig.slaBond) {
      manifest.slaBond = {
        ...gateConfig.slaBond,
        header: formatSlaBondHeader(gateConfig.slaBond),
      };
    }

    return manifest;
  }

  async function runFacilitatorVerification(payment, requirement, request) {
    if (gateConfig.verifyPayment) {
      const result = await gateConfig.verifyPayment(payment, requirement, request);
      if (!result || result.valid === false || result.isValid === false) {
        return {
          ok: false,
          error: result?.reason || result?.invalidReason || "Payment rejected by facilitator hook",
        };
      }
      return {
        ok: true,
        mode: "facilitator-hook",
        transaction: result.transaction || result.txHash || null,
      };
    }

    if (gateConfig.facilitatorUrl) {
      try {
        const res = await fetch(`${gateConfig.facilitatorUrl}/verify`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            x402Version: X402_VERSION,
            paymentHeader: request.headers.get("X-PAYMENT") || request.headers.get("x-payment"),
            paymentPayload: payment,
            paymentRequirements: requirement,
          }),
        });
        if (!res.ok) {
          return {
            ok: false,
            error: `Facilitator verification failed with HTTP ${res.status}`,
          };
        }
        const data = await res.json();
        if (data?.isValid === false || data?.valid === false) {
          return {
            ok: false,
            error: data.invalidReason || data.reason || "Payment rejected by remote facilitator",
          };
        }
        return {
          ok: true,
          mode: "facilitator-http",
          transaction: data?.transaction || data?.txHash || null,
        };
      } catch (err) {
        return {
          ok: false,
          error: `Facilitator verification error: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    return { ok: true, mode: "local-verified", transaction: null };
  }

  async function guard(request, routePricing = {}) {
    const requestUrl = request?.url || "/";
    const requirement = normalizeRouteRequirement(gateConfig, routePricing, requestUrl);
    const slaOverride = routePricing.slaBond !== undefined ? routePricing.slaBond : gateConfig.slaBond;

    const rawHeader =
      request?.headers?.get("X-PAYMENT") ??
      request?.headers?.get("x-payment") ??
      null;

    if (!rawHeader || rawHeader.trim() === "") {
      return make402Response(requirement, "X-PAYMENT header is required", slaOverride);
    }

    let payment;
    try {
      payment = parsePaymentHeader(rawHeader);
    } catch (err) {
      return make402Response(requirement, `Invalid X-PAYMENT header: ${err.message}`, slaOverride);
    }

    const nowSec = Math.floor(Number(gateConfig.now()));
    const structural = validatePaymentStructure(payment, requirement, nowSec);
    if (!structural.ok) {
      return make402Response(requirement, structural.error, slaOverride);
    }

    const verification = await runFacilitatorVerification(payment, requirement, request);
    if (!verification.ok) {
      return make402Response(requirement, verification.error, slaOverride);
    }

    const canonicalReceiptSeed = JSON.stringify({
      v: X402_VERSION,
      scheme: requirement.scheme,
      network: requirement.network,
      asset: requirement.asset.toLowerCase(),
      from: structural.normalized.from.toLowerCase(),
      to: structural.normalized.to.toLowerCase(),
      value: structural.normalized.value,
      nonce: structural.normalized.nonce,
      signature: structural.normalized.signature.toLowerCase(),
    });

    const transaction = verification.transaction || (await sha256Hex(canonicalReceiptSeed));

    const receipt = {
      success: true,
      transaction,
      network: requirement.network,
      asset: requirement.asset,
      payer: structural.normalized.from,
      payTo: requirement.payTo,
      amount: structural.normalized.value,
      verificationMode: verification.mode,
    };

    const receiptHeader = encodeBase64Json(receipt);
    const headers = {
      ...buildCommonHeaders(slaOverride),
      "X-PAYMENT-RESPONSE": receiptHeader,
    };

    return {
      ok: true,
      payment,
      requirement,
      receipt,
      headers,
    };
  }

  return {
    wellKnownManifest,
    guard,
  };
}

function clampNumber(rawValue, fallback, min, max, fieldName, warnings) {
  if (rawValue === undefined || rawValue === null || rawValue === "") {
    return fallback;
  }
  const n = Number(rawValue);
  if (!Number.isFinite(n)) {
    warnings.push(`${fieldName} was not a finite number; reverted to default (${fallback}).`);
    return fallback;
  }
  if (n < min) {
    warnings.push(`${fieldName} (${n}) was clamped to minimum (${min}).`);
    return min;
  }
  if (n > max) {
    warnings.push(`${fieldName} (${n}) was clamped to maximum (${max}).`);
    return max;
  }
  return n;
}

function roundTo(value, decimals = 6) {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

const CLEAN_PRO_TIERS = [
  9, 19, 29, 49, 79, 99, 149, 199, 299, 499, 799, 999, 1499, 1999, 2999, 4999,
];

function snapToCleanMonthlyTier(rawUsd) {
  if (!Number.isFinite(rawUsd) || rawUsd <= 9) return 9;
  for (const tier of CLEAN_PRO_TIERS) {
    if (rawUsd <= tier) return tier;
  }
  if (rawUsd <= 50_000) {
    return Math.ceil(rawUsd / 500) * 500;
  }
  return Math.ceil(rawUsd / 1000) * 1000;
}

function snapBondUsdc(rawUsd) {
  if (!Number.isFinite(rawUsd) || rawUsd <= 25) return 25;
  if (rawUsd <= 250) return Math.ceil(rawUsd / 25) * 25;
  if (rawUsd <= 1000) return Math.ceil(rawUsd / 50) * 50;
  if (rawUsd <= 10_000) return Math.ceil(rawUsd / 100) * 100;
  return Math.min(1_000_000, Math.ceil(rawUsd / 500) * 500);
}

/**
 * Compute API monetization unit economics:
 * COGS/1k calls, recommended x402 USDC micro-price, Stripe Pro monthly tier,
 * break-even call volume & subscribers, and compute-wager SLA bond size.
 */
export function calculatePricingModel(input = {}) {
  const safeInput = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const warnings = [];

  const infraCostPer1kCallsUsd = clampNumber(
    safeInput.infraCostPer1kCallsUsd ?? safeInput.computeCostPer1kUsd,
    0.02,
    0,
    1_000_000,
    "infraCostPer1kCallsUsd",
    warnings
  );
  const upstreamApiCostPer1kCallsUsd = clampNumber(
    safeInput.upstreamApiCostPer1kCallsUsd ?? safeInput.upstreamCostPer1kUsd,
    0.15,
    0,
    1_000_000,
    "upstreamApiCostPer1kCallsUsd",
    warnings
  );
  const fixedMonthlyCostUsd = clampNumber(
    safeInput.fixedMonthlyCostUsd,
    50,
    0,
    100_000_000,
    "fixedMonthlyCostUsd",
    warnings
  );
  const targetGrossMarginPct = clampNumber(
    safeInput.targetGrossMarginPct,
    75,
    10,
    95,
    "targetGrossMarginPct",
    warnings
  );
  const expectedMonthlyCalls = Math.round(
    clampNumber(
      safeInput.expectedMonthlyCalls,
      100_000,
      0,
      1_000_000_000_000,
      "expectedMonthlyCalls",
      warnings
    )
  );
  const avgMonthlyCallsPerProUser = Math.round(
    clampNumber(
      safeInput.avgMonthlyCallsPerProUser,
      25_000,
      1,
      100_000_000_000,
      "avgMonthlyCallsPerProUser",
      warnings
    )
  );
  const stripeFeePct = clampNumber(
    safeInput.stripeFeePct,
    2.9,
    0,
    20,
    "stripeFeePct",
    warnings
  );
  const stripeFixedFeeUsd = clampNumber(
    safeInput.stripeFixedFeeUsd,
    0.3,
    0,
    25,
    "stripeFixedFeeUsd",
    warnings
  );
  const x402SettlementFeePct = clampNumber(
    safeInput.x402SettlementFeePct,
    0.5,
    0,
    20,
    "x402SettlementFeePct",
    warnings
  );
  const slaUptimePct = clampNumber(
    safeInput.slaUptimePct,
    99.9,
    90,
    99.999,
    "slaUptimePct",
    warnings
  );

  // 1. Unit Economics (COGS)
  const cogsPer1kCallsUsd = roundTo(infraCostPer1kCallsUsd + upstreamApiCostPer1kCallsUsd, 6);
  const cogsPerCallUsd = cogsPer1kCallsUsd / 1000;

  // 2. x402 Per-Call Micro-Price
  const settlementFeeRatio = x402SettlementFeePct / 100;
  let effectiveTargetMarginRatio = targetGrossMarginPct / 100;
  if (effectiveTargetMarginRatio + settlementFeeRatio >= 0.96) {
    effectiveTargetMarginRatio = Math.max(0.1, 0.95 - settlementFeeRatio);
    warnings.push(
      `Combined targetGrossMarginPct + x402SettlementFeePct exceeded 96%; adjusted margin target to ${roundTo(
        effectiveTargetMarginRatio * 100,
        2
      )}%.`
    );
  }

  const rawX402PricePerCall =
    cogsPerCallUsd > 0 ? cogsPerCallUsd / (1 - settlementFeeRatio - effectiveTargetMarginRatio) : 0;

  // Enforce a $0.0001 (100 atomic USDC) floor to prevent zero-price hobbyism.
  const minMicroPriceUsd = 0.0001;
  const unroundedX402Price = Math.max(minMicroPriceUsd, rawX402PricePerCall);
  const atomicUsdcUnits = usdToAtomicUsdc(unroundedX402Price);
  const recommendedPricePerCallUsd = atomicUsdcToUsd(atomicUsdcUnits);
  const recommendedPricePer1kCallsUsd = roundTo(recommendedPricePerCallUsd * 1000, 4);

  const netRevenuePerCallUsd = recommendedPricePerCallUsd * (1 - settlementFeeRatio);
  const contributionPerCallUsd = netRevenuePerCallUsd - cogsPerCallUsd;
  const effectiveGrossMarginPct =
    recommendedPricePerCallUsd > 0
      ? roundTo((contributionPerCallUsd / recommendedPricePerCallUsd) * 100, 2)
      : 0;

  // 3. Stripe Pro Monthly Tier
  const stripeFeeRatio = stripeFeePct / 100;
  const proCogsUsd = cogsPerCallUsd * avgMonthlyCallsPerProUser;
  const x402EquivalentMonthlyUsd = recommendedPricePerCallUsd * avgMonthlyCallsPerProUser;

  const proMarginDenom = Math.max(0.05, 1 - stripeFeeRatio - effectiveTargetMarginRatio);
  const minProPriceForMargin = (proCogsUsd + stripeFixedFeeUsd) / proMarginDenom;
  const discountedPaygBenchmark = x402EquivalentMonthlyUsd * 0.85;
  const recommendedProMonthlyUsd = snapToCleanMonthlyTier(
    Math.max(9, minProPriceForMargin, discountedPaygBenchmark)
  );

  const stripeFeeUsd = roundTo(recommendedProMonthlyUsd * stripeFeeRatio + stripeFixedFeeUsd, 2);
  const netMonthlyRevenuePerProUserUsd = roundTo(recommendedProMonthlyUsd - stripeFeeUsd, 2);
  const proContributionUsd = netMonthlyRevenuePerProUserUsd - proCogsUsd;
  const proGrossMarginPct =
    recommendedProMonthlyUsd > 0
      ? roundTo((proContributionUsd / recommendedProMonthlyUsd) * 100, 2)
      : 0;
  const effectiveProPer1kCallsUsd = roundTo(
    (recommendedProMonthlyUsd / avgMonthlyCallsPerProUser) * 1000,
    4
  );
  const discountVsX402Pct =
    x402EquivalentMonthlyUsd > 0
      ? roundTo(((x402EquivalentMonthlyUsd - recommendedProMonthlyUsd) / x402EquivalentMonthlyUsd) * 100, 1)
      : 0;

  // 4. Break-Even Analysis
  const x402BreakEvenCalls =
    fixedMonthlyCostUsd === 0
      ? 0
      : contributionPerCallUsd > 0
      ? Math.ceil(fixedMonthlyCostUsd / contributionPerCallUsd)
      : null;

  const stripeBreakEvenSubscribers =
    fixedMonthlyCostUsd === 0
      ? 0
      : proContributionUsd > 0
      ? Math.ceil(fixedMonthlyCostUsd / proContributionUsd)
      : null;

  const projectedMonthlyRevenueUsd = roundTo(recommendedPricePerCallUsd * expectedMonthlyCalls, 2);
  const projectedMonthlyCogsUsd = roundTo(cogsPerCallUsd * expectedMonthlyCalls, 2);
  const projectedMonthlyGrossProfitUsd = roundTo(contributionPerCallUsd * expectedMonthlyCalls, 2);
  const projectedMonthlyNetProfitUsd = roundTo(
    projectedMonthlyGrossProfitUsd - fixedMonthlyCostUsd,
    2
  );
  const isProfitableAtExpectedVolume = projectedMonthlyNetProfitUsd >= 0;

  if (!isProfitableAtExpectedVolume && expectedMonthlyCalls > 0) {
    warnings.push(
      `Expected volume (${expectedMonthlyCalls.toLocaleString("en-US")} calls/mo) is below x402 break-even (${
        x402BreakEvenCalls === null ? "unreachable" : x402BreakEvenCalls.toLocaleString("en-US")
      } calls/mo).`
    );
  }

  // 5. Recommended compute-wager SLA Bond Size
  let uptimeMultiplier = 1.0;
  if (slaUptimePct >= 99.99) uptimeMultiplier = 2.5;
  else if (slaUptimePct >= 99.9) uptimeMultiplier = 1.5;
  else if (slaUptimePct < 99.5) uptimeMultiplier = 0.75;

  const monthlyRevenueAtRisk = Math.max(
    recommendedProMonthlyUsd * 2,
    projectedMonthlyRevenueUsd * 0.1
  );
  const recommendedBondUsdc = snapBondUsdc(monthlyRevenueAtRisk * uptimeMultiplier);
  const suggestedPayoutOnBreachUsdc = recommendedBondUsdc;

  return {
    inputs: {
      infraCostPer1kCallsUsd,
      upstreamApiCostPer1kCallsUsd,
      fixedMonthlyCostUsd,
      targetGrossMarginPct,
      expectedMonthlyCalls,
      avgMonthlyCallsPerProUser,
      stripeFeePct,
      stripeFixedFeeUsd,
      x402SettlementFeePct,
      slaUptimePct,
    },
    unitEconomics: {
      cogsPer1kCallsUsd,
      cogsPerCallUsd: roundTo(cogsPerCallUsd, 8),
      targetGrossMarginPct,
      netRevenuePerCallUsd: roundTo(netRevenuePerCallUsd, 8),
      contributionPerCallUsd: roundTo(contributionPerCallUsd, 8),
    },
    x402: {
      recommendedPricePerCallUsd,
      recommendedPricePer1kCallsUsd,
      atomicUsdcUnits,
      asset: BASE_USDC_ASSET,
      network: DEFAULT_NETWORK,
      effectiveGrossMarginPct,
    },
    stripe: {
      recommendedProMonthlyUsd,
      includedMonthlyCalls: avgMonthlyCallsPerProUser,
      effectivePer1kCallsUsd: effectiveProPer1kCallsUsd,
      stripeFeeUsd,
      netMonthlyRevenuePerProUserUsd,
      proGrossMarginPct,
      discountVsX402Pct,
    },
    breakEven: {
      x402BreakEvenCalls,
      stripeBreakEvenSubscribers,
      projectedMonthlyRevenueUsd,
      projectedMonthlyCogsUsd,
      projectedMonthlyGrossProfitUsd,
      projectedMonthlyNetProfitUsd,
      isProfitableAtExpectedVolume,
    },
    slaBond: {
      platform: "compute-wager",
      recommendedBondUsdc,
      slaUptimePct,
      suggestedPayoutOnBreachUsdc,
      oracleRecommendation: "Neutral 3rd-party oracle via compute-wager (e.g. @finn / #oracle-desk)",
      rationale: `Sized at ${uptimeMultiplier}x monthly revenue-at-risk (${roundTo(
        monthlyRevenueAtRisk,
        2
      )} USD base) for a ${slaUptimePct}% uptime guarantee.`,
    },
    warnings,
  };
}
