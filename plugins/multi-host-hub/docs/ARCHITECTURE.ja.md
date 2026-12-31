# マルチホストハブ コンポーネント分割設計

`plugins/multi-host-hub` は 1 パッケージ内の protocol / core / transport / ui と 2 つの Loader 行に分割され、ホスト登録・認証・リモートアクセス・集約・トランスポート中継・ブラウザルーター・UI を共有プロトコルを介して疎結合にしている。

## 1. 前提となる DSH の制約

設計は次の事実に合わせる。

- 1 パッケージ内で Host プラグインを複数の Loader 行に分割できる。ただしブラウザ半身（`dsh.client` / `./client`）を持てるのは、パッケージ名そのものを使うルート行 1 つだけで、サブパス export の行は Host 専用になる。
- Loader 行間の連携は Cordis サービスが公式手段。必須 `inject` のサービス提供側が止まると、依存する行も停止し、再提供で復帰する。
- `connection.fetch.register` の exact route は path 単位で一意で、method が違っても同じ path は登録できない。登録できるのは owner のみに認可される。
- `webserver/index-inject` は公式イベントで、classic script を head に注入できる。注入した script は Cordis のライフサイクル管理外なので、行を無効化しても開いているページの patch は reload まで残る。
- market index は 1 エントリ = 1 パッケージディレクトリ。`workspace:` 依存の解決は保証されないため、共有コードはビルド時に同梱する。
- Client プラグイン同士の連携も Cordis サービスが公式手段。`globalThis` のフラグはプラグイン間の公開契約にしない。

## 2. 全体構成

1 パッケージ内に root 行（core + ui）と `./transport` 行を置く。DSH では 1 パッケージの Client 半身をルート行にしか付けられないため、UI を core から独立して有効・無効にしたくなった場合は UI を別パッケージのルート行へ出す。当面は root 行の無効化で core と UI が同時に止まり、transport もサービス待ちで止まる。

## 3. コンポーネント詳細

### 3.1 protocol（共有プロトコル）

DSH のサービスを持たない純粋な TypeScript モジュール群。ルート文字列・marker 名・endpoint 許可リスト・エラー整形・HTTP ヘルパー・サービス境界の型を集約し、core / transport / ui の各コンポーネントはここから import する。`mhh:` の仮想セッション接頭辞と合成イベント ID も protocol で共有する。実行時の依存は持たない（DSH の型パッケージへの type-only import のみ）。

### 3.2 core（ハブコア）

- core は 1 サービスに保つ。ホストレコード、モニター、OAuth 状態、cookie キャッシュは相互参照が強く（`cookieFor` がモニターの cookie を読み、CRUD がモニターと集約を更新する）、OAuth や remote を別行に切り出すと共有状態をサービス越しに持つことになり分割の利点より結合コストが大きい。内部モジュール間は明示的な依存注入でつなぐ。
- `multiHostHub` サービスは transport 行が必要とする最小限だけを公開する。ホストの秘密（DSH token、OAuth token、cookie）はサービスに載せない。管理操作（`saveHost` / `deleteHost` / OAuth 開始・完了）は core の HTTP ルートから内部関数を呼び、Cordis サービスには公開しない。
- transport の `call` / `openStream` / `openEvents` / `eventsResult` / `upload` は protocol の endpoint 許可リストと入力検証を core サービス側でも適用する。transport relay の検証は HTTP ステータスを返すためだけに使い、サービス経由で許可リストを迂回できないようにする。
- `hasEventConnection(hostId, connectionId)` を公開する理由: transport が `$events/result` を中継するときに、ホストが解決できなくても core 側に接続が残っていれば（削除直後の未完了イベント）404 `not-found`、接続自体が存在しなければ 200 の `events/unavailable` を返す判定を、core の内部 Map を覗かずに行えるようにするため。
- セッション一覧のキャッシュ、タイムアウト、`transportSessionsMaxPerHost` の上限、ホスト別エラー整形は transport 側の責務とし、core は `hosts()` / `refreshHosts()` / `remote(hostId).listSessions(signal)` を提供する。`transportSessionsTimeoutMs`（既定 2500ms）と `transportSessionsMaxPerHost`（既定 10000）は transport 行の `Config` スキーマで定義し、`createHub` は受け取らない。

### 3.3 transport（リモートトランスポート）

リモートホストを組み込み UI に統合する経路。core から切り離し、無効化するとフォールバック UI に戻るようにする。

transport 行の `Config` は `@deepseek-ai/schemastery` で定義し、`transportSessionsMaxPerHost`（既定 10000）と `transportSessionsTimeoutMs`（既定 2500ms）を検証する。`lib/transport-host.js` は unbundle 出力なので `@deepseek-ai/schemastery` の実行時 import が残り、パッケージの `dependencies` に置く必要がある。

marker `__DSH_MULTI_HOST_TRANSPORT__` は protocol の定数を使う内部ハンドシェイクとし、公開プラグイン API にはしない。注入 script は Cordis 外なので、UI が marker を読む点だけは例外として明記する。既存の `__DSH_TRANSPORT__` と `__DSH_FILE_UPLOAD__` は未設定のときだけ設定する。marker は boolean のまま維持し（既存テストと互換）、コンポーネントを別パッケージに分ける場合だけ別のバージョン通知（追加のグローバルまたはヘッダー）を検討する。

