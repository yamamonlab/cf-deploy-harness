# cf-deploy-harness 設計書 (v0.2)

作成日: 2026-10-17。Cloudflare の仕様と料金は変わるので、§7 の「未確認」を潰すたびに日付を付けて直す。

## 1. 目的

個人開発で作ったもの（Web サイト、PoC アプリ、ブラウザゲーム、ノベルゲーム、今後増える公開物）を、
**Cloudflare の無料枠から出ない形で、公開・限定公開する**ための共通ハーネス。

デプロイそのものは `wrangler deploy` 1 回で済む。このハーネスが担うのは次の 2 点だけで、速さは目的にしない。

1. **費用の入口を構造で塞ぐ。** 有料の契約や、上限なしで課金される機能を、デプロイ前に機械的に止める（fail-closed）
2. **限定公開が本当に閉じていることを確かめる。** Access の設定漏れで、限定のつもりのものを公開してしまう事故を止める

前提にした事故事例と「止まる無料」の考え方は、Biz-Terrace.ai サイトの `docs/cost-safety.md` を正本として参照する（ここに再掲しない）。

## 2. アカウント方針

### 2.1 前提: カードを登録したアカウントを使う

Zero Trust（Access）の無料プランは、申し込みに支払い方法の登録が必要。限定公開に Access を使う以上、
**カードを登録したアカウントで運用する**ことを前提にする。

カードがあっても、次の状態なら請求は来ない。

- 契約が Workers Free と Zero Trust の無料プラン（Billing 画面の表記は Teams Free）だけ（Workers Paid、R2 などを足していない）
- Workers Free は 1 日の上限（リクエスト 10 万回など）を超えるとエラーで止まり、0:00 UTC に戻る
- Access の無料枠は 50 人。超えると認証が止まる（請求には切り替わらない、と Biz-Terrace 側で確認済み）

つまり「カードを外す」ではなく、**「有料の契約を足す操作を通さない」**ことで止まる無料を保つ。
その役割を §4 の preflight が持つ。

### 2.2 限定公開は Zero Trust（Access）一本にする（2026-10-17 決定）

限定公開の手段は Cloudflare Access だけにする。Worker で認証を自作する案は採らない。
メールアドレスで許可する人を絞れ、アプリのコードに手を入れずに済み、50 人まで無料だから。

検討して採らなかった案（判断の記録）:

| 案 | 採らない理由 |
|---|---|
| Worker で Basic 認証（共有パスワード / 人ごとのパスワード） | 認証の自作になる。静的アセットにも Worker を通す必要があり（`run_worker_first`）、全リクエストが Workers の 1 日 10 万回の上限を消費する |
| IP アドレスの許可リスト（Worker / WAF のカスタムルール） | 自宅やスマホの IP は変わり、モバイル回線は大勢で共有される。相手の IP を集める運用も重い |
| メールアドレスの許可リストを Worker で自作（ログインリンク、OAuth） | 本人確認を自作することになり、Access の作り直しになる |
| 推測できない URL + `noindex` | URL が漏れたら終わり。限定公開とは呼ばない |

Access の 50 人を超えそうになったら、その時点で Zero Trust の有料プランか別の方法を判断する（§2.3 で人数を見る）。

### 2.3 権限と通知（運用で守ること）

- 請求と契約を変えられる権限（Super Administrator、Billing）を持つのは自分だけにする
- Cloudflare → Notifications で請求の通知を設定する（止める仕組みではなく、気づくため）
- 半年に 1 回、Billing → Subscriptions が Workers Free と Teams Free（Zero Trust の無料プラン）だけであることを目視で確かめ、[`docs/ledger.md`](ledger.md) に日付を書く
- 同じ時に、Zero Trust の利用ユーザー数が 40 人（無料枠 50 人の 80%）を超えていないか確かめる。超えると認証が止まり、限定公開の作品に誰も入れなくなる

### 2.4 公開台帳（`docs/ledger.md`）

公開中のプロジェクトと §2.3 の確認を記録する。v0.3 はこれを実リソースと突き合わせ、台帳にないもの・期限切れを報告する。
形式は `src/ledger.mjs` が検査し、`npm test` で崩れを止める。見出しと列名は変えない。

