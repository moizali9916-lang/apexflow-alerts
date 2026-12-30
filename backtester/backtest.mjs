// =============================================================================
// ApexFlow PRO v3.1 — Free Local Market Backtester (Zero Dependencies, Node.js)
// Downloads real historical data from Binance & Yahoo Finance and tests
// the exact ApexFlow v3.1 High-Accuracy Engine (Standard vs Strict A+ Mode).
// Usage: node backtest.mjs [interval: 5m|15m|1h]
// =============================================================================

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INTERVAL = process.argv[2] || "15m";

const MARKETS = [
  { name: "BTCUSDT", source: "binance", symbol: "BTCUSDT" },
  { name: "ETHUSDT", source: "binance", symbol: "ETHUSDT" },
  { name: "XAUUSD (Gold)", source: "yahoo", symbol: "GC=F" },
  { name: "EURUSD", source: "yahoo", symbol: "EURUSD=X" },
  { name: "NAS100", source: "yahoo", symbol: "^NDX" }
];

// -----------------------------------------------------------------------------
// 1. REAL MARKET DATA FETCHERS (100% FREE, NO API KEY)
// -----------------------------------------------------------------------------
async function fetchBinance(symbol, interval = "15m", limit = 1000) {
  const url = `https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Binance HTTP ${res.status}`);
  const rows = await res.json();
  return rows.map(r => ({
    time: r[0],
    open: parseFloat(r[1]),
    high: parseFloat(r[2]),
    low: parseFloat(r[3]),
    close: parseFloat(r[4]),
    volume: parseFloat(r[5])
  }));
}

