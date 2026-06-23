/**
 * ============================================================================
 * CONFIGURATION LOADER
 * ============================================================================
 * Loads environment variables with sensible defaults. Uses dotenv to read
 * from a .env file at the project root. All critical values like RPC endpoints
 * and private keys are sourced from here.
 */

import dotenv from 'dotenv';
import { BotConfig, Cluster, PriorityFeeStrategy } from './types';

dotenv.config();

/**
 * Returns the fully resolved BotConfig merged from env vars + defaults.
 * This is the single source of truth for all configurable engine parameters.
 */
export function loadConfig(): BotConfig {
  const cluster = (process.env.SOLANA_CLUSTER || 'mainnet-beta') as Cluster;

  // Determine RPC endpoints based on cluster if not explicitly set
  const defaultEndpoints: Record<string, { rpc: string; ws: string }> = {
    'mainnet-beta': {
      rpc: 'https://api.mainnet-beta.solana.com',
      ws: 'wss://api.mainnet-beta.solana.com',
    },
    devnet: {
      rpc: 'https://api.devnet.solana.com',
      ws: 'wss://api.devnet.solana.com',
    },
    localnet: {
      rpc: 'http://127.0.0.1:8899',
      ws: 'ws://127.0.0.1:8900',
    },
  };

  const feeStrategy = (process.env.PRIORITY_FEE_STRATEGY || 'market') as PriorityFeeStrategy;

  return {
    minSpreadBps: parseInt(process.env.MIN_SPREAD_BPS || '62', 10),
    maxPositionSizeSol: parseFloat(process.env.MAX_POSITION_SIZE_SOL || '2.5'),
    slippageBps: parseInt(process.env.SLIPPAGE_BPS || '50', 10),
    maxPriceImpactPct: parseFloat(process.env.MAX_PRICE_IMPACT_PCT || '3.0'),
    priorityFeeStrategy: feeStrategy,
    customPriorityFeeLamports: parseInt(process.env.CUSTOM_PRIORITY_FEE_LAMPORTS || '10000', 10),
    jitoTipEnabled: process.env.JITO_TIP_ENABLED === 'true',
    jitoTipAmountSol: parseFloat(process.env.JITO_TIP_AMOUNT_SOL || '0.00001'),
    autoExecute: process.env.AUTO_EXECUTE === 'true',
    paperTradingEnabled: process.env.PAPER_TRADING_ENABLED === 'true',
    blacklistedPools: (process.env.BLACKLISTED_POOLS || '').split(',').filter(Boolean),
    blacklistedMints: (process.env.BLACKLISTED_MINTS || '').split(',').filter(Boolean),
    rpcEndpoint: process.env.SOLANA_RPC_ENDPOINT || defaultEndpoints[cluster].rpc,
    rpcWebsocket: process.env.SOLANA_RPC_WEBSOCKET || defaultEndpoints[cluster].ws,
    cluster,
    maxConcurrentTrades: parseInt(process.env.MAX_CONCURRENT_TRADES || '3', 10),
    profitThresholdSol: parseFloat(process.env.PROFIT_THRESHOLD_SOL || '0.001'),
  };
}

/** Singleton config instance — loaded once at startup */
let _config: BotConfig | null = null;

export function getConfig(): BotConfig {
  if (!_config) {
    _config = loadConfig();
  }
  return _config;
}

/** Reload config at runtime (useful for UI-driven updates) */
export function reloadConfig(): BotConfig {
  _config = loadConfig();
  return _config;
}