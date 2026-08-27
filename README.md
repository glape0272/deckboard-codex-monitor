# Codex Monitor for Deckboard

Codexの利用上限とセッション状態をDeckboardへ表示するWindows向け拡張機能

APIキー不要で、Codexがローカルへ保存したセッション情報を読み取り専用で利用

## 前提環境

- Windows 10またはWindows 11
- Deckboard Desktop 3.xのインストールと起動
- Codex DesktopまたはCodex CLIへのサインイン
- Codexで1回以上ローカルセッションを開始し、`%USERPROFILE%\.codex\sessions`が存在する状態
- iOS表示の場合、Deckboard iOSアプリとDeckboard Desktopの接続

Codex APIキー、OpenAI APIキー、追加のWebサービス登録は不要

## 主な機能

- 短期・長期ウィンドウの残量、使用率、リセット日時の表示
- 現在モデルとコンテキスト残量の表示
- 実行中・待機中の状態とターン所要時間の表示
- 契約プランと追加クレジット残高の表示
- 複数セッションから最終活動時刻が新しいユーザーセッションの自動選択
- ボタン押下による即時更新

## 表示カード

| カード | 1行目 | 2行目 |
| --- | --- | --- |
| Limit Window | ウィンドウ長と残量 | 使用率とリセット日時 |
| Context Remaining | コンテキスト残量 | モデルとトークン数 |
| Task Status | RunningまたはReadyと所要時間 | モデルとプロジェクト名 |
| Plan and Credits | プラン名と残高 | クレジット状態 |

PC版とiOS版で同じ2行構成となるよう、値は整数中心、説明は20文字以内のASCII区切りによる表示

## 設定

- `Codex data directory`: 通常は空欄。別の`CODEX_HOME`を利用する場合のみ絶対パスを指定
- `Polling interval`: 15〜3600秒の更新間隔。既定値60秒

## インストール

1. Releasesから`deckboard-codex-monitor.asar`をダウンロード
2. `%USERPROFILE%\deckboard\extensions\`へファイルを配置
3. Deckboard Desktopを再起動
4. ボード編集画面からCodex Monitorのカードを追加

更新時も同じ場所へ`.asar`を上書きし、Deckboard Desktopを再起動

## データ取得

OpenAIの公式情報では、利用上限の確認方法としてUsage DashboardとCodex CLIの`/status`が案内されています

本拡張機能では自動更新のため、`~/.codex/sessions`配下のローカルJSONLから利用上限、モデル、トークン数、タスク状態のみを読み取る方式。認証情報、プロンプト、回答本文を取得しない読み取り専用設計

Codexの内部ログ形式への依存があるため、形式変更時は追従が必要

## 開発

```powershell
npm install
npm run check
npm run build
```

- `npm run check`: JavaScript構文確認
- `npm run build`: `dist/deckboard-codex-monitor.asar`の生成
- `npm run install:deckboard`: Deckboard拡張フォルダーへの配置

## 対応環境

- Windows
- Deckboard Desktop 3.x
- Deckboard iOSアプリからのリモート表示
- 開発時のみNode.js 12以上
