"""raw/ の IGDB データ → ../data/ のガチャ用ファイル（静的JSON）

  python build_gacha.py                 # 本番データ（raw/games.jsonl）
  python build_gacha.py sample          # fetch_igdb.py sample で取った3000本
  python build_gacha.py --raw <フォルダ> # 別の場所の raw/ を使う（例: ../../game-challenge/tools/raw）

作るもの
  data/manifest.json      … 機種の一覧（名前・枚数・レア度の区切り）と作った日時
  data/pool/{key}.json    … 機種ごとのカード。人気の高い順に並べてあり、並び順でレア度が決まる
                            1枚 = [IGDBのID, 英語名, 日本語名(なければ0), 発売年(なければ0), カバー画像ID, 機種, [ジャンルID],
                                   [スクショ画像ID], [開発元], [発売元], [出た機種のkey]]   ← 後ろ4つはクイズ用（なければ0）
クイズ用のスクショ・会社は fetch_igdb.py quiz で取った raw/quiz.jsonl から
ジャンルは games.jsonl の genres か、fetch_igdb.py genres で取った raw/game_genres.jsonl から（名前は manifest.json）
レア度＝その機種の中での人気順位（人気度は 12 GAME CHALLENGE と同じ5指標の重み付き平均）
"""
import json, re, shutil, sys, time
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).parent
OUT = HERE.parent / "data"
args = sys.argv[1:]
RAW = HERE / "raw"
if "--raw" in args:
    i = args.index("--raw")
    RAW = Path(args[i + 1]).resolve()
    del args[i:i + 2]
MODE = args[0] if args else "full"

EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)
OK_TYPES = {0, 4, 8, 9, 10, 11}  # 本編・単独拡張・リメイク・リマスター・完全版・移植（DLCやバンドルは除く）
POOL_MAX = 3000                   # 1機種あたりのカードの上限（人気上位から）
WIKI_SHARDS = 64                  # ゲームの概要を何個のファイルに分けるか（カードを開いたときに1つだけ読む）
JAPAN_ONLY = True                 # 日本で出ていないゲームを入れない

# レア度（上から順に、人気上位の何%か）。合計で100%になるように最後は N
RARITIES = [("LR", 0.5), ("UR", 1.5), ("SSR", 4), ("SR", 9), ("R", 25), ("N", 60)]

# ガチャの機種（key, 表示名, グループ, IGDBの機種ID, 最後の年）
# 最後の年：その機種の現役時代の終わりごろ。これより後に初めて出たゲームと発売年が不明なゲーム（後年の自作ソフトなど）は入れない
# どの機種も、日本で出ていないゲーム（海外だけのソフト）は入れない
# "all"（開放した機種ぜんぶ）は、画面の側で「開放した機種」のカードをまぜて作る。data/pool/all.json は全機種のカードのIDを人気順に並べただけ
POOLS = [
    ("all", "開放した機種ぜんぶ", "", []),
    ("fc", "ファミコン", "任天堂", [18, 99, 51], 1996),
    ("sfc", "スーパーファミコン", "任天堂", [19, 58, 306], 2000),
    ("n64", "NINTENDO64", "任天堂", [4, 416], 2002),
    ("gc", "ゲームキューブ", "任天堂", [21], 2008),
    ("gb", "ゲームボーイ", "任天堂", [33], 2002),
    ("gbc", "ゲームボーイカラー", "任天堂", [22], 2003),
    ("gba", "ゲームボーイアドバンス", "任天堂", [24], 2008),
    ("vb", "バーチャルボーイ", "任天堂", [87], 1996),
    ("gw", "ゲーム&ウオッチ", "任天堂", [307], 1991),
    ("ps", "PlayStation", "ソニー", [7], 2006),
    ("ps2", "PlayStation 2", "ソニー", [8], 2014),
    ("sg", "SG-1000・マークIII", "セガ", [84, 64], 1990),
    ("md", "メガドライブ", "セガ", [29], 1998),
    ("mcd", "メガCD・スーパー32X", "セガ", [78, 30, 482], 1997),
    ("gg", "ゲームギア", "セガ", [35], 1997),
    ("ss", "セガサターン", "セガ", [32], 2000),
    ("dc", "ドリームキャスト", "セガ", [23], 2007),
    ("pce", "PCエンジン", "NEC・SNKほか", [86, 150, 128], 1999),
    ("pcfx", "PC-FX", "NEC・SNKほか", [274], 1999),
    ("neogeo", "ネオジオ", "NEC・SNKほか", [80, 79, 136], 2004),
    ("ngp", "ネオジオポケット", "NEC・SNKほか", [119, 120], 2001),
    ("ws", "ワンダースワン", "NEC・SNKほか", [57, 123], 2003),
    ("3do", "3DO", "NEC・SNKほか", [50], 1997),
    ("xbox", "Xbox", "NEC・SNKほか", [11], 2008),
    ("arcade", "アーケード", "AC・パソコン", [52], 2005),
    ("msx", "MSX", "AC・パソコン", [27, 53], 1995),
    ("pc88", "PC-8801", "AC・パソコン", [125], 1995),
    ("pc98", "PC-9801", "AC・パソコン", [149], 2000),
    ("x68k", "X68000", "AC・パソコン", [121], 1995),
    ("towns", "FM TOWNS", "AC・パソコン", [118], 1997),
]

