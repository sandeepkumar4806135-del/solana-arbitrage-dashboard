# Solana Arbitrage Dashboard

A real-time Solana arbitrage execution platform with an interactive dark-themed dashboard. Monitors multiple DEXes (Raydium, Orca, Jupiter), detects arbitrage opportunities, and provides simulated execution with live charts and metrics.

## Features

- **Live Price Monitoring** — Real-time ticker for SOL/USDC, BTC/USDT, ETH/USDT across 4 exchanges
- **Arbitrage Scanner** — Detects spread opportunities with Direct, Multi-Hop, and Triangular routes
- **Interactive Charts** — OHLC candlesticks, P&L performance, equity curve, spread monitor
- **Wallet Manager** — Track balances across connected wallets, simulate transfers
- **Historical Ledger** — Full trade history with filters and CSV export
- **Bot Config Panel** — Fine-tune spread thresholds, position sizing, slippage, risk controls
- **Risk Management** — Circuit breakers, daily loss limits, cooldown timers
- **Paper Trading Mode** — Test strategies without real funds

## Live Demo

The dashboard is a fully static SPA that gracefully falls back to simulated data when the backend engine is not connected. This means you can deploy it as a static site and see it working immediately with realistic mock data.

## Quick Deploy (One-Click)

### Deploy to Vercel

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https://github.com/YOUR_USERNAME/solana-arbitrage-dashboard)

Or manually:
1. Push this repo to GitHub
2. Go to [vercel.com](https://vercel.com) → Import GitHub repo
3. Framework preset: **Other** (static site)
4. Root directory: `./`
5. Build command: leave empty
6. Output directory: `./`
7. Click **Deploy**

### Deploy to Netlify

[![Deploy to Netlify](https://www.netlify.com/img/deploy/button.svg)](https://app.netlify.com/start/deploy?repository=https://github.com/YOUR_USERNAME/solana-arbitrage-dashboard)

Or manually:
1. Push this repo to GitHub
2. Go to [netlify.com](https://netlify.com) → Import GitHub repo
3. Branch: `main`
4. Build command: leave empty
5. Publish directory: `./`
6. Click **Deploy**

## Manual Git Push Guide

### 1. Create a GitHub repository
- Go to [github.com/new](https://github.com/new)
- Name it `solana-arbitrage-dashboard`
- Do NOT initialize with README, .gitignore, or license (we have them)

### 2. Push the code
```bash
# From your project directory (g:\solana-arbitrage-dashboard)
git init
git add .
git commit -m "Initial commit: Solana Arbitrage Dashboard v2.0"

# Add your GitHub remote
git remote add origin https://github.com/YOUR_USERNAME/solana-arbitrage-dashboard.git

# Push to GitHub
git branch -M main
git push -u origin main
```

### 3. Deploy
After pushing to GitHub, connect the repo to Vercel or Netlify using the instructions above.

## Local Development

```bash
# Install dependencies
npm install

# Run frontend only (works with mock data)
npm run start:frontend
# Or: npx serve . -p 3000

# Run full engine + frontend
npm run dev

# Build TypeScript backend
npm run build
```

## Environment Configuration

Copy `.env.example` to `.env` and configure your RPC endpoints and wallet:

```bash
cp .env.example .env
```

Key environment variables:
| Variable | Description |
|----------|-------------|
| `SOLANA_RPC_ENDPOINT` | Primary RPC endpoint |
| `WALLET_PRIVATE_KEY` | Your Solana wallet private key (for live trading) |
| `DEMO_MODE` | Set to `true` for paper trading |
| `MIN_SPREAD_PERCENT` | Minimum spread to trigger arbitrage |
| `MAX_POSITION_SIZE_SOL` | Max position size in SOL |

> **Note:** For Vercel/Netlify deployments, the .env file is not used since the frontend runs entirely in the browser with mock data. The backend engine runs locally only.

## Architecture

```
├── index.html              # Single-page application (full frontend)
├── server.js               # Static file server (for local dev)
├── src/
│   ├── engine.ts           # Core arbitrage engine
│   ├── arbitrage-finder.ts # Opportunity detection
│   ├── execution-engine.ts # Trade execution logic
│   ├── dex-integration.ts  # DEX connector (Raydium, Orca, Jupiter)
│   ├── jito-manager.ts     # Jito bundle integration
│   ├── risk-manager.ts     # Risk controls & circuit breakers
│   ├── wallet-manager.ts   # Wallet management
│   ├── rpc-manager.ts      # RPC connection manager
│   ├── compute-budget-manager.ts # Fee optimization
│   ├── config.ts           # Configuration types
│   └── types.ts            # TypeScript type definitions
├── vercel.json             # Vercel deployment config
├── netlify.toml            # Netlify deployment config
└── .gitignore              # Git ignore rules
```

## Tech Stack

- **Frontend:** Vanilla JavaScript, Tailwind CSS (CDN), Chart.js (CDN), Font Awesome
- **Backend:** Node.js, TypeScript, Solana Web3.js
- **Deployment:** Static hosting (Vercel / Netlify)
- **DEXes:** Raydium, Orca, Jupiter

## License

MIT