| 表（見出し） | 列 | 値 |
|---|---|---|
| 公開中のプロジェクト | `name` / `profile` / `visibility` / `expires` / `repository` / `published` | `cf-publish.json` と同じ値。`expires` はなければ `-`（`dynamic` は必須）。`repository` は `owner/repo`、`published` は初回の公開日 |
| 契約の確認記録 | `checked` / `zeroTrustUsers` | 確認日（古い順）と Zero Trust の利用ユーザー数（0〜50）。最新が 40 人を超えたら警告 |

- 公開・期限の延長をしたら同じ変更で行を足す・直す。Cloudflare から削除したら行を消す（履歴は git に残る）
- 自由記述の列は作らない。表の外も決まった見出しと説明文だけで、それ以外の行は `npm test` が止める。ホスト名、URL、アカウント ID、トークン、Cookie、メールアドレス、限定公開の中身を台帳に入れないため

## 3. 公開物の分類（プロファイル）

公開物は、**配信の形（profile）**と**公開範囲（visibility）**の 2 軸で分類する。各プロジェクトのルートに置く
`cf-publish.json` で宣言する。

### 3.1 profile

| profile | 例 | Worker のコード | 使ってよいバインディング | 主な検査 |
|---|---|---|---|---|
| `static` | LP、ドキュメント、ハンズオン資料、ポートフォリオ | なし（静的アセットのみ） | なし | アセット上限、`_worker.js` の混入 |
| `game` | ブラウザゲーム、ノベルゲーム | なし（静的アセットのみ） | なし | アセット上限（画像・音声が多い）、CSP ヘッダー必須 |
| `dynamic` | D1 や AI を使う PoC アプリ | あり（`main`） | D1、KV、Workers AI、Rate Limiting、環境変数、シークレット | 期限（`expires`）必須、禁止バインディング、`ratelimits` の形 |

- 配信は **Workers の Static Assets** に揃える（Cloudflare の推奨が Pages から移っているため。novel-harness の `DEPLOY_CLOUDFLARE.md` と同じ判断）。既存の Biz-Terrace サイト（Pages）は動かさない
- 静的アセットへのリクエストは、Workers の無料プランでも**無料・無制限**（Worker のコードを通らない限り）
- `game` と `static` は検査内容がほぼ同じだが、アセットの上限に当たりやすいのは `game` なので分けておく。ヘッダー検査（v0.2）で差が出る

#### Rate Limiting バインディング（`ratelimits`、2026-12-08 に `dynamic` へ追加）

公開するアプリ自身を総当たりや連打から守るために使う。費用の面で許可してよいと判断した根拠は次のとおり。

