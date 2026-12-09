"""日本語版ウィキペディアから、ゲームの概要（記事の最初の段落）を取ってくる → raw/wiki_ja.jsonl

使い方（build_gacha.py で data/pool/ ができてから）:
  python fetch_wiki.py      # カードを調べる（はじめは15分くらい。2回目からは新しいカードだけ）
  python build_gacha.py     # もう一度作ると data/wiki/ に概要が入る

- 日本語の題名 → 「日本語の題名 (ゲーム)」 → 英語の題名 の順に探す（転送ページもたどる）
- ゲームの記事だと言えるものだけ使う（最初のほうに「ゲーム」があり、発売年か機種の名前が出てくる。
  「(ゲーム)」つきの記事は「ゲーム」があればよい。曖昧さ回避のページは使わない）
- 文章は CC BY-SA 4.0。画面には出典（記事へのリンク）を出す
"""
import json, os, re, sys, time, urllib.error, urllib.parse, urllib.request
from pathlib import Path

HERE = Path(__file__).parent
RAW = HERE / "raw"
RAW.mkdir(exist_ok=True)
OUT = RAW / "wiki_ja.jsonl"
POOL = HERE.parent / "data" / "pool"
API = "https://ja.wikipedia.org/w/api.php"
UA = "RetroGameGacha/1.0 (https://github.com/GoodMed107/retro-game-gacha) python-urllib"   # ウィキメディアの決まり：連絡先を書く
BATCH = 20                       # 概要（extracts）は1回に20ページまで
ASK = 50                         # 記事があるかどうかは1回に50題名まで
CHUNK = 1000                     # このカード数ごとに保存する（止めても続きから）
WAIT = 1.0                       # 1回ごとに休む秒数（ウィキペディアに負担をかけないように）
PLAT_WORDS = ["アーケード", "ファミリーコンピュータ", "ファミコン", "スーパーファミコン", "メガドライブ", "PCエンジン",
              "プレイステーション", "PlayStation", "セガサターン", "ドリームキャスト", "ゲームボーイ", "NINTENDO64",
              "ニンテンドウ64", "ゲームキューブ", "ワンダースワン", "ネオジオ", "MSX", "PC-8801", "PC-88", "PC-9801",
              "PC-98", "X68000", "FM TOWNS", "ゲームギア", "SG-1000", "セガ・マークIII", "メガCD", "3DO", "PC-FX",
              "Xbox", "パソコン", "コンピュータゲーム"]


def cards():
    """カード {ID: (日本語の題名, 英語の題名, 発売年)}"""
    out = {}
    for p in sorted(POOL.glob("*.json")):
        if p.name == "all.json":
            continue
        for r in json.loads(p.read_text(encoding="utf-8")):
            out.setdefault(r[0], (r[2] or "", r[1] or "", r[3] or 0))
    return out


def candidates(ja, en):
    """探す題名の順番。(題名, 「(ゲーム)」つきか)"""
    c = []
    if ja:
        c += [(ja, False), (f"{ja} (ゲーム)", True)]
    if en and en != ja:
        c.append((en, False))
    return c


def api(params, tries=5):
    q = urllib.parse.urlencode({**params, "format": "json", "formatversion": 2, "maxlag": 5}).encode()
    for t in range(tries):
        try:   # POST で送る（長い題名を50個並べると、URLが長すぎて断られるので）
            req = urllib.request.Request(API, data=q, method="POST", headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=60) as r:
                d = json.loads(r.read())
            if d.get("error", {}).get("code") == "maxlag":
                time.sleep(5 * (t + 1)); continue
            return d
        except urllib.error.HTTPError as e:
            wait = int(e.headers.get("Retry-After") or 0) or 20 * (t + 1)   # 429（多すぎ）は言われた秒数まつ
            print(f"  通信エラー（{e.code}）。{wait}秒まって、やりなおし")
            time.sleep(wait)
        except Exception as e:
            print(f"  通信エラー（{e}）。{5 * (t + 1)}秒まって、やりなおし")
            time.sleep(5 * (t + 1))
    raise SystemExit("ウィキペディアにつながりません")


