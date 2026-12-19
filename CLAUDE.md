# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A mobile-first web app for field surveying of vacant houses (空家マップ) in Japan, used by a real-estate company ("HOUSE MARKET"). Field staff drop status-coded pins on a map during on-site visits; an admin dashboard reviews, edits, filters, and exports the collected data.

## プロジェクトの背景・運用方針

- **拠点展開とSaaS化**: 名古屋店発のシステム。将来は京都・大阪・神戸を加えた**4拠点展開**、さらに**SaaS化**を見据えている。現状ハードコードされている `branch: "名古屋"` や単一の `pins` コレクション設計は、いずれ複数拠点・複数テナントを前提とした構造へ拡張する必要がある点を意識すること。
- **ZENRIN Maps API は本契約で本番稼働中（2026-12-01〜）**: 接続先は本番（`js.zmaps-api.com` / `web.zmaps-api.com`）。
  用途は**地番検索・住宅地図・地番図（ブルーマップ）の重ね表示**。用途地域は ZENRIN の契約対象外で、不動産情報ライブラリ（`youto` プロキシ）から取得する。
  本番の対象エリアは **愛知・岐阜・三重・京都・滋賀・奈良**。**大阪・兵庫は対象外**（地図・地番が出なくても不具合ではない）。
  接続先の切替は `functions/index.js` の `ZENRIN_ENV` 1か所（下記「ZENRIN 検証／本番の切替」）。
- **APIプロキシは `functions/` にある**: `index.html` が叩く `zenrin` プロキシ（`zenrin-ptddjpvgeq-an.a.run.app`）と、用途地域用の `youto` プロキシは、**このリポジトリの `functions/` で管理している**（2026-07-14 に別管理から移管）。APIキーは Secret Manager（本番 `ZENRIN_PROD_KEY`／切り戻し用の検証 `ZENRIN_KEY`／`REINFOLIB_KEY`）に置き、コードには絶対に書かない（**このリポジトリは Public**）。
- **コード提示の形式**: ユーザーはコード編集を**メモ帳や GitHub の Edit 画面での全文差し替え**で反映することを好む。変更を提示する際は差分パッチ（一部のみ）ではなく、**ファイル全文（置換後の完成形）**で提示すること。

## Architecture

There is **no build system, no framework, no package manager, and no test suite**. Each page is a single self-contained `.html` file with all JavaScript (ES modules, loaded inline) and CSS embedded. Dependencies are loaded from CDNs at runtime:

- **ZENRIN Maps JavaScript API** (`zma_loader.js`) — the map engine. The global is `ZMALoader`; map primitives live under the `ZDC.*` namespace (`ZDC.Map`, `ZDC.LatLng`, `ZDC.Marker`, `ZDC.ZoomButton`, `ZDC.ScaleBar`). Maps are created via `ZMALoader.setOnLoad(cb)`, which is the mandatory entry point before any `ZDC` use. The loader URL (with the key) is NOT in the HTML: it is fetched after login from the `zenrin` proxy (`?type=config`). Production endpoint `js.zmaps-api.com`, referer-authenticated.
- **Firebase v10.12.0** (modular SDK, imported directly from `gstatic.com`) — Auth (email/password) and Firestore. Project: `housemarket-map`. The `firebaseConfig` block is duplicated in each app page.

### Pages

- `index.html` — **field-survey app** (the main pin-dropping PWA-style mobile UI). Tap the map → modal → save a pin to Firestore. Loads **only the current user's own pins** (`where("uid", "==", currentUser.uid)`).
- `admin.html` — **admin dashboard** (desktop, two-column grid: pin list + map). Subscribes to **all** pins in realtime via `onSnapshot`, with status/staff/date filters, inline editing, bulk delete, and CSV export.
- `zenrin_test.html` — standalone scratchpad for testing the ZENRIN Web API address lookup (`test-web.zmaps-api.com/search/address`). Not part of the app.
- `zenrin_js_test.html` — currently a byte-for-byte **duplicate of `index.html`** (despite its name). Treat `index.html` as the source of truth; this file is stale.

### Firestore data model

Single collection: **`pins`**. Documents are written by `index.html` with these fields:

