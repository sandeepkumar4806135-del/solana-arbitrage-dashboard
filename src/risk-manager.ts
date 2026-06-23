/**
 * ============================================================================
 * RISK MANAGER — Circuit Breakers & Position Sizing
 * ============================================================================
 *
 * Provides safety checks that must pass before any arbitrage trade is executed.
 * Each opportunity is validated against the configured risk parameters:
 *
 *   - Max Price Impact %  (circuit breaker for low-liquidity pools)
 *   - Max Position Size   (prevents over-allocating capital)
 *   - Min Spread Threshold (avoid unprofitable trades after fees)
 *   - Blacklist Check      (skip known bad pools/mints)
 *   - Balance Check        (ensure wallet has enough funds)
 *   - Max Concurrent Trades (limit parallelism)
 */

import { getConfig } from './config';
import { ArbitrageOpportunity, BotConfig } from './types';
import { getSolBalance } from './wallet-manager';
import { getConnection } from './rpc-manager';

/** Tracks currently executing trades for concurrency limiting */
const _activeTradeIds = new Set<string>();

/**
 * Register a trade as "in-progress" for concurrency tracking.
 */
export function registerActiveTrade(opportunityId: string): void {
  _activeTradeIds.add(opportunityId);
}

/**
 * Unregister a completed/failed trade.
 */
export function unregisterActiveTrade(opportunityId: string): void {
  _activeTradeIds.delete(opportunityId);
}

/**
 * Get the number of currently executing trades.
 */
export function getActiveTradeCount(): number {
  return _activeTradeIds.size;
}

/**
 * Validate an arbitrage opportunity against all configured risk parameters.
 *
 * Returns an object with:
 *   - passed: boolean — whether all checks pass
 *   - reasons: string[] — list of reasons if failed
 */
export async function validateOpportunity(
  opportunity: ArbitrageOpportunity,
): Promise<{ passed: boolean; reasons: string[] }> {
  const config = getConfig();
  const reasons: string[] = [];

  // ── 1. Max Price Impact Check ──
  if (opportunity.priceImpact > config.maxPriceImpactPct) {
    reasons.push(
      `Price impact ${opportunity.priceImpact.toFixed(2)}% exceeds max ${config.maxPriceImpactPct}%`,
    );
  }

  // ── 2. Min Spread Threshold Check ──
  const minSpreadPct = config.minSpreadBps / 100;
  if (opportunity.spread < minSpreadPct) {
    reasons.push(
      `Spread ${opportunity.spread.toFixed(3)}% below minimum ${minSpreadPct.toFixed(2)}%`,
    );
  }

  // ── 3. Max Position Size ──
  if (opportunity.requiredCapital > config.maxPositionSizeSol) {
    reasons.push(
      `Required capital ${opportunity.requiredCapital.toFixed(2)} SOL exceeds max position ${config.maxPositionSizeSol} SOL`,
    );
  }

  // ── 4. Blacklist Check — Pool Addresses ──
  for (const pool of opportunity.poolAddresses) {
    if (config.blacklistedPools.includes(pool)) {
      reasons.push(`Pool ${pool.slice(0, 8)}... is blacklisted`);
    }
  }

  // ── 5. Blacklist Check — Mint Addresses ──
  for (const mint of opportunity.route) {
    if (config.blacklistedMints.includes(mint)) {
      reasons.push(`Mint ${mint.slice(0, 8)}... is blacklisted`);
    }
  }

  // ── 6. Balance Check ──
  try {
    const connection = getConnection();
    const solBalance = await getSolBalance(connection);
    if (solBalance < opportunity.requiredCapital * 1.1) {
      // 10% buffer for gas + priority fees
      reasons.push(
        `Insufficient SOL balance: ${solBalance.toFixed(4)} SOL (need ${opportunity.requiredCapital.toFixed(4)} SOL)`,
      );
    }
  } catch {
    reasons.push('Failed to check wallet balance');
  }

  // ── 7. Max Concurrent Trades ──
  if (_activeTradeIds.size >= config.maxConcurrentTrades) {
    reasons.push(
      `Max concurrent trades reached (${config.maxConcurrentTrades})`,
    );
  }

  // ── 8. Profitability Threshold (net after fees) ──
  if (opportunity.estimatedProfit < config.profitThresholdSol) {
    reasons.push(
      `Estimated profit ${opportunity.estimatedProfit.toFixed(6)} SOL below threshold ${config.profitThresholdSol} SOL`,
    );
  }

  // ── 9. Confidence Threshold ──
  if (opportunity.confidence < 0.5) {
    reasons.push(
      `Confidence score ${(opportunity.confidence * 100).toFixed(0)}% is too low`,
    );
  }

  return {
    passed: reasons.length === 0,
    reasons,
  };
}

/**
 * Calculate the optimal position size for an opportunity.
 * This factors in available balance, max position size, and the
 * liquidity available on the DEX.
 *
 * Returns the position size in SOL (or equivalent).
 */
export function calculatePositionSize(
  opportunity: ArbitrageOpportunity,
  availableBalanceSol: number,
): number {
  const config = getConfig();

  // Start with the required capital from the opportunity
  let size = opportunity.requiredCapital;

  // Cap at max position size
  size = Math.min(size, config.maxPositionSizeSol);

  // Cap at available balance (minus 10% buffer for fees)
  const maxAffordable = availableBalanceSol * 0.9;
  size = Math.min(size, maxAffordable);

  // Don't go below a minimum meaningful size (0.01 SOL)
  size = Math.max(size, 0.01);

  return size;
}

/**
 * Check if the wallet has enough SOL for gas fees on a trade.
 * Estimates gas + priority fee and compares to current balance.
 */
export async function hasSufficientGas(
  estimatedGasSol: number,
  priorityFeeSol: number,
  jitoTipSol: number = 0,
): Promise<boolean> {
  try {
    const connection = getConnection();
    const balance = await getSolBalance(connection);
    const totalGas = estimatedGasSol + priorityFeeSol + jitoTipSol;
    return balance >= totalGas * 1.5; // 50% safety buffer
  } catch {
    return false;
  }
}

/**
 * Get all current risk metrics for the dashboard UI.
 */
export function getRiskMetrics(): {
  activeTrades: number;
  maxConcurrentTrades: number;
  circuitBreakerImpactPct: number;
} {
  const config = getConfig();
  return {
    activeTrades: _activeTradeIds.size,
    maxConcurrentTrades: config.maxConcurrentTrades,
    circuitBreakerImpactPct: config.maxPriceImpactPct,
  };
}