# マルチホストハブ コンポーネント分割設計

`plugins/multi-host-hub` は 1 パッケージ内の複数コンポーネントと 2 つの Loader 行に分割され、ホスト登録・認証・リモートアクセス・集約・トランスポート中継・ブラウザルーター・UI を共有プロトコルを介して疎結合にしている。

対象は DSH `^0.4.0-rc.1`。

## 1. 前提となる DSH の制約

設計は次の事実に合わせる。

- 1 パッケージ内で Host プラグインを複数の Loader 行に分割できる。ただしブラウザ半身（`dsh.client` / `./client`）を持てるのは、パッケージ名そのものを使うルート行 1 つだけで、サブパス export の行は Host 専用になる。
- Loader 行間の連携は Cordis サービスが公式手段。必須 `inject` のサービス提供側が止まると、依存する行も停止し、再提供で復帰する。
- `connection.fetch.register` の exact route は path 単位で一意で、method が違っても同じ path は登録できない。登録できるのは owner のみに認可される。
- `webserver/index-inject` は公式イベントで、classic script を head に注入できる。注入した script は Cordis のライフサイクル管理外なので、行を無効化しても開いているページの patch は reload まで残る。
- market index は 1 エントリ = 1 パッケージディレクトリ。`workspace:` 依存の解決は保証されないため、共有コードはビルド時に同梱する。
- Client プラグイン同士の連携も Cordis サービスが公式手段。`globalThis` のフラグはプラグイン間の公開契約にしない。

## 2. 全体構成

```
Browser
  ┌─ UI（root 行の Client 半身）──────────────────────┐
  │ HubPage / SidebarEntry / FallbackSidebar          │
  │ RemoteSessionPanel / HubStore / HubApiClient      │
  └───────┬───────────────────────────────┬───────────┘
          │ HTTP（/hosts, /aggregate,      │ marker を読む
          │ /session, /session/follow）    │（内部ハンドシェイク）
          ▼                               ▼
  ┌─ core（root 行の Host 半身）────────┐   注入された transport script
  │ registry / auth / remote /          │◄──（/hosts と /transport/* を呼ぶ）
  │ monitor / aggregate / session-follow│              │
  │ provides: multiHostHub              │              ▼
  └───────┬─────────────────────────────┘   ┌─ transport（Host 行 ./transport）──┐
          │                                 │ relay routes / script host        │
          │                                 │（lib/transport.js を注入）         │
          │                                 └──────────────┬────────────────────┘
          │ credentials                                     │ HTTP / WS
          ▼                                                 ▼
  DSH credentials store                             リモート DSH ホスト

  protocol（ビルド時に各コンポーネントへ同梱する共有ライブラリ）
```

| コンポーネント | 形態 | Loader 行 | 役割 |
| --- | --- | --- | --- |
| protocol | 内部ライブラリ | なし | 仮想 ID、ルート、ペイロード型、エラーコード、定数 |
| core | Host プラグイン | root 行の Host 半身 | ホスト登録・認証・リモートアクセス・集約・セッション follow |
| transport | Host プラグイン + ブラウザ script | `./transport` | 中継ルート、transport script 注入、ブラウザルーター |
| ui | Client プラグイン | root 行の Client 半身 | ハブ管理ページ、サイドバー、フォールバック UI |

root 行は core と ui を併せ持つ。DSH では 1 パッケージの Client 半身をルート行にしか付けられないため、UI を core から独立して有効・無効にしたくなった場合は UI を別パッケージのルート行へ出す（第 4 節）。当面は root 行の無効化で core と UI が同時に止まり、transport もサービス待ちで止まる。

## 3. コンポーネント詳細

### 3.1 protocol（共有プロトコル）

DSH のサービスを持たない純粋な TypeScript モジュール群。各コンポーネントはビルド時にこれを取り込む。

