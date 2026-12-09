"use strict";
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));
const fmt = n => n.toLocaleString("ja-JP");
const IMG = (id, size = "cover_big") => `https://images.igdb.com/igdb/image/upload/t_${size}/${id}.jpg`;
const BUILD = document.body.dataset.build;

// ---------- アクセスの集計（GoatCounter。クッキーなし・個人は特定しない） ----------
// GC_CODE に goatcounter.com で作ったコードを入れると、公開したサイトだけで数える（手元の localhost では数えない）
const GC_CODE = "retr-game-gacha";
const GC_ON = !!GC_CODE && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
if (GC_ON) {
  const sc = document.createElement("script");
  sc.async = true; sc.src = "https://gc.zgo.at/count.js"; sc.dataset.goatcounter = `https://${GC_CODE}.goatcounter.com/count`;
  document.head.appendChild(sc);
}
const TRACK_LOG = [];              // 送ったイベント（確かめる用）
const trackSent = new Set();
// ゲームのイベントを数える。once: ページを開いているあいだ1回だけ
function track(path, title, {once = false} = {}) {
  if (once) { if (trackSent.has(path)) return; trackSent.add(path); }
  TRACK_LOG.push(path);
  if (!GC_ON) return;
  const send = () => window.goatcounter && window.goatcounter.count && window.goatcounter.count({path, title, event: true});
  if (window.goatcounter && window.goatcounter.count) send(); else setTimeout(send, 3000);   // count.js がまだなら少し待つ
}

let M = null;                 // manifest.json
let RARS = [];                // ["LR","UR","SSR","SR","R","N"]（レアな順）
let P = null;                 // いまの機種 {key,name,group,n,cut,cards}
const cache = new Map();      // key → カード一覧

// カード: [id, 英語名, 日本語名|0, 年|0, カバー, 機種, [ジャンル], [スクショ], [開発元], [発売元], [出た機種のkey]]（後ろ4つはクイズ用、なければ0）
// 配列の並び＝その機種での人気順位
const C = {id: c => c[0], title: c => c[2] || c[1], en: c => c[2] ? c[1] : "", year: c => c[3], cover: c => c[4], plat: c => c[5] || "",
  genres: c => (c[6] || []).map(id => M.genres[id]).filter(Boolean),
  shots: c => c[7] || [], devs: c => c[8] || [], pubs: c => c[9] || [], plats: c => c[10] || []};
const rarOf = i => { const k = P.cut.findIndex(c => i < c); return RARS[k < 0 ? RARS.length - 1 : k]; };
const rank = r => RARS.indexOf(r);          // 小さいほどレア

// ---------- 保存データ（このブラウザの中だけ） ----------
const KEY = "retro-game-gacha-v1";
let S = {};
try { S = JSON.parse(localStorage.getItem(KEY)) || {}; } catch {}
S = {pool: "all", mute: false, pulls: {}, own: {}, ...S};
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch {} };
const ownOf = key => S.own[key] || (S.own[key] = {});

// ---------- ポイント（値段や最初のポイントは、ここの数字を変えるだけ） ----------
const POINTS_START = 300;      // はじめて来た人が持っているポイント
const FREE_PULL_REWARD = 1;    // 1回（無料）まわすともらえるポイント
const QUIZ_REWARD = 10;        // クイズに正解するともらえるポイント
const PLANS = [                 // まわし方：回数・使うポイント・最後の1枚が何以上で確定か
  {n: 1, cost: 0},
  {n: 10, cost: 100, sure: "SR"},
  {n: 30, cost: 280, sure: "SSR"},
  {n: 100, cost: 900, sure: "UR"},
];
if (typeof S.points !== "number") { S.points = POINTS_START; save(); }
// ---------- 機種の開放（はじめはアーケードだけ。図鑑の合計枚数がふえると、発売順に自動で開放） ----------
// アーケードは時代ごとに分ける（データは arcade.json ひとつ。発売年でしぼる）
const ARCADE_ERAS = [["ac1", 0, 1984, "〜84年"], ["ac2", 1985, 1989, "85〜89年"], ["ac3", 1990, 1994, "90〜94年"],
  ["ac4", 1995, 1999, "95〜99年"], ["ac5", 2000, 9999, "2000年〜"]];
const UNLOCK_ORDER = ["ac1", "pc88", "pc98", "fc", "sg", "msx", "ac2", "x68k", "pce", "md", "towns", "gb",   // 日本の発売順
  "ac3", "neogeo", "gg", "sfc", "mcd", "3do", "ss", "ps", "pcfx", "ac4", "n64", "gbc", "ngp", "dc", "ws",
  "ac5", "ps2", "gba", "gc", "xbox"];
const UNLOCK_AT = k => 5 * k * (k + 3) / 2;   // k番目（アーケードの次が1）の機種を開くのに要る図鑑の枚数：10, 25, 45, 70…
const MIX_MIN = 1;                            // 「開放した機種ぜんぶ」は何機種開放したら回せるか（ふだんはこれで回す）
delete S.unlocked;                            // 前の版（ポイントで開放）の名残
const order = () => [...UNLOCK_ORDER.filter(k => M.pools.some(p => p.key === k)),
  ...M.pools.map(p => p.key).filter(k => k !== "all" && !UNLOCK_ORDER.includes(k))];
const dexTotal = () => new Set(Object.values(S.own).flatMap(o => Object.keys(o))).size;   // 図鑑の合計（全機種・重複なし）
function openCount(total = dexTotal()) {
  const o = order(); let k = 1;
  while (k < o.length && total >= UNLOCK_AT(k)) k++;
  return k;
}
const unlockedKeys = () => order().slice(0, openCount());
const needOf = key => UNLOCK_AT(order().indexOf(key));   // その機種を開くのに要る図鑑の枚数
const isLocked = key => key === "all" ? openCount() < MIX_MIN : order().indexOf(key) >= openCount();
const ownKey = () => P.src || P.key;          // 図鑑の保存先（アーケードの時代はまとめて "arcade"）
// 図鑑を見るとき：「開放した機種ぜんぶ」なら全機種の図鑑を重ねたもの、ほかはその機種の図鑑
function ownView() {
  if (P.key !== "all") return ownOf(P.src || P.key);
  const v = {};
  Object.values(S.own).forEach(o => Object.entries(o).forEach(([id, n]) => { v[id] = Math.max(v[id] || 0, n); }));
  return v;
}
// まわして出たカードを入れる図鑑：「開放した機種ぜんぶ」なら、そのゲームが出た機種それぞれの図鑑へ
const ownTargets = c => P.key !== "all" ? [ownKey()] : C.plats(c).length ? C.plats(c) : ["all"];
const metaOf = key => M.pools.find(p => p.key === key);
// manifest のアーケードを時代ごとの機種に置きかえる（M.plats は本当の機種の一覧。クイズで使う）
function splitArcade() {
  M.plats = M.pools.filter(p => p.key !== "all");
  const i = M.pools.findIndex(p => p.key === "arcade");
  if (i < 0) return;
  const a = M.pools[i], ys = a.years || [1970, 2005];
  M.pools.forEach(p => { if (p.key !== "arcade" && p.group === a.group) p.group = "パソコン"; });   // アーケードは自分の段に
  M.pools.splice(i, 1);
  // はじまりの機種なので、いちばん上の段に
  M.pools.splice(M.pools[0].key === "all" ? 1 : 0, 0, ...ARCADE_ERAS.map(([key, from, to, label]) => ({...a, key, name: `アーケード ${label}`, src: "arcade",
    group: "アーケード", plat: a.name, from, to, years: [Math.max(from, ys[0]), Math.min(to, ys[1])]})));
}
if (!Array.isArray(S.seen)) S.seen = null;    // 選んだことのある機種（NEWの印を消す）。はじめて読みこんだときに作る
// ポイントを増やす（ためる方法はここを呼ぶ：例 addPoints(50, "ログインボーナス")）
function addPoints(n, why = "") {
  S.points = Math.max(0, S.points + n); save();
  renderPoints();
  if (n > 0) toast(`${why ? why + "　" : ""}+${fmt(n)}pt`);
}
function toast(text) {
  const t = $("#toast"); t.textContent = text;
  t.classList.remove("go"); void t.offsetWidth; t.classList.add("go");
}

