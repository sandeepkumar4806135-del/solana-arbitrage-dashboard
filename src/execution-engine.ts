/**
 * ============================================================================
 * EXECUTION ENGINE — Atomic Transaction Assembly
 * ============================================================================
 *
 * Takes a validated ArbitrageOpportunity and assembles it into a fully
 * signed VersionedTransaction ready for submission.
 *
 * The pipeline:
 *   1. Fetch Route Instructions from Jupiter API (or DEX SDKs)
 *   2. Prepend ComputeBudgetProgram instructions (set CU limit + price)
 *   3. Optionally prepend Jito tip instruction
 *   4. Compile into a single VersionedTransaction using TransactionMessage
 *   5. Sign with the bot's keypair
 *   6. Submit to the RPC (or Jito block-engine if enabled)
 *
 * Atomicity Guarantee:
 *   All swap instructions are packed into ONE transaction. If ANY instruction
 *   fails, the entire transaction is reverted. This guarantees that either
 *   all legs of the arbitrage execute or none do.
 */

import {
  VersionedTransaction,
  TransactionMessage,
  PublicKey,
  Keypair,
  TransactionInstruction,
  LAMPORTS_PER_SOL,
} from '@solana/web3.js';
import { getConfig } from './config';
import { getKeypair, getPublicKey } from './wallet-manager';
import { getConnection } from './rpc-manager';
import { buildComputeBudgetInstructions, calculatePriorityFeeSol } from './compute-budget-manager';
import { submitBundle } from './jito-manager';
import { registerActiveTrade, unregisterActiveTrade } from './risk-manager';
import {
  ArbitrageOpportunity,
  ExecutionPlan,
  TradeRecord,
  TradeStatus,
  DexName,
  RouteType,
} from './types';

/** Jupiter swap-instructions endpoint (post-quote step) */
const JUPITER_SWAP_API = 'https://api.jup.ag/swap/v1/swap-instructions';
const JUPITER_SWAP_FALLBACK = 'https://public.jupiterapi.com/swap-instructions';

function getJupiterHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
  };
  const apiKey = process.env.JUPITER_API_KEY;
  if (apiKey) {
    headers['x-api-key'] = apiKey;
  }
  return headers;
}

/**
 * Build a complete execution plan for an arbitrage opportunity.
 *
 * Step 1: Fetch swap instructions from Jupiter
 * Step 2: Add compute budget instructions for priority
 * Step 3: Compile into VersionedTransaction
 * Step 4: Sign
 */
export async function buildExecutionPlan(
  opportunity: ArbitrageOpportunity,
): Promise<ExecutionPlan | null> {
  const config = getConfig();
  const keypair = getKeypair();
  const pubkey = getPublicKey();

  if (!keypair || !pubkey) {
    console.error('[Execution] No wallet loaded — cannot build execution plan');
    return null;
  }

  try {
    // ── Step 1: Fetch swap instructions from Jupiter ──
    const swapInstructions = await fetchJupiterSwapInstructions(opportunity, pubkey);
    if (!swapInstructions || swapInstructions.length === 0) {
      console.error('[Execution] Failed to get swap instructions from Jupiter');
      return null;
    }

    // ── Step 2: Build compute budget instructions ──
    const numInstructions = swapInstructions.length;
    const isJito = config.jitoTipEnabled;
    const [cuLimitIx, cuPriceIx] = buildComputeBudgetInstructions(numInstructions, isJito);

    // ── Step 3: Assemble all instructions ──
    const allInstructions: TransactionInstruction[] = [
      cuLimitIx,
      cuPriceIx,
      ...swapInstructions,
    ];

    // ── Step 4: Get latest blockhash ──
    const connection = getConnection();
    const { blockhash } = await connection.getLatestBlockhash('confirmed');

    // ── Step 5: Compile VersionedTransaction ──
    const message = new TransactionMessage({
      payerKey: pubkey,
      recentBlockhash: blockhash,
      instructions: allInstructions,
    }).compileToV0Message();

    const versionedTx = new VersionedTransaction(message);

    // ── Step 6: Sign ──
    versionedTx.sign([keypair]);

    // Calculate fee estimates
    const computeUnitLimit = cuLimitIx.programId.equals(
      new PublicKey('ComputeBudget111111111111111111111111111111'),
    ) ? 200_000 : 400_000; // approximate

    const computeUnitPrice = cuPriceIx.data.readUInt32LE(0) || 10_000;

    const plan: ExecutionPlan = {
      opportunity,
      instructions: allInstructions,
      computeUnitLimit,
      computeUnitPrice,
      slippageBps: config.slippageBps,
      jitoTip: config.jitoTipEnabled ? config.jitoTipAmountSol : undefined,
      versionedTx,
    };

    return plan;
  } catch (err) {
    console.error('[Execution] Failed to build execution plan:', (err as Error).message);
    return null;
  }
}

