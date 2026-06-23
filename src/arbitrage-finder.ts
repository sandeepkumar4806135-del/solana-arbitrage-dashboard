/**
 * ============================================================================
 * ARBITRAGE OPPORTUNITY FINDER
 * ============================================================================
 * Core scanning engine that detects profitable arbitrage routes across
 * multiple DEXes. Supports:
 *
 *   - Direct arbitrage (same pair, two DEXes)
 *   - Multi-hop arbitrage (A -> B -> C via Jupiter or sequential swaps)
 *   - Triangular arbitrage (A -> B -> C -> A)
 *
 * The scanner periodically pools quotes and emits opportunities when
 * the estimated profit exceeds the configured threshold.
 */

import { getConfig } from './config';
import {
  DexName,
  RouteType,
  ArbitrageOpportunity,
  BotConfig,
  PoolState,
} from './types';
import {
  DexQuote,
  getJupiterQuote,
  getJupiterMultiHopQuote,
  compareQuotes,
} from './dex-integration';

/** Default known mint addresses (mainnet) */
const KNOWN_MINTS: Record<string, { mint: string; symbol: string; decimals: number }> = {
  SOL:  { mint: 'So11111111111111111111111111111111111111112', symbol: 'SOL',  decimals: 9 },
  USDC: { mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', symbol: 'USDC', decimals: 6 },
  BONK: { mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', symbol: 'BONK', decimals: 5 },
  JUP:  { mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', symbol: 'JUP',  decimals: 6 },
  RAY:  { mint: '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R', symbol: 'RAY',  decimals: 6 },
  ORCA: { mint: 'orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE', symbol: 'ORCA', decimals: 6 },
  MSOL: { mint: 'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So', symbol: 'mSOL', decimals: 9 },
};

/** Standard test amount in USDC (1 USDC = 1_000_000 raw units) */
const DEFAULT_AMOUNT_RAW = 1_000_000; // 1 USDC

/**
 * Find direct arbitrage opportunities between two DEXes for the same pair.
 * 
 * For example, compare SOL/USDC price on Raydium vs Orca and if the spread
 * exceeds the configured minimum, emit an opportunity.
 */
export async function findDirectArbitrage(
  baseMint: string,
  quoteMint: string,
  amountRaw: number = DEFAULT_AMOUNT_RAW,
): Promise<ArbitrageOpportunity[]> {
  const config = getConfig();
  const opportunities: ArbitrageOpportunity[] = [];

  // Get quotes from both directions
  const quoteAMint = quoteMint;  // selling quote token to buy base
  const quoteBMint = baseMint;   // selling base token to buy quote

  const [jupQuoteA, jupQuoteB] = await Promise.all([
    getJupiterQuote(quoteMint, baseMint, amountRaw, config.slippageBps),
    getJupiterQuote(baseMint, quoteMint, amountRaw, config.slippageBps),
  ]);

  const allQuotes = [jupQuoteA, jupQuoteB].filter(Boolean) as DexQuote[];

  if (allQuotes.length >= 2) {
    const { best, worst, spreadPct } = compareQuotes(allQuotes);
    if (best && worst && spreadPct >= config.minSpreadBps / 100) {
      const profitBps = spreadPct * 100; // convert to bps
      const estimatedProfit = (best.expectedOutputAmount - worst.expectedOutputAmount) / 1_000_000; // approx USDC

      if (estimatedProfit >= config.profitThresholdSol) {
        opportunities.push({
          id: `direct-${baseMint.slice(0, 8)}-${Date.now()}`,
          routeType: RouteType.DIRECT,
          route: [quoteMint, baseMint],
          dexes: [best.dex, worst.dex],
          estimatedProfit,
          estimatedProfitBps: profitBps,
          priceImpact: best.priceImpactPct,
          spread: spreadPct,
          requiredCapital: amountRaw / 1_000_000,
          confidence: spreadPct > config.minSpreadBps / 50 ? 0.9 : 0.7,
          timestamp: Date.now(),
          poolAddresses: [best.poolAddress, worst.poolAddress].filter(Boolean),
        });
      }
    }
  }

  return opportunities;
}

/**
 * Find multi-hop arbitrage opportunities through Jupiter's routing.
 * For example: SOL -> USDC -> BONK when the aggregated route yields profit.
 *
 * In a multi-hop arb, we check if routing through an intermediate token
 * yields more than a direct swap.
 */
export async function findMultiHopArbitrage(
  knownPairs: string[][],
  amountRaw: number = DEFAULT_AMOUNT_RAW,
): Promise<ArbitrageOpportunity[]> {
  const config = getConfig();
  const opportunities: ArbitrageOpportunity[] = [];

  for (const [inputMint, outputMint] of knownPairs) {
    // Get direct quote
    const directQuote = await getJupiterQuote(inputMint, outputMint, amountRaw, config.slippageBps);
    if (!directQuote) continue;

    // Get multi-hop quote (allows intermediate tokens)
    const multiHopQuote = await getJupiterMultiHopQuote(inputMint, outputMint, amountRaw, config.slippageBps);
    if (!multiHopQuote) continue;

    // Compare: does the multi-hop route give a better rate?
    const outputDiff = multiHopQuote.expectedOutputAmount - directQuote.expectedOutputAmount;
    const profitBps = directQuote.expectedOutputAmount > 0
      ? (outputDiff / directQuote.expectedOutputAmount) * 10000
      : 0;

    if (profitBps >= config.minSpreadBps && outputDiff > 0) {
      const estimatedProfit = outputDiff / 1_000_000;

      if (estimatedProfit >= config.profitThresholdSol) {
        opportunities.push({
          id: `multihop-${inputMint.slice(0, 8)}-${Date.now()}`,
          routeType: RouteType.MULTI_HOP,
          route: multiHopQuote.route,
          dexes: [DexName.JUPITER],
          estimatedProfit,
          estimatedProfitBps: profitBps,
          priceImpact: multiHopQuote.priceImpactPct,
          spread: profitBps / 100,
          requiredCapital: amountRaw / 1_000_000,
          confidence: profitBps > config.minSpreadBps * 1.5 ? 0.85 : 0.6,
          timestamp: Date.now(),
          poolAddresses: multiHopQuote.poolAddress.split(',').filter(Boolean),
        });
      }
    }
  }

  return opportunities;
}

/**
 * Find triangular arbitrage opportunities.
 * A triangular arbitrage involves three trades that return to the starting token:
 *   SOL -> USDC -> BONK -> SOL
 *
 * If the end balance exceeds the start, there's a profit opportunity.
 */
export async function findTriangularArbitrage(
  amountRaw: number = DEFAULT_AMOUNT_RAW,
): Promise<ArbitrageOpportunity[]> {
  const config = getConfig();
  const opportunities: ArbitrageOpportunity[] = [];

  // Define some common triangular routes (mainnet mints)
  const triangularRoutes = [
    // SOL -> USDC -> BONK -> SOL
    ['So11111111111111111111111111111111111111112', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263'],
    // SOL -> JUP -> USDC -> SOL
    ['So11111111111111111111111111111111111111112', 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'],
    // USDC -> SOL -> BONK -> USDC
    ['EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'So11111111111111111111111111111111111111112', 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263'],
    // mSOL -> SOL -> USDC -> mSOL
    ['mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So', 'So11111111111111111111111111111111111111112', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'],
  ];

  for (const route of triangularRoutes) {
    try {
      // Step 1: route[0] -> route[1]
      const quote1 = await getJupiterQuote(route[0], route[1], amountRaw, config.slippageBps);
      if (!quote1) continue;

      const step1Output = quote1.expectedOutputAmount;
      if (step1Output <= 0) continue;

      // Step 2: route[1] -> route[2]
      const quote2 = await getJupiterQuote(route[1], route[2], step1Output, config.slippageBps);
      if (!quote2) continue;

      const step2Output = quote2.expectedOutputAmount;
      if (step2Output <= 0) continue;

      // Step 3: route[2] -> route[0] (back to start)
      const quote3 = await getJupiterQuote(route[2], route[0], step2Output, config.slippageBps);
      if (!quote3) continue;

      const finalOutput = quote3.expectedOutputAmount;
      if (finalOutput <= 0) continue;

      // Calculate profit
      const profitRaw = finalOutput - amountRaw;
      const profitBps = amountRaw > 0 ? (profitRaw / amountRaw) * 10000 : 0;
      const estimatedProfit = profitRaw / 1_000_000; // approx USDC

      if (profitRaw > 0 && profitBps >= config.minSpreadBps && estimatedProfit >= config.profitThresholdSol) {
        opportunities.push({
          id: `triangular-${route[0].slice(0, 8)}-${Date.now()}`,
          routeType: RouteType.TRIANGULAR,
          route: route,
          dexes: [DexName.JUPITER, DexName.JUPITER, DexName.JUPITER],
          estimatedProfit,
          estimatedProfitBps: profitBps,
          priceImpact: Math.max(quote1.priceImpactPct, quote2.priceImpactPct, quote3.priceImpactPct),
          spread: profitBps / 100,
          requiredCapital: amountRaw / 1_000_000,
          confidence: profitBps > config.minSpreadBps * 2 ? 0.9 : 0.7,
          timestamp: Date.now(),
          poolAddresses: [
            quote1.poolAddress,
            quote2.poolAddress,
            quote3.poolAddress,
          ].filter(Boolean),
        });
      }
    } catch (err) {
      // One of the quotes failed — skip this route
      continue;
    }
  }

  return opportunities;
}

/**
 * Master scanner: runs all arbitrage-finding strategies and returns
 * the best opportunities sorted by profitability.
 */
export async function scanAllOpportunities(): Promise<ArbitrageOpportunity[]> {
  const all: ArbitrageOpportunity[] = [];

  // 1. Direct arbitrage on known pairs
  const knownPairs = [
    ['So11111111111111111111111111111111111111112', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'], // SOL/USDC
    ['DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', 'So11111111111111111111111111111111111111112'], // BONK/SOL
    ['JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'], // JUP/USDC
    ['4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R', 'So11111111111111111111111111111111111111112'], // RAY/SOL
  ];

  for (const [base, quote] of knownPairs) {
    const directs = await findDirectArbitrage(base, quote);
    all.push(...directs);
  }

  // 2. Multi-hop arbitrage
  const multiHopPairs = [
    ['So11111111111111111111111111111111111111112', 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263'], // SOL -> BONK (via USDC)
    ['EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263'], // USDC -> BONK (via SOL)
  ];
  const multiHops = await findMultiHopArbitrage(multiHopPairs);
  all.push(...multiHops);

  // 3. Triangular arbitrage
  const triangulars = await findTriangularArbitrage();
  all.push(...triangulars);

  // Sort by estimated profit descending
  all.sort((a, b) => b.estimatedProfit - a.estimatedProfit);

  return all;
}

/** Get human-readable labels for mint addresses */
export function getMintLabel(mintAddress: string): string {
  for (const [sym, info] of Object.entries(KNOWN_MINTS)) {
    if (info.mint === mintAddress) return sym;
  }
  return mintAddress.slice(0, 8) + '...';
}

/** Format a route array into a readable string */
export function formatRoute(route: string[]): string {
  return route.map(getMintLabel).join(' → ');
}