// ---------- 効果音（ピコピコ） ----------
let ac;
function beep(freqs, dur = .07, type = "square") {
  if (S.mute) return;
  try {
    ac = ac || new (window.AudioContext || window.webkitAudioContext)();
    freqs.forEach((f, i) => {
      const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime + i * dur;
      o.type = type; o.frequency.value = f;
      g.gain.setValueAtTime(.05, t); g.gain.exponentialRampToValueAtTime(.001, t + dur * .95);
      o.connect(g).connect(ac.destination); o.start(t); o.stop(t + dur);
    });
  } catch {}
}
const SE = {
  N: () => beep([660], .06), R: () => beep([660, 880], .06), SR: () => beep([660, 880, 1100], .06),
  SSR: () => beep([523, 659, 784, 1047], .08), UR: () => beep([523, 659, 784, 1047, 1319], .09),
  LR: () => { beep([523, 659, 784, 1047, 784, 1047, 1319, 1568], .1); beep([262, 330, 392, 523, 392, 523, 659, 784], .1, "triangle"); },
  // ためのあいだに色が1段上がったとき（上がるほど高く）
  up: k => beep([988 * 2 ** (k / 4), 1319 * 2 ** (k / 4)], .055),
  pull: () => beep([220, 260, 300, 340, 380, 420], .05, "triangle"),
  // ためのあいだ、だんだん高くなる音
  charge: ms => beep(Array.from({length: Math.max(2, Math.round(ms / 70))}, (_, k) => 200 + k * 45), .07, "triangle"),
};
// ---------- 派手な演出（レアなカードをめくったとき） ----------
// SR以上：裏は青く光るだけ。ためのあいだに 青→紫→金→虹 と色が上がっていく（どこまで上がるかで本当のレア度）
// めくったら：SSR以上は粒が飛んでスタンプ、UR以上は画面がゆれてドン、LRは光の筋と紙吹雪
const UP_STEPS = ["SR", "SSR", "UR", "LR"];
const RAINBOW = ["#ff5d8f", "#ffc83d", "#4fc36f", "#3fa3ff", "#c46bff"];
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
const cssColor = r => getComputedStyle(document.documentElement).getPropertyValue(`--${r}`).trim() || "#fff";
let fxLayer = null, lastStamp = 0;
function fxRoot() {
  if (!fxLayer) { fxLayer = document.createElement("div"); fxLayer.className = "fx-layer"; document.body.appendChild(fxLayer); }
  return fxLayer;
}
function fxAdd(cls, vars, ms, text = "") {
  const el = document.createElement("i");
  el.className = cls; el.textContent = text;
  Object.entries(vars).forEach(([k, v]) => el.style.setProperty(k, v));
  fxRoot().appendChild(el);
  setTimeout(() => el.remove(), ms);
  return el;
}
// カードの真ん中から粒を飛ばす
function burst(x, y, n, colors, power) {
  for (let k = 0; k < n; k++) {
    const a = Math.random() * Math.PI * 2, d = power * (.35 + Math.random() * .75), ms = 700 + Math.random() * 600;
    fxAdd(`fx-p${Math.random() < .35 ? " star" : ""}`, {
      "--x0": `${x}px`, "--y0": `${y}px`, "--x1": `${x + Math.cos(a) * d}px`, "--y1": `${y + Math.sin(a) * d + 70}px`,
      "--c": colors[k % colors.length], "--s": `${5 + Math.random() * 8}px`, "--r": `${Math.random() * 720 - 360}deg`, "--d": `${ms}ms`,
    }, ms + 50);
  }
}
// 上から紙吹雪
function confetti(n) {
  for (let k = 0; k < n; k++) {
    const ms = 1600 + Math.random() * 1600, dl = Math.random() * 500;
    fxAdd("fx-c", {"--x": `${Math.random() * 100}vw`, "--dx": `${Math.random() * 160 - 80}px`, "--r": `${Math.random() * 1080 - 540}deg`,
      "--c": RAINBOW[k % RAINBOW.length], "--d": `${ms}ms`, "--dl": `${dl}ms`}, ms + dl + 50);
  }
}
// 光の筋（UR・LR）
function rays(x, y, color) {
  fxAdd("fx-rays", {"--x": `${x}px`, "--y": `${y}px`, "--c": color}, 1700);
}
// 「SSR!」などのスタンプ（続けて出るときは少しあける）
function stamp(x, y, r) {
  const now = performance.now();
  if (now - lastStamp < 380) return;
  lastStamp = now;
  fxAdd(`fx-stamp${r === "LR" ? " rainbow" : ""}`, {"--x": `${x}px`, "--y": `${y}px`, "--c": cssColor(r)}, 1300,
    {SSR: "SSR!", UR: "UR!!", LR: "LR!!!"}[r]);
}
function quake(big) {
  const t = $("#tab-gacha");
  t.classList.remove("quake", "quake-big"); void t.offsetWidth; t.classList.add(big ? "quake-big" : "quake");
  setTimeout(() => t.classList.remove("quake", "quake-big"), 700);
}
// ドン（低い音）
function boom(big) {
  if (S.mute) return;
  try {
    ac = ac || new (window.AudioContext || window.webkitAudioContext)();
    const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime;
    o.type = "sine"; o.frequency.setValueAtTime(big ? 150 : 120, t); o.frequency.exponentialRampToValueAtTime(38, t + .45);
    g.gain.setValueAtTime(big ? .4 : .28, t); g.gain.exponentialRampToValueAtTime(.001, t + .55);
    o.connect(g).connect(ac.destination); o.start(t); o.stop(t + .6);
  } catch {}
}
// めくって表が見えたときの演出。lite：たくさんめくるとき（粒を少なく、SSRのスタンプはなし）
function fxReveal(el, r, {lite = false} = {}) {
  if (rank(r) > rank("SR") || !el.isConnected) return;
  const b = el.getBoundingClientRect(), x = b.left + b.width / 2, y = b.top + b.height / 2;
  const n = {SR: 8, SSR: 24, UR: 40, LR: 64}[r], power = Math.max(110, b.width * ({SR: .8, SSR: 1.3, UR: 1.8, LR: 2.4}[r]));
  if (!calm) burst(x, y, lite ? Math.ceil(n / 3) : n, r === "LR" ? RAINBOW : [cssColor(r), "#fff", cssColor(r)], power);
  if (r === "SR") return;
  if (!lite || rank(r) <= rank("UR")) stamp(x, b.top + b.height * .32, r);
  if (rank(r) > rank("UR")) return;
  if (!calm) { quake(r === "LR"); rays(x, y, r === "LR" ? "#fff" : cssColor("UR")); }
  boom(r === "LR");
  if (navigator.vibrate && (!navigator.userActivation || navigator.userActivation.hasBeenActive)) navigator.vibrate(r === "LR" ? [70, 50, 70, 50, 220] : [60]);
  if (r === "LR" && !calm) {
    confetti(lite ? 40 : 90);
    const fl = $("#flash"); fl.style.background = "var(--rainbow)";
    fl.classList.remove("go"); void fl.offsetWidth; fl.classList.add("go");
  }
}
$("#mute").onclick = () => { S.mute = !S.mute; save(); $("#mute").textContent = S.mute ? "♪ OFF" : "♪ ON"; };
$("#mute").textContent = S.mute ? "♪ OFF" : "♪ ON";

// ---------- 読み込み ----------
async function getJSON(path) {
  const r = await fetch(`${path}?v=${M ? M.built : BUILD}`);
  if (!r.ok) throw new Error(`${path} が読めません（${r.status}）`);
  return r.json();
}
async function cached(key) {
  if (!cache.has(key)) cache.set(key, await getJSON(`data/pool/${key}.json`));
  return cache.get(key);
}
// レア度の区切り（build_gacha.py の cuts と同じ）
function cutsOf(n) {
  const out = []; let acc = 0;
  M.rates.slice(0, -1).forEach(r => { acc += r; out.push(Math.min(n, Math.max(Math.round(n * acc / 100), out.length ? out[out.length - 1] + 1 : 1))); });
  return out;
}
// その機種のカード（アーケードの時代は arcade.json を発売年でしぼる。人気順はそのまま）
async function cardsOf(meta) {
  if (!meta.src) return cached(meta.key);
  return (await cached(meta.src)).filter(c => (C.year(c) || 0) >= meta.from && (C.year(c) || 0) <= meta.to);
}
// 開放した機種ぜんぶ：開放した機種のカードをまぜて、全体の人気順（all.json）に並べ、レア度を決め直す
async function loadMix(meta) {
  const open = unlockedKeys();
  const metas = M.pools.filter(p => p.key !== "all" && open.includes(p.key)), keys = metas.map(p => p.key);
  const [order, ...lists] = await Promise.all([cached("all"), ...metas.map(cardsOf)]);
  const row = new Map();
  lists.forEach(l => l.forEach(c => { if (!row.has(C.id(c))) row.set(C.id(c), c); }));
  const cards = order.map(id => row.get(id)).filter(Boolean);
  return {...meta, n: cards.length, cut: cutsOf(cards.length), cards, mix: keys};
}
async function loadPool(key) {
  const meta = M.pools.find(p => p.key === key) || M.pools[0];
  if (meta.key === "all") return loadMix(meta);
  if (meta.src) { const cards = await cardsOf(meta); return {...meta, n: cards.length, cut: cutsOf(cards.length), cards}; }
  const cards = await cached(meta.key);
  if (cards.length === meta.n) return {...meta, cards};
  // ページを開いたままデータが更新されると、目次と中身の枚数がずれる。中身に合わせて区切りを直す
  const n = cards.length, cut = meta.cut.map(c => Math.min(n, Math.max(1, Math.round(c * n / meta.n))));
  return {...meta, n, cut, cards};
}

