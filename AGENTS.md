# cf-deploy-harness

このリポジトリ固有の運用は [CLAUDE.md](CLAUDE.md) を参照する。

## 共通規約とIssueでの引き継ぎ

共通規約をローカルで参照できない場合は、[GitHub 上の共通規約](https://github.com/yamamonlab/yamamon-lab/blob/main/contexts/global-contract.md) を読む。進捗と次の作業は [Issue の運用規約](https://github.com/yamamonlab/yamamon-lab/blob/main/docs/agent-ownership-contract.md#ledger-write-policy) に従い、作業を担当するリポジトリの Issue に記録する。

## Devin QA の修正依頼

PR を直す・続きを作業する前に、その PR のコメントを読む（例：`gh pr view <番号> --comments`）。
Devin QA のコメントに `### 修正依頼` があれば、その項目を対応する作業の正本として扱う。
コメントの件数にかかわらず、PR の最新コミットを検証した Devin QA コメントのうち、いちばん新しい1件だけを正本にする。そのコメントがまだなければ（古いコミット向けのコメントしかなくても）、古い `### 修正依頼` には着手せず再検証を待つ。正本のコメントに `### 修正依頼` がなければ、対応するものはない。

- 各項目の「対象ファイル／直すこと／確認方法」に従って直し、確認方法を実行してから push する。
- `（判断待ち：やまもん）` と付いた項目は直さず、やまもんさんに確認する。
- push すると Devin が自動で再検証する。GitHub Actions は再実行しない。
- 判定が「マージしてよい」でも、マージはやまもんさんが決める。