# カードに出す機種の短い名前。表示は「その機種のガチャならその機種が先頭」→残りは古い順（元の機種が先に来る）
# 今の機種・PC・スマホ（移植先・配信）は最後
PLAT_SHORT = [(307, "G&W"), (52, "AC"), (125, "PC-88"), (149, "PC-98"), (84, "SG"), (99, "FC"), (18, "FC"),
              (27, "MSX"), (53, "MSX"), (64, "マークIII"), (51, "FDS"), (121, "X68k"), (86, "PCE"), (150, "PCE"),
              (128, "PCE"), (29, "MD"), (33, "GB"), (118, "TOWNS"), (58, "SFC"), (19, "SFC"), (306, "SFC"),
              (35, "GG"), (80, "NG"), (79, "NG"), (136, "NG"), (78, "MCD"), (50, "3DO"), (7, "PS"), (32, "SS"),
              (30, "32X"), (482, "32X"), (274, "PC-FX"), (87, "VB"), (4, "N64"), (416, "N64"), (22, "GBC"),
              (119, "NGP"), (120, "NGP"), (23, "DC"), (57, "WS"), (123, "WS"), (8, "PS2"), (24, "GBA"), (21, "GC"),
              (11, "Xbox"),
              (20, "DS"), (159, "DS"), (38, "PSP"), (12, "X360"), (9, "PS3"), (5, "Wii"), (37, "3DS"), (137, "3DS"),
              (46, "Vita"), (41, "WiiU"), (48, "PS4"), (49, "XOne"), (130, "Switch"), (167, "PS5"), (169, "XSX"),
              (508, "Switch 2"), (6, "PC"), (13, "PC"), (14, "Mac"), (3, "Linux"), (39, "iOS"), (34, "Android")]


# IGDBのジャンル（slug）→ 日本語。カードには上から2つまで。後ろのもの（インディーなど）ほど後回し
GENRE_JA = {"role-playing-rpg": "RPG", "platform": "アクション", "shooter": "シューティング", "fighting": "格闘",
            "racing": "レーシング", "sport": "スポーツ", "puzzle": "パズル", "simulator": "シミュレーション",
            "strategy": "ストラテジー", "real-time-strategy-rts": "RTS", "turn-based-strategy-tbs": "ターン制戦略",
            "tactical": "タクティカル", "hack-and-slash-beat-em-up": "ハクスラ", "music": "音楽・リズム",
            "visual-novel": "ノベルゲー", "quiz-trivia": "クイズ", "card-and-board-game": "ボードゲーム",
            "pinball": "ピンボール", "moba": "MOBA", "point-and-click": "ポイント＆クリック",
            "adventure": "アドベンチャー", "arcade": "アーケード", "indie": "インディー"}