| モジュール | 内容 |
| --- | --- |
| `ids` | `VIRTUAL_SESSION_PREFIX = 'mhh:'`、`virtualSessionId` / `parseVirtualSessionId`、合成イベント ID（`mhh:<hostId>:<eventId>`）、ホスト ID 形式 `^host-[a-z0-9-]{1,80}$` |
| `routes` | `/api/multi-host-hub` 配下のパス定数、OAuth コールバックパス、transport marker 名 |
| `contracts` | HTTP リクエスト/レスポンス型、エラーコード、`HostView` / `AggregateBody` / transport ペイロード型、RPC/ストリームの endpoint 許可リスト |
| `wire` | DSH 公式のワイヤ定数（`$events`、`/api/remote.mux`、`FILE_UPLOAD_PATH` など）の型付きリテラルと型再輸出 |
| `errors` | `HubError` / `HostError` / `toHostError` / `sessionFailureStatus` と `RemoteRpcResult` 型。エラーコードから HTTP ステータスへの対応を集約する |
| `http` | `isRecord`、`normalizeHostId` / `normalizeSessionId` / `normalizeConnectionId`、`jsonResponse` / `errorResponse` |
| `service` | `MultiHostHub` / `MultiHostRemote` / `StatusStream` インターフェース（core と transport のサービス境界） |

ルート文字列・marker 名・endpoint 許可リスト・エラー整形・HTTP ヘルパー・サービス境界の型は protocol に集約し、core / transport / ui の各コンポーネントはここから import する。`mhh:` の仮想セッション接頭辞と合成イベント ID も protocol の `ids` で共有する。実行時の依存は持たない（DSH の型パッケージへの type-only import のみ）。

### 3.2 core（ハブコア）

Host 側の責務は `src/core/*` の内部モジュールと `multiHostHub` サービス実装に分かれ、`src/index.ts` がルートを登録し、`src/hub.ts` は `createHub` の互換ファサードを提供する。

| 内部モジュール | 現在の対応箇所 | 責務 |
| --- | --- | --- |
| registry | `src/core/registry.ts` | credentials 上のホストレコード CRUD、検証、旧レコード移行、変更通知 |
| auth | `src/core/auth.ts`、`src/oauth.ts` | DSH token の正規化、Cloudflare Access の検出・登録・PKCE・コールバック・refresh・pending 永続化 |
| remote | `src/core/remote.ts`、`src/remote.ts`、`src/ws.ts` | リモート DSH への接続、API cookie キャッシュ、RPC、ストリーム、アップロード、Access リトライ |
| monitor | `src/core/monitor.ts` | ホストごとの状態・通知ストリームと再接続 |
| aggregate | `src/core/aggregate.ts` | セッション正規化、集約キャッシュ、通知一覧 |
| session-follow | `src/core/session-follow.ts` | フォールバック UI 用のセッション操作と follow |
| routes | `src/index.ts`、`src/core/routes.ts` | 管理 API の HTTP 境界 |
| service | `src/core/service.ts` | `multiHostHub` サービスの実装 |

ホストレコード、モニター、OAuth 状態、cookie キャッシュは相互参照が強い（`cookieFor` がモニターの cookie を読み、CRUD がモニターと集約を更新する）。このため core は 1 サービスに保ち、内部モジュール間は明示的な依存注入でつなぐ。OAuth や remote を別行に切り出すと、共有状態をサービス越しに持つことになり分割の利点より結合コストが大きい。

`multiHostHub` サービスは transport 行が必要とする最小限だけを公開する。ホストの秘密（DSH token、OAuth token、cookie）はサービスに載せない。

```ts
interface MultiHostHub {
  // 秘密を含まないホスト一覧と更新
  hosts(): HostView[]
  refreshHosts(): Promise<void>
  invalidateAggregate(): void
  onInvalidate(listener: () => void): () => void
  onSessionCompleted(listener: (completion: {
    hostId: string
    sessionId: string
    completedTurn: number
    failed: boolean
  }) => void): () => void

  // リモートアクセス面（transport 行向け）
  remote(hostId: string): MultiHostRemote | null
  hasEventConnection(hostId: string, connectionId: string): boolean
}

interface MultiHostRemote {
  listSessions(signal?: AbortSignal): Promise<unknown[]>
  call(endpoint: string, args: object, signal?: AbortSignal): Promise<RemoteRpcResult>
  openStream(endpoint: string, args: object, signal?: AbortSignal): Promise<StatusStream>
  openEvents(connectionId: string, signal?: AbortSignal): Promise<StatusStream>
  eventsResult(connectionId: string, args: object, signal?: AbortSignal): Promise<unknown>
  upload(sessionId: string, query: UploadQuery, body: Request): Promise<Response>
}
```