// ---------- 機種えらび ----------
// 年表ツリー：横はメーカー、縦は日本で出た年。開放の順番に線でつなぐ
const TREE_COLS = ["アーケード", "パソコン", "任天堂", "セガ", "NEC・SNKほか", "ソニー"];
const TREE = {   // [日本で出た年, ツリーに書く短い名前, スマホ用の略称]
  ac1: [1978, "AC 〜84", "AC84"], pc88: [1981, "PC-88", "PC88"], pc98: [1982, "PC-98", "PC98"], fc: [1983, "ファミコン", "FC"], sg: [1983, "SG-1000", "SG"],
  msx: [1983, "MSX", "MSX"], ac2: [1985, "AC 85〜", "AC85"], x68k: [1987, "X68000", "X68k"], pce: [1987, "PCエンジン", "PCE"], md: [1988, "メガドラ", "MD"],
  towns: [1989, "TOWNS", "TOWNS"], gb: [1989, "ゲームボーイ", "GB"], ac3: [1990, "AC 90〜", "AC90"], neogeo: [1990, "ネオジオ", "NEO"], gg: [1990, "ゲームギア", "GG"],
  sfc: [1990, "スーファミ", "SFC"], mcd: [1991, "メガCD", "MCD"], "3do": [1994, "3DO", "3DO"], ss: [1994, "サターン", "SS"], ps: [1994, "プレステ", "PS"],
  pcfx: [1994, "PC-FX", "PCFX"], ac4: [1995, "AC 95〜", "AC95"], n64: [1996, "64", "N64"], gbc: [1998, "GBカラー", "GBC"], ngp: [1998, "NGP", "NGP"],
  dc: [1998, "ドリキャス", "DC"], ws: [1999, "ワンダースワン", "WS"], ac5: [2000, "AC 2000〜", "AC00"], ps2: [2000, "PS2", "PS2"], gba: [2001, "GBA", "GBA"],
  gc: [2001, "ゲームキューブ", "GC"], xbox: [2002, "Xbox", "Xbox"],
};
function renderPicker() {
  const o = order(), k = openCount(), t = dexTotal(), fresh = isFresh();
  const nodes = o.map((key, idx) => {
    const m = metaOf(key);
    const tr = TREE[key] || [];
    return {key, idx, m, year: tr[0] || (m.years || [])[0] || 0, short: tr[1] || m.name, abbr: tr[2] || tr[1] || m.name};
  });
  const years = [...new Set(nodes.map(n => n.year))].sort((a, b) => a - b);
  const cols = [...TREE_COLS.filter(g => nodes.some(n => n.m.group === g)), ...new Set(nodes.map(n => n.m.group).filter(g => !TREE_COLS.includes(g)))];
  const cells = new Map();
  nodes.forEach(n => {
    const at = `${years.indexOf(n.year) + 2}/${cols.indexOf(n.m.group) + 2}`;
    if (!cells.has(at)) cells.set(at, []);
    cells.get(at).push(n);
  });
  const node = n => {
    const st = n.idx < k ? "open" : n.idx === k ? "next" : "locked";
    return `<button class="node ${st}${P && P.key === n.key ? " on" : ""}" data-key="${n.key}" data-i="${n.idx}" title="${esc(n.m.name)}">
      ${fresh.includes(n.key) ? `<i class="new-mark">NEW</i>` : ""}<b>${st === "open" ? "" : "🔒"}<span class="long">${esc(n.short)}</span><span class="abbr">${esc(n.abbr)}</span></b>
      <small>${st === "open" ? `${fmt(Object.keys(S.own[n.m.src || n.key] || {}).length)}枚` : st === "next" ? `あと${fmt(UNLOCK_AT(n.idx) - t)}枚` : `図鑑${fmt(UNLOCK_AT(n.idx))}枚`}</small></button>`;
  };
  $("#picker").innerHTML = `<button class="chip all${P && P.key === "all" ? " on" : ""}" data-key="all">開放した機種ぜんぶ<small>${k}機種まぜて回す</small></button>
    <div class="tree" style="--cols:${cols.length}"><svg class="tree-lines" aria-hidden="true"></svg>
      <div class="th"></div>${cols.map(g => `<div class="th"><span class="long">${esc(g)}</span><span class="abbr">${esc({"アーケード": "AC", "パソコン": "PC", "NEC・SNKほか": "NEC他"}[g] || g)}</span></div>`).join("")}
      ${years.map((y, r) => `<div class="ty" style="grid-row:${r + 2}">${y}</div>`).join("")}
      ${[...cells].map(([at, ns]) => `<div class="tc" style="grid-area:${at}">${ns.map(node).join("")}</div>`).join("")}
    </div>`;
  $$("#picker [data-key]").forEach(b => b.onclick = () => { closePicker(); selectPool(b.dataset.key); track(`pick/${b.dataset.key}`, `機種をえらんだ：${metaOf(b.dataset.key).name}`); });
  const all = M.pools.filter(p => p.key !== "all");
  $("#pool-count").textContent = `開放 ${all.filter(p => !isLocked(p.key)).length}/${all.length}`;
  $("#pool-new").hidden = !fresh.length;
  renderNext();
  requestAnimationFrame(drawTree);
}
// 開放の順番の線（開いたところは実線、まだのところは点線）。ウィンドウが見えているときだけ描ける
function drawTree() {
  const tree = $("#picker .tree"), svg = tree && tree.querySelector(".tree-lines");
  if (!svg || !tree.offsetParent) return;
  const box = tree.getBoundingClientRect(), k = openCount();
  const pts = $$("#picker .node").sort((a, b) => a.dataset.i - b.dataset.i).map(el => {
    const r = el.getBoundingClientRect();
    return [r.left - box.left + r.width / 2, r.top - box.top + r.height / 2];
  });
  svg.setAttribute("width", tree.scrollWidth); svg.setAttribute("height", tree.scrollHeight);
  svg.innerHTML = pts.slice(1).map(([x2, y2], n) => {
    const [x1, y1] = pts[n], st = n + 1 < k ? "open" : n + 1 === k ? "next" : "locked";
    const d = Math.abs(y1 - y2) < 4 ? `M${x1} ${y1}H${x2}` : `M${x1} ${y1}V${(y1 + y2) / 2}H${x2}V${y2}`;
    return `<path class="${st}" d="${d}"/>`;
  }).join("");
}
addEventListener("resize", () => requestAnimationFrame(drawTree));
// 開放したけど、まだ選んでいない機種（NEWの印）
const isFresh = () => S.seen ? unlockedKeys().filter(k => !S.seen.includes(k)) : [];
// つぎに開く機種と、あと何枚か（機種えらびのウィンドウと、ガチャ台の下）
function renderNext() {
  const o = order(), k = openCount(), t = dexTotal();
  const text = k >= o.length ? "ぜんぶの機種を開放した！"
    : `つぎの開放は <b>${esc(metaOf(o[k]).name)}</b>　図鑑あと<b>${fmt(UNLOCK_AT(k) - t)}</b>枚`;
  $("#pm-next").innerHTML = text;
  $("#m-next").innerHTML = `<span>${text}</span>` + (k >= o.length ? ""
    : `<span class="lock-bar"><i style="width:${Math.min(100, Math.max(0, (t - UNLOCK_AT(k - 1)) / (UNLOCK_AT(k) - UNLOCK_AT(k - 1)) * 100))}%"></i></span>`);
}
// 機種えらびのウィンドウ
const openPicker = () => {
  $("#pool-modal").classList.add("on");
  renderPicker();
  const next = $("#picker .node.next") || $("#picker .node.on");      // つぎに開く機種が見えるように
  if (next) next.scrollIntoView({block: "center"});
};
const closePicker = () => $("#pool-modal").classList.remove("on");
$("#pool-open").onclick = openPicker;
$("#pool-modal").addEventListener("click", e => {
  if (e.target.id === "pool-modal" || e.target.classList.contains("close")) closePicker();
});
document.addEventListener("keydown", e => { if (e.key === "Escape") { closePicker(); closeNew(); closeHelp(); } });
// 新しい機種が開いたときのウィンドウ
let newKey = null;
function openNew(keys) {
  const metas = keys.map(metaOf);
  newKey = metas[metas.length - 1].key;
  $("#nm-list").innerHTML = metas.map(p => `<div class="nm-item"><b>${esc(p.name)}</b>
    <small>${esc(p.group || "")}${p.years ? ` · ${p.years[0]}年〜` : ""}</small></div>`).join("");
  $("#nm-go").textContent = `${metaOf(newKey).name}で回してみる`;
  const o = order(), k = openCount();
  $("#nm-next").innerHTML = k >= o.length ? "これでぜんぶの機種を開放した！"
    : `つぎは <b>${esc(metaOf(o[k]).name)}</b>（図鑑あと${fmt(UNLOCK_AT(k) - dexTotal())}枚）`;
  $("#new-modal").classList.add("on");
}
const closeNew = () => $("#new-modal").classList.remove("on");
$("#nm-go").onclick = () => { closeNew(); track(`pick/${newKey}`, `機種をえらんだ：${metaOf(newKey).name}`); $("nav button[data-tab=gacha]").click(); selectPool(newKey); scrollTo({top: 0, behavior: "smooth"}); };
$("#new-modal").addEventListener("click", e => { if (e.target.id === "new-modal" || e.target.closest(".close, #nm-close")) closeNew(); });
// あそびかた
const openHelp = () => { $("#help-modal").classList.add("on"); if (!S.helped) { S.helped = true; save(); } };
const closeHelp = () => $("#help-modal").classList.remove("on");
$("#help-open").onclick = openHelp;
$("#help-modal").addEventListener("click", e => { if (e.target.id === "help-modal" || e.target.closest(".close, #help-close")) closeHelp(); });
// ---------- まわすボタン ----------
let busy = true;               // 読み込み中・演出中はまわせない
function renderPlans() {
  $("#plans").innerHTML = PLANS.map((p, k) => `<button class="pull plan p${p.n}" data-k="${k}">
    <span>${p.n === 1 ? "1回まわす" : `${p.n}連まわす`}</span><small></small></button>`).join("");
  $$("#plans .plan").forEach(b => b.onclick = () => pull(PLANS[+b.dataset.k]));
}
function renderPoints() {
  $$(".pt-now").forEach(el => el.textContent = fmt(S.points));
  $$("#plans .plan").forEach(b => {
    const p = PLANS[+b.dataset.k], short = p.cost - S.points;
    b.disabled = busy || short > 0;
    b.querySelector("small").textContent = !p.cost ? `無料 · +${FREE_PULL_REWARD}pt`
      : short > 0 ? `${fmt(p.cost)}pt · あと${fmt(short)}pt` : `${fmt(p.cost)}pt · ${p.sure}以上1枚確定`;
  });
}
function setBusy(on) { busy = on; renderPoints(); }
// まだ開放していない機種：まわすボタンのかわりに、あと何枚で開くかを出す
function renderLock() {
  const lock = !!P && isLocked(P.key);
  $("#plans").hidden = lock; $("#unlock").hidden = !lock;
  if (!lock) { $("#unlock").innerHTML = ""; return; }
  const t = dexTotal(), need = P.key === "all" ? UNLOCK_AT(MIX_MIN - 1) : needOf(P.key);
  const prev = P.key === "all" ? "" : M.pools.find(p => p.key === order()[order().indexOf(P.key) - 1]).name;
  $("#unlock").innerHTML = `<p class="lock-note">🔒 ${P.key === "all" ? `機種が${MIX_MIN}つ開放されると、開放した機種のカードをまぜて回せる`
      : `${esc(P.name)}は図鑑が${fmt(need)}枚になると開放（${esc(prev)}のつぎ）`}</p>
    <div class="lock-bar"><i style="width:${Math.min(100, t / need * 100)}%"></i></div>
    <p class="lock-note small">図鑑 いま${fmt(t)}枚 · あと${fmt(need - t)}枚</p>`;
}
// カードがふえて新しい機種が開いたら知らせる（before＝まわす前の開放数）
function announceUnlock(before) {
  const now = openCount();
  if (now <= before) return;
  const keys = order().slice(before, now);
  keys.forEach(k => track(`unlock/${k}`, `開放：${metaOf(k).name}`));
  setTimeout(() => { openNew(keys); SE.UR(); }, 1300);
  renderPicker();
  if (P.key === "all") $("#m-sub").textContent = `開放した機種がふえた！つぎに回すと${now}機種がまざる`;
}

async function selectPool(key, {keepHash = false} = {}) {
  setBusy(true);
  $$("#picker [data-key]").forEach(b => b.classList.toggle("on", b.dataset.key === key));
  $("#m-name").textContent = $("#pool-now").textContent = (M.pools.find(p => p.key === key) || M.pools[0]).name;
  $("#m-sub").textContent = "読み込み中…";
  try {
    P = await loadPool(key);
  } catch (err) {
    $("#m-sub").textContent = "データを読み込めませんでした。通信を確認して、もう一度選んでください。";
    console.warn(err); return;
  }
  S.pool = P.key;
  if (S.seen && !isLocked(P.key) && !S.seen.includes(P.key)) { S.seen.push(P.key); renderPicker(); }
  save();
  if (!keepHash) history.replaceState(null, "", P.key === "all" ? location.pathname + location.search : `#p=${P.key}`);
  $("#m-name").textContent = P.name;
  $("#m-sub").textContent = P.key === "all" ? `開放した${P.mix.length}機種の ${fmt(P.n)}本から出る`
    : isLocked(P.key) ? `${P.name}の人気上位 ${fmt(P.n)}本 · 図鑑${fmt(needOf(P.key))}枚で開放` : `${P.name}の人気上位 ${fmt(P.n)}本から出る`;
  $$(".d-name").forEach(el => el.textContent = P.name);
  setBusy(false);
  renderLock();
  stopOpening();
  last = []; $("#result").innerHTML = ""; $("#result-head").hidden = $("#share").hidden = $("#image").hidden = true;
  renderStats();
  const tab = $("nav button.on").dataset.tab;
  if (tab === "dex") renderDex();
  if (tab === "rates") renderRates();
  if (tab === "quiz") newQuiz();
}

// ---------- ガチャ ----------
let last = [];                // [カードの番号]
const randInt = n => {
  const a = new Uint32Array(1); crypto.getRandomValues(a);
  return Math.floor(a[0] / 2 ** 32 * n);
};
const preload = src => new Promise(res => { const im = new Image(); im.onload = im.onerror = res; im.src = src; });

