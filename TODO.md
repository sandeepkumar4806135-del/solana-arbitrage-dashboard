# TODO.md — Section 1 & 2 UI modules

## Step 1 — Add UI scaffolding to `index.html`
- [ ] Add Section 1: price candlestick chart canvas + spread monitor table container
- [ ] Add Section 1: exchange depth visual depth bars styles
- [ ] Add Section 2: trading execution panel cards container
- [ ] Add Section 2: profitability calculator module + fee sliders + outputs
- [ ] Add Section 2: active open orders table container

## Step 2 — Extend inline mock data + state
- [ ] Add mock OHLC history buffer for selected pair
- [ ] Add mock bid/ask spread + order book depth per exchange
- [ ] Add `state.selectedPair` and `state.openOrders`

## Step 3 — Wire rendering + update loops
- [ ] Implement dual-axis spread overlay rendering (secondary y-axis)
- [ ] Implement candlestick drawing plugin for Chart.js (custom plugin)
- [ ] Implement `renderSpreadMonitor()` (color-coded spread width + depth bars)
- [ ] Implement `renderArbSetupCards()` filtering by risk/reward >= 1:3 (label 1:3 or 1:4)
- [ ] Implement card “Simulate Execution” button with spinner and green/red loop
- [ ] Implement open orders table rendering
- [ ] Implement profitability calculator fee deduction and update outputs

## Step 4 — Smoke test
- [ ] Verify no JS reference errors on load
- [ ] Verify charts render and update
- [ ] Verify cards appear only for >= 1:3 risk/reward
- [ ] Verify simulate button updates open orders and shows outcome

