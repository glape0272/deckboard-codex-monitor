# Codex Monitor for Deckboard

Codexの利用上限をDeckboardへ表示するWindows向け拡張機能

## 機能

- Codexがローカルセッションへ記録した最新の利用率を定期取得
- Primary LimitとSecondary Limitの使用率、残量、リセット時刻を表示
- 表示ボタン押下による即時更新
- `CODEX_HOME` または拡張設定によるCodexデータディレクトリの指定
- 認証情報やプロンプト本文を読み取らない読み取り専用設計

## 仕組みと制約

OpenAIの公式情報では、現在の利用上限はCodex CLIの`/status`またはUsage Dashboardで確認可能

本拡張機能は自動表示のため、`~/.codex/sessions`配下のローカルJSONLに含まれる最新の`rate_limits`スナップショットを利用する方式。公開APIではなく内部ログ形式への依存があるため、Codex側の形式変更時は追従が必要

Codexセッションがまだ開始されていない場合や、対象の制限枠が返されていない場合は利用不可として表示

## 設定

- `Codex data directory`: 通常は空欄。別の`CODEX_HOME`を利用する場合のみ指定
- `Polling interval`: 更新間隔。15〜3600秒、既定値60秒

## 開発用コマンド

```powershell
npm install
npm run check
npm run build
```
