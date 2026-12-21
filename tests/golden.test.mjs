// 計算核心一致性檢查：JavaScript 版 vs 研究版（Python／C）。打包前自動執行，不一致就停止打包。
// 用法：node tests/golden.test.mjs
import { createRequire } from "module";
import { readFileSync, existsSync } from "fs";
const require = createRequire(import.meta.url);
const N = require("../www/core.js");
const here = new URL(".", import.meta.url);
const base = JSON.parse(readFileSync(new URL("../www/base_returns.json", here)));
const exp = JSON.parse(readFileSync(new URL("expected.json", here)));
let fail = 0;
const ok = (c, msg) => { if (!c) { fail++; console.log("✗ " + msg); } };
const close = (a, b, tol = 1e-10) => Math.abs(a - b) <= tol;

// 1) 全歷史回測
const cols = N.ENGINE.map(s => base[s]), R = base.dates.map((_, t) => cols.map(c => c[t]));
const t0 = Date.now(), res = N.run(R, base.BIL, N.IS_VALVE), ms = Date.now() - t0;
const r = res.ret.slice(260); let g = 1; for (const x of r) g *= 1 + x; g = Math.pow(g, 252 / r.length) - 1;
let ev = 0; for (const j of [0, 1, 2, 4]) for (let t = 1; t < R.length; t++) if (res.pos[t][j] !== res.pos[t - 1][j]) ev++;
let sw = 0, sr = 0, ones = 0; res.W.forEach(w => w.forEach(x => sw += x)); res.ret.forEach(x => sr += x);
res.pos.forEach(p => [0, 1, 2, 4].forEach(j => ones += p[j] === 1 ? 1 : 0));
ok(R.length === exp.n && base.dates.at(-1) === exp.end, "基礎歷史長度或結束日不同");
ok(close(g, exp.cagr, 1e-12), `年化不同：${g} vs ${exp.cagr}`);
ok(ev === exp.events, `閥門事件數不同：${ev} vs ${exp.events}`);
ok(ones === exp.pos_sig, `閥門開啟天數不同：${ones} vs ${exp.pos_sig}`);
ok(close(sw, exp.sum_w, 1e-9) && close(sr, exp.sum_ret, 1e-12), "權重或報酬總和不同");
exp.last_w.forEach((w, j) => ok(close(res.W.at(-1)[j], w, 1e-12), `最後一日權重 ${j} 不同`));
console.log(`全歷史 ${R.length} 天（${ms} ms）：年化 ${(g * 100).toFixed(6)}%，閥門事件 ${ev} 次`);

// 1b) 若有 Python 全量輸出（開發機才有），逐日逐值比對
if (existsSync("/tmp/py_full.json")) {
  const F = JSON.parse(readFileSync("/tmp/py_full.json"));
  let dp = 0, dw = 0, dh = 0, dr = 0, di = 0;
  for (let t = 0; t < R.length; t++) {
    for (let j = 0; j < 5; j++) {
      if (res.pos[t][j] !== F.pos[t][j]) dp++;
      dw = Math.max(dw, Math.abs(res.W[t][j] - F.W[t][j])); dh = Math.max(dh, Math.abs(res.H[t][j] - F.H[t][j]));
    }
    dr = Math.max(dr, Math.abs(res.ret[t] - F.ret[t]));
  }
  for (const j of [0, 1, 2, 4]) for (let t = 0; t < R.length; t++) {
    const a = res.info[j][t], b = F.info[j][t];
    if (a[0] !== b[0]) di++;
    if (!(Number.isNaN(a[1]) && b[1] === null) && Math.abs(a[1] - b[1]) > 1e-12) di++;
  }
  console.log(`逐日比對：閥門不同 ${dp} 天，權重最大差 ${dw.toExponential(1)}，持倉最大差 ${dh.toExponential(1)}，報酬最大差 ${dr.toExponential(1)}，觀察天數／出場線不同 ${di}`);
  ok(dp === 0 && dw < 1e-12 && dh < 1e-12 && dr < 1e-14 && di === 0, "逐日比對不一致");
}

// 2) 輸入解析與建議股數
for (const c of exp.parse) {
  const [text, price, fx, usd, dec] = c.i, [v, desc] = N.parseInput(text, price, fx, usd, dec);
  ok(close(v, c.o[0], 1e-9), `解析「${text}」：${v} vs ${c.o[0]}`);
}
for (const c of exp.suggest) {
  const [rows, tg, pr, usdNow, dec] = c.i, [t, cash] = N.suggest(rows, tg, pr, usdNow, 100, 0.001, dec);
  for (const k in c.o[0]) ok(close(t[k], c.o[0][k], 1e-9), `建議股數 ${k}：${t[k]} vs ${c.o[0][k]}`);
  ok(close(cash, c.o[1], 1e-6), `交易後美金：${cash} vs ${c.o[1]}`);
}
// 3) 休市日與美東時間
for (const y in exp.holidays) ok(JSON.stringify([...N.holidays(+y)].sort()) === JSON.stringify(exp.holidays[y]), `${y} 休市日不同`);
for (const [s, e, o] of exp.times) {
  const d = new Date(s + ":00Z");
  ok(N.expectedLastClose(d) === e, `${s} 應有收盤日：${N.expectedLastClose(d)} vs ${e}`);
  ok(N.marketOpen(d) === o, `${s} 開盤判斷不同`);
}
console.log(fail ? `\n不一致 ${fail} 項：停止打包` : "\n全部一致：計算核心與研究版相同");
process.exit(fail ? 1 : 0);
