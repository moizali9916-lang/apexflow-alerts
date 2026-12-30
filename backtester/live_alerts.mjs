// =============================================================================
// ApexFlow PRO v3.1 — 100% FREE Live PC & Phone Trade Alert Monitor
// Watches BTC, ETH, Gold (XAUUSD), EURUSD & NAS100 every 60 seconds.
// Fires Windows Sound Alarm + Desktop Popup + optional Telegram/Discord alerts!
// Usage: node live_alerts.mjs [15m|1h|5m] [--once]
// =============================================================================

import { execFile } from "node:child_process";

const INTERVAL   = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "15m";
const RUN_ONCE   = process.argv.includes("--once");
const TEST_PHONE = process.argv.includes("--test-phone");
const POLL_MS    = 60_000; // Check every 60 seconds

// =============================================================================
// 100% FREE PHONE NOTIFICATIONS (Pick ANY 1 option below!)
// =============================================================================
// OPTION A (EASIEST — 30 Seconds, No Account): Install free "ntfy" app on Android/iPhone,
// tap "+" and subscribe to this exact topic name (you can change the numbers to make it private):
const NTFY_TOPIC          = process.env.NTFY_TOPIC          || "apexflow-jaffery-7749";

// OPTION B (Telegram — Optional): Create bot with @BotFather and paste token + chat ID
const TELEGRAM_BOT_TOKEN  = process.env.TELEGRAM_BOT_TOKEN  || "";
const TELEGRAM_CHAT_ID    = process.env.TELEGRAM_CHAT_ID    || "";

// OPTION C (Discord — Optional): Paste your Discord channel Webhook URL
const DISCORD_WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL || "";

const MARKETS = [
  { name: "BTCUSDT",       source: "binance", symbol: "BTCUSDT"  },
  { name: "ETHUSDT",       source: "binance", symbol: "ETHUSDT"  },
  { name: "XAUUSD (Gold)", source: "yahoo",   symbol: "GC=F"     },
  { name: "EURUSD",        source: "yahoo",   symbol: "EURUSD=X" },
  { name: "NAS100",        source: "yahoo",   symbol: "^NDX"     }
];

const lastAlertKey = new Map();

// -----------------------------------------------------------------------------
// 1. WINDOWS DESKTOP POPUP + SOUND ALARM + OPTIONAL TELEGRAM / DISCORD
// -----------------------------------------------------------------------------
function notifyWindows(title, message) {
  const safeTitle = title.replace(/'/g, "");
  const safeMsg   = message.replace(/'/g, "");
  const psScript = `
    [console]::beep(950, 220); [console]::beep(1250, 280);
    Add-Type -AssemblyName System.Windows.Forms;
    $n = New-Object System.Windows.Forms.NotifyIcon;
    $n.Icon = [System.Drawing.SystemIcons]::Information;
    $n.BalloonTipIcon = 'Info';
    $n.BalloonTipTitle = '${safeTitle}';
    $n.BalloonTipText = '${safeMsg}';
    $n.Visible = $true;
    $n.ShowBalloonTip(8000);
    Start-Sleep -Seconds 2;
    $n.Dispose();
  `;
  execFile("powershell.exe", ["-NoProfile", "-WindowStyle", "Hidden", "-Command", psScript], () => {});
}

async function sendPhoneAlerts(title, message) {
  const fullText = `${title}\n${message}`;
  if (NTFY_TOPIC) {
    try {
      await fetch(`https://ntfy.sh/${encodeURIComponent(NTFY_TOPIC)}`, {
        method: "POST",
        headers: {
          "Title": title,
          "Priority": "high",
          "Tags": "chart_with_upwards_trend,bell"
        },
        body: message
      });
    } catch {}
  }
  if (TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID) {
    try {
      await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: TELEGRAM_CHAT_ID, text: fullText })
      });
    } catch {}
  }
  if (DISCORD_WEBHOOK_URL) {
    try {
      await fetch(DISCORD_WEBHOOK_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: `**${title}**\n${message}` })
      });
    } catch {}
  }
}

async function fireAlert(key, title, message) {
  if (lastAlertKey.get(key)) return;
  lastAlertKey.set(key, true);
  console.log(`\n🚨 [ALERT] ${title}\n   ${message}\n`);
  notifyWindows(title, message);
  await sendPhoneAlerts(title, message);
}

