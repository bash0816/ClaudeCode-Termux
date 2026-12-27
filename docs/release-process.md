# Release Process

このドキュメントはメンテナー向けのリリース手順です。

---

## フロー概要

```
【手動】新upstream版を追加 → candidate publish
【人】実機確認（唯一の手動ステップ）
【手動→自動】termux_verified に昇格 → main push
  → latest に自動 retag
  → docs PR 自動作成・自動マージ
  → GitHub Release 自動作成
【人】(必要なら) RELEASES.md / GitHub Release の内容を補正
```

---

## Phase 1: 新upstream版を追加して candidate publish

### 1-1. audited-versions.json にエントリを追加

新しいupstream版（`X.Y.Z`）の offset と tarball hash を調査し、両方の config に追加する。

> ⚠️ **事前準備**: 以下のスクリプト実行の前に、`npm ci --prefix scripts` で監査スクリプトの依存関係(acorn など)をインストールしておく必要があります。

```
config/claude-native-audited-versions.json
packages/claude-code/config/claude-native-audited-versions.json
```

エントリの status は `offset_discovered`。

### 1-2. manifest と package.json を candidate に更新

```bash
# latest_candidate_version を X.Y.Z-N に更新
# package.json の version も X.Y.Z-N に更新
node scripts/update-release-manifest.js
```

manifest の `latest_candidate_version` が新版、`latest_audited_version` は前の stable のまま。

### 1-3. README を更新してコミット

```bash
node scripts/update-readme-version-guidance.js
git add -A
git commit -m "chore: advance candidate to X.Y.Z-N"
git push origin main
```

### 1-4. candidate タグで npm publish

> ⚠️ **事前確認**: Phase 1-4 を実行する前に Phase 2-A（Device A ローカル確認）を完了させること。

GitHub Actions → `npm-package.yml` を手動 dispatch:

```
publish: true
```

`npm-publish` environment の承認後に candidate タグで publish される。

```sh
# 確認
npm view @bash0816/claude-code dist-tags
# → { candidate: 'X.Y.Z-N', latest: '<前の stable>' }
```

---

## Phase 2: 実機確認

### 2-A: Device A 確認（candidate publish 前・必須）

このマシン（Termux Device A）で実施する。Phase 1-4 の candidate publish より**前**に行う。

```sh
sh scripts/install-candidate.sh
```

確認項目:
- `claude --version` が `X.Y.Z` を返す
- `claude auth status` に不要な警告が出ない
- `claude -p "hello"` が正常終了する
- TUI が起動・応答する

Device A がすべて OK なら **Phase 1-4**（candidate publish）を実施する。

### 2-B: Device B 確認（candidate publish 後）

Device B（別端末）で実施する。Phase 1-4 の candidate publish の**後**に行う。

```sh
npm install -g @bash0816/claude-code@candidate
```

確認項目:
- `claude --version` が `X.Y.Z` を返す
- `claude auth status` に不要な警告が出ない
- `claude -p "hello"` が正常終了する
- TUI が起動・応答する

**Device A・Device B の両方が OK になってから Phase 3（termux_verified 昇格）へ進む。**

---

## Phase 3: termux_verified に昇格（自動化トリガー）

### 3-1. スクリプトで昇格

```bash
node scripts/promote-verified-version.js X.Y.Z-N
node scripts/update-release-manifest.js
node scripts/update-readme-version-guidance.js
node scripts/update-readme-from-doctor.js
```
※ 4番目（update-readme-from-doctor.js）は release-finalize.yml が自動実行し、scripts/assert-readme-upstream.js で manifest との一致を検査する。手動実行は不要（実行しても冪等）。生成文言を変えるときは assert-readme-upstream.js の PREFIXES も更新すること。

これで:
- `audited-versions.json` の status が `termux_verified` に変わる
- manifest の `latest_audited_version` が `X.Y.Z-N` に変わる
- `latest_candidate_version` も `X.Y.Z-N`（同一）
- `previous_stable_version` が前の stable に更新される
- README の Supported Versions テーブル・バージョン参照が更新される
- README の UPSTREAM_VERSION ブロック（upstream latest/stable・この repo の latest audited release (release manifest 基準)）が更新される

### 3-2. コミット・push（自動化トリガー）

```bash
git add -A
git commit -m "release: promote X.Y.Z-N to termux_verified, update manifest and docs"
git push origin main
```