```
uid, email          // owner (Firebase auth user)
lat, lng            // ZENRIN map coordinates
address             // reverse-geocoded string
status              // one of the STATUS keys below
memo                // free text
branch              // hardcoded "名古屋" (Nagoya)
createdAt           // new Date().toISOString()  — a STRING, not a Firestore timestamp
chiban              // 地番 (lot number) — auto-fetched on tap in index.html (reverse=親番 + bm=枝番補完); editable in BOTH index.html (pin modal input) and admin.html (inline edit)
chibanManual        // boolean — true when chiban was hand-edited. Manual edits WIN: any future auto re-fetch/re-process MUST NOT overwrite chiban when chibanManual===true
needsReview         // boolean — flags ambiguous auto-results for clerk review (連棟/残地併存 等). Cleared (set false) on manual chiban edit. ※auto-flagging logic is a later phase; only the clear-on-edit side is implemented now
reviewReason        // string — short JP label for why needsReview was set; removed (deleteField) on manual chiban edit
rewardExcluded      // boolean — 報酬対象外の印（業務委託の出来高の件数から除く）。admin.html で管理者だけが付け外し（firestore.rules で本人は変更不可）
rewardExcludedReason// 居住中／重複／位置不正／その他。rewardExcludedBy(email)・rewardExcludedAt(ISO) も残す。単価・金額はこのリポジトリ（公開）に置かず HM Cloud 側で集計・計算する。rewardExcluded===true のピンは admin.html で選択・Excel出力できない（出力処理でも除外）
kozuNeeded          // boolean — 「📄 公図が必要」の印（公図を取らないと地番がわからないピン）。admin.html のカードで付け外し、「📄 公図が必要のみ」で絞り込み。地番・needsReview には影響しない
kozuNeededBy        // string — 印を付けた人のメール。kozuNeededAt(ISO) と合わせて、印を外すと3項目とも deleteField で削除
                    //   ※地図の「公図取得済みマーク」（kouzu_marks コレクション）とは別物。地番欄に「公図」と文字で書いた既存ピン（名古屋259件・2026-12-05時点）は未移行
```

**地番の手修正は最優先**: 地番は現場(index.html のピンモーダル)・事務所(admin.html のインライン)どちらでも編集可。手修正すると `chibanManual:true` が立ち、`needsReview` 解除＋`reviewReason` 削除。`chibanManual===true` の doc は、今後の自動再取得・再処理で**自動値で上書きしてはならない**（コードで必ずガードする）。

`createdAt` being an ISO string matters: admin filtering/sorting relies on string operations (`createdAt.slice(0,10)` for the date, `orderBy("createdAt", "desc")` for sort). Keep it as an ISO string for new writes.

### STATUS taxonomy (shared, keep in sync across pages)

**12 keys in 3 groups**, each with a Japanese label and a color. `STATUS` and `STATUS_GROUPS` are redefined independently in `index.html` and `admin.html` and MUST stay consistent (same keys/labels/colors/order):