- `openEvents` / `eventsResult` が使うイベント接続の状態（cookie 再利用を含む）は core の remote モジュールが所有する。接続が開いていない場合の `events/unavailable` 判定も core が行う。ストリームが close/cancel されたら core は対応するイベント接続を片付ける。
- `hasEventConnection(hostId, connectionId)` は、transport が `$events/result` を中継するときにホストが既に削除済みかどうかを区別するために公開する。`remote(hostId)` が null のとき、core 側にその接続が残っていれば（削除直後の未完了イベント）transport は 404 `not-found` を返し、接続自体が存在しなければ 200 の `events/unavailable` エラーを返す。この判定を transport が core の内部 Map を覗かずに行えるようにする。
- `call` は `session/prompt` / `session/cancel` / `sessionStatus/mark` の成功時に core 側で集約を無効化し、`onInvalidate` を通知する。ホストの追加・削除、credentials 更新、OAuth 完了も同じ通知経路を通る。transport はこの通知でセッション一覧キャッシュをクリアし、変更系 `call` の成功後にも自分のキャッシュをクリアする。
- `upload` は `remote(hostId)` でホストが暗黙に決まり、URL クエリの検証は transport、認証リトライと cookie は core が担う。
- `listSessions(signal)` は core 側でモニターの `monitor.abort` と呼び出し元の `signal` を合成する。ホスト削除や URL/token 変更でモニターが止まったときに一覧取得も中断される。
- `call` / `openStream` / `openEvents` / `eventsResult` / `upload` は protocol の endpoint 許可リストと入力検証を core サービス側でも適用する。transport relay の検証は HTTP ステータスを返すためだけに使い、サービス経由で許可リストを迂回できないようにする。
- セッション一覧のキャッシュ、タイムアウト、`transportSessionsMaxPerHost` の上限、ホスト別エラー整形は transport 側の責務とし、core は `hosts()` / `refreshHosts()` / `remote(hostId).listSessions(signal)` を提供する。`transportSessionsTimeoutMs`（既定 2500ms）と `transportSessionsMaxPerHost`（既定 10000）は transport 行の `Config` スキーマで定義し、`createHub` は受け取らない。
- ホストの状態導出は 2 系統ある。`/aggregate` の `HostView.status` はセッション一覧取得（`sessionsFor`）の成否で決まり、`service.hosts()` の `status` はモニターの通知ストリーム（`sessionStatus/follow`）の状態で決まる。モニターがエラーでもセッション取得が成功すれば `/aggregate` は `status: 'ok'` を返し、逆もあり得る。`notifications` / `notificationsError` は両方ともモニター状態を表す。
- 管理操作（`saveHost` / `deleteHost` / OAuth 開始・完了）は core の HTTP ルートから内部関数を呼び、Cordis サービスには公開しない。

core が登録するルート:

| ルート | method | 用途 |
| --- | --- | --- |
| `/api/multi-host-hub/hosts` | GET, POST | ホスト一覧（UI と transport ブラウザが GET）、保存・削除・OAuth 開始 |
| `/api/multi-host-hub/aggregate` | GET | 管理ページとフォールバック UI の集約（HubStore が常に取得） |
| `/api/multi-host-hub/oauth/callback` | GET | Cloudflare Access コールバック |
| `/api/multi-host-hub/session` | POST | フォールバック UI の prompt/cancel/markRead |
| `/api/multi-host-hub/session/follow` | GET | フォールバック UI のセッション follow |
| `/api/multi-host-hub/workspace` | POST | 新規セッションのホスト選択からホストのデフォルトワークスペースを初期化 |

### 3.3 transport（リモートトランスポート）

リモートホストを組み込み UI に統合する経路。core から切り離し、無効化するとフォールバック UI に戻るようにする。

