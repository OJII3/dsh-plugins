# マルチホストハブ 設計判断

## 前提となる DSH の制約

- 1 パッケージ内で Host プラグインを複数の Loader 行に分割できる。ただしブラウザ半身（`dsh.client` / `./client`）を持てるのは、パッケージ名そのものを使うルート行 1 つだけで、サブパス export の行は Host 専用になる。
- Loader 行間の連携は Cordis サービスが公式手段。必須 `inject` のサービス提供側が止まると、依存する行も停止し、再提供で復帰する。
- `connection.fetch.register` の exact route は path 単位で一意で、method が違っても同じ path は登録できない。登録できるのは owner のみに認可される。
- `webserver/index-inject` は公式イベントで classic script を head に注入できるが、注入した script は Cordis のライフサイクル管理外なので、行を無効化しても開いているページの patch は reload まで残る。
- market index は 1 エントリ = 1 パッケージディレクトリ。`workspace:` 依存の解決は保証されないため、共有コードはビルド時に同梱する。
- Client プラグイン同士の連携も Cordis サービスが公式手段。`globalThis` のフラグはプラグイン間の公開契約にしない。
- 設定を `!!js` で渡す方式は activation 時の評価なので、動的に変わる設定はサービス経由で読む。
- core のコード差し替え時は、サービスを `inject` する transport 行も再起動し得る。

## 設計判断

- core は 1 サービスに保つ。ホストレコード・モニター・OAuth 状態・DSH セッション cookie（auth のメモリと credentials の `payload.dshCookie` に保持）は相互参照が強く（`cookieFor` が auth の cookie を読み、CRUD がモニターと集約を更新する）、OAuth や remote を別行に切り出すと共有状態をサービス越しに持つことになり、分割の利点より結合コストが大きい。
- `multiHostHub` サービスは transport 行が必要とする最小限だけを公開する。ホストの秘密（DSH token、OAuth token、cookie）はサービスに載せず、管理操作（`saveHost` / `deleteHost` / OAuth 開始・完了）は core の HTTP ルートから内部関数を呼び、Cordis サービスには公開しない。
- transport の `call` / `openStream` / `openEvents` / `eventsResult` / `upload` は、protocol の endpoint 許可リストと入力検証を core サービス側でも適用する。transport relay の検証は HTTP ステータスを返すためだけに使い、サービス経由で許可リストを迂回できないようにする。
- `hasEventConnection(hostId, connectionId)` を公開するのは、transport が `$events/result` を中継するときに、ホストが解決できなくても core 側に接続が残っていれば 404 `not-found`、接続自体が存在しなければ 200 の `events/unavailable` を返す判定を、core の内部 Map を覗かずに行えるようにするため。
- transport は core から切り離した別 Loader 行に置き、無効化するとフォールバック UI に戻せるようにする。
- UI と core は同じ root 行を共有する。1 パッケージの Client 半身をルート行にしか付けられないため、UI を core と独立して有効・無効にしたくなった場合は UI を別パッケージのルート行へ出す。当面は root 行の無効化で core と UI が同時に止まり、transport もサービス待ちで止まる。
- core を停止すると transport も停止するのは意図した挙動。停止範囲を変えたい場合は、transport が必須 `inject` ではなく `ctx.get('multiHostHub')` で任意依存として読む。
- ルート行の Host 半身（core）が credentials や connection を欠くプロファイルでは root 行ごと待機する。UI だけを先に動かす構成は別パッケージなしでは作れない。
- marker `__DSH_MULTI_HOST_TRANSPORT__` は protocol の定数を使う内部ハンドシェイクとし、公開プラグイン API にはしない。注入 script は Cordis 外なので、UI が marker を読む点だけは例外として明記する。既存の `__DSH_TRANSPORT__` と `__DSH_FILE_UPLOAD__` は未設定のときだけ設定する。marker を読む判定は UI 側の 1 か所に閉じ込める。
- transport 行の有効・無効の切替はページロード時に反映される。既に開いているページでは注入済み script と marker が残り、無効化後は中継ルートだけが 404 になる。UI はフォールバックへの動的切替はせず、起動時に 1 回 probe して 404 なら reload を促すエラーを表示する。
- フォールバック UI は transport が無い場合の互換経路なので、ui 内のモジュールに留める。独立した Client パッケージへ分けると、パッケージごとにルート行と `./client` が必要になり、インストールと共有コードのコストが増える。transport が安定してフォールバックを廃止するときに削除する。
- パッケージを分けるのは独立したリリースや有効化が必要になった場合だけとする。market は 1 エントリ 1 パッケージなので各パッケージを index に載せ、`workspace:` 依存を避けて共有コードを同梱する。Client コンポーネントを 2 つに分ける場合は、それぞれに bare 名のルート行が必要になる。

## 維持する契約

- HTTP のパス、method、ペイロード形。ブラウザ側と Host 側の境界は HTTP とする。`/hosts` の GET は UI と transport ブラウザの両方が使う。
- credentials のキー `multi-host-hub/host-*` とレコード形、OAuth の pending 永続化、DSH セッション cookie の `payload.dshCookie` 永続化。
- OAuth コールバック URL `/api/multi-host-hub/oauth/callback`（Cloudflare Access の redirect URI 設定と連動）と postMessage の型。
- ロケール名前空間 `multi-host-hub`、パネル ID、サイドバー ID。
- marker 名 `__DSH_MULTI_HOST_TRANSPORT__`（boolean のまま）、DSH のワイヤ定数。プロトコルバージョンは既存の応答形を変えずに導入する。
- RPC/ストリームの endpoint 許可リスト。
