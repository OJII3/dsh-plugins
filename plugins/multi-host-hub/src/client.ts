import * as React from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { LocaleDictOf, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

const h = React.createElement as (...args: any[]) => any
const { useCallback, useEffect, useMemo, useRef, useState } = React

const NS = 'multi-host-hub'
    const PANEL_ID = 'multi-host-hub'
    const API_ROOT = '/api/multi-host-hub'

    const en = {
      panel: 'Multi-host hub',
      title: 'Multi-host hub',
      refresh: 'Refresh',
      refreshing: 'Refreshing…',
      backToConversation: 'Back to conversation',
      tabsLabel: 'Multi-host hub sections',
      'tab.sessions': 'Sessions',
      'tab.hosts': 'Hosts',
      loading: 'Loading…',
      loadError: 'Could not load the hub.',
      retry: 'Retry',
      'noHosts.title': 'No hosts registered',
      'noHosts.body': 'Add a DSH host URL and auth token on the Hosts tab to see its sessions and notifications here.',
      openHosts: 'Open hosts',
      'host.connected': 'Connected',
      'host.unavailable': 'Unavailable',
      'host.notificationsUnavailable': 'Notifications unavailable',
      'hostStatus.label': 'Host connection status',
      'notifications.title': 'Notifications',
      'notifications.empty': 'No unread notifications.',
      'notifications.completed': 'Turn completed',
      'notifications.failed': 'Turn failed',
      'projects.title': 'Projects',
      'projects.empty': 'No sessions found on the registered hosts.',
      'project.noProject': 'No project',
      'project.machine': 'Machine',
      'project.machineLabel': 'Machine for {project}',
      'project.open': 'Open',
      'project.openLatest': 'Open the latest session for {project}',
      'project.label': 'Project {project}',
      'session.untitled': 'Untitled session',
      'session.running': 'Running',
      'session.unread': 'Unread',
      'session.failed': 'Failed',
      'session.open': 'Open session',
      'hosts.title': 'Hosts',
      'hosts.empty': 'No hosts yet.',
      'hosts.emptyHint': 'Add a DSH host with its URL and DSH token or sign-in URL. Settings stay on this host.',
      'hosts.add': 'Add host',
      'hosts.edit': 'Edit',
      'hosts.remove': 'Remove',
      'hosts.confirmRemove': 'Confirm removal',
      'hosts.removeWarning': 'Remove {name} and its saved tokens from this GUI?',
      'hosts.cancel': 'Cancel',
      'hosts.save': 'Save',
      'hosts.saving': 'Saving…',
      'hosts.saved': 'Host saved.',
      'hosts.removed': 'Host removed.',
      'hosts.oauthConnected': 'Cloudflare Access connected.',
      'hosts.tokenSaved': 'DSH token saved',
      'hosts.name': 'Name',
      'hosts.url': 'URL',
      'hosts.dshToken': 'DSH token or sign-in URL',
      'hosts.namePlaceholder': 'Work desktop',
      'hosts.urlPlaceholder': 'https://dsh.example.com',
      'hosts.dshTokenPlaceholderNew': 'DSH token or sign-in URL',
      'hosts.dshTokenPlaceholderKeep': 'Leave blank to keep the saved token',
      'hosts.dshTokenHelp': 'Paste the DSH token or the host sign-in URL that contains it. Pasting a sign-in URL fills the URL field when it is empty.',
      'hosts.oauth.help': 'For a host behind Cloudflare Access, use Cloudflare Access setup to enable Managed OAuth and allow {uri} as a redirect URI, then use Sign in.',
      'hosts.oauth.signIn': 'Sign in with Cloudflare Access',
      'hosts.oauth.reconnect': 'Re-authenticate',
      'hosts.oauth.connected': 'Cloudflare Access connected',
      'hosts.oauth.required': 'Cloudflare Access sign-in is required.',
      'hosts.oauth.error.unavailable': 'Managed OAuth is not available for this host. Use Cloudflare Access setup on the Hosts tab to enable it and allow {uri} as a redirect URI.',
      'hosts.oauth.error.registration': 'Cloudflare Access client registration failed. Use Cloudflare Access setup on the Hosts tab to allow {uri} as a redirect URI.',
      'hosts.oauth.error.denied': 'Cloudflare Access denied the sign-in.',
      'hosts.oauth.error.expired': 'The sign-in session expired. Start sign-in again.',
      'hosts.oauth.error.token': 'Could not complete Cloudflare Access sign-in. Try again.',
      'hosts.oauth.error.popupBlocked': 'The browser blocked the sign-in window. Allow pop-ups for this site and try again.',
      'hosts.oauth.error.restart': 'The hub host has not loaded the sign-in route yet. Restart DSH web and try again.',
      'hosts.oauth.error.generic': 'Could not start Cloudflare Access sign-in.',
      'hosts.cfSetup.open': 'Cloudflare Access setup',
      'hosts.cfSetup.title': 'Cloudflare Access setup for {name}',
      'hosts.cfSetup.close': 'Close',
      'hosts.cfSetup.loading': 'Loading…',
      'hosts.cfSetup.login.title': 'Log in with Cloudflare',
      'hosts.cfSetup.login.body': "The hub needs a Cloudflare login to read and update this host's Access application. The login stays on this host.",
      'hosts.cfSetup.login.button': 'Log in with Cloudflare',
      'hosts.cfSetup.login.waiting': 'Waiting for the Cloudflare login window…',
      'hosts.cfSetup.accounts.title': 'Choose a Cloudflare account',
      'hosts.cfSetup.accounts.body': "Select the account that owns this host's Access application.",
      'hosts.cfSetup.accounts.empty': 'This Cloudflare login cannot see any accounts. Check that the login has access to the account that owns the application.',
      'hosts.cfSetup.apps.title': 'Choose the Access application',
      'hosts.cfSetup.apps.body': 'Select the Access application that protects this host.',
      'hosts.cfSetup.apps.matchesHost': 'Matches this host',
      'hosts.cfSetup.apps.empty': 'No Access applications were found in this account.',
      'hosts.cfSetup.preview.title': 'Review the changes',
      'hosts.cfSetup.preview.app': 'Application',
      'hosts.cfSetup.preview.managedOAuth': 'Managed OAuth',
      'hosts.cfSetup.preview.dynamicRegistration': 'Dynamic client registration',
      'hosts.cfSetup.preview.allowedUris': 'Allowed redirect URIs',
      'hosts.cfSetup.preview.addedUris': 'Redirect URIs to add',
      'hosts.cfSetup.preview.grant': 'Grant',
      'hosts.cfSetup.preview.accessTokenLifetime': 'Access token lifetime',
      'hosts.cfSetup.preview.sessionDuration': 'Session duration',
      'hosts.cfSetup.preview.on': 'Enabled',
      'hosts.cfSetup.preview.off': 'Disabled',
      'hosts.cfSetup.preview.none': 'None',
      'hosts.cfSetup.preview.change': '{before} → {after}',
      'hosts.cfSetup.preview.hostMismatch': "This application's domain does not match this host. Check that you selected the application that protects it.",
      'hosts.cfSetup.apply': 'Apply',
      'hosts.cfSetup.applying': 'Applying…',
      'hosts.cfSetup.done.title': 'Cloudflare Access setup complete',
      'hosts.cfSetup.done.body': "Managed OAuth is enabled for this host's Access application. Sign in with Cloudflare Access to use it.",
      'hosts.cfSetup.done.unverified': 'The change was saved, but the host did not confirm Managed OAuth yet. Sign-in may need a moment before it works.',
      'hosts.cfSetup.done.signIn': 'Sign in with Cloudflare Access',
      'hosts.cfSetup.error.notConfigured': 'This hub has no Cloudflare OAuth client configured. Ask the plugin maintainer to set the client id.',
      'hosts.cfSetup.error.loginRequired': 'Log in with Cloudflare to continue.',
      'hosts.cfSetup.error.denied': 'Cloudflare denied the login.',
      'hosts.cfSetup.error.expired': 'The login session expired. Start the login again.',
      'hosts.cfSetup.error.token': 'Could not complete the Cloudflare login. Try again.',
      'hosts.cfSetup.error.api': 'The Cloudflare API request failed.',
      'hosts.cfSetup.error.forbidden': 'Cloudflare refused this login for the request. Check that the login has Access application permissions for the account.',
      'hosts.cfSetup.error.popupBlocked': 'The browser blocked the Cloudflare login window. Allow pop-ups for this site and try again.',
      'hosts.cfSetup.error.storage': 'This hub could not store the Cloudflare login. Check the hub logs and try again.',
      'hosts.cfSetup.error.notFound': 'This host is no longer configured. Close the dialog and reload the page.',
      'hosts.cfSetup.error.request': 'The hub rejected the request. Close the dialog and try again.',
      'hosts.cfSetup.error.generic': 'Cloudflare Access setup failed.',
      'hosts.formTitleAdd': 'Add host',
      'hosts.formTitleEdit': 'Edit host',
      'hosts.error.name': 'Enter a name of 80 characters or fewer.',
      'hosts.error.url': 'Enter an http(s) URL without a query or fragment.',
      'hosts.error.dshToken': "Enter the host's DSH token or sign-in URL.",
      'hosts.error.authUrlMismatch': 'The sign-in URL does not match the host URL. Update the URL or use the sign-in URL for this host.',
      'hosts.error.notFound': 'The host no longer exists. Refresh and try again.',
      'hosts.error.storage': 'Could not save host settings. Try again.',
      'hosts.error.generic': 'The host settings were not accepted.',
      'error.access-required': 'Cloudflare Access sign-in is required. Open the Hosts tab and sign in to this host.',
      'error.auth-failed': 'The host rejected the auth token.',
      'error.timeout': 'The host did not respond in time.',
      'error.unreachable': 'Could not reach the host.',
      'error.forbidden': 'The host refused the request. Check its trusted host settings.',
      'error.http': 'The host returned an error.',
      'error.protocol': 'The host returned an unexpected response.',
      'error.remote-error': 'The host reported an error.',
    }

    type HubKey = keyof typeof en

    declare module '@deepseek-ai/dsh-client-ui-slots/client' {
      interface LocaleNamespaceMap {
        'multi-host-hub': HubKey
      }
    }

    type Translate = TranslateNS<'multi-host-hub'>

    const ja: LocaleDictOf<'multi-host-hub'> = {
      panel: 'マルチホストハブ',
      title: 'マルチホストハブ',
      refresh: '更新',
      refreshing: '更新中…',
      backToConversation: '会話に戻る',
      tabsLabel: 'マルチホストハブのセクション',
      'tab.sessions': 'セッション',
      'tab.hosts': 'ホスト',
      loading: '読み込み中…',
      loadError: 'ハブを読み込めませんでした。',
      retry: '再試行',
      'noHosts.title': 'ホストが登録されていません',
      'noHosts.body': '「ホスト」タブで DSH ホストの URL と認証トークンを追加すると、ここにセッションと通知が表示されます。',
      openHosts: 'ホストを開く',
      'host.connected': '接続済み',
      'host.unavailable': '利用不可',
      'host.notificationsUnavailable': '通知を取得できません',
      'hostStatus.label': 'ホストの接続状態',
      'notifications.title': '通知',
      'notifications.empty': '未読の通知はありません。',
      'notifications.completed': 'ターン完了',
      'notifications.failed': 'ターン失敗',
      'projects.title': 'プロジェクト',
      'projects.empty': '登録されたホストにセッションが見つかりません。',
      'project.noProject': 'プロジェクトなし',
      'project.machine': 'マシン',
      'project.machineLabel': '{project} のマシン',
      'project.open': '開く',
      'project.openLatest': '{project} の最新セッションを開く',
      'project.label': 'プロジェクト {project}',
      'session.untitled': '無題のセッション',
      'session.running': '実行中',
      'session.unread': '未読',
      'session.failed': '失敗',
      'session.open': 'セッションを開く',
      'hosts.title': 'ホスト',
      'hosts.empty': 'ホストはまだありません。',
      'hosts.emptyHint': 'DSH ホストの URL と認証トークンまたは認証 URL を追加します。設定はこのホストに保存されます。',
      'hosts.add': 'ホストを追加',
      'hosts.edit': '編集',
      'hosts.remove': '削除',
      'hosts.confirmRemove': '削除を確定',
      'hosts.removeWarning': '{name} と保存済みトークンをこの GUI から削除しますか?',
      'hosts.cancel': 'キャンセル',
      'hosts.save': '保存',
      'hosts.saving': '保存中…',
      'hosts.saved': 'ホストを保存しました。',
      'hosts.removed': 'ホストを削除しました。',
      'hosts.oauthConnected': 'Cloudflare Access に接続しました。',
      'hosts.tokenSaved': 'DSH トークン保存済み',
      'hosts.name': '名前',
      'hosts.url': 'URL',
      'hosts.dshToken': 'DSH 認証トークンまたは認証 URL',
      'hosts.namePlaceholder': '仕事用デスクトップ',
      'hosts.urlPlaceholder': 'https://dsh.example.com',
      'hosts.dshTokenPlaceholderNew': 'DSH 認証トークンまたは認証 URL',
      'hosts.dshTokenPlaceholderKeep': '空欄のまま保存済みトークンを使用',
      'hosts.dshTokenHelp': 'DSH 認証トークン、またはトークンを含むホストの認証 URL を貼り付けます。認証 URL を貼り付けると、URL 欄が空のときは URL を自動入力します。',
      'hosts.oauth.help': 'Cloudflare Access 配下のホストでは、Cloudflare Access セットアップで Managed OAuth を有効にしてリダイレクト URI に {uri} を追加してから「サインイン」を押してください。',
      'hosts.oauth.signIn': 'Cloudflare Access でサインイン',
      'hosts.oauth.reconnect': '再認証',
      'hosts.oauth.connected': 'Cloudflare Access 接続済み',
      'hosts.oauth.required': 'Cloudflare Access へのサインインが必要です。',
      'hosts.oauth.error.unavailable': 'このホストでは Managed OAuth を利用できません。「ホスト」タブの Cloudflare Access セットアップで有効にし、リダイレクト URI に {uri} を追加してください。',
      'hosts.oauth.error.registration': 'Cloudflare Access のクライアント登録に失敗しました。「ホスト」タブの Cloudflare Access セットアップでリダイレクト URI に {uri} を追加してください。',
      'hosts.oauth.error.denied': 'Cloudflare Access によりサインインが拒否されました。',
      'hosts.oauth.error.expired': 'サインインの有効期限が切れました。もう一度サインインしてください。',
      'hosts.oauth.error.token': 'Cloudflare Access のサインインを完了できませんでした。もう一度お試しください。',
      'hosts.oauth.error.popupBlocked': 'ブラウザーがサインイン ウィンドウをブロックしました。このサイトのポップアップを許可して再試行してください。',
      'hosts.oauth.error.restart': 'ハブのホスト側がまだサインイン操作に更新されていません。DSH web を再起動してからもう一度お試しください。',
      'hosts.oauth.error.generic': 'Cloudflare Access のサインインを開始できませんでした。',
      'hosts.cfSetup.open': 'Cloudflare Access セットアップ',
      'hosts.cfSetup.title': '{name} の Cloudflare Access セットアップ',
      'hosts.cfSetup.close': '閉じる',
      'hosts.cfSetup.loading': '読み込み中…',
      'hosts.cfSetup.login.title': 'Cloudflare にログイン',
      'hosts.cfSetup.login.body': 'このホストの Access アプリを読み取り、更新するには Cloudflare へのログインが必要です。ログインはこのホストに保存されます。',
      'hosts.cfSetup.login.button': 'Cloudflare でログイン',
      'hosts.cfSetup.login.waiting': 'Cloudflare のログイン ウィンドウを待っています…',
      'hosts.cfSetup.accounts.title': 'Cloudflare アカウントを選択',
      'hosts.cfSetup.accounts.body': 'このホストの Access アプリを所有するアカウントを選択してください。',
      'hosts.cfSetup.accounts.empty': 'この Cloudflare ログインではアカウントが見つかりません。アプリを所有するアカウントへのアクセス権があるか確認してください。',
      'hosts.cfSetup.apps.title': 'Access アプリを選択',
      'hosts.cfSetup.apps.body': 'このホストを保護する Access アプリを選択してください。',
      'hosts.cfSetup.apps.matchesHost': 'このホストと一致',
      'hosts.cfSetup.apps.empty': 'このアカウントには Access アプリが見つかりませんでした。',
      'hosts.cfSetup.preview.title': '変更内容を確認',
      'hosts.cfSetup.preview.app': 'アプリケーション',
      'hosts.cfSetup.preview.managedOAuth': 'Managed OAuth',
      'hosts.cfSetup.preview.dynamicRegistration': '動的クライアント登録',
      'hosts.cfSetup.preview.allowedUris': '許可済みリダイレクト URI',
      'hosts.cfSetup.preview.addedUris': '追加するリダイレクト URI',
      'hosts.cfSetup.preview.grant': 'グラント',
      'hosts.cfSetup.preview.accessTokenLifetime': 'アクセス トークンの有効期間',
      'hosts.cfSetup.preview.sessionDuration': 'セッション期間',
      'hosts.cfSetup.preview.on': '有効',
      'hosts.cfSetup.preview.off': '無効',
      'hosts.cfSetup.preview.none': 'なし',
      'hosts.cfSetup.preview.change': '{before} → {after}',
      'hosts.cfSetup.preview.hostMismatch': 'このアプリのドメインはこのホストと一致しません。このホストを保護するアプリを選択したか確認してください。',
      'hosts.cfSetup.apply': '適用',
      'hosts.cfSetup.applying': '適用中…',
      'hosts.cfSetup.done.title': 'Cloudflare Access セットアップ完了',
      'hosts.cfSetup.done.body': 'このホストの Access アプリで Managed OAuth が有効になりました。Cloudflare Access でサインインして利用してください。',
      'hosts.cfSetup.done.unverified': '変更は保存されましたが、ホストがまだ Managed OAuth を確認できていません。サインインできるまで少し時間がかかることがあります。',
      'hosts.cfSetup.done.signIn': 'Cloudflare Access でサインイン',
      'hosts.cfSetup.error.notConfigured': 'このハブには Cloudflare OAuth クライアントが設定されていません。プラグインの管理者にクライアント ID の設定を依頼してください。',
      'hosts.cfSetup.error.loginRequired': '続行するには Cloudflare にログインしてください。',
      'hosts.cfSetup.error.denied': 'Cloudflare によりログインが拒否されました。',
      'hosts.cfSetup.error.expired': 'ログイン セッションの有効期限が切れました。もう一度ログインしてください。',
      'hosts.cfSetup.error.token': 'Cloudflare のログインを完了できませんでした。もう一度お試しください。',
      'hosts.cfSetup.error.api': 'Cloudflare API のリクエストに失敗しました。',
      'hosts.cfSetup.error.forbidden': 'Cloudflare がこのログインのリクエストを拒否しました。ログインにアカウントの Access アプリ権限があるか確認してください。',
      'hosts.cfSetup.error.popupBlocked': 'ブラウザーが Cloudflare のログイン ウィンドウをブロックしました。このサイトのポップアップを許可して再試行してください。',
      'hosts.cfSetup.error.storage': 'このハブは Cloudflare ログインを保存できませんでした。ハブのログを確認して再試行してください。',
      'hosts.cfSetup.error.notFound': 'このホストは設定されていません。ダイアログを閉じてページを再読み込みしてください。',
      'hosts.cfSetup.error.request': 'ハブがリクエストを拒否しました。ダイアログを閉じて再試行してください。',
      'hosts.cfSetup.error.generic': 'Cloudflare Access セットアップに失敗しました。',
      'hosts.formTitleAdd': 'ホストを追加',
      'hosts.formTitleEdit': 'ホストを編集',
      'hosts.error.name': '80 文字以内の名前を入力してください。',
      'hosts.error.url': 'クエリやフラグメントを含まない http(s) URL を入力してください。',
      'hosts.error.dshToken': 'ホストの DSH 認証トークンまたは認証 URL を入力してください。',
      'hosts.error.authUrlMismatch': '認証 URL がホストの URL と一致しません。URL を修正するか、このホストの認証 URL を使用してください。',
      'hosts.error.notFound': 'ホストは存在しません。更新してからもう一度お試しください。',
      'hosts.error.storage': 'ホスト設定を保存できませんでした。もう一度お試しください。',
      'hosts.error.generic': 'ホスト設定が受け付けられませんでした。',
      'error.access-required': 'Cloudflare Access へのサインインが必要です。「ホスト」タブでこのホストにサインインしてください。',
      'error.auth-failed': 'ホストが認証トークンを拒否しました。',
      'error.timeout': 'ホストが時間内に応答しませんでした。',
      'error.unreachable': 'ホストに接続できませんでした。',
      'error.forbidden': 'ホストがリクエストを拒否しました。ホストの信頼設定を確認してください。',
      'error.http': 'ホストがエラーを返しました。',
      'error.protocol': 'ホストから予期しない応答が返りました。',
      'error.remote-error': 'ホストがエラーを報告しました。',
    }

    const zh: LocaleDictOf<'multi-host-hub'> = {
      panel: '多主机中心',
      title: '多主机中心',
      refresh: '刷新',
      refreshing: '正在刷新…',
      backToConversation: '返回对话',
      tabsLabel: '多主机中心分区',
      'tab.sessions': '会话',
      'tab.hosts': '主机',
      loading: '正在加载…',
      loadError: '无法加载多主机中心。',
      retry: '重试',
      'noHosts.title': '尚未注册主机',
      'noHosts.body': '在“主机”标签页中添加 DSH 主机的 URL 和认证令牌，即可在此查看其会话和通知。',
      openHosts: '打开主机',
      'host.connected': '已连接',
      'host.unavailable': '不可用',
      'host.notificationsUnavailable': '通知不可用',
      'hostStatus.label': '主机连接状态',
      'notifications.title': '通知',
      'notifications.empty': '没有未读通知。',
      'notifications.completed': '回合完成',
      'notifications.failed': '回合失败',
      'projects.title': '项目',
      'projects.empty': '已注册主机上未找到会话。',
      'project.noProject': '无项目',
      'project.machine': '机器',
      'project.machineLabel': '{project} 的机器',
      'project.open': '打开',
      'project.openLatest': '打开 {project} 的最新会话',
      'project.label': '项目 {project}',
      'session.untitled': '未命名会话',
      'session.running': '运行中',
      'session.unread': '未读',
      'session.failed': '失败',
      'session.open': '打开会话',
      'hosts.title': '主机',
      'hosts.empty': '尚无主机。',
      'hosts.emptyHint': '添加 DSH 主机的 URL 和认证令牌或登录 URL。设置保存在当前主机上。',
      'hosts.add': '添加主机',
      'hosts.edit': '编辑',
      'hosts.remove': '移除',
      'hosts.confirmRemove': '确认移除',
      'hosts.removeWarning': '从此 GUI 移除 {name} 及其保存的令牌？',
      'hosts.cancel': '取消',
      'hosts.save': '保存',
      'hosts.saving': '正在保存…',
      'hosts.saved': '主机已保存。',
      'hosts.removed': '主机已移除。',
      'hosts.oauthConnected': '已连接 Cloudflare Access。',
      'hosts.tokenSaved': 'DSH 令牌已保存',
      'hosts.name': '名称',
      'hosts.url': 'URL',
      'hosts.dshToken': 'DSH 令牌或登录 URL',
      'hosts.namePlaceholder': '工作台式机',
      'hosts.urlPlaceholder': 'https://dsh.example.com',
      'hosts.dshTokenPlaceholderNew': 'DSH 令牌或登录 URL',
      'hosts.dshTokenPlaceholderKeep': '留空以保留已保存的令牌',
      'hosts.dshTokenHelp': '粘贴 DSH 令牌或包含该令牌的主机登录 URL。粘贴登录 URL 时，如果 URL 字段为空，会自动填入其 URL。',
      'hosts.oauth.help': '对于位于 Cloudflare Access 后的主机，请使用 Cloudflare Access 设置启用 Managed OAuth 并允许重定向 URI {uri}，然后登录。',
      'hosts.oauth.signIn': '使用 Cloudflare Access 登录',
      'hosts.oauth.reconnect': '重新认证',
      'hosts.oauth.connected': 'Cloudflare Access 已连接',
      'hosts.oauth.required': '需要登录 Cloudflare Access。',
      'hosts.oauth.error.unavailable': '此主机无法使用 Managed OAuth。请在“主机”标签页使用 Cloudflare Access 设置启用它，并允许重定向 URI {uri}。',
      'hosts.oauth.error.registration': 'Cloudflare Access 客户端注册失败。请在“主机”标签页使用 Cloudflare Access 设置允许重定向 URI {uri}。',
      'hosts.oauth.error.denied': 'Cloudflare Access 拒绝了此次登录。',
      'hosts.oauth.error.expired': '登录会话已过期。请重新登录。',
      'hosts.oauth.error.token': '无法完成 Cloudflare Access 登录。请重试。',
      'hosts.oauth.error.popupBlocked': '浏览器阻止了登录窗口。请允许此站点弹出窗口后重试。',
      'hosts.oauth.error.restart': '当前主机的中心尚未加载登录路由。请重启 DSH web 后重试。',
      'hosts.oauth.error.generic': '无法开始 Cloudflare Access 登录。',
      'hosts.cfSetup.open': 'Cloudflare Access 设置',
      'hosts.cfSetup.title': '{name} 的 Cloudflare Access 设置',
      'hosts.cfSetup.close': '关闭',
      'hosts.cfSetup.loading': '正在加载…',
      'hosts.cfSetup.login.title': '登录 Cloudflare',
      'hosts.cfSetup.login.body': '中心需要登录 Cloudflare 才能读取并更新此主机的 Access 应用。登录信息保存在当前主机。',
      'hosts.cfSetup.login.button': '使用 Cloudflare 登录',
      'hosts.cfSetup.login.waiting': '正在等待 Cloudflare 登录窗口…',
      'hosts.cfSetup.accounts.title': '选择 Cloudflare 账户',
      'hosts.cfSetup.accounts.body': '选择拥有此主机 Access 应用的账户。',
      'hosts.cfSetup.accounts.empty': '此 Cloudflare 登录看不到任何账户。请确认该登录有权访问拥有该应用的账户。',
      'hosts.cfSetup.apps.title': '选择 Access 应用',
      'hosts.cfSetup.apps.body': '选择保护此主机的 Access 应用。',
      'hosts.cfSetup.apps.matchesHost': '与此主机匹配',
      'hosts.cfSetup.apps.empty': '此账户中未找到 Access 应用。',
      'hosts.cfSetup.preview.title': '查看更改',
      'hosts.cfSetup.preview.app': '应用',
      'hosts.cfSetup.preview.managedOAuth': 'Managed OAuth',
      'hosts.cfSetup.preview.dynamicRegistration': '动态客户端注册',
      'hosts.cfSetup.preview.allowedUris': '已允许的重定向 URI',
      'hosts.cfSetup.preview.addedUris': '要添加的重定向 URI',
      'hosts.cfSetup.preview.grant': '授权',
      'hosts.cfSetup.preview.accessTokenLifetime': '访问令牌有效期',
      'hosts.cfSetup.preview.sessionDuration': '会话时长',
      'hosts.cfSetup.preview.on': '已启用',
      'hosts.cfSetup.preview.off': '已禁用',
      'hosts.cfSetup.preview.none': '无',
      'hosts.cfSetup.preview.change': '{before} → {after}',
      'hosts.cfSetup.preview.hostMismatch': '此应用的域名与此主机不匹配。请确认选择了保护该主机的应用。',
      'hosts.cfSetup.apply': '应用',
      'hosts.cfSetup.applying': '正在应用…',
      'hosts.cfSetup.done.title': 'Cloudflare Access 设置完成',
      'hosts.cfSetup.done.body': '此主机的 Access 应用已启用 Managed OAuth。请使用 Cloudflare Access 登录。',
      'hosts.cfSetup.done.unverified': '更改已保存，但主机尚未确认 Managed OAuth。登录可能需要稍等片刻才能生效。',
      'hosts.cfSetup.done.signIn': '使用 Cloudflare Access 登录',
      'hosts.cfSetup.error.notConfigured': '此中心未配置 Cloudflare OAuth 客户端。请让插件维护者设置客户端 ID。',
      'hosts.cfSetup.error.loginRequired': '请先登录 Cloudflare 以继续。',
      'hosts.cfSetup.error.denied': 'Cloudflare 拒绝了此次登录。',
      'hosts.cfSetup.error.expired': '登录会话已过期。请重新登录。',
      'hosts.cfSetup.error.token': '无法完成 Cloudflare 登录。请重试。',
      'hosts.cfSetup.error.api': 'Cloudflare API 请求失败。',
      'hosts.cfSetup.error.forbidden': 'Cloudflare 拒绝了此次登录的请求。请确认该登录拥有该账户的 Access 应用权限。',
      'hosts.cfSetup.error.popupBlocked': '浏览器阻止了 Cloudflare 登录窗口。请允许此站点弹出窗口后重试。',
      'hosts.cfSetup.error.storage': '当前中心无法保存 Cloudflare 登录。请检查中心日志后重试。',
      'hosts.cfSetup.error.notFound': '此主机已不再配置。请关闭对话框并重新加载页面。',
      'hosts.cfSetup.error.request': '中心拒绝了该请求。请关闭对话框后重试。',
      'hosts.cfSetup.error.generic': 'Cloudflare Access 设置失败。',
      'hosts.formTitleAdd': '添加主机',
      'hosts.formTitleEdit': '编辑主机',
      'hosts.error.name': '请输入不超过 80 个字符的名称。',
      'hosts.error.url': '请输入不带查询参数或片段的 http(s) URL。',
      'hosts.error.dshToken': '请输入主机的 DSH 令牌或登录 URL。',
      'hosts.error.authUrlMismatch': '登录 URL 与主机 URL 不一致。请修改 URL，或使用该主机的登录 URL。',
      'hosts.error.notFound': '主机已不存在。请刷新后重试。',
      'hosts.error.storage': '无法保存主机设置。请重试。',
      'hosts.error.generic': '主机设置未被接受。',
      'error.access-required': '需要登录 Cloudflare Access。请在“主机”标签页登录此主机。',
      'error.auth-failed': '主机拒绝了认证令牌。',
      'error.timeout': '主机未及时响应。',
      'error.unreachable': '无法连接到主机。',
      'error.forbidden': '主机拒绝了请求。请检查主机的受信任主机设置。',
      'error.http': '主机返回了错误。',
      'error.protocol': '主机返回了意外的响应。',
      'error.remote-error': '主机报告了错误。',
    }

    const CSS = String.raw`
.mhh-page {
  display: flex;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-base);
  font-size: 14px;
  line-height: 1.6;
}
.mhh-scroll {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  scrollbar-gutter: stable;
  --dsh-scrollbar-width: 9px;
  --dsh-scrollbar-thumb-border: 2px;
}
.mhh-content {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 18px;
  max-width: calc(960px + 2 * clamp(24px, 4vw, 48px));
  min-height: 100%;
  margin: 0 auto;
  padding: 0 clamp(24px, 4vw, 48px) 48px;
}
.mhh-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding-top: 28px;
}
html[data-platform='darwin'] .mhh-heading {
  padding-top: calc(28px + var(--dsh-frame-top-clearance, 0px));
}
.mhh-title {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 100%;
  margin: 0;
  font-size: 20px;
  line-height: 28px;
  font-weight: 500;
}
.mhh-heading-actions {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.mhh-btn {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 32px;
  padding: 0 12px;
  border: 0.5px solid transparent;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsh-button-outline-color, var(--dsw-alias-border-l3));
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  white-space: nowrap;
  cursor: pointer;
}
.mhh-btn:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}
.mhh-btn:focus-visible,
.mhh-tab:focus-visible,
.mhh-select:focus-visible,
.mhh-notification:focus-visible,
.mhh-session-link:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
.mhh-btn-primary {
  border-color: transparent;
  background: var(--dsw-alias-button-primary-fill);
  box-shadow: none;
  color: var(--dsw-alias-label-primary-foreground);
}
.mhh-btn-danger {
  box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-state-error-primary);
  --dsh-button-outline-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
}
.mhh-btn-small {
  height: 28px;
  padding: 0 10px;
  font-size: 12px;
  line-height: 18px;
}
@media (hover: hover) {
  .mhh-btn:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
  .mhh-btn-primary:hover:not(:disabled) {
    background: var(--dsw-alias-button-primary-hover);
  }
  .mhh-notification:hover,
  .mhh-session-link:hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }
  .mhh-session-link:hover .mhh-session-title {
    text-decoration: underline;
  }
}
.mhh-btn:active:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-active);
}
.mhh-tabs {
  display: inline-flex;
  align-self: flex-start;
  padding: 4px;
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-module-platform);
}
.mhh-tab {
  box-sizing: border-box;
  height: 34px;
  padding: 0 12px;
  border: 0.5px solid transparent;
  border-radius: var(--dsw-radius-md);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 14px;
  line-height: 20px;
  cursor: pointer;
}
.mhh-tab[aria-pressed='true'] {
  border-color: var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}
@media (hover: hover) {
  .mhh-tab:hover:not([aria-pressed='true']) {
    color: var(--dsw-alias-label-primary);
  }
}
.mhh-activity {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-state-success-primary);
}
.mhh-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent);
  border-radius: var(--dsw-radius-sm);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent);
  font-size: 13px;
  line-height: 20px;
}
.mhh-banner > span:first-child {
  min-width: 0;
  overflow-wrap: anywhere;
}
.mhh-detail {
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
}
.mhh-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.mhh-section-title {
  margin: 0;
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}
.mhh-empty {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  padding: 16px;
  border: 0.5px dashed var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md);
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
}
.mhh-empty-title {
  margin: 0;
  font-size: 14px;
  line-height: 20px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.mhh-empty-text {
  margin: 0;
  overflow-wrap: anywhere;
}
.mhh-loading {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
}
.mhh-host-status {
  list-style: none;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 0;
  padding: 0;
}
.mhh-host-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
  padding: 4px 10px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.mhh-chip-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mhh-chip-state {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
}
.mhh-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--dsw-alias-state-idle-primary);
}
.mhh-dot-ok {
  background: var(--dsw-alias-state-success-primary);
}
.mhh-dot-error {
  background: var(--dsw-alias-state-error-primary);
}
.mhh-host-errors {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-state-error-primary);
  overflow-wrap: anywhere;
}
.mhh-host-warnings {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary));
  overflow-wrap: anywhere;
}
.mhh-list {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
}
.mhh-notification {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
  color: inherit;
  text-decoration: none;
}
.mhh-row-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.mhh-row-title {
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  line-height: 20px;
  overflow-wrap: anywhere;
}
.mhh-meta {
  min-width: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.mhh-badge {
  display: inline-flex;
  flex: none;
  align-items: center;
  height: 20px;
  padding: 0 8px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 16px;
  font-weight: 500;
  white-space: nowrap;
}
.mhh-badge-success {
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, transparent);
  color: var(--dsw-alias-state-success-primary);
}
.mhh-badge-warn {
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 16%, transparent);
  color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary));
}
.mhh-badge-error {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, transparent);
  color: var(--dsw-alias-state-error-primary);
}
.mhh-badge-info {
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 14%, transparent);
  color: var(--dsw-alias-state-business-primary);
}
.mhh-projects {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.mhh-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  padding: 14px 16px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
}
.mhh-card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
}
.mhh-project-name {
  display: flex;
  flex: 0 1 auto;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.mhh-project-title {
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  line-height: 20px;
  font-weight: 500;
  overflow-wrap: anywhere;
}
.mhh-project-path {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.mhh-machine {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  max-width: 100%;
}
.mhh-machine-label {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.mhh-select {
  box-sizing: border-box;
  height: 28px;
  max-width: 220px;
  padding: 0 6px;
  border: 0.5px solid var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
}
.mhh-sessions {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0;
  min-width: 0;
}
.mhh-session-link {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
  padding: 8px 10px;
  border: 0.5px solid transparent;
  border-radius: var(--dsw-radius-sm);
  color: inherit;
  text-decoration: none;
}
.mhh-session-title {
  flex: 0 1 auto;
  min-width: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  line-height: 20px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mhh-session-meta {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  max-width: 55%;
}
.mhh-form {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-width: 640px;
  padding: 16px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
}
.mhh-form-title {
  margin: 0;
  font-size: 14px;
  line-height: 20px;
  font-weight: 500;
}
.mhh-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.mhh-field-label {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.mhh-input {
  box-sizing: border-box;
  width: 100%;
  height: 34px;
  padding: 0 10px;
  border: 0.5px solid var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 14px;
  line-height: 22px;
}
.mhh-input::placeholder {
  color: var(--dsw-alias-label-tertiary);
}
.mhh-input:focus-visible {
  outline: none;
  border-color: var(--dsw-alias-state-business-primary);
}
.mhh-help {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.mhh-form-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.mhh-form-error {
  margin: 0;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.mhh-host-list {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
}
.mhh-host-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
}
.mhh-host-main {
  display: flex;
  flex: 1 1 200px;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.mhh-host-name {
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  line-height: 20px;
  overflow-wrap: anywhere;
}
.mhh-host-url {
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.mhh-host-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.mhh-confirm {
  display: flex;
  flex: 1 1 100%;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.mhh-host-access {
  display: flex;
  flex: 1 1 100%;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.mhh-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 20%, transparent);
}
.mhh-modal {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: min(520px, 100%);
  max-height: min(80vh, 640px);
  overflow: auto;
  padding: 18px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  box-shadow: 0 12px 32px color-mix(in srgb, var(--dsw-alias-label-primary) 18%, transparent);
}
.mhh-modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.mhh-modal-title {
  margin: 0;
  font-size: 16px;
  line-height: 24px;
  font-weight: 500;
}
.mhh-modal-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.mhh-modal-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}
.mhh-cf-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.mhh-cf-item {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  width: 100%;
  padding: 8px 10px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  text-align: left;
  cursor: pointer;
}
.mhh-cf-item:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}
.mhh-cf-item:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
@media (hover: hover) {
  .mhh-cf-item:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}
.mhh-cf-item-name {
  font-weight: 500;
  overflow-wrap: anywhere;
}
.mhh-cf-item-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.mhh-cf-detail {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  font-size: 13px;
  line-height: 20px;
}
.mhh-cf-detail-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.mhh-cf-detail-label {
  color: var(--dsw-alias-label-secondary);
}
.mhh-cf-uris {
  margin: 0;
  padding-left: 18px;
  overflow-wrap: anywhere;
}
.mhh-section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
@media (max-width: 767px) {
  .mhh-content {
    padding-inline: 20px;
  }
}
@media (max-width: 640px) {
  .mhh-session-link {
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
  }
  .mhh-session-meta {
    justify-content: flex-start;
    max-width: none;
    width: 100%;
  }
  .mhh-session-title {
    max-width: 100%;
  }
}
@media (pointer: coarse) {
  .mhh-input {
    font-size: 16px;
    height: 38px;
  }
  .mhh-select {
    height: 34px;
    font-size: 14px;
  }
  .mhh-btn {
    height: 36px;
  }
  .mhh-btn-small {
    height: 32px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .mhh-tab,
  .mhh-btn,
  .mhh-notification,
  .mhh-session-link {
    transition: none;
  }
}`

    interface HostListEntry {
      id: string
      name: string
      url: string
      oauth: HostOAuth
    }

    interface HostOAuth {
      connected: boolean
      expiresAt: number | null
    }

    interface AggregateHost {
      id: string
      name?: string
      url?: string
      status?: string
      error?: { code?: string; detail?: string } | null
      notifications?: string
      notificationsError?: { code?: string; detail?: string } | null
      [key: string]: any
    }

    interface Session {
      hostId: string
      sessionId: string
      title?: string | null
      cwd?: string | null
      updatedAt?: number
      running?: boolean
      unread?: boolean
      failed?: boolean
      origin?: string | null
      blank?: boolean
      hostName?: string
      hostUrl?: string
      [key: string]: any
    }

    interface NotificationItem {
      hostId: string
      sessionId: string
      hostName?: string
      hostUrl?: string
      title?: string | null
      kind?: string
      completedTurn?: number
      updatedAt: number
      [key: string]: any
    }

    interface Aggregate {
      hosts: AggregateHost[]
      sessions: Session[]
      notifications: NotificationItem[]
    }

    interface ProjectGroup {
      key: string
      cwd: string | null
      sessions: Session[]
      hostIds: string[]
      latestByHost: Map<string, number>
      latest: number
    }

    function isObject(value: unknown): value is Record<string, any> {
      return typeof value === 'object' && value !== null
    }

    function normalizeHostList(data: unknown): HostListEntry[] | null {
      if (!isObject(data) || !Array.isArray(data.hosts)) return null
      const hosts: HostListEntry[] = []
      for (const host of data.hosts) {
        if (!isObject(host) || typeof host.id !== 'string' || typeof host.name !== 'string' || typeof host.url !== 'string') continue
        const oauth = isObject(host.oauth)
          ? {
            connected: host.oauth.connected === true,
            expiresAt: typeof host.oauth.expiresAt === 'number' && Number.isFinite(host.oauth.expiresAt) ? host.oauth.expiresAt : null,
          }
          : { connected: false, expiresAt: null }
        hosts.push({ id: host.id, name: host.name, url: host.url, oauth })
      }
      return hosts
    }

    function normalizeAggregate(data: unknown): Aggregate | null {
      if (!isObject(data) || !Array.isArray(data.hosts) || !Array.isArray(data.sessions) || !Array.isArray(data.notifications)) return null
      return {
        hosts: data.hosts.filter((host: any) => isObject(host) && typeof host.id === 'string'),
        sessions: data.sessions.filter((session: any) => isObject(session) && typeof session.sessionId === 'string' && typeof session.hostId === 'string'),
        notifications: data.notifications.filter((item: any) => isObject(item) && typeof item.sessionId === 'string' && typeof item.hostId === 'string'),
      }
    }

    async function requestJson(path: string, init?: RequestInit): Promise<{ ok: boolean; status: number; data: any }> {
      const options: RequestInit = init === undefined ? {} : init
      const headers = Object.assign({ accept: 'application/json' }, options.headers === undefined ? {} : options.headers)
      const response = await fetch(`${API_ROOT}${path}`, { cache: 'no-store', ...options, headers })
      let data: unknown = null
      try {
        data = await response.json()
      } catch {
        data = null
      }
      return { ok: response.ok, status: response.status, data }
    }

    function sessionUrl(hostUrl: unknown, sessionId: string): string {
      const base = typeof hostUrl === 'string' ? hostUrl.replace(/\/+$/, '') : ''
      return `${base}/#session=${encodeURIComponent(sessionId)}`
    }

    function formatTimestamp(value: unknown): string {
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return ''
      try {
        const lang = typeof document !== 'undefined' && document.documentElement.lang ? document.documentElement.lang : undefined
        return new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
      } catch {
        return new Date(value).toLocaleString()
      }
    }

    function projectLabel(cwd: unknown, t: Translate): string {
      if (typeof cwd !== 'string' || cwd === '') return t('project.noProject')
      const parts = cwd.split(/[\\/]+/).filter(Boolean)
      const last = parts[parts.length - 1]
      return last !== undefined ? last : cwd
    }

    function displayTitle(title: unknown, t: Translate): string {
      return typeof title === 'string' && title.trim() !== '' ? title : t('session.untitled')
    }

    function errorMessage(error: unknown, t: Translate): string {
      const codes = ['access-required', 'auth-failed', 'timeout', 'unreachable', 'forbidden', 'http', 'protocol', 'remote-error'] as const
      const code = isObject(error) && typeof error.code === 'string' && (codes as readonly string[]).includes(error.code)
        ? error.code as typeof codes[number]
        : 'unreachable'
      const base = t(`error.${code}`)
      const detail = isObject(error) && typeof error.detail === 'string' ? error.detail.trim() : ''
      return detail === '' ? base : `${base} (${detail})`
    }

    const HOST_ERROR_KEYS: Record<string, HubKey> = {
      'invalid-name': 'hosts.error.name',
      'invalid-url': 'hosts.error.url',
      'invalid-token': 'hosts.error.dshToken',
      'invalid-dsh-token': 'hosts.error.dshToken',
      'auth-url-mismatch': 'hosts.error.authUrlMismatch',
      'not-found': 'hosts.error.notFound',
      storage: 'hosts.error.storage',
    }

    function formErrorKey(code: unknown): HubKey {
      return typeof code === 'string' && HOST_ERROR_KEYS[code] !== undefined ? HOST_ERROR_KEYS[code] : 'hosts.error.generic'
    }

    const OAUTH_ERROR_KEYS: Record<string, HubKey> = {
      'oauth-unavailable': 'hosts.oauth.error.unavailable',
      'oauth-registration-failed': 'hosts.oauth.error.registration',
      'oauth-denied': 'hosts.oauth.error.denied',
      'oauth-expired': 'hosts.oauth.error.expired',
      'oauth-token-failed': 'hosts.oauth.error.token',
      'oauth-popup-blocked': 'hosts.oauth.error.popupBlocked',
      'bad-request': 'hosts.oauth.error.restart',
      'not-found': 'hosts.error.notFound',
    }

    function oauthErrorText(code: unknown, detail: unknown, redirectUri: string, t: Translate): string {
      const key = typeof code === 'string' && OAUTH_ERROR_KEYS[code] !== undefined ? OAUTH_ERROR_KEYS[code] : 'hosts.oauth.error.generic'
      const base = t(key, { uri: redirectUri })
      const extra = typeof detail === 'string' ? detail.trim() : ''
      return extra === '' ? base : `${base} (${extra})`
    }

    const CF_SETUP_ERROR_KEYS: Record<string, HubKey> = {
      'cf-not-configured': 'hosts.cfSetup.error.notConfigured',
      'cf-login-required': 'hosts.cfSetup.error.loginRequired',
      'cf-denied': 'hosts.cfSetup.error.denied',
      'cf-expired': 'hosts.cfSetup.error.expired',
      'cf-token-failed': 'hosts.cfSetup.error.token',
      'cf-api-failed': 'hosts.cfSetup.error.api',
      'cf-forbidden': 'hosts.cfSetup.error.forbidden',
      'popup-blocked': 'hosts.cfSetup.error.popupBlocked',
      'not-found': 'hosts.cfSetup.error.notFound',
      storage: 'hosts.cfSetup.error.storage',
      'invalid-id': 'hosts.cfSetup.error.request',
      'invalid-origin': 'hosts.cfSetup.error.request',
      'bad-request': 'hosts.cfSetup.error.request',
    }

    function cfSetupErrorText(code: unknown, detail: unknown, t: Translate): string {
      const key = typeof code === 'string' && CF_SETUP_ERROR_KEYS[code] !== undefined ? CF_SETUP_ERROR_KEYS[code] : 'hosts.cfSetup.error.generic'
      const base = t(key)
      const extra = typeof detail === 'string' ? detail.trim() : ''
      return extra === '' ? base : `${base} (${extra})`
    }

    function groupProjects(sessions: Session[]): ProjectGroup[] {
      const groups = new Map<string, ProjectGroup>()
      for (const session of sessions) {
        const key = typeof session.cwd === 'string' && session.cwd !== '' ? session.cwd : ''
        let group = groups.get(key)
        if (group === undefined) {
          group = {
            key,
            cwd: key === '' ? null : key,
            sessions: [],
            hostIds: [],
            latestByHost: new Map(),
            latest: 0,
          }
          groups.set(key, group)
        }
        group.sessions.push(session)
        const time = typeof session.updatedAt === 'number' && Number.isFinite(session.updatedAt) ? session.updatedAt : 0
        if (time > group.latest) group.latest = time
        const previous = group.latestByHost.get(session.hostId)
        if (previous === undefined || time > previous) group.latestByHost.set(session.hostId, time)
        if (!group.hostIds.includes(session.hostId)) group.hostIds.push(session.hostId)
      }
      const list = [...groups.values()]
      for (const group of list) {
        group.hostIds.sort((left, right) => (group.latestByHost.get(right) ?? 0) - (group.latestByHost.get(left) ?? 0))
      }
      list.sort((left, right) => right.latest - left.latest)
      return list
    }

    function hostDisplay(hostById: Map<string, any>, item: { hostId: string; hostName?: string; hostUrl?: string }): { name: string; url: string } {
      const host = hostById.get(item.hostId)
      if (host !== undefined && typeof host.name === 'string' && typeof host.url === 'string') {
        return { name: host.name, url: host.url }
      }
      return {
        name: typeof item.hostName === 'string' ? item.hostName : item.hostId,
        url: typeof item.hostUrl === 'string' ? item.hostUrl : '',
      }
    }

    function HubIcon(props: { size?: number }) {
      const size = typeof props.size === 'number' ? props.size : 16
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 36 36',
        fill: 'none',
        'aria-hidden': true,
        focusable: false,
      },
      h('circle', { cx: 18, cy: 18, r: 3.2, fill: 'currentColor' }),
      h('circle', { cx: 8.5, cy: 10, r: 2.4, stroke: 'currentColor', strokeWidth: 1.6 }),
      h('circle', { cx: 27.5, cy: 10, r: 2.4, stroke: 'currentColor', strokeWidth: 1.6 }),
      h('circle', { cx: 8.5, cy: 26, r: 2.4, stroke: 'currentColor', strokeWidth: 1.6 }),
      h('circle', { cx: 27.5, cy: 26, r: 2.4, stroke: 'currentColor', strokeWidth: 1.6 }),
      h('path', {
        d: 'M10.4 11.3 15.6 15.7M25.6 11.3 20.4 15.7M10.4 24.7 15.6 20.3M25.6 24.7 20.4 20.3',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
      }))
    }

    function HostStatus(props: { t: Translate; aggregate: Aggregate | null }) {
      const { t, aggregate } = props
      if (aggregate === null) return null
      const hosts = aggregate.hosts
      if (hosts.length === 0) return null
      const errors = []
      const warnings = []
      for (const host of hosts) {
        if (host.status === 'error' && host.error !== null && host.error !== undefined) {
          errors.push(h('li', { key: host.id }, `${host.name}: ${errorMessage(host.error, t)}`))
        }
        if (host.status === 'ok' && host.notifications === 'error') {
          warnings.push(h('li', { key: host.id }, `${host.name}: ${t('host.notificationsUnavailable')} — ${errorMessage(host.notificationsError, t)}`))
        }
      }
      return h('div', { className: 'mhh-section' },
        h('ul', { className: 'mhh-host-status', 'aria-label': t('hostStatus.label') },
          hosts.map(host => h('li', { key: host.id, className: 'mhh-host-chip' },
            h('span', {
              className: `mhh-dot ${host.status === 'error' ? 'mhh-dot-error' : 'mhh-dot-ok'}`,
              'aria-hidden': true,
            }),
            h('span', { className: 'mhh-chip-name' }, host.name),
            h('span', { className: 'mhh-chip-state' }, host.status === 'error' ? t('host.unavailable') : t('host.connected')),
          )),
        ),
        errors.length > 0 ? h('ul', { className: 'mhh-host-errors' }, errors) : null,
        warnings.length > 0 ? h('ul', { className: 'mhh-host-warnings' }, warnings) : null,
      )
    }

    function NotificationList(props: { t: Translate; notifications: NotificationItem[]; hostById: Map<string, any> }) {
      const { t, notifications, hostById } = props
      return h('section', { className: 'mhh-section', 'aria-labelledby': 'mhh-notifications-title' },
        h('h2', { id: 'mhh-notifications-title', className: 'mhh-section-title' }, t('notifications.title')),
        notifications.length === 0
          ? h('p', { className: 'mhh-loading' }, t('notifications.empty'))
          : h('ul', { className: 'mhh-list' },
            notifications.map((item) => {
              const host = hostDisplay(hostById, item)
              const failed = item.kind === 'failed'
              return h('li', { key: `${item.hostId}:${item.sessionId}:${item.completedTurn}:${item.kind}` },
                h('a', {
                  className: 'mhh-notification',
                  href: sessionUrl(host.url, item.sessionId),
                  target: '_blank',
                  rel: 'noopener noreferrer',
                  'aria-label': `${failed ? t('notifications.failed') : t('notifications.completed')}: ${displayTitle(item.title, t)} (${host.name})`,
                },
                h('span', { className: `mhh-badge ${failed ? 'mhh-badge-error' : 'mhh-badge-success'}` },
                  failed ? t('notifications.failed') : t('notifications.completed')),
                h('span', { className: 'mhh-row-main' },
                  h('span', { className: 'mhh-row-title' }, displayTitle(item.title, t)),
                  h('span', { className: 'mhh-meta' }, `${host.name}${item.updatedAt > 0 ? ` · ${formatTimestamp(item.updatedAt)}` : ''}`),
                ),
                ),
              )
            }),
          ),
      )
    }

    function SessionRow(props: { t: Translate; session: Session; host: { name: string; url: string } }) {
      const { t, session, host } = props
      const time = formatTimestamp(session.updatedAt)
      const badges = []
      if (session.running === true) badges.push(h('span', { key: 'running', className: 'mhh-badge mhh-badge-info' }, t('session.running')))
      if (session.unread === true) badges.push(h('span', { key: 'unread', className: 'mhh-badge mhh-badge-warn' }, t('session.unread')))
      if (session.failed === true) badges.push(h('span', { key: 'failed', className: 'mhh-badge mhh-badge-error' }, t('session.failed')))
      return h('li', null,
        h('a', {
          className: 'mhh-session-link',
          href: sessionUrl(host.url, session.sessionId),
          target: '_blank',
          rel: 'noopener noreferrer',
          'aria-label': `${t('session.open')}: ${displayTitle(session.title, t)} (${host.name})`,
        },
        h('span', { className: 'mhh-session-title' }, displayTitle(session.title, t)),
        h('span', { className: 'mhh-session-meta' },
          h('span', { className: 'mhh-meta' }, `${host.name}${time === '' ? '' : ` · ${time}`}`),
          badges,
        ),
        ),
      )
    }

    function ProjectCard(props: {
      t: Translate
      project: ProjectGroup
      hostById: Map<string, any>
      selectedHostId: string | undefined
      onSelectHost: (projectKey: string, hostId: string) => void
    }) {
      const { t, project, hostById, selectedHostId, onSelectHost } = props
      const label = projectLabel(project.cwd, t)
      const hostOptions = project.hostIds.map((hostId) => {
        const host = hostById.get(hostId)
        return { id: hostId, name: host !== undefined && typeof host.name === 'string' ? host.name : hostId }
      })
      const selected = hostOptions.some(option => option.id === selectedHostId) ? selectedHostId : hostOptions[0]?.id ?? ''
      const sessions = project.sessions
        .filter(session => session.hostId === selected)
        .sort((left, right) => (right.updatedAt || 0) - (left.updatedAt || 0))
      const latest = sessions[0]
      const latestHost = latest === undefined ? undefined : hostDisplay(hostById, latest)
      return h('section', { className: 'mhh-card', 'aria-label': t('project.label', { project: label }) },
        h('div', { className: 'mhh-card-head' },
          h('div', { className: 'mhh-project-name' },
            h('h3', { className: 'mhh-project-title' }, label),
            project.cwd !== null ? h('p', { className: 'mhh-project-path', title: project.cwd }, project.cwd) : null,
          ),
          h('div', { className: 'mhh-machine' },
            h('span', { className: 'mhh-machine-label', 'aria-hidden': true }, t('project.machine')),
            h('select', {
              className: 'mhh-select',
              'aria-label': t('project.machineLabel', { project: label }),
              value: selected,
              onChange: (event: any) => { onSelectHost(project.key, event.target.value) },
            }, hostOptions.map(option => h('option', { key: option.id, value: option.id }, option.name))),
            h('button', {
              type: 'button',
              className: 'mhh-btn mhh-btn-primary mhh-btn-small',
              disabled: latest === undefined || latestHost === undefined,
              'aria-label': t('project.openLatest', { project: label }),
              onClick: () => {
                if (latest !== undefined && latestHost !== undefined) {
                  window.open(sessionUrl(latestHost.url, latest.sessionId), '_blank', 'noopener,noreferrer')
                }
              },
            }, t('project.open')),
          ),
        ),
        h('ul', { className: 'mhh-sessions' },
          sessions.map(session => h(SessionRow, {
            key: `${session.hostId}:${session.sessionId}`,
            t,
            session,
            host: hostDisplay(hostById, session),
          })),
        ),
      )
    }

    function SessionsTab(props: {
      t: Translate
      aggregate: Aggregate | null
      hosts: HostListEntry[]
      hostsLoaded: boolean
      loading: boolean
      loadError: string | null
      onOpenHosts: () => void
    }) {
      const { t, aggregate, hosts, hostsLoaded, loading, loadError, onOpenHosts } = props
      const byId = aggregate === null ? hosts : aggregate.hosts
      const hostById = useMemo(() => {
        const map = new Map<string, any>()
        for (const host of byId) {
          if (isObject(host) && typeof host.id === 'string' && typeof host.name === 'string' && typeof host.url === 'string') {
            map.set(host.id, host)
          }
        }
        return map
      }, [byId])
      const projects = useMemo(() => groupProjects(aggregate === null ? [] : aggregate.sessions), [aggregate])
      const [machineByProject, setMachineByProject] = useState<Record<string, string>>({})
      const selectHost = useCallback((projectKey: string, hostId: string) => {
        setMachineByProject(previous => Object.assign({}, previous, { [projectKey]: hostId }))
      }, [])
      if (loading && aggregate === null) {
        return h('p', { className: 'mhh-loading', role: 'status' }, t('loading'))
      }
      if (aggregate === null) return null
      if (hostsLoaded && hosts.length === 0 && loadError === null) {
        return h('div', { className: 'mhh-empty' },
          h('p', { className: 'mhh-empty-title' }, t('noHosts.title')),
          h('p', { className: 'mhh-empty-text' }, t('noHosts.body')),
          h('button', { type: 'button', className: 'mhh-btn mhh-btn-primary mhh-btn-small', onClick: onOpenHosts }, t('openHosts')),
        )
      }
      return h(React.Fragment, null,
        h(HostStatus, { t, aggregate }),
        h(NotificationList, { t, notifications: aggregate.notifications, hostById }),
        h('section', { className: 'mhh-section', 'aria-labelledby': 'mhh-projects-title' },
          h('h2', { id: 'mhh-projects-title', className: 'mhh-section-title' }, t('projects.title')),
          projects.length === 0
            ? h('p', { className: 'mhh-loading' }, t('projects.empty'))
            : h('div', { className: 'mhh-projects' },
              projects.map((project) => {
                const chosen = machineByProject[project.key]
                const selectedHostId = chosen !== undefined && project.hostIds.includes(chosen) ? chosen : project.hostIds[0]
                return h(ProjectCard, {
                  key: project.key === '' ? '__no_project__' : project.key,
                  t,
                  project,
                  hostById,
                  selectedHostId,
                  onSelectHost: selectHost,
                })
              }),
            ),
        ),
      )
    }

    function authUrlBase(raw: string): string | null {
      const text = raw.trim()
      if (!/^https?:\/\//i.test(text)) return null
      if (/[\s\u0000-\u001f\u007f]/.test(text)) return null
      let parsed: URL
      try {
        parsed = new URL(text)
      } catch {
        return null
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
      if (parsed.username !== '' || parsed.password !== '' || parsed.hash !== '') return null
      const tokens = parsed.searchParams.getAll('token')
      if (tokens.length !== 1) return null
      const token = tokens[0]
      if (token === undefined || token.trim() === '' || /[\s\u0000-\u001f\u007f]/.test(token.trim())) return null
      let path = parsed.pathname.replace(/\/+$/, '')
      if (path === '/connect') path = ''
      else if (path.endsWith('/connect')) path = path.slice(0, -'/connect'.length)
      return `${parsed.origin}${path}`
    }

    function HostForm(props: {
      t: Translate
      host: HostListEntry | null
      onSaved: (host: any) => void | Promise<void>
      onCancel: () => void
    }) {
      const { t, host, onSaved, onCancel } = props
      const editing = host !== null
      const [name, setName] = useState(host !== null ? host.name : '')
      const [url, setUrl] = useState(host !== null ? host.url : '')
      const [dshToken, setDshToken] = useState('')
      const [saving, setSaving] = useState<boolean>(false)
      const [errorKey, setErrorKey] = useState<HubKey | null>(null)
      const autoUrlRef = useRef<string | null>(null)
      const submit = useCallback(async (event: any) => {
        event.preventDefault()
        if (saving) return
        setSaving(true)
        setErrorKey(null)
        const payload: Record<string, any> = { action: 'save', name, url, dshToken }
        if (host !== null) payload.id = host.id
        try {
          const result = await requestJson('/hosts', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          })
          const data = result.data
          if (!result.ok || !isObject(data) || data.ok !== true) {
            const code = isObject(data) && isObject(data.error) ? data.error.code : undefined
            setErrorKey(formErrorKey(code))
            return
          }
          await onSaved(isObject(data.host) ? data.host : null)
        } catch {
          setErrorKey('hosts.error.storage')
        } finally {
          setSaving(false)
        }
      }, [editing, host, name, url, dshToken, saving, onSaved])
      return h('form', { className: 'mhh-form', onSubmit: submit, noValidate: true },
        h('h3', { className: 'mhh-form-title' }, editing ? t('hosts.formTitleEdit') : t('hosts.formTitleAdd')),
        errorKey !== null ? h('p', { className: 'mhh-form-error', role: 'alert' }, t(errorKey)) : null,
        h('label', { className: 'mhh-field' },
          h('span', { className: 'mhh-field-label' }, t('hosts.name')),
          h('input', {
            className: 'mhh-input',
            type: 'text',
            name: 'name',
            value: name,
            placeholder: t('hosts.namePlaceholder'),
            autoComplete: 'off',
            maxLength: 80,
            required: true,
            disabled: saving,
            onChange: (event: any) => { setName(event.target.value) },
          }),
        ),
        h('label', { className: 'mhh-field' },
          h('span', { className: 'mhh-field-label' }, t('hosts.url')),
          h('input', {
            className: 'mhh-input',
            type: 'url',
            name: 'url',
            value: url,
            placeholder: t('hosts.urlPlaceholder'),
            autoComplete: 'off',
            inputMode: 'url',
            spellCheck: false,
            maxLength: 2048,
            required: true,
            disabled: saving,
            onChange: (event: any) => {
              autoUrlRef.current = null
              setUrl(event.target.value)
            },
          }),
        ),
        h('label', { className: 'mhh-field' },
          h('span', { className: 'mhh-field-label' }, t('hosts.dshToken')),
          h('input', {
            className: 'mhh-input',
            type: 'password',
            name: 'dshToken',
            value: dshToken,
            placeholder: editing ? t('hosts.dshTokenPlaceholderKeep') : t('hosts.dshTokenPlaceholderNew'),
            autoComplete: 'off',
            spellCheck: false,
            maxLength: 4096,
            disabled: saving,
            onChange: (event: any) => {
              const value = event.target.value
              setDshToken(value)
              const derived = authUrlBase(value)
              if (derived === null) return
              if (url.trim() === '' || url === autoUrlRef.current) {
                autoUrlRef.current = derived
                setUrl(derived)
              }
            },
          }),
        ),
        h('p', { className: 'mhh-help' }, t('hosts.dshTokenHelp')),
        h('div', { className: 'mhh-form-actions' },
          h('button', { type: 'submit', className: 'mhh-btn mhh-btn-primary', disabled: saving }, saving ? t('hosts.saving') : t('hosts.save')),
          h('button', { type: 'button', className: 'mhh-btn', disabled: saving, onClick: onCancel }, t('hosts.cancel')),
        ),
      )
    }

    function CfSetupDialog(props: { t: Translate; host: HostListEntry; onClose: () => void; onSignIn: () => void }) {
      const { t, host, onClose, onSignIn } = props
      const origin = typeof window !== 'undefined' && window.location ? window.location.origin : ''
      const [view, setView] = useState<string>('loading')
      const [accounts, setAccounts] = useState<any[]>([])
      const [accountId, setAccountId] = useState<string | null>(null)
      const [apps, setApps] = useState<any[] | null>(null)
      const [appId, setAppId] = useState<string | null>(null)
      const [preview, setPreview] = useState<any>(null)
      const [applied, setApplied] = useState<{ verified: boolean } | null>(null)
      const [error, setError] = useState<{ code: string; detail: string } | null>(null)
      const [busy, setBusy] = useState<boolean>(false)
      const [loginFlow, setLoginFlow] = useState<{ state: string; relayOrigin: string } | null>(null)
      const popupRef = useRef<Window | null>(null)
      const loginRef = useRef<{ state: string; relayOrigin: string } | null>(null)
      const aliveRef = useRef(true)
      const dialogRef = useRef<HTMLDivElement | null>(null)
      const closeRef = useRef<HTMLButtonElement | null>(null)

      const post = useCallback(async (body: Record<string, any>): Promise<{ ok: true; data: any } | { ok: false; code: string; detail: string }> => {
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        const timer = controller === null ? null : setTimeout(() => { controller.abort() }, 30000)
        try {
          const result = await requestJson('/hosts', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
            ...(controller === null ? {} : { signal: controller.signal }),
          })
          const data = isObject(result.data) ? result.data : null
          if (result.ok && data !== null && data.ok === true) return { ok: true, data }
          const failure = data !== null && isObject(data.error) ? data.error : {}
          return {
            ok: false,
            code: typeof failure.code === 'string' ? failure.code : '',
            detail: typeof failure.detail === 'string' ? failure.detail : '',
          }
        } catch {
          return { ok: false, code: '', detail: '' }
        } finally {
          if (timer !== null) clearTimeout(timer)
        }
      }, [])

      async function loadAccounts() {
        if (!aliveRef.current) return
        setBusy(true)
        setError(null)
        setView('loading')
        const result = await post({ action: 'cf-setup-accounts' })
        if (!aliveRef.current) return
        setBusy(false)
        if (!result.ok) {
          if (result.code === 'cf-login-required') {
            setView('login')
            return
          }
          setError({ code: result.code, detail: result.detail })
          return
        }
        const list = Array.isArray(result.data.accounts)
          ? result.data.accounts.filter((account: any) => isObject(account) && typeof account.id === 'string')
          : []
        setAccounts(list)
        const firstAccount = list[0]
        if (list.length === 1 && firstAccount !== undefined) {
          void selectAccount(firstAccount.id)
          return
        }
        setView('accounts')
      }

      async function selectAccount(id: string) {
        if (!aliveRef.current) return
        setAccountId(id)
        setApps(null)
        setAppId(null)
        setPreview(null)
        setError(null)
        setView('apps')
        setBusy(true)
        const result = await post({ action: 'cf-setup-apps', hostId: host.id, accountId: id })
        if (!aliveRef.current) return
        setBusy(false)
        if (!result.ok) {
          if (result.code === 'cf-login-required') {
            setView('login')
            return
          }
          setError({ code: result.code, detail: result.detail })
          return
        }
        const list = Array.isArray(result.data.apps)
          ? result.data.apps.filter((app: any) => isObject(app) && typeof app.id === 'string')
          : []
        setApps(list)
        const matching = list.filter((app: any) => app.matchesHost === true)
        const firstMatch = matching[0]
        if (matching.length === 1 && firstMatch !== undefined) void selectApp(firstMatch.id, id)
      }

      async function selectApp(id: string, account: string) {
        if (!aliveRef.current) return
        setAppId(id)
        setPreview(null)
        setError(null)
        setView('preview')
        setBusy(true)
        const result = await post({ action: 'cf-setup-preview', hostId: host.id, accountId: account, appId: id, origin })
        if (!aliveRef.current) return
        setBusy(false)
        if (!result.ok) {
          if (result.code === 'cf-login-required') {
            setView('login')
            return
          }
          setError({ code: result.code, detail: result.detail })
          return
        }
        if (!isObject(result.data.preview)) {
          setError({ code: '', detail: '' })
          return
        }
        setPreview(result.data.preview)
      }

      async function applySetup() {
        if (accountId === null || appId === null) return
        setError(null)
        setBusy(true)
        const result = await post({ action: 'cf-setup-apply', hostId: host.id, accountId, appId, origin })
        if (!aliveRef.current) return
        setBusy(false)
        if (!result.ok) {
          if (result.code === 'cf-login-required') {
            setView('login')
            return
          }
          setError({ code: result.code, detail: result.detail })
          return
        }
        setApplied({ verified: result.data.verified === true })
        setView('done')
      }

      async function completeLogin(data: any) {
        setBusy(true)
        setError(null)
        const result = await post({
          action: 'cf-login-complete',
          state: typeof data.state === 'string' ? data.state : '',
          code: typeof data.code === 'string' ? data.code : '',
          error: typeof data.error === 'string' ? data.error : '',
          error_description: typeof data.error_description === 'string' ? data.error_description : '',
        })
        if (!aliveRef.current) return
        if (!result.ok) {
          setBusy(false)
          setError({ code: result.code, detail: result.detail })
          setView('login')
          return
        }
        try {
          if (popupRef.current !== null) popupRef.current.close()
        } catch {
          // The relay page already closed the popup.
        }
        popupRef.current = null
        await loadAccounts()
      }

      async function startLogin() {
        if (busy) return
        setError(null)
        if (typeof window === 'undefined' || typeof window.open !== 'function') return
        setBusy(true)
        const popup = window.open('about:blank', 'multi-host-hub-cf-login', 'popup,width=560,height=720')
        if (popup == null) {
          setBusy(false)
          setError({ code: 'popup-blocked', detail: '' })
          return
        }
        popupRef.current = popup
        const result = await post({ action: 'cf-login-start', id: host.id })
        if (!aliveRef.current) return
        if (!result.ok || typeof result.data.authorizeUrl !== 'string' || typeof result.data.redirectUri !== 'string') {
          try { popup.close() } catch { /* popup already closed */ }
          popupRef.current = null
          setBusy(false)
          if (!result.ok) setError({ code: result.code, detail: result.detail })
          else setError({ code: '', detail: '' })
          return
        }
        let relayOrigin = ''
        let state = ''
        try { relayOrigin = new URL(result.data.redirectUri).origin } catch { relayOrigin = '' }
        try { state = new URL(result.data.authorizeUrl).searchParams.get('state') ?? '' } catch { state = '' }
        loginRef.current = { state, relayOrigin }
        setLoginFlow({ state, relayOrigin })
        setBusy(false)
        try { popup.location.href = result.data.authorizeUrl } catch { /* the user can close the blank window */ }
      }

      useEffect(() => {
        aliveRef.current = true
        void loadAccounts()
        return () => { aliveRef.current = false }
      }, [])

      useEffect(() => {
        const previous: HTMLElement | null = typeof document !== 'undefined' ? document.activeElement as HTMLElement | null : null
        const closeButton = closeRef.current
        if (closeButton != null && typeof closeButton.focus === 'function') closeButton.focus()
        return () => {
          if (previous != null && typeof previous.focus === 'function') previous.focus()
        }
      }, [])

      useEffect(() => {
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined
        const onKeyDown = (event: KeyboardEvent): void => {
          if (event.key === 'Escape') {
            if (typeof event.preventDefault === 'function') event.preventDefault()
            onClose()
            return
          }
          if (event.key !== 'Tab') return
          const container = dialogRef.current
          if (container == null || typeof container.querySelectorAll !== 'function') return
          const focusable: any[] = [...container.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
            .filter((node: any) => node.disabled !== true)
          if (focusable.length === 0) return
          const first = focusable[0]
          const last = focusable[focusable.length - 1]
          const active = typeof document !== 'undefined' ? document.activeElement : null
          if (event.shiftKey === true && active === first) {
            if (typeof event.preventDefault === 'function') event.preventDefault()
            last.focus()
            return
          }
          if (event.shiftKey !== true && active === last) {
            if (typeof event.preventDefault === 'function') event.preventDefault()
            first.focus()
          }
        }
        window.addEventListener('keydown', onKeyDown)
        return () => { window.removeEventListener('keydown', onKeyDown) }
      }, [onClose])

      useEffect(() => () => {
        const popup = popupRef.current
        popupRef.current = null
        loginRef.current = null
        if (popup != null) {
          try { popup.close() } catch { /* popup already closed */ }
        }
      }, [])

      useEffect(() => {
        if (loginFlow === null || typeof window === 'undefined') return undefined
        const flowOrigin = loginFlow.relayOrigin
        const onMessage = (event: MessageEvent): void => {
          if (event.origin !== flowOrigin) return
          if (event.source === null || event.source !== popupRef.current) return
          const data = event.data
          if (!isObject(data) || data.type !== 'multi-host-hub:cf-oauth') return
          const flow = loginRef.current
          if (flow === null) return
          if (typeof data.state !== 'string' || flow.state === '' || data.state !== flow.state) return
          loginRef.current = null
          setLoginFlow(null)
          void completeLogin(data)
        }
        window.addEventListener('message', onMessage)
        return () => { window.removeEventListener('message', onMessage) }
      }, [loginFlow])

      useEffect(() => {
        if (loginFlow === null) return undefined
        let cancelled = false
        let closing = false
        const timer = setInterval(() => {
          if (cancelled || closing) return
          const popup = popupRef.current
          if (popup === null || popup.closed !== true) return
          closing = true
          setTimeout(() => {
            if (cancelled || loginRef.current === null) return
            loginRef.current = null
            popupRef.current = null
            setLoginFlow(null)
            setBusy(false)
          }, 600)
        }, 300)
        const timeout = setTimeout(() => {
          if (cancelled) return
          loginRef.current = null
          popupRef.current = null
          setLoginFlow(null)
          setBusy(false)
        }, 600000)
        return () => {
          cancelled = true
          clearInterval(timer)
          clearTimeout(timeout)
        }
      }, [loginFlow])

      const errorNode = error !== null
        ? h('p', { className: 'mhh-form-error', role: 'alert' }, cfSetupErrorText(error.code, error.detail, t))
        : null

      const body = (() => {
        if (view === 'login') {
          return [
            errorNode,
            h('h3', { className: 'mhh-modal-title' }, t('hosts.cfSetup.login.title')),
            h('p', { className: 'mhh-help' }, t('hosts.cfSetup.login.body')),
            h('div', { className: 'mhh-modal-actions' },
              h('button', {
                type: 'button',
                className: 'mhh-btn mhh-btn-primary',
                disabled: busy || loginFlow !== null,
                onClick: () => { void startLogin() },
              }, t('hosts.cfSetup.login.button')),
            ),
            loginFlow !== null ? h('p', { className: 'mhh-help' }, t('hosts.cfSetup.login.waiting')) : null,
          ]
        }
        if (view === 'accounts') {
          return [
            errorNode,
            h('h3', { className: 'mhh-modal-title' }, t('hosts.cfSetup.accounts.title')),
            h('p', { className: 'mhh-help' }, t('hosts.cfSetup.accounts.body')),
            accounts.length === 0
              ? h('p', { className: 'mhh-help' }, t('hosts.cfSetup.accounts.empty'))
              : h('ul', { className: 'mhh-cf-list' }, accounts.map(account =>
                h('li', { key: account.id },
                  h('button', {
                    type: 'button',
                    className: 'mhh-cf-item',
                    disabled: busy,
                    onClick: () => { void selectAccount(account.id) },
                  },
                    h('span', { className: 'mhh-cf-item-name' }, account.name),
                    h('span', { className: 'mhh-cf-item-meta' }, account.id),
                  ),
                ),
              )),
          ]
        }
        if (view === 'apps') {
          return [
            errorNode,
            h('h3', { className: 'mhh-modal-title' }, t('hosts.cfSetup.apps.title')),
            h('p', { className: 'mhh-help' }, t('hosts.cfSetup.apps.body')),
            apps === null
              ? (error !== null ? null : h('p', { className: 'mhh-loading', role: 'status' }, t('hosts.cfSetup.loading')))
              : apps.length === 0
                ? h('p', { className: 'mhh-help' }, t('hosts.cfSetup.apps.empty'))
                : h('ul', { className: 'mhh-cf-list' }, apps.map(app =>
                  h('li', { key: app.id },
                    h('button', {
                      type: 'button',
                      className: 'mhh-cf-item',
                      disabled: busy,
                      onClick: () => { if (accountId !== null) void selectApp(app.id, accountId) },
                    },
                      h('span', { className: 'mhh-cf-item-name' }, app.name !== '' ? app.name : app.id),
                      h('span', { className: 'mhh-cf-item-meta' },
                        app.domain,
                        app.matchesHost === true
                          ? h('span', { className: 'mhh-badge mhh-badge-success' }, t('hosts.cfSetup.apps.matchesHost'))
                          : null,
                      ),
                    ),
                  ),
                )),
          ]
        }
        if (view === 'preview') {
          if (preview === null) {
            return error !== null ? [errorNode] : [h('p', { className: 'mhh-loading', role: 'status' }, t('hosts.cfSetup.loading'))]
          }
          const onOff = (value: unknown): string => value === true ? t('hosts.cfSetup.preview.on') : t('hosts.cfSetup.preview.off')
          const change = (before: string, after: string): string => t('hosts.cfSetup.preview.change', { before, after })
          const grantBefore = isObject(preview.grantBefore) ? preview.grantBefore : {}
          const grantAfter = isObject(preview.grantAfter) ? preview.grantAfter : {}
          const added = Array.isArray(preview.addedUris) ? preview.addedUris : []
          const allowedAfter = Array.isArray(preview.allowedUrisAfter) ? preview.allowedUrisAfter : []
          const previewApp = isObject(preview.app) ? preview.app : {}
          return [
            errorNode,
            h('h3', { className: 'mhh-modal-title' }, t('hosts.cfSetup.preview.title')),
            preview.matchesHost === false
              ? h('p', { className: 'mhh-form-error', role: 'alert' }, t('hosts.cfSetup.preview.hostMismatch'))
              : null,
            h('div', { className: 'mhh-cf-detail' },
              h('div', { className: 'mhh-cf-detail-row' },
                h('span', { className: 'mhh-cf-detail-label' }, t('hosts.cfSetup.preview.app')),
                h('span', null, `${previewApp.name ?? ''} (${previewApp.domain ?? ''})`),
              ),
              h('div', { className: 'mhh-cf-detail-row' },
                h('span', { className: 'mhh-cf-detail-label' }, t('hosts.cfSetup.preview.managedOAuth')),
                h('span', null, change(onOff(preview.enabledBefore), onOff(preview.enabledAfter))),
              ),
              h('div', { className: 'mhh-cf-detail-row' },
                h('span', { className: 'mhh-cf-detail-label' }, t('hosts.cfSetup.preview.dynamicRegistration')),
                h('span', null, change(onOff(preview.dynamicRegistrationBefore), onOff(preview.dynamicRegistrationAfter))),
              ),
              h('div', { className: 'mhh-cf-detail-row' },
                h('span', { className: 'mhh-cf-detail-label' }, t('hosts.cfSetup.preview.addedUris')),
                added.length === 0
                  ? h('span', null, t('hosts.cfSetup.preview.none'))
                  : h('ul', { className: 'mhh-cf-uris' }, added.map((uri: any) => h('li', { key: uri }, uri))),
              ),
              h('div', { className: 'mhh-cf-detail-row' },
                h('span', { className: 'mhh-cf-detail-label' }, t('hosts.cfSetup.preview.allowedUris')),
                h('ul', { className: 'mhh-cf-uris' }, allowedAfter.map((uri: any) => h('li', { key: uri }, uri))),
              ),
              h('div', { className: 'mhh-cf-detail-row' },
                h('span', { className: 'mhh-cf-detail-label' }, t('hosts.cfSetup.preview.grant')),
              ),
              h('div', { className: 'mhh-cf-detail-row' },
                h('span', { className: 'mhh-cf-detail-label' }, t('hosts.cfSetup.preview.accessTokenLifetime')),
                h('span', null, change(
                  String(grantBefore.access_token_lifetime ?? ''),
                  String(grantAfter.access_token_lifetime ?? ''),
                )),
              ),
              h('div', { className: 'mhh-cf-detail-row' },
                h('span', { className: 'mhh-cf-detail-label' }, t('hosts.cfSetup.preview.sessionDuration')),
                h('span', null, change(
                  String(grantBefore.session_duration ?? ''),
                  String(grantAfter.session_duration ?? ''),
                )),
              ),
            ),
            h('div', { className: 'mhh-modal-actions' },
              h('button', {
                type: 'button',
                className: 'mhh-btn mhh-btn-primary',
                disabled: busy,
                onClick: () => { void applySetup() },
              }, busy ? t('hosts.cfSetup.applying') : t('hosts.cfSetup.apply')),
            ),
          ]
        }
        if (view === 'done') {
          return [
            errorNode,
            h('h3', { className: 'mhh-modal-title' }, t('hosts.cfSetup.done.title')),
            h('p', { className: 'mhh-help' }, t('hosts.cfSetup.done.body')),
            applied !== null && applied.verified !== true
              ? h('p', { className: 'mhh-form-error', role: 'alert' }, t('hosts.cfSetup.done.unverified'))
              : null,
            h('div', { className: 'mhh-modal-actions' },
              h('button', {
                type: 'button',
                className: 'mhh-btn mhh-btn-primary',
                onClick: onSignIn,
              }, t('hosts.cfSetup.done.signIn')),
            ),
          ]
        }
        return error !== null
          ? [errorNode]
          : [h('p', { className: 'mhh-loading', role: 'status' }, t('hosts.cfSetup.loading'))]
      })()

      let retry: (() => void) | null = null
      if (error !== null) {
        if (view === 'loading') retry = () => { void loadAccounts() }
        else if (view === 'apps' && accountId !== null) retry = () => { void selectAccount(accountId) }
        else if (view === 'preview' && accountId !== null && appId !== null) retry = () => { void selectApp(appId, accountId) }
      }

      return h('div', { className: 'mhh-modal-backdrop' },
        h('div', {
          ref: dialogRef,
          className: 'mhh-modal',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('hosts.cfSetup.title', { name: host.name }),
        },
          h('div', { className: 'mhh-modal-head' },
            h('h2', { className: 'mhh-modal-title' }, t('hosts.cfSetup.title', { name: host.name })),
            h('button', { ref: closeRef, type: 'button', className: 'mhh-btn mhh-btn-small', onClick: onClose }, t('hosts.cfSetup.close')),
          ),
          h('div', { className: 'mhh-modal-body' }, ...body),
          h('div', { className: 'mhh-modal-actions' },
            retry !== null
              ? h('button', { type: 'button', className: 'mhh-btn', disabled: busy, onClick: retry }, t('retry'))
              : null,
            h('button', { type: 'button', className: 'mhh-btn', onClick: onClose }, t('hosts.cfSetup.close')),
          ),
        ),
      )
    }

    function HostsTab(props: {
      t: Translate
      hosts: HostListEntry[]
      hostStatus: Record<string, any> | undefined
      loaded: boolean
      loading: boolean
      onChanged: (kind: string) => void | Promise<void>
    }) {
      const { t, hosts, hostStatus, loaded, loading, onChanged } = props
      const [editing, setEditing] = useState<string | null>(null)
      const [confirming, setConfirming] = useState<string | null>(null)
      const [busy, setBusy] = useState<boolean>(false)
      const [errorKey, setErrorKey] = useState<HubKey | null>(null)
      const [oauthError, setOauthError] = useState<{ code: string; detail: string } | null>(null)
      const [pendingFlow, setPendingFlow] = useState<{ hostId: string; wasConnected: boolean; expiresAt: number | null } | null>(null)
      const [setupHost, setSetupHost] = useState<HostListEntry | null>(null)
      const popupRef = useRef<Window | null>(null)
      const redirectUri = typeof window !== 'undefined' && window.location ? `${window.location.origin}/api/multi-host-hub/oauth/callback` : ''
      useEffect(() => {
        if (editing !== null && editing !== 'new' && !hosts.some(host => host.id === editing)) {
          setEditing(null)
        }
      }, [hosts, editing])
      useEffect(() => {
        if (setupHost !== null && !hosts.some(host => host.id === setupHost.id)) {
          setSetupHost(null)
        }
      }, [hosts, setupHost])
      useEffect(() => {
        if (typeof window === 'undefined') return undefined
        const onMessage = (event: MessageEvent): void => {
          if (event.origin !== window.location.origin) return
          const data = event.data
          if (!isObject(data) || data.type !== 'multi-host-hub:oauth') return
          setPendingFlow(null)
          if (data.ok === true) {
            setOauthError(null)
            setErrorKey(null)
            void onChanged('oauth')
          } else {
            setOauthError({
              code: typeof data.code === 'string' ? data.code : 'oauth-token-failed',
              detail: typeof data.detail === 'string' ? data.detail : '',
            })
          }
        }
        window.addEventListener('message', onMessage)
        return () => { window.removeEventListener('message', onMessage) }
      }, [onChanged])
      useEffect(() => {
        if (pendingFlow === null) return undefined
        const flow = pendingFlow
        let cancelled = false
        const timer = setInterval(async () => {
          if (cancelled) return
          try {
            const result = await requestJson('/hosts')
            if (cancelled || !result.ok || !isObject(result.data) || !Array.isArray(result.data.hosts)) return
            const target = result.data.hosts.find((host: any) => isObject(host) && host.id === flow.hostId)
            const oauth = isObject(target) && isObject(target.oauth) ? target.oauth : null
            if (oauth !== null && oauth.connected === true) {
              const expiresAt = typeof oauth.expiresAt === 'number' ? oauth.expiresAt : null
              if (flow.wasConnected !== true || expiresAt !== flow.expiresAt) {
                clearInterval(timer)
                setPendingFlow(null)
                setOauthError(null)
                await onChanged('oauth')
                return
              }
            }
            if (popupRef.current !== null && popupRef.current.closed) {
              clearInterval(timer)
              setPendingFlow(null)
              void onChanged('oauth')
            }
          } catch {
            // Polling continues until the flow resolves or its timeout elapses.
          }
        }, 1500)
        const timeout = setTimeout(() => {
          if (!cancelled) setPendingFlow(null)
        }, 300000)
        return () => {
          cancelled = true
          clearInterval(timer)
          clearTimeout(timeout)
        }
      }, [pendingFlow, onChanged])
      const editingHost = editing !== null && editing !== 'new' ? hosts.find(host => host.id === editing) || null : null
      const signIn = useCallback(async (host: HostListEntry) => {
        setOauthError(null)
        setErrorKey(null)
        if (typeof window === 'undefined' || typeof window.open !== 'function') return
        const popup = window.open('about:blank', 'multi-host-hub-oauth', 'popup,width=560,height=720')
        if (popup === null || popup === undefined) {
          setOauthError({ code: 'oauth-popup-blocked', detail: '' })
          return
        }
        popupRef.current = popup
        const hostOAuth = isObject(host.oauth) ? host.oauth : { connected: false, expiresAt: null }
        let result
        try {
          result = await requestJson('/hosts', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              action: 'oauth-start',
              id: host.id,
              origin: window.location.origin,
              locale: typeof document !== 'undefined' && typeof document.documentElement.lang === 'string' ? document.documentElement.lang : '',
            }),
          })
        } catch {
          try { popup.close() } catch { /* popup already closed */ }
          setOauthError({ code: '', detail: '' })
          return
        }
        if (!result.ok || !isObject(result.data) || result.data.ok !== true || typeof result.data.authorizeUrl !== 'string') {
          const error = isObject(result.data) && isObject(result.data.error) ? result.data.error : {}
          try { popup.close() } catch { /* popup already closed */ }
          setOauthError({
            code: typeof error.code === 'string' ? error.code : 'oauth-unavailable',
            detail: typeof error.detail === 'string' ? error.detail : '',
          })
          return
        }
        try { popup.location.href = result.data.authorizeUrl } catch { /* the user can close the blank window */ }
        setPendingFlow({
          hostId: host.id,
          wasConnected: hostOAuth.connected === true,
          expiresAt: typeof hostOAuth.expiresAt === 'number' ? hostOAuth.expiresAt : null,
        })
      }, [])
      const remove = useCallback(async (id: string) => {
        setBusy(true)
        setErrorKey(null)
        try {
          const result = await requestJson('/hosts', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'delete', id }),
          })
          if (!result.ok || !isObject(result.data) || result.data.ok !== true) {
            const code = isObject(result.data) && isObject(result.data.error) ? result.data.error.code : undefined
            setErrorKey(code === 'not-found' ? 'hosts.error.notFound' : 'hosts.error.storage')
            return
          }
          setConfirming(null)
          await onChanged('removed')
        } catch {
          setErrorKey('hosts.error.storage')
        } finally {
          setBusy(false)
        }
      }, [onChanged])
      const saved = useCallback(async () => {
        setEditing(null)
        setOauthError(null)
        await onChanged('saved')
      }, [onChanged])
      return h(React.Fragment, null,
        h('div', { className: 'mhh-section-head' },
          h('h2', { className: 'mhh-section-title' }, t('hosts.title')),
          editing === null
            ? h('button', {
              type: 'button',
              className: 'mhh-btn mhh-btn-primary mhh-btn-small',
              onClick: () => { setEditing('new'); setConfirming(null); setErrorKey(null) },
            }, t('hosts.add'))
            : null,
        ),
        errorKey !== null ? h('p', { className: 'mhh-form-error', role: 'alert' }, t(errorKey)) : null,
        oauthError !== null
          ? h('p', { className: 'mhh-form-error', role: 'alert' }, oauthErrorText(oauthError.code, oauthError.detail, redirectUri, t))
          : null,
        h('p', { className: 'mhh-help' }, t('hosts.oauth.help', { uri: redirectUri })),
        editing !== null
          ? h(HostForm, {
            key: editing,
            t,
            host: editingHost,
            onSaved: saved,
            onCancel: () => { if (!busy) { setEditing(null); setErrorKey(null) } },
          })
          : null,
        !loaded
          ? (loading ? h('p', { className: 'mhh-loading', role: 'status' }, t('loading')) : null)
          : hosts.length === 0
            ? (editing === null
              ? h('div', { className: 'mhh-empty' },
                h('p', { className: 'mhh-empty-title' }, t('hosts.empty')),
                h('p', { className: 'mhh-empty-text' }, t('hosts.emptyHint')),
              )
              : null)
            : h('ul', { className: 'mhh-host-list' },
              hosts.map((host) => {
                const isConfirming = confirming === host.id
                const status = hostStatus !== undefined && hostStatus !== null ? hostStatus[host.id] : undefined
                const accessRequired = isObject(status) && status.status === 'error' && isObject(status.error) && status.error.code === 'access-required'
                const oauth = isObject(host.oauth) ? host.oauth : { connected: false, expiresAt: null }
                return h('li', { key: host.id, className: 'mhh-host-row' },
                  h('div', { className: 'mhh-host-main' },
                    h('span', { className: 'mhh-host-name' }, host.name),
                    h('span', { className: 'mhh-host-url' }, host.url),
                  ),
                  h('div', { className: 'mhh-host-actions' },
                    h('span', { className: 'mhh-badge mhh-badge-neutral' }, t('hosts.tokenSaved')),
                    !isConfirming
                      ? h(React.Fragment, null,
                        h('button', {
                          type: 'button',
                          className: 'mhh-btn mhh-btn-small',
                          disabled: busy,
                          onClick: () => { setEditing(host.id); setConfirming(null); setErrorKey(null) },
                        }, t('hosts.edit')),
                        h('button', {
                          type: 'button',
                          className: 'mhh-btn mhh-btn-small',
                          disabled: busy,
                          onClick: () => { setConfirming(host.id); setErrorKey(null) },
                        }, t('hosts.remove')),
                      )
                      : null,
                  ),
                  h('div', { className: 'mhh-host-access' },
                    oauth.connected === true
                      ? h(React.Fragment, null,
                        h('span', { className: 'mhh-badge mhh-badge-success' }, t('hosts.oauth.connected')),
                        h('button', {
                          type: 'button',
                          className: 'mhh-btn mhh-btn-small',
                          disabled: busy,
                          onClick: () => { void signIn(host) },
                        }, t('hosts.oauth.reconnect')),
                      )
                      : accessRequired
                        ? h(React.Fragment, null,
                          h('span', { className: 'mhh-host-access-text' }, t('hosts.oauth.required')),
                          h('button', {
                            type: 'button',
                            className: 'mhh-btn mhh-btn-primary mhh-btn-small',
                            disabled: busy,
                            onClick: () => { void signIn(host) },
                          }, t('hosts.oauth.signIn')),
                        )
                        : null,
                    h('button', {
                      type: 'button',
                      className: 'mhh-btn mhh-btn-small',
                      disabled: busy,
                      onClick: () => { setSetupHost(host); setConfirming(null); setErrorKey(null) },
                    }, t('hosts.cfSetup.open')),
                  ),
                  isConfirming
                    ? h('div', { className: 'mhh-confirm' },
                      h('span', null, t('hosts.removeWarning', { name: host.name })),
                      h('button', {
                        type: 'button',
                        className: 'mhh-btn mhh-btn-danger mhh-btn-small',
                        disabled: busy,
                        onClick: () => { void remove(host.id) },
                      }, t('hosts.confirmRemove')),
                      h('button', {
                        type: 'button',
                        className: 'mhh-btn mhh-btn-small',
                        disabled: busy,
                        onClick: () => { setConfirming(null) },
                      }, t('hosts.cancel')),
                    )
                    : null,
                )
              }),
            ),
        setupHost !== null
          ? h(CfSetupDialog, {
            key: setupHost.id,
            t,
            host: setupHost,
            onClose: () => { setSetupHost(null) },
            onSignIn: () => {
              const current = hosts.find(entry => entry.id === setupHost.id) ?? setupHost
              setSetupHost(null)
              void signIn(current)
            },
          })
          : null,
      )
    }

    function HubPage(props: { t: Translate; closePanel: () => void }) {
      const t = props.t
      const closePanel = props.closePanel
      const [tab, setTab] = useState<'sessions' | 'hosts'>('sessions')
      const [hosts, setHosts] = useState<HostListEntry[]>([])
      const [hostsLoaded, setHostsLoaded] = useState<boolean>(false)
      const [aggregate, setAggregate] = useState<Aggregate | null>(null)
      const [initialLoading, setInitialLoading] = useState<boolean>(true)
      const [refreshing, setRefreshing] = useState<boolean>(false)
      const [loadError, setLoadError] = useState<string | null>(null)
      const [activityKey, setActivityKey] = useState<HubKey | null>(null)
      const seqRef = useRef(0)
      const activityTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

      const announce = useCallback((key: HubKey) => {
        setActivityKey(key)
        if (activityTimer.current !== null) clearTimeout(activityTimer.current)
        activityTimer.current = setTimeout(() => {
          activityTimer.current = null
          setActivityKey(null)
        }, 4000)
      }, [])

      const refresh = useCallback(async (quiet: boolean) => {
        const seq = seqRef.current + 1
        seqRef.current = seq
        if (quiet !== true) setRefreshing(true)
        try {
          const [hostsResult, aggregateResult] = await Promise.all([requestJson('/hosts'), requestJson('/aggregate')] as const)
          if (seq !== seqRef.current) return false
          const nextHosts = hostsResult.ok ? normalizeHostList(hostsResult.data) : null
          const nextAggregate = aggregateResult.ok ? normalizeAggregate(aggregateResult.data) : null
          if (nextHosts === null || nextAggregate === null) {
            throw new Error(`HTTP ${hostsResult.ok ? aggregateResult.status : hostsResult.status}`)
          }
          setHosts(nextHosts)
          setAggregate(nextAggregate)
          setHostsLoaded(true)
          setLoadError(null)
          return true
        } catch (error) {
          if (seq !== seqRef.current) return false
          setLoadError(error instanceof Error ? error.message : String(error))
          return false
        } finally {
          if (seq === seqRef.current) {
            setInitialLoading(false)
            setRefreshing(false)
          }
        }
      }, [])

      useEffect(() => {
        let cancelled = false
        void refresh(false)
        const tick = () => {
          if (!cancelled && typeof document !== 'undefined' && document.visibilityState === 'visible') {
            void refresh(true)
          }
        }
        const timer = setInterval(tick, 15000)
        const onVisibility = () => {
          if (!cancelled && typeof document !== 'undefined' && document.visibilityState === 'visible') {
            void refresh(true)
          }
        }
        document.addEventListener('visibilitychange', onVisibility)
        return () => {
          cancelled = true
          clearInterval(timer)
          document.removeEventListener('visibilitychange', onVisibility)
        }
      }, [refresh])

      useEffect(() => () => {
        if (activityTimer.current !== null) clearTimeout(activityTimer.current)
      }, [])

      const hostsChanged = useCallback(async (kind: string) => {
        const ok = await refresh(false)
        if (ok) announce(kind === 'removed' ? 'hosts.removed' : kind === 'oauth' ? 'hosts.oauthConnected' : 'hosts.saved')
      }, [refresh, announce])
      const hostStatus = useMemo(() => {
        const map: Record<string, any> = {}
        if (aggregate !== null && Array.isArray(aggregate.hosts)) {
          for (const host of aggregate.hosts) {
            if (isObject(host) && typeof host.id === 'string') map[host.id] = host
          }
        }
        return map
      }, [aggregate])

      return h('section', { className: 'mhh-page', 'aria-label': t('title'), 'data-multi-host-hub': '' },
        h('style', null, CSS),
        h('div', { className: 'mhh-scroll' },
          h('div', { className: 'mhh-content' },
            h('header', { className: 'mhh-heading' },
              h('h1', { className: 'mhh-title' }, t('title')),
              h('div', { className: 'mhh-heading-actions' },
                h('button', {
                  type: 'button',
                  className: 'mhh-btn mhh-btn-small',
                  disabled: refreshing,
                  'aria-busy': refreshing,
                  onClick: () => { void refresh(false) },
                }, refreshing ? t('refreshing') : t('refresh')),
                h('button', {
                  type: 'button',
                  className: 'mhh-btn mhh-btn-small',
                  onClick: () => { closePanel() },
                }, t('backToConversation')),
              ),
            ),
            h('div', { className: 'mhh-tabs', role: 'group', 'aria-label': t('tabsLabel') },
              h('button', {
                type: 'button',
                className: 'mhh-tab',
                'aria-pressed': tab === 'sessions',
                onClick: () => { setTab('sessions') },
              }, t('tab.sessions')),
              h('button', {
                type: 'button',
                className: 'mhh-tab',
                'aria-pressed': tab === 'hosts',
                onClick: () => { setTab('hosts') },
              }, t('tab.hosts')),
            ),
            activityKey !== null ? h('p', { className: 'mhh-activity', role: 'status' }, t(activityKey)) : null,
            loadError !== null
              ? h('div', { className: 'mhh-banner', role: 'alert' },
                h('span', null, t('loadError'), ' ', h('span', { className: 'mhh-detail' }, loadError)),
                h('button', { type: 'button', className: 'mhh-btn mhh-btn-small', onClick: () => { void refresh(false) } }, t('retry')),
              )
              : null,
            tab === 'sessions'
              ? h(SessionsTab, {
                t,
                aggregate,
                hosts,
                hostsLoaded,
                loading: initialLoading,
                loadError,
                onOpenHosts: () => { setTab('hosts') },
              })
              : h(HostsTab, { t, hosts, hostStatus, loaded: hostsLoaded, loading: initialLoading, onChanged: hostsChanged }),
          ),
        ),
      )
    }

    export const inject = ['slots', 'locale', 'layout']

    export function apply(ctx: Context): void {
      ctx.effect(() => ctx.locale.register(NS, { en, ja, zh }), 'multi-host-hub: dictionaries')
      const t = ctx.locale.bind(NS)
      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: PANEL_ID,
        locale: NS,
        inject: () => ({ closePanel: () => { ctx.layout.selectPanel(null) } }),
      }, HubPage))
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: 5,
        label: () => t('panel'),
        locale: NS,
      }, HubIcon))
      ctx.effect(() => () => {
        try {
          const panel = ctx.layout.panelInfo.getSnapshot()
          if (panel !== null && panel !== undefined && panel.activePanelId === PANEL_ID) ctx.layout.selectPanel(null)
        } catch {
          // The layout service may already be disposed during page teardown.
        }
      }, 'multi-host-hub: leave panel')
    }