| 内部モジュール | 現在の対応箇所 | 責務 |
| --- | --- | --- |
| host（`src/transport/host.ts`） | `lib/transport-host.js` | 6 本の中継ルート（`multiHostHub` サービスに委譲）と `lib/transport.js` の検証・owner 限定注入、`Config` スキーマ |
| browser/ids | `src/transport/browser/ids.ts` | リクエスト・レスポンス・ストリームフレーム・エラー詳細の ID 仮想化 |
| browser/fetch | `src/transport/browser/fetch.ts` | fetch とアップロードの横取り、core `/hosts` と transport ルートへの転送 |
| browser/mux | `src/transport/browser/mux.ts` | `$events`、生ストリーム、合成ストリーム、uplink の中継 |
| browser/context | 新設 | ルーター共有の状態（イベント Map、ワークスペースパス所有権、各タイムアウト設定）とリクエスト補助（endpoint 抽出、RPC envelope 解析、レスポンス再構築、`fetch` とタイムアウトの合成） |
| browser/install | `installTransport` と自動 install | 既存 transport を上書きしない形での導入と marker 設定 |

`browser/*` は 1 つの IIFE `lib/transport.js` にビルドし、script-host が注入する。transport 行は `connection` と `multiHostHub` を `inject` し、サービスが揃わない間は待機する（失敗しない）。transport 行を無効化すると中継ルートが消え、新規ページでは script も注入されないため marker が存在しない状態になる。

transport 行の `Config` は `@deepseek-ai/schemastery` で定義し、`transportSessionsMaxPerHost`（既定 10000）と `transportSessionsTimeoutMs`（既定 2500ms）を `z.natural().min(1).default(...)` で検証する。`apply(ctx, config)` は直接呼び出しのテスト向けに `resolveConfig` のフォールバックも維持し、スキーマを通らない生の設定値も有限な正数に clamp する。`lib/transport-host.js` は unbundle 出力なので `@deepseek-ai/schemastery` の実行時 import が残り、パッケージの `dependencies` に置く必要がある。

transport が管理する状態:

- 中継ストリーム接続の Map（`${hostId}:${connectionId}`）。`$events` と非イベントストリームの両方を入れる。行の dispose で開いているストリームをすべて cancel し、core 側のイベント接続もストリームの close/cancel で片付く。
- セッション一覧のキャッシュ、タイムアウト、ホスト別上限。設定は transport 行の `Config` に置く。キャッシュは `multiHostHub.onInvalidate` と変更系 `call` の成功後にクリアする。
- `$events/result` の中継では、ホストが解決できない場合に `hasEventConnection(hostId, connectionId)` を見て、接続が残っていれば 404 `not-found`、残っていなければ 200 の `events/unavailable` を返す。
- endpoint 許可リストは protocol の `contracts` を使い、core サービスの検証と重ねて使う。

transport 行が登録するルート:

| ルート | method | 用途 |
| --- | --- | --- |
| `/api/multi-host-hub/transport/sessions` | GET | 仮想セッション一覧 |
| `/api/multi-host-hub/transport/rpc` | POST | 単発 RPC 中継 |
| `/api/multi-host-hub/transport/stream` | POST | ストリーム開始中継 |
| `/api/multi-host-hub/transport/stream/item` | POST | ストリーム入力の中継 |
| `/api/multi-host-hub/transport/stream/end` | POST | ストリーム終了の中継 |
| `/api/multi-host-hub/transport/upload` | POST | アップロード中継（streaming） |

marker `__DSH_MULTI_HOST_TRANSPORT__` は protocol の定数を使う内部ハンドシェイクとし、公開プラグイン API にはしない。注入 script は Cordis 外なので、UI が marker を読む点だけは例外として明記する。既存の `__DSH_TRANSPORT__` と `__DSH_FILE_UPLOAD__` は未設定のときだけ設定する。marker は boolean のまま維持し（既存テストと互換）、コンポーネントを別パッケージに分ける場合だけ別のバージョン通知（追加のグローバルまたはヘッダー）を検討する。