// -----------------------------------------------------------------------------
// 2. MARKET DATA FETCHERS
// -----------------------------------------------------------------------------
async function fetchBinance(symbol, interval = "15m", limit = 250) {
  const url = `https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Binance ${res.status}`);
  const rows = await res.json();
  return rows.map(r => ({
    time: r[0], open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5]
  }));
}

async function fetchYahoo(symbol, interval = "15m") {
  const range = interval === "1h" ? "30d" : "7d";
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&range=${range}`;
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!res.ok) throw new Error(`Yahoo ${res.status}`);
  const json = await res.json();
  const r = json.chart?.result?.[0];
  if (!r?.timestamp) throw new Error("No Yahoo data");
  const q = r.indicators.quote[0];
  const out = [];
  for (let i = 0; i < r.timestamp.length; i++) {
    if (q.open[i] == null || q.close[i] == null) continue;
    out.push({ time: r.timestamp[i] * 1000, open: q.open[i], high: q.high[i], low: q.low[i], close: q.close[i], volume: q.volume?.[i] ?? 0 });
  }
  return out;
}

// -----------------------------------------------------------------------------
// 3. APEXFLOW v3.1 LIVE SIGNAL ANALYZER
// -----------------------------------------------------------------------------
function calcEMA(vals, len) {
  const k = 2 / (len + 1), out = [];
  let prev = vals[0];
  for (let i = 0; i < vals.length; i++) { prev = i === 0 ? vals[0] : vals[i] * k + prev * (1 - k); out.push(prev); }
  return out;
}

function calcRMA(vals, len) {
  const out = new Array(vals.length).fill(NaN);
  let sum = 0;
  for (let i = 0; i < vals.length; i++) {
    if (i < len) { sum += vals[i]; if (i === len - 1) out[i] = sum / len; }
    else out[i] = (out[i - 1] * (len - 1) + vals[i]) / len;
  }
  return out;
}

function calcATR(c, len) {
  const tr = c.map((b, i) => i === 0 ? b.high - b.low : Math.max(b.high - b.low, Math.abs(b.high - c[i - 1].close), Math.abs(b.low - c[i - 1].close)));
  return calcRMA(tr, len);
}

function calcRSI(closes, len = 14) {
  const g = [0], l = [0];
  for (let i = 1; i < closes.length; i++) { const d = closes[i] - closes[i - 1]; g.push(d > 0 ? d : 0); l.push(d < 0 ? -d : 0); }
  const ag = calcRMA(g, len), al = calcRMA(l, len);
  return closes.map((_, i) => (isNaN(ag[i]) || isNaN(al[i])) ? 50 : al[i] === 0 ? 100 : 100 - 100 / (1 + ag[i] / al[i]));
}

function calcADX(c, len = 14) {
  const tr = [c[0].high - c[0].low], p = [0], m = [0];
  for (let i = 1; i < c.length; i++) {
    const up = c[i].high - c[i - 1].high, dn = c[i - 1].low - c[i].low;
    p.push(up > dn && up > 0 ? up : 0); m.push(dn > up && dn > 0 ? dn : 0);
    tr.push(Math.max(c[i].high - c[i].low, Math.abs(c[i].high - c[i - 1].close), Math.abs(c[i].low - c[i - 1].close)));
  }
  const str = calcRMA(tr, len), sp = calcRMA(p, len), sm = calcRMA(m, len);
  const dx = c.map((_, i) => {
    if (!str[i]) return 0;
    const pdi = (100 * sp[i]) / str[i], mdi = (100 * sm[i]) / str[i];
    return pdi + mdi === 0 ? 0 : (100 * Math.abs(pdi - mdi)) / (pdi + mdi);
  });
  return calcRMA(dx, len);
}

function calcSuperTrend(c, factor, len) {
  const atr = calcATR(c, len), dir = [], up = [], dn = [];
  for (let i = 0; i < c.length; i++) {
    const hl2 = (c[i].high + c[i].low) / 2, a = isNaN(atr[i]) ? (c[i].high - c[i].low) : atr[i];
    const bu = hl2 + factor * a, bd = hl2 - factor * a;
    if (i === 0) { up.push(bu); dn.push(bd); dir.push(-1); continue; }
    up.push((bu < up[i - 1] || c[i - 1].close > up[i - 1]) ? bu : up[i - 1]);
    dn.push((bd > dn[i - 1] || c[i - 1].close < dn[i - 1]) ? bd : dn[i - 1]);
    if (dir[i - 1] === 1 && c[i].close > up[i - 1]) dir.push(-1);
    else if (dir[i - 1] === -1 && c[i].close < dn[i - 1]) dir.push(1);
    else dir.push(dir[i - 1]);
  }
  return { dir, atr };
}

function getSessionAndNews() {
  const now = new Date();
  const utcMin = now.getUTCHours() * 60 + now.getUTCMinutes();
  const dow = now.getUTCDay(); // 1-5 Mon-Fri
  const isWeekday = dow >= 1 && dow <= 5;
  const inLondon = utcMin >= 420 && utcMin < 960;
  const inNY = utcMin >= 720 && utcMin < 1260;
  const session = (inLondon && inNY) ? "LONDON + NY" : inNY ? "NEW YORK" : inLondon ? "LONDON" : utcMin < 420 ? "ASIAN" : "SYDNEY";

  let preNews = null;
  if (isWeekday) {
    if ((utcMin >= 735 && utcMin < 750) || (utcMin >= 795 && utcMin < 810)) preNews = "NFP / CPI / PPI / RETAIL (15m)";
    else if ((utcMin >= 1065 && utcMin < 1080) || (utcMin >= 1125 && utcMin < 1140)) preNews = "FOMC / FED (15m)";
    else if ((utcMin >= 825 && utcMin < 840) || (utcMin >= 885 && utcMin < 900)) preNews = "ISM PMI / JOLTS (15m)";
  }
  return { session, goodSession: inLondon || inNY, preNews };
}

function analyzeMarket(candles, interval) {
  const is15m = interval === "15m";
  const closes = candles.map(x => x.close);
  const fastEma = calcEMA(closes, is15m ? 15 : 21);
  const slowEma = calcEMA(closes, is15m ? 34 : 55);
  const htfFast = calcEMA(closes, (is15m ? 15 : 21) * 4);
  const htfSlow = calcEMA(closes, (is15m ? 34 : 55) * 4);
  const rsi = calcRSI(closes, 14);
  const adx = calcADX(candles, 14);
  const { dir: stDir, atr } = calcSuperTrend(candles, is15m ? 2.2 : 2.4, is15m ? 12 : 14);

  // Use last CLOSED candle (index - 2) so signals never repaint!
  const i = candles.length - 2;
  const c = candles[i];
  const r = c.high - c.low;
  const bodyRatio = r > 0 ? Math.abs(c.close - c.open) / r : 0;

  let sumB = 0, sumS = 0;
  for (let j = i - 9; j <= i; j++) {
    const cr = candles[j].high - candles[j].low;
    const w = candles[j].volume > 0 ? candles[j].volume : 1;
    sumB += cr > 0 ? w * ((candles[j].close - candles[j].low) / cr) : w * 0.5;
    sumS += cr > 0 ? w * ((candles[j].high - candles[j].close) / cr) : w * 0.5;
  }
  const buyPct = Math.round((sumB / (sumB + sumS)) * 100);
  const sellPct = 100 - buyPct;

  const trendUp = stDir[i] < 0 && c.close > fastEma[i] && c.close > slowEma[i] && fastEma[i] > slowEma[i];
  const prevUp  = stDir[i - 1] < 0 && candles[i - 1].close > fastEma[i - 1] && candles[i - 1].close > slowEma[i - 1] && fastEma[i - 1] > slowEma[i - 1];
  const trendDn = stDir[i] > 0 && c.close < fastEma[i] && c.close < slowEma[i] && fastEma[i] < slowEma[i];
  const prevDn  = stDir[i - 1] > 0 && candles[i - 1].close < fastEma[i - 1] && candles[i - 1].close < slowEma[i - 1] && fastEma[i - 1] < slowEma[i - 1];

  const htfBull = htfFast[i] > htfSlow[i];
  const htfBear = htfFast[i] < htfSlow[i];
  const bullCandle = c.close > c.open && bodyRatio >= 0.35;
  const bearCandle = c.close < c.open && bodyRatio >= 0.35;
  const isTrending = adx[i] >= 18;

  const strongBuy  = ((trendUp && !prevUp) || (trendUp && c.low <= fastEma[i] && c.close > fastEma[i])) && bullCandle && isTrending && rsi[i] > 51 && htfBull;
  const strongSell = ((trendDn && !prevDn) || (trendDn && c.high >= fastEma[i] && c.close < fastEma[i])) && bearCandle && isTrending && rsi[i] < 49 && htfBear;

  const slDist = atr[i] * (is15m ? 1.15 : 1.25);
  const price  = candles[candles.length - 1].close;
  const bias   = trendUp ? "BULLISH" : trendDn ? "BEARISH" : "MIXED";

  return {
    barTime: c.time, price, bias, buyPct, sellPct, rsi: rsi[i].toFixed(1), adx: adx[i].toFixed(1),
    signal: strongBuy ? "STRONG BUY" : strongSell ? "STRONG SELL" : "WAIT",
    sl: strongBuy ? c.close - slDist : c.close + slDist,
    tp1: strongBuy ? c.close + slDist : c.close - slDist,
    tp2: strongBuy ? c.close + slDist * 2 : c.close - slDist * 2
  };
}

// -----------------------------------------------------------------------------
// 4. MAIN LIVE LOOP
// -----------------------------------------------------------------------------
async function scanAll() {
  const { session, goodSession, preNews } = getSessionAndNews();
  const stamp = new Date().toLocaleTimeString();
  console.log(`\n[${stamp}] ApexFlow Live Scanner (${INTERVAL}) | Session: ${session} | ${preNews ? "⚠ PRE-NEWS: " + preNews : "News: CLEAR"}`);
  console.log(`--------------------------------------------------------------------------------`);

  for (const m of MARKETS) {
    try {
      const candles = m.source === "binance" ? await fetchBinance(m.symbol, INTERVAL) : await fetchYahoo(m.symbol, INTERVAL);
      const res = analyzeMarket(candles, INTERVAL);
      const tag = res.signal === "WAIT" ? `WAIT (${res.bias})` : `🔥 ${res.signal}`;
      console.log(`  ${m.name.padEnd(14)} | Price: ${res.price.toFixed(2).padStart(9)} | B:${res.buyPct}% S:${res.sellPct}% | ADX:${res.adx.padStart(4)} | ${tag}`);

      if (res.signal === "STRONG BUY" || res.signal === "STRONG SELL") {
        const key = `${m.name}_${res.barTime}_${res.signal}`;
        const aPlus = goodSession && ((res.signal === "STRONG BUY" && res.buyPct >= 55) || (res.signal === "STRONG SELL" && res.sellPct >= 55)) ? "★ A+ SETUP" : "STANDARD";
        await fireAlert(
          key,
          `ApexFlow ${res.signal} — ${m.name} (${INTERVAL})`,
          `${aPlus} | Entry: ${res.price.toFixed(2)} | SL: ${res.sl.toFixed(2)} | TP1: ${res.tp1.toFixed(2)} | TP2: ${res.tp2.toFixed(2)} | B:${res.buyPct}% S:${res.sellPct}%`
        );
      }

      if (preNews) {
        const nKey = `NEWS_${preNews}_${new Date().toISOString().slice(0, 13)}`;
        const ready = res.buyPct >= 52 ? "READY TO BUY" : "READY TO SELL";
        await fireAlert(nKey, `RED-FOLDER NEWS IN 15m: ${preNews}`, `${m.name}: ${ready} | B:${res.buyPct}% S:${res.sellPct}%`);
      }
    } catch (err) {
      console.log(`  ${m.name.padEnd(14)} | Error: ${err.message}`);
    }
  }
}

async function start() {
  console.log("================================================================================");
  console.log("  APEXFLOW PRO — FREE 24/7 LIVE PC & PHONE ALERT MONITOR");
  console.log(`  Phone Push Topic (ntfy app): ${NTFY_TOPIC}`);
  console.log("================================================================================");
  if (TEST_PHONE) {
    console.log("Sending test alert to your PC & Phone now...");
    await fireAlert("TEST_" + Date.now(), "ApexFlow PRO Test Alert", "Connected! You will get live STRONG BUY, STRONG SELL & Red-Folder News alerts right here.");
    return;
  }
  await scanAll();
  if (RUN_ONCE) return;
  console.log(`\nMonitoring live every ${POLL_MS / 1000}s... Keep this window minimized. Press Ctrl+C to stop.`);
  setInterval(scanAll, POLL_MS);
}

start();
