"""IGDB から全ゲームを取ってきて raw/ に保存する（途中で止めても続きから再開できる）。

使い方:
  1. https://dev.twitch.tv/console/apps でアプリを登録し、Client ID と Client Secret を作る
  2. tools/.env に次の2行を書く（.env は公開しない）
       IGDB_CLIENT_ID=xxxxxxxx
       IGDB_CLIENT_SECRET=xxxxxxxx
  3. python fetch_igdb.py          # 全部取る（20〜30分）
     python fetch_igdb.py sample   # 動作確認用に3000本だけ取る
     python fetch_igdb.py jpcovers # 日本版のパッケージ画像だけ取り直す（1分くらい）
     python fetch_igdb.py genres   # ジャンルだけ取る（数分。12 GAME CHALLENGE の元データを使うとき用）
     python fetch_igdb.py jprelease # 日本で出たかどうか（発売日の地域）だけ取る（数分）
     python fetch_igdb.py quiz     # クイズ用（レトロ機のゲームのスクリーンショット・開発元・発売元）だけ取る（数分）
"""
import json, os, sys, time, urllib.parse, urllib.request
from pathlib import Path

HERE = Path(__file__).parent
RAW = HERE / "raw"
RAW.mkdir(exist_ok=True)
API = "https://api.igdb.com/v4/"
SAMPLE = len(sys.argv) > 1 and sys.argv[1] == "sample"
ONLY_JP = len(sys.argv) > 1 and sys.argv[1] == "jpcovers"
ONLY_GENRES = len(sys.argv) > 1 and sys.argv[1] == "genres"
ONLY_JPREL = len(sys.argv) > 1 and sys.argv[1] == "jprelease"
ONLY_QUIZ = len(sys.argv) > 1 and sys.argv[1] == "quiz"


def load_env():
    env = {}
    p = HERE / ".env"
    if p.exists():
        for line in p.read_text(encoding="utf-8").splitlines():
            if "=" in line and not line.strip().startswith("#"):
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip()
    cid = (env.get("IGDB_CLIENT_ID") or os.environ.get("IGDB_CLIENT_ID") or "").strip()
    sec = (env.get("IGDB_CLIENT_SECRET") or os.environ.get("IGDB_CLIENT_SECRET") or "").strip()
    missing = [k for k, v in (("IGDB_CLIENT_ID", cid), ("IGDB_CLIENT_SECRET", sec)) if not v]
    if missing:
        if os.environ.get("GITHUB_ACTIONS"):
            if os.environ.get("IGDB_IN_VARIABLES"):
                fail("キーが「Variables」タブに入っています。Settings → Secrets and variables → Actions の"
                     "「Secrets」タブ → New repository secret で入れ直してください（Variables のほうは消してOK）")
            fail(f"GitHub の secrets から {' と '.join(missing)} が読めません。Settings → Secrets and variables → Actions の"
                 "「Secrets」タブに、この名前（大文字・アンダーバー）で入っているか確認してください")
        fail("tools/.env に IGDB_CLIENT_ID と IGDB_CLIENT_SECRET を書いてください（使い方はこのファイルの先頭）")
    return cid, sec


def fail(msg):
    """GitHub Actions ではエラーとして画面の上に出るようにする（キーの値は出さない）"""
    print(("::error::" if os.environ.get("GITHUB_ACTIONS") else "") + msg, flush=True)
    sys.exit(1)


def get_token(cid, sec):
    q = urllib.parse.urlencode({"client_id": cid, "client_secret": sec, "grant_type": "client_credentials"})
    try:
        with urllib.request.urlopen(urllib.request.Request("https://id.twitch.tv/oauth2/token?" + q, method="POST")) as r:
            return json.load(r)["access_token"]
    except urllib.error.HTTPError as e:
        try:
            why = json.loads(e.read()).get("message", "")
        except Exception:
            why = ""
        fail(f"Twitch がキーを受け付けませんでした（HTTP {e.code} {why}）。Client ID / Secret の値を確認してください"
             f"（ID {len(cid)}文字・Secret {len(sec)}文字として読めています）")


CID, SEC = load_env()
TOKEN = get_token(CID, SEC)
_last = [0.0]


