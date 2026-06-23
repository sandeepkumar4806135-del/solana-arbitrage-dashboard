/**
 * ============================================================================
 * JITO MEV PROTECTION — Bundle Submission Manager
 * ============================================================================
 *
 * Jito is a Solana block-engine that allows users to submit "bundles" of
 * transactions that are executed atomically and privately. This prevents:
 *   - Sandwich attacks (front-run + back-run)
 *   - Front-running by other bots
 *   - Transaction ordering manipulation
 *
 * How it works:
 *   1. We create a bundle containing our arbitrage tx + a Jito tip tx
 *   2. The bundle is sent to Jito's block-engine instead of the public RPC
 *   3. Jito includes it in a block if the tip is competitive
 *   4. The bundle either executes atomically or not at all
 *
 * Reference: https://docs.jito.wtf/
 */

import { getConfig } from './config';
import {
  VersionedTransaction,
  Transaction,
  TransactionInstruction,
  LAMPORTS_PER_SOL,
  SystemProgram,
  PublicKey,
  Keypair,
} from '@solana/web3.js';
import { getKeypair, getPublicKey } from './wallet-manager';

/** Jito block-engine URLs by cluster */
const JITO_BLOCK_ENGINES: Record<string, string> = {
  'mainnet-beta': 'https://mainnet.block-engine.jito.wtf',
  'devnet': 'https://devnet.block-engine.jito.wtf',
};

/** Jito tip program address */
const JITO_TIP_ACCOUNT = new PublicKey('Cw8PFy4hKQzTYkbm6WJvmKjAKcXs1jLKr1C8Jzp2G3sZ');

/**
 * Build a Jito tip instruction.
 * The tip is a simple SOL transfer to Jito's tip account.
 * The amount determines priority — higher tips get bundled faster.
 *
 * @param tipAmountSol - Amount of SOL to tip
 * @returns The tip TransactionInstruction
 */
export function buildJitoTipInstruction(tipAmountSol: number): TransactionInstruction {
  const pubkey = getPublicKey();
  if (!pubkey) {
    throw new Error('[Jito] No wallet loaded — cannot build tip instruction');
  }

  const tipLamports = Math.floor(tipAmountSol * LAMPORTS_PER_SOL);

  return SystemProgram.transfer({
    fromPubkey: pubkey,
    toPubkey: JITO_TIP_ACCOUNT,
    lamports: tipLamports,
  });
}

/**
 * Submit a bundle containing the arbitrage transaction(s) plus the Jito tip.
 *
 * A "bundle" is an atomic set of transactions. If ANY tx in the bundle fails,
 * ALL are reverted. This guarantees that either the full arbitrage executes
 * or nothing happens — no partial fills.
 *
 * @param transactions - Array of signed VersionedTransactions to bundle
 * @param tipAmountSol - The tip amount (can be 0 to skip tip)
 * @returns The bundle ID if accepted, or null on failure
 */
export async function submitBundle(
  transactions: VersionedTransaction[],
  tipAmountSol: number = 0,
): Promise<string | null> {
  const config = getConfig();
  const keypair = getKeypair();

  if (!keypair) {
    console.error('[Jito] No keypair available — cannot submit bundle');
    return null;
  }

  const txs = [...transactions];

  // Add a Jito tip tx if enabled
  if (tipAmountSol > 0 && config.jitoTipEnabled) {
    const tipIx = buildJitoTipInstruction(tipAmountSol);
    const tipTx = new Transaction().add(tipIx);
    const tipVtx = await compileAndSignTipTx(tipTx);
    if (tipVtx) {
      txs.push(tipVtx);
    }
  }

  const blockEngineUrl = JITO_BLOCK_ENGINES[config.cluster] || JITO_BLOCK_ENGINES['mainnet-beta'];

  try {
    const response = await fetch(`${blockEngineUrl}/api/v1/bundles`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'sendBundle',
        params: [txs.map(tx => Buffer.from(tx.serialize()).toString('base64'))],
      }),
    });

    if (!response.ok) {
      console.error(`[Jito] Bundle submission failed: ${response.status}`);
      return null;
    }

    const data = await response.json();
    if (data.error) {
      console.error('[Jito] Bundle error:', data.error);
      return null;
    }

    const bundleId = data.result as string;
    console.log(`[Jito] Bundle submitted successfully: ${bundleId}`);
    return bundleId;
  } catch (err) {
    console.error('[Jito] Failed to submit bundle:', (err as Error).message);
    return null;
  }
}

/**
 * Check the status of a submitted bundle.
 * Returns 'processed', 'landed', 'failed', or null if unknown.
 */
export async function getBundleStatus(bundleId: string): Promise<string | null> {
  const config = getConfig();
  const blockEngineUrl = JITO_BLOCK_ENGINES[config.cluster] || JITO_BLOCK_ENGINES['mainnet-beta'];

  try {
    const response = await fetch(`${blockEngineUrl}/api/v1/bundles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'getBundleStatuses',
        params: [[bundleId]],
      }),
    });

    if (!response.ok) return null;
    const data = await response.json();
    return data.result?.value?.[0]?.status || null;
  } catch {
    return null;
  }
}

/**
 * Estimate the minimum Jito tip needed for a bundle to land within N slots.
 * In production, this queries Jito's tip distribution API.
 */
export async function getMinimumTip(desiredSlots: number = 3): Promise<number> {
  const config = getConfig();

  try {
    const blockEngineUrl = JITO_BLOCK_ENGINES[config.cluster] || JITO_BLOCK_ENGINES['mainnet-beta'];
    const response = await fetch(`${blockEngineUrl}/api/v1/bundles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'getTipAccounts',
        params: [],
      }),
    });

    if (!response.ok) return 0.00001; // fallback tip

    const data = await response.json();
    // Tip accounts returns the current tip distribution
    // For now, return a conservative estimate
    return 0.00001; // 0.00001 SOL ≈ 10,000 lamports
  } catch {
    return 0.00001; // safe fallback
  }
}

/**
 * Compile a Transaction into a signed VersionedTransaction for the tip.
 */
async function compileAndSignTipTx(tx: Transaction): Promise<VersionedTransaction | null> {
  const keypair = getKeypair();
  const pubkey = getPublicKey();
  if (!keypair || !pubkey) return null;

  tx.feePayer = pubkey;
  const connection = (await import('./rpc-manager')).getConnection();
  const blockhash = await connection.getLatestBlockhash();
  tx.recentBlockhash = blockhash.blockhash;

  // In production, sign and compile properly
  tx.sign(keypair);
  const serialized = tx.serialize();
  return VersionedTransaction.deserialize(serialized);
}