async function pull(plan) {
  if (busy || !P || isLocked(P.key) || S.points < plan.cost) return;
  if (P.key === "all" && P.mix.length !== openCount()) await selectPool("all", {keepHash: true});   // 開放した機種がふえていたら、まぜ直す
  stopOpening();
  const opened = openCount();
  S.points -= plan.cost;
  if (plan.cost) toast(`-${fmt(plan.cost)}pt`);
  const n = plan.n, sure = plan.sure ? P.cut[rank(plan.sure)] : 0;   // 確定枠：人気順位がこの数より上のカードから
  const picks = Array.from({length: n}, (_, k) => sure && k === n - 1 ? randInt(sure) : randInt(P.n));
  const own = ownView();
  const isNew = picks.map((i, k) => !own[C.id(P.cards[i])] && picks.indexOf(i) === k);
  picks.forEach(i => { const c = P.cards[i], id = C.id(c); ownTargets(c).forEach(k => { const o = ownOf(k); o[id] = (o[id] || 0) + 1; }); });
  S.pulls[P.key] = (S.pulls[P.key] || 0) + n; S.maxRoll = Math.max(S.maxRoll || 0, n); save();
  last = picks;
  if (n === 1) track("pull/1", "1回まわした（ページごとに1回だけ数える）", {once: true});
  else track(`pull/${n}`, `${n}連をまわした`);
  picks.filter(i => rarOf(i) === "LR").forEach(() => track("rare/LR", "LRが出た"));
  const best = picks.map(rarOf).reduce((b, r) => rank(r) < rank(b) ? r : b);

  setBusy(true);
  $("#image").hidden = true;
  $("#machine").classList.add("shake");
  SE.pull();
  const fl = $("#flash");
  fl.style.background = best === "LR" ? "var(--rainbow)" : `var(--${best})`;
  if (rank(best) <= rank("SSR")) { fl.classList.remove("go"); void fl.offsetWidth; fl.classList.add("go"); }
  if (rank(best) <= rank("UR")) {
    const b = $("#banner"); b.textContent = best === "LR" ? "神引き！！" : "激アツ！";
    b.classList.remove("go"); void b.offsetWidth; b.classList.add("go");
  }
  // 絵を先に読んでおく（遅くても1.5秒で先へ）
  await Promise.all([new Promise(r => setTimeout(r, 600)),
    Promise.race([Promise.all(picks.map(i => preload(IMG(C.cover(P.cards[i]))))), new Promise(r => setTimeout(r, 1500))])]);

  $("#machine").classList.remove("shake");
  $("#result").classList.toggle("one", n === 1);
  $("#result").classList.toggle("many", n > 10);
  $("#result").innerHTML = picks.map((i, k) => cardHTML(i, {isNew: isNew[k]})).join("");
  $$("#result .card").forEach((el, k) => {
    el.style.animationDelay = Math.min(k * 45, 900) + "ms";
    if (rank(rarOf(picks[k])) <= rank("SR")) el.classList.add("hint");   // 裏が光る＝SR以上
  });
  const counts = RARS.map(r => [r, picks.filter(i => rarOf(i) === r).length]).filter(x => x[1]);
  $("#summary").innerHTML = counts.map(([r, c]) => `<span class="tag r-${r}">${r}×${c}</span>`).join("");
  $("#result-head").hidden = false;
  $("#open-all").hidden = n === 1;
  $("#share").hidden = false;
  // 出たカードが見えるように。カードの上と「1回まわす」（その下）が1画面に入るなら、両方見える位置へ
  const y = sel => $(sel).getBoundingClientRect();
  const top = y("#result-head").top + scrollY - 12, cardTop = y("#result").top + scrollY - 8;
  const bottom = y("#plans .p1").bottom + scrollY + 14;
  scrollTo({top: bottom - cardTop <= innerHeight ? Math.max(top, bottom - innerHeight) : top, behavior: "smooth"});
  setBusy(false);
  if (n === 1) setTimeout(() => flip($("#result .card")), 250);
  if (!plan.cost && FREE_PULL_REWARD) addPoints(FREE_PULL_REWARD, "1回まわした");
  renderStats();
  announceUnlock(opened);
  setTimeout(() => checkAch(), 1600);   // 実績（新しい機種の知らせのあとに）
}

function cardHTML(i, {isNew = false, open = false, unknown = false, count = 0} = {}) {
  const c = P.cards[i], r = rarOf(i);
  const meta = [C.plat(c), C.year(c) || ""].filter(Boolean).join(" · ");
  const info = unknown ? `<b class="ttl">？？？</b>` :
    `<b class="ttl">${esc(C.title(c))}</b>
     <div class="gen">${C.genres(c).map(g => `<span>${esc(g)}</span>`).join("")}</div>
     ${meta ? `<small class="meta">${esc(meta)}</small>` : ""}`;
  return `<div class="card r-${r}${open ? " open" : ""}${unknown ? " unknown" : ""}" data-i="${i}">
    <div class="inner"><div class="back"></div>
    <div class="front"><div class="art">${unknown ? '<div class="noimg q">？</div>' : `<img src="${IMG(C.cover(c))}" alt="" loading="lazy" decoding="async"
      onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'noimg',textContent:'画像なし'}))">`}
      <span class="rar">${r}</span>${isNew ? '<span class="new">NEW</span>' : ""}${count > 1 ? `<span class="cnt">×${count}</span>` : ""}</div>
      <div class="info">${info}</div></div></div></div>`;
}
// めくり方：レアなほど「ため」が長く、めくるのもゆっくり（重みを出す）。[ためる時間, めくる時間] ミリ秒
const FLIP = {N: [0, 420], R: [0, 480], SR: [180, 620], SSR: [420, 820], UR: [700, 1050], LR: [1100, 1400]};
function flip(el, {lite = false} = {}) {
  if (!el || !el.isConnected || el.classList.contains("open")) return false;
  if (el.classList.contains("charging")) return true;          // ため中のクリックは無視
  const r = rarOf(+el.dataset.i), [charge, dur] = FLIP[r];
  el.style.setProperty("--flip", dur + "ms");
  el.style.setProperty("--charge", charge + "ms");
  el.classList.toggle("heavy", charge > 0);
  el.style.animationDelay = "0s";                               // 配るときの時間差を、ためには使わない
  const turn = () => {
    if (!el.isConnected) return;
    el.classList.remove("up");
    el.classList.replace("charging", "open") || el.classList.add("open");
    setTimeout(() => { if (el.isConnected) { SE[r](); fxReveal(el, r, {lite}); } }, dur * .45);  // 表が見えたところで
  };
  if (charge) {
    el.classList.add("charging"); SE.charge(charge); setTimeout(turn, charge);
    // 色が 青→紫→金→虹 と、本当のレア度まで上がっていく
    const steps = UP_STEPS.slice(0, UP_STEPS.indexOf(r) + 1);
    steps.forEach((st, k) => setTimeout(() => {
      if (!el.isConnected || !el.classList.contains("charging")) return;
      el.querySelector(".back").style.setProperty("--rc", `var(--${st})`);   // 裏だけ色を変える（めくっている間もその色のまま）
      el.classList.toggle("lr-stage", st === "LR");
      el.classList.remove("up"); void el.offsetWidth; el.classList.add("up");
      if (k) SE.up(k);
    }, charge * k / steps.length));
  }
  else turn();
  return true;
}
const flipTime = el => FLIP[rarOf(+el.dataset.i)].reduce((a, b) => a + b);
$("#result").addEventListener("click", e => {
  const el = e.target.closest(".card"); if (!el) return;
  if (!flip(el)) showBig(+el.dataset.i);
});
// 全部めくる：ふつうのカードは続けてめくり、レアなカードはめくり終わるまで待ってから次へ
// めくっている途中でもう一度押すと「スキップ」（残りを一気に表にする）
let opening = null;           // 全部めくるの予定（タイマー）
function stopOpening() {
  if (opening) opening.forEach(clearTimeout);
  opening = null;
  $("#open-all").textContent = "全部めくる";
}
$("#open-all").onclick = () => {
  if (opening) {               // スキップ
    stopOpening();
    const rest = $$("#result .card:not(.open)");
    rest.forEach(el => { el.classList.remove("charging", "up"); el.style.setProperty("--flip", "300ms"); el.classList.add("open"); });
    if (rest.length) {
      const top = rest.reduce((a, el) => rank(rarOf(+el.dataset.i)) < rank(rarOf(+a.dataset.i)) ? el : a), r = rarOf(+top.dataset.i);
      SE[r](); setTimeout(() => fxReveal(top, r), 150);
    }
    return;
  }
  const cards = $$("#result .card:not(.open):not(.charging)");
  const step = cards.length > 10 ? 45 : 110;
  let t = 0;
  opening = cards.map(el => {
    const id = setTimeout(() => flip(el, {lite: cards.length > 10}), t);
    t += FLIP[rarOf(+el.dataset.i)][0] ? flipTime(el) + 150 : step;
    return id;
  });
  opening.push(setTimeout(stopOpening, t));
  if (cards.length) $("#open-all").textContent = "スキップ";
};

// ---------- 大きく見る ----------
// ゲームの紹介文（IGDBのデータから日本語で組み立てる）
function describe(c, i) {
  const y = C.year(c), g = C.genres(c).slice(0, 2).join("・"), devs = C.devs(c), pubs = C.pubs(c);
  const dev = devs.slice(0, 2).join("・");
  const pj = (pubs.filter(jaCo).length ? pubs.filter(jaCo) : pubs).filter(x => !devs.includes(x)).slice(0, 2).join("・");
  const plats = C.plat(c).replace(/\//g, "・"), many = /・|ほか/.test(plats);
  const pct = Math.max(1, Math.ceil((i + 1) / P.n * 100));
  return [
    y || dev ? `${y ? `${y}年に` : ""}${dev ? `${dev}が作った` : "出た"}${g || "ゲーム"}。` : g ? `ジャンルは${g}。` : "",
    pj ? `日本では${pj}が発売した。` : "",
    plats ? (many ? `${plats}で出ている。` : `${plats}で出た。`) : "",
    `IGDBの人気では、${P.name}の${fmt(P.n)}本のうち${fmt(i + 1)}位（上位${pct}%）。`,
  ].filter(Boolean).join("");
}
// ゲームの概要（日本語版ウィキペディアの最初の段落。カードを開いたときに、そのカードの分のファイルだけ読む）
const wikiFiles = new Map();
async function wikiOf(id) {
  if (!M.wiki) return null;
  const k = id % M.wiki;
  if (!wikiFiles.has(k)) wikiFiles.set(k, getJSON(`data/wiki/${k}.json`).catch(() => ({})));
  return (await wikiFiles.get(k))[id] || null;
}
function showBig(i) {
  const c = P.cards[i], r = rarOf(i), have = ownView()[C.id(c)] || 0;
  const q = encodeURIComponent(`${C.title(c)} ${P.key === "all" ? "ゲーム" : P.plat || P.name}`);
  $("#big").innerHTML = `<button class="close" aria-label="閉じる">×</button>
    ${cardHTML(i, {open: true})}
    <div><span class="tag r-${r}">${r}</span>
      <h3>${esc(C.title(c))}</h3>${C.en(c) ? `<p class="en">${esc(C.en(c))}</p>` : ""}
      <p class="desc">${esc(describe(c, i))}</p>
      <div class="wiki" data-id="${C.id(c)}" hidden></div>
      <dl><dt>発売</dt><dd>${C.year(c) || "不明"}年</dd>
        ${C.devs(c).length ? `<dt>開発</dt><dd>${esc(C.devs(c).join("・"))}</dd>` : ""}
        ${C.pubs(c).length ? `<dt>発売元</dt><dd>${esc(C.pubs(c).join("・"))}</dd>` : ""}
        ${C.genres(c).length ? `<dt>ジャンル</dt><dd>${esc(C.genres(c).join("・"))}</dd>` : ""}
        ${C.plat(c) ? `<dt>機種</dt><dd>${esc(C.plat(c))}</dd>` : ""}
        <dt>人気順位</dt><dd>${esc(P.name)}で ${fmt(i + 1)}位 / ${fmt(P.n)}本</dd>
        <dt>持っている数</dt><dd>${have}枚</dd></dl>
      <a href="https://www.google.com/search?q=${q}" target="_blank" rel="noopener">このゲームを調べる →</a></div>
    ${C.shots(c).length ? `<div class="shots"><p>ゲームの画面</p>${C.shots(c).map(id => `<a href="${IMG(id, "screenshot_big")}" target="_blank" rel="noopener">
      <img src="${IMG(id, "screenshot_med")}" alt="${esc(C.title(c))}の画面" loading="lazy"></a>`).join("")}</div>` : ""}`;
  $("#modal").classList.add("on");
  wikiOf(C.id(c)).then(w => {
    const el = $("#big .wiki");
    if (!w || !el || +el.dataset.id !== C.id(c)) return;      // もう別のカードを開いている
    el.innerHTML = `<b>ゲームの概要</b><p>${esc(w[1])}</p>
      <small>出典：<a href="https://ja.wikipedia.org/wiki/${encodeURIComponent(w[0].replace(/ /g, "_"))}" target="_blank" rel="noopener">ウィキペディア「${esc(w[0])}」</a>（CC BY-SA 4.0）</small>`;
    el.hidden = false;
  });
}
$("#modal").addEventListener("click", e => {
  if (e.target.id === "modal" || e.target.classList.contains("close")) $("#modal").classList.remove("on");
});
document.addEventListener("keydown", e => { if (e.key === "Escape") $("#modal").classList.remove("on"); });

// ---------- 共有 ----------
function siteURL() {
  if (!location.protocol.startsWith("http")) return "";
  return location.origin + location.pathname + (P.key === "all" ? "" : `#p=${P.key}`);
}
function shareText() {
  const counts = RARS.map(r => [r, last.filter(i => rarOf(i) === r).length]).filter(x => x[1]);
  const top = [...last].sort((a, b) => a - b)[0];
  return `【レトロゲームガチャ ${P.name}${last.length > 1 ? ` ${last.length}連` : ""}】\n` +
    counts.map(([r, n]) => `${r}×${n}`).join(" ") + "\n" +
    `いちばんレア：${rarOf(top)}『${C.title(P.cards[top])}』\n#レトロゲームガチャ`;
}
$("#share-x").onclick = () => {
  if (!last.length) return;
  track("share/x", "結果をXにポスト");
  const u = new URL("https://x.com/intent/post");
  u.searchParams.set("text", shareText());
  if (siteURL()) u.searchParams.set("url", siteURL());
  window.open(u, "_blank", "noopener");
};

