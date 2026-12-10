# カメレオる：開始記録修正版を Pages 形式で隔離照合

これは公開や Supabase の回復確認ではない。通常の CI は単独公開候補を作り、Pages 本番を更新しない。下記で作るのも架空の受付先を持つ**配備不可**の候補。公開ブランチ、受付、ランキング、機能フラグには触らない。

## 比較した版（2026-12-11 JST）

- 現行配布ブランチのスナップショット：`eb57e33eca485647b09b0d06d4811b2cefd73fff`、入口のソース `f7ef931b14f7d8f536308ac3487fca04f7e42246`（#59）。旧版には #63 の専用再送ファイルがない。
- 比較用ソース：`96449baa92b940783df63dee32df687ced3a6959`（#63）。差は13コミットで、集計修正のほか #60 のタイムアタック結果共有も含む。開始回数だけの変更として本番へ上げない。
- 架空受付でビルドした候補は `0.1.0-f99fcefe91`。旧31版・4,061ファイルの一覧と SHA-256 がすべて一致。新候補のマニフェスト153ファイルが一致し、入口と新しい再送ファイルを確認。タイムアタック表示・利用可否と優先ランキング規則は旧配布版に一致。ランキング受理や iPhone は未確認。

## 再実行

比較元の配布ブランチとビルド用ソースは別々に、使い捨てフォルダに用意する。既存の `dist/` や利用中の作業コピーには実行しない。このチェックを追加したブランチのファイルは検査用であり、検査対象のソースコミットと一致させる必要はない。

```sh
# 下の2つは、上記コミットに固定した使い捨てフォルダのパス
SOURCE=/path/to/source
PREVIOUS=/path/to/gh-pages
CHECKER=/path/to/verify-start-pages-package.mjs
cd "$SOURCE"
test ! -e dist && test ! -e .tmp/build-keep
KAMEREORU_ENV=production \
KAMEREORU_PUBLIC_URL=https://chameleonjp-lab.github.io/chameleol/ \
KAMEREORU_API=https://ranking-fixture.invalid/functions/v1/kamereoru \
KAMEREORU_TA_AVAILABLE=1 KAMEREORU_TA_ENABLED=1 \
node scripts/build.mjs --keep "$PREVIOUS"
node "$CHECKER" "$PREVIOUS" "$SOURCE/dist" "$(git rev-parse HEAD)"
```

マージ済みのソースと公開中の配布の一致は別の判定。復旧の連絡と公開承認の後も、既存APIの契約・署名・ランキング・未送信記録を先に照合し、公開対象に #60 以降の差分が含まれることを確認する。今回の模擬受付付き成果物を公開しない。
