# cf-deploy-harness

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
- 静的アセットを Workers Free の上限（20,000 ファイル、1 ファイル 25 MiB）と比べる
- 使用期限切れ、限定公開でのプレビュー URL・`workers.dev` の漏れを止める

プロジェクトの `deploy` スクリプトの先頭に足して使う。ハーネスの場所は環境変数 `CF_DEPLOY_HARNESS_ROOT` で渡す（相対パスを書かない）。

```json
"deploy": "node \"$CF_DEPLOY_HARNESS_ROOT/bin/cfh.mjs\" preflight . && wrangler deploy"
```

### 限定公開の検証

```bash
node bin/cfh.mjs verify-access path/to/project
node bin/cfh.mjs verify-access --host my-game.example.com
```

Cookie なしでアクセスし、すべてのパスが `*.cloudflareaccess.com` へ転送されれば合格。
中身が返ったら不合格。初回は Access アプリを先に作ってからデプロイし、**直後に**実行する。2 回目以降はデプロイの前と後の両方で実行する（手順は [DESIGN.md §5](docs/DESIGN.md)）。

`wrangler deploy` に `--config` / `--env` / `--route` を付けると検査をすり抜けるので使わない。

終了コード: `0` 合格 / `1` 不合格 / `2` 使い方の誤り。`--json` で機械向けの出力。

## 開発

```bash
npm test   # node:test。src/ のカバレッジ 80% 未満で失敗
```