- **建物系 (building)**: `akiya`(空家/#3B82F6) · `chikuko`(築古/#6366F1) · `haikyo`(廃墟/#A855F7) · `renpei`(連棟/#8B5CF6) · `shueki`(収益/#0EA5E9) · `souko`(倉庫/#64748B)
- **土地系 (land)**: `sarachi`(更地/#10B981) · `zasshu`(雑種地/#84CC16) · `parking`(駐車場/#14B8A6) · `tahata`(田・畑/#65A30D)
- **NG系 (ng)**: `hansha`(反社/#1F2937) · `ng`(NG/#6B7280)

`STATUS_GROUPS` drives the grouped pin-picker (index.html modal), the grouped filter dropdown + group subtotals (admin.html), nothing flat. Markers show the first character of the label (`s.label[0]`) on a colored pin.

**Undefined-status guard (required)**: old/unknown `status` values must not break the UI. Marker color falls back to `FALLBACK_COLOR` (#9CA3AF) with text `?`; admin badge shows the raw value; legacy keys appear only under the "すべて" filter and are kept (non-destructive) in the per-card status `<select>`. The pre-2026-06 keys (`tochi/tatemono/rentou/shintiku/souko/shueki/hansha`) are retired — note `souko/shueki/hansha` are REUSED keys with new colors, and old `souko/shueki/hansha` pins were test data (no migration).

### Reverse geocoding

`index.html` does not call ZENRIN directly for addresses — it hits the **`zenrin` proxy**: `https://zenrin-ptddjpvgeq-an.a.run.app?type=reverse&lat=..&lon=..`, reading `json.result.item[0].address`. The same proxy also serves **地番検索** via `?type=bm&lat=..&lon=..`, returning `result.item[]` where each candidate has `address`, `address_detail2` (親番/parent lot), `address_branch2` (枝番/branch, may be null), and `distance`. A third mode `?type=chiban&address=..` does forward geocoding (住所→座標).

**このプロキシのソースは `functions/index.js` にある**（2026-07-14 に別リポジトリから移管）。

**地番取得ロジック (`fetchChiban()`)**: 親番は **reverse を主ソース**にする（`address_level==="TBN"` のときの `address_detail2`）。bm の `distance` 最小だと**区画境界でひとつ隣の地番を拾う**（reverse は point-in-polygon で正しく当てる）ため。枝番は reverse が返さないので **bm の候補から親番一致のものを探して補完**し、`親番-枝番` の形に結合する。数値は ZENRIN が**全角**で返すので `normalize("NFKC")` で半角化してから保存する。

**【解決済み】bm 候補のキャップ**: かつて bm は `item[]` を上位5件にキャップして返しており、親番が5件圏外だと枝番が補完できず**親番止まり**になっていた（例: `23-2` → `23`）。**2026-06-07 にプロキシ側で `limit=0,80` / `proximity` 半径50m に拡大して解決済み**（`functions/index.js` の `type=bm` 参照。実測 hit≈25 なので取りこぼさない）。距離による選定はクライアント側で行う。`type=bm` の `address`/`address_detail2`/`address_branch2` 等は ZENRIN が Shift-JIS の全角で返すが、現状プロキシは正しい UTF-8 全角で返せている（取り違えは無し。NFKC 正規化はアプリ側で実施済み）。

### Offline support (index.html only)

Writes fall back to a `localStorage` queue (`offlineQueue`) when `navigator.onLine` is false or `addDoc` throws; the queue is flushed by `syncOfflineQueue()` on the `online` event and at login. Edits and deletes are **not** queued — they require connectivity.

## Conventions

- UI strings, comments, labels, and toasts are in **Japanese**. Match this when editing.
- Functions invoked from inline `onclick=` handlers are attached to `window.*` (e.g. `window.savePin`, `window.setFilter`). New handler-called functions must be assigned to `window` or they won't be reachable from the HTML.
- State is plain module-level `let` variables (`map`, `markers`, `allPins`, etc.) — no reactive framework. After mutating data you must manually call the relevant re-render (`renderList()`, `renderMapMarkers()`, `loadMyPins()`).

## Running & deploying

No commands to build or run. Open the `.html` files directly in a browser, or serve the folder statically (e.g. `python -m http.server`) — a server is preferable so ZENRIN referer-auth and Firebase auth behave. Geolocation and the camera/StreetView links need HTTPS or `localhost`.

Deployment is via the GitHub repo `inuishingo/akiya-map` (static hosting). Commits to `main` are the unit of change; there is no CI.

### Cloud Functions（`functions/`）

`zenrin`（ZENRIN プロキシ）と `youto`（用途地域プロキシ）が同居する。Firebase project は `housemarket-map`、region は `asia-northeast1`。

**⚠️ `firebase deploy --only functions` は「ローカルのソースに存在しない関数」を削除する。**
2026-07-14、`zenrin` を別リポジトリで管理していたためこれで実際に削除する事故が発生した（GCS のオブジェクトバージョニングからソースを回収して復旧）。
再発防止として両関数を `functions/` に同居させてある。**`functions/` から関数を消さないこと。** 個別にデプロイしたい場合は必ず名指しする:

```
firebase deploy --only functions:youto     # 単体デプロイ（他を消さない）
firebase deploy --only functions           # 全関数（※使わない：関数は必ず名指しで deploy する。意図しない関数まで上がる・ローカルに無い関数が消えるため）
```

**APIキーは Secret Manager に置く。コードに書かない**（このリポジトリは Public）:

```
firebase functions:secrets:set ZENRIN_KEY      # ZENRIN Web API
firebase functions:secrets:set REINFOLIB_KEY   # 不動産情報ライブラリ（XKT002）
```

※ `functions:secrets:set` の入力プロンプトは**エコーバックしない**（打っても画面に出ない）。コマンド行にキーを続けて書かないこと。

### ZENRIN 検証／本番の切替（2026-11 実装）

- 接続先とキーの選択は `functions/index.js` 先頭の設定ブロック（`ZENRIN_ENV` / `ZENRIN_PROD_JS_KEY_SET`）**1か所だけ**で決まる。HTML に ZENRIN のホスト・キーは書かない。
- 地図ローダーURL（キー入り）はログイン後に `zenrin?type=config` で受け取る。地番図（bluemap）・住所検索も `zenrin` プロキシ経由（`type=bluemap` / `type=addr`）。
- **本番のキーは1本で、JS用・Web用を共用している**（本番コンソールのチャネルは「一般チャネル」1つ・`ZENRIN_PROD_JS_KEY_SET = false`）。
  このため、**ログイン済みのブラウザには type=config 経由でこのキーが渡る**。リファラ認証はかけているが、リファラは偽装できるため防御は限定的。本番コンソールの「利用PV数確認」で不自然な増加がないかを見る。
  「Web用キーはブラウザへ返さない」は、JS用を別キーにした（`ZENRIN_PROD_JS_KEY_SET = true`）場合だけ成り立つ。
- 本番コンソールのリファラは **末尾スラッシュあり** で登録：`https://inuishingo.github.io/`（常時）。
  localhost で確認するときだけ `http://localhost:8000/` を足し、終わったら外す。
- `zenrin` は全 type で Firebase ID トークン必須（無効なら 401、ZENRIN へは投げない）。
- **Functions を先に deploy してから HTML を push する**（HTML は新しい type を前提にしているため逆順だと地図が出ない）。
- deploy 前の localhost 確認：`index.html?zenrinEmu=1`（zenrin だけエミュレータ）／`admin.html?emu=1`（docs/local-dev.md）。

- 本番用 Secret（`ZENRIN_PROD_KEY` / `ZENRIN_PROD_JS_KEY`）は**設定が prod のときだけ `defineSecret` で宣言**される。
  未登録の Secret を宣言すると deploy が「Enter a value for ...」で止まるため（2026-11-27 に発生）。
  → **必ず「secrets:set（登録）→ 設定を prod に変更 → deploy」の順**。登録前に prod にして deploy しないこと。

**本番切替（2026-12 実施済み）**：キー共用のため `ZENRIN_PROD_KEY` だけ登録 → `ZENRIN_ENV = "prod"` → 乾が deploy。
deploy：`firebase deploy --only functions:zenrin,functions:areaPolygon --project housemarket-map`（関数の削除確認が出たら No）

> `areaPolygon` は**管理者認証あり**（`requireFirebaseAdmin`：IDトークン無し・無効→401／`admins/{uid}` 無し→403。
> 通らなければ ZENRIN へは投げない）。`zenrin` と同じく `ZENRIN_ENV` を共用するので、deploy すると同じ接続先に繋がる。
> admin.html の3か所（大字の件数確認・大字の取込・市区町村界の取込）は `zenrinAuthHeaders()` を付けて呼ぶ。

**切り戻し（不具合時・乾が実行）**
1. `ZENRIN_ENV = "test"` に戻す
2. deploy：`firebase deploy --only functions:zenrin,functions:areaPolygon --project housemarket-map`
※ 検証用 Secret `ZENRIN_KEY` は切り戻し用に消さずに残す。

**後で JS用キーを分ける場合**：`firebase functions:secrets:set ZENRIN_PROD_JS_KEY` → `ZENRIN_PROD_JS_KEY_SET = true` → 上と同じコマンドで deploy。

## 【未実装・要件メモ】グリッド アーカイブ機能

目的：1年サイクルの再調査時に、過去の調査済みグリッドをエリア単位/日付単位で一斉に「現役表示から外す」。ただし調査履歴はデータとして残す（復元可能）。

設計方針：
- survey_grids に status フィールド追加：active（表示）/ archived（非表示・記録保持）
- 「解除」は削除ではなく active→archived への変更
- 地図の青塗りは status=active のマスのみ

機能：
A. 範囲アーカイブ（管理画面）：範囲選択モード→矩形ドラッグ→中のactiveマスを選択→「N件をアーカイブしますか？」確認ダイアログ（件数表示）→OKで一括archived化
B. 日付アーカイブ（管理画面）：「指定日以前に調査したマスをアーカイブ」→該当件数表示→確認→一括archived化
C. 復元（保険）：アーカイブ済みを見る履歴表示モード→個別/範囲で archived→active に戻せる

注意：
- 一括操作は必ず件数表示＋確認ダイアログ（誤操作防止）
- status未設定の既存マスはactive扱いで後方互換（フィールド無し＝active と解釈。これをやらないと既存の塗りが全部消えて見える事故になる）
- 別ブランチ（feature/grid-archive）で実装、グリッド本体の本番安定を確認後に着手

## legacy_keys / legacy_towns（冊子照合・2026-12 追加）

DM送付済みリスト（2025/1/23〜2026/11/19・91便。冊子時代の79便＋2026/8/20以降の12便）を、admin.html の Excel 出力の「冊子照合」列（既存13列の後ろ）で自動照合するためのデータ。
- 元データ：社内共有フォルダの「送信済データ」（`DMN<yyyymmdd>` フォルダ×CP932 CSV。パスは `load_legacy_keys.py` の `SRC`。**読むだけ・書き込み禁止**）。冊子時代の79便は `Downloads\空家リスト` の CSV と同一
- `legacy_keys/{市区町村コード|町名|地番}`：`dates[]`（送付日）・`latest`・`bookletIds[]`（冊子の物件No.7桁＝DMシステムの物件No.）・`muni`・`code`・`town`・`chiban`・`oyaKey`（`code|town|親番`）・`kinds`・`srcRows`。107,700件（2026-12-08 v2 投入）
- `legacy_towns/{市区町村コード}`：`code`・`muni`・`towns[]`（小字の有無ゆれの前方一致用）。73件
- doc ID の `/` は `%2F`、`%` は `%25` に置換（現データでは該当0件）。**所有者名・送付先住所は持たない**
- rules：read は isAdmin のみ、write は全員不可。投入・再投入は `scripts/legacy_match/load_legacy_keys.py`（REST＋refresh token・既定 dry-run・`--commit` で上書き投入）。元データ・中間ファイルは repo に置かない（public）
- 便が増えたら同じスクリプトを PowerShell から流し直す（Git Bash だと UNC パスが崩れる）。**毎回 全便から作り直して全件上書き**（追加分だけ書くと既存キーの送付日・No.が欠ける）。`--compare <前回dump> --dump <今回dump>` で増分を確認してから `--commit`。dump は住所入りなので repo の外に置く（v1/v2 の控えは `Downloads\legacy_backup\`・SHA256SUMS.txt 付き）
- スクリプトは書き込み（set）だけで削除はしない。前回にあって今回無いキーが出たら、別途消すかを判断する（v2 では 0 件）
- 正規化は `scripts/legacy_match/legacy_norm.py` と admin.html の `LEGACY_NORM BEGIN〜END` が**同じキーを出す必要がある**。片方を直したら `parity_test.py` を流す（全ピン＋境目ケース）
- 市区町村の判定は「郡を外す前」に一度当て、当たらないときだけ「〜郡」を外して当て直す（先に外すと「鈴鹿市郡山町」が「鈴鹿市郡」ごと削れて判定不可になる。2026-12 修正）
- 町名は元 CSV の表記どおりに持つ（直さない）。元データ側の誤記（例：春日井市「宮宮町」。ZENRIN に該当の町名が無く、宮町宮町の誤記とみられる）は一致しないので空欄になる
- 列の値：完全一致＝`取得済み（YYYY/MM/DD送付・No.XXXXXXX）`（最新送付日から3年超は `再取得目安（…）`）／親番一致・枝番違い＝`要確認（枝番違い・No.XXXXXXX：相手の地番）`（No.が複数なら `No.XXXXXXX 他N件`）／一致なし＝空欄／地番が数字でない等＝`照合不可（地番なし|市区町村不明）`／読込失敗＝`照合できず`（出力は止めない）。親番±2 は偶然一致が多いので使わない
- 町名は完全一致が無いとき前方一致（小字の有無ゆれ）で探す。地番が完全一致しても、合った町名が**すべてピンの町名より長い**（ピンに小字が無く、リスト側にだけ小字がある）ときは、別の小字の同じ地番の可能性があるので `要確認（町名違い・No.XXXXXXX：相手の町名と地番）` にする（相手は3筆まで・超えたら「…」）。ピンと同じ町名・リストのほうが短い町名の一致が1つでもあれば、そちらだけで取得済み／再取得目安を出す。候補の町名の数は条件に使わない
- 後で第0周ピン作成（D便）の元データにも使う

## survey_grids（調査グリッド）スキーマ

固定250mメッシュの調査済みマス。`index.html` の `toggleGridCell` が set/delete。doc ID = `G_{row}_{col}`。
- メッシュ定義：原点 `lat0=35.00 / lng0=136.80`、`sizeM=250`、`refLat=35.2`、`gridVersion="v1-250m"`。`gridCellCenter(row,col)` で中心復元可。
- フィールド：`gridId / row / col / surveyedDate / surveyedBy(email) / recordedAt / branch / gridVersion`。
- 「存在＝現周回で調査済み」。周回リセット(C-2)ではマスを**削除**する（薄く残さない・surveyRoundは持たせない）。
- 塗り色は担当者色（`staffColor(surveyedBy)` = `displayNames[email].order` → STAFF_PALETTE）。ピンのラベル色とは別系統。

## タイムカード（T-1・2026-12 追加／2027-01-01 から本番運用）

アルバイト調査員の打刻。**HM Cloud の給与計算がサーバー権限で直接読む**ので、コレクション名・項目を変えるときは先に HM Cloud 側へ知らせる。仕様書の正本は claude.ai の Doc「空家MAP タイムカード機能 仕様検討」。
- 打刻区分 `displayNames/{email}.punchType`：`office`（事務所打刻・範囲判定あり）／`direct`（直行・場所を記録するだけ）／`none`・未設定（打刻なし＝画面もピン登録も従来どおり）。変えられるのは自店の管理者だけ（rules）
- `time_punches`：`email`(小文字)・`uid`・`branch`・`workDate`(JST・出勤の日を休憩/戻り/退勤が引き継ぐ)・`type`(in/break_start/break_end/out)・`at`(serverTimestamp)・`clientAt`・`offline`・`geo`({lat,lng,accuracyM}|null)・`inArea`(true/false/null)・`mode`・`source`(app/admin)・`reason`。source:admin は `by`・`createdAt` も持つ
- `time_punch_fixes`：`email`・`branch`・`workDate`・`action`(void/add/noBreak)・`target`・`type`・`at`・`reason`(必須)・`by`・`createdAt`。本人は自分の打刻の void を at から60秒以内だけ作れる
- **両方とも update/delete は管理者も含めて不可**（労働時間の記録）。直しは fix を足す
- `punch_sites/{branch}`：`{lat, lng, radiusM}`＋任意で `points:[{name, lat, lng, radiusM}]`（事務所＋駐車場など打刻できる場所が複数あるとき。2026-12-18〜）。`points` があればどれか1か所で範囲内なら範囲内・範囲外の画面にはいちばん近い場所までの距離を出す（points ありは「事務所・駐車場から約○m」、無しは「事務所から約○m」）。無ければ `lat/lng/radiusM` の1か所で判定（京都）。`lat/lng/radiusM` は古いアプリが読むので `points` を足しても消さない。rules の `hasOnly` は `points` を許していないので、書くのは REST（管理者権限）から。office の人だけ距離で判定。**office は範囲内（`inArea:true`）以外は理由必須**（範囲外＝`inArea:false`／位置が取れない・打刻場所が読めない＝`inArea:null`。rules でも強制）。ただし判定するのは**出勤・退勤だけ**で、休憩・戻りは現地で押すので office でも判定せず位置だけ記録（`inArea:null`・理由不要。2026-12-17〜）。direct は判定せず理由も不要
- `offline:true` の打刻は `at` がサーバー到着時刻なので、時刻は `clientAt` を使う（index.html の表示もそうしている）
- 給与・休憩控除・残業の計算はここに置かない（HM Cloud の仕事）。時給・給与額などお金の情報はコードにもデータにも入れない（public）
- 日またぎ：出勤した翌日の 5:00（JST）までは同じ勤務
- 再出勤：退勤のあと同じ勤務日にもう一度出勤できる（理由必須・前の退勤は消さない）。その日の最初の出勤だけ doc ID を `in_{uid}_{workDate}` に固定し、rules は「理由なしの in はこの ID のときだけ」と強制する（add-only なので1日1回）。60秒以内に最初の出勤を取り消したあとの出勤も理由が要る。1日に出勤〜退勤の組が複数ある日は、組ごとに足して計算する（HM Cloud 側）
- 打刻直後の「取り消し」トーストは10秒で消え、60秒まではバーの小さい「取り消し」から取り消せる
- 管理画面の「🕒 勤怠」（T-2b・読むだけ）：月×人の一覧と CSV（UTF-8 BOM・1行1日・ピンだけの日は出さない。CSV は人が見る用の9列「氏名,日付,曜日,出勤,退勤,休憩（打刻）,拘束時間,注意,修正理由」で、出すのはその月に打刻（取込・修正を含む）がある人だけ・テスト用（メールの@の前に test／名前がテスト〜）は出さない・名簿の order 順・氏名は名簿の空白を全角1つにそろえるだけ）。自店だけ、拠点の切替はオーナーのみ。修正（void/add/noBreak）は反映後の値で出し、本人の取り消しは「本人取消」、それ以外は「修正あり」。offline の打刻は「圏外」の印（画面だけ。CSV には出さない）。純ロジックは admin.html の `T-2 勤怠 純ロジック` の範囲で、`node scripts/verify-t2-attendance.mjs` で検証
- 勤怠の修正（T-2c）：一覧の「修正」から取消（void）・追加（add）・休憩なし（noBreak）を time_punch_fixes に足す（理由必須・time_punches は触らない）。rules：修正も管理者が足す打刻も**その店の管理者だけ**（全店扱いでも他店は不可）。void の相手は同じ人・店・勤務日の打刻か add の修正だけ、add・noBreak の相手はその店の人だけ、add の時刻は勤務日の 0:00〜翌日 5:00（JST）
- アルリットからの取り込み（2026-12 並走分）：`source:'arlit'`・ID `arlit_{uid}_{workDate}_{type}`・geo/inArea は null。勤怠の一覧では区分「アルリット」で位置の印を付けない。HM Cloud は給与に使わない（12月の給与はアルリット）。取り込み・取り消しは `scripts/import-arlit.mjs`（既定 dry-run・元データ CSV はリポジトリの外）。12/1〜12/11 の48件を 2026-12-12 に投入済み
- 検証：`node scripts/verify-t1-punch.mjs`（純ロジック＋ルール。エミュレータ起動中）。index.html は `?emu=1` でエミュレータ確認（docs/local-dev.md 3-1）

## シフト（S-1・2026-12 追加／2027年2月分から名古屋で運用）

紙のシフト表（日付×号車×時間）の置き換え。社有車の予約表を兼ねるので、**車の二重予約を防ぐのが最重要**。
- `shifts/{日付}_{メール}`：`branch・date・email(小文字)・mode(office/direct)・car(号車ID|null)・start・end("HH:MM")・by・updatedAt`。1人1日1件は doc ID で決まる
- `shift_slots/{店}_{日付}_{号車}`：`branch・date・car・email`。1台1日1人の札。**本体と札は必ず同じ書き込みでそろえる**（rules で強制：札だけの作成・削除は拒否、札の update は管理者も含めて不可＝同時登録は後から届いた方が丸ごと失敗）
- `shift_config/{店}`：`openFrom`（受付開始日）・`closedDays[]`（受付しない日）・`cars{id:{label, order, preferred(優先する人のメール), retired, retiredAt, stops[{from,to,memo}], stopDays[]}}`。`stopDays` は stops を日付に展開したもの（ルールは期間を順に調べられない）。**この doc が無い店は誰も登録できない**（京都）
- 調査員（index.html・打刻区分 office/direct かつ `SHIFT_BRANCHES` の店）：基準の月とその翌月（基準の月＝当月と受付開始日の月のうち遅い方。受付開始 1/1 なら12月中から1月・2月）・前日まで・受付開始日以降・受付する日・停止日/使用終了でない車。direct は号車なし、office は号車必須。取消は前日まで。当日は「店に連絡」
- 優先する人（5号車＝奥山さん）は「優先」であって専用ではない。ほかの調査員も登録できる。調査員の画面では「5号車」とだけ出して号車の順に並べ、優先する人が開いたときだけ空いていれば最初から選んだ状態にする（ほかの人は未選択から）
- 管理者（admin.html）：自店（全店扱いは全店）。代理は日付の制限なし・停止日/受付しない日も可・使用終了の車は不可。新しい代理登録は office/direct の人だけ、変更・取消は相手の打刻区分に関係なくできる（退職・区分変更で車が埋まったままにならないように）
- 書き込みは index.html／admin.html ともトランザクション。サーバーで確定してから「登録しました」。電波が無い・15秒で確定しない → 「登録できていません」で、後から自動では送らない
- テスト用アカウント（勤怠と同じ判定）の登録は管理画面の表と印刷に出さない（件数だけ出す）。印刷は A3 横1枚（6週の月でも）。印刷だけ別の作り（`shPreparePrint`）：号車＋直行（最低1行）の行をマスの高さいっぱいに均等に割り、名前の文字はその月で「はみ出さない一番大きい大きさ」を実際に並べて測って決める（1行／時間を下に出す2行の大きい方）。登録が無い所は空白（手書き用）、受付しない日は「受付なし」、停止中の車は「停止」
- 検証：`node scripts/verify-s1-shift.mjs`（純ロジック＋ルール。エミュレータ起動中・最初に全データを消す）。画面の確認用ダミーは `node scripts/seed-shift-emu.mjs`（Auth＋Firestore エミュレータ）→ `index.html?emu=1&authEmu=1`／`admin.html?emu=1&authEmu=1`
- やらないこと（S-1）：予定と打刻の突き合わせ・承認・通知・社員/事務員のシフト

## 【C-3 保留・申し送り】survey_grids への areaCode 付与

C-2（エリア別の周回リセット）にはグリッドの市区町村判定が要る。当初 ZENRIN reverse（ピンと同一経路）で
セル中心を判定しようとしたが**却下**。理由と方針：
- **ZENRIN reverse ではグリッドの areaCode を判定できない**。セル中心が道路・河川・畑・水面に落ちると
  住所が返らず、実測で **1045件中 439件(42%)が null**（四半点サンプリングでも約26%残存）。再試行でも復活せず**真の hit:0**。
  原因は「住所で市区町村を判定していること」——道路や河川に住所は無いが行政区域は存在する。
- **採用方針（別セッションで実装）**：国土数値情報 行政区域データ（N03）の市区町村ポリゴンに対し、
  セル中心を **point-in-polygon 判定**。null が原理的に発生せず ZENRIN も叩かない（無課金）。
  着手時にまず **N03 の JIS5桁コードがピン側 areaCode（ZENRIN `address_code2+3`）と同一体系**であることを実証する
  （名古屋市港区=23111 / 四日市市=24202 / 菰野町=24341 / 京都市伏見区=26109）。
- dry-run 実績（2026-07・参考CSV `C:\Users\user\Documents\grid_backfill_dryrun.csv`）：areaCode取得606 / null439。
  整合性ゲート 49/50一致。不一致1件は市境（`G_5_-51`：中心=川越町24344 / セル内のピン=四日市市24202）で仕様どおりの正しい挙動
  （グリッドはセル中心で帰属、ピンはピン座標で帰属）。
- C-3で入れたグリッド側コード（`resolveGridArea`・reverse後追い保存・`grid_area_cache` コレクション/rules）は**ロールバック済み**。
  ピン側の `fetchReverseItem` / `areaFromReverseItem` 共有ヘルパーと `reverseGeocode` の pendingAreaCode リセットは改善として残置。
- C-2 でグリッドを削除する際、将来 areaCode キャッシュを導入する場合はそれを一緒に消さないこと（消すと再判定コスト再発）。
