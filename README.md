# cf-deploy-harness

> **English summary:** A zero-dependency Node.js (22+) guardrailed deployment harness for publishing personal web sites, PoCs, and browser games on **Cloudflare Workers Free** without accidentally exceeding free-tier limits or leaking Cloudflare Access–protected previews. Includes `preflight`, `deploy`, `verify-access`, and `reconcile` checks.

個人開発の公開物（Web サイト、PoC アプリ、ブラウザゲーム、ノベルゲーム）を、
**Cloudflare の無料枠から出さずに**公開・限定公開するためのハーネス。依存パッケージなし（Node 22 以上）。

設計と判断の理由は [docs/DESIGN.md](docs/DESIGN.md)。
公開中のプロジェクトは [docs/ledger.md](docs/ledger.md) に記録する（形式は [DESIGN.md §2.4](docs/DESIGN.md)、`npm test` が検査）。

## 使い方

公開するプロジェクトのルートに `cf-publish.json` を置く（雛形は [templates/](templates/)）。

```json
{ "name": "my-site", "profile": "static", "visibility": "public" }
```

| profile | 用途 |
|---|---|
| `static` | LP、ドキュメント、ハンズオン資料 |
| `game` | ブラウザゲーム、ノベルゲーム（静的アセットのみ） |
| `dynamic` | D1 / KV / Workers AI を使う PoC。`expires` 必須 |

`visibility` は `public` か `limited`。限定公開は Cloudflare Access（Zero Trust）だけを使う（[DESIGN.md §2.2](docs/DESIGN.md)）。

### デプロイ前の検査

```bash
node bin/cfh.mjs preflight path/to/project
```

- wrangler 設定を profile ごとの許可リストと照合する（R2、Queues、Durable Objects などは止める）
- `cloudflare.config.ts` があるプロジェクト（Cloudflare CLI `cf`）は、`cf build` の出力（`.cloudflare/output/v1/`）を同じ許可リストで検査する（[詳細](docs/DESIGN.md#47-cf-cli-のプロジェクト2026-12-09-追加)）
- 静的アセットを Workers Free の上限（20,000 ファイル、1 ファイル 25 MiB）と比べる
- ビルド出力の `_headers` を検査する。`game` は `/*` の強制 CSP、限定公開の静的アセットは `/*` の `Cache-Control: no-store` が必須（[詳細](docs/DESIGN.md#45-静的アセットのヘッダー検査v02)）
- 使用期限切れ、限定公開でのプレビュー URL・`workers.dev` の漏れを止める

限定公開ゲームには [ヘッダーの雛形](templates/game-limited._headers) を使える。ビルド後に
`assets.directory/_headers` となる場所（例: `public/_headers`）に置き、CSP はゲームに合わせて調整する。
Worker が生成する応答には適用されない。

プロジェクトの `deploy` スクリプトから使う。ハーネスの場所は環境変数 `CF_DEPLOY_HARNESS_ROOT` で渡す（相対パスを書かない）。

```json
"deploy": "node \"$CF_DEPLOY_HARNESS_ROOT/bin/cfh.mjs\" deploy ."
```

### デプロイ（v0.2）

```bash
node bin/cfh.mjs deploy path/to/project
node bin/cfh.mjs deploy path/to/project --first
node bin/cfh.mjs deploy path/to/project -- --message demo --tag v1 --dry-run
```

preflight → 限定公開の事前検証 → wrangler deploy → 事後検証を順番に実行する。
cf のプロジェクトでは、先に `cf build` を実行し、アップロードは検査したビルド出力をそのまま使う `cf deploy --prebuilt --no-provision` にする。
静的ファイルを独自のスクリプトで作るプロジェクトは、`cfh deploy` の前にそのスクリプトを実行しておく（`cf build` は package.json の `build` を実行しない）。
初回だけ `--first` で事前検証を省略できるが、事後検証は必須。不合格なら Worker を直ちに停止・削除する。
public では Access 検証を省略する。`--manifest <path>` で宣言を指定できる。deploy に `--json` / `--host` は使えない。

### 限定公開の検証

```bash
node bin/cfh.mjs verify-access path/to/project
node bin/cfh.mjs verify-access --host my-game.example.com
```

Cookie なしでアクセスし、すべてのパスが `*.cloudflareaccess.com` へ転送されれば合格。
中身が返ったら不合格。初回は Access アプリを先に作ってからデプロイし、**直後に**実行する。2 回目以降はデプロイの前と後の両方で実行する（手順は [DESIGN.md §5](docs/DESIGN.md)）。

`cfh deploy` は検査済み設定を `--config` に固定する。`--` 以降は `--message` / `--tag` / `--dry-run` だけ許可する（`--x=v` 形式も可）。
`--config` / `-c`、`--env` / `-e`、`--assets`、`--route` / `--routes`、`--name`、`--script`、スクリプトパスは検査をすり抜けるため拒否する。環境変数 `CLOUDFLARE_ENV` も設定しない。

終了コード: `0` 合格 / `1` 不合格 / `2` 使い方の誤り。preflight / verify-access は `--json` で機械向けの出力。

### 台帳と実リソースの照合（v0.3）

```bash
node bin/cfh.mjs reconcile --resources resources.json
node bin/cfh.mjs reconcile path/to/project --resources resources.json --ledger docs/ledger.md --manifest cf-publish.json --manifest other.json --json
```

Cloudflare へのアクセスや wrangler の実行はしない。オペレーターが一覧を取得し、
`["my-site", {"name":"my-app"}]` の JSON 配列に変換する（`name` がないオブジェクトは `id` を使う）。
Worker 名として有効な名前だけを報告し、その他のフィールドや不正な値は表示しない。
既定の台帳はカレントディレクトリではなく、このハーネスの `docs/ledger.md`。
台帳にないリソース・期限切れ・manifest の不一致はエラー、実リソースにない台帳行は警告。
警告のみなら終了コードは 0。取得コマンドと元の JSON 形式は未確認で、自動変換はしない。

## 開発

```bash
npm test   # node:test。src/ のカバレッジ 80% 未満で失敗
```