**この push が `promote-and-publish.yml` を自動トリガーする。**

### 3-3. 自動実行される処理

`promote-and-publish.yml` が:
1. registry の `latest` dist-tag ≠ `latest_audited_version` を検出
2. `retag-latest-dist-tags.js` で latest に retag
3. `release-finalize.yml` を自動 dispatch

`release-finalize.yml` が:
1. README を更新（`update-readme-version-guidance.js`）
2. README の UPSTREAM ブロック（upstream の latest/stable と、この repo の audited 版）の更新（update-readme-from-doctor.js --strict）と、manifest との一致検査（assert-readme-upstream.js）
3. RELEASES.md にスタブエントリを prepend
4. `automation/docs-X.Y.Z-N` ブランチで PR を作成

> ⚠️ `npm-publish` environment に手動承認が設定されている場合、retag ステップで承認が必要。

---

## Phase 4: ドキュメント仕上げ（自動マージ）

`release-finalize.yml` の "Merge docs PR (admin bypass)" ステップが、`RELEASE_ADMIN_PAT`(管理者権限を持つ fine-grained PAT、repository secret)を使って docs PR を `--admin` で自動マージする。人力でのPRマージ・承認待ちは不要。

マージ後、`create-github-release.yml` が自動トリガーされ、その時点の RELEASES.md の内容で GitHub Release が即座に作成される。

### 4-1. (必要な場合のみ) RELEASES.md / GitHub Release の内容を補正

PR本文の `TODO before merging` チェックリストは、マージをブロックする条件ではなく「マージ後に気づいたら補足するメモ」になった。upstream highlights の自動取得(`gh api .../releases/tags/...`)に失敗していた場合や、Termux 固有の注記を追記したい場合は、マージ後に別コミットで RELEASES.md を更新し、必要なら以下で GitHub Release のノートも合わせて更新する:

```sh
gh release edit vX.Y.Z-N --notes "..."
```

**書く内容（エンドユーザー向け）:**
- upstream `X.Y.Z` の主要変更（新機能・バグ修正の箇条書き）
- Termux 固有の修正があれば追記

**書かない内容（内部情報）:**
- Device A・Device B 確認済み
- GPT-5.5 / Opus レビュー済み
- offset_discovered・termux_verified などの内部ステータス

upstream の変更内容は npm / GitHub releases で確認する:
```
https://github.com/anthropics/claude-code/releases
https://www.npmjs.com/package/@anthropic-ai/claude-code
```

**RELEASES.md フォーマット:**

```markdown
## X.Y.Z-N — YYYY-MM-DD ✅ Current audited / 現在の監査済み版

Upstream `@anthropic-ai/claude-code` update from A.B.C to X.Y.Z, plus ...（Termux固有修正があれば）

upstream `@anthropic-ai/claude-code` を A.B.C から X.Y.Z に更新。...

**Upstream highlights / 主な変更（upstream）**

- **新モデル名** が利用可能に
- `--new-flag` を追加（説明）
- バグ修正: 〇〇が動作しない問題を修正

\```sh
npm install -g @bash0816/claude-code@latest
\```

\```sh
npm install -g @bash0816/claude-code@<previous_stable>
\```

---
```

### 4-2. 自動マージ・GitHub Release作成の確認

`gh pr view <PR番号> --json state` でPRが自動マージ済み(`MERGED`)になっていることを確認する。マージ後、`create-github-release.yml` の実行結果を `gh run list --workflow="Create GitHub Release"` で確認する。

---

## チェックリスト

### candidate publish 時
- [ ] 両 config に `offset_discovered` エントリを追加
- [ ] manifest の `latest_candidate_version` を更新
- [ ] `npm-package.yml` dispatch → candidate publish 確認

### termux_verified 昇格時
- [ ] `promote-verified-version.js` 実行
- [ ] `update-release-manifest.js` 実行
- [ ] `update-readme-version-guidance.js` 実行
- [ ] commit & push
- [ ] `promote-and-publish.yml` が自動起動し retag 完了を確認
- [ ] `npm view @bash0816/claude-code dist-tags` で `latest` が新版になっていることを確認

### docs PR
- [ ] docs PR が自動マージされたことを確認(`gh pr view <PR番号> --json state`)
- [ ] GitHub Release が自動作成されたことを確認
- [ ] (必要なら) RELEASES.md / GitHub Release の内容を補正

---

## スクリプト一覧