- バインディングは保存領域を持たず、`limit` と `period` だけの固定のカウンター。`period` は `10` か `60` のどちらか（[Rate Limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)、2026-12-08 確認）
- Workers の料金ページに Rate Limiting の課金メーターは載っていない。無料プランには超過料金がない（[Pricing](https://developers.cloudflare.com/workers/platform/pricing/)、2026-12-08 確認）
- `limit()` は Worker の実行の中で呼ばれるので、上限は Worker のリクエスト数（無料プランは 1 日 10 万）に含まれる。超えるとエラー 1027 で止まり、請求にはならない（[Limits](https://developers.cloudflare.com/workers/platform/limits/)、2026-12-08 確認）
- 2025-09-19 に GA（[changelog](https://developers.cloudflare.com/changelog/2025-09-19-ratelimit-workers-ga/)）。wrangler 4.36.0 以上が必要

preflight は `ratelimits` の各要素のキー（`name`、`namespace_id`、`simple`）と `simple` のキー（`limit`、`period`）も許可リストで確かめ、`period` が 10 / 60 以外なら止める。
無料プランで使えることを明記した公式の記述は見つけられなかった（§7）。

### 3.2 visibility

| visibility | 意味 | 追加の検査 |
|---|---|---|
| `public` | 誰でも見られる | なし |
| `limited` | Access で許可した人だけ | `access.hostnames` 必須。プレビュー URL の無効化。静的アセットは `Cache-Control: no-store`。デプロイ後に `verify-access` で閉じていることを確認 |

### 3.3 禁止（どの profile でも、既定で止める）

| 機能 | 理由 |
|---|---|
| R2 | 無料枠を超えると止まらず従量課金（2026-10-17 に料金ページで確認）。有効化の手順は §7 で未確認 |
| Queues、Durable Objects、Workflows、Hyperdrive、Vectorize、Browser Rendering ほか | 一部は無料プランでも使えるようになった可能性がある（§7）。ただし Queues と Durable Objects には暴走の事例があり、v0.1 では止める。必要になったら、上限超過時に止まることを確かめてから許可リストに足す |
| Workers for Platforms（dispatch namespace） | 有料の契約 |
| `usage_model`、`limits`、`placement` などのプラン依存設定 | 有料プランの機能 |
| `static` / `game` での `main`（Worker のコード） | 静的配信の範囲から出る。出たいなら `dynamic` に変える |
| Cron Triggers | 呼び出し回数の見積もりが要る。v0.1 では止め、必要になったら判断する |

判定は**許可リスト方式**にする。wrangler 設定のトップレベルキーのうち、profile ごとに許可したもの以外はすべて止める。
新しい機能が wrangler に増えても、許可するまでは通らない。

### 3.4 ノベルゲームの素材を R2 に置かない

novel-harness の配信設計（`DEPLOY_CLOUDFLARE.md` §1）は、重い素材を R2 に置く案になっている。
R2 は無料枠（10 GB、Class A 100 万回、Class B 1,000 万回）を超えると請求され、止まらない。この方針では使わない。

代わりに、素材も Worker の Static Assets に同梱する。Workers Free の上限は次のとおり。

- 1 バージョンあたり 20,000 ファイル
- 1 ファイルあたり 25 MiB

フルボイスのノベルゲームでもこの範囲に収まる見込み。ボイスは Opus / OGG で圧縮し、画像はアトラス化してファイル数を抑える。
上限の 80% を超えたら preflight が警告を出す。上限を超えたら止める。超えるほどの作品になったら、その時点で R2 か別アカウントを判断する。

## 4. 構成

```
cf-deploy-harness/
├── bin/cfh.mjs              … CLI の入口（依存ゼロ、Node 標準のみ）
├── src/
│   ├── manifest.mjs         … cf-publish.json の検証
│   ├── wrangler-config.mjs  … wrangler.jsonc / json の読み込み（toml は未対応として止める）
│   ├── build-output.mjs     … cf CLI のビルド出力の読み込みと、wrangler 設定の形への読み替え（§4.7）
│   ├── policy.mjs           … profile ごとの許可リストと禁止事項
│   ├── assets.mjs           … アセット上限の検査
│   ├── headers.mjs          … 静的アセットの CSP とキャッシュ設定の検査
│   ├── preflight.mjs        … 上記をまとめて判定
│   ├── reconcile.mjs        … 台帳とオペレーターが用意した実リソース一覧の照合
│   └── access.mjs           … 限定公開が閉じているかの検証
├── templates/               … 各 profile の cf-publish.json の雛形
├── tests/                   … node:test
└── docs/DESIGN.md           … 本書
```

依存パッケージを入れない。デプロイ前の必須ガードは `node_modules` なしで動く必要があるため。

### 4.1 `cf-publish.json`

```json
{
  "name": "yoake-no-shuhasu",
  "profile": "game",
  "visibility": "limited",
  "expires": "2026-12-31",
  "access": {
    "hostnames": ["yoake-no-shuhasu.example.workers.dev"]
  }
}
```

| キー | 必須 | 内容 |
|---|---|---|
| `name` | ○ | wrangler 設定の `name` と一致させる |
| `profile` | ○ | `static` / `game` / `dynamic` |
| `visibility` | ○ | `public` / `limited` |
| `expires` | `dynamic` は必須 | `YYYY-MM-DD`。過ぎたら preflight が止める（R5「実験は期限を決めて消す」の機械化） |
| `access.hostnames` | `limited` は必須 | Access で保護しているホスト名。`verify-access` が使う |
| `access.probePaths` | 任意 | 検証するパス。既定は `/`、`/index.html`、存在しないパス 1 つ |

### 4.2 `cfh preflight`

デプロイの直前に実行する。1 つでも ERROR があれば終了コード 1。

1. `cf-publish.json` を検証する（未知のキーも ERROR）
2. wrangler 設定を読み、`name` の一致を確かめる。`cloudflare.config.ts` があるプロジェクトは、wrangler 設定の代わりに cf のビルド出力を読む（§4.7）
3. トップレベルキーを profile の許可リストと照合する（§3.3）
4. `limited` のとき:
   - `preview_urls` が `false` であること（バージョンごとのプレビュー URL は別ホスト名になり、Access の保護から漏れるため）
   - `workers_dev` が `false` でないなら、`<name>.<サブドメイン>.workers.dev` が `access.hostnames` に入っていること
   - `routes` の全ホスト名が `access.hostnames` に入っていること。ワイルドカード（`*.example.com/*`）とパス付き（`example.com/game/*`）のルートは止める。verify-access が宣言されたホストの決まったパスしか調べないため、宣言漏れやパス単位の保護は検証できない
5. アセットのディレクトリを走査し、ファイル数とサイズを上限と比べる。`_worker.js`（ファイル・ディレクトリとも）とシンボリックリンクの混入を止める。`assets.directory` は実体のパスでもプロジェクト内であることを確かめる
6. `expires` が過ぎている、または今日から 90 日より先なら止める（遠い期限は実質無期限になるため。続けるなら期限が来た時に延長する）
7. `.wrangler/deploy/config.json` があれば止める。wrangler はこれがあると生成済みの設定（Vite プラグインの出力など）でデプロイするため、検査した設定と食い違う
8. ビルド出力の `assets.directory/_headers` を検査する（§4.5）

### 4.3 `cfh verify-access`

デプロイの**前と後**に実行する。各ホスト名・各パスに、Cookie なしでリクエストを送る。

- 合格: リダイレクト（301 / 302 / 303 / 307 / 308）で、`Location` が `*.cloudflareaccess.com` を指す
- 不合格: `200` など、中身が返ってくる。それ以外の応答も、Access の保護と確認できないので不合格にする

本文は読まない（限定公開の中身をログに出さないため）。Access が非ブラウザのリクエストに 302 を返すかは未確認（§7）。
401 / 403 が返る場合は誤って不合格になるが、すり抜けにはならない。

### 4.4 `cfh deploy`

`cfh deploy [dir] [--manifest <path>] [--first] [-- <wrangler args>]`。
preflight が不合格なら停止する。limited は前後に verify-access を実行し、public は省略を表示する。
`--first` は初回の事前検証だけを省略する。事後検証が不合格なら直ちに Worker を停止・削除するよう警告する。
各ステップを表示し、合格は 0、検査・wrangler の失敗は 1、引数拒否は 2。`--json` / `--host` は使えない。
wrangler はプロジェクトの `node_modules/.bin/wrangler` を優先し、なければ PATH から実行する。
`deploy --config <検査済み設定の絶対パス>` をプロジェクトのディレクトリで、shell なし・標準入出力継承で実行する。
作成・削除などのサブコマンドは実行しない。

`cloudflare.config.ts` があるプロジェクトでは、`cf build` → preflight → 事前検証 → `cf deploy --prebuilt --no-provision` → 事後検証の 5 段にする（§4.7）。
cf もプロジェクトの `node_modules/.bin/cf` を優先する。`--` 以降の許可リストは wrangler と同じ。

### 4.5 静的アセットのヘッダー検査（v0.2）

Cloudflare の [Workers Static Assets: Headers](https://developers.cloudflare.com/workers/static-assets/headers/)
（2026-11-21 確認）に従い、ビルド済みの `assets.directory` 直下にある `_headers` だけを読む。
パスまたはポートなしの HTTPS URL の下に、インデントしてヘッダーを書く。
[Cloudflare のパーサー](https://github.com/cloudflare/workers-sdk/blob/main/packages/workers-shared/utils/configuration/parseHeaders.ts)
（2026-11-21 確認）と同様に、URL パターンはインデントされていても新しいルールとして扱う。
非コメント行は 2,000 文字、
ルールは 100 件まで。読めないファイルや判定できない構文はエラーにする。URL パターンの重複や、
CSP / Cache-Control 値にマッチした URL の一部を代入する構文はハーネスでは許可しない。

- **CSP**: `game` は全ホストの `/*` で強制の `Content-Security-Policy` が必須。Report-Only は代わりにならない。
  他の profile も、強制 CSP を書いたときは同じ検査をする。CSP の削除は不可。
  Cloudflare の [アプリ保護例](https://developers.cloudflare.com/workers/static-assets/headers/#harden-security-for-an-application)
  と [CSP の仕様](https://www.w3.org/TR/CSP3/#directives)（2026-11-21 確認）を踏まえたハーネスの方針として、
  `default-src` または `script-src` を必須にし、これらと `script-src-elem` / `script-src-attr` のソースは
  `'self'`、`'none'`、SHA ハッシュ、ワイルドカードのない HTTPS ソースに限る。
  CSP 全体やゲームの動作は検証しない。
- **公開のキャッシュ**: 未指定なら Cloudflare の既定（通常は `public, max-age=0, must-revalidate`）。
  指定する場合は [Origin Cache Control](https://developers.cloudflare.com/cache/concepts/cache-control/)
  （2026-11-21 確認）で説明されるディレクティブの一部を許可し、非整数の TTL、重複、矛盾する指定を止める。
  Cloudflare は重なるルールの値を結合するため、固定パス部分で重ならないと判断できないときは止める。
  意図的な上書きは、後のルール内で `! Cache-Control`、次に `Cache-Control` を指定する。
  `immutable` には正の `max-age` が必要。Cloudflare の例と同じく、更新時に URL が変わるアセットだけに使う。
  公開範囲を問わず、[Cache-Control より優先されうる CDN 用ヘッダー](https://developers.cloudflare.com/cache/concepts/cdn-cache-control/#header-precedence)
  （2026-11-21 確認）は未対応として止める。
- **限定公開のキャッシュ**: Cloudflare の既定と違い、ブラウザーや共有キャッシュに保存させないため、
  静的アセットがあれば `/*` に `Cache-Control: no-store`（`private` の併記可）が必須。
  異なる値への上書きや削除は不可。公開プロジェクトのうち `game` 以外は `_headers` がなくてもよい。

この検査は静的アセットの設定に限る。Cloudflare の仕様上、Worker コードが生成する応答に
`_headers` は適用されない。Worker の応答やダッシュボードの Cache Rules は別途確認し、
限定公開では引き続き `verify-access` を実行する。

### 4.6 `cfh reconcile`（v0.3）

`cfh reconcile [dir] --resources <file> [--ledger <path>] [--manifest <path>]... [--json]`
で、台帳と実リソースを照合する。wrangler の実行や Cloudflare API 呼び出しは一切しない。
オペレーターが取得・変換した JSON 配列（Worker 名の文字列、または文字列の `name` を持つ
オブジェクト。`name` がない場合だけ `id`）を読む。他のフィールドは使わず、不正な項目は
0 始まりの index だけを報告する。ファイルの中身やホスト名をエラーに含めない。

既定の台帳はモジュールから解決したハーネス自身の `docs/ledger.md`。`--ledger` で置き換えられる。
形式は `parseLedger` で検証し、不正ならエラーとする（不正な値の再表示はしない）。
台帳にないリソースと期限切れはエラー、実リソースにない行は削除済みか確認する警告。
期限当日は有効で、今日より前なら「削除するか延長」と報告する。
`--manifest` は明示指定したものだけを dir 相対で読み、宣言の形式を検証してから
name の有無と profile / visibility / expires の一致を調べる。
manifest の過去の expires は形式検証で重ねてエラーにせず、台帳の期限と不一致の検査に任せる。
未来の期限は通常どおり 90 日以内である必要がある。
先頭の INFO にリソース・台帳行・manifest の件数を出す。終了コードは 0 = エラーなし（警告のみも含む）、
1 = findings / 読み込み・形式エラー、2 = usage。`--first` / `--host` は使えない。

### 4.7 cf CLI のプロジェクト（2026-12-09 追加）

Cloudflare CLI（`cf`）1.0 が 2026-12-08 に GA になり、wrangler に代わる既定の CLI になった。
cf の設定 `cloudflare.config.ts` は TypeScript で、`mode` による分岐などのロジックを持てるため、静的には読まない。
代わりに `cf build` が書く Build Output（`.cloudflare/output/v1/`）を検査する。
`cfh deploy` は同じ Build Output を `cf deploy --prebuilt` でアップロードするので、検査したものとデプロイするものが一致する。

- **対象の判定**: プロジェクト直下に `cloudflare.config.ts` があれば cf のプロジェクトとして扱う（cf のドキュメントが挙げる設定ファイル名はこれだけ）。
  `wrangler.jsonc` などが残っていても読まず、WARN を出す（wrangler deploy で使うと検査していない設定で公開されるため、cf でデプロイできたら消す）。
  `cloudflare.config.mts` などは cf のプロジェクトとして扱わない。wrangler 設定があればそれを検査し、なければ止まる
- **止めるもの（出力の形）**: Build Output がない、`cloudflare.config.ts` より古い（設定を直してビルドし直していない）、
  `buildContext.isPreview` が `false` でない（プレビュー用のビルド）。Build Output の公式の仕様が見つからないため、読み方を確かめたものだけを許す（fail-closed）:
  ルートの `config.json` のキーは `producer` / `buildContext`（その中は `isPreview` / `mode`）/ `settings`（その中は `accountId`。`cloudflare.config.ts` の `accountId` が記録される）、`.cloudflare/output/v1/` の中は `config.json` / `workers/`、
  `workers/` の中は本物のディレクトリの `default` が 1 つだけ（`cf deploy --prebuilt` は `--worker` がなければ default を出す。シンボリックリンクやファイルも数える）、
  `workers/default/` の中は `worker.config.json` / `assets/` / `bundle/`。それ以外があれば止める（`.DS_Store` も止まるので、消して cf build し直す）。
  `.cloudflare/` から出力の中まで、シンボリックリンクなど普通のファイルでもディレクトリでもないものがあれば止める（`assets/` の中は §4.2 の走査が止める）。
  リンクを許すと、検査の後にリンク先を差し替えても要約が変わらないため
- **読み替え**: `workers/default/worker.config.json` を wrangler 設定の形に読み替え、§4.2 と同じ許可リストで検査する

| Build Output | wrangler 設定 |
|---|---|
| `compatibilityDate` / `compatibilityFlags` / `workersDev` / `previewUrls` / `observability` | `compatibility_date` / `compatibility_flags` / `workers_dev` / `preview_urls` / `observability` |
| `assets.notFoundHandling` / `htmlHandling` / `runWorkerFirst` | `assets.not_found_handling` / `html_handling` / `run_worker_first` |
| `workers/default/assets/` | `assets.directory`（実際にアップロードするファイルを走査する。worker.config.json の値では決めない） |
| `manifest` または `bundle/`（Worker のコード） | `main`（static / game では止める） |
| `domains` の文字列 | `routes` の `custom_domain` |
| `triggers` の `type: "fetch"` の `pattern` / `zone` | `routes` の `pattern` / `zone_name`。それ以外の種類（cron など）は `triggers` として止める |
| `env` の `type`: `assets` / `text`・`json` / `d1` / `kv` / `ai` / `rate-limit` | `assets.binding` / `vars` / `d1_databases` / `kv_namespaces` / `ai` / `ratelimits`（`namespace` は `namespace_id`） |
| `env` の `type`: `r2` / `queue` / `durable-object` / `workflow` / `dispatch-namespace` / `hyperdrive` / `vectorize` / `browser` / `worker` / `secret` | 対応する wrangler のキー（`secret` は `secrets`、`worker` は `services`）。どれも許可リストにないので止まる |

  表にないキー（`cache`、`limits`、`placement`、`logpush`、`exports` など）は、`cf:` を付けた名前にして許可リスト外として止める。
  名前をそのまま残すと、worker.config.json に `preview_urls` や `routes` のような wrangler 名のキーを書くだけで許可リストに入ってしまうため（camelCase の値を snake_case で上書きできる）。
  `assets` の中の未知のキー（`directory`、`basePath` など）と、fetch トリガーの `pattern` / `zone` 以外のキーも同じ扱い。
  未知の `type` のバインディングは `<type> バインディング` というキーで止める。`domains` のオブジェクト形式（プレビュー向けの指定など）も、形の崩れたルートとして止める。
- **`cfh deploy`**: `cf build` を先に実行し、失敗したら止める（失敗したビルドは前回の出力を残すので、続けると古い出力を検査・デプロイする）。
  preflight の最初に出力の全ファイルのパス・種類・中身の要約（SHA-256）を取り、preflight の最後とアップロードの直前にもう一度計算して、違えば止める（検査中や事前検証の通信を待つ間の書き換えを防ぐ）。
  アップロードは `cf deploy --prebuilt --no-provision`。`--prebuilt` は Build Output をそのまま出し、`--no-provision` は ID のないバインディングのリソースを作らずに失敗させる。
  `--` 以降に渡せるのは wrangler と同じ `--message <値>` / `--tag <値>` / `--dry-run`。cf 1.0.0 の `cf deploy --help` で 3 つとも実在し、
  `--message dist` の `dist` を位置引数（assets-only のデプロイ先）ではなく値として読むことを確かめた（2026-12-09）。
  この確認は cf 1.0.0 でのもの。プロジェクトの cf を更新したら、この節の確認（出力の構成・対応表・引数の読み方）をやり直す。
  `--mode`、`--worker`、`--force`、`--secrets-file`、`--dispatch-namespace`、位置引数のディレクトリ（assets-only のデプロイになり、設定を経由しない）は、許可リスト外として拒否される
- **単体の `cfh preflight` の限界**: 古さの判定は `cloudflare.config.ts` と出力の `config.json` の更新時刻の比較だけで、import 先のファイルやソースの変更は見ない。
  単体の preflight の合格は「いまある出力」が許可リストに収まることだけを表す。デプロイは、直前に必ずビルドする `cfh deploy` を使う
- **project 側の準備**: `cf build` はフレームワークのビルドを実行するが、package.json の `build` は実行しない。
  静的ファイルを独自のスクリプトで作るプロジェクトは、`cfh deploy` の前にそのスクリプトを実行する

確認したこと（2026-12-09、cf 1.0.0 / wrangler 4.171.1）: 上の対応表と出力の構成は、各種バインディングを入れた試作プロジェクト、
assets-only のプロジェクト（`producer` が cf）、Wrangler バンドラーのプロジェクト（`producer` が wrangler）を `cf build` して得た出力で確かめた。
`--mode` を付けたビルドは `buildContext.mode` が記録され、mode で Worker 名を変えると `name` の照合で止まる。cf の公式ドキュメントに Build Output の仕様の記載は見つからなかったので、cf の更新で形が変わったら、この表とテストを直す。
`cf deploy --prebuilt --no-provision --dry-run` が通ることも確かめた。

## 5. デプロイの流れ

### 5.1 初回（新しいホスト名）

カスタムドメインの DNS は `wrangler deploy` が作り、workers.dev の Access も Worker ができてから設定する。
そのため、初回はデプロイ前に verify-access を実行しても必ず不合格になる。代わりに次の順にする。

```
Access アプリを先に作る            # カスタムドメインはホスト名を指定して、DNS がなくても先に作れる
  ↓
cfh deploy --first                # preflight → 事前検証省略 → wrangler → 事後検証
                                  # 不合格なら、その場で Worker を止めるか削除する
```

workers.dev で限定公開する場合は、Worker ができてから Access を有効にするまでの間、中身が見える。
初回は `workers_dev: false` でデプロイし、Access を有効にしてから `true` に戻すほうが安全。

### 5.2 2 回目以降

```
cfh deploy  # preflight → verify-access → wrangler deploy → verify-access
```

デプロイ前の verify-access は、Access の設定が外れていないことを確かめるため。

### 5.3 検査の前提（運用で守ること）

preflight が検査するのは、プロジェクトの `wrangler.jsonc` / `wrangler.json`、cf のプロジェクトでは Build Output だけ。次の使い方は検査をすり抜けるので、しない。

- `wrangler deploy --config <別のファイル>` / `--env <名前>` / `--assets` / `--route` での上書き
  （`--env` は Worker 名が `<name>-<env>` に変わり、その workers.dev が Access の対象から外れる）
- ダッシュボードからのバインディングやルートの追加
- cf のプロジェクトで、`cfh deploy` を通さずに `cf deploy`（ビルドし直すので、検査していない出力が出る）、`--mode`、`--worker`、`cf previews deploy` を使う

v0.2 の `cfh deploy` は検査済みファイルを `--config` に固定し、`--` 以降を許可リストで制限する。
cf のプロジェクトでは `--config` の代わりに、検査した Build Output を `--prebuilt` で出し、その間に出力が変わっていないことを要約で確かめる（§4.7）。
許可するのは `--message <値>`、`--tag <値>`、`--dry-run`（`--x=v` 形式も可）だけ。
`--config` / `-c`、`--env` / `-e`、`--assets`、`--route` / `--routes` に加え、`--name`、`--script`、位置引数のスクリプトパスも検査の迂回として拒否する。
`CLOUDFLARE_ENV` が空でない場合も `--env` 相当なので拒否する。未知の引数も拒否し、拒否時は検査も wrangler も実行しない。

## 6. ロードマップ

| 版 | 内容 |
|---|---|
| v0.1 | 本書、`preflight`、`verify-access`、テンプレート |
| v0.2 | `cfh deploy`（§4.4）。ヘッダー検査（§4.5）。公開台帳（§2.4） |
| v0.3 | 台帳と実リソースの突き合わせ（wrangler の一覧と `cf-publish.json` を比べ、台帳にないもの・期限切れを報告） |
| v0.4 | 使用量の見張り（読み取り専用トークンで GraphQL Analytics を読み、前日比の急増を通知） |
| 将来 | `dynamic` のコード検査（アラームの再予約、キューへの自己投入）。Void などのフレームワークは、`dynamic` の検査を通る使い方に限って許可する |

## 7. 未確認事項

Workers / Pages を列挙する正確な wrangler コマンドと JSON 出力形式は未確認。
オペレーターが dashboard / wrangler の出力を §4.6 の配列に変換する。

| 項目 | 確かめ方 |
|---|---|
| Access で `*.workers.dev` とプレビュー URL を保護する方法（Worker の設定画面に Access を有効にする切り替えがあるはず） | 実際に 1 件設定し、`verify-access` で確かめる |
| Access が Cookie なし・非ブラウザの GET に 302 を返すか | 保護したホストに `verify-access` を実行する |
| Queues、Durable Objects などが無料プランで使えるか、上限超過時に止まるか | 公式の料金ページで確認し、許可するなら §3.3 と `src/policy.mjs` を直す |
| Workers Free の 1 日上限を超えた時の応答（429 かエラー 1027 か） | 公式ドキュメントで確認 |
| wrangler の挙動: JSONC の改行の扱い、`.wrangler/deploy/config.json` の優先、アセット内のシンボリックリンクを辿るか、`workers_dev` / `preview_urls` の既定値 | wrangler のソースか、実際のデプロイで確認。v0.1 はいずれも止める側（fail-closed）に倒している |
| Access が掛かった Worker で、`preview_urls: false` がプレビュー URL を確実に止めるか | デプロイ後にプレビュー URL へリクエストする |
| R2 の有効化に別途の契約操作が要るか（誤って有効化される経路があるか） | Cloudflare の Billing 画面で確認 |
| Rate Limiting バインディングが無料プランで使えるか（ドキュメントに plan の記述がない） | 無料プランのアカウントで `wrangler deploy` が通るか確かめる。通らなければ wrangler がエラーで止まるだけで、請求にはならない |
| Workers AI と D1 の無料枠と、超えた時に止まるか請求されるか | 公式の料金ページで確認し、`dynamic` の許可リストに反映 |
| 公開中のノベルゲームの配信先（Pages か Workers か、どのアカウントか） | 本人に確認し、v0.3 の台帳に載せる |

Workers Free の上限（1 日 10 万リクエスト、20,000 ファイル、25 MiB）と、静的アセットへのリクエストが無料・無制限であることは、
2026-10-17 に Cloudflare の公式ドキュメント（Workers の Limits、Static Assets の Billing）で確認した。
