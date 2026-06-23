/**
 * ============================================================================
 * WALLET MANAGER
 * ============================================================================
 * Loads and manages the bot's keypair. Supports:
 * - Private key from environment variable (BOT_PRIVATE_KEY, base58-encoded)
 * - Read-only mode (no key provided — scanner only, no execution)
 *
 * Also provides utility methods for deriving associated token accounts (ATA)
 * and checking token balances on-chain.
 */

import {
  Connection,
  Keypair,
  PublicKey,
  LAMPORTS_PER_SOL,
} from '@solana/web3.js';
import {
  getAssociatedTokenAddress,
  getAccount,
  AccountLayout,
} from '@solana/spl-token';
import bs58 from 'bs58';

let _keypair: Keypair | null = null;

/**
 * Initialise the wallet keypair from the environment variable.
 * Must be called once at startup before any execution.
 */
export function initWallet(): void {
  const pk = process.env.BOT_PRIVATE_KEY;
  if (!pk) {
    console.warn('[Wallet] No BOT_PRIVATE_KEY set — operating in READ-ONLY mode (scanner only)');
    return;
  }

  try {
    // Support both base58 and byte-array JSON formats
    if (pk.startsWith('[')) {
      const bytes = JSON.parse(pk) as number[];
      _keypair = Keypair.fromSecretKey(Uint8Array.from(bytes));
    } else {
      _keypair = Keypair.fromSecretKey(bs58.decode(pk));
    }
    console.log(`[Wallet] Loaded keypair: ${_keypair.publicKey.toBase58()}`);
  } catch (err) {
    console.error('[Wallet] Failed to parse BOT_PRIVATE_KEY:', err);
    console.warn('[Wallet] Falling back to READ-ONLY mode');
  }
}

/** Get the loaded keypair (null if read-only) */
export function getKeypair(): Keypair | null {
  return _keypair;
}

/** Get the bot's public key */
export function getPublicKey(): PublicKey | null {
  return _keypair?.publicKey ?? null;
}

/** Check whether a real keypair is available for signing */
export function canSign(): boolean {
  return _keypair !== null;
}

/**
 * Fetch SOL balance for the bot wallet (in SOL).
 */
export async function getSolBalance(connection: Connection): Promise<number> {
  const pubkey = getPublicKey();
  if (!pubkey) return 0;
  const lamports = await connection.getBalance(pubkey);
  return lamports / LAMPORTS_PER_SOL;
}

/**
 * Fetch token balance for a given SPL token mint using the Associated Token Account.
 * Returns the human-readable balance (adjusted for decimals).
 */
export async function getTokenBalance(
  connection: Connection,
  mintAddress: string,
  decimals: number,
): Promise<number> {
  const owner = getPublicKey();
  if (!owner) return 0;

  try {
    const mint = new PublicKey(mintAddress);
    const ata = await getAssociatedTokenAddress(mint, owner);
    const accountInfo = await connection.getAccountInfo(ata);
    if (!accountInfo) return 0;

    const decoded = AccountLayout.decode(accountInfo.data);
    const amount = Number(decoded.amount);
    return amount / 10 ** decimals;
  } catch {
    return 0;
  }
}

/**
 * Fetch all token balances for the bot wallet given a list of known tokens.
 * Returns a map of mint -> balance (human-readable).
 */
export async function getAllTokenBalances(
  connection: Connection,
  tokens: { mint: string; symbol: string; decimals: number }[],
): Promise<Map<string, number>> {
  const results = new Map<string, number>();
  for (const t of tokens) {
    const bal = await getTokenBalance(connection, t.mint, t.decimals);
    results.set(t.symbol, bal);
  }
  // Always include SOL
  const solBal = await getSolBalance(connection);
  results.set('SOL', solBal);
  return results;
}

/**
 * Derive the Associated Token Account address for a given mint + owner.
 */
export async function deriveAta(
  mint: PublicKey,
  owner: PublicKey,
): Promise<PublicKey> {
  return getAssociatedTokenAddress(mint, owner);
}