def igdb(endpoint, body, retry=5):
    """IGDBは毎秒4回まで。超えたら待ってやり直す。"""
    for n in range(retry):
        wait = 0.26 - (time.time() - _last[0])
        if wait > 0:
            time.sleep(wait)
        _last[0] = time.time()
        req = urllib.request.Request(API + endpoint, data=body.encode(), method="POST", headers={
            "Client-ID": CID, "Authorization": "Bearer " + TOKEN, "Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code == 429 or e.code >= 500:
                time.sleep(2 ** n)
                continue
            raise SystemExit(f"IGDB {endpoint} でエラー {e.code}: {e.read()[:300]!r}")
        except OSError:
            time.sleep(2 ** n)
    raise SystemExit(f"IGDB {endpoint} に何度やっても接続できませんでした")


def fetch_all(endpoint, fields, where="", path=None, limit_total=None):
    """id 昇順で全件。path があれば JSON Lines で追記し、次回はその続きから。"""
    last_id, rows = 0, 0
    if path and path.exists():
        for line in path.open(encoding="utf-8"):
            last_id = max(last_id, json.loads(line)["id"]); rows += 1
        print(f"  {path.name}: {rows}件まで取得済み、続きから")
    out = path.open("a", encoding="utf-8") if path else None
    got = []
    while True:
        cond = f"id > {last_id}" + (f" & {where}" if where else "")
        batch = igdb(endpoint, f"fields {fields}; where {cond}; sort id asc; limit 500;")
        if not batch:
            break
        for item in batch:
            if out:
                out.write(json.dumps(item, ensure_ascii=False) + "\n")
            else:
                got.append(item)
        last_id = batch[-1]["id"]; rows += len(batch)
        if rows % 10000 < 500:
            print(f"  {endpoint}: {rows}件")
        if limit_total and rows >= limit_total:
            break
    if out:
        out.close()
    return got


# クイズ用：レトロ機のゲームのスクリーンショットと、開発元・発売元（会社名）
if not SAMPLE:
    from build_gacha import POOLS
    retro = sorted({pid for _, _, _, pids, *_ in POOLS for pid in pids})
    QZ = RAW / "quiz.jsonl"
    QZ.unlink(missing_ok=True)
    print(f"クイズ用のデータを取得（{len(retro)}機種）")
    fetch_all("games", "screenshots.image_id,involved_companies.company.name,"
              "involved_companies.developer,involved_companies.publisher",
              where=f"platforms = ({','.join(map(str, retro))}) & (screenshots != null | involved_companies != null)",
              path=QZ)
    if ONLY_QUIZ:
        print("完了。次は python build_gacha.py")
        sys.exit(0)

# ジャンルの一覧（小さい表）
(RAW / "genres.json").write_text(json.dumps(fetch_all("genres", "name,slug"), ensure_ascii=False), encoding="utf-8")
if ONLY_GENRES:
    # ゲームごとのジャンルだけ（全件取り直さずに済ませる。ふだんは 2) で genres も一緒に取る）
    print("ゲームのジャンルを取得")
    fetch_all("games", "genres", where="genres != null", path=RAW / "game_genres.jsonl")
    print("完了。次は python build_gacha.py")
    sys.exit(0)

# 日本の発売日。レトロ機のガチャから日本で出ていないゲームを外すのに使う（機種ごとの発売日なので機種別にわかる）
rregions = fetch_all("release_date_regions", "region")
(RAW / "release_date_regions.json").write_text(json.dumps(rregions, ensure_ascii=False), encoding="utf-8")
want_r = [r["id"] for r in rregions if r.get("region", "").lower() == "japan"]
print(f"日本の発売日を取得（地域ID {want_r}）")
JPREL = RAW / "jp_releases.jsonl"
JPREL.unlink(missing_ok=True)
fetch_all("release_dates", "game,platform,release_region",
          where=f"release_region = ({','.join(map(str, want_r))})", path=JPREL)
if ONLY_JPREL:
    print("完了。次は python build_gacha.py")
    sys.exit(0)

# 0) 日本版のパッケージ画像（IGDBの「地域ごとの版」に日本の画像があるもの、約1万本）
#    これがあるゲームは、海外版（EarthBound）ではなく日本版（MOTHER2）の画像を使う
JP = RAW / ("jp_covers_sample.jsonl" if SAMPLE else "jp_covers.jsonl")
if ONLY_JP:
    JP.unlink(missing_ok=True)
print("日本版のパッケージ画像を取得")
fetch_all("game_localizations", "game,cover.image_id", where="region = 3 & cover != null", path=JP,
          limit_total=3000 if SAMPLE else None)
if ONLY_JP:
    sys.exit(0)

# 1) 小さい表：機種・地域・人気度の種類
print("機種・地域を取得")
(RAW / "platforms.json").write_text(json.dumps(fetch_all("platforms", "name,abbreviation,alternative_name"), ensure_ascii=False), encoding="utf-8")
(RAW / "regions.json").write_text(json.dumps(fetch_all("regions", "name,identifier"), ensure_ascii=False), encoding="utf-8")
ptypes = fetch_all("popularity_types", "name,popularity_source,external_popularity_source")
(RAW / "popularity_types.json").write_text(json.dumps(ptypes, ensure_ascii=False), encoding="utf-8")

# 2) ゲーム本体（名前・日本語名・別名・発売日・カバー・機種・種類）
print("ゲームを取得")
fields = ("name,first_release_date,game_type,category,cover.image_id,platforms,"
          "alternative_names.name,game_localizations.name,game_localizations.region,"
          "total_rating_count,version_parent,genres")
fetch_all("games", fields, path=RAW / ("games_sample.jsonl" if SAMPLE else "games.jsonl"),
          limit_total=3000 if SAMPLE else None)

# 3) 人気度（IGDBの「訪問数」「遊びたい」「遊んだ」など）。種類ごとに全件。
WANT = {"visits", "want to play", "playing", "played"}
for t in ptypes:
    if t.get("name", "").lower() not in WANT:
        continue
    name = t["name"].lower().replace(" ", "_")
    print(f"人気度「{t['name']}」を取得")
    fetch_all("popularity_primitives", "game_id,value,popularity_type",
              where=f"popularity_type = {t['id']}",
              path=RAW / f"pop_{name}{'_sample' if SAMPLE else ''}.jsonl",
              limit_total=3000 if SAMPLE else None)

print("完了。次は python build_gacha.py" + (" sample" if SAMPLE else ""))