| スクリプト | 用途 |
|-----------|------|
| `scripts/promote-verified-version.js <ver>` | status を `termux_verified` に変更・package.json を更新 |
| `scripts/update-release-manifest.js` | manifest の audited/candidate/previous を再計算 |
| `scripts/update-readme-version-guidance.js` | README のバージョン参照・Supported Versions テーブルを更新 |
| `scripts/retag-latest-dist-tags.js` | npm dist-tag を latest/candidate 入れ替え（CI から呼ばれる） |

## ワークフロー一覧

| ワークフロー | トリガー | 役割 |
|-------------|---------|------|
| `npm-package.yml` | 手動 dispatch | candidate publish（実機確認前） |
| `promote-and-publish.yml` | main push（config変更時） | latest retag + release-finalize dispatch |
| `release-finalize.yml` | 手動 dispatch / 自動 | docs PR 作成（README・RELEASES.md） |
| `create-github-release.yml` | `automation/docs-*` PR マージ | GitHub Release 作成 |

---

## バージョン番号規則

- Termux wrapper の修正のみ → パッチサフィックスをインクリメント（例: `2.1.177` → `2.1.177-1`）
- upstream 追従 → upstream のバージョンをそのまま使用（例: `2.1.177`）
- upstream 追従 + Termux 修正 → サフィックス付き（例: `2.1.177-1`）

## ロールバック

```sh
# 前の stable に戻す
npm install -g @bash0816/claude-code@<previous_stable_version>
```

`previous_stable_version` は manifest に記録されている:
```
config/claude-termux-release-manifest.json
```

## stable の運用

### 用語

- **npm の dist-tag `stable`**: 公式 stable（upstream の stable）に合わせる対象。`npm install -g @bash0816/claude-code@stable` が取得する版。タグを付けない `npm install -g @bash0816/claude-code` は `latest` を取得する。
- **manifest の `previous_stable_version`**: 1 つ前の latest。ロールバック先。dist-tag `stable` とは別物。

### ずれ検知（stable-drift-check）が失敗したときの手順

`stable-drift-check` ワークフロー（毎日 03:41 UTC。secrets を使わず、npm へは書き込まない）が失敗したら、次の順に対応する。

1. run の summary に出ているコマンドを実行する**前に**、手元で `node scripts/stable-drift-check.js` を再実行し、目標版を再確認する。
2. `gh workflow run npm-package.yml -R bash0816/ClaudeCode-Termux --ref main -f retag_stable=<目標版>` を実行する。
3. `npm-publish` 環境の承認を、ユーザー本人が行う（承認は AI や他のエージェントが行わない）。
4. `npm view @bash0816/claude-code dist-tags.stable` で dist-tag の実測値を確認する。
5. `node scripts/sync-stable-pinned.js <版>` を実行する。
6. PR を作成し、レビューを経てマージする。

### STATUS の意味

| STATUS | 終了コード | 意味 |
|---|---|---|
| `ok` | 0 | 自前の dist-tag `stable` が検証済みの目標版と一致し、メタ情報も一致している。 |
| `waiting_unverified` | 0 | 公式 stable に検証済みの候補がまだない。待機中。 |
| `waiting_unpublished` | 0 | 候補は決まっているが、自前パッケージに未公開。待機中。 |
| `drift` | 1 | 自前の dist-tag `stable` が検証済み目標版と一致しない。上記の手順で修正する。 |
| `meta_drift` | 1 | `stable_pinned_version` が自前の stable と一致しない（root または packages 側）。 |
| `waiting_too_long` | 1 | 待機が上限 168 時間を超えた。候補の検証・公開状況を確認する。 |
| `infra_error` | 3 | 基盤エラー（取得失敗など）。ずれの判定はできていない。 |

### 停止手段

```sh
gh workflow disable stable-drift-check.yml -R bash0816/ClaudeCode-Termux
```

### 監視（STEP 0）

定期的に次の順で確認する。いずれかが異常なら調査する。古い成功 run を正常と誤認しないため、この順序を守る。判定は「正常の定義」に照らして行う。

