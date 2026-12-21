/* 單向閥 操作台 — 計算核心（JavaScript 版）
 * 與研究用引擎（C／Python）逐日一致，打包前由 tests/golden.test.mjs 自動驗證。
 *   閥門：單層晚進（三條件連續 hold 天＋長均線上彎 → 一次全開）；跌破 長均線×(1 − sell_k×波動帶) → 硬出場
 *   配置：需求 = 開度 ÷ 180 日波動；以擴張共變異數縮放到目標波動；單一標的上限；總和 ≤ 1
 *   執行：持倉隨報酬漂移；每 check_freq 天檢查偏離 > 帶寬才調整；閥門事件強制調整
 * 參數集中在 PARAMS。
 */
(function (root) {
  "use strict";
  const PARAMS = {
    ma_m: 20, ma_l: 150, hold: 5, sell_k: 0.5, slope_win: 20, band_win: 60,
    vol_win: 180, cov_min: 250, target_vol: 0.115, cap: 0.30, raw_open: 1.0,
    no_trade: 0.05, check_freq: 21, cost: 0.001,
  };
  const isn = Number.isNaN;

  // ───────── 閥門 ─────────
  function valveSignal(r, p = PARAMS, detail = false) {
    const n = r.length, { ma_m, ma_l, hold, band_win: bw } = p;
    const P = new Array(n).fill(1.0), rc = new Array(n).fill(0.0);
    for (let t = 1; t < n; t++) { rc[t] = r[t]; P[t] = P[t - 1] * (1 + rc[t]); }
    const m20 = new Array(n).fill(NaN), m120 = new Array(n).fill(NaN);
    let s20 = 0.0, s120 = 0.0;
    for (let t = 0; t < n; t++) {
      s20 += P[t]; if (t >= ma_m) s20 -= P[t - ma_m];
      s120 += P[t]; if (t >= ma_l) s120 -= P[t - ma_l];
      if (t >= ma_m - 1) m20[t] = s20 / ma_m;
      if (t >= ma_l - 1) m120[t] = s120 / ma_l;
    }
    const band = new Array(n).fill(NaN), sq20 = Math.sqrt(20.0);
    for (let t = bw; t < n; t++) {
      let m = 0.0; for (let j = t - bw + 1; j <= t; j++) m += rc[j]; m /= bw;
      let v = 0.0; for (let j = t - bw + 1; j <= t; j++) v += (rc[j] - m) * (rc[j] - m);
      band[t] = Math.sqrt(v / (bw - 1)) * sq20;
    }
    const pos = new Array(n).fill(0.0), info = [];
    let ca = 0, cb = 0, cc = 0, cur = 0.0;
    for (let t = 0; t < n; t++) {
      const a = !isn(m20[t]) && P[t] > m20[t];
      const b = !isn(m120[t]) && P[t] > m120[t];
      const c = !isn(m20[t]) && !isn(m120[t]) && m20[t] > m120[t];
      ca = a ? ca + 1 : 0; cb = b ? cb + 1 : 0; cc = c ? cc + 1 : 0;
      const sw = p.slope_win;
      const up = t - sw >= 0 && !isn(m120[t]) && !isn(m120[t - sw]) && m120[t] > m120[t - sw];
      const c3 = ca >= hold && cb >= hold && up && cc >= hold;
      const exitLine = (isn(m120[t]) || isn(band[t])) ? NaN : m120[t] * (1 - p.sell_k * band[t]);
      const hard = !isn(exitLine) && P[t] < exitLine;
      if (hard) cur = 0.0; else if (c3 && cur < 1.0) cur = 1.0;
      pos[t] = cur;
      if (detail) { const obs = (up && cur === 0.0) ? Math.min(ca, cb, cc) : 0; info.push([Math.min(obs, hold), exitLine, P[t]]); }
    }
    return detail ? [pos, info] : pos;
  }

  // ───────── 組合 ─────────
  function run(R, cash, isValve, p = PARAMS) {
    const n = R.length, k = R[0].length;
    const pos = Array.from({ length: n }, () => new Array(k).fill(0.0)), info = new Array(k).fill(null);
    for (let j = 0; j < k; j++) {
      const col = new Array(n); for (let t = 0; t < n; t++) col[t] = t >= 1 ? R[t][j] : 0.0;
      let pj;
      if (isValve[j]) { const out = valveSignal(col, p, true); pj = out[0]; info[j] = out[1]; }
      else pj = new Array(n).fill(p.raw_open);
      for (let t = 0; t < n; t++) pos[t][j] = pj[t];
    }
    const vw = p.vol_win, cm = p.cov_min;
    const vx = new Array(k).fill(0.0), vxx = new Array(k).fill(0.0), sx = new Array(k).fill(0.0);
    const sxx = Array.from({ length: k }, () => new Array(k).fill(0.0));
    const W = Array.from({ length: n }, () => new Array(k).fill(0.0));
    for (let t = 0; t < n; t++) {
      if (t >= 1) {
        const row = R[t];
        for (let a = 0; a < k; a++) {
          const xa = row[a]; vx[a] += xa; vxx[a] += xa * xa; sx[a] += xa;
          for (let b = 0; b < k; b++) sxx[a][b] += xa * row[b];
        }
      }
      const to = t - vw;
      if (to >= 1) for (let a = 0; a < k; a++) { const x = R[to][a]; vx[a] -= x; vxx[a] -= x * x; }
      if (t < vw || t < cm) continue;
      const vol = new Array(k).fill(0.0);
      for (let a = 0; a < k; a++) {
        const m = vx[a] / vw, v = (vxx[a] - vw * m * m) / (vw - 1);
        vol[a] = v > 0 ? Math.sqrt(v * 252) : 0.0;
      }
      const nc = t, S = Array.from({ length: k }, () => new Array(k).fill(0.0));
      for (let a = 0; a < k; a++) for (let b = 0; b < k; b++) {
        const ma = sx[a] / nc, mb = sx[b] / nc;
        S[a][b] = (sxx[a][b] - nc * ma * mb) / (nc - 1) * 252;
      }
      const u = new Array(k).fill(NaN); let anyp = false;
      for (let j = 0; j < k; j++) {
        const s = vol[j]; if (s <= 0) continue;
        u[j] = pos[t][j] / s; if (u[j] > 0) anyp = true;
      }
      if (!anyp) continue;
      let v = 0.0;
      for (let a = 0; a < k; a++) {
        if (isn(u[a])) continue;
        for (let b = 0; b < k; b++) if (!isn(u[b])) v += u[a] * S[a][b] * u[b];
      }
      if (v <= 0) continue;
      v = Math.sqrt(v); let tot = 0.0; const w = W[t];
      for (let j = 0; j < k; j++) {
        w[j] = (isn(u[j]) ? 0.0 : u[j] / v * 1.0) * p.target_vol;
        if (w[j] > p.cap) w[j] = p.cap;
        tot += w[j];
      }
      if (tot > 1) for (let j = 0; j < k; j++) w[j] /= tot;
    }
    const h = new Array(k).fill(0.0), H = [], ret = new Array(n).fill(0.0);
    for (let t = 0; t < n; t++) {
      let rr = 0.0, hs = 0.0;
      for (let j = 0; j < k; j++) { rr += h[j] * (t >= 1 ? R[t][j] : 0.0); hs += h[j]; }
      const port = rr + (1 - hs) * cash[t];
      if (1 + port > 0) for (let j = 0; j < k; j++) h[j] = h[j] * (1 + (t >= 1 ? R[t][j] : 0.0)) / (1 + port);
      let turn = 0.0;
      if (t >= 1) {
        const T = W[t - 1], check = (t % p.check_freq) === 0;
        for (let j = 0; j < k; j++) {
          const evt = isValve[j] && t >= 2 && pos[t - 1][j] !== pos[t - 2][j];
          const d = T[j] - h[j];
          if (evt || (check && Math.abs(d) > p.no_trade) || (T[j] === 0 && h[j] !== 0)) { turn += Math.abs(d); h[j] = T[j]; }
        }
        let s2 = 0; for (let j = 0; j < k; j++) s2 += h[j];
        if (s2 > 1) for (let j = 0; j < k; j++) { const nh = h[j] / s2; turn += Math.abs(nh - h[j]); h[j] = nh; }
      }
      H.push(h.slice()); ret[t] = port - turn * p.cost;
    }
    return { pos, W, H, ret, info };
  }

  function solo(r, cash, pos, p = PARAMS) {
    const n = r.length, out = new Array(n); let prev = 0.0;
    for (let t = 0; t < n; t++) {
      const q = t >= 2 ? pos[t - 2] : 0.0;
      out[t] = q * r[t] + (1 - q) * cash[t] - p.cost * Math.abs(q - prev); prev = q;
    }
    return out;
  }

  // ───────── 美東時間與紐約證交所休市日 ─────────
  const pad = x => String(x).padStart(2, "0");
  const ymd = d => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const D = (y, m, d) => new Date(Date.UTC(y, m - 1, d));
  const addDays = (d, k) => new Date(d.getTime() + k * 86400000);
  const pyWd = d => (d.getUTCDay() + 6) % 7;                 // 週一=0 … 週日=6
  function nthWeekday(y, m, wd, n) { let d = D(y, m, 1); d = addDays(d, (wd - pyWd(d) + 7) % 7); return addDays(d, 7 * (n - 1)); }
  function easternNow(now = new Date()) {
    const y = now.getUTCFullYear();
    const start = addDays(nthWeekday(y, 3, 6, 2), 0).getTime() + 7 * 3600000;
    const end = nthWeekday(y, 11, 6, 1).getTime() + 6 * 3600000;
    const off = (now.getTime() >= start && now.getTime() < end) ? -4 : -5;
    return new Date(now.getTime() + off * 3600000);          // 以 UTC 欄位讀取即為美東時間
  }
  function easter(y) {
    const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
    const mo = Math.floor((h + l - 7 * m + 114) / 31), da = (h + l - 7 * m + 114) % 31 + 1;
    return D(y, mo, da);
  }
  const observed = d => pyWd(d) === 5 ? addDays(d, -1) : pyWd(d) === 6 ? addDays(d, 1) : d;
  const HC = {};
  function holidays(y) {
    if (HC[y]) return HC[y];
    const hs = new Set(), add = d => hs.add(ymd(d));
    const ny = D(y, 1, 1); if (pyWd(ny) !== 5) add(observed(ny));
    add(nthWeekday(y, 1, 0, 3)); add(nthWeekday(y, 2, 0, 3)); add(addDays(easter(y), -2));
    const lm = D(y, 5, 31); add(addDays(lm, -((pyWd(lm) - 0 + 7) % 7)));
    if (y >= 2022) add(observed(D(y, 6, 19)));
    add(observed(D(y, 7, 4))); add(nthWeekday(y, 9, 0, 1)); add(nthWeekday(y, 11, 3, 4)); add(observed(D(y, 12, 25)));
    return (HC[y] = hs);
  }
  const isTradingDay = d => pyWd(d) < 5 && !holidays(d.getUTCFullYear()).has(ymd(d));
  function prevTradingDay(d) { d = addDays(d, -1); while (!isTradingDay(d)) d = addDays(d, -1); return d; }
  function expectedLastClose(now = new Date(), bufferMin = 20) {
    const et = easternNow(now), d = D(et.getUTCFullYear(), et.getUTCMonth() + 1, et.getUTCDate());
    const mins = et.getUTCHours() * 60 + et.getUTCMinutes();
    if (isTradingDay(d) && mins >= 16 * 60 + bufferMin) return ymd(d);
    return ymd(prevTradingDay(d));
  }
  function marketOpen(now = new Date()) {
    const et = easternNow(now), d = D(et.getUTCFullYear(), et.getUTCMonth() + 1, et.getUTCDate());
    const mins = et.getUTCHours() * 60 + et.getUTCMinutes();
    return isTradingDay(d) && mins >= 9 * 60 + 30 && mins < 16 * 60;
  }

  // ───────── Yahoo（App 內走原生連線；電腦瀏覽器走本機代理）─────────
  const HOSTS = ["https://query1.finance.yahoo.com", "https://query2.finance.yahoo.com"];
  const Yahoo = {
    http: async url => { const r = await fetch(url); if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); },
    async chart(symbol, params) {
      const qs = new URLSearchParams(params).toString(); let err;
      for (const h of HOSTS) {
        try {
          const js = await Yahoo.http(`${h}/v8/finance/chart/${encodeURIComponent(symbol)}?${qs}`);
          const res = js && js.chart && js.chart.result;
          if (!res || !res.length) throw new Error(`沒有 ${symbol} 的資料`);
          return res[0];
        } catch (e) { err = e; }
      }
      throw new Error(`Yahoo 連線失敗：${err && err.message}`);
    },
    async daily(symbol, startYmd, nowDate = new Date()) {
      const p1 = Math.floor((Date.parse(startYmd + "T00:00:00Z") - 7 * 86400000) / 1000);
      const r = await Yahoo.chart(symbol, { period1: p1, period2: Math.floor(Date.now() / 1000) + 86400, interval: "1d", events: "div|split" });
      const ts = r.timestamp || [], q = r.indicators.quote[0];
      const adj = ((r.indicators.adjclose || [{}])[0] || {}).adjclose || q.close;
      const off = r.meta.gmtoffset || 0, lastOk = expectedLastClose(nowDate), out = [];
      for (let i = 0; i < ts.length; i++) {
        const c = q.close[i], a = adj[i]; if (c == null || a == null) continue;
        const d = ymd(new Date((ts[i] + off) * 1000));
        if (symbol.endsWith("=X") || d <= lastOk) out.push([d, +c, +a]);
      }
      return out;
    },
    async intraday(symbol, avgMin = 20) {
      const r = await Yahoo.chart(symbol, { range: "1d", interval: "1m", includePrePost: "false" });
      const m = r.meta, closes = ((r.indicators.quote[0] || {}).close || []).filter(c => c != null);
      const tail = closes.slice(-avgMin);
      return { price: +(m.regularMarketPrice || (closes.length ? closes[closes.length - 1] : 0)), time: m.regularMarketTime || 0,
               avg: tail.length ? tail.reduce((a, b) => a + b, 0) / tail.length : null, bars: closes.length,
               prev_close: m.chartPreviousClose || m.previousClose || null };
    },
  };

  // ───────── 持倉與建議股數 ─────────
  const ROWS = [["VOO", "SPY", "valve"], ["QQQ", "QQQ", "valve"], ["TLT", "TLT", "valve"], ["DBC", "DBC", "valve"],
                ["GLDM", "GLD", "raw"], ["SGOV", "BIL", "cash"], ["USD", null, "usd"]];
  const ENGINE = ["SPY", "QQQ", "TLT", "GLD", "DBC"], IS_VALVE = [1, 1, 1, 0, 1];
  function roundHalfEven(x, dec = 0) {                      // 與 Python round() 一致
    const m = Math.pow(10, dec), y = x * m, f = Math.floor(y), diff = y - f;
    let r = diff > 0.5 ? f + 1 : diff < 0.5 ? f : (f % 2 === 0 ? f : f + 1);
    return dec ? r / m : r;
  }
  const TOK = /^\s*([0-9][0-9,]*\.?[0-9]*|\.[0-9]+)\s*(USD|NTD|TWD|美元|美金|台幣)?\s*$/i;
  function parseInput(text, price, fx, isUsd = false, decimals = 0) {
    text = (text || "").trim(); if (!text) return [0.0, ""];
    let shares = 0.0, usdValue = 0.0; const parts = [];
    for (const tok of text.replace(/＋/g, "+").split("+")) {
      if (!tok.trim()) continue;
      const m = TOK.exec(tok);
      if (!m) throw new Error(`看不懂「${tok.trim()}」：請寫股數（如 12）或金額（如 2862USD、70159NTD）`);
      const v = parseFloat(m[1].replace(/,/g, "")), unit = (m[2] || "").toUpperCase();
      if (["NTD", "TWD", "台幣"].includes(unit)) { if (!fx) throw new Error("還沒有匯率，暫時無法換算台幣"); usdValue += v / fx; parts.push(`NT$${v.toLocaleString("en-US", { maximumFractionDigits: 0 })}`); }
      else if (["USD", "美元", "美金"].includes(unit) || isUsd) { usdValue += v; parts.push(`$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`); }
      else { shares += v; parts.push(`${v} 股`); }
    }
    if (isUsd) return [roundHalfEven(usdValue + shares, 2), parts.join(" + ")];
    if (usdValue) {
      if (!price) throw new Error("還沒有價格，暫時無法把金額換算成股數");
      shares += usdValue / price; shares = roundHalfEven(shares, decimals);
    }
    return [shares, parts.join(" + ")];
  }
  function suggest(rows, targets, prices, usdNow, floor, fee, decimals) {
    const step = decimals ? Math.pow(10, -decimals) : 1.0, names = Object.keys(rows), cur = { ...rows }, tgt = {};
    for (const r of names) tgt[r] = Math.max(0.0, prices[r] ? roundHalfEven(targets[r] / prices[r], decimals) : cur[r]);
    const cashAfter = () => {
      let c = usdNow;
      for (const r of names) { const d = tgt[r] - cur[r], p = prices[r] || 0; c += d > 0 ? -d * p * (1 + fee) : -d * p * (1 - fee); }
      return c;
    };
    const ps = prices.SGOV; let guard = 0;
    while (cashAfter() < floor - 1e-9 && guard < 100000) {
      guard++;
      if (ps && tgt.SGOV >= step) { tgt.SGOV -= step; continue; }
      const buys = names.filter(r => r !== "SGOV" && tgt[r] - cur[r] >= step && prices[r]).map(r => [(tgt[r] - cur[r]) * prices[r], r]);
      if (!buys.length) break;
      buys.sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : 1)); tgt[buys[buys.length - 1][1]] -= step;
    }
    if (ps) {
      const extra = cashAfter() - floor;
      if (extra > ps * (1 + fee)) tgt.SGOV += Math.floor(extra / (ps * (1 + fee)) / step) * step;
    }
    return [tgt, cashAfter()];
  }

  // ───────── 操作台狀態（資料、報價、持倉、畫面數字）─────────
  const HIST = ["SPY", "QQQ", "TLT", "GLD", "DBC", "BIL"], EXEC = ["VOO", "QQQ", "TLT", "GLDM", "DBC", "SGOV"], FX = "TWD=X";
  const DEFAULT_CFG = { start_date: null, usd_floor: 100, fee: 0.001, share_decimals: 0, avg_minutes: 20, auto_refresh_sec: 60, manual_cooldown_sec: 10 };
  const localYmd = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const prod1 = arr => { let x = 1; for (const v of arr) x *= 1 + v; return x - 1; };

  class App {
    constructor(base, store, market = { Yahoo, marketOpen, expectedLastClose }, now = () => new Date()) {
      this.M = market; this.store = store; this.now = now; this.base = base;     // base: {dates, SPY:[...], ...}
      const ld = (k, d) => { try { const v = store.getItem("nsph." + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } };
      this.cfg = { ...DEFAULT_CFG, ...ld("cfg", {}) };
      this.ext = ld("ext", { dates: [], R: Object.fromEntries(HIST.map(s => [s, []])) });
      this.closes = ld("closes", {}); this.fxhist = ld("fx", []); this.hold = ld("hold", { asof: null, rows: {} });
      this.quotes = ld("quotes", {}); this.quoteErr = null; this.quoteAt = 0; this.dailyErr = null; this.updating = false; this._cache = null;
      if (!this.cfg.start_date) { this.cfg.start_date = this.dates()[this.dates().length - 1]; this.save("cfg", this.cfg); }
    }
    save(k, v) { try { this.store.setItem("nsph." + k, JSON.stringify(v)); } catch (e) { /* 儲存空間不足時略過 */ } }
    dates() { return this.base.dates.concat(this.ext.dates); }
    series(s) { return this.base[s].concat(this.ext.R[s]); }

    async updateDaily() {
      const errs = [], Y = this.M.Yahoo, bEnd = this.base.dates[this.base.dates.length - 1];
      try {
        const got = {};
        for (const s of HIST) { got[s] = {}; for (const [d, c, a] of await Y.daily(s, bEnd, this.now())) got[s][d] = a; }
        const spyDays = Object.keys(got.SPY).filter(d => d > bEnd).sort();
        const last = {}, dates = [], R = Object.fromEntries(HIST.map(s => [s, []]));
        for (const s of HIST) { last[s] = got[s][bEnd]; if (last[s] == null) throw new Error(`${s} 缺少 ${bEnd} 的收盤，無法銜接`); }
        for (const d of spyDays) {
          dates.push(d);
          for (const s of HIST) {
            const a = got[s][d];
            if (a == null) { R[s].push(0.0); errs.push(`${s} 缺 ${d}，當日報酬以 0 計`); } else { R[s].push(a / last[s] - 1); last[s] = a; }
          }
        }
        this.ext = { dates, R }; this.save("ext", this.ext); this._cache = null;
      } catch (e) { errs.push(`日資料更新失敗：${e.message}`); }
      const today = this.now();
      for (const s of EXEC) {
        try { const x = await Y.daily(s, ymd(addDays(today, -20)), today); if (x.length) this.closes[s] = [x[x.length - 1][0], x[x.length - 1][1]]; }
        catch (e) { errs.push(`${s} 收盤更新失敗：${e.message}`); }
      }
      try {
        const fx = await Y.daily(FX, ymd(addDays(new Date(Date.parse(this.cfg.start_date + "T00:00:00Z")), -10)), today);
        if (fx.length) { this.fxhist = fx.map(([d, c]) => [d, c]); this.save("fx", this.fxhist); }
      } catch (e) { errs.push(`匯率更新失敗：${e.message}`); }
      this.save("closes", this.closes); this.dailyErr = errs.length ? errs : null;
      return errs;
    }
    async refreshQuotes(manual = false) {
      if (manual && Date.now() / 1000 - this.quoteAt < this.cfg.manual_cooldown_sec) return false;
      const q = {}, errs = [];
      for (const s of EXEC.concat([FX])) {
        try { q[s] = await this.M.Yahoo.intraday(s, this.cfg.avg_minutes); } catch (e) { errs.push(`${s}：${e.message}`); }
      }
      Object.assign(this.quotes, q); this.quoteErr = errs.length ? errs : null; this.quoteAt = Date.now() / 1000;
      this.save("quotes", this.quotes); return true;
    }
    price(s) {
      const q = this.quotes[s], c = this.closes[s];
      const live = q && q.price ? q.price : (c ? c[1] : null);
      if (q && this.M.marketOpen(this.now()) && q.avg) return [live, q.avg, `${this.cfg.avg_minutes} 分鐘均價`];
      return [live, live, q ? "即時價" : "收盤價"];
    }
    fxNow() { const q = this.quotes[FX]; return q && q.price ? q.price : (this.fxhist.length ? this.fxhist[this.fxhist.length - 1][1] : null); }
    fxOn(d) { let v = null; for (const [x, r] of this.fxhist) { if (x <= d) v = r; else break; } return v || (this.fxhist.length ? this.fxhist[0][1] : null); }

    saveHoldings(inputs) {                                   // 只更新有填的列
      const fx = this.fxNow(), dec = this.cfg.share_decimals, out = {};
      for (const [name, , kind] of ROWS) {
        if (!(name in inputs)) { if (this.hold.rows[name]) out[name] = this.hold.rows[name]; continue; }
        const text = inputs[name], p = kind === "usd" ? null : this.price(name)[1];
        try { const [v, desc] = parseInput(text, p, fx, kind === "usd", dec); out[name] = { text, value: v, desc }; }
        catch (e) { throw new Error(`${name}：${e.message}`); }
      }
      const n = new Date(); this.hold = { asof: `${localYmd(n)}T${pad(n.getHours())}:${pad(n.getMinutes())}`, rows: out }; this.save("hold", this.hold);
    }
    setStart(d) { if (!/^\d{4}-\d\d-\d\d$/.test(d)) throw new Error("日期格式錯誤"); this.cfg.start_date = d; this.save("cfg", this.cfg); this._cache = null; }

    engine() {
      const key = `${this.ext.dates.length}|${this.ext.dates[this.ext.dates.length - 1]}`;
      if (this._cache && this._cache[0] === key) return this._cache[1];
      const Dd = this.dates(), cols = ENGINE.map(s => this.series(s)), cash = this.series("BIL");
      const R = Dd.map((_, t) => cols.map(c => c[t]));
      const res = run(R, cash, IS_VALVE);
      res.solo = {}; ENGINE.forEach((s, j) => { res.solo[s] = IS_VALVE[j] ? solo(cols[j], cash, res.pos.map(x => x[j])) : cols[j].slice(); });
      res.cash = cash; res.dates = Dd; this._cache = [key, res]; return res;
    }

    state() {
      const res = this.engine(), Dd = res.dates, n = Dd.length, t = n - 1, P = PARAMS;
      const sd = this.cfg.start_date; let s0 = Dd.findIndex(d => d >= sd); if (s0 < 0) s0 = t;
      const cum = arr => prod1(arr.slice(s0 + 1, t + 1));
      const fx = this.fxNow(), fx0 = this.fxOn(Dd[s0]), floor = this.cfg.usd_floor, fee = this.cfg.fee;
      const W = res.W[t], posT = res.pos[t], posP = res.pos[t - 1];
      const val = {}, sh = {}, calc = {};
      for (const [name, , kind] of ROWS) {
        const h = this.hold.rows[name] || {};
        if (kind === "usd") { val[name] = h.value || 0.0; continue; }
        const [, cp] = this.price(name); calc[name] = cp; sh[name] = h.value || 0.0; val[name] = sh[name] * (cp || 0);
      }
      let total = 0; for (const k in val) total += val[k];
      const inv = Math.max(0.0, total - floor), tgtW = {};
      for (const [name, s, kind] of ROWS) if (kind === "valve" || kind === "raw") tgtW[name] = W[ENGINE.indexOf(s)];
      let sw = 0; for (const k in tgtW) sw += tgtW[k]; tgtW.SGOV = Math.max(0.0, 1 - sw);
      const tgtVal = {}; for (const k in tgtW) tgtVal[k] = tgtW[k] * inv;
      const shRows = {}; for (const k in tgtW) shRows[k] = sh[k];
      const [newSh, usdAfter] = suggest(shRows, tgtVal, calc, val.USD, floor, fee, this.cfg.share_decimals);
      const checkToday = (n % P.check_freq) === 0, countdown = (P.check_freq - n % P.check_freq) % P.check_freq;
      const events = [], rows = [];
      for (const [name, s, kind] of ROWS) {
        const r = { name, kind, src: s }, h = this.hold.rows[name] || {};
        r.input = h.text || ""; r.input_desc = h.desc || "";
        if (kind === "usd") { Object.assign(r, { value: val[name], usd_after: usdAfter, light: "usd" }); rows.push(r); continue; }
        const j = ENGINE.indexOf(s), [live, cp, src] = this.price(name);
        Object.assign(r, { price: live, price_calc: cp, price_src: src, shares: sh[name], value: val[name], target_w: tgtW[name],
                           target_value: tgtVal[name], actual_w: inv ? val[name] / inv : 0.0 });
        const dSh = newSh[name] - sh[name]; r.delta = dSh; r.delta_value = dSh * (cp || 0);
        if (kind === "valve") {
          const [obs, exLine, pr] = res.info[j][t];
          r.light = posT[j] === 1 ? "green" : (obs > 0 ? "yellow" : "red"); r.obs = obs; r.hold = P.hold;
          r.dist_exit = posT[j] === 1 && !isn(exLine) ? exLine / pr - 1 : null;
          r.event = posT[j] !== posP[j];
          if (r.event) events.push(`${name} 閥門${posT[j] === 1 ? "開啟" : "關閉"}`);
          r.theory = cum(res.solo[s]);
        } else if (kind === "raw") { r.light = "raw"; r.event = false; r.theory = cum(res.solo[s]); }
        else { r.light = "cash"; r.event = false; r.theory = cum(res.cash); }
        r.dev = r.actual_w - r.target_w;
        const why = [];
        if (r.event) why.push("閥門事件");
        if (checkToday && Math.abs(r.dev) > P.no_trade) why.push(`例行檢查：偏離 ${(r.dev * 100 > 0 ? "+" : "") + (r.dev * 100).toFixed(1)}%`);
        if (r.target_w === 0 && sh[name] > 0 && kind === "valve") why.push("閥門關閉但仍持有");
        if ((kind === "valve" || kind === "raw") && r.target_w > 0 && sh[name] === 0 && !r.event) why.push("尚未建倉");
        r.action = why.length > 0; r.why = why.join("、"); rows.push(r);
      }
      if (rows.some(r => r.action && r.name !== "SGOV" && r.name !== "USD"))
        for (const r of rows) if (r.name === "SGOV" && !r.action) { r.action = true; r.why = "資金調度"; }
      const lastClose = Dd[t], expect = this.M.expectedLastClose(this.now());
      let qt = 0; for (const k in this.quotes) qt = Math.max(qt, this.quotes[k].time || 0);
      const portCum = cum(res.ret);
      return {
        rows, total, total_twd: fx ? total * fx : null, investable: inv, countdown, check_today: checkToday, events,
        theory_usd: portCum, theory_twd: fx && fx0 ? (1 + portCum) * fx / fx0 - 1 : null, fx, fx_start: fx0,
        start_date: Dd[s0], today: localYmd(this.now()), last_close: lastClose, expected_close: expect, stale: lastClose < expect,
        quote_time: qt, updating: this.updating, market_open: this.M.marketOpen(this.now()), refresh_sec: this.cfg.auto_refresh_sec,
        holdings_asof: this.hold.asof, errors: (this.dailyErr || []).concat(this.quoteErr || []),
        params: { no_trade: P.no_trade, check_freq: P.check_freq, usd_floor: floor, fee },
      };
    }
  }

  const API = { PARAMS, valveSignal, run, solo, easternNow, holidays, isTradingDay, expectedLastClose, marketOpen, Yahoo,
                ROWS, ENGINE, IS_VALVE, parseInput, suggest, roundHalfEven, App, HIST, EXEC };
  if (typeof module !== "undefined" && module.exports) module.exports = API; else root.NSPH = API;
})(typeof window !== "undefined" ? window : globalThis);
