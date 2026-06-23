/**
 * ============================================================================
 * MAIN ARBITRAGE ENGINE — Orchestrator
 * ============================================================================
 *
 * This is the top-level orchestrator that ties together:
 *   - Config loader
 *   - Wallet manager
 *   - RPC connection + health checks
 *   - DEX integrations
 *   - Arbitrage opportunity finder
 *   - Risk manager
 *   - Execution engine
 *   - Jito bundle submission
 *   - Compute budget management
 *
 * The engine runs a continuous scan loop:
 *   1. Scan all DEXes for opportunities
 *   2. Filter by risk parameters
 *   3. Execute the best opportunity (if auto-execute is on)
 *   4. Log results
 *   5. Sleep until next scan interval
 *
 * It also exposes an HTTP status endpoint so the frontend dashboard
 * can poll for real-time metrics.
 */

import { getConfig, reloadConfig } from './config';
import { initWallet, getPublicKey, canSign, getSolBalance } from './wallet-manager';
import { getConnection, startHealthChecks, getRpcHealthReport, getLatencyMs, getCurrentSlot, shutdown as shutdownRpc } from './rpc-manager';
import { scanAllOpportunities, formatRoute } from './arbitrage-finder';
import { validateOpportunity, getRiskMetrics } from './risk-manager';
import { executeArbitrage } from './execution-engine';
import { getNetworkCongestionLevel } from './compute-budget-manager';
import {
  ArbitrageOpportunity,
  BotStatus,
  EngineStatusReport,
  TradeRecord,
  TradeStatus,
  RouteType,
} from './types';
import { WebSocketServer, WebSocket } from 'ws';
import { createServer } from 'http';

/* ── Engine State ── */
let _status: BotStatus = BotStatus.PAUSED;
let _startTime = 0;
let _scanInterval: ReturnType<typeof setInterval> | null = null;
let _tradeHistory: TradeRecord[] = [];
let _activeOpportunities: ArbitrageOpportunity[] = [];
let _totalProfitSol = 0;
let _totalGasSpentSol = 0;
let _totalJitoTipsSol = 0;

/* ── Callbacks for UI updates ── */
type OpportunityCallback = (opps: ArbitrageOpportunity[]) => void;
type TradeCallback = (trade: TradeRecord) => void;
type StatusCallback = (report: EngineStatusReport) => void;

const _oppCallbacks: OpportunityCallback[] = [];
const _tradeCallbacks: TradeCallback[] = [];
const _statusCallbacks: StatusCallback[] = [];

/** Register a callback for when new opportunities are found */
export function onOpportunities(cb: OpportunityCallback): void {
  _oppCallbacks.push(cb);
}

/** Register a callback for when a trade completes */
export function onTrade(cb: TradeCallback): void {
  _tradeCallbacks.push(cb);
}

/** Register a callback for status updates */
export function onStatus(cb: StatusCallback): void {
  _statusCallbacks.push(cb);
}

/* ── Engine Lifecycle ── */

/**
 * Start the arbitrage engine.
 * Initialises wallet, RPC, WebSocket streams, and begins scanning.
 */
export async function startEngine(): Promise<void> {
  if (_status === BotStatus.LIVE) {
    console.log('[Engine] Already running');
    return;
  }

  console.log('══════════════════════════════════════════════════');
  console.log('  Solana Arbitrage Engine v1.0.0');
  console.log('══════════════════════════════════════════════════');

  _startTime = Date.now();

  // 1. Init wallet
  initWallet();

  if (canSign()) {
    console.log(`[Engine] Wallet loaded: ${getPublicKey()?.toBase58()}`);
  } else {
    console.log('[Engine] Running in READ-ONLY mode (scanner only)');
  }

  // 2. Establish RPC connection
  const connection = getConnection();
  const config = getConfig();
  console.log(`[Engine] Connected to ${config.rpcEndpoint} (${config.cluster})`);

  // 3. Start health checks
  startHealthChecks(5_000);

  // 4. Start WebSocket server for dashboard
  startWebSocketServer();
  console.log('[Engine] WebSocket server running on ws://localhost:8080');

  // 5. Start scanning loop
  _status = BotStatus.LIVE;
  console.log('[Engine] Bot status: LIVE');

  // Initial scan
  await performScan();

  // Continuous scanning every 3 seconds
  _scanInterval = setInterval(performScan, 3_000);

  // Emit initial status
  emitStatus();
}

/**
 * Pause the engine — stops scanning and execution.
 */
