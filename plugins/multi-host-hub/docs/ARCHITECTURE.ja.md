# Multi-host hub 設計判断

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
- `multiHostHub` サービスは transport 行が必要とする最小限だけを公開する。ホストの秘密（DSH token、OAuth token、cookie）はサービスに載せず、管理操作（`saveHost` / `deleteHost` / OAuth 開始・完了）は core の HTTP ルートから内部関数を呼び、Cordis サービスには公開しない。`hostFingerprint` は url と DSH token の SHA-256 だけを返し、stale キャッシュの同一性判定に使う。
- transport の `call` / `openStream` / `openEvents` / `eventsResult` / `upload` は、protocol の endpoint 許可リストと入力検証を core サービス側でも適用する。transport relay の検証は HTTP ステータスを返すためだけに使い、サービス経由で許可リストを迂回できないようにする。
- `hasEventConnection(hostId, connectionId)` を公開するのは、transport が `$events/result` を中継するときに、ホストが解決できなくても core 側に接続が残っていれば 404 `not-found`、接続自体が存在しなければ 200 の `events/unavailable` を返す判定を、core の内部 Map を覗かずに行えるようにするため。
- transport は core から切り離した別 Loader 行に置き、無効化するとフォールバック UI に戻せるようにする。
- UI と core は同じ root 行を共有する。1 パッケージの Client 半身をルート行にしか付けられないため、UI を core と独立して有効・無効にしたくなった場合は UI を別パッケージのルート行へ出す。当面は root 行の無効化で core と UI が同時に止まり、transport もサービス待ちで止まる。
- core を停止すると transport も停止するのは意図した挙動。停止範囲を変えたい場合は、transport が必須 `inject` ではなく `ctx.get('multiHostHub')` で任意依存として読む。
- ルート行の Host 半身（core）が credentials や connection を欠くプロファイルでは root 行ごと待機する。UI だけを先に動かす構成は別パッケージなしでは作れない。
- marker `__DSH_MULTI_HOST_TRANSPORT__` は protocol の定数を使う内部ハンドシェイクとし、公開プラグイン API にはしない。注入 script は Cordis 外なので、UI が marker を読む点だけは例外として明記する。既存の `__DSH_TRANSPORT__` と `__DSH_FILE_UPLOAD__` は未設定のときだけ設定する。marker を読む判定は UI 側の 1 か所に閉じ込める。
- transport 行の有効・無効の切替はページロード時に反映される。既に開いているページでは注入済み script と marker が残り、無効化後は中継ルートだけが 404 になる。UI はフォールバックへの動的切替はせず、起動時に 1 回 probe して 404 なら reload を促すエラーを表示する。
- プロジェクト統合は `./project-merge` の別 Loader 行に置き、Host 専用サービス `multiHostProjectMerge`（`{ enabled: true }`）を提供する。transport 行は `ctx.get` で任意依存として読み、有効なときだけ注入 script の先頭に `__DSH_MULTI_HOST_PROJECT_MERGE__` marker を付ける。無効・未提供なら script は従来と同一。行の有効・無効は次のページロード時に反映される。`transport-browser.js` は有効化時にキャッシュせず `webserver/index-inject` のイベントごとに読み直すため、プラグインを再ビルドした後の次のページロードでは DSH を再起動せずに新しい script が注入される。
- ブラウザ側は mux socket 作成時に marker を 1 回読み、有効なときだけ workspace/follow の合成で、全ソース（ローカル優先、次にリモートホスト順）の workspace を空でない完全一致の `path` でグループ化する。最初に見つかった workspace を代表として workspaceId・defaultEnvironmentId・title・path を維持し、sessionIds は重複を除いて統合、createdAt は最も早い、updatedAt は最新の ISO 文字列を使う。統合した workspace には、そのグループに含まれる異なるソース（ローカルまたはリモートホスト）の数を `multiHostHubHostCount` フィールドとして持たせ、2 以上の場合だけ設定する。同じく 2 件以上のグループには、含まれる member workspace の workspaceId を代表を先頭にした重複なしの配列として `multiHostHubWorkspaceIds` フィールドに持たせる（リモートの member は仮想 id のまま。1 件だけのグループは統合されないので member 一覧を持たない）。新しいセッション画面のホスト選択は、組み込みの workspace 選択で既に選ばれているプロジェクトを前提にし、そのプロジェクトの member id から各ホストの該当 workspace を引く。member id 一覧を持たない統合 workspace（古い transport script が注入されている場合など）では、既存の transport relay の `/api/multi-host-hub/transport/stream` に `workspace/follow` の短いストリームを開き、各ホストの baseline から同じ `path` の workspace を仮想 id として解決してから同様に照合する。プロジェクトを持つホストだけを有効にし、選ぶとそのホストの同じプロジェクトの workspace へ切り替える。プロジェクトを持たないホストは無効表示のまま一覧に残す。UI はこのフィールドがある行にだけ、プロジェクト名の横へ地味な数値バッジ（ホスト数そのもの、`×` などの接頭辞なし）を表示する。バッジは組み込み workspace 行の DOM（`data-row-key="workspace:<workspaceId>"` と 3 番目の直接 span / projectText 子要素）および workspace client が未知の WorkspaceView フィールドを保持することに依存するため、DSH 更新で壊れ得る。同一ホスト内に同じ path の workspace が 2 つ以上ある場合はその path を統合せず、該当する全 workspace を別々の行として扱う（任意の組み合わせを作らない）。順序 frame と統合順序は代表の workspaceId だけを使う。グループ化が変わり得る upsert/remove は生の増分ではなく統合 baseline の `replace` を送る。統合 baseline の `replace` は送信時点の最終ソース状態から計算するため、baseline flush 前の保留分は Symbol の遅延 sentinel として queue し、emit 時に解決する（遅いホストの baseline 取り込み漏れや削除済みホストの復活を防ぐ）。marker が無い場合は既存の増分挙動をそのまま保つ。
- 統合は同一プロジェクトを 1 行にまとめる表示上の合成であり、workspace 操作と新規セッションは代表の workspace だけを対象にする（新しいセッション画面のホスト選択だけは、同じプロジェクトの member workspace へ切り替えるため member を対象にできる。member の workspace は統合で一覧から消えているので、その場合は `sessions.create` でそのホストの blank セッションを作成または再利用して開く。統合で一覧から消えた member workspace はクライアントにセッション一覧も環境の main folder も公開されないため、blank セッションの再利用は DSH 本来の workspace 所属 + main folder の判定ではなく、ホスト・blank・作業ディレクトリがプロジェクトの path と一致・未アーカイブという条件で近似する。条件が一致しなければそのホストに blank セッションが 1 つ増えるだけで、切り替え自体は成立する）。path は完全一致のみを統合し、空の path は統合しない。
- フォールバック UI は transport が無い場合の互換経路なので、ui 内のモジュールに留める。独立した Client パッケージへ分けると、パッケージごとにルート行と `./client` が必要になり、インストールと共有コードのコストが増える。transport が安定してフォールバックを廃止するときに削除する。
- パッケージを分けるのは独立したリリースや有効化が必要になった場合だけとする。market は 1 エントリ 1 パッケージなので各パッケージを index に載せ、`workspace:` 依存を避けて共有コードを同梱する。Client コンポーネントを 2 つに分ける場合は、それぞれに bare 名のルート行が必要になる。
- transport の `/transport/sessions` はホストごとに最後に成功した items とその後のバックグラウンド失敗エラーを保持し、更新時刻 (at) を保持し、cached が鮮度ウィンドウ（transportSessionsFreshnessMs、デフォルト 5 秒）内かつ error null なら fresh として background listing を開始せず即返す（stale フィールド省略）。鮮度切れまたは error ありの cached は interactive timeout を待たず stale: true で即返し、バックグラウンドの listing を開始/継続して成功時に items/error/at を更新、失敗時に error を記録するので次回リクエストに反映される。stale が無い場合のみ interactive timeout 内で待ち、タイムアウト/エラー時は空 items に error を付けて返す。listSessions は応答タイムアウト後も最大 15 秒バックグラウンドで継続する。レスポンスキャッシュは全ホストが fresh に成功したときのみ保存し、失敗応答や stale 即返しはキャッシュしない。stale 即返しの host entry には `stale: true` を付け（fresh 応答では省略）、browser は `stale === true` も incomplete として扱う。stale items はホストのフィンガープリント（url + DSH token のハッシュ）が変わったとき、またはホストが消えたときだけ破棄する。remote の prompt/cancel/mark による aggregate の invalidate はレスポンスキャッシュだけを消し、stale items は残す。ホスト一覧の取得は同一フィンガープリントの in-flight listing を共有する。
- DSH セッション cookie 交換と OAuth リフレッシュは、セッション一覧の一括タイムアウト signal から切り離した独立のタイムアウトで実行し、共有中の in-flight promise を呼び出し元の signal に束縛しない。呼び出し元は自分の signal で結果を待つだけにし、timeout しても他呼び出しや進行中の交換を巻き添えにしない。既に abort 済みの signal では交換/リフレッシュを開始しない。OAuth リフレッシュはホスト世代（dropHost/変更）を確認し、古い結果で credentials を上書きしない。session/list RPC 自体は引き続き transportSessionsTimeoutMs（デフォルト 5 秒、ブラウザ側は 8 秒）で打ち切る。
- ブラウザ transport の session/list は失敗/空のホスト一覧を全体タイムアウト内で最大 2 回試行し、stale items がある場合（host.error の有無や host.stale === true を含む）は即返して recovery に任せる。それでも取りこぼした remote セッションは、mux socket が session emitter を登録するまで待ち（登録済みでも `$events` が未 open なら emit は失敗するので backoff で再試行し）、合成 `api-session/added` フレーム（DSH の `$events` emit 形: `{ type, event, args }`）を流して SessionManager に後から summary を upsert させる。local の session/list が失敗/異常応答でも remote items があれば 200 の remote-only 応答を返す（local エラーはその応答では隠れる）。recovery fetch で鮮度ウィンドウ内の fresh 応答が返ると complete になり recovery を終了する。この経路は DSH の `api-session/added` 契約（`ctx.remote.$on('api-session/added')` と `SessionManager.handleSessionAdded`）に依存するため、DSH 更新時に確認する。

## 維持する契約

- HTTP のパス、method、ペイロード形。ブラウザ側と Host 側の境界は HTTP とする。`/hosts` の GET は UI と transport ブラウザの両方が使う。
- credentials のキー `multi-host-hub/host-*` とレコード形、OAuth の pending 永続化、DSH セッション cookie の `payload.dshCookie` 永続化。
- OAuth コールバック URL `/api/multi-host-hub/oauth/callback`（Cloudflare Access の redirect URI 設定と連動）と postMessage の型。
- ロケール名前空間 `multi-host-hub`、パネル ID、サイドバー ID。
- marker 名 `__DSH_MULTI_HOST_TRANSPORT__`（boolean のまま）、DSH のワイヤ定数。プロトコルバージョンは既存の応答形を変えずに導入する。
- marker 名 `__DSH_MULTI_HOST_PROJECT_MERGE__`（boolean、内部ハンドシェイクであり公開 API ではない）。
- RPC/ストリームの endpoint 許可リスト。