transport 行の有効・無効の切替はページロード時に反映される。既に開いているページでは注入済み script と marker が残り、無効化後は中継ルートだけが 404 になる。UI はページロード時の marker でフォールバック登録を決めるため、この不整合は reload で解消する。UI は marker がある場合は起動時に `GET /api/multi-host-hub/transport/sessions` を 1 回 probe し、404 なら transport を利用不可として reload を促すエラーを表示する（フォールバックへの動的切替はしない）。逆に transport を有効化しても、既存ページは reload までフォールバック UI のままになる。

### 3.4 ui（ハブ UI）

root 行の Client 半身。Host 側の `apply` は core が担う。

| 内部モジュール | 現在の対応箇所 | 責務 |
| --- | --- | --- |
| api | `src/ui/api.ts` | 管理 API とセッション API の呼び出し |
| store | `src/ui/store.ts` | ホスト一覧・集約の取得とポーリング、選択中セッション |
| management | `src/ui/management.ts` | ハブ管理ページとサイドバー項目 |
| host-picker | `src/ui/host-picker.ts` | 新規セッションページのホスト選択、ホスト別ワークスペース一覧、デフォルトワークスペース初期化 |
| fallback/sidebar | `src/ui/fallback/sidebar.ts` | transport 未導入時のワークスペース一覧 |
| fallback/session | `src/ui/fallback/session.ts` | transport 未導入時のリモートセッションパネル |
| locale / style | `src/ui/locale.ts`、`src/ui/style.ts` | 表示文言とスタイル |

transport の有無は現在 marker で判定している。marker は注入 script と UI の間の内部ハンドシェイクであり、UI から直接読む判定を 1 か所（`transportAvailable()`）に閉じ込める。marker がある場合の起動時 probe も同じモジュールに置く。UI を複数の Client パッケージへ分ける場合は、marker を読む小さな Client プラグインが `multiHostTransport` サービスを `ctx.provide` し、他の Client コンポーネントが `inject` する形にする（別パッケージのルート行が必要）。

transport が導入されている場合、UI は `conversation.hero.options` にホストピッカーを登録する。新規セッションページのホスト選択は、ローカルと登録済みリモートホストを並べ、選択したホストの既存ワークスペースを `workspace/follow` の仮想 ID から一覧する。ワークスペースが無いホストでは core の `/api/multi-host-hub/workspace` にホスト ID を送ってデフォルトワークスペースを初期化し、`workspace/follow` に仮想ワークスペースが届いてから `uiWorkspace.openWorkspace` でブランクセッションを開く。ホスト切替時は現在のブランクセッションの下書きと添付を移動する。

フォールバック UI は transport が無い場合の互換経路なので、当面は ui 内のモジュールに留める。独立した Client パッケージへ分けると、パッケージごとにルート行と `./client` が必要になり、インストールと共有コードのコストが増える。transport が安定してフォールバックを廃止するときに削除する。

## 4. パッケージとロード構成

推奨は 1 パッケージに 2 つの Loader 行を置く構成。market からのインストールは 1 回で済み、共有コードはパッケージ内 import で解決できる。

`cordis.patch.yml`:

```yaml
- insert:
    - id: multi-host-hub
      name: '@ojii3/dsh-plugin-multi-host-hub'
    - id: multi-host-hub-transport
      name: '@ojii3/dsh-plugin-multi-host-hub/transport'
```

ルート行の id `multi-host-hub` と name は既存のユーザー設定とテストを壊さないため維持する。root 行を無効化すると core と UI が止まり、transport もサービス待ちで止まる。従来の「1 行を無効化すれば全体が止まる」挙動を保つ。

`package.json` の exports（追加分）:

```json
{
  ".": "./lib/index.js",
  "./client": "./lib/client.js",
  "./transport": "./lib/transport-host.js",
  "./transport/locale/*.json": "./locale/transport/*.json",
  "./transport/icon": "./icon.svg"
}
```

transport 行は Host 専用のサブパス行。Plugin Manager の `readPluginMeta` は `${specifier}/locale/en.json` と `${specifier}/icon` を解決するため、行ごとの `./transport/locale/*.json` / `./transport/icon` export と `locale/transport/{en,ja,zh}.json`（`meta.title` / `meta.description`）、`files` の `locale/transport/*.json` を用意する。`./transport/icon` は既存の `icon.svg` を指す。DSH のソースでこの解決を確認済み。