// ---------- 結果を1枚の画像にする ----------
const loadImg = src => new Promise(res => {
  const im = new Image();
  im.crossOrigin = "anonymous";
  im.onload = () => res(im); im.onerror = () => res(null);
  im.src = src;
});
function wrap(ctx, text, maxW, lines) {          // 1文字ずつ折り返す（日本語は空白がないので）
  const out = []; let line = "";
  for (const ch of Array.from(text)) {
    if (ctx.measureText(line + ch).width > maxW && line) { out.push(line); line = ch; } else line += ch;
  }
  if (line) out.push(line);
  if (out.length > lines) { out.length = lines; out[lines - 1] = out[lines - 1].slice(0, -1) + "…"; }
  return out;
}
const COLORS = {N: "#8d93a8", R: "#4fc36f", SR: "#3fa3ff", SSR: "#c46bff", UR: "#ffc83d", LR: "#ff5d8f"};
let imageBlob = null;
async function makeImage() {
  if (!last.length) return;
  const total = last.length, pool = P;
  // 30連・100連は、レアな順に10枚だけ載せる（人気順位が上のほどレア）
  const picks = total > 10 ? [...last].sort((a, b) => a - b).slice(0, 10) : last.slice();
  const counts = RARS.map(r => [r, last.filter(i => rarOf(i) === r).length]).filter(x => x[1]);
  $("#image").hidden = false;
  $("#image-status").textContent = "画像を作っています…";
  $("#image-out").removeAttribute("src");
  const n = picks.length, COLS = Math.min(n, 5), ROWS = Math.ceil(n / COLS);
  const CW = n === 1 ? 300 : 200, CH = Math.round(CW * 374 / 264), TH = 64, GAP = 16, M = 36, HEAD = total > 1 ? 140 : 120, FOOT = 60;
  const W = Math.max(M * 2 + COLS * CW + (COLS - 1) * GAP, 640), H = HEAD + ROWS * (CH + TH) + (ROWS - 1) * GAP + FOOT;
  const X0 = (W - (COLS * CW + (COLS - 1) * GAP)) / 2;
  const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
  const ctx = cv.getContext("2d");
  const F = '"Noto Sans JP","Hiragino Sans","Yu Gothic UI",sans-serif', DOT = '"DotGothic16",' + F;
  await Promise.all(['400 20px "DotGothic16"', '700 20px "Noto Sans JP"', '900 20px "Noto Sans JP"'].map(f => document.fonts.load(f).catch(() => {})));
  const imgs = await Promise.all(picks.map(i => loadImg(IMG(C.cover(pool.cards[i])))));

  ctx.fillStyle = "#0e1222"; ctx.fillRect(0, 0, W, H);
  ctx.textBaseline = "alphabetic";
  ctx.font = `400 46px ${DOT}`;
  ctx.fillStyle = "#e0303a"; ctx.fillText("RETRO GACHA", M + 3, 70 + 3);
  ctx.fillStyle = "#ffe14d"; ctx.fillText("RETRO GACHA", M, 70);
  ctx.font = `700 22px ${F}`; ctx.fillStyle = "#97a2c0"; ctx.textAlign = "right";
  ctx.fillText(`${pool.name}${total > 1 ? ` ${total}連` : ""}`, W - M, 70);
  if (total > 1) {             // レア度ごとの枚数（30連・100連は「レアな10枚」と添える）
    ctx.font = `400 18px ${DOT}`; ctx.fillStyle = "#eef1f8";
    ctx.fillText(counts.map(([r, c]) => `${r}×${c}`).join("  ") + (total > 10 ? "　（レアな10枚）" : ""), W - M, 104);
  }
  ctx.textAlign = "left";

  picks.forEach((i, k) => {
    const c = pool.cards[i], r = rarOf(i), im = imgs[k];
    const x = X0 + (k % COLS) * (CW + GAP), y = HEAD + Math.floor(k / COLS) * (CH + TH + GAP);
    ctx.save(); ctx.beginPath(); ctx.roundRect(x, y, CW, CH, 10); ctx.clip();
    ctx.fillStyle = "#202a3e"; ctx.fillRect(x, y, CW, CH);
    if (im) {
      const s = Math.max(CW / im.width, CH / im.height), dw = im.width * s, dh = im.height * s;
      ctx.drawImage(im, x + (CW - dw) / 2, y + (CH - dh) / 2, dw, dh);
    }
    ctx.restore();
    // 枠（LRは虹色）
    let stroke = COLORS[r];
    if (r === "LR") {
      stroke = ctx.createLinearGradient(x, y, x + CW, y + CH);
      ["#ff5d8f", "#ffc83d", "#4fc36f", "#3fa3ff", "#c46bff"].forEach((col, j, a) => stroke.addColorStop(j / (a.length - 1), col));
    }
    ctx.lineWidth = 6; ctx.strokeStyle = stroke; ctx.beginPath(); ctx.roundRect(x + 3, y + 3, CW - 6, CH - 6, 8); ctx.stroke();
    // レア度
    ctx.font = `400 ${n === 1 ? 26 : 20}px ${DOT}`;
    const tw = ctx.measureText(r).width + 14, th = n === 1 ? 34 : 28;
    ctx.fillStyle = r === "LR" ? stroke : COLORS[r]; ctx.beginPath(); ctx.roundRect(x + 8, y + 8, tw, th, 6); ctx.fill();
    ctx.fillStyle = "#10142a"; ctx.fillText(r, x + 15, y + 8 + th - 8);
    // 名前
    ctx.font = `700 ${n === 1 ? 17 : 14}px ${F}`; ctx.fillStyle = "#eef1f8";
    const tl = wrap(ctx, C.title(c), CW - 6, 2);
    tl.forEach((l, j) => ctx.fillText(l, x + 3, y + CH + 20 + j * 18));
    const sub = [C.genres(c).join("・"), C.year(c) || ""].filter(Boolean).join(" · ");
    ctx.font = `400 ${n === 1 ? 14 : 12}px ${F}`; ctx.fillStyle = "#97a2c0";
    if (sub) ctx.fillText(wrap(ctx, sub, CW - 6, 1)[0], x + 3, y + CH + 20 + tl.length * 18 + 2);
  });
  ctx.font = `400 15px ${F}`; ctx.fillStyle = "#97a2c0";
  ctx.fillText("#レトロゲームガチャ", M, H - 24);
  ctx.textAlign = "right"; ctx.fillText("Game data: IGDB.com", W - M, H - 24); ctx.textAlign = "left";

  try {
    imageBlob = await new Promise(r => cv.toBlob(r, "image/png"));
    const url = URL.createObjectURL(imageBlob);
    $("#image-out").src = url; $("#download").href = url;
    const file = new File([imageBlob], "retro-gacha.png", {type: "image/png"});
    $("#share-image").hidden = !(navigator.canShare && navigator.canShare({files: [file]}));
    const miss = imgs.filter(x => !x).length;
    $("#image-status").textContent = miss ? `${miss}枚の画像が読み込めませんでした（通信を確認して作り直してください）` : "";
  } catch (err) {
    $("#image-status").textContent = "画像を作れませんでした：" + err.message;
  }
}
$("#make-image").onclick = () => { track("share/image", "結果の画像を作った"); makeImage(); };
$("#share-image").onclick = async () => {
  if (!imageBlob) return;
  try {
    await navigator.share({files: [new File([imageBlob], "retro-gacha.png", {type: "image/png"})], text: shareText() + (siteURL() ? "\n" + siteURL() : "")});
  } catch {}
};