transport 行の有効・無効の切替はページロード時に反映される。既に開いているページでは注入済み script と marker が残り、無効化後は中継ルートだけが 404 になる。UI はフォールバックへの動的切替はせず、起動時に `GET /api/multi-host-hub/transport/sessions` を 1 回 probe して 404 なら reload を促すエラーを表示する。

### 3.4 ui（ハブ UI）

root 行の Client 半身。Host 側の `apply` は core が担う。

transport の有無は marker で判定している。marker は注入 script と UI の間の内部ハンドシェイクであり、UI から直接読む判定を 1 か所（`transportAvailable()`）に閉じ込める。marker がある場合の起動時 probe も同じモジュールに置く。UI を複数の Client パッケージへ分ける場合は、marker を読む小さな Client プラグインが `multiHostTransport` サービスを `ctx.provide` し、他の Client コンポーネントが `inject` する形にする（別パッケージのルート行が必要）。

フォールバック UI は transport が無い場合の互換経路なので、当面は ui 内のモジュールに留める。独立した Client パッケージへ分けると、パッケージごとにルート行と `./client` が必要になり、インストールと共有コードのコストが増える。transport が安定してフォールバックを廃止するときに削除する。

## 4. パッケージとロード構成

推奨は 1 パッケージに 2 つの Loader 行を置く構成。market からのインストールは 1 回で済み、共有コードはパッケージ内 import で解決できる。

ルート行の id `multi-host-hub` と name は既存のユーザー設定とテストを壊さないため維持する。root 行を無効化すると core と UI が止まり、transport もサービス待ちで止まる。従来の「1 行を無効化すれば全体が止まる」挙動を保つ。

transport 行は Host 専用のサブパス行。Plugin Manager の `readPluginMeta` は `${specifier}/locale/en.json` と `${specifier}/icon` を解決するため、行ごとの `./transport/locale/*.json` / `./transport/icon` export と `locale/transport/{en,ja,zh}.json`（`meta.title` / `meta.description`）、`files` の `locale/transport/*.json` を用意する。`./transport/icon` は既存の `icon.svg` を指す。DSH のソースでこの解決を確認済み。

transport host は `src/transport/host.ts` をフラットな `lib/transport-host.js` に出力する。`new URL('./transport.js', import.meta.url)` が `lib/transport.js` を指すよう、出力階層をずらさない。

### 別パッケージにする場合

独立したリリースや有効化が必要になった場合だけ、パッケージを分ける。

- ルート行の Client 半身を持つパッケージと、Host 専用パッケージに分ける。
- 親パッケージの `dependencies` / `optionalDependencies` に兄弟を宣言し、patch の行でそのパッケージ名を指す。
- market は 1 エントリ 1 パッケージなので、各パッケージを index に載せる。`workspace:` 依存は避け、共有コードは各パッケージへ同梱する。
- Client コンポーネントを 2 つに分ける場合は、それぞれに bare 名のルート行が必要になる。
- transport ブラウザが呼ぶ core `/hosts` は、パッケージを分けるとコンポーネント間の HTTP 契約になる。transport 側に `/transport/hosts` を用意するか、`/hosts` を明示的な公開契約としてバージョン管理する。

## 5. 依存関係とライフサイクル

UI は `/transport/*` を直接呼ばない。注入 script が呼ぶ。循環依存はない。protocol はどこにも依存しない。

core を停止すると transport も停止するのは意図した挙動。停止範囲を変えたい場合は、transport が必須 `inject` ではなく `ctx.get('multiHostHub')` で任意依存として読む。

## 6. 維持する契約

分割後も次は変更しない。

- HTTP のパス、method、ペイロード形。ブラウザ側と Host 側の境界は引き続き HTTP とする。`/hosts` の GET は UI と transport ブラウザの両方が使う。
- credentials のキー `multi-host-hub/host-*` とレコード形、OAuth の pending 永続化。
- OAuth コールバック URL `/api/multi-host-hub/oauth/callback`（Cloudflare Access の redirect URI 設定と連動）と postMessage の型。
- ロケール名前空間 `multi-host-hub`、パネル ID、サイドバー ID。
- marker 名 `__DSH_MULTI_HOST_TRANSPORT__`（boolean のまま）、DSH のワイヤ定数。
- RPC/ストリームの endpoint 許可リスト。

プロトコルバージョンは既存の応答形を変えずに導入する。marker は boolean のままにし、必要なら別のグローバルまたはヘッダーで通知する。

## 7. リスクと未確認事項

- core のコード差し替え時は、サービスを `inject` する transport 行も再起動し得る。状態を transport 側に持たせすぎない。
- 複数パッケージに分ける場合の git インストールと兄弟依存の解決は未検証。分けるときは同梱を基本とする。
- 設定を `!!js` で渡す方式は activation 時の評価なので、動的に変わる設定はサービス経由で読む。transport の設定を core から渡す必要はなく、transport 行が自分の Config を持つ。
- ルート行の Host 半身（core）が credentials や connection を欠くプロファイルでは、root 行ごと待機する。UI だけを先に動かす構成は別パッケージなしでは作れない。