GENRE_ORDER = list(GENRE_JA)

# 会社名（IGDBは英語）→ 日本語。子会社・開発部署は親の名前にまとめる（クイズの選択肢がわかりやすいように）
# 上から順に、名前の先頭が合ったものを使う。ないものは英語のまま
COMPANY_JA = [
    (r"Nintendo", "任天堂"), (r"HAL Lab", "HAL研究所"), (r"Intelligent Systems", "インテリジェントシステムズ"),
    (r"Game Freak", "ゲームフリーク"), (r"Konami", "コナミ"), (r"Capcom", "カプコン"),
    (r"Namco Bandai|Bandai Namco", "バンダイナムコ"), (r"Namco", "ナムコ"), (r"Bandai", "バンダイ"),
    (r"Taito", "タイトー"), (r"Sega of America|Sega Europe", "セガ"), (r"Sega|Sonic Team|Smilebit|Overworks|Hitmaker|Amusement Vision", "セガ"),
    (r"Tose", "トーセ"), (r"Hudson", "ハドソン"), (r"Compile", "コンパイル"), (r"Koei|Omega Force", "コーエー"),
    (r"SNK", "SNK"), (r"Data East", "データイースト"), (r"Irem", "アイレム"), (r"Jaleco", "ジャレコ"),
    (r"Tecmo|Team Ninja", "テクモ"), (r"Atlus", "アトラス"), (r"Human Entertainment", "ヒューマン"),
    (r"Success", "サクセス"), (r"Genki", "元気"), (r"Nihon Falcom", "日本ファルコム"),
    (r"Square Enix", "スクウェア・エニックス"), (r"Square", "スクウェア"), (r"Enix", "エニックス"),
    (r"Sunsoft", "サンソフト"), (r"Now Production", "ナウプロダクション"), (r"Technos", "テクノスジャパン"),
    (r"Natsume", "ナツメ"), (r"Artdink", "アートディンク"), (r"Tamsoft", "タムソフト"), (r"Nichibutsu|Nihon Bussan", "日本物産"),
    (r"Banpresto", "バンプレスト"), (r"Arc System Works", "アークシステムワークス"), (r"From ?Software", "フロム・ソフトウェア"),
    (r"SystemSoft", "システムソフト"), (r"T&E Soft", "T&Eソフト"), (r"HuneX", "ヒューネックス"),
    (r"Winkysoft", "ウィンキーソフト"), (r"Riverhill", "リバーヒルソフト"), (r"Culture Brain", "カルチャーブレーン"),
    (r"Wolf Team", "ウルフチーム"), (r"Telenet", "日本テレネット"), (r"Toaplan", "東亜プラン"), (r"Chunsoft|Spike Chunsoft", "チュンソフト"),
    (r"Game Arts", "ゲームアーツ"), (r"Yuke", "ユークス"), (r"SETA", "セタ"), (r"Takara", "タカラ"), (r"Tomy", "トミー"),
    (r"Micro Cabin", "マイクロキャビン"), (r"Kemco|Kotobuki", "ケムコ"), (r"Gust", "ガスト"), (r"Treasure", "トレジャー"),
    (r"Sony Computer Entertainment|SCE ", "SCE"), (r"Polyphony", "ポリフォニー・デジタル"), (r"CAVE|Cave ", "ケイブ"),
    (r"Psikyo", "彩京"), (r"Alfa System", "アルファ・システム"), (r"Nippon Ichi", "日本一ソフトウェア"),
    (r"ASCII", "アスキー"), (r"Video System", "ビデオシステム"), (r"Eighting", "エイティング"), (r"Thinking Rabbit", "シンキングラビット"),
    (r"Pack-In-Video", "パック・イン・ビデオ"), (r"Victor Interactive", "ビクターインタラクティブソフトウェア"),
    (r"Imagineer", "イマジニア"), (r"Naxat", "ナグザット"), (r"Pony Canyon", "ポニーキャニオン"), (r"D3 ?Publisher", "ディースリー"),
    (r"Hamster", "ハムスター"), (r"Epoch", "エポック社"), (r"Idea Factory", "アイディアファクトリー"), (r"Coconuts Japan", "ココナッツジャパン"),
    (r"Asmik", "アスミック"), (r"Bullet-Proof", "BPS"), (r"Electronic Arts|EA ", "エレクトロニック・アーツ"),
    (r"Dimps", "ディンプス"), (r"Level[- ]?5", "レベルファイブ"), (r"Spike", "スパイク"), (r"Marvelous", "マーベラス"),
    (r"Victor", "ビクター"), (r"Toei", "東映動画"), (r"Tokuma", "徳間書店"), (r"Vic Tokai", "ビック東海"), (r"Toho", "東宝"),
    (r"Athena", "アテナ"), (r"Visco", "ビスコ"), (r"Kaneko", "カネコ"), (r"Seibu Kaihatsu", "セイブ開発"), (r"Raizing", "ライジング"),
    (r"Hect", "ヘクト"), (r"Masaya|NCS", "メサイヤ"), (r"NEC", "NEC"), (r"Quintet", "クインテット"), (r"Climax", "クライマックス"),
    (r"Camelot", "キャメロット"), (r"Sting", "スティング"), (r"Tri-Ace|tri-Ace", "トライエース"), (r"Media\.Vision", "メディア・ビジョン"),
    (r"Taxan", "タクソン"), (r"Toshiba EMI", "東芝EMI"), (r"Hori", "ホリ"), (r"Yanoman", "やのまん"), (r"Asmik", "アスミック"),
]
COMPANY_RE = [(re.compile(pat, re.I), ja) for pat, ja in COMPANY_JA]
JA_COMPANIES = {ja for _, ja in COMPANY_JA}