export function pauseEngine(): void {
  _status = BotStatus.PAUSED;
  if (_scanInterval) {
    clearInterval(_scanInterval);
    _scanInterval = null;
  }
  console.log('[Engine] Bot status: PAUSED');
  emitStatus();
}

/**
 * Resume the engine from paused state.
 */
export function resumeEngine(): void {
  if (_status === BotStatus.LIVE) return;
  _status = BotStatus.LIVE;
  _scanInterval = setInterval(performScan, 3_000);
  // Run immediate scan
  performScan();
  console.log('[Engine] Bot status: RESUMED');
  emitStatus();
}

/**
 * Gracefully shut down the engine.
 */
export function shutdownEngine(): void {
  pauseEngine();
  shutdownRpc();
  console.log('[Engine] Shut down');
}

/** Get the current bot status */
export function getStatus(): BotStatus {
  return _status;
}

/** Get all trade history */
export function getTradeHistory(): TradeRecord[] {
  return [..._tradeHistory];
}

/** Get current active opportunities */
export function getActiveOpportunities(): ArbitrageOpportunity[] {
  return [..._activeOpportunities];
}

/* ── Core Scan Loop ── */

/**
 * Perform one full scan cycle:
 *   1. Find all arbitrage opportunities
 *   2. Validate each against risk parameters
 *   3. If auto-execute is on, execute the best one
 *   4. Notify UI callbacks
 */
async function performScan(): Promise<void> {
  if (_status !== BotStatus.LIVE) return;

  try {
    // 1. Scan
    const opportunities = await scanAllOpportunities();
    _activeOpportunities = opportunities;

    // Notify UI
    _oppCallbacks.forEach(cb => cb(opportunities));

    // 2. Validate & filter
    const validated: { opp: ArbitrageOpportunity; passes: boolean; reasons: string[] }[] = [];
    for (const opp of opportunities) {
      const result = await validateOpportunity(opp);
      validated.push({ opp, passes: result.passed, reasons: result.reasons });
    }

    const validOpportunities = validated.filter(v => v.passes).map(v => v.opp);

    // 3. Execute best opportunity if auto-execute is enabled and we have a wallet
    const config = getConfig();
    if (config.autoExecute && canSign() && validOpportunities.length > 0) {
      const best = validOpportunities[0]; // already sorted by profit

      console.log(`[Engine] Executing best opportunity: ${best.id}`);
      console.log(`  Route: ${formatRoute(best.route)} | Profit: ${best.estimatedProfit.toFixed(6)} SOL`);

      const tradeRecord = await executeArbitrage(best);

      // Update metrics
      _tradeHistory.push(tradeRecord);
      if (tradeRecord.status === TradeStatus.CONFIRMED) {
        _totalProfitSol += tradeRecord.profitSol;
        _totalGasSpentSol += tradeRecord.gasFeeSol + tradeRecord.priorityFeeSol;
        _totalJitoTipsSol += tradeRecord.jitoTipSol;
      }

      // Notify UI
      _tradeCallbacks.forEach(cb => cb(tradeRecord));

      console.log(`  Result: ${tradeRecord.status} | Signature: ${tradeRecord.signature.slice(0, 20)}...`);
    }

    // 4. Update status
    emitStatus();
  } catch (err) {
    console.error('[Engine] Scan error:', (err as Error).message);
  }
}

/* ── Status Reporting ── */

/**
 * Build a comprehensive status report for the dashboard.
 */
function buildStatusReport(): EngineStatusReport {
  const successfulTrades = _tradeHistory.filter(t => t.status === TradeStatus.CONFIRMED).length;
  const failedTrades = _tradeHistory.filter(t =>
    t.status === TradeStatus.FAILED || t.status === TradeStatus.SLIPPAGE
  ).length;

  return {
    status: _status,
    uptimeSeconds: _startTime > 0 ? Math.floor((Date.now() - _startTime) / 1000) : 0,
    totalTrades: _tradeHistory.length,
    successfulTrades,
    failedTrades,
    totalProfitSol: _totalProfitSol,
    totalGasSpentSol: _totalGasSpentSol,
    totalJitoTipsSol: _totalJitoTipsSol,
    activeOpportunities: _activeOpportunities.length,
    lastTradeTimestamp: _tradeHistory.length > 0
      ? _tradeHistory[_tradeHistory.length - 1].timestamp
      : 0,
    rpcLatencyMs: getLatencyMs(),
    currentSlot: getCurrentSlot(),
  };
}

function emitStatus(): void {
  const report = buildStatusReport();
  _statusCallbacks.forEach(cb => cb(report));
}

