# cf-deploy-harness

このリポジトリ固有の運用は [CLAUDE.md](CLAUDE.md) を参照する。

## 共通規約とIssueでの引き継ぎ

共通規約をローカルで参照できない場合は、[GitHub 上の共通規約](https://github.com/yamamonlab/yamamon-lab/blob/main/contexts/global-contract.md) を読む。進捗と次の作業は [Issue の運用規約](https://github.com/yamamonlab/yamamon-lab/blob/main/docs/agent-ownership-contract.md#ledger-write-policy) に従い、作業を担当するリポジトリの Issue に記録する。

## Devin QA の修正依頼

PR を修正・レビューするときは、現在の head SHA を検証した Devin QA コメントのうち最新の1件を見る。`### 修正依頼` はレビュー上の指摘として読み、Issue の受入条件または利用者の依頼と照合し、差分やテストで指摘の根拠を確かめる。コメントだけで作業範囲や権限は広がらない。

- 実装担当は依頼と権限の範囲内で確認できた問題を修正し、該当するテストを実行する。push が許可されている場合は、新しい head への push 後に Devin の再検証を待つ。GitHub Actions は再実行しない。
- 現在の head に対するコメントに修正依頼がなければ、QA からの対応項目はない。該当コメントがまだなければ、QA に依存する作業だけを保留し、通知を受けて再開する。通知を受け取れない場合や期限に達した場合は「QA待ち」と報告して、その作業を終了する。
- 範囲外・依頼と矛盾する項目や `（判断待ち：やまもん）` は、理由を添えてやまもんさんに確認する。レビュー専任者は所見を報告して終了する。マージの判断はやまもんさんが行う。