async function fetchYahoo(symbol, interval = "15m") {
  const range = interval === "1h" ? "60d" : interval === "5m" ? "15d" : "30d";
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&range=${range}`;
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!res.ok) throw new Error(`Yahoo HTTP ${res.status}`);
  const json = await res.json();
  const r = json.chart?.result?.[0];
  if (!r || !r.timestamp) throw new Error("No Yahoo data");
  const q = r.indicators.quote[0];
  const out = [];
  for (let i = 0; i < r.timestamp.length; i++) {
    if (q.open[i] == null || q.high[i] == null || q.low[i] == null || q.close[i] == null) continue;
    out.push({
      time: r.timestamp[i] * 1000,
      open: q.open[i],
      high: q.high[i],
      low: q.low[i],
      close: q.close[i],
      volume: q.volume?.[i] ?? 0
    });
  }
  return out;
}

// -----------------------------------------------------------------------------
// 2. TECHNICAL INDICATORS (EXACT PINE SCRIPT v6 MATH)
// -----------------------------------------------------------------------------
function calcEMA(values, len) {
  const k = 2 / (len + 1);
  const out = new Array(values.length).fill(NaN);
  let prev = values[0];
  for (let i = 0; i < values.length; i++) {
    prev = i === 0 ? values[i] : values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

function calcRMA(values, len) {
  const out = new Array(values.length).fill(NaN);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    if (i < len) {
      sum += values[i];
      if (i === len - 1) out[i] = sum / len;
    } else {
      out[i] = (out[i - 1] * (len - 1) + values[i]) / len;
    }
  }
  return out;
}

function calcATR(candles, len) {
  const tr = candles.map((c, i) => {
    if (i === 0) return c.high - c.low;
    const prevC = candles[i - 1].close;
    return Math.max(c.high - c.low, Math.abs(c.high - prevC), Math.abs(c.low - prevC));
  });
  return calcRMA(tr, len);
}

function calcRSI(closes, len = 14) {
  const gains = new Array(closes.length).fill(0);
  const losses = new Array(closes.length).fill(0);
  for (let i = 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    gains[i] = diff > 0 ? diff : 0;
    losses[i] = diff < 0 ? -diff : 0;
  }
  const avgG = calcRMA(gains, len);
  const avgL = calcRMA(losses, len);
  return closes.map((_, i) => {
    if (isNaN(avgG[i]) || isNaN(avgL[i])) return 50;
    if (avgL[i] === 0) return 100;
    const rs = avgG[i] / avgL[i];
    return 100 - 100 / (1 + rs);
  });
}

function calcADX(candles, len = 14) {
  const tr = [], plusDM = [], minusDM = [];
  for (let i = 0; i < candles.length; i++) {
    if (i === 0) { tr.push(candles[0].high - candles[0].low); plusDM.push(0); minusDM.push(0); continue; }
    const up = candles[i].high - candles[i - 1].high;
    const dn = candles[i - 1].low - candles[i].low;
    plusDM.push(up > dn && up > 0 ? up : 0);
    minusDM.push(dn > up && dn > 0 ? dn : 0);
    const prevC = candles[i - 1].close;
    tr.push(Math.max(candles[i].high - candles[i].low, Math.abs(candles[i].high - prevC), Math.abs(candles[i].low - prevC)));
  }
  const smTR = calcRMA(tr, len);
  const smP = calcRMA(plusDM, len);
  const smM = calcRMA(minusDM, len);
  const dx = candles.map((_, i) => {
    if (!smTR[i]) return 0;
    const pdi = (100 * smP[i]) / smTR[i];
    const mdi = (100 * smM[i]) / smTR[i];
    return pdi + mdi === 0 ? 0 : (100 * Math.abs(pdi - mdi)) / (pdi + mdi);
  });
  return calcRMA(dx, len);
}

function calcSuperTrend(candles, factor, atrLen) {
  const atr = calcATR(candles, atrLen);
  const dir = new Array(candles.length).fill(1);
  const upper = new Array(candles.length).fill(0);
  const lower = new Array(candles.length).fill(0);

  for (let i = 0; i < candles.length; i++) {
    const hl2 = (candles[i].high + candles[i].low) / 2;
    const a = isNaN(atr[i]) ? (candles[i].high - candles[i].low) : atr[i];
    const basicUp = hl2 + factor * a;
    const basicDn = hl2 - factor * a;
    if (i === 0) {
      upper[i] = basicUp; lower[i] = basicDn; dir[i] = -1;
      continue;
    }
    upper[i] = (basicUp < upper[i - 1] || candles[i - 1].close > upper[i - 1]) ? basicUp : upper[i - 1];
    lower[i] = (basicDn > lower[i - 1] || candles[i - 1].close < lower[i - 1]) ? basicDn : lower[i - 1];

    if (dir[i - 1] === 1 && candles[i].close > upper[i - 1]) dir[i] = -1;
    else if (dir[i - 1] === -1 && candles[i].close < lower[i - 1]) dir[i] = 1;
    else dir[i] = dir[i - 1];
  }
  return { dir, atr };
}

// -----------------------------------------------------------------------------
// 3. BACKTEST RUNNER (EXACT APEXFLOW v3.1 + BREAKEVEN + PARTIAL TP1/TP2)
// -----------------------------------------------------------------------------
function runBacktest(candles, interval, strictAPlus = false) {
  const is15m = interval === "15m";
  const sens = is15m ? 2.2 : 2.4;
  const atrLen = is15m ? 12 : 14;
  const fastLen = is15m ? 15 : 21;
  const slowLen = is15m ? 34 : 55;
  const slMult = is15m ? 1.15 : 1.25;
  const beRR = 0.75, tp1RR = 1.0, tp2RR = 2.0, minCooldown = 8;
  const riskPerTrade = 100; // $100 (1% of $10,000 account)
  const commR = 0.04; // commission impact in R

  const closes = candles.map(c => c.close);
  const fastEma = calcEMA(closes, fastLen);
  const slowEma = calcEMA(closes, slowLen);
  const htfFast = calcEMA(closes, fastLen * 4);
  const htfSlow = calcEMA(closes, slowLen * 4);
  const rsi = calcRSI(closes, 14);
  const adx = calcADX(candles, 14);
  const { dir: stDir, atr } = calcSuperTrend(candles, sens, atrLen);

  let equity = 10000;
  let peakEquity = 10000;
  let maxDDPct = 0;
  let lastSigBar = -999;
  let pos = null;
  const trades = [];
  const equityCurve = [equity];

  for (let i = 60; i < candles.length; i++) {
    const c = candles[i];

    // Manage open position
    if (pos) {
      if (pos.dir === 1) {
        if (!pos.beHit && c.high >= pos.be) { pos.beHit = true; pos.sl = pos.entry; }
        if (!pos.tp1Hit && c.high >= pos.tp1) {
          pos.tp1Hit = true;
          pos.realizedR += tp1RR * 0.5;
        }
        if (c.high >= pos.tp2) {
          const totalR = pos.realizedR + tp2RR * 0.5 - commR;
          equity += totalR * riskPerTrade;
          trades.push({ dir: "LONG", r: totalR, result: "TP2 WIN", time: c.time });
          pos = null;
        } else if (c.low <= pos.sl) {
          const remR = pos.beHit ? 0 : -1.0;
          const totalR = pos.tp1Hit ? (pos.realizedR - commR) : (remR - commR);
          equity += totalR * riskPerTrade;
          trades.push({ dir: "LONG", r: totalR, result: pos.beHit ? "BE / TP1" : "SL LOSS", time: c.time });
          pos = null;
        }
      } else {
        if (!pos.beHit && c.low <= pos.be) { pos.beHit = true; pos.sl = pos.entry; }
        if (!pos.tp1Hit && c.low <= pos.tp1) {
          pos.tp1Hit = true;
          pos.realizedR += tp1RR * 0.5;
        }
        if (c.low <= pos.tp2) {
          const totalR = pos.realizedR + tp2RR * 0.5 - commR;
          equity += totalR * riskPerTrade;
          trades.push({ dir: "SHORT", r: totalR, result: "TP2 WIN", time: c.time });
          pos = null;
        } else if (c.high >= pos.sl) {
          const remR = pos.beHit ? 0 : -1.0;
          const totalR = pos.tp1Hit ? (pos.realizedR - commR) : (remR - commR);
          equity += totalR * riskPerTrade;
          trades.push({ dir: "SHORT", r: totalR, result: pos.beHit ? "BE / TP1" : "SL LOSS", time: c.time });
          pos = null;
        }
      }
      if (equity > peakEquity) peakEquity = equity;
      const dd = ((peakEquity - equity) / peakEquity) * 100;
      if (dd > maxDDPct) maxDDPct = dd;
      equityCurve.push(equity);
      continue;
    }

    // Buyers/Sellers % (10-bar pressure)
    let sumB = 0, sumS = 0;
    for (let j = i - 9; j <= i; j++) {
      const r = candles[j].high - candles[j].low;
      const w = candles[j].volume > 0 ? candles[j].volume : 1;
      sumB += r > 0 ? w * ((candles[j].close - candles[j].low) / r) : w * 0.5;
      sumS += r > 0 ? w * ((candles[j].high - candles[j].close) / r) : w * 0.5;
    }
    const buyPct = (sumB / (sumB + sumS)) * 100;
    const sellPct = 100 - buyPct;

    const dt = new Date(c.time);
    const utcMin = dt.getUTCHours() * 60 + dt.getUTCMinutes();
    const goodSession = utcMin >= 420 && utcMin < 1260;

    const rng = c.high - c.low;
    const bodyRatio = rng > 0 ? Math.abs(c.close - c.open) / rng : 0;
    const bullCandle = c.close > c.open && bodyRatio >= 0.35;
    const bearCandle = c.close < c.open && bodyRatio >= 0.35;

    const trendUp = stDir[i] < 0 && c.close > fastEma[i] && c.close > slowEma[i] && fastEma[i] > slowEma[i];
    const prevUp = stDir[i - 1] < 0 && candles[i - 1].close > fastEma[i - 1] && candles[i - 1].close > slowEma[i - 1] && fastEma[i - 1] > slowEma[i - 1];
    const trendDn = stDir[i] > 0 && c.close < fastEma[i] && c.close < slowEma[i] && fastEma[i] < slowEma[i];
    const prevDn = stDir[i - 1] > 0 && candles[i - 1].close < fastEma[i - 1] && candles[i - 1].close < slowEma[i - 1] && fastEma[i - 1] < slowEma[i - 1];

    const htfBull = htfFast[i] > htfSlow[i];
    const htfBear = htfFast[i] < htfSlow[i];
    const isTrending = adx[i] >= 18;

    const freshBull = trendUp && !prevUp;
    const freshBear = trendDn && !prevDn;
    const pullBull = trendUp && c.low <= fastEma[i] && c.close > fastEma[i] && bullCandle && rsi[i] > 52 && rsi[i] < 72;
    const pullBear = trendDn && c.high >= fastEma[i] && c.close < fastEma[i] && bearCandle && rsi[i] < 48 && rsi[i] > 28;

    const aPlusBuyOK = !strictAPlus || (htfBull && buyPct >= 55 && goodSession);
    const aPlusSellOK = !strictAPlus || (htfBear && sellPct >= 55 && goodSession);

    if (i - lastSigBar >= minCooldown && isTrending && !isNaN(atr[i])) {
      if ((freshBull || pullBull) && bullCandle && rsi[i] > 51 && htfBull && aPlusBuyOK) {
        const rDist = atr[i] * slMult;
        pos = { dir: 1, entry: c.close, sl: c.close - rDist, be: c.close + rDist * beRR, tp1: c.close + rDist * tp1RR, tp2: c.close + rDist * tp2RR, beHit: false, tp1Hit: false, realizedR: 0 };
        lastSigBar = i;
      } else if ((freshBear || pullBear) && bearCandle && rsi[i] < 49 && htfBear && aPlusSellOK) {
        const rDist = atr[i] * slMult;
        pos = { dir: -1, entry: c.close, sl: c.close + rDist, be: c.close - rDist * beRR, tp1: c.close - rDist * tp1RR, tp2: c.close - rDist * tp2RR, beHit: false, tp1Hit: false, realizedR: 0 };
        lastSigBar = i;
      }
    }
  }

  const wins = trades.filter(t => t.r > 0).length;
  const losses = trades.filter(t => t.r < 0).length;
  const grossWin = trades.filter(t => t.r > 0).reduce((a, b) => a + b.r, 0);
  const grossLoss = Math.abs(trades.filter(t => t.r < 0).reduce((a, b) => a + b.r, 0));
  const netR = trades.reduce((a, b) => a + b.r, 0);

  return {
    total: trades.length,
    wins,
    losses,
    winRate: trades.length ? (wins / trades.length) * 100 : 0,
    netR,
    netProfit: equity - 10000,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 9.99 : 0,
    maxDDPct,
    candlesCount: candles.length
  };
}

// -----------------------------------------------------------------------------
// 4. EXECUTE & GENERATE REPORT
// -----------------------------------------------------------------------------
async function main() {
  console.log(`\n=========================================================================`);
  console.log(`  APEXFLOW PRO v3.1 — LOCAL FREE BACKTESTER (${INTERVAL} Timeframe)`);
  console.log(`  Account: $10,000 | Risk: 1% ($100/trade) | Breakeven: +0.75R | TP1/TP2`);
  console.log(`=========================================================================\n`);

  const results = [];

  for (const m of MARKETS) {
    try {
      const candles = m.source === "binance"
        ? await fetchBinance(m.symbol, INTERVAL, 1000)
        : await fetchYahoo(m.symbol, INTERVAL);

      const std = runBacktest(candles, INTERVAL, false);
      const aPlus = runBacktest(candles, INTERVAL, true);
      results.push({ market: m.name, std, aPlus });

      console.log(`► ${m.name} (${std.candlesCount} candles)`);
      console.log(`   Standard v3.1 : ${std.total} trades | Win Rate: ${std.winRate.toFixed(1)}% (${std.wins}W/${std.losses}L) | Net: ${std.netR >= 0 ? "+" : ""}${std.netR.toFixed(2)}R ($${std.netProfit.toFixed(0)}) | PF: ${std.profitFactor.toFixed(2)} | MaxDD: ${std.maxDDPct.toFixed(1)}%`);
      console.log(`   Strict A+ Mode: ${aPlus.total} trades | Win Rate: ${aPlus.winRate.toFixed(1)}% (${aPlus.wins}W/${aPlus.losses}L) | Net: ${aPlus.netR >= 0 ? "+" : ""}${aPlus.netR.toFixed(2)}R ($${aPlus.netProfit.toFixed(0)}) | PF: ${aPlus.profitFactor.toFixed(2)} | MaxDD: ${aPlus.maxDDPct.toFixed(1)}%\n`);
    } catch (err) {
      console.log(`► ${m.name}: Skipped (${err.message})\n`);
    }
  }

  // Write clean HTML visual report
  const htmlRows = results.map(r => `
    <tr>
      <td><strong>${r.market}</strong></td>
      <td>${r.std.total}</td>
      <td class="${r.std.winRate >= 55 ? 'bull' : 'bear'}">${r.std.winRate.toFixed(1)}%</td>
      <td class="${r.std.netR >= 0 ? 'bull' : 'bear'}">${r.std.netR >= 0 ? '+' : ''}${r.std.netR.toFixed(2)}R ($${r.std.netProfit.toFixed(0)})</td>
      <td>${r.std.profitFactor.toFixed(2)}</td>
      <td>${r.aPlus.total}</td>
      <td class="${r.aPlus.winRate >= 55 ? 'bull' : 'bear'}">${r.aPlus.winRate.toFixed(1)}%</td>
      <td class="${r.aPlus.netR >= 0 ? 'bull' : 'bear'}">${r.aPlus.netR >= 0 ? '+' : ''}${r.aPlus.netR.toFixed(2)}R ($${r.aPlus.netProfit.toFixed(0)})</td>
    </tr>`).join("");

  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><title>ApexFlow PRO Backtest Report (${INTERVAL})</title>
<style>
  body { background:#06080d; color:#f3f6fb; font-family:Segoe UI,sans-serif; padding:40px; }
  h1 { color:#38bdf8; margin-bottom:6px; }
  p { color:#94a3b8; margin-bottom:24px; }
  table { width:100%; border-collapse:collapse; background:#0d111a; border:1px solid #1e293b; border-radius:12px; overflow:hidden; }
  th, td { padding:14px 16px; text-align:left; border-bottom:1px solid #1e293b; font-size:14px; }
  th { background:#141a26; color:#94a3b8; text-transform:uppercase; font-size:12px; }
  .bull { color:#00e676; font-weight:700; }
  .bear { color:#ff3d71; font-weight:700; }
</style></head><body>
  <h1>ApexFlow PRO v3.1 — Backtest Report (${INTERVAL})</h1>
  <p>Simulated $10,000 account • 1% risk per trade ($100) • Small SL + Auto Breakeven (+0.75R) + Partial TP1/TP2</p>
  <table>
    <thead><tr>
      <th>Market</th><th>Std Trades</th><th>Std Win%</th><th>Std Net Profit</th><th>Profit Factor</th>
      <th>A+ Trades</th><th>A+ Win%</th><th>A+ Net Profit</th>
    </tr></thead>
    <tbody>${htmlRows}</tbody>
  </table>
</body></html>`;

  const outPath = path.join(__dirname, "report.html");
  fs.writeFileSync(outPath, html, "utf8");
  console.log(`Saved visual HTML report -> ${outPath}`);
}

main();