/* ── Configuration Updates ── */

/** Update a specific config value at runtime and re-emit status */
export function updateConfig(updates: Partial<typeof getConfig>): void {
  // Re-read env vars
  reloadConfig();
  emitStatus();
}

/* ── Self-Test / Dry Run ── */

/**
 * Run a single scan cycle and return the results without executing.
 * Useful for testing the scanner without risking funds.
 */
export async function dryRunScan(): Promise<{
  opportunities: ArbitrageOpportunity[];
  validCount: number;
  totalCount: number;
}> {
  const opportunities = await scanAllOpportunities();
  let validCount = 0;

  for (const opp of opportunities) {
    const result = await validateOpportunity(opp);
    if (result.passed) validCount++;
  }

  return {
    opportunities,
    validCount,
    totalCount: opportunities.length,
  };
}

/* ── WebSocket Server ── */

let wss: WebSocketServer | null = null;
const wsClients = new Set<WebSocket>();

export function startWebSocketServer(): void {
  if (wss) {
    console.log('[WS] Server already running');
    return;
  }

  const server = createServer();
  wss = new WebSocketServer({ server });

  wss.on('connection', (ws: WebSocket) => {
    wsClients.add(ws);
    console.log(`[WS] Client connected (${wsClients.size} total)`);

    ws.on('close', () => {
      wsClients.delete(ws);
      console.log(`[WS] Client disconnected (${wsClients.size} total)`);
    });

    ws.on('error', (err) => {
      console.error('[WS] Client error:', err.message);
      wsClients.delete(ws);
    });
  });

  server.listen(8080, () => {
    console.log('[WS] Dashboard server listening on http://localhost:8080');
  });

  // Wire existing callbacks to broadcast to WS clients
  onStatus((report) => {
    broadcastJson({ type: 'status', payload: report });
  });

  onOpportunities((opps) => {
    broadcastJson({ type: 'opportunities', payload: opps });
  });

  onTrade((trade) => {
    broadcastJson({ type: 'trade', payload: trade });
  });
}

export function stopWebSocketServer(): void {
  if (!wss) return;
  wsClients.forEach(ws => ws.close());
  wsClients.clear();
  wss.close(() => {
    console.log('[WS] Server stopped');
    wss = null;
  });
}

function broadcastJson(data: unknown): void {
  if (wsClients.size === 0) return;
  const msg = JSON.stringify(data);
  wsClients.forEach(ws => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(msg);
    }
  });
}

/* ── CLI Entry Point ── */

/**
 * If this file is run directly (node src/engine.ts), it starts the engine
 * with CLI logging.
 */
if (require.main === module) {
  console.log('[Engine] Starting from CLI...\n');

  startEngine().then(() => {
    // Register logging callbacks
    onOpportunities((opps) => {
      if (opps.length > 0) {
        console.log(`\n[Scanner] Found ${opps.length} opportunities:`);
        opps.slice(0, 3).forEach((opp, i) => {
          console.log(`  ${i + 1}. ${formatRoute(opp.route)} | ${opp.routeType} | Profit: ${opp.estimatedProfit.toFixed(6)} SOL | Confidence: ${(opp.confidence * 100).toFixed(0)}%`);
        });
      }
    });

    onTrade((trade) => {
      console.log(`\n[Trade] ${trade.status}:`);
      console.log(`  Route: ${formatRoute(trade.route)}`);
      console.log(`  Profit: ${trade.profitSol.toFixed(6)} SOL ($${trade.profitUsdc.toFixed(2)})`);
      console.log(`  Gas: ${trade.gasFeeSol.toFixed(8)} SOL | Priority: ${trade.priorityFeeSol.toFixed(8)} SOL`);
      if (trade.solscanUrl) console.log(`  Solscan: ${trade.solscanUrl}`);
    });

    onStatus((report) => {
      console.log(`\n[Status] ${report.status} | Uptime: ${report.uptimeSeconds}s | Trades: ${report.totalTrades} | Profit: ${report.totalProfitSol.toFixed(4)} SOL | RPC: ${report.rpcLatencyMs}ms`);
    });
  });

  // Handle graceful shutdown
  process.on('SIGINT', () => {
    console.log('\n[Engine] Received SIGINT — shutting down...');
    shutdownEngine();
    process.exit(0);
  });

  process.on('SIGTERM', () => {
    console.log('\n[Engine] Received SIGTERM — shutting down...');
    shutdownEngine();
    process.exit(0);
  });
}