/**
 * Execute an arbitrage opportunity.
 *
 * Flow:
 *   1. Build the execution plan (compile tx)
 *   2. If Jito enabled, submit as a bundle
 *   3. Otherwise, send via regular RPC
 *   4. Wait for confirmation
 *   5. Create a TradeRecord
 *
 * @returns The completed TradeRecord (status will indicate success/failure)
 */
export async function executeArbitrage(
  opportunity: ArbitrageOpportunity,
): Promise<TradeRecord> {
  const startTime = Date.now();
  const config = getConfig();

  // Register as active for concurrency tracking
  registerActiveTrade(opportunity.id);

  try {
    const plan = await buildExecutionPlan(opportunity);
    if (!plan || !plan.versionedTx) {
      return createFailedRecord(opportunity, 'Failed to build execution plan', startTime);
    }

    let signature: string;
    let status: TradeStatus;

    if (config.jitoTipEnabled && plan.jitoTip) {
      // ── Submit via Jito block-engine (MEV protection) ──
      const bundleId = await submitBundle([plan.versionedTx], plan.jitoTip);
      if (!bundleId) {
        return createFailedRecord(opportunity, 'Jito bundle submission failed', startTime);
      }

      // Wait a few seconds for the bundle to land
      await new Promise(resolve => setTimeout(resolve, 5000));

      // Check bundle status
      const bundleStatus = await (await import('./jito-manager')).getBundleStatus(bundleId);
      if (bundleStatus === 'landed') {
        status = TradeStatus.CONFIRMED;
        signature = bundleId; // Jito bundle ID serves as reference
      } else if (bundleStatus === 'failed') {
        status = TradeStatus.FAILED;
        signature = bundleId;
      } else {
        status = TradeStatus.PENDING;
        signature = bundleId;
      }
    } else {
      // ── Submit via standard RPC ──
      const connection = getConnection();
      try {
        signature = await connection.sendTransaction(plan.versionedTx, {
          skipPreflight: false,
          preflightCommitment: 'confirmed',
          maxRetries: 3,
        });

        // Wait for confirmation
        const confirmation = await connection.confirmTransaction({
          signature,
          blockhash: (await connection.getLatestBlockhash('confirmed')).blockhash,
          lastValidBlockHeight: (await connection.getLatestBlockhash('confirmed')).lastValidBlockHeight,
        }, 'confirmed');

        if (confirmation.value.err) {
          status = TradeStatus.FAILED;
        } else {
          status = TradeStatus.CONFIRMED;
        }
      } catch (txError) {
        const msg = (txError as Error).message;
        if (msg.includes('slippage') || msg.includes('price impact')) {
          status = TradeStatus.SLIPPAGE;
        } else {
          status = TradeStatus.FAILED;
        }
        signature = '';
      }
    }

    const endTime = Date.now();
    const priorityFeeSol = calculatePriorityFeeSol(plan.computeUnitLimit, plan.computeUnitPrice);

    const record: TradeRecord = {
      signature: signature || 'unknown',
      timestamp: startTime,
      route: opportunity.route,
      routeType: opportunity.routeType,
      dexes: opportunity.dexes,
      inputAmount: opportunity.requiredCapital,
      outputAmount: opportunity.requiredCapital + opportunity.estimatedProfit,
      profitSol: opportunity.estimatedProfit,
      profitUsdc: opportunity.estimatedProfit * 150, // approximate USDC value at $150/SOL
      gasFeeSol: 0.000005, // approximate base fee
      priorityFeeSol,
      jitoTipSol: config.jitoTipEnabled ? config.jitoTipAmountSol : 0,
      slippageBps: config.slippageBps,
      status,
      solscanUrl: signature ? `https://solscan.io/tx/${signature}` : '',
    };

    return record;
  } finally {
    unregisterActiveTrade(opportunity.id);
  }
}

/**
 * Create a failed trade record for logging/reporting.
 */
