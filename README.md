# deckboard-codex-monitor

Codexの利用上限、コンテキスト残量、タスク状態をDeckboardへ表示するWindows向け拡張機能

Codexがローカルへ保存したセッション情報を読み取り専用で利用するため、Codex APIキー、OpenAI APIキー、追加のWebサービス登録は不要

## 主な機能

- 短期・長期ウィンドウの残量、使用率、リセットまでの日時と時間の表示
- 現在モデルとコンテキスト残量の表示
- 実行中・待機中の状態、ターン所要時間、プロジェクト名の表示
- 契約プランと追加クレジット残高の表示
- 最終活動時刻が新しいユーザーセッションの自動選択
- PC版とiOS版へ同じ最新ラベルを配信するDeckboard 3.2互換処理
- ボタン押下による即時更新

## 想定環境

| 項目 | 対応・想定環境 |
|---|---|
| OS | Windows 10またはWindows 11 |
| Deckboard | Deckboard Desktop 3.x |
| Codex | サインイン済みのCodex DesktopまたはCodex CLI |
| モバイル表示 | Deckboard Desktopへ接続したDeckboard iOSアプリ |

## Codexの準備

1. Codex DesktopまたはCodex CLIへサインイン
2. Codexで1回以上ローカルタスクを開始
3. `%USERPROFILE%\.codex\sessions`が作成されていることを確認

別の`CODEX_HOME`を利用している場合、Deckboardの拡張機能設定で対象ディレクトリを指定

## インストール

1. [Releases](https://github.com/glape0272/deckboard-codex-monitor/releases)から`deckboard-codex-monitor.asar`をダウンロード
2. 次のフォルダーへ配置

   ```text
   %USERPROFILE%\deckboard\extensions\
   ```

3. Deckboard Desktopを再起動

更新時は同じ場所の`.asar`を置き換えてからDeckboard Desktopを再起動

## Deckboard設定

| 設定 | 初期値 | 用途 |
|---|---|---|
| Codex data directory | 空 | 通常は空欄。別の`CODEX_HOME`を利用する場合のみ絶対パスを指定 |
| Polling interval (seconds) | `60`秒 | 自動更新間隔。15～3600秒 |

## モニターブロックの追加

Deckboardのボタン編集画面から**Codex Monitor**を選択し、次のブロックを追加

| ブロック | 表示内容 |
|---|---|
| Limit Window 1 | 短期ウィンドウの残量、使用率、リセット時刻 |
| Limit Window 2 | 長期ウィンドウの残量、使用率、リセット時刻 |
| Context Remaining | コンテキスト残量、モデル、トークン数 |
| Task Status | 実行状態、所要時間、モデル、プロジェクト名 |
| Plan and Credits | 契約プラン、追加クレジット状態 |

各ブロックはPC版とiOS版で共通の2行構成。ブロックの押下で即時更新

## データの取扱い

`%USERPROFILE%\.codex\sessions`配下のローカルJSONLから、利用上限、モデル、トークン数、タスク状態のみを読取。認証情報、プロンプト、回答本文は取得対象外

Codexの内部ログ形式に依存するため、Codexの更新で形式が変わった場合は本拡張機能の更新が必要になる可能性あり

## トラブルシューティング

### No SessionまたはUnavailableを表示

- Codexへサインイン済みであることを確認
- Codexで1回以上ローカルタスクを開始
- `Codex data directory`を設定した場合、`.codex`相当ディレクトリへの絶対パスを確認
- Deckboard Desktopを再起動し、1回以上のポーリング間隔待機

### PC版とiOS版の表示が異なる

- PC版とiOS版が同じDeckboard Desktopへ接続していることを確認
- 拡張機能ファイルの置換後にDeckboard Desktopを再起動
- 対象ブロックを押下して即時更新

## ライセンス

MIT

本プロジェクトとOpenAI・Deckboard各メンテナーとの公式な提携・承認なし
