/**
 * ============================================================================
 * CORE TYPE DEFINITIONS — Solana Arbitrage Execution Platform
 * ============================================================================
 * Defines all shared interfaces, enums, and types used across the engine.
 */

import { PublicKey, VersionedTransaction } from '@solana/web3.js';

/* ── DEX / AMM Identifiers ── */
export enum DexName {
  RAYDIUM = 'Raydium',
  ORCA    = 'Orca',
  JUPITER = 'Jupiter',
}

/* ── Route Types ── */
export enum RouteType {
  DIRECT      = 'Direct',
  MULTI_HOP   = 'Multi-Hop',
  TRIANGULAR  = 'Triangular',
}

/* ── Cluster / Network ── */
export enum Cluster {
  MAINNET_BETA = 'mainnet-beta',
  DEVNET       = 'devnet',
  LOCALNET     = 'localnet',
}

/* ── Priority Fee Strategy ── */
export enum PriorityFeeStrategy {
  CUSTOM   = 'custom',
  MARKET   = 'market',
  AGGRESSIVE = 'aggressive',
}

/* ── Bot Status ── */
export enum BotStatus {
  LIVE    = 'live',
  PAUSED  = 'paused',
  ERROR   = 'error',
}

/* ── Trade Status ── */
export enum TradeStatus {
  PENDING     = 'pending',
  SUBMITTED   = 'submitted',
  CONFIRMED   = 'confirmed',
  FAILED      = 'failed',
  SLIPPAGE    = 'slippage',
}

/* ── Token Info ── */
export interface TokenInfo {
  mint: string;
  symbol: string;
  decimals: number;
  logoUri?: string;
}

/* ── Pool / AMM State ── */
export interface PoolState {
  address: string;
  dex: DexName;
  baseMint: string;
  quoteMint: string;
  baseReserve: number;
  quoteReserve: number;
  price: number;
  liquidity: number;
  volume24h?: number;
  feeRate: number; // e.g. 0.0025 = 0.25%
}

/* ── Arbitrage Opportunity ── */
export interface ArbitrageOpportunity {
  id: string;
  routeType: RouteType;
  route: string[]; // token mint addresses in order
  dexes: DexName[];
  estimatedProfit: number;       // in USDC
  estimatedProfitBps: number;    // basis points
  priceImpact: number;           // percentage
  spread: number;                // percentage
  requiredCapital: number;       // in USDC
  confidence: number;            // 0-1
  timestamp: number;
  poolAddresses: string[];
}

/* ── Execution Plan ── */
export interface ExecutionPlan {
  opportunity: ArbitrageOpportunity;
  instructions: any[];           // TransactionInstruction[]
  computeUnitLimit: number;
  computeUnitPrice: number;      // microLamports
  slippageBps: number;
  jitoTip?: number;              // SOL
  versionedTx?: VersionedTransaction;
}

/* ── Trade Record ── */
export interface TradeRecord {
  signature: string;
  timestamp: number;
  route: string[];
  routeType: RouteType;
  dexes: DexName[];
  inputAmount: number;
  outputAmount: number;
  profitSol: number;
  profitUsdc: number;
  gasFeeSol: number;
  priorityFeeSol: number;
  jitoTipSol: number;
  slippageBps: number;
  status: TradeStatus;
  solscanUrl: string;
}

/* ── Wallet Balance ── */
export interface WalletBalance {
  mint: string;
  symbol: string;
  amount: number;
  usdValue: number;
  decimals: number;
}

/* ── RPC Node Health ── */
export interface RpcNodeHealth {
  name: string;
  url: string;
  wsUrl: string;
  cluster: Cluster;
  latencyMs: number;
  isHealthy: boolean;
  lastBlockSlot: number;
  lastBlockHeight: number;
}

/* ── Bot Configuration (persisted) ── */
export interface BotConfig {
  minSpreadBps: number;           // e.g. 62 = 0.62%
  maxPositionSizeSol: number;
  slippageBps: number;            // e.g. 50 = 0.50%
  maxPriceImpactPct: number;      // circuit breaker
  priorityFeeStrategy: PriorityFeeStrategy;
  customPriorityFeeLamports: number;
  jitoTipEnabled: boolean;
  jitoTipAmountSol: number;
  autoExecute: boolean;
  paperTradingEnabled: boolean;   // if true, simulate trades instead of mainnet execution
  blacklistedPools: string[];
  blacklistedMints: string[];
  rpcEndpoint: string;
  rpcWebsocket: string;
  cluster: Cluster;
  maxConcurrentTrades: number;
  profitThresholdSol: number;     // minimum profit to execute
}

/* ── WebSocket Stream Event ── */
export interface PoolUpdateEvent {
  poolAddress: string;
  dex: DexName;
  newPrice: number;
  newBaseReserve: number;
  newQuoteReserve: number;
  slot: number;
}

/* ── Engine Status Report ── */
export interface EngineStatusReport {
  status: BotStatus;
  uptimeSeconds: number;
  totalTrades: number;
  successfulTrades: number;
  failedTrades: number;
  totalProfitSol: number;
  totalGasSpentSol: number;
  totalJitoTipsSol: number;
  activeOpportunities: number;
  lastTradeTimestamp: number;
  rpcLatencyMs: number;
  currentSlot: number;
}