function createFailedRecord(
  opportunity: ArbitrageOpportunity,
  reason: string,
  startTime: number,
): TradeRecord {
  console.error(`[Execution] Trade failed: ${reason}`);

  return {
    signature: '',
    timestamp: startTime,
    route: opportunity.route,
    routeType: opportunity.routeType,
    dexes: opportunity.dexes,
    inputAmount: opportunity.requiredCapital,
    outputAmount: 0,
    profitSol: 0,
    profitUsdc: 0,
    gasFeeSol: 0,
    priorityFeeSol: 0,
    jitoTipSol: 0,
    slippageBps: 0,
    status: TradeStatus.FAILED,
    solscanUrl: '',
  };
}

/**
 * Fetch swap instructions from Jupiter API v6.
 * Jupiter returns a set of serialized instructions that we can deserialize
 * and add to our transaction.
 *
 * Reference: https://station.jup.ag/docs/apis/swap-instructions
 */
async function fetchJupiterSwapInstructions(
  opportunity: ArbitrageOpportunity,
  userPublicKey: PublicKey,
): Promise<TransactionInstruction[]> {
  const config = getConfig();

  // Determine input/output mints from the route
  const inputMint = opportunity.route[0];
  const outputMint = opportunity.route[opportunity.route.length - 1];

  // Calculate amount (use a default for now — real implementation
  // would use the position size from RiskManager)
  const amount = Math.floor(opportunity.requiredCapital * LAMPORTS_PER_SOL);

  try {
    const configuredUrl = process.env.JUPITER_SWAP_API_URL || JUPITER_SWAP_API;
    const fallbackUrl = configuredUrl === JUPITER_SWAP_API ? JUPITER_SWAP_FALLBACK : JUPITER_SWAP_API;
    let lastError: Error | null = null;

    for (const baseUrl of [configuredUrl, fallbackUrl]) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 10_000);
        const response = await fetch(baseUrl, {
          method: 'POST',
          headers: getJupiterHeaders(),
          signal: controller.signal,
          body: JSON.stringify({
            quoteResponse: {
              inputMint,
              inAmount: String(amount),
              outputMint,
              outAmount: String(Math.floor(amount * (1 + opportunity.spread / 100))),
              otherAmountThreshold: String(Math.floor(amount * (1 - config.slippageBps / 10000))),
              priceImpactPct: String(opportunity.priceImpact),
              routePlan: opportunity.route.map((mint, i) => ({
                poolAddress: opportunity.poolAddresses[i] || '',
                inputMint: i === 0 ? inputMint : opportunity.route[i - 1],
                outputMint: mint,
              })),
            },
            userPublicKey: userPublicKey.toBase58(),
            wrapAndUnwrapSol: true,
            dynamicComputeUnitLimit: true,
            prioritizationFeeLamports: String(config.customPriorityFeeLamports),
          }),
        });

        if (!response.ok) {
          lastError = new Error(`HTTP ${response.status}: ${response.statusText}`);
          continue;
        }

        const data = await response.json();
        if (!data || data.error) {
          lastError = new Error(data?.error || 'Empty or error response from Jupiter swap instructions API');
          continue;
        }

        // Deserialize the base64-encoded instructions from Jupiter
        const instructions: TransactionInstruction[] = [];

        // Jupiter returns instructions in three parts:
        //   - setupInstructions: ATA creation etc.
        //   - swapInstruction: The actual swap
        //   - cleanupInstruction: Closing ATAs etc.
        const allIxData = [
          ...(data.setupInstructions || []),
          data.swapInstruction,
          ...(data.cleanupInstruction || []),
        ].filter(Boolean);

        for (const ixData of allIxData) {
          if (ixData && ixData.data && ixData.programId) {
            instructions.push({
              programId: new PublicKey(ixData.programId),
              keys: (ixData.accounts || []).map((acc: any) => ({
                pubkey: new PublicKey(acc.pubkey),
                isSigner: acc.isSigner || false,
                isWritable: acc.isWritable || false,
              })),
              data: Buffer.from(ixData.data, 'base64'),
            });
          }
        }

        clearTimeout(timeoutId);
        return instructions;
      } catch (err) {
        lastError = err as Error;
        continue;
      }
    }

    console.warn(`[Execution] Jupiter swap instructions API failed: ${lastError?.message}`);
    return [];
  } catch (err) {
    console.warn('[Execution] Failed to fetch Jupiter swap instructions:', (err as Error).message);
    return [];
  }
}