ビルド:

- core は従来どおり `src/index.ts` / `hub.ts` / `remote.ts` / `oauth.ts` / `ws.ts` を ESM・unbundle で `lib` に出力する。DSH のワイヤ定数はリテラルと型検査で維持する。
- transport host は `src/transport/host.ts` をフラットな `lib/transport-host.js` に出力する。`new URL('./transport.js', import.meta.url)` が `lib/transport.js` を指すよう、出力階層をずらさない。
- `src/transport/browser` は IIFE `lib/transport.js` にビルドし、script-host が注入する。
- `src/ui` は CJS の `lib/client.js` にビルドする。React は外部のまま。
- テスト用に browser router の Node ESM ビルドが必要なら、従来の `transportCore` 出力をテスト専用として残す。

### 別パッケージにする場合

独立したリリースや有効化が必要になった場合だけ、パッケージを分ける。

- ルート行の Client 半身を持つパッケージと、Host 専用パッケージに分ける。
- 親パッケージの `dependencies` / `optionalDependencies` に兄弟を宣言し、patch の行でそのパッケージ名を指す。
- market は 1 エントリ 1 パッケージなので、各パッケージを index に載せる。`workspace:` 依存は避け、共有コードは各パッケージへ同梱する。
- Client コンポーネントを 2 つに分ける場合は、それぞれに bare 名のルート行が必要になる。
- transport ブラウザが呼ぶ core `/hosts` は、パッケージを分けるとコンポーネント間の HTTP 契約になる。transport 側に `/transport/hosts` を用意するか、`/hosts` を明示的な公開契約としてバージョン管理する。

## 5. 依存関係とライフサイクル

```
ui ──HTTP──▶ core（/hosts, /aggregate, /session, /session/follow, /workspace）
ui ──marker を読む──▶ 注入 transport script（内部ハンドシェイク）
注入 transport script ──HTTP──▶ core（/hosts）
注入 transport script ──HTTP──▶ transport（/transport/*）
transport ──Cordis サービス multiHostHub──▶ core
core ──HTTP / WS──▶ リモート DSH ホスト
```

UI は `/transport/*` を直接呼ばない。注入 script が呼ぶ。循環依存はない。protocol はどこにも依存しない。

| 状態 | 挙動 |
| --- | --- |
| root 行（core + UI）無効 | UI が消え、transport は `multiHostHub` 待ちで停止する。新規ページでは marker も消える |
| transport 無効 | 新規ページでは marker が無く、UI はフォールバックのサイドバーとセッションパネルを登録する |
| transport 再提供 | 新規ページから中継ルートと script 注入が戻る。既存ページは reload が必要 |
| core 再提供 | transport が自動で再起動するが、既存ページへの script 再注入はない（新規ページのみ） |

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

## 7. 移行手順

1〜4 は実装済みで、`bun run build && bun run typecheck && bun run test:multi-host-hub && bun test` が通る。テストは `lib/*.js` を実行して検証するほか、`package.json`・`cordis.patch.yml`・`icon.svg`・`locale/*.json`・`locale/transport/*.json`・`docs/DETAIL.md` のメタデータも検証する。さらに `lib/index.js` の `apply` が全ルートと script 注入を登録すること、patch が root と transport の 2 行であること、`lib/hub.js` / `lib/remote.js` / `lib/oauth.js` / `lib/transport-host.js` / `lib/transportCore.js` / `lib/client.js` を直接 import すること、CSS 変数名や locale キーに依存することを前提に更新する。