// ---------- 数字・図鑑・排出率 ----------
function renderStats() {
  const own = ownView(), ids = new Set(P.cards.map(C.id));
  const have = Object.keys(own).filter(id => ids.has(+id));
  $("#st-pulls").textContent = fmt(S.pulls[P.key] || 0);
  $("#st-own").textContent = fmt(have.length);
  $("#st-total").textContent = fmt(P.n);
  $("#st-lr").textContent = P.cards.slice(0, P.cut[0]).filter(c => own[C.id(c)]).length;
  $("#st-lrall").textContent = P.cut[0];
  renderNext();
}
function renderDex() {
  const own = ownView();
  $("#dex-progress").innerHTML = RARS.map((r, k) => {
    const from = k ? P.cut[k - 1] : 0, to = k < P.cut.length ? P.cut[k] : P.n;
    const have = P.cards.slice(from, to).filter(c => own[C.id(c)]).length, all = to - from;
    return `<div class="prog r-${r}"><span class="rar">${r}</span>${fmt(have)} / ${fmt(all)}
      <div class="bar"><i style="width:${all ? have / all * 100 : 0}%"></i></div></div>`;
  }).join("");
  const want = $("#f-rar").value, showMissing = $("#f-missing").checked, upto = P.cut[1];  // LR・UR
  const list = [];
  P.cards.forEach((c, i) => {
    const r = rarOf(i), cnt = own[C.id(c)] || 0;
    if (want && r !== want) return;
    if (cnt || (showMissing && i < upto)) list.push([i, cnt]);
  });
  $("#dex").innerHTML = list.length
    ? list.map(([i, cnt]) => cardHTML(i, {open: true, unknown: !cnt, count: cnt})).join("")
    : `<p class="empty">まだカードがありません。ガチャを回してみよう。</p>`;
}
$("#dex").addEventListener("click", e => {
  const el = e.target.closest(".card:not(.unknown)"); if (el) showBig(+el.dataset.i);
});
$("#f-rar").onchange = $("#f-missing").onchange = renderDex;

function renderRates() {
  const pct = x => x ? (x * 100).toFixed(x < .01 ? 2 : 1) + "%" : "―";
  $("#rates").innerHTML = `<tr><th>レア度</th><th>人気順位</th><th>枚数</th><th>排出率</th></tr>` +
    RARS.map((r, k) => {
      const from = k ? P.cut[k - 1] : 0, to = k < P.cut.length ? P.cut[k] : P.n, n = to - from;
      return `<tr class="r-${r}"><td><span class="rar">${r}</span></td><td class="num">${fmt(from + 1)}〜${fmt(to)}位</td>
        <td class="num">${fmt(n)}本</td><td class="num">${pct(n / P.n)}</td></tr>`;
    }).join("");
  // まわし方ごとの、最後の1枚（確定枠）の出かた
  const sures = PLANS.filter(p => p.sure);
  $("#plan-rates").innerHTML = `<tr><th>レア度</th>${sures.map(p =>
      `<th>${p.n}連の${p.n}枚目<br>（${fmt(p.cost)}pt・${p.sure}以上）</th>`).join("")}</tr>` +
    RARS.map((r, k) => {
      const from = k ? P.cut[k - 1] : 0, to = k < P.cut.length ? P.cut[k] : P.n, n = to - from;
      return `<tr class="r-${r}"><td><span class="rar">${r}</span></td>${sures.map(p => {
        const lim = P.cut[rank(p.sure)];
        return `<td class="num">${pct(from < lim ? Math.min(n, lim - from) / lim : 0)}</td>`;
      }).join("")}</tr>`;
    }).join("");
}

// ---------- クイズ（自分の図鑑にあるゲームから出す） ----------
// 種類：パッケージ（モザイク）→タイトル／画面写真→タイトル／作った会社／出た機種／先に出たのはどっち。正解で QUIZ_REWARD ポイント
let Q = null;                  // いまの問題 {pool, i, kind, q, answer, choices:[{v,label,img}], art, mosaic, info, done, im}
const shuffle = a => { for (let k = a.length - 1; k > 0; k--) { const j = randInt(k + 1); [a[k], a[j]] = [a[j], a[k]]; } return a; };
const ownedIdx = () => { const own = ownView(); return P.cards.flatMap((c, i) => own[C.id(c)] ? [i] : []); };
const poolName = key => ((M.plats || M.pools).find(p => p.key === key) || {}).name || key;
const jaCo = s => /[^\x00-\x7f]/.test(s) || ["SNK", "SCE", "NEC", "BPS", "KID"].includes(s);   // 日本語にした会社（日本の会社）
const textChoices = (ans, wrong) => shuffle([ans, ...wrong]).map(v => ({v, label: v}));
// はずれの題名は、人気が近いゲームから（当てずっぽうで当たりにくく）
function nearTitles(i) {
  const seen = new Set([C.title(P.cards[i])]), out = [], span = Math.max(30, Math.round(P.n * .1));
  for (let t = 0; out.length < 3 && t < 300; t++) {
    const j = Math.min(P.n - 1, Math.max(0, i + randInt(span * 2 + 1) - span)), w = C.title(P.cards[j]);
    if (!seen.has(w)) { seen.add(w); out.push(w); }
  }
  return out.length === 3 ? out : null;
}
function makeQuestion(i) {
  const c = P.cards[i], t = C.title(c), y = C.year(c);
  for (const kind of shuffle(["title", "shot", "company", "plat", "older"])) {
    if (kind === "title" || (kind === "shot" && C.shots(c).length)) {
      const wrong = nearTitles(i);
      if (!wrong) continue;
      if (kind === "title") return {kind, q: "このパッケージのゲームは？", answer: t, choices: textChoices(t, wrong), art: IMG(C.cover(c)), mosaic: true};
      const shots = C.shots(c);
      return {kind, q: "この画面のゲームは？", answer: t, choices: textChoices(t, wrong), art: IMG(shots[randInt(shots.length)], "screenshot_med")};
    }
    if (kind === "company") {
      // 開発した会社を聞く（なければ日本の発売元）。はずれは同じ機種の、近い年に出たゲームの開発元から
      const devs = C.devs(c), pubs = C.pubs(c), from = devs.length ? devs : pubs.filter(jaCo);
      if (!from.length) continue;
      const ans = from.find(jaCo) || from[0], seen = new Set([...devs, ...pubs]), wrong = [];
      for (let k = 0; wrong.length < 3 && k < 400; k++) {
        const o = P.cards[randInt(P.n)], od = C.devs(o);
        if (!od.length || (y && C.year(o) && Math.abs(C.year(o) - y) > 4)) continue;
        const w = od.find(jaCo) || od[0];
        if (!seen.has(w)) { seen.add(w); wrong.push(w); }
      }
      if (wrong.length < 3) continue;
      const pj = pubs.filter(jaCo).length ? pubs.filter(jaCo) : pubs;
      return {kind, q: `『${t}』を${devs.length ? "作った（開発した）" : "発売した"}会社は？`, answer: ans, choices: textChoices(ans, wrong),
              art: IMG(C.cover(c)), mosaic: true,                    // パッケージの会社ロゴで答えがわからないように
              info: [devs.length && `開発：${devs.join("・")}`, pj.length && `発売：${pj.join("・")}`].filter(Boolean).join(" / ")};
    }
    if (kind === "plat") {
      // 「レトロ全機種」なら出た機種、機種ごとのガチャなら「その機種のほかに」出た機種。はずれは同じ時代にあった機種
      const mine = C.plats(c), here = P.key === "all" ? null : P.src || P.key, cand = mine.filter(k => k !== here);
      if (!cand.length) continue;
      const ans = poolName(cand[randInt(cand.length)]);
      const era = p => !y || !p.years ? 99 : y < p.years[0] ? p.years[0] - y : Math.max(0, y - p.years[1]);
      const wrong = shuffle(M.plats.filter(p => !mine.includes(p.key))).sort((a, b) => era(a) - era(b)).slice(0, 3).map(p => p.name);
      if (wrong.length < 3) continue;
      return {kind, q: here ? `『${t}』は、${P.plat || P.name}のほかにどの機種で出た？` : `『${t}』が出た機種は？`, answer: ans,
              choices: textChoices(ans, wrong), art: IMG(C.cover(c)), mosaic: true, info: `出た機種：${mine.map(poolName).join("・")}`};
    }
    if (kind === "older" && y) {
      // もう1本は、図鑑にあるゲーム（なければ同じ機種のゲーム）から、発売年が1〜5年ちがうもの
      const ok = j => { const o = P.cards[j], oy = C.year(o); return j !== i && oy && oy !== y && Math.abs(oy - y) <= 5 && C.title(o) !== t; };
      let j = shuffle(ownedIdx()).find(ok);
      for (let k = 0; j === undefined && k < 300; k++) { const x = randInt(P.n); if (ok(x)) j = x; }
      if (j === undefined) continue;
      const first = y < C.year(P.cards[j]) ? i : j;
      return {kind, q: "先に出たのはどっち？", answer: String(first),
              choices: shuffle([i, j]).map(k => ({v: String(k), label: C.title(P.cards[k]), img: IMG(C.cover(P.cards[k])), year: C.year(P.cards[k])}))};
    }
  }
  return null;
}
// パッケージを描く（mosaic のときは粗いドットにして、題名の文字を読めなくする）
function drawArt(cv, im, mosaic) {
  const ctx = cv.getContext("2d");
  ctx.fillStyle = "#202a3e"; ctx.fillRect(0, 0, cv.width, cv.height);
  if (!im) return;
  const s = Math.max(cv.width / im.width, cv.height / im.height), dw = im.width * s, dh = im.height * s;
  const dx = (cv.width - dw) / 2, dy = (cv.height - dh) / 2;
  if (!mosaic) { ctx.imageSmoothingEnabled = true; ctx.drawImage(im, dx, dy, dw, dh); return; }
  const k = 16, t = document.createElement("canvas");       // k = 1マスの大きさ（大きいほど難しい）
  t.width = Math.ceil(cv.width / k); t.height = Math.ceil(cv.height / k);
  t.getContext("2d").drawImage(im, dx / k, dy / k, dw / k, dh / k);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(t, 0, 0, t.width, t.height, 0, 0, t.width * k, t.height * k);
}
function renderQuizScore() {
  const q = S.quiz || {asked: 0, correct: 0};
  $("#q-score").textContent = `${fmt(q.correct)} / ${fmt(q.asked)}`;
  $("#q-reward").textContent = QUIZ_REWARD;
}
async function newQuiz(tries = 0) {
  if (!P) return;
  renderQuizScore();
  const owned = ownedIdx();
  if (!owned.length) {
    Q = null;
    $("#quiz").innerHTML = `<p class="empty">${esc(P.name)}の図鑑にまだカードがありません。ガチャを回してから挑戦しよう。</p>`;
    return;
  }
  let q = null, i = -1;
  for (let t = 0; !q && t < 20; t++) {
    i = owned[randInt(owned.length)];
    if (Q && owned.length > 1 && i === Q.i) continue;             // 同じゲームが続かないように
    q = makeQuestion(i);
  }
  if (!q || tries > 5) { $("#quiz").innerHTML = `<p class="empty">問題を作れませんでした。カードを増やすか、通信を確かめてからもう一度。</p>`; return; }
  const me = Q = {...q, i, pool: P.key, done: false, im: null};
  const cls = q.kind === "older" ? " vs" : q.kind === "shot" ? " wide" : "";
  $("#quiz").innerHTML = `<div class="q-card r-${rarOf(i)}${cls}">
    ${q.art ? `<div class="q-art">${q.kind === "shot" ? `<img alt="ゲームの画面">` : `<canvas width="264" height="374"></canvas>`}</div>` : ""}
    <div class="q-body"><p class="q-q">Q. ${esc(q.q)}</p>
      <div class="q-choices">${q.choices.map(ch => `<button class="q-ch" data-v="${esc(ch.v)}">${ch.img ? `<img src="${ch.img}" alt="">` : ""}<span>${esc(ch.label)}</span></button>`).join("")}</div>
      <p class="q-result" hidden></p>
      <button id="q-next" hidden>次の問題 ▶</button></div></div>`;
  if (!q.art) return;
  me.im = await loadImg(q.art);
  if (Q !== me) return;                                           // もう次の問題になっている
  if (!me.im && (q.kind === "title" || q.kind === "shot")) return newQuiz(tries + 1);   // 絵が読めないと問題にならない
  if (q.kind === "shot") $("#quiz .q-art img").src = q.art;
  else drawArt($("#quiz canvas"), me.im, q.mosaic && !me.done);
}
function answerQuiz(btn) {
  if (!Q || Q.done) return;
  Q.done = true;
  const ok = btn.dataset.v === Q.answer, c = P.cards[Q.i];
  S.quiz = S.quiz || {asked: 0, correct: 0};
  S.quiz.asked++; if (ok) S.quiz.correct++;
  track("quiz/play", "クイズに答えた（ページごとに1回だけ数える）", {once: true});
  S.qrun = ok ? (S.qrun || 0) + 1 : 0; S.qbest = Math.max(S.qbest || 0, S.qrun);   // 続けて正解した数
  save();
  $$("#quiz .q-ch").forEach((b, k) => {
    b.disabled = true;
    if (b.dataset.v === Q.answer) b.classList.add("ok");
    const y = Q.choices[k].year;
    if (y) b.insertAdjacentHTML("beforeend", `<small>${y}年</small>`);   // 先に出たのはどっち：答えたら年を見せる
  });
  if (!ok) btn.classList.add("ng");
  const label = Q.choices.find(ch => ch.v === Q.answer).label;
  const info = [C.plat(c), C.year(c) ? `${C.year(c)}年` : "", C.genres(c).join("・")].filter(Boolean).join(" · ");
  const res = $("#quiz .q-result");
  res.innerHTML = (ok ? `<b class="ok">正解！</b> +${QUIZ_REWARD}pt` : `<b class="ng">ざんねん…</b> 正解は「${esc(label)}」`) +
    (Q.kind === "older" ? "" : `<br><span class="q-game">${esc(C.title(c))}</span><small>${esc(info)}</small>${Q.info ? `<small>${esc(Q.info)}</small>` : ""}`);
  res.hidden = false;
  $("#q-next").hidden = false;
  if (ok) { addPoints(QUIZ_REWARD, "クイズ正解"); SE.SSR(); } else beep([330, 220], .14);
  if (Q.im && Q.kind !== "shot") drawArt($("#quiz canvas"), Q.im, false);   // 答えたら絵をはっきり見せる
  renderQuizScore();
  if (ok) setTimeout(() => checkAch(), 900);
}
$("#quiz").addEventListener("click", e => {
  const b = e.target.closest(".q-ch");
  if (b) return answerQuiz(b);
  if (e.target.closest("#q-next")) newQuiz();
});