1. **最初に、最新の run（全イベント）が未完了でないことを確認する。** `queued`・`in_progress`・`waiting` のいずれかなら異常として報告する。
2. 次に、**最新の完了 run（全イベント）を独立に確認する。** 手動実行の失敗が、成功した schedule run に隠れないようにするため。(a) `conclusion` が `success` であること。(b) drift-status を取得して検証する（下記）。(c) `status` が `ok`、または `waiting_unverified` / `waiting_unpublished` で `waiting_hours` が 168 以下であること。
3. 次に、schedule の最新の完了 run を確認する。`createdAt` が 36 時間以内で、上の (a)〜(c) を満たすこと。
4. 最後に、`gh workflow list` で workflow の state が `active` であることを確認する。

```sh
# 1. 最新の run（全イベント）: status が queued / in_progress / waiting でないこと
gh run list -R bash0816/ClaudeCode-Termux --workflow stable-drift-check.yml --limit 1 --json databaseId,status,conclusion,event,createdAt

# 2. 最新の完了 run（全イベント）: conclusion が success であること、drift-status を検証する
gh run list -R bash0816/ClaudeCode-Termux --workflow stable-drift-check.yml --status completed --limit 1 --json databaseId,status,conclusion,event,createdAt

# 3. schedule の最新の完了 run: createdAt が 36 時間以内、conclusion が success、drift-status を検証する
gh run list -R bash0816/ClaudeCode-Termux --workflow stable-drift-check.yml --event schedule --branch main --status completed --limit 1 --json databaseId,status,conclusion,event,createdAt

# 4. drift-status artifact: 2 と 3 のそれぞれの run（databaseId が <id>）について、run ごとに新しく作った空のディレクトリへ取得する。2 と 3 が同じ run でも、重複して検証してよい
gh run download <id> -n drift-status -D <run ごとの空ディレクトリ> -R bash0816/ClaudeCode-Termux

# 5. workflow の state が active であること
gh workflow list -R bash0816/ClaudeCode-Termux --all
```

`gh run download` と `gh run view` には、必ず `-R bash0816/ClaudeCode-Termux` を付ける。artifact の取得先は run ごとの空ディレクトリとし、取得されたファイル（`drift-status.json`）を次で検証する。すべて満たさなければ異常。

- JSON として構文が正しい。
- `status` が次のいずれか: `ok` / `waiting_unverified` / `waiting_unpublished` / `drift` / `meta_drift` / `waiting_too_long` / `infra_error`。
- `event` が、対象 run の `event`（`gh run list` の `event`）と一致する。
- `checked_at` が ISO 日時で、対象 run の `createdAt` から ±2 時間以内である（超えたら異常）。
- `status` が `waiting_unverified` または `waiting_unpublished` の場合、`waiting_hours` が 168 以下。`waiting_too_long` の場合は、`waiting_hours` が 168 を超えている。

確認結果を報告するときは、確認した各 run（全イベントの最新の完了 run と、schedule の最新の完了 run）について、`databaseId`、`conclusion`、drift-status の `status` を必ず含める。`status` が `waiting_*` の場合は、待機理由と `waiting_hours` も含める。両方が同一の run であっても、それぞれ明記する。

### 正常の定義

次のすべてを満たすときだけ正常とする。

- 最新の run（全イベント）が `queued`・`in_progress`・`waiting` でない。
- 最新の完了 run（全イベント）と最新の完了 schedule run の両方について、`conclusion` が `success` で、drift-status の検証を満たし、`status` が `ok`、または `waiting_unverified` / `waiting_unpublished` で `waiting_hours` が 168 以下。
- 最新の完了 schedule run の `createdAt` が 36 時間以内。
- workflow の state が `active`。
- 確認コマンドがすべて成功。

正常と報告するときは、上記の STEP 0 の報告項目（各 run の `databaseId`・`conclusion`・`status`、必要に応じて待機理由と `waiting_hours`）を添える。

### 異常条件

上の正常の定義を 1 つでも満たさなければ異常とする。特に次は異常として報告する。

- 最新の run（全イベント）が `queued`・`in_progress`・`waiting` のまま残っている。
- 最新の完了 run（全イベント）または最新の完了 schedule run の `conclusion` が `success` でない。
- いずれかの run の `status` が `drift` / `meta_drift` / `waiting_too_long` / `infra_error`。
- drift-status の検証のいずれかを満たさない。
- 最新の完了 schedule run が 36 時間を超えて古い。
- workflow の state が `active` でない。
- 確認コマンドの実行が失敗した。

### 導入時の確認（1 回）

`npm-publish` 環境に承認ゲート（required reviewers）が設定されていることを、ずれ検知の導入時に 1 回確認する。
