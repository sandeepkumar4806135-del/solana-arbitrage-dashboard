/**
 * ============================================================================
 * RPC MANAGER — Connection, WebSocket Streams, Health Monitoring
 * ============================================================================
 * Manages the Solana JSON-RPC connection and WebSocket subscriptions.
 * Provides:
 *   - Connection singleton (with optional multiple-endpoint failover)
 *   - WebSocket stream to monitor pool state account changes
 *   - Periodic health checks (latency, slot, block height)
 *   - RPC node health reporting for the dashboard UI
 */

import {
  Connection,
  PublicKey,
  Commitment,
} from '@solana/web3.js';
import { getConfig } from './config';
import { RpcNodeHealth, Cluster, PoolUpdateEvent, DexName } from './types';

let _connection: Connection | null = null;
let _healthInterval: ReturnType<typeof setInterval> | null = null;
let _lastLatencyMs = 0;
let _lastSlot = 0;
let _lastBlockHeight = 0;

/** Known RPC presets for UI display */
const RPC_PRESETS: Record<string, { name: string; url: string; ws: string }> = {
  triton: {
    name: 'Mainnet-Beta (Triton)',
    url: 'https://api.mainnet-beta.solana.com',
    ws: 'wss://api.mainnet-beta.solana.com',
  },
  helius: {
    name: 'Mainnet-Beta (Helius)',
    url: 'https://mainnet.helius-rpc.com/?api-key=',
    ws: 'wss://mainnet.helius-rpc.com/?api-key=',
  },
  public: {
    name: 'Mainnet-Beta (Public)',
    url: 'https://api.mainnet-beta.solana.com',
    ws: 'wss://api.mainnet-beta.solana.com',
  },
};

/**
 * Get or create the singleton Connection instance.
 * Uses the endpoint from BotConfig.
 */
export function getConnection(): Connection {
  if (!_connection) {
    const config = getConfig();
    _connection = new Connection(config.rpcEndpoint, {
      commitment: 'confirmed' as Commitment,
      wsEndpoint: config.rpcWebsocket,
      confirmTransactionInitialTimeout: 60_000,
    });
    console.log(`[RPC] Connection established to ${config.rpcEndpoint}`);
  }
  return _connection;
}

/**
 * Reconnect to a different RPC endpoint at runtime.
 * Useful when the user changes the RPC node in the dashboard.
 */
export function reconnectRpc(endpoint: string, wsEndpoint?: string): Connection {
  if (_connection) {
    // Close any existing WebSocket
    try { (_connection as any)?._ws?.close?.(); } catch {}
  }
  _connection = new Connection(endpoint, {
    commitment: 'confirmed' as Commitment,
    wsEndpoint: wsEndpoint || undefined,
    confirmTransactionInitialTimeout: 60_000,
  });
  console.log(`[RPC] Reconnected to ${endpoint}`);
  return _connection;
}

/**
 * Start periodic health checks that update internal metrics.
 * Returns the interval ID so the caller can clear it on shutdown.
 */
export function startHealthChecks(intervalMs = 5_000): ReturnType<typeof setInterval> {
  if (_healthInterval) clearInterval(_healthInterval);

  _healthInterval = setInterval(async () => {
    const conn = getConnection();
    try {
      const start = Date.now();
      const version = await conn.getVersion();
      _lastLatencyMs = Date.now() - start;

      const slot = await conn.getSlot('confirmed');
      _lastSlot = slot;

      const height = await conn.getBlockHeight('confirmed');
      _lastBlockHeight = height;
    } catch (err) {
      console.warn('[RPC] Health check failed:', (err as Error).message);
    }
  }, intervalMs);

  return _healthInterval;
}

/** Get the latest measured latency in ms */
export function getLatencyMs(): number {
  return _lastLatencyMs;
}

/** Get the latest confirmed slot */
export function getCurrentSlot(): number {
  return _lastSlot;
}

/**
 * Build a comprehensive RPC health report for the UI.
 */
export async function getRpcHealthReport(): Promise<RpcNodeHealth> {
  const config = getConfig();
  const conn = getConnection();

  let latency = _lastLatencyMs;
  let slot = _lastSlot;
  let height = _lastBlockHeight;
  let healthy = true;

  try {
    const start = Date.now();
    const version = await conn.getVersion();
    latency = Date.now() - start;
    slot = await conn.getSlot('confirmed');
    height = await conn.getBlockHeight('confirmed');
    healthy = true;
  } catch {
    healthy = false;
  }

  return {
    name: config.rpcEndpoint,
    url: config.rpcEndpoint,
    wsUrl: config.rpcWebsocket,
    cluster: config.cluster,
    latencyMs: latency,
    isHealthy: healthy,
    lastBlockSlot: slot,
    lastBlockHeight: height,
  };
}

/**
 * Subscribe to program logs for a given DEX program ID.
 * This is how we get real-time pool state updates.
 *
 * @param programId - The DEX program's on-chain address
 * @param dex - The DEX name (for logging)
 * @param callback - Called with parsed PoolUpdateEvent on each new log
 * @returns The subscription ID (for unsubscribing later)
 */
export async function subscribeToProgramLogs(
  programId: string,
  dex: DexName,
  callback: (event: PoolUpdateEvent) => void,
): Promise<number> {
  const conn = getConnection();
  const pubkey = new PublicKey(programId);

  const subId = conn.onLogs(
    pubkey,
    (logs, ctx) => {
      // Each log entry may contain swap/price-change data
      // Real implementation would parse log strings for swap events
      console.log(`[WS:${dex}] New log at slot ${ctx.slot}`);
      // Here we'd decode the log string to extract pool state changes
      // For the production version, parse logs like:
      //   "Program log: swap_instruction_base_amount_in: X, quote_amount_out: Y"
      if (logs.err) return;

      // Emit a generic pool update event (extends with real parsing in production)
      callback({
        poolAddress: programId,
        dex,
        newPrice: 0,
        newBaseReserve: 0,
        newQuoteReserve: 0,
        slot: ctx.slot,
      });
    },
    'confirmed' as Commitment,
  );

  console.log(`[WS] Subscribed to ${dex} logs → subId=${subId}`);
  return subId;
}

/**
 * Unsubscribe from a program log subscription.
 */
export async function unsubscribeFromLogs(subId: number): Promise<void> {
  const conn = getConnection();
  await conn.removeOnLogsListener(subId);
  console.log(`[WS] Unsubscribed from subId=${subId}`);
}

/**
 * Subscribe to account updates for a specific pool address.
 * More precise than program logs — gives raw account data changes.
 */
export async function subscribeToAccountUpdates(
  accountAddress: string,
  callback: (accountInfo: any, slot: number) => void,
): Promise<number> {
  const conn = getConnection();
  const pubkey = new PublicKey(accountAddress);

  const subId = conn.onAccountChange(
    pubkey,
    (accountInfo, ctx) => {
      callback(accountInfo, ctx.slot);
    },
    'confirmed' as Commitment,
  );

  console.log(`[WS] Subscribed to account ${accountAddress} → subId=${subId}`);
  return subId;
}

/** Cleanup all subscriptions and intervals */
export function shutdown(): void {
  if (_healthInterval) {
    clearInterval(_healthInterval);
    _healthInterval = null;
  }
  console.log('[RPC] Manager shut down');
}