// ---------- 実績と称号 ----------
// 実績を達成すると称号とポイントがもらえる。称号は「実績」タブで1つえらんで、名前の横に出せる
// v: 達成度をはかる関数（st＝achStats() の結果）。goal に届いたら達成。pct: true なら割合（0〜1）で見せる
const MAKERS = [   // [id, 会社（IGDBの開発・発売元を日本語にした名前）, 称号, 本数, 2段目の本数]
  ["namco", ["ナムコ", "バンダイナムコ"], "ナムコ", 30, 300], ["capcom", ["カプコン"], "カプコン", 30, 200], ["konami", ["コナミ"], "コナミ", 30, 500],
  ["sega", ["セガ"], "セガ", 30, 500], ["nintendo", ["任天堂"], "任天堂", 30, 300], ["hudson", ["ハドソン"], "ハドソン", 20, 200],
  ["taito", ["タイトー"], "タイトー", 20, 200], ["snk", ["SNK"], "SNK", 20, 120], ["koei", ["コーエー", "コーエーテクモ"], "コーエー", 15, 120],
  ["square", ["スクウェア", "スクウェア・エニックス"], "スクウェア", 15, 100], ["enix", ["エニックス", "スクウェア・エニックス"], "エニックス", 15, 100],
];
const GENRES = [   // [id, ジャンル名（manifest の genres）, 称号, 本数, 2段目の本数]
  ["shoot", "シューティング", "シューター", 30, 500], ["fight", "格闘", "格闘家", 30, 300], ["rpg", "RPG", "勇者", 30, 500],
  ["puzzle", "パズル", "パズル名人", 30, 400], ["sports", "スポーツ", "アスリート", 30, 500], ["adv", "アドベンチャー", "名探偵", 20, 500],
  ["race", "レーシング", "走り屋", 20, 250], ["music", "音楽・リズム", "リズム職人", 15, 100], ["strat", "ストラテジー", "軍師", 20, 300],
];
// goal: 0 は「ぜんぶの機種」の数（開放なら32、図鑑なら28）
const ACH = [
  {g: "図鑑", id: "c10", t: "はじめの一歩", d: "図鑑のカードを10枚", goal: 10, v: st => st.total, pt: 20},
  {g: "図鑑", id: "c100", t: "コレクター", d: "図鑑のカードを100枚", goal: 100, v: st => st.total, pt: 50},
  {g: "図鑑", id: "c500", t: "目利き", d: "図鑑のカードを500枚", goal: 500, v: st => st.total, pt: 100},
  {g: "図鑑", id: "c1000", t: "レトロマニア", d: "図鑑のカードを1,000枚", goal: 1000, v: st => st.total, pt: 200},
  {g: "図鑑", id: "c3000", t: "生き字引", d: "図鑑のカードを3,000枚", goal: 3000, v: st => st.total, pt: 500},
  {g: "図鑑", id: "c5000", t: "歩く図鑑", d: "図鑑のカードを5,000枚", goal: 5000, v: st => st.total, pt: 800},
  {g: "図鑑", id: "c10000", t: "レトロの賢者", d: "図鑑のカードを10,000枚", goal: 10000, v: st => st.total, pt: 2000},
  {g: "図鑑", id: "dexc", t: "図鑑マスター", d: "どれか1つの機種の図鑑をぜんぶうめる", goal: 1, pct: true, v: st => st.dexBest, pt: 300},
  {g: "図鑑", id: "dex5", t: "図鑑の達人", d: "5つの機種の図鑑をぜんぶうめる", goal: 5, v: st => st.dexN, pt: 1000},
  {g: "図鑑", id: "dexall", t: "レトロの神", d: "ぜんぶの機種の図鑑をうめる", goal: 0, all: "plats", v: st => st.dexN, pt: 5000},
  {g: "開放", id: "u5", t: "旅人", d: "機種を5つ開放", goal: 5, v: st => st.open, pt: 50},
  {g: "開放", id: "u15", t: "時代の渡り鳥", d: "機種を15開放", goal: 15, v: st => st.open, pt: 100},
  {g: "開放", id: "uall", t: "レトロ全制覇", d: "ぜんぶの機種を開放", goal: 0, v: st => st.open, pt: 300},
  {g: "レア", id: "lr1", t: "神引き", d: "LRのカードを1枚", goal: 1, v: st => st.lr, pt: 50},
  {g: "レア", id: "lr10", t: "伝説の手", d: "LRのカードを10枚", goal: 10, v: st => st.lr, pt: 200},
  {g: "レア", id: "lr50", t: "LRの申し子", d: "LRのカードを50枚", goal: 50, v: st => st.lr, pt: 800},
  {g: "レア", id: "ur30", t: "目が高い", d: "UR以上のカードを30枚", goal: 30, v: st => st.ur, pt: 100},
  {g: "レア", id: "ur300", t: "鑑定士", d: "UR以上のカードを300枚", goal: 300, v: st => st.ur, pt: 800},
  {g: "レア", id: "lrc", t: "LRコンプ", d: "どれか1つの機種のLRをぜんぶ", goal: 1, pct: true, v: st => st.lrBest, pt: 200},
  {g: "レア", id: "lrall", t: "伝説の収集家", d: "ぜんぶの機種のLRをぜんぶ", goal: 0, all: "plats", v: st => st.lrN, pt: 3000},
  ...MAKERS.flatMap(([id, , t, n, n2]) => [
    {g: "メーカー", id: "m_" + id, t: t + "通", d: `${t}のゲームを${n}本`, goal: n, v: st => st.maker[id] || 0, pt: 50},
    {g: "メーカー", id: "m2_" + id, t: t + "マスター", d: `${t}のゲームを${fmt(n2)}本`, goal: n2, v: st => st.maker[id] || 0, pt: 500}]),
  {g: "年代", id: "y70", t: "インベーダー世代", d: "1970年代のゲームを10本", goal: 10, v: st => st.decade[1970] || 0, pt: 50},
  {g: "年代", id: "y83", t: "1983年組", d: "1983年のゲームを20本（ファミコンが出た年）", goal: 20, v: st => st.year[1983] || 0, pt: 50},
  {g: "年代", id: "y80", t: "80年代マスター", d: "1980年代のゲームを100本", goal: 100, v: st => st.decade[1980] || 0, pt: 100},
  {g: "年代", id: "y90", t: "90年代マスター", d: "1990年代のゲームを100本", goal: 100, v: st => st.decade[1990] || 0, pt: 100},
  {g: "年代", id: "y00", t: "ゼロ年代の住人", d: "2000年代のゲームを50本", goal: 50, v: st => st.decade[2000] || 0, pt: 100},
  {g: "年代", id: "y70b", t: "ゲームセンターの起源", d: "1970年代のゲームを100本", goal: 100, v: st => st.decade[1970] || 0, pt: 800},
  {g: "年代", id: "y80b", t: "80年代の生き証人", d: "1980年代のゲームを1,500本", goal: 1500, v: st => st.decade[1980] || 0, pt: 800},
  {g: "年代", id: "y90b", t: "90年代の生き証人", d: "1990年代のゲームを4,000本", goal: 4000, v: st => st.decade[1990] || 0, pt: 1000},
  {g: "年代", id: "y00b", t: "ゼロ年代の生き証人", d: "2000年代のゲームを2,500本", goal: 2500, v: st => st.decade[2000] || 0, pt: 800},
  ...GENRES.flatMap(([id, name, t, n, n2]) => [
    {g: "ジャンル", id: "g_" + id, t, d: `${name}のゲームを${n}本`, goal: n, v: st => st.genre[name] || 0, pt: 50},
    {g: "ジャンル", id: "g2_" + id, t: "伝説の" + t, d: `${name}のゲームを${fmt(n2)}本`, goal: n2, v: st => st.genre[name] || 0, pt: 500}]),
  {g: "クイズ", id: "q10", t: "物知り", d: "クイズに10問正解", goal: 10, v: st => st.quiz, pt: 30},
  {g: "クイズ", id: "q100", t: "ゲーム博士", d: "クイズに100問正解", goal: 100, v: st => st.quiz, pt: 150},
  {g: "クイズ", id: "q500", t: "クイズの神", d: "クイズに500問正解", goal: 500, v: st => st.quiz, pt: 500},
  {g: "クイズ", id: "qs10", t: "クイズ王", d: "クイズに10問つづけて正解", goal: 10, v: st => st.qbest, pt: 100},
  {g: "クイズ", id: "qs30", t: "無敵の回答者", d: "クイズに30問つづけて正解", goal: 30, v: st => st.qbest, pt: 500},
  {g: "まわす", id: "p100", t: "ガチャ好き", d: "ガチャを100回まわす（10連は10回）", goal: 100, v: st => st.pulls, pt: 30},
  {g: "まわす", id: "p1000", t: "ガチャの鬼", d: "ガチャを1,000回まわす", goal: 1000, v: st => st.pulls, pt: 150},
  {g: "まわす", id: "p10000", t: "ガチャ仙人", d: "ガチャを10,000回まわす", goal: 10000, v: st => st.pulls, pt: 800},
  {g: "まわす", id: "big", t: "大人買い", d: "100連を回す", goal: 100, v: st => st.maxRoll, pt: 50},
];
if (!S.ach || typeof S.ach !== "object") S.ach = {};   // 達成した実績 {id: 達成した日時}
// 実績を調べるための数字。図鑑にあるカードの中身は、機種ごとのファイルから読む（読んだものはとっておく）
async function achStats() {
  const plats = M.plats || [];
  const base = new Set([...Object.keys(S.own).filter(k => Object.keys(S.own[k]).length),
    ...unlockedKeys().map(k => metaOf(k).src || k)].filter(k => plats.some(p => p.key === k)));
  const owned = new Set(Object.values(S.own).flatMap(o => Object.keys(o)).map(Number));
  const info = new Map(), per = [];
  for (const key of base) {
    const meta = plats.find(p => p.key === key);
    let rows; try { rows = await cached(key); } catch { continue; }
    let have = 0, lrHave = 0;
    rows.forEach((c, i) => {
      const id = C.id(c);
      if (!owned.has(id)) return;
      have++;
      const r = i < meta.cut[0] ? 0 : i < meta.cut[1] ? 1 : 2;      // 0＝LR、1＝UR（その機種の中で）
      if (r === 0) lrHave++;
      const cur = info.get(id);
      if (!cur) info.set(id, {c, r}); else cur.r = Math.min(cur.r, r);
    });
    per.push({have, n: rows.length, lrHave, lrN: Math.min(meta.cut[0], rows.length)});
  }
  const st = {total: dexTotal(), open: openCount(), lr: 0, ur: 0, maker: {}, decade: {}, year: {}, genre: {},
    dexBest: per.length ? Math.max(...per.map(p => p.have / p.n)) : 0,
    lrBest: per.length ? Math.max(...per.map(p => p.lrN ? p.lrHave / p.lrN : 0)) : 0,
    dexN: per.filter(p => p.have >= p.n).length, lrN: per.filter(p => p.lrHave >= p.lrN).length,
    quiz: (S.quiz || {}).correct || 0, qbest: S.qbest || 0, maxRoll: S.maxRoll || 0,
    pulls: Object.values(S.pulls || {}).reduce((a, b) => a + b, 0)};
  info.forEach(({c, r}) => {
    if (r === 0) st.lr++;
    if (r <= 1) st.ur++;
    const y = C.year(c);
    if (y) { const d = Math.floor(y / 10) * 10; st.decade[d] = (st.decade[d] || 0) + 1; st.year[y] = (st.year[y] || 0) + 1; }
    const co = new Set([...C.devs(c), ...C.pubs(c)]);
    MAKERS.forEach(([id, names]) => { if (names.some(x => co.has(x))) st.maker[id] = (st.maker[id] || 0) + 1; });
    C.genres(c).forEach(g => { st.genre[g] = (st.genre[g] || 0) + 1; });
  });
  return st;
}
const goalOf = a => a.goal || (a.all === "plats" ? (M.plats || []).length : order().length);
// 新しく達成した実績をさがして、ポイントをわたし、知らせる。first: ページを開いたとき（たくさんあれば1つにまとめて知らせる）
let achBusy = false;
async function checkAch({first = false} = {}) {
  if (achBusy || !M) return;
  achBusy = true;
  try {
    const st = await achStats();
    const got = ACH.filter(a => !S.ach[a.id] && a.v(st) >= goalOf(a));
    if (!got.length) return;
    got.forEach(a => { S.ach[a.id] = Date.now(); });
    if (!S.title) S.title = got.reduce((x, y) => y.pt >= x.pt ? y : x).id;   // 称号がまだなら、いちばんすごいのをつける
    save();
    const pt = got.reduce((n, a) => n + a.pt, 0);
    addPoints(pt, "実績");
    renderTitle();
    if (first && got.length > 2) achPop(`🏆 これまでの記録で実績を${got.length}こ達成！`, `称号が${got.length}こふえた · +${fmt(pt)}pt`);
    else got.forEach(a => achPop(`🏆 実績「${a.t}」を達成！`, `${a.d} · +${fmt(a.pt)}pt`));
    if (first && got.length > 2) track("ach/bulk", "これまでの記録で実績をまとめて達成");
    else got.forEach(a => track(`ach/${a.id}`, `実績：${a.t}`));
    if ($("nav button.on").dataset.tab === "ach") renderAch();
  } finally { achBusy = false; }
}
// 実績の知らせ（上から出る。いくつか続くときは順番に）
const achQueue = [];
function achPop(title, sub) {
  achQueue.push([title, sub]);
  if (achQueue.length === 1) nextPop();
}
function nextPop() {
  if (!achQueue.length) return;
  const [title, sub] = achQueue[0], el = $("#ach-pop");
  el.innerHTML = `<b>${esc(title)}</b><small>${esc(sub)}</small>`;
  el.classList.remove("go"); void el.offsetWidth; el.classList.add("go");
  SE.SSR();
  setTimeout(() => { achQueue.shift(); nextPop(); }, 2600);
}
// 名前の横の称号
function renderTitle() {
  const a = ACH.find(x => x.id === S.title && S.ach[x.id]);
  $("#my-title").hidden = !a;
  if (a) $("#my-title").textContent = `【${a.t}】`;
}
// 実績タブ
async function renderAch() {
  const st = await achStats();
  const done = ACH.filter(a => S.ach[a.id]).length;
  const groups = [...new Set(ACH.map(a => a.g))];
  const cur = ACH.find(a => a.id === S.title && S.ach[a.id]);
  $("#ach").innerHTML = `<div class="ach-head"><span>達成 <b>${done}</b> / ${ACH.length}</span>
      <span>いまの称号 <b>${cur ? `【${esc(cur.t)}】` : "なし"}</b></span></div>
    <p class="note">達成した実績の「称号にする」を押すと、その称号が名前の横に出る。</p>` +
    groups.map(g => `<h3 class="ach-g">${esc(g)}</h3><div class="ach-list">` + ACH.filter(a => a.g === g).map(a => {
      const goal = goalOf(a), v = Math.min(a.v(st), goal), ok = !!S.ach[a.id];
      const prog = a.pct ? `${Math.floor(v / goal * 100)}%` : `${fmt(Math.floor(v))} / ${fmt(goal)}`;
      return `<div class="ach-item${ok ? " done" : ""}">
        <div class="ach-icon">${ok ? "🏆" : "・"}</div>
        <div class="ach-body"><b>${esc(a.t)}</b><small>${esc(a.d)}${a.goal ? "" : `（${goal}機種）`}</small>
          <span class="lock-bar"><i style="width:${v / goal * 100}%"></i></span></div>
        <div class="ach-side"><small>${ok ? "達成" : prog}</small><small>+${a.pt}pt</small>
          ${ok ? `<button class="ghost ach-wear${S.title === a.id ? " on" : ""}" data-id="${a.id}">${S.title === a.id ? "つけている" : "称号にする"}</button>` : ""}</div>
      </div>`;
    }).join("") + `</div>`).join("");
  $$("#ach .ach-wear").forEach(b => b.onclick = () => { S.title = b.dataset.id; save(); renderTitle(); renderAch(); });
}