1. **protocol の抽出**: `virtual-session.ts`、ルート文字列、許可リスト、ワイヤ定数を `src/protocol` へ移し、重複を置き換える。protocol の単体テストを追加する。
2. **core のモジュール化**: `hub.ts` のクロージャを内部モジュールへ分割し、`multiHostHub` サービスを新設する。root 行とルートは現状のまま。テストの fake Cordis に `ctx.provide` と `inject` の模擬を足し、`lib/hub.js` などの既存輸出はテスト移行まで維持する。
3. **transport の分離**: `transport.ts` を `src/transport/browser` へ分割し、中継ルート、接続 Map、セッション一覧キャッシュ、script 注入を `src/transport/host.ts` のサブパス行へ移した。transport 行に `transportSessionsMaxPerHost` / `transportSessionsTimeoutMs` の `Config` スキーマを追加した。patch に `multi-host-hub-transport` 行を追加し、exports に `./transport` とサブパス行メタデータ（`./transport/locale/*.json` / `./transport/icon`）を追加した。テストの行適用ヘルパーを「root + transport」の 2 行対応にし、patch 検証を更新した。セッション上限・タイムアウトのテストは transport モジュールと Config を対象にした。transport 無効時のフォールバック、marker あり・中継ルートなしの既存ページ相当、キャッシュの無効化、接続 Map の dispose をテストする。script 注入のパスが `lib/transport.js` を指すことを確認する。
4. **UI の分離**: `client.ts` を `src/ui` へ分割した。root 行の Host 半身は core のまま、Client 半身だけを ui にした。UI の `apply` とスロット登録、`applyTranscriptFrame` などの既存輸出はテスト移行まで維持する。marker ありの場合の起動時 probe と reload 案内を追加してテストする。`package.json`・`cordis.patch.yml`・`locale/*.json`・`locale/transport/*.json`・`docs/DETAIL.md`・README のメタデータと説明を 2 行構成に合わせて更新した。
5. **任意**: 独立リリースが必要ならパッケージを分割し、index とビルドを更新する。

## 8. テスト方針

- **protocol**: ID の encode/decode、ルート定数、許可リスト、marker とルート定数の一致。
- **core**: ホスト CRUD、旧レコード移行、OAuth（fake OAuth）、集約、モニター、session follow、サービス API。fake DSH は継続利用する。
- **core サービス**: サービス経由の `call` / `openStream` / `upload` でも endpoint 許可リストと入力検証が効くこと、`listSessions` が `monitor.abort` と caller signal を合成すること、`onInvalidate` の通知。
- **transport host**: 6 本の中継ルート、endpoint 許可、アップロードのストリーミング、owner 限定の script 注入、無効時の未登録、接続 Map の dispose、セッション一覧キャッシュの無効化、`$events` 接続の dispose、`Config` スキーマの既定値と不正値の拒否、unbundle 出力に残る `@deepseek-ai/schemastery` の実行時 import。
- **transport browser**: ID 仮想化、fetch/WS ルーティング、`$events`、合成ストリーム。VM 実行の既存テストを維持する。
- **ui**: client bundle の登録、ロケールキーの完全性、CSS のテーマトークン、スロット登録、transport 有無の分岐、marker あり・中継ルート 404 の probe と reload 案内、markRead。
- **契約テスト**: 各コンポーネントが登録するルートが protocol の定数と一致し、重複しないこと。core と transport のサービス境界を fake サービスで検証すること。root と transport の 2 行を同時に有効化した結合テストを残すこと。ルート行とサブパス行の locale メタデータと export が存在すること。

## 9. リスクと未確認事項

- transport script は Host 行を無効化しても開いているページに残る。無効化・有効化後の完全な切替は reload 前提とし、UI は marker と中継ルートの不整合をエラー表示で知らせる。
- サブパス行のメタデータ表示は、行ごとの locale/icon export に依存する。`./transport/locale/*.json` と `./transport/icon` を export し、`locale/transport/{en,ja,zh}.json` を用意してある。Plugin Manager の `readPluginMeta` が `${specifier}/locale/en.json` と `${specifier}/icon` を解決することを DSH のソースで確認済み。
- core のコード差し替え時は、サービスを `inject` する transport 行も再起動し得る。状態を transport 側に持たせすぎない。
- 複数パッケージに分ける場合の git インストールと兄弟依存の解決は未検証。分けるときは同梱を基本とする。
- 設定を `!!js` で渡す方式は activation 時の評価なので、動的に変わる設定はサービス経由で読む。transport の設定を core から渡す必要はなく、transport 行が自分の Config を持つ。
- ルート行の Host 半身（core）が credentials や connection を欠くプロファイルでは、root 行ごと待機する。UI だけを先に動かす構成は別パッケージなしでは作れない。
