/**
 * ============================================================================
 * COMPUTE BUDGET MANAGER
 * ============================================================================
 * Manages dynamic priority fees and compute unit limits for Solana transactions.
 *
 * During high-congestion periods, outbidding competitors with a higher
 * compute unit price (microLamports per CU) is critical for landing
 * arbitrage transactions before the opportunity vanishes.
 *
 * Key concepts:
 *   - ComputeUnitLimit: max CUs this tx can consume (default 200k-1.4M)
 *   - ComputeUnitPrice: microLamports per CU the validator will be paid
 *   - Priority Fee = ComputeUnitLimit * ComputeUnitPrice / 1_000_000 (in SOL)
 *
 * Reference: https://docs.solana.com/developing/prioritization-fee
 */

import {
  ComputeBudgetProgram,
  TransactionInstruction,
} from '@solana/web3.js';
import { getConfig } from './config';
import { PriorityFeeStrategy } from './types';

/** Default CU estimates per operation type */
const CU_ESTIMATES = {
  SIMPLE_SWAP: 200_000,
  MULTI_HOP_SWAP: 400_000,
  TRIANGULAR_ARB: 600_000,
  COMPLEX_ROUTE: 1_000_000,
};

/** Recent priority fee samples for the "market" strategy (microLamports) */
let _recentFeeSamples: number[] = [];

/**
 * Record a recent priority fee observation from the network.
 * Used by the "market" strategy to dynamically adjust.
 */
export function recordFeeSample(feeMicroLamports: number): void {
  _recentFeeSamples.push(feeMicroLamports);
  // Keep only the last 20 samples
  if (_recentFeeSamples.length > 20) {
    _recentFeeSamples.shift();
  }
}

/**
 * Get the current recommended priority fee based on strategy.
 *
 * - CUSTOM: Uses the user's configured custom priority fee.
 * - MARKET: Uses the median of recent fee samples with a 10% buffer.
 * - AGGRESSIVE: Uses the 90th percentile of recent samples (or a high default).
 */
export function getRecommendedPriorityFee(strategy?: PriorityFeeStrategy): number {
  const config = getConfig();
  const strat = strategy || config.priorityFeeStrategy;

  switch (strat) {
    case PriorityFeeStrategy.CUSTOM:
      return config.customPriorityFeeLamports;

    case PriorityFeeStrategy.AGGRESSIVE: {
      if (_recentFeeSamples.length === 0) return 50_000; // high default (0.05 SOL per CU)
      const sorted = [..._recentFeeSamples].sort((a, b) => a - b);
      const idx = Math.floor(sorted.length * 0.9);
      return Math.max(sorted[idx] || 0, 20_000);
    }

    case PriorityFeeStrategy.MARKET:
    default: {
      if (_recentFeeSamples.length === 0) return 10_000; // market default
      const sorted = [..._recentFeeSamples].sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)];
      return Math.max(Math.floor(median * 1.1), 5_000); // 10% above median
    }
  }
}

/**
 * Estimate the appropriate compute unit limit based on the route complexity.
 *
 * @param numInstructions - Number of swap instructions in the tx
 * @param isJitoBundle - Whether this is going through Jito (needs more CUs for bundle overhead)
 */
export function estimateComputeUnitLimit(
  numInstructions: number,
  isJitoBundle: boolean = false,
): number {
  let base: number;

  if (numInstructions <= 1) {
    base = CU_ESTIMATES.SIMPLE_SWAP;
  } else if (numInstructions <= 3) {
    base = CU_ESTIMATES.MULTI_HOP_SWAP;
  } else if (numInstructions <= 5) {
    base = CU_ESTIMATES.TRIANGULAR_ARB;
  } else {
    base = CU_ESTIMATES.COMPLEX_ROUTE;
  }

  // Jito bundles need extra CUs for the tip instruction
  if (isJitoBundle) {
    base += 50_000;
  }

  // Add 20% safety margin
  return Math.min(Math.floor(base * 1.2), 1_400_000);
}

/**
 * Build the ComputeBudgetProgram instructions to prepend to a transaction.
 * This is the recommended way to set priority fees — prepend these instructions
 * BEFORE the swap instructions.
 *
 * Usage:
 *   const tx = new Transaction();
 *   const [cuLimitIx, cuPriceIx] = buildComputeBudgetInstructions(5);
 *   tx.add(cuLimitIx, cuPriceIx);
 *   tx.add(...swapInstructions);
 *
 * @param numInstructions - Number of swap instructions for CU estimation
 * @param isJitoBundle - Whether this uses Jito
 */
export function buildComputeBudgetInstructions(
  numInstructions: number,
  isJitoBundle: boolean = false,
): [TransactionInstruction, TransactionInstruction] {
  const computeUnitLimit = estimateComputeUnitLimit(numInstructions, isJitoBundle);
  const computeUnitPrice = getRecommendedPriorityFee();

  const setLimitIx = ComputeBudgetProgram.setComputeUnitLimit({
    units: computeUnitLimit,
  });

  const setPriceIx = ComputeBudgetProgram.setComputeUnitPrice({
    microLamports: computeUnitPrice,
  });

  return [setLimitIx, setPriceIx];
}

/**
 * Calculate the total priority fee in SOL.
 * Priority Fee (SOL) = (computeUnitLimit * computeUnitPrice) / 1e9 / 1e6
 *   = (CU_LIMIT * CU_PRICE) / 1e15
 */
export function calculatePriorityFeeSol(
  computeUnitLimit: number,
  computeUnitPrice: number,
): number {
  return (computeUnitLimit * computeUnitPrice) / 1_000_000_000_000_000;
}

/**
 * Fetch the current congestion percentile from the network.
 * Returns a value 0-100 where higher = more congested.
 * In production, this would query recent blocks for CU utilization.
 */
export async function getNetworkCongestionLevel(): Promise<number> {
  // Placeholder — in production, fetch from Solana RPC:
  //   getRecentPerformanceSamples or parse recent block cost
  // For now, return a simulated value based on recent fee samples
  if (_recentFeeSamples.length === 0) return 30; // moderate

  const avgFee = _recentFeeSamples.reduce((a, b) => a + b, 0) / _recentFeeSamples.length;
  // Scale: 10k microLamports = 30% congested, 100k = 90% congested
  return Math.min(Math.floor((avgFee / 100_000) * 100), 100);
}