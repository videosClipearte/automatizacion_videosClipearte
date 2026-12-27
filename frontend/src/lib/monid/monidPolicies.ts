// src/lib/monid/monidPolicies.ts
import type { MonidRunContext, MonidTier } from './monidTypes';

export const MONID_HOURLY_FREE_LIMIT = 50;
export const MONID_DAILY_FREE_LIMIT = 200;
export const MONID_MAX_SINGLE_CALL_USD = 0.05; // Protege de endpoints caros ($1.0500)
export const MONID_INITIAL_CREDIT_USD = 1.0;

export interface EndpointCatalogSpec {
  endpoint: string;
  provider: string;
  tier: MonidTier;
  estimatedCostUsd: number;
  description: string;
}

export const FREE_SOCIAL_ENDPOINTS: Record<string, EndpointCatalogSpec> = {
  '/free/tiktok/profile': {
    endpoint: '/free/tiktok/profile',
    provider: 'sft',
    tier: 'FREE',
    estimatedCostUsd: 0.0,
    description: 'Perfil público de TikTok ($0.00)',
  },
  '/free/tiktok/videos': {
    endpoint: '/free/tiktok/videos',
    provider: 'sft',
    tier: 'FREE',
    estimatedCostUsd: 0.0,
    description: 'Últimos videos públicos de cuenta TikTok ($0.00)',
  },
  '/free/tiktok/video': {
    endpoint: '/free/tiktok/video',
    provider: 'sft',
    tier: 'FREE',
    estimatedCostUsd: 0.0,
    description: 'Detalle de un video de TikTok ($0.00)',
  },
  '/free/tiktok/comments': {
    endpoint: '/free/tiktok/comments',
    provider: 'sft',
    tier: 'FREE',
    estimatedCostUsd: 0.0,
    description: 'Comentarios de primer nivel de un video TikTok ($0.00)',
  },
  '/free/tiktok/transcript': {
    endpoint: '/free/tiktok/transcript',
    provider: 'sft',
    tier: 'FREE',
    estimatedCostUsd: 0.0,
    description: 'Transcripción con marcas de tiempo ($0.00)',
  },
  '/free/tiktok/search': {
    endpoint: '/free/tiktok/search',
    provider: 'sft',
    tier: 'FREE',
    estimatedCostUsd: 0.0,
    description: 'Búsqueda de tendencias en TikTok ($0.00)',
  },
};

export const LOW_COST_PAID_CATALOG: Record<string, EndpointCatalogSpec> = {
  '/tiktok/video': {
    endpoint: '/tiktok/video',
    provider: 'tiktok-catalog',
    tier: 'PAID_CATALOG',
    estimatedCostUsd: 0.002,
    description: 'Lectura puntual de video en catálogo de bajo costo',
  },
  '/tiktok/following': {
    endpoint: '/tiktok/following',
    provider: 'tiktok-catalog',
    tier: 'PAID_CATALOG',
    estimatedCostUsd: 0.004,
    description: 'Mapeo de cuentas seguidas para inteligencia de nicho',
  },
  '/tiktok/collection-videos': {
    endpoint: '/tiktok/collection-videos',
    provider: 'tiktok-catalog',
    tier: 'PAID_CATALOG',
    estimatedCostUsd: 0.004,
    description: 'Videos de colección de referencias del nicho',
  },
};

// Patrones de endpoints estrictamente prohibidos para proteger el $1.00 inicial
const HARD_BLOCKED_PATTERNS: Array<{ pattern: RegExp; reason: string; costHint: string }> = [
  {
    pattern: /buying[-_]?intent|score[-_]?buying/i,
    reason: 'Score Buying Intent está prohibido por alto costo ($1.0500 > $1.00 de crédito inicial).',
    costHint: '$1.0500',
  },
  {
    pattern: /read[-_]?profile[-_]?feed|\/tiktok\/profile[-_]?feed|\/tiktok\/feed/i,
    reason: 'Read Profile Feed ($0.0140) está bloqueado; usa /free/tiktok/videos ($0.00).',
    costHint: '$0.0140',
  },
];

export class MonidPolicyViolationError extends Error {
  public readonly code = 'BLOCKED_POLICY';
  public readonly endpoint: string;

  constructor(endpoint: string, message: string) {
    super(message);
    this.name = 'MonidPolicyViolationError';
    this.endpoint = endpoint;
  }
}

export class MonidBudgetExceededError extends Error {
  public readonly code = 'BUDGET_EXCEEDED';
  public readonly requestedUsd: number;
  public readonly limitUsd: number;

  constructor(message: string, requestedUsd: number, limitUsd: number) {
    super(message);
    this.name = 'MonidBudgetExceededError';
    this.requestedUsd = requestedUsd;
    this.limitUsd = limitUsd;
  }
}

export class MonidRateLimitError extends Error {
  public readonly code = 'RATE_LIMITED';
  public readonly retryAfterSec: number;

  constructor(message: string, retryAfterSec: number) {
    super(message);
    this.name = 'MonidRateLimitError';
    this.retryAfterSec = retryAfterSec;
  }
}

export interface PolicyEvaluationInput {
  endpoint: string;
  provider?: string;
  runContext: MonidRunContext;
  triggeredByFreeRateLimit?: boolean;
  paidFallbackEnabled: boolean;
  currentRunPaidSpendUsd: number;
  lifetimePaidSpendUsd: number;
  maxPaidSpendUsd: number;
  maxWalletCapUsd: number;
}

export function evaluateMonidPolicy(input: PolicyEvaluationInput): EndpointCatalogSpec {
  const cleanEndpoint = input.endpoint.trim();

  // 1. Revisar lista negra dura (Score Buying Intent $1.0500, Read Profile Feed $0.0140, etc.)
  for (const rule of HARD_BLOCKED_PATTERNS) {
    if (rule.pattern.test(cleanEndpoint)) {
      throw new MonidPolicyViolationError(cleanEndpoint, rule.reason);
    }
  }

  // 2. Prioridad 1: Free Social API ($0.00 con provider "sft")
  const freeSpec = FREE_SOCIAL_ENDPOINTS[cleanEndpoint];
  if (freeSpec) {
    if (input.provider && input.provider !== 'sft') {
      throw new MonidPolicyViolationError(
        cleanEndpoint,
        `El endpoint gratuito ${cleanEndpoint} exige provider: "sft" (recibido: "${input.provider}").`
      );
    }
    return freeSpec;
  }

  // 3. Catálogo de pago de bajo costo: requiere condición explícita + doble candado de presupuesto
  const paidSpec = LOW_COST_PAID_CATALOG[cleanEndpoint];
  if (!paidSpec) {
    throw new MonidPolicyViolationError(
      cleanEndpoint,
      `Endpoint "${cleanEndpoint}" no está en la allowlist gratuita ni en el catálogo de bajo costo autorizado.`
    );
  }

  if (paidSpec.estimatedCostUsd > MONID_MAX_SINGLE_CALL_USD) {
    throw new MonidPolicyViolationError(
      cleanEndpoint,
      `Costo unitario ($${paidSpec.estimatedCostUsd.toFixed(4)}) supera el tope de seguridad ($${MONID_MAX_SINGLE_CALL_USD.toFixed(2)}).`
    );
  }

  const allowedByRateLimitFallback =
    Boolean(input.triggeredByFreeRateLimit) && Boolean(input.paidFallbackEnabled);
  const allowedByExplicitNicheAudit = input.runContext === 'NICHE_INTEL_EXPLICIT';

  if (!allowedByRateLimitFallback && !allowedByExplicitNicheAudit) {
    throw new MonidPolicyViolationError(
      cleanEndpoint,
      `Catálogo de pago bloqueado para "${cleanEndpoint}" en contexto ${input.runContext}. Solo se permite ante RATE_LIMITED (con fallback habilitado) o en auditoría explícita de nicho.`
    );
  }

  const projectedRunSpend = Number((input.currentRunPaidSpendUsd + paidSpec.estimatedCostUsd).toFixed(6));
  if (projectedRunSpend > input.maxPaidSpendUsd) {
    throw new MonidBudgetExceededError(
      `Presupuesto por ejecución excedido: $${projectedRunSpend.toFixed(4)} > MAX_PAID_SPEND_USD ($${input.maxPaidSpendUsd.toFixed(4)}).`,
      projectedRunSpend,
      input.maxPaidSpendUsd
    );
  }

  const safeWalletCap = Math.min(input.maxWalletCapUsd, MONID_INITIAL_CREDIT_USD - 0.01);
  const projectedLifetimeSpend = Number((input.lifetimePaidSpendUsd + paidSpec.estimatedCostUsd).toFixed(6));
  if (projectedLifetimeSpend > safeWalletCap) {
    throw new MonidBudgetExceededError(
      `Protección del $1.00 inicial activada: gasto acumulado $${projectedLifetimeSpend.toFixed(4)} superaría el tope de billetera ($${safeWalletCap.toFixed(4)}).`,
      projectedLifetimeSpend,
      safeWalletCap
    );
  }

  return {
    ...paidSpec,
    provider: input.provider || paidSpec.provider,
  };
}

/** Obtiene día UTC ('YYYY-MM-DD') y hora UTC (0..23) deterministas */
export function getUtcDayAndHour(now: Date = new Date()): { utcDay: string; utcHour: number } {
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(now.getUTCDate()).padStart(2, '0');
  return {
    utcDay: `${yyyy}-${mm}-${dd}`,
    utcHour: now.getUTCHours(),
  };
}
