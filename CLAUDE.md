# cf-deploy-harness Operator Contract

このリポジトリは、Cloudflare への公開で**請求が来ない状態**と**限定公開が閉じている状態**を守るためのガード。
ガードを緩める変更は、そのまま費用や情報漏れの判断になる。

## 必須ルール

1. **依存パッケージを入れない。** `bin/` と `src/` は Node 標準だけで動かす。デプロイ前の必須ガードは `node_modules` なしで動く必要がある。
2. **許可リスト方式を崩さない。** `src/policy.mjs` の `ALLOWED_KEYS` にキーを足す変更は、無料プランで上限を超えた時に「止まる」ことを公式ドキュメントで確かめ、出典と確認日を `docs/DESIGN.md` に書いてから行う。拒否リストへの置き換えはしない。
3. **`verify-access` の合格条件を広げない。** 合格は `*.cloudflareaccess.com` へのリダイレクトだけ。403 や接続エラーを合格扱いにしない。
4. **wrangler / cf は `cfh deploy` からだけ実行する。** wrangler は `deploy` サブコマンドのみで、`--config` は検査済みファイルに固定する。cf は `build` と `deploy --prebuilt --no-provision` のみで、検査したビルド出力をそのまま出す。どちらも検査を迂回する引数は渡さず、リソースの作成・削除は行わない。
5. **Cloudflare の API トークン、Access の Cookie、限定公開の中身を出力・保存しない。** `verify-access` は応答の本文を読まない。
6. **上限値を変えるときは出典を付ける。** `src/assets.mjs` の `LIMITS` は公式ドキュメントの値と確認日をコメントに残す。

## 検証

`npm test` が通り、カバレッジ（行・分岐・関数とも 80% 以上）を満たすこと。

共通規約と Issue の引き継ぎ手順は [AGENTS.md](AGENTS.md) を参照する。