// ---------- タブ ----------
$$("nav button").forEach(b => b.onclick = () => {
  $$("nav button").forEach(x => x.classList.toggle("on", x === b));
  $$("section").forEach(s => s.classList.toggle("on", s.id === "tab-" + b.dataset.tab));
  if (!P) return;
  if (b.dataset.tab === "dex") renderDex();
  if (b.dataset.tab === "rates") renderRates();
  if (b.dataset.tab === "ach") renderAch();
  if (b.dataset.tab === "quiz" && (!Q || Q.pool !== P.key || Q.done)) newQuiz();
});

// ---------- はじめ ----------
const hashPool = () => new URLSearchParams(location.hash.slice(1)).get("p");
window.addEventListener("hashchange", () => { const k = hashPool(); if (k && (!P || k !== P.key)) selectPool(k, {keepHash: true}); });
(async () => {
  try {
    M = await getJSON("data/manifest.json");
  } catch (err) {
    $("#m-name").textContent = "データがありません";
    $("#m-sub").textContent = "tools/build_gacha.py でデータを作ってください";
    console.warn(err); return;
  }
  RARS = M.rarities;
  RARS.forEach(r => $("#f-rar").insertAdjacentHTML("beforeend", `<option>${r}</option>`));
  $("#built").textContent = `${M.built.slice(0, 4)}/${M.built.slice(4, 6)}/${M.built.slice(6, 8)}`;
  splitArcade();
  if (!S.seen) { S.seen = unlockedKeys(); save(); }
  renderPicker();
  renderPlans();
  if (!S.helped) openHelp();   // はじめて来た人には、あそびかたを出す
  const k = hashPool();
  const ok = x => x && M.pools.some(p => p.key === x);
  const start = ok(k) ? k : "all";   // ふだんは「開放した機種ぜんぶ」から（URLに機種があればその機種）
  selectPool(start, {keepHash: !k});
  renderTitle();
  setTimeout(() => checkAch({first: true}), 1500);
  $("#gc-note").hidden = !GC_ON;   // これまでの記録で達成している実績
})();