def company(name):
    name = re.sub(r",? (Co\.,? )?(Ltd\.?|Inc\.?|Corporation|Corp\.?|Limited)$", "", (name or "").strip())
    return next((ja for r, ja in COMPANY_RE if r.match(name)), name)


def find_raw(name):
    """--raw のフォルダになければ、このフォルダの raw/ を見る（ジャンルだけ別に取ったとき）"""
    for d in (RAW, HERE / "raw"):
        if (d / name).exists():
            return d / name
    return None


def load_jsonl(p):
    with p.open(encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def kana(s):
    """ひらがな・カタカナを含む＝日本語（漢字だけだと中国語の題名と区別できないので）"""
    return bool(re.search(r"[぀-ヿ]", s or ""))


def popularity(games, suffix):
    """人気度：指標ごとに順位を0〜1にして、重みをつけて平均する（12 GAME CHALLENGE の build_index.py と同じ）"""
    WEIGHT = {"visits": .15, "want_to_play": .25, "playing": .15, "played": .25, "rating": .20}
    pct = defaultdict(dict)
    files = [p for p in sorted(RAW.glob("pop_*.jsonl"))
             if (p.stem.endswith(suffix) if suffix else not p.stem.endswith(("_sample", "_fixture")))]
    for p in files:
        src = p.stem.removeprefix("pop_").removesuffix(suffix) if suffix else p.stem.removeprefix("pop_")
        rows = sorted(load_jsonl(p), key=lambda r: r.get("value", 0))
        for k, r in enumerate(rows):
            pct[r["game_id"]][src] = (k + 1) / len(rows)
        print(f"人気度 {p.name}: {len(rows)}件")
    rated = sorted((g.get("total_rating_count", 0), g["id"]) for g in games if g.get("total_rating_count"))
    for k, (_, gid) in enumerate(rated):
        pct[gid]["rating"] = (k + 1) / len(rated)
    return {gid: sum(WEIGHT.get(k, 0) * v for k, v in ps.items()) for gid, ps in pct.items()}


def cuts(n):
    """人気順に並んだ n 枚を、レア度ごとに何枚目まで、で区切る（LRは最低1枚）"""
    out, acc = [], 0.0
    for k, (_, pct) in enumerate(RARITIES[:-1]):
        acc += pct
        c = max(round(n * acc / 100), (out[-1] + 1) if out else 1)
        out.append(min(c, n))
    return out  # 例: [15, 60, 180, 450, 1200] → 0〜14番目がLR、15〜59番目がUR…、残りがN


def main():
    suffix = {"full": "", "sample": "_sample", "fixture": "_fixture"}[MODE]
    print(f"元データ: {RAW}")
    games = load_jsonl(RAW / f"games{suffix}.jsonl")
    jp_cover = {}
    jp_file = RAW / f"jp_covers{suffix}.jsonl"
    if jp_file.exists():
        for r in load_jsonl(jp_file):
            img = (r.get("cover") or {}).get("image_id")
            if img and r.get("game"):
                jp_cover.setdefault(r["game"], img)
    regions = json.loads((RAW / "regions.json").read_text(encoding="utf-8")) if (RAW / "regions.json").exists() else []
    ja_regions = {r["id"] for r in regions if r.get("identifier") == "ja-JP" or r.get("name", "").lower() == "japan"} or {3}
    pop = popularity(games, suffix)
    # ジャンル
    gfile = find_raw("genres.json")
    gslug = {g["id"]: g.get("slug") for g in json.loads(gfile.read_text(encoding="utf-8"))} if gfile else {}
    gnames = {gid: GENRE_JA[sl] for gid, sl in gslug.items() if sl in GENRE_JA}
    game_genres = {}
    ggfile = find_raw("game_genres.jsonl")
    if ggfile:
        game_genres = {r["id"]: r.get("genres") or [] for r in load_jsonl(ggfile)}
    def genres_of(g):
        ids = [x for x in (g.get("genres") or game_genres.get(g["id"]) or []) if x in gnames]
        ids.sort(key=lambda x: GENRE_ORDER.index(gslug[x]))
        return ids[:2]
    print(f"ジャンル: {len(gnames)}種 / ゲームごとのジャンル {'games.jsonl' if any('genres' in g for g in games[:1000]) else ggfile}")
    # 日本で出たか：IGDBの「日本」の発売日は抜けが多い（ファミコンのメトロイドやSwitchのゼルダBotWにもない）ので、
    # 日本語の題名・日本版のパッケージ画像があるゲームも「日本で出た」とみなす
    jp_plat = defaultdict(set)
    rr = find_raw("release_date_regions.json")
    jp_region = {r["id"] for r in json.loads(rr.read_text(encoding="utf-8")) if r.get("region") == "japan"} if rr else {5}
    jr = find_raw("jp_releases.jsonl")
    if jr:
        for r in load_jsonl(jr):
            if r.get("release_region") in jp_region and r.get("game"):
                jp_plat[r["game"]].add(r.get("platform"))
    else:
        print("注意: jp_releases.jsonl がないので、日本語の題名・画像だけで日本で出たか判定します（python fetch_igdb.py jprelease）")
    # クイズ用：スクショと会社
    quiz = {}
    qfile = find_raw("quiz.jsonl")
    if qfile:
        for r in load_jsonl(qfile):
            ic = [x for x in r.get("involved_companies") or [] if (x.get("company") or {}).get("name")]
            devs = list(dict.fromkeys(company(x["company"]["name"]) for x in ic if x.get("developer")))
            pubs = list(dict.fromkeys(company(x["company"]["name"]) for x in ic if x.get("publisher")))
            shots = [x["image_id"] for x in r.get("screenshots") or [] if x.get("image_id")]
            quiz[r["id"]] = (shots[:3] or 0, devs[:3] or 0, pubs[:4] or 0)
    else:
        print("注意: quiz.jsonl がないので、クイズのスクショ・会社の問題は出ません（python fetch_igdb.py quiz）")
    short = defaultdict(lambda: None, {pid: s for pid, s in PLAT_SHORT})
    order = {s: k for k, (_, s) in reversed(list(enumerate(PLAT_SHORT)))}

    cards = []
    for g in games:
        gt = g.get("game_type", g.get("category"))
        if (gt is not None and gt not in OK_TYPES) or g.get("version_parent"):
            continue
        name = (g.get("name") or "").strip()
        cover = jp_cover.get(g["id"]) or (g.get("cover") or {}).get("image_id")
        if not name or not cover:        # 絵がないカードは出さない
            continue
        ja = next((l["name"] for l in g.get("game_localizations") or [] if l.get("region") in ja_regions and l.get("name")), None)
        if not ja:
            ja = next((a["name"] for a in g.get("alternative_names") or [] if kana(a.get("name"))), None)
        year = (EPOCH + timedelta(seconds=g["first_release_date"])).year if g.get("first_release_date") is not None else 0
        pids = g.get("platforms") or []
        ps = list(dict.fromkeys(s for s in map(short.__getitem__, pids) if s))
        ps.sort(key=lambda s: order[s])
        cards.append({"id": g["id"], "name": name, "ja": ja if ja and ja != name else 0, "year": year, "cover": cover,
                      "pids": set(pids), "pop": pop.get(g["id"], 0), "cnt": g.get("total_rating_count", 0),
                      "ps": ps, "genres": genres_of(g),
                      "jp": bool(ja) or kana(name) or g["id"] in jp_cover, "jprel": jp_plat.get(g["id"], set())})
    # 人気の高い順（同じなら評価数、IDの順）
    cards.sort(key=lambda c: (-c["pop"], -c["cnt"], c["id"]))
    print(f"絵のあるゲーム: {len(cards)}本")

    if OUT.exists():
        shutil.rmtree(OUT)
    (OUT / "pool").mkdir(parents=True)

    def dump(path, obj):
        path.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    def japan(c, want):
        """日本で出たゲームか（その機種の日本の発売日があるか、日本語の題名・日本版の画像があるか）"""
        return c["jp"] or bool(c["jprel"] & want)

    def pick(pids, until):
        """その機種のガチャに入るゲーム（人気順・上限なし）"""
        want = set(pids)
        return [c for c in cards if c["pids"] & want and not (until and not 0 < c["year"] <= until)
                and not (JAPAN_ONLY and not japan(c, want))]

    picked = {key: pick(pids, rest[0] if rest else None) for key, label, group, pids, *rest in POOLS if pids}
    retro_short = {short[p] for _, _, _, pids, *_ in POOLS for p in pids}
    # クイズの「出た機種は？」用：そのゲームが出た機種（ガチャの機種のkey）。日本の発売日が登録されていれば日本で出た機種だけ
    live = {key for key, v in picked.items() if len(v) >= 30}
    def plats_of(c):
        keys = [key for key, label, group, pids, *rest in POOLS
                if key in live and c["pids"] & set(pids) and (not c["jprel"] or c["jprel"] & set(pids))]
        return keys or 0
    pools = []
    written = set()
    for key, label, group, pids, *rest in POOLS:
        if pids:
            sel = picked[key][:POOL_MAX]
            if len(sel) < 30:
                print(f"  {label}: {len(sel)}枚しかないので出さない")
                continue
        else:   # 開放した機種ぜんぶ：どれかの機種に入ったゲームのIDを人気順に（カードの中身は各機種のファイルから）
            ids = {c["id"] for k, v in picked.items() for c in v[:POOL_MAX] if len(v) >= 30}
            sel = [c for c in cards if c["id"] in ids]
            dump(OUT / "pool" / "all.json", [c["id"] for c in sel])
            ys = sorted(c["year"] for c in sel if c["year"])
            pools.append({"key": key, "name": label, "group": group, "n": len(sel), "cut": cuts(len(sel)), "years": [ys[len(ys) // 20], ys[-1]]})
            print(f"  {label}: 全部で{len(sel)}本（画面で開放した機種だけにする）")
            continue
        mine = {short[p] for p in pids} if pids else retro_short
        def plat(ps):
            ps = [x for x in ps if x in mine] + [x for x in ps if x not in mine]
            return "/".join(ps[:3]) + ("ほか" if len(ps) > 3 else "")
        rows = [[c["id"], c["name"], c["ja"], c["year"], c["cover"], plat(c["ps"]), c["genres"],
                 *quiz.get(c["id"], (0, 0, 0)), plats_of(c)] for c in sel]
        dump(OUT / "pool" / f"{key}.json", rows)
        written.update(r[0] for r in rows)
        # 現役だった年（クイズで「その時代にあった機種」をはずれの選択肢にするため）。発売年の下から5%を始まりにする
        ys = sorted(c["year"] for c in sel if c["year"])
        years = [ys[len(ys) // 20], rest[0] if rest else ys[-1]] if ys else 0
        pools.append({"key": key, "name": label, "group": group, "n": len(rows), "cut": cuts(len(rows)), "years": years})
        print(f"  {label}: {len(rows)}枚  LR {pools[-1]['cut'][0]}枚")

    # ゲームの概要（日本語版ウィキペディアの最初の段落。fetch_wiki.py が取った raw/wiki_ja.jsonl）→ data/wiki/0〜63.json
    wiki_n = 0
    wfile = find_raw("wiki_ja.jsonl")
    if wfile:
        def good(r):
            """映画・漫画・ドラマなどの記事は使わない（最初のほうでゲームと言っていない記事）"""
            head = r["x"][:100]
            return "ゲーム" in head or not re.search(r"映画|漫画|ドラマ|放送|アニメ|小説", head)
        shards = defaultdict(dict)
        for r in load_jsonl(wfile):
            if r.get("id") in written:
                shards[r["id"] % WIKI_SHARDS][str(r["id"])] = [r["t"], r["x"]] if r.get("t") and good(r) else 0
        (OUT / "wiki").mkdir()
        for k in range(WIKI_SHARDS):
            dump(OUT / "wiki" / f"{k}.json", {i: v for i, v in shards[k].items() if v})
        wiki_n = sum(1 for v in shards.values() for x in v.values() if x)
        print(f"ゲームの概要: {wiki_n}本（{len(written)}本のうち）")
    else:
        print("注意: wiki_ja.jsonl がないので、カードにゲームの概要は出ません（python fetch_wiki.py）")

    built = time.strftime("%Y%m%d%H%M%S")
    dump(OUT / "manifest.json", {"version": 1, "built": built, "mode": MODE,
                                 "rarities": [r for r, _ in RARITIES], "rates": [p for _, p in RARITIES], "pools": pools, "wiki": WIKI_SHARDS if wiki_n else 0,
                                 "genres": {str(k): v for k, v in sorted(gnames.items())}})
    size = sum(f.stat().st_size for f in OUT.rglob("*.json"))
    print(f"出力 data/: {len(pools)}機種 / 合計 {size / 1e6:.1f}MB")
    # index.html の ?v= を更新して、古いデータや画面がキャッシュで残らないようにする
    p = HERE.parent / "index.html"
    if p.exists():
        s = p.read_text(encoding="utf-8")
        s = re.sub(r"(data-build=\")\w*(\")", rf"\g<1>{built}\g<2>", s)
        s = re.sub(r"(\.(?:js|css)\?v=)\w+", rf"\g<1>{built}", s)
        p.write_text(s, encoding="utf-8")


if __name__ == "__main__":
    main()