def resolve(titles):
    """題名 → 記事名（転送をたどる）。ない・曖昧さ回避なら None。1回に50題名"""
    out = {}
    for k in range(0, len(titles), ASK):
        part = titles[k:k + ASK]
        d = api({"action": "query", "prop": "pageprops", "ppprop": "disambiguation", "redirects": 1,
                 "titles": "|".join(part)})["query"]
        hop = {x["from"]: x["to"] for x in d.get("normalized", []) + d.get("redirects", [])}
        pages = {p["title"]: p for p in d.get("pages", [])}
        for t in part:
            n = t
            for _ in range(3):
                n = hop.get(n, n)
            pg = pages.get(n)
            ok = pg and not pg.get("missing") and not pg.get("invalid") and "disambiguation" not in (pg.get("pageprops") or {})
            out[t] = pg["title"] if ok else None
        time.sleep(WAIT)
    return out


def intros(pages):
    """記事名 → 最初の段落（そのまま）。1回に20記事"""
    out = {}
    for k in range(0, len(pages), BATCH):
        part = pages[k:k + BATCH]
        d = api({"action": "query", "prop": "extracts", "exintro": 1, "explaintext": 1, "exlimit": BATCH,
                 "titles": "|".join(part)})["query"]
        for pg in d.get("pages", []):
            out[pg["title"]] = pg.get("extract") or ""
        time.sleep(WAIT)
    return out


def is_game(text, year, sure=False):
    head = text[:400]
    return "ゲーム" in head and (sure or (year and str(year) in head) or any(w in head for w in PLAT_WORDS))


def trim(text, size=230):
    """最初の段落を、文の切れ目で size 字くらいまで"""
    para = next((x.strip() for x in text.split("\n") if x.strip()), "")
    para = re.sub(r"\s+", " ", para)
    out = ""
    for s in re.findall(r"[^。]+。?", para):
        if out and len(out) + len(s) > size:
            break
        out += s
    return out if len(out) <= size + 40 else out[:size] + "…"


def main():
    want = cards()
    done = {}
    if OUT.exists():
        for line in OUT.read_text(encoding="utf-8").splitlines():
            if line.strip():
                r = json.loads(line); done[r["id"]] = r
    key = lambda i: f"{want[i][0]}|{want[i][1]}"          # 題名が変わったら取り直す
    todo = [i for i in want if i not in done or done[i].get("k") != key(i)]
    print(f"カード {len(want)}本 / 取ってある {len(want) - len(todo)}本 / これから {len(todo)}本")
    added = 0
    text_of = {}                                         # 記事名 → 最初の段落（同じ記事は1回だけ取る）
    with OUT.open("a", encoding="utf-8") as f:
        for b in range(0, len(todo), CHUNK):
            chunk = todo[b:b + CHUNK]
            cand = {i: candidates(*want[i][:2]) for i in chunk}
            found = {}
            for slot in range(3):                        # 日本語の題名 → (ゲーム) → 英語の題名
                ask = {i: cand[i][slot] for i in chunk if i not in found and slot < len(cand[i])}
                if not ask:
                    break
                page = resolve(sorted({t for t, _ in ask.values()}))
                need = sorted({page[t] for t, _ in ask.values() if page[t] and page[t] not in text_of})
                text_of.update(intros(need))
                for i, (t, sure) in ask.items():
                    title = page[t]
                    if title and is_game(text_of.get(title, ""), want[i][2], sure):
                        found[i] = (title, trim(text_of[title]))
            for i in chunk:
                title, text = found.get(i, (None, None))
                f.write(json.dumps({"id": i, "k": key(i), "t": title, "x": text}, ensure_ascii=False) + "\n")
                added += 1
            f.flush()
            print(f"  {min(b + CHUNK, len(todo))}/{len(todo)}  見つかった {len(found)}/{len(chunk)}", flush=True)
    rows = {}
    for line in OUT.read_text(encoding="utf-8").splitlines():
        if line.strip():
            r = json.loads(line); rows[r["id"]] = r
    hit = sum(1 for i in want if i in rows and rows[i]["t"])
    print(f"おわり：概要があったのは {hit}/{len(want)}本（今回 {added}本しらべた）→ raw/wiki_ja.jsonl")
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a") as g:
            g.write(f"added={'yes' if added else 'no'}\n")


if __name__ == "__main__":
    main()
