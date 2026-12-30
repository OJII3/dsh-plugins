import * as React from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { LocaleDictOf, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { SessionFollowFrame, SessionSummary, SessionWireEvent } from '@deepseek-ai/dsh-api-session-controller/types'
import type { SessionStatus, SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/types'
import { VIRTUAL_SESSION_PREFIX, parseVirtualSessionId, virtualSessionId } from './virtual-session.js'

const h = React.createElement as (...args: any[]) => any
const { useCallback, useEffect, useMemo, useRef, useState } = React

const NS = 'multi-host-hub'
const PANEL_ID = 'multi-host-hub'
const REMOTE_PANEL_ID = 'multi-host-hub-session'
const API_ROOT = '/api/multi-host-hub'

const en = {
  panel: 'Multi-host hub',
  title: 'Multi-host hub',
  refresh: 'Refresh',
  refreshing: 'Refreshing…',
  backToConversation: 'Back to conversation',
  loading: 'Loading…',
  loadError: 'Could not load the hub.',
  retry: 'Retry',
  'noHosts.title': 'No hosts registered',
  'noHosts.body': "Add a DSH host URL and auth token on the Multi-host hub's Hosts page to see its workspaces and sessions in this sidebar.",
  openHosts: 'Open hosts',
  'host.notificationsUnavailable': 'Notifications unavailable',
  'project.noProject': 'No project',
  'session.untitled': 'Untitled session',
  'session.new': 'New session',
  'session.running': 'Running',
  'session.unread': 'Unread',
  'session.failed': 'Failed',
  'session.pendingInteraction': 'Waiting for your response',
  'workspaces.title': 'Workspaces',
  'workspaces.add': 'Add workspace',
  'workspaces.refresh': 'Refresh',
  'workspaces.empty': 'No workspaces yet',
  'workspaces.emptyHint': 'Add a workspace to start a session, or manage hosts in the Multi-host hub.',
  'workspaces.defaultName': 'Default workspace',
  'workspaces.ungrouped': 'Ungrouped',
  'workspaces.newSession': 'New session',
  'workspaces.edit': 'Edit workspace',
  'workspaces.delete': 'Delete workspace',
  'workspaces.confirmDelete': 'Delete',
  'workspaces.cancel': 'Cancel',
  'workspaces.deleteWarning': 'Delete {name} from this GUI? Its sessions and files are not removed.',
  'workspaces.deleteFailed': 'Could not delete the workspace.',
  'workspaces.addFailed': 'Could not add the workspace.',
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
  'hosts.oauth.help': 'For a host behind Cloudflare Access, enable Managed OAuth on its Access application and allow {uri} as a redirect URI (see the README for the cf CLI steps), then use Sign in.',
  'hosts.oauth.signIn': 'Sign in with Cloudflare Access',
  'hosts.oauth.reconnect': 'Re-authenticate',
  'hosts.oauth.connected': 'Cloudflare Access connected',
  'hosts.oauth.required': 'Cloudflare Access sign-in is required.',
  'hosts.oauth.error.unavailable': 'Managed OAuth is not available for this host. Enable it on its Access application and allow {uri} as a redirect URI (see the README for the cf CLI steps).',
  'hosts.oauth.error.registration': "Cloudflare Access client registration failed. Allow {uri} as a redirect URI on the host's Access application (see the README for the cf CLI steps).",
  'hosts.oauth.error.denied': 'Cloudflare Access denied the sign-in.',
  'hosts.oauth.error.expired': 'The sign-in session expired. Start sign-in again.',
  'hosts.oauth.error.token': 'Could not complete Cloudflare Access sign-in. Try again.',
  'hosts.oauth.error.popupBlocked': 'The browser blocked the sign-in window. Allow pop-ups for this site and try again.',
  'hosts.oauth.error.restart': 'The hub host has not loaded the sign-in route yet. Restart DSH web and try again.',
  'hosts.oauth.error.generic': 'Could not start Cloudflare Access sign-in.',
  'hosts.formTitleAdd': 'Add host',
  'hosts.formTitleEdit': 'Edit host',
  'hosts.error.name': 'Enter a name of 80 characters or fewer.',
  'hosts.error.url': 'Enter an http(s) URL without a query or fragment.',
  'hosts.error.dshToken': "Enter the host's DSH token or sign-in URL.",
  'hosts.error.authUrlMismatch': 'The sign-in URL does not match the host URL. Update the URL or use the sign-in URL for this host.',
  'hosts.error.notFound': 'The host no longer exists. Refresh and try again.',
  'hosts.error.storage': 'Could not save host settings. Try again.',
  'hosts.error.generic': 'The host settings were not accepted.',
  'error.access-required': 'Cloudflare Access sign-in is required. Open the Multi-host hub Hosts page and sign in to this host.',
  'error.auth-failed': 'The host rejected the auth token.',
  'error.timeout': 'The host did not respond in time.',
  'error.unreachable': 'Could not reach the host.',
  'error.forbidden': 'The host refused the request. Check its trusted host settings.',
  'error.http': 'The host returned an error.',
  'error.protocol': 'The host returned an unexpected response.',
  'error.remote-error': 'The host reported an error.',
  'sessionPanel.loading': 'Loading conversation…',
  'sessionPanel.loadFailed': 'Could not load the conversation.',
  'sessionPanel.reconnect': 'Reconnect',
  'sessionPanel.empty': 'No messages yet.',
  'sessionPanel.noSession': 'No remote session selected.',
  'sessionPanel.placeholder': 'Message this session…',
  'sessionPanel.send': 'Send',
  'sessionPanel.sending': 'Sending…',
  'sessionPanel.stop': 'Stop',
  'sessionPanel.stopping': 'Stopping…',
  'sessionPanel.sendFailed': 'Could not send the message.',
  'sessionPanel.stopFailed': 'Could not stop the session.',
  'sessionPanel.tool': 'Tool',
  'sessionPanel.reasoning': 'Reasoning',
  'sessionPanel.olderHidden': 'Older messages are not loaded.',
  'sessionPanel.streamEnded': 'The live stream ended.',
  'sessionPanel.title': 'Remote session',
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
  loading: '読み込み中…',
  loadError: 'ハブを読み込めませんでした。',
  retry: '再試行',
  'noHosts.title': 'ホストが登録されていません',
  'noHosts.body': '「マルチホストハブ」のホストページで DSH ホストの URL と認証トークンを追加すると、このサイドバーにそのワークスペースとセッションが表示されます。',
  openHosts: 'ホストを開く',
  'host.notificationsUnavailable': '通知を取得できません',
  'project.noProject': 'プロジェクトなし',
  'session.untitled': '無題のセッション',
  'session.new': '新しいセッション',
  'session.running': '実行中',
  'session.unread': '未読',
  'session.failed': '失敗',
  'session.pendingInteraction': '応答待ち',
  'workspaces.title': 'ワークスペース',
  'workspaces.add': 'ワークスペースを追加',
  'workspaces.refresh': '更新',
  'workspaces.empty': 'ワークスペースはまだありません',
  'workspaces.emptyHint': 'ワークスペースを追加してセッションを開始するか、マルチホストハブでホストを管理します。',
  'workspaces.defaultName': 'デフォルトワークスペース',
  'workspaces.ungrouped': '未分類',
  'workspaces.newSession': '新しいセッション',
  'workspaces.edit': 'ワークスペースを編集',
  'workspaces.delete': 'ワークスペースを削除',
  'workspaces.confirmDelete': '削除',
  'workspaces.cancel': 'キャンセル',
  'workspaces.deleteWarning': 'この GUI から {name} を削除しますか? セッションとファイルは削除されません。',
  'workspaces.deleteFailed': 'ワークスペースを削除できませんでした。',
  'workspaces.addFailed': 'ワークスペースを追加できませんでした。',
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
  'hosts.oauth.help': 'Cloudflare Access 配下のホストでは、Access アプリケーションで Managed OAuth を有効にしてリダイレクト URI に {uri} を追加してから「サインイン」を押してください（手順は README の cf CLI の項を参照）。',
  'hosts.oauth.signIn': 'Cloudflare Access でサインイン',
  'hosts.oauth.reconnect': '再認証',
  'hosts.oauth.connected': 'Cloudflare Access 接続済み',
  'hosts.oauth.required': 'Cloudflare Access へのサインインが必要です。',
  'hosts.oauth.error.unavailable': 'このホストでは Managed OAuth を利用できません。Access アプリケーションで有効にし、リダイレクト URI に {uri} を追加してください（手順は README の cf CLI の項を参照）。',
  'hosts.oauth.error.registration': 'Cloudflare Access のクライアント登録に失敗しました。Access アプリケーションでリダイレクト URI に {uri} を追加してください（手順は README の cf CLI の項を参照）。',
  'hosts.oauth.error.denied': 'Cloudflare Access によりサインインが拒否されました。',
  'hosts.oauth.error.expired': 'サインインの有効期限が切れました。もう一度サインインしてください。',
  'hosts.oauth.error.token': 'Cloudflare Access のサインインを完了できませんでした。もう一度お試しください。',
  'hosts.oauth.error.popupBlocked': 'ブラウザーがサインイン ウィンドウをブロックしました。このサイトのポップアップを許可して再試行してください。',
  'hosts.oauth.error.restart': 'ハブのホスト側がまだサインイン操作に更新されていません。DSH web を再起動してからもう一度お試しください。',
  'hosts.oauth.error.generic': 'Cloudflare Access のサインインを開始できませんでした。',
  'hosts.formTitleAdd': 'ホストを追加',
  'hosts.formTitleEdit': 'ホストを編集',
  'hosts.error.name': '80 文字以内の名前を入力してください。',
  'hosts.error.url': 'クエリやフラグメントを含まない http(s) URL を入力してください。',
  'hosts.error.dshToken': 'ホストの DSH 認証トークンまたは認証 URL を入力してください。',
  'hosts.error.authUrlMismatch': '認証 URL がホストの URL と一致しません。URL を修正するか、このホストの認証 URL を使用してください。',
  'hosts.error.notFound': 'ホストは存在しません。更新してからもう一度お試しください。',
  'hosts.error.storage': 'ホスト設定を保存できませんでした。もう一度お試しください。',
  'hosts.error.generic': 'ホスト設定が受け付けられませんでした。',
  'error.access-required': 'Cloudflare Access へのサインインが必要です。「マルチホストハブ」のホストページでこのホストにサインインしてください。',
  'error.auth-failed': 'ホストが認証トークンを拒否しました。',
  'error.timeout': 'ホストが時間内に応答しませんでした。',
  'error.unreachable': 'ホストに接続できませんでした。',
  'error.forbidden': 'ホストがリクエストを拒否しました。ホストの信頼設定を確認してください。',
  'error.http': 'ホストがエラーを返しました。',
  'error.protocol': 'ホストから予期しない応答が返りました。',
  'error.remote-error': 'ホストがエラーを報告しました。',
  'sessionPanel.loading': 'セッションを読み込み中…',
  'sessionPanel.loadFailed': '会話を読み込めませんでした。',
  'sessionPanel.reconnect': '再接続',
  'sessionPanel.empty': 'メッセージはまだありません。',
  'sessionPanel.noSession': 'リモートセッションが選択されていません。',
  'sessionPanel.placeholder': 'このセッションにメッセージを送信…',
  'sessionPanel.send': '送信',
  'sessionPanel.sending': '送信中…',
  'sessionPanel.stop': '停止',
  'sessionPanel.stopping': '停止中…',
  'sessionPanel.sendFailed': 'メッセージを送信できませんでした。',
  'sessionPanel.stopFailed': 'セッションを停止できませんでした。',
  'sessionPanel.tool': 'ツール',
  'sessionPanel.reasoning': '推論',
  'sessionPanel.olderHidden': '古いメッセージは読み込まれていません。',
  'sessionPanel.streamEnded': 'ライブストリームが終了しました。',
  'sessionPanel.title': 'リモートセッション',
}

const zh: LocaleDictOf<'multi-host-hub'> = {
  panel: '多主机中心',
  title: '多主机中心',
  refresh: '刷新',
  refreshing: '正在刷新…',
  backToConversation: '返回对话',
  loading: '正在加载…',
  loadError: '无法加载多主机中心。',
  retry: '重试',
  'noHosts.title': '尚未注册主机',
  'noHosts.body': '在“多主机中心”的主机页面添加 DSH 主机的 URL 和认证令牌，即可在此侧边栏查看其工作区和会话。',
  openHosts: '打开主机',
  'host.notificationsUnavailable': '通知不可用',
  'project.noProject': '无项目',
  'session.untitled': '未命名会话',
  'session.new': '新建会话',
  'session.running': '运行中',
  'session.unread': '未读',
  'session.failed': '失败',
  'session.pendingInteraction': '等待你的操作',
  'workspaces.title': '工作区',
  'workspaces.add': '添加工作区',
  'workspaces.refresh': '刷新',
  'workspaces.empty': '尚无工作区',
  'workspaces.emptyHint': '添加工作区以开始会话，或在多主机中心管理主机。',
  'workspaces.defaultName': '默认工作区',
  'workspaces.ungrouped': '未分组',
  'workspaces.newSession': '新建会话',
  'workspaces.edit': '编辑工作区',
  'workspaces.delete': '删除工作区',
  'workspaces.confirmDelete': '删除',
  'workspaces.cancel': '取消',
  'workspaces.deleteWarning': '从此 GUI 删除 {name}？其会话和文件不会被删除。',
  'workspaces.deleteFailed': '无法删除工作区。',
  'workspaces.addFailed': '无法添加工作区。',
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
  'hosts.oauth.help': '对于位于 Cloudflare Access 后的主机，请在其 Access 应用上启用 Managed OAuth 并允许重定向 URI {uri}（步骤见 README 中的 cf CLI 部分），然后登录。',
  'hosts.oauth.signIn': '使用 Cloudflare Access 登录',
  'hosts.oauth.reconnect': '重新认证',
  'hosts.oauth.connected': 'Cloudflare Access 已连接',
  'hosts.oauth.required': '需要登录 Cloudflare Access。',
  'hosts.oauth.error.unavailable': '此主机无法使用 Managed OAuth。请在其 Access 应用上启用它并允许重定向 URI {uri}（步骤见 README 中的 cf CLI 部分）。',
  'hosts.oauth.error.registration': 'Cloudflare Access 客户端注册失败。请在主机的 Access 应用上允许重定向 URI {uri}（步骤见 README 中的 cf CLI 部分）。',
  'hosts.oauth.error.denied': 'Cloudflare Access 拒绝了此次登录。',
  'hosts.oauth.error.expired': '登录会话已过期。请重新登录。',
  'hosts.oauth.error.token': '无法完成 Cloudflare Access 登录。请重试。',
  'hosts.oauth.error.popupBlocked': '浏览器阻止了登录窗口。请允许此站点弹出窗口后重试。',
  'hosts.oauth.error.restart': '当前主机的中心尚未加载登录路由。请重启 DSH web 后重试。',
  'hosts.oauth.error.generic': '无法开始 Cloudflare Access 登录。',
  'hosts.formTitleAdd': '添加主机',
  'hosts.formTitleEdit': '编辑主机',
  'hosts.error.name': '请输入不超过 80 个字符的名称。',
  'hosts.error.url': '请输入不带查询参数或片段的 http(s) URL。',
  'hosts.error.dshToken': '请输入主机的 DSH 令牌或登录 URL。',
  'hosts.error.authUrlMismatch': '登录 URL 与主机 URL 不一致。请修改 URL，或使用该主机的登录 URL。',
  'hosts.error.notFound': '主机已不存在。请刷新后重试。',
  'hosts.error.storage': '无法保存主机设置。请重试。',
  'hosts.error.generic': '主机设置未被接受。',
  'error.access-required': '需要登录 Cloudflare Access。请在“多主机中心”的主机页面登录此主机。',
  'error.auth-failed': '主机拒绝了认证令牌。',
  'error.timeout': '主机未及时响应。',
  'error.unreachable': '无法连接到主机。',
  'error.forbidden': '主机拒绝了请求。请检查主机的受信任主机设置。',
  'error.http': '主机返回了错误。',
  'error.protocol': '主机返回了意外的响应。',
  'error.remote-error': '主机报告了错误。',
  'sessionPanel.loading': '正在加载会话…',
  'sessionPanel.loadFailed': '无法加载对话。',
  'sessionPanel.reconnect': '重新连接',
  'sessionPanel.empty': '尚无消息。',
  'sessionPanel.noSession': '未选择远程会话。',
  'sessionPanel.placeholder': '向此会话发送消息…',
  'sessionPanel.send': '发送',
  'sessionPanel.sending': '正在发送…',
  'sessionPanel.stop': '停止',
  'sessionPanel.stopping': '正在停止…',
  'sessionPanel.sendFailed': '无法发送消息。',
  'sessionPanel.stopFailed': '无法停止会话。',
  'sessionPanel.tool': '工具',
  'sessionPanel.reasoning': '推理',
  'sessionPanel.olderHidden': '较早的消息未加载。',
  'sessionPanel.streamEnded': '实时流已结束。',
  'sessionPanel.title': '远程会话',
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
.mhh-btn:focus-visible {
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
}
.mhh-btn:active:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-active);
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
.mhh-section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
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
@media (max-width: 767px) {
  .mhh-content {
    padding-inline: 20px;
  }
}
@media (pointer: coarse) {
  .mhh-input {
    font-size: 16px;
    height: 38px;
  }
  .mhh-btn {
    height: 36px;
  }
  .mhh-btn-small {
    height: 32px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .mhh-btn {
    transition: none;
  }
}`

const SIDEBAR_CSS = String.raw`
.mhs-root {
  --workspace-toolbar-height: 36px;
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  color: var(--dsw-alias-label-primary);
}
.mhs-root.mhs-wide {
  flex: none;
  max-height: 100cqh;
}
.mhs-header {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  height: var(--workspace-toolbar-height);
  padding-left: var(--dsh-sidebar-row-padding);
  margin-right: -4px;
  padding-right: 1px;
  box-sizing: border-box;
  border-radius: var(--dsw-radius-md);
  overflow: hidden;
  color: var(--dsw-alias-label-tertiary);
}
.mhs-header-label {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 45%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: 20px;
}
.mhs-header-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 4px;
}
.mhs-icon-button {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: var(--dsw-radius-sm);
  padding: 0;
  background: transparent;
  cursor: pointer;
  color: var(--dsw-alias-label-secondary);
}
.mhs-icon-button:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}
.mhs-icon-button:focus-visible,
.mhs-action:focus-visible,
.mhs-row:focus-visible,
.mhs-link-button:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -2px;
}
@media (hover: hover) {
  .mhs-icon-button:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}
.mhs-root:not(.mhs-wide) .mhs-header {
  flex-direction: column;
  align-items: flex-start;
  justify-content: flex-start;
  gap: 12px;
  height: auto;
  padding-left: 0;
  margin-right: 0;
  margin-bottom: 12px;
}
.mhs-root:not(.mhs-wide) .mhs-header-actions {
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
}
.mhs-root:not(.mhs-wide) .mhs-icon-button {
  width: 36px;
  height: 36px;
  border-radius: var(--dsw-radius-md);
  color: var(--dsw-alias-label-primary);
}
.mhs-list-area {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: visible;
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
}
.mhs-list-area[data-sidebar-scrollbar-quiet] {
  --dsh-scrollbar-thumb: transparent;
  --dsh-scrollbar-thumb-hover: transparent;
  transition:
    --dsh-scrollbar-thumb 200ms linear 500ms,
    --dsh-scrollbar-thumb-hover 200ms linear 500ms;
}
.mhs-root.mhs-wide .mhs-list-area {
  display: block;
  margin-left: -4px;
  margin-right: calc(2px - var(--dsh-sidebar-inline-padding));
  padding-left: 4px;
  padding-right: calc(var(--dsh-sidebar-inline-padding) - var(--dsh-scrollbar-width) - 2px);
  overflow-x: hidden;
  overflow-y: auto;
  scrollbar-gutter: stable;
}
@container scroll-state(scrollable: bottom) {
  .mhs-root.mhs-wide .mhs-list-area {
    overflow-y: hidden;
  }
}
.mhs-list {
  display: flex;
  flex-direction: column;
  padding-bottom: 16px;
}
.mhs-workspace {
  display: flex;
  flex-direction: column;
}
.mhs-workspace + .mhs-workspace {
  margin-top: 4px;
}
.mhs-row {
  display: flex;
  align-items: center;
  gap: var(--dsh-sidebar-label-gap);
  height: 32px;
  box-sizing: border-box;
  border-radius: var(--dsw-radius-md);
  border-inline: var(--dsh-sidebar-paint-inset) solid transparent;
  background-clip: padding-box;
  padding: 0 8px;
  padding-inline-start: calc(var(--dsh-sidebar-row-padding) - var(--dsh-sidebar-paint-inset));
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
  color: var(--dsw-alias-label-primary);
  text-decoration: none;
}
.mhs-session-row + .mhs-session-row {
  margin-top: 2px;
}
@media (hover: hover) {
  .mhs-row:hover {
    background-color: var(--dsw-alias-interactive-bg-hover);
  }
}
.mhs-session-row.mhs-selected {
  background-color: var(--dsw-alias-interactive-bg-hover);
}
.mhs-row-chevron {
  flex: none;
  display: none;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 20px;
  color: var(--dsw-alias-label-tertiary);
}
.mhs-chevron {
  transition: transform 150ms var(--ds-ease-in-out, ease-in-out);
}
.mhs-chevron-open {
  transform: rotate(90deg);
}
.mhs-row-folder {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 20px;
  color: var(--dsw-alias-label-tertiary);
}
@media (hover: hover) {
  .mhs-workspace-row:hover .mhs-row-chevron,
  .mhs-workspace-row:focus-within .mhs-row-chevron {
    display: inline-flex;
  }
  .mhs-workspace-row:hover .mhs-row-folder,
  .mhs-workspace-row:focus-within .mhs-row-folder {
    display: none;
  }
}
.mhs-folder-active {
  color: var(--dsw-alias-state-business-primary);
}
.mhs-row-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  line-height: 20px;
}
.mhs-row-meta {
  flex: none;
  font-size: 10px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
}
.mhs-row-time {
  flex: none;
  font-size: 10px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
  margin-inline-end: -1px;
}
.mhs-row-actions {
  flex: none;
  display: none;
  align-items: center;
  gap: 4px;
}
@media (hover: hover) {
  .mhs-row:hover .mhs-row-actions,
  .mhs-row:focus-within .mhs-row-actions {
    display: inline-flex;
  }
  .mhs-workspace-row.mhs-has-actions:hover .mhs-row-meta,
  .mhs-workspace-row.mhs-has-actions:focus-within .mhs-row-meta {
    display: none;
  }
}
@media (hover: none) {
  .mhs-row-actions {
    display: inline-flex;
  }
  .mhs-workspace-row.mhs-has-actions .mhs-row-meta {
    display: none;
  }
}
.mhs-action {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  margin: 0 -2px;
  border: none;
  border-radius: var(--dsw-radius-xs);
  padding: 0;
  background: transparent;
  cursor: pointer;
  color: var(--dsw-alias-label-tertiary);
}
.mhs-action:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}
@media (hover: hover) {
  .mhs-action:hover:not(:disabled) {
    color: var(--dsw-alias-label-primary);
  }
}
.mhs-status {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  width: auto;
  min-width: 16px;
  height: 20px;
}
.mhs-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dsw-alias-state-idle-primary);
}
.mhs-dot-running {
  background: var(--dsw-alias-state-business-primary);
}
.mhs-dot-pending,
.mhs-dot-unread {
  background: var(--dsw-alias-state-warn-primary);
}
.mhs-dot-failed {
  background: var(--dsw-alias-state-error-primary);
}
.mhs-confirm {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 4px 8px 6px calc(var(--dsh-sidebar-row-padding) - var(--dsh-sidebar-paint-inset));
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.mhs-confirm-text {
  flex: 1 1 100%;
  min-width: 0;
  overflow-wrap: anywhere;
}
.mhs-link-button {
  flex: none;
  display: inline-flex;
  align-items: center;
  min-height: 24px;
  padding: 0 4px;
  border: none;
  border-radius: var(--dsw-radius-xs);
  background: transparent;
  color: var(--dsw-alias-state-business-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}
.mhs-link-button:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}
.mhs-link-button.mhs-danger {
  color: var(--dsw-alias-state-error-primary);
}
@media (hover: hover) {
  .mhs-link-button:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}
.mhs-notices {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.mhs-empty {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  padding: 12px;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
}
.mhs-empty-title {
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
}
.mhs-empty-text {
  margin: 0;
  overflow-wrap: anywhere;
}
.mhs-loading {
  margin: 0;
  padding: 4px calc(var(--dsh-sidebar-row-padding) - var(--dsh-sidebar-paint-inset));
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.mhs-inline-error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 4px calc(var(--dsh-sidebar-row-padding) - var(--dsh-sidebar-paint-inset));
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.mhs-inline-error-detail {
  color: var(--dsw-alias-label-tertiary);
}
.mhs-host-errors,
.mhs-host-warnings {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 4px calc(var(--dsh-sidebar-row-padding) - var(--dsh-sidebar-paint-inset));
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.mhs-host-errors {
  color: var(--dsw-alias-state-error-primary);
}
.mhs-host-warnings {
  color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary));
}
.mhs-host-error {
  color: var(--dsw-alias-state-error-primary);
}
.mhs-host-warning {
  color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary));
}
.mhs-remote-session {
  color: var(--dsw-alias-label-primary);
}
@media (pointer: coarse) {
  .mhs-row {
    height: 36px;
  }
  .mhs-action {
    width: 28px;
    height: 28px;
  }
  .mhs-root:not(.mhs-wide) .mhs-icon-button {
    width: 36px;
    height: 36px;
  }
  .mhs-link-button {
    min-height: 32px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .mhs-chevron {
    transition: none;
  }
  .mhs-list-area[data-sidebar-scrollbar-quiet] {
    transition: none;
  }
}`

const SESSION_CSS = String.raw`
.mhsr-page {
  display: flex;
  flex-direction: column;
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
.mhsr-header {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 12px clamp(16px, 3vw, 28px);
  border-bottom: 0.5px solid var(--dsw-alias-border-l3);
}
.mhsr-heading {
  display: flex;
  flex: 1 1 200px;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.mhsr-title {
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 15px;
  line-height: 22px;
  font-weight: 500;
}
.mhsr-host {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}
.mhsr-header-actions {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.mhsr-transcript {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  overflow-y: auto;
  padding: 16px clamp(16px, 3vw, 28px);
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
}
.mhsr-notice {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.mhsr-error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.mhsr-message {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.mhsr-user {
  align-items: flex-end;
}
.mhsr-user .mhsr-text {
  max-width: min(100%, 680px);
  padding: 8px 12px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-2);
}
.mhsr-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.mhsr-reasoning {
  padding-left: 8px;
  border-left: 2px solid var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.mhsr-label {
  margin-right: 4px;
  font-weight: 500;
}
.mhsr-tool {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 8px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.mhsr-tool-error {
  border-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
}
.mhsr-tool-name {
  font-weight: 500;
}
.mhsr-tool-result {
  max-height: 160px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.mhsr-composer {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px clamp(16px, 3vw, 28px) 16px;
  border-top: 0.5px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-base);
}
.mhsr-input {
  box-sizing: border-box;
  width: 100%;
  min-height: 72px;
  max-height: 240px;
  padding: 8px 10px;
  border: 0.5px solid var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 14px;
  line-height: 22px;
  resize: vertical;
}
.mhsr-input::placeholder {
  color: var(--dsw-alias-label-tertiary);
}
.mhsr-input:focus-visible {
  outline: none;
  border-color: var(--dsw-alias-state-business-primary);
}
.mhsr-composer-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}
.mhsr-button {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 30px;
  padding: 0 12px;
  border: none;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}
.mhsr-button:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}
.mhsr-button-primary {
  background: var(--dsw-alias-button-primary-fill);
  box-shadow: none;
  color: var(--dsw-alias-label-primary-foreground);
}
.mhsr-button-danger {
  box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
}
.mhsr-button:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
@media (hover: hover) {
  .mhsr-button:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
  .mhsr-button-primary:hover:not(:disabled) {
    background: var(--dsw-alias-button-primary-hover);
  }
}
.mhsr-composer-error {
  margin: 0;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
@media (pointer: coarse) {
  .mhsr-input {
    font-size: 16px;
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

interface Session extends Pick<SessionSummary, 'sessionId' | 'updatedAt' | 'running' | 'blank'> {
  hostId: string
  title?: string | null
  cwd?: string | null
  origin?: SessionSummary['origin'] | null
  unread?: boolean
  failed?: boolean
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
  fetchedAt: number | null
  hosts: AggregateHost[]
  sessions: Session[]
  notifications: NotificationItem[]
}

interface RemoteGroup {
  key: string
  label: string
  cwd: string | null
  sessions: Session[]
  latest: number
}

interface HubSnapshot {
  hosts: HostListEntry[]
  hostsLoaded: boolean
  aggregate: Aggregate | null
  loading: boolean
  refreshing: boolean
  loadError: string | null
  remoteSession: { hostId: string; sessionId: string } | null
}

interface HubStore {
  getSnapshot: () => HubSnapshot
  subscribe: (listener: () => void) => () => void
  refresh: (quiet?: boolean) => Promise<boolean>
  openRemoteSession: (hostId: string, sessionId: string) => void
  closeRemoteSession: () => void
}

const EMPTY_HUB_SNAPSHOT: HubSnapshot = {
  hosts: [],
  hostsLoaded: false,
  aggregate: null,
  loading: true,
  refreshing: false,
  loadError: null,
  remoteSession: null,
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
    fetchedAt: typeof data.fetchedAt === 'number' && Number.isFinite(data.fetchedAt) ? data.fetchedAt : null,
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

async function postSessionAction(
  hostId: string,
  sessionId: string,
  action: 'prompt' | 'cancel' | 'markRead',
  extra?: Record<string, unknown>,
): Promise<{ ok: boolean; status: number; data: any }> {
  return requestJson('/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ hostId, sessionId, action, ...(extra ?? {}) }),
  })
}

function projectLabel(cwd: unknown, t: Translate): string {
  if (typeof cwd !== 'string' || cwd === '') return t('project.noProject')
  const parts = cwd.split(/[\\/]+/).filter(Boolean)
  const last = parts[parts.length - 1]
  return last !== undefined ? last : cwd
}

function pathBasename(path: unknown): string {
  if (typeof path !== 'string' || path === '') return ''
  const parts = path.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? ''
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

function workspaceLabel(workspace: any, t: Translate): string {
  const title = workspace && typeof workspace.title === 'string' ? workspace.title.trim() : ''
  if (title === 'default-workspace') return t('workspaces.defaultName')
  if (title !== '') return title
  const base = pathBasename(workspace ? workspace.path : undefined)
  if (base === 'default-workspace') return t('workspaces.defaultName')
  return base !== '' ? base : t('project.noProject')
}

function compactTime(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return ''
  const date = new Date(value)
  const now = new Date()
  const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()
  try {
    const lang = typeof document !== 'undefined' && document.documentElement && document.documentElement.lang
      ? document.documentElement.lang
      : undefined
    if (sameDay) return new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit', hour12: false }).format(date)
    return new Intl.DateTimeFormat(lang, { month: 'numeric', day: 'numeric' }).format(date)
  } catch {
    const pad = (part: number) => String(part).padStart(2, '0')
    return sameDay ? `${pad(date.getHours())}:${pad(date.getMinutes())}` : `${date.getMonth() + 1}/${date.getDate()}`
  }
}

function mapValue<T>(map: any, key: string): T | undefined {
  if (map === null || map === undefined) return undefined
  if (typeof map.get === 'function') return map.get(key)
  if (typeof map === 'object') return map[key]
  return undefined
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

function groupRemoteSessions(sessions: Session[], t: Translate): RemoteGroup[] {
  const groups = new Map<string, RemoteGroup>()
  for (const session of sessions) {
    if (!isObject(session) || typeof session.sessionId !== 'string' || typeof session.hostId !== 'string') continue
    const cwd = typeof session.cwd === 'string' && session.cwd !== '' ? session.cwd : null
    const label = projectLabel(cwd, t)
    const key = cwd !== null ? `cwd:${cwd}` : 'no-project'
    let group = groups.get(key)
    if (group === undefined) {
      group = {
        key,
        label,
        cwd,
        sessions: [],
        latest: 0,
      }
      groups.set(key, group)
    }
    group.sessions.push(session)
    const time = typeof session.updatedAt === 'number' && Number.isFinite(session.updatedAt) ? session.updatedAt : 0
    if (time > group.latest) group.latest = time
  }
  const list = [...groups.values()]
  for (const group of list) {
    group.sessions.sort((left, right) => (right.updatedAt || 0) - (left.updatedAt || 0))
  }
  list.sort((left, right) => right.latest - left.latest)
  return list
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

function createHubStore(): HubStore {
  let state: HubSnapshot = { ...EMPTY_HUB_SNAPSHOT }
  const listeners = new Set<() => void>()
  let seq = 0
  let inFlight: Promise<boolean> | null = null
  const emit = () => {
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch {
        // A broken subscriber must not stop the remaining ones.
      }
    }
  }
  const update = (patch: Partial<HubSnapshot>) => {
    state = { ...state, ...patch }
    emit()
  }
  const getSnapshot = () => state
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }
  const refresh = (quiet = false): Promise<boolean> => {
    if (quiet === true && inFlight !== null) return inFlight
    const current = ++seq
    if (quiet !== true) update({ refreshing: true })
    let promise: Promise<boolean> | null = null
    const run = async (): Promise<boolean> => {
      try {
        const [hostsResult, aggregateResult] = await Promise.all([requestJson('/hosts'), requestJson('/aggregate')] as const)
        if (current !== seq) return false
        const nextHosts = hostsResult.ok ? normalizeHostList(hostsResult.data) : null
        const nextAggregate = aggregateResult.ok ? normalizeAggregate(aggregateResult.data) : null
        if (nextHosts === null || nextAggregate === null) {
          const failed = !hostsResult.ok ? hostsResult : !aggregateResult.ok ? aggregateResult : null
          throw new Error(failed !== null ? `HTTP ${failed.status}` : 'unexpected hub response')
        }
        state = { ...state, hosts: nextHosts, aggregate: nextAggregate, hostsLoaded: true, loadError: null, loading: false, refreshing: false }
        emit()
        return true
      } catch (error) {
        if (current !== seq) return false
        state = { ...state, loadError: error instanceof Error ? error.message : String(error), loading: false, refreshing: false }
        emit()
        return false
      } finally {
        if (inFlight === promise) inFlight = null
      }
    }
    promise = run()
    inFlight = promise
    return promise
  }
  const openRemoteSession = (hostId: string, sessionId: string) => {
    if (typeof hostId !== 'string' || hostId === '' || typeof sessionId !== 'string' || sessionId === '') return
    update({ remoteSession: { hostId, sessionId } })
  }
  const closeRemoteSession = () => {
    if (state.remoteSession === null) return
    update({ remoteSession: null })
  }
  return { getSnapshot, subscribe, refresh, openRemoteSession, closeRemoteSession }
}

function useHubData(store: HubStore | undefined): HubSnapshot {
  const [snapshot, setSnapshot] = useState<HubSnapshot>(() => (store ? store.getSnapshot() : EMPTY_HUB_SNAPSHOT))
  useEffect(() => {
    if (!store) return undefined
    let cancelled = false
    const sync = () => {
      if (!cancelled) setSnapshot(store.getSnapshot())
    }
    const unsubscribe = typeof store.subscribe === 'function' ? store.subscribe(sync) : () => {}
    sync()
    void store.refresh(false)
    const tick = () => {
      if (!cancelled && typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void store.refresh(true)
      }
    }
    const timer = setInterval(tick, 15000)
    const onVisibility = () => { tick() }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
    return () => {
      cancelled = true
      if (typeof unsubscribe === 'function') unsubscribe()
      clearInterval(timer)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [store])
  return snapshot
}

function readService(ctx: any, name: string): any {
  try {
    if (typeof ctx.get === 'function') {
      const value = ctx.get(name)
      if (value !== undefined && value !== null) return value
    }
  } catch {
    // Fall back to a direct property read.
  }
  return ctx[name]
}

function svgProps(size: number): Record<string, any> {
  return {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': true,
    focusable: false,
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

function PlusIcon(props: { size?: number }) {
  const size = typeof props.size === 'number' ? props.size : 16
  return h('svg', svgProps(size),
    h('path', { d: 'M8 3v10M3 8h10', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' }))
}

function RefreshIcon(props: { size?: number }) {
  const size = typeof props.size === 'number' ? props.size : 16
  return h('svg', svgProps(size),
    h('path', {
      d: 'M12.5 8a4.5 4.5 0 1 1-1.3-3.2M12.5 3v2.5H10',
      stroke: 'currentColor',
      strokeWidth: 1.4,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    }))
}

function ChevronIcon(props: { size?: number; open?: boolean }) {
  const size = typeof props.size === 'number' ? props.size : 12
  return h('svg', { ...svgProps(size), className: props.open === true ? 'mhs-chevron mhs-chevron-open' : 'mhs-chevron' },
    h('path', { d: 'M6 4l4 4-4 4', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' }))
}

function FolderCloseIcon(props: { size?: number }) {
  const size = typeof props.size === 'number' ? props.size : 14
  return h('svg', svgProps(size),
    h('path', {
      d: 'M2 4.5A1.5 1.5 0 0 1 3.5 3h2.6l1.4 1.5h5A1.5 1.5 0 0 1 14 6v5.5A1.5 1.5 0 0 1 12.5 13h-9A1.5 1.5 0 0 1 2 11.5v-7z',
      stroke: 'currentColor',
      strokeWidth: 1.2,
      strokeLinejoin: 'round',
    }))
}

function FolderOpenIcon(props: { size?: number }) {
  const size = typeof props.size === 'number' ? props.size : 14
  return h('svg', svgProps(size),
    h('path', {
      d: 'M2 4.5A1.5 1.5 0 0 1 3.5 3h2.6l1.4 1.5h5A1.5 1.5 0 0 1 14 6v.5H4.2L2.6 12H2V4.5z',
      stroke: 'currentColor',
      strokeWidth: 1.2,
      strokeLinejoin: 'round',
    }),
    h('path', {
      d: 'M4.2 6.5H14l-1.4 5.5H2.6L4.2 6.5z',
      stroke: 'currentColor',
      strokeWidth: 1.2,
      strokeLinejoin: 'round',
    }))
}

function NewSessionIcon(props: { size?: number }) {
  const size = typeof props.size === 'number' ? props.size : 14
  return h('svg', svgProps(size),
    h('path', {
      d: 'M3.5 3h9a.5.5 0 0 1 .5.5v9a.5.5 0 0 1-.5.5h-9a.5.5 0 0 1-.5-.5v-9A.5.5 0 0 1 3.5 3z',
      stroke: 'currentColor',
      strokeWidth: 1.2,
      strokeLinejoin: 'round',
    }),
    h('path', { d: 'M8 5.5v5M5.5 8h5', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round' }))
}

function EditIcon(props: { size?: number }) {
  const size = typeof props.size === 'number' ? props.size : 14
  return h('svg', svgProps(size),
    h('path', {
      d: 'M10.5 2.5l3 3L6 13H3v-3l7.5-7.5z',
      stroke: 'currentColor',
      strokeWidth: 1.2,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    }))
}

function DeleteIcon(props: { size?: number }) {
  const size = typeof props.size === 'number' ? props.size : 14
  return h('svg', svgProps(size),
    h('path', {
      d: 'M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M6.8 7v4M9.2 7v4',
      stroke: 'currentColor',
      strokeWidth: 1.2,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    }))
}

function statusDot(kind: string, label: string) {
  return h('span', {
    key: kind,
    className: `mhs-dot mhs-dot-${kind}`,
    role: 'img',
    'aria-label': label,
    title: label,
  })
}

function rowKeyHandler(action: () => void) {
  return (event: any) => {
    if (event.target !== event.currentTarget) return
    if (event.key !== 'Enter' && event.key !== ' ') return
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    event.preventDefault()
    action()
  }
}

function actionButton(kind: string, label: string, name: string, onClick: () => void, Icon: any) {
  return h('button', {
    key: kind,
    type: 'button',
    className: `mhs-action mhs-action-${kind}`,
    'aria-label': `${label}: ${name}`,
    title: label,
    onClick: (event: any) => { event.stopPropagation(); onClick() },
    onKeyDown: (event: any) => { event.stopPropagation() },
  }, h(Icon, { size: 14 }))
}

function isLocalSessionVisible(summary: any, archived: Set<string>, currentSessionId: string | undefined): boolean {
  if (!isObject(summary)) return false
  if (typeof summary.id === 'string' && summary.id.startsWith(VIRTUAL_SESSION_PREFIX)) return false
  if (summary.origin === 'subagent' || summary.origin === 'side') return false
  if (summary.blank === true && summary.id !== currentSessionId) return false
  if (archived.has(summary.id)) return false
  return true
}

function visibleLocalSessions(ids: any, byId: any, archived: Set<string>, currentSessionId: string | undefined): any[] {
  if (!Array.isArray(ids)) return []
  const list: any[] = []
  for (const id of ids) {
    const summary = byId[id]
    if (!isLocalSessionVisible(summary, archived, currentSessionId)) continue
    list.push(summary)
  }
  list.sort((left, right) => (typeof right.updatedAt === 'number' ? right.updatedAt : 0) - (typeof left.updatedAt === 'number' ? left.updatedAt : 0))
  return list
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
  const popupRef = useRef<Window | null>(null)
  const redirectUri = typeof window !== 'undefined' && window.location ? `${window.location.origin}/api/multi-host-hub/oauth/callback` : ''
  useEffect(() => {
    if (editing !== null && editing !== 'new' && !hosts.some(host => host.id === editing)) {
      setEditing(null)
    }
  }, [hosts, editing])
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
  )
}

function HubPage(props: { t: Translate; closePanel: () => void; hubStore?: HubStore }) {
  const t = props.t
  const closePanel = props.closePanel
  const hubStore = props.hubStore
  const data = useHubData(hubStore)
  const { hosts, hostsLoaded, aggregate, loading, refreshing, loadError } = data
  const [activityKey, setActivityKey] = useState<HubKey | null>(null)
  const activityTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const announce = useCallback((key: HubKey) => {
    setActivityKey(key)
    if (activityTimer.current !== null) clearTimeout(activityTimer.current)
    activityTimer.current = setTimeout(() => {
      activityTimer.current = null
      setActivityKey(null)
    }, 4000)
  }, [])
  const refreshNow = useCallback(async () => {
    if (!hubStore) return false
    return hubStore.refresh(false)
  }, [hubStore])
  const hostsChanged = useCallback(async (kind: string) => {
    const ok = await refreshNow()
    if (ok) announce(kind === 'removed' ? 'hosts.removed' : kind === 'oauth' ? 'hosts.oauthConnected' : 'hosts.saved')
  }, [refreshNow, announce])
  useEffect(() => () => {
    if (activityTimer.current !== null) clearTimeout(activityTimer.current)
  }, [])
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
              onClick: () => { void refreshNow() },
            }, refreshing ? t('refreshing') : t('refresh')),
            h('button', {
              type: 'button',
              className: 'mhh-btn mhh-btn-small',
              onClick: () => { closePanel() },
            }, t('backToConversation')),
          ),
        ),
        activityKey !== null ? h('p', { className: 'mhh-activity', role: 'status' }, t(activityKey)) : null,
        loadError !== null
          ? h('div', { className: 'mhh-banner', role: 'alert' },
            h('span', null, t('loadError'), ' ', h('span', { className: 'mhh-detail' }, loadError)),
            h('button', { type: 'button', className: 'mhh-btn mhh-btn-small', onClick: () => { void refreshNow() } }, t('retry')),
          )
          : null,
        h(HostsTab, { t, hosts, hostStatus, loaded: hostsLoaded, loading, onChanged: hostsChanged }),
      ),
    ),
  )
}

function LocalWorkspaceRow(props: any) {
  const workspace = props.workspace
  const t: Translate = props.t
  const useWorkspaceAccess = props.useWorkspaceAccess
  const canCreate = useWorkspaceAccess(workspace.workspaceId, 'session/create') !== false
  const canRename = useWorkspaceAccess(workspace.workspaceId, 'workspace/rename') !== false
  const canDelete = useWorkspaceAccess(workspace.workspaceId, 'workspace/delete') !== false
  const label = workspaceLabel(workspace, t)
  const expanded = props.expanded === true
  const hasActions = canCreate || canRename || canDelete
  return h('div', {
    className: `mhs-row mhs-workspace-row${hasActions ? ' mhs-has-actions' : ''}`,
    role: 'treeitem',
    tabIndex: 0,
    'aria-expanded': expanded,
    onClick: props.onToggle,
    onKeyDown: rowKeyHandler(props.onToggle),
  },
  h('span', { className: 'mhs-row-chevron', 'aria-hidden': true }, h(ChevronIcon, { open: expanded })),
  h('span', { className: `mhs-row-folder${props.containsCurrent === true ? ' mhs-folder-active' : ''}`, 'aria-hidden': true },
    expanded ? h(FolderOpenIcon) : h(FolderCloseIcon)),
  h('span', { className: 'mhs-row-title', title: label }, label),
  typeof props.sessionCount === 'number' && props.sessionCount > 0
    ? h('span', { className: 'mhs-row-meta' }, String(props.sessionCount))
    : null,
  h('span', { className: 'mhs-row-actions', onClick: (event: any) => { event.stopPropagation() } },
    canCreate ? actionButton('newSession', t('workspaces.newSession'), label, () => props.onStartSession(workspace.workspaceId), NewSessionIcon) : null,
    canRename ? actionButton('edit', t('workspaces.edit'), label, () => props.onEdit(workspace.workspaceId), EditIcon) : null,
    canDelete ? actionButton('delete', t('workspaces.delete'), label, () => props.onDelete(workspace.workspaceId), DeleteIcon) : null,
  ))
}

function LocalSessionRow(props: any) {
  const t: Translate = props.t
  const session = props.session
  const status: SessionStatus | undefined | null = props.status
  const running = status !== undefined && status !== null && typeof status.running === 'boolean' ? status.running : session.running === true
  const pending = status !== undefined && status !== null && status.pendingInteraction !== undefined && status.pendingInteraction !== null
  const unread = status !== undefined && status !== null && status.completionUnread === true
  const failed = status !== undefined && status !== null && status.completionFailed === true
  const title = session.blank === true ? t('session.new') : displayTitle(session.title, t)
  const dots = []
  if (running) dots.push(statusDot('running', t('session.running')))
  if (pending) dots.push(statusDot('pending', t('session.pendingInteraction')))
  if (unread) dots.push(statusDot('unread', t('session.unread')))
  if (failed) dots.push(statusDot('failed', t('session.failed')))
  const selected = props.selected === true
  return h('div', {
    className: `mhs-row mhs-session-row${selected ? ' mhs-selected' : ''}`,
    role: 'treeitem',
    'aria-selected': selected,
    tabIndex: 0,
    onClick: () => props.onOpen(session.id),
    onKeyDown: rowKeyHandler(() => props.onOpen(session.id)),
  },
  h('span', { className: 'mhs-status' }, dots),
  h('span', { className: 'mhs-row-title', title }, title),
  h('span', { className: 'mhs-row-time' }, compactTime(session.updatedAt)))
}

function RemoteWorkspaceRow(props: any) {
  const group = props.group
  const expanded = props.expanded === true
  const title = group.cwd !== null && typeof group.cwd === 'string' && group.cwd !== '' ? group.cwd : group.label
  return h('div', {
    className: 'mhs-row mhs-workspace-row',
    role: 'treeitem',
    tabIndex: 0,
    'aria-expanded': expanded,
    onClick: props.onToggle,
    onKeyDown: rowKeyHandler(props.onToggle),
  },
  h('span', { className: 'mhs-row-chevron', 'aria-hidden': true }, h(ChevronIcon, { open: expanded })),
  h('span', { className: 'mhs-row-folder', 'aria-hidden': true }, expanded ? h(FolderOpenIcon) : h(FolderCloseIcon)),
  h('span', { className: 'mhs-row-title', title }, group.label))
}

function RemoteSessionRow(props: any) {
  const t: Translate = props.t
  const session = props.session
  const host = props.host
  const title = displayTitle(session.title, t)
  const selected = props.selected === true
  const dots = []
  if (session.running === true) dots.push(statusDot('running', t('session.running')))
  if (session.unread === true) dots.push(statusDot('unread', t('session.unread')))
  if (session.failed === true) dots.push(statusDot('failed', t('session.failed')))
  const hostName = host !== undefined && host !== null && typeof host.name === 'string' && host.name !== '' ? host.name : ''
  const label = hostName === '' ? title : `${title} (${hostName})`
  return h('div', {
    className: `mhs-row mhs-session-row mhs-remote-session${selected ? ' mhs-selected' : ''}`,
    role: 'treeitem',
    'aria-selected': selected,
    tabIndex: 0,
    'aria-label': label,
    title: label,
    onClick: () => { props.onOpen(session.hostId, session.sessionId) },
    onKeyDown: rowKeyHandler(() => { props.onOpen(session.hostId, session.sessionId) }),
  },
  h('span', { className: 'mhs-status' }, dots),
  h('span', { className: 'mhs-row-title' }, title),
  h('span', { className: 'mhs-row-time' }, compactTime(session.updatedAt)))
}

function PseudoGroupRow(props: any) {
  const expanded = props.expanded === true
  const label = props.label
  return h('div', {
    className: 'mhs-row mhs-workspace-row',
    role: 'treeitem',
    tabIndex: 0,
    'aria-expanded': expanded,
    onClick: props.onToggle,
    onKeyDown: rowKeyHandler(props.onToggle),
  },
  h('span', { className: 'mhs-row-chevron', 'aria-hidden': true }, h(ChevronIcon, { open: expanded })),
  h('span', { className: 'mhs-row-folder', 'aria-hidden': true }, expanded ? h(FolderOpenIcon) : h(FolderCloseIcon)),
  h('span', { className: 'mhs-row-title', title: label }, label))
}

interface TranscriptEntry {
  seq: number
  kind: 'user' | 'assistant' | 'tool'
  text?: string
  reasoning?: string
  toolCallId?: string
  isError?: boolean
}

interface TranscriptState {
  entries: TranscriptEntry[]
  toolNames: Record<string, string>
  liveText: string
  hasMore: boolean
}

const EMPTY_TRANSCRIPT: TranscriptState = {
  entries: [],
  toolNames: {},
  liveText: '',
  hasMore: false,
}

type RemoteSessionFollowFrame = SessionFollowFrame | { type: 'error'; error: { code?: string; detail?: string } }

function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (!isObject(block)) continue
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n')
}

function contentReasoning(content: unknown): string {
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (!isObject(block)) continue
    if (block.type === 'reasoning' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n')
}

function buildTranscriptEntry(event: SessionWireEvent, seq: number): TranscriptEntry | null {
  const data: Record<string, any> = isObject(event.data as unknown)
    ? event.data as unknown as Record<string, any>
    : {}
  if (event.type === 'user/message') {
    const source = isObject(data.source) ? data.source : null
    if (source === null || source.kind !== 'user') return null
    const text = contentText(data.content)
    if (text === '') return null
    return { seq, kind: 'user', text }
  }
  if (event.type === 'assistant/message') {
    const message = isObject(data.message) ? data.message : {}
    const content = message.content
    const text = contentText(content)
    const reasoning = contentReasoning(content)
    if (text === '' && reasoning === '') return null
    return {
      seq,
      kind: 'assistant',
      text: text === '' ? undefined : text,
      reasoning: reasoning === '' ? undefined : reasoning,
    }
  }
  if (event.type === 'tool/result') {
    const message = isObject(data.message) ? data.message : {}
    const toolCallId = typeof data.toolCallId === 'string'
      ? data.toolCallId
      : (typeof message.toolCallId === 'string' ? message.toolCallId : '')
    const content = data.content !== undefined ? data.content : message.content
    const text = contentText(content)
    const isError = data.isError === true || message.isError === true
    return {
      seq,
      kind: 'tool',
      text: text === '' ? undefined : text,
      toolCallId: toolCallId === '' ? undefined : toolCallId,
      isError,
    }
  }
  return null
}

export function applyTranscriptEvent(state: TranscriptState, event: SessionWireEvent): TranscriptState {
  const seq = typeof event.seq === 'number' && Number.isFinite(event.seq) ? event.seq : 0
  let next: TranscriptState = state
  if (event.type === 'tool/call') {
    const data: Record<string, any> = isObject(event.data as unknown)
      ? event.data as unknown as Record<string, any>
      : {}
    const callId = typeof data.callId === 'string' ? data.callId : ''
    const name = typeof data.name === 'string' ? data.name : ''
    if (callId !== '' && name !== '') {
      next = { ...next, toolNames: { ...next.toolNames, [callId]: name } }
    }
  }
  if (event.surfaceOp === 'append') {
    const entry = buildTranscriptEntry(event, seq)
    if (event.type === 'assistant/message') next = { ...next, liveText: '' }
    if (entry !== null) {
      const entries = next.entries.filter(existing => existing.seq !== seq)
      entries.push(entry)
      entries.sort((left, right) => left.seq - right.seq)
      next = { ...next, entries }
    }
  }
  return next
}

function recordEvent(record: unknown): SessionWireEvent | null {
  if (!isObject(record) || record.type !== 'event' || !isObject(record.event)) return null
  return record.event as SessionWireEvent
}

export function applyTranscriptFrame(state: TranscriptState, frame: SessionFollowFrame): TranscriptState {
  if (frame.type === 'snapshot') {
    let next: TranscriptState = {
      entries: [],
      toolNames: {},
      liveText: '',
      hasMore: frame.hasMore === true,
    }
    const events: SessionWireEvent[] = []
    if (Array.isArray(frame.records)) {
      for (const record of frame.records) {
        const event = recordEvent(record)
        if (event !== null) events.push(event)
      }
    }
    events.sort((left, right) => {
      const a = typeof left.seq === 'number' && Number.isFinite(left.seq) ? left.seq : 0
      const b = typeof right.seq === 'number' && Number.isFinite(right.seq) ? right.seq : 0
      return a - b
    })
    for (const event of events) {
      next = applyTranscriptEvent(next, event)
    }
    return next
  }
  if (frame.type === 'event' && isObject(frame.event)) {
    return applyTranscriptEvent(state, frame.event)
  }
  if (frame.type === 'assistant-stream' && isObject(frame.frame)) {
    const inner = frame.frame
    if (inner.type === 'start') return { ...state, liveText: '' }
    if (inner.type === 'chunk') {
      const chunk: Record<string, any> | null = isObject(inner.chunk as unknown)
        ? inner.chunk as unknown as Record<string, any>
        : null
      if (chunk !== null && chunk.type === 'text-delta' && typeof chunk.text === 'string') {
        return { ...state, liveText: state.liveText + chunk.text }
      }
      return state
    }
    if (inner.type === 'end') return { ...state, liveText: '' }
  }
  return state
}

export function panelErrorMessage(error: unknown, t: Translate, fallbackKey: HubKey = 'sessionPanel.loadFailed'): string {
  const known = ['access-required', 'auth-failed', 'timeout', 'unreachable', 'forbidden', 'http', 'protocol', 'remote-error']
  if (isObject(error) && typeof error.code === 'string' && known.includes(error.code)) {
    return errorMessage(error, t)
  }
  const detail = isObject(error) && typeof error.detail === 'string' ? error.detail.trim() : ''
  const base = t(fallbackKey)
  return detail === '' ? base : `${base} (${detail})`
}

function documentIsVisible(): boolean {
  if (typeof document === 'undefined') return true
  if (document.visibilityState !== 'visible') return false
  return typeof document.hasFocus === 'function' ? document.hasFocus() : true
}

function markReadAttemptKey(hostId: string, sessionId: string, fetchedAt: number | null): string {
  return `${hostId}:${sessionId}:${fetchedAt === null ? 'null' : String(fetchedAt)}`
}

function snapshotRunning(frame: Extract<SessionFollowFrame, { type: 'snapshot' }>): boolean | null {
  const assistantStream = isObject(frame.assistantStream) ? frame.assistantStream : null
  if (assistantStream !== null && isObject(assistantStream.activeAttempt)) return true
  let lastType: 'turn/start' | 'turn/end' | null = null
  let lastSeq = Number.NEGATIVE_INFINITY
  if (Array.isArray(frame.records)) {
    for (const record of frame.records) {
      const event = recordEvent(record)
      if (event === null || (event.type !== 'turn/start' && event.type !== 'turn/end')) continue
      const seq = typeof event.seq === 'number' && Number.isFinite(event.seq) ? event.seq : 0
      if (seq >= lastSeq) {
        lastSeq = seq
        lastType = event.type
      }
    }
  }
  if (lastType === 'turn/start') return true
  if (lastType === 'turn/end') return false
  return null
}

function RemoteSessionPanel(props: { t: Translate; closePanel: () => void; hubStore?: HubStore }) {
  const t = props.t
  const closePanel = props.closePanel
  const hubStore = props.hubStore
  const data = useHubData(hubStore)
  const remote = data.remoteSession ?? null
  const hostId = remote !== null ? remote.hostId : null
  const sessionId = remote !== null ? remote.sessionId : null
  const aggregate = data.aggregate
  const aggregateSessions = aggregate !== null && Array.isArray(aggregate.sessions) ? aggregate.sessions : []
  const aggregateHosts = aggregate !== null && Array.isArray(aggregate.hosts) ? aggregate.hosts : []
  const session = hostId !== null && sessionId !== null
    ? aggregateSessions.find((item: any) => isObject(item) && item.hostId === hostId && item.sessionId === sessionId)
    : undefined
  const hostById = new Map<string, any>()
  for (const hostEntry of data.hosts) {
    if (isObject(hostEntry) && typeof hostEntry.id === 'string' && typeof hostEntry.name === 'string' && typeof hostEntry.url === 'string') {
      hostById.set(hostEntry.id, hostEntry)
    }
  }
  for (const hostEntry of aggregateHosts) {
    if (isObject(hostEntry) && typeof hostEntry.id === 'string' && !hostById.has(hostEntry.id)) hostById.set(hostEntry.id, hostEntry)
  }
  const host = hostId !== null
    ? hostDisplay(hostById, { hostId, hostName: session?.hostName, hostUrl: session?.hostUrl })
    : { name: '', url: '' }
  const title = session !== undefined ? displayTitle(session.title, t) : t('session.untitled')
  const aggregateRunning = session !== undefined && session.running === true

  const [transcript, setTranscript] = useState<TranscriptState>(() => EMPTY_TRANSCRIPT)
  const [runningOverride, setRunningOverride] = useState<boolean | null>(null)
  const [loading, setLoading] = useState<boolean>(true)
  const [streamError, setStreamError] = useState<{ code?: string; detail?: string } | null>(null)
  const [streamEnded, setStreamEnded] = useState<boolean>(false)
  const [reloadToken, setReloadToken] = useState<number>(0)
  const [input, setInput] = useState<string>('')
  const [sending, setSending] = useState<boolean>(false)
  const [stopping, setStopping] = useState<boolean>(false)
  const [composerError, setComposerError] = useState<string | null>(null)
  const running = runningOverride !== null ? runningOverride : aggregateRunning
  const transcriptRef = useRef<any>(null)
  const stickToBottomRef = useRef<boolean>(true)

  const markRead = useCallback(() => {
    if (hostId === null || sessionId === null) return
    if (!documentIsVisible()) return
    void (async () => {
      try {
        const result = await postSessionAction(hostId, sessionId, 'markRead')
        if (result.ok && isObject(result.data) && result.data.ok === true) {
          if (hubStore && typeof hubStore.refresh === 'function') await hubStore.refresh(true)
        }
      } catch {
        // Read-state updates are best effort.
      }
    })()
  }, [hostId, sessionId, hubStore])
  const markReadRef = useRef(markRead)
  markReadRef.current = markRead

  const sessionKey = hostId !== null && sessionId !== null ? `${hostId}:${sessionId}` : ''
  useEffect(() => {
    setTranscript(EMPTY_TRANSCRIPT)
    setRunningOverride(null)
    setLoading(hostId !== null && sessionId !== null)
    setStreamError(null)
    setStreamEnded(false)
    setComposerError(null)
    setSending(false)
    setStopping(false)
    setInput('')
    stickToBottomRef.current = true
    if (hostId === null || sessionId === null) return undefined
    void markReadRef.current()
    return undefined
  }, [sessionKey])

  useEffect(() => {
    if (hostId === null || sessionId === null) return undefined
    const retry = (): void => { void markReadRef.current() }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', retry)
    if (typeof window !== 'undefined') window.addEventListener('focus', retry)
    return () => {
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', retry)
      if (typeof window !== 'undefined') window.removeEventListener('focus', retry)
    }
  }, [sessionKey])

  useEffect(() => {
    if (hostId === null || sessionId === null) return undefined
    const controller = new AbortController()
    let active = true
    let failed = false
    const handleFrame = (frame: RemoteSessionFollowFrame): void => {
      if (!isObject(frame)) return
      if (frame.type === 'error') {
        failed = true
        const error: Record<string, unknown> = isObject(frame.error)
          ? frame.error as unknown as Record<string, unknown>
          : {}
        setStreamError({
          code: typeof error.code === 'string' ? error.code : 'remote-error',
          detail: typeof error.detail === 'string' ? error.detail : '',
        })
        setLoading(false)
        return
      }
      if (frame.type === 'snapshot') {
        setLoading(false)
        setRunningOverride(snapshotRunning(frame))
      }
      if (frame.type === 'event' && isObject(frame.event)) {
        const event = frame.event
        if (event.type === 'turn/start') setRunningOverride(true)
        if (event.type === 'turn/end') {
          setRunningOverride(false)
          void markReadRef.current()
        }
      }
      setTranscript(previous => applyTranscriptFrame(previous, frame))
    }
    const run = async (): Promise<void> => {
      try {
        const query = `hostId=${encodeURIComponent(hostId)}&sessionId=${encodeURIComponent(sessionId)}`
        const response = await fetch(`${API_ROOT}/session/follow?${query}`, {
          method: 'GET',
          headers: { accept: 'application/x-ndjson' },
          cache: 'no-store',
          signal: controller.signal,
        })
        if (!response.ok) {
          let error: { code?: string; detail?: string } = { code: 'http', detail: `HTTP ${response.status}` }
          try {
            const body = await response.json()
            if (isObject(body) && isObject(body.error)) {
              error = {
                code: typeof body.error.code === 'string' ? body.error.code : 'http',
                detail: typeof body.error.detail === 'string' ? body.error.detail : '',
              }
            }
          } catch {
            // Keep the HTTP status as the error detail.
          }
          failed = true
          if (active) {
            setStreamError(error)
            setLoading(false)
          }
          return
        }
        if (response.body === null || response.body === undefined) {
          failed = true
          if (active) {
            setStreamError({ code: 'protocol', detail: '' })
            setLoading(false)
          }
          return
        }
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let newline = buffer.indexOf('\n')
          while (newline !== -1) {
            const line = buffer.slice(0, newline).trim()
            buffer = buffer.slice(newline + 1)
            if (line !== '' && active) {
              try {
                handleFrame(JSON.parse(line))
              } catch {
                // Ignore a malformed stream line.
              }
            }
            newline = buffer.indexOf('\n')
          }
        }
        buffer += decoder.decode()
        const tail = buffer.trim()
        if (tail !== '' && active) {
          try { handleFrame(JSON.parse(tail)) } catch { /* ignore malformed tail */ }
        }
        if (active) {
          setLoading(false)
          if (!failed) setStreamEnded(true)
        }
      } catch (error) {
        if (!active || controller.signal.aborted) return
        failed = true
        setStreamError({
          code: error instanceof Error && error.name === 'AbortError' ? 'timeout' : 'unreachable',
          detail: error instanceof Error ? error.message : String(error),
        })
        setLoading(false)
      }
    }
    void run()
    return () => {
      active = false
      controller.abort()
    }
  }, [sessionKey, reloadToken])

  const onTranscriptScroll = useCallback((event: any) => {
    const element = event !== null && event !== undefined && event.currentTarget !== undefined && event.currentTarget !== null
      ? event.currentTarget
      : event?.target
    if (element === null || element === undefined) return
    const scrollHeight = typeof element.scrollHeight === 'number' ? element.scrollHeight : 0
    const scrollTop = typeof element.scrollTop === 'number' ? element.scrollTop : 0
    const clientHeight = typeof element.clientHeight === 'number' ? element.clientHeight : 0
    stickToBottomRef.current = scrollHeight - scrollTop - clientHeight <= 32
  }, [])

  useEffect(() => {
    const element = transcriptRef.current
    if (element === null || element === undefined) return
    if (!stickToBottomRef.current) return
    element.scrollTop = element.scrollHeight
  }, [transcript, loading, streamError, streamEnded, sessionKey])

  const send = useCallback(async () => {
    if (sending || stopping || hostId === null || sessionId === null) return
    if (input.trim() === '') return
    setSending(true)
    setComposerError(null)
    try {
      const result = await postSessionAction(hostId, sessionId, 'prompt', { text: input, mode: 'queue' })
      if (!result.ok || !isObject(result.data) || result.data.ok !== true) {
        const error = isObject(result.data) && isObject(result.data.error) ? result.data.error : null
        setComposerError(error !== null ? panelErrorMessage(error, t, 'sessionPanel.sendFailed') : t('sessionPanel.sendFailed'))
        return
      }
      setInput('')
    } catch {
      setComposerError(t('sessionPanel.sendFailed'))
    } finally {
      setSending(false)
    }
  }, [sending, stopping, hostId, sessionId, input, t])
  const stop = useCallback(async () => {
    if (stopping || sending || hostId === null || sessionId === null) return
    setStopping(true)
    setComposerError(null)
    try {
      const result = await postSessionAction(hostId, sessionId, 'cancel')
      if (!result.ok || !isObject(result.data) || result.data.ok !== true) {
        const error = isObject(result.data) && isObject(result.data.error) ? result.data.error : null
        setComposerError(error !== null ? panelErrorMessage(error, t, 'sessionPanel.stopFailed') : t('sessionPanel.stopFailed'))
      }
    } catch {
      setComposerError(t('sessionPanel.stopFailed'))
    } finally {
      setStopping(false)
    }
  }, [stopping, sending, hostId, sessionId, t])
  const reconnect = useCallback(() => {
    setStreamError(null)
    setStreamEnded(false)
    setLoading(true)
    setReloadToken(value => value + 1)
  }, [])

  const header = h('header', { className: 'mhsr-header' },
    h('div', { className: 'mhsr-heading' },
      h('h1', { className: 'mhsr-title', title }, title),
      host.name !== '' ? h('span', { className: 'mhsr-host' }, host.name) : null),
    h('div', { className: 'mhsr-header-actions' },
      h('button', { type: 'button', className: 'mhsr-button', onClick: closePanel }, t('backToConversation'))))

  if (remote === null) {
    return h('section', { className: 'mhsr-page', 'aria-label': t('sessionPanel.title'), 'data-multi-host-hub-session': '' },
      h('style', null, SESSION_CSS),
      header,
      h('div', { className: 'mhsr-transcript', role: 'log', 'aria-live': 'polite' },
        h('p', { className: 'mhsr-notice' }, t('sessionPanel.noSession'))))
  }

  const rows: any[] = []
  if (transcript.hasMore) rows.push(h('p', { key: 'older', className: 'mhsr-notice' }, t('sessionPanel.olderHidden')))
  for (const entry of transcript.entries) {
    if (entry.kind === 'user') {
      rows.push(h('div', { key: `entry:${entry.seq}`, className: 'mhsr-message mhsr-user' },
        h('div', { className: 'mhsr-text' }, entry.text ?? '')))
    } else if (entry.kind === 'assistant') {
      rows.push(h('div', { key: `entry:${entry.seq}`, className: 'mhsr-message mhsr-assistant' },
        entry.reasoning !== undefined
          ? h('div', { className: 'mhsr-reasoning' },
            h('span', { className: 'mhsr-label' }, t('sessionPanel.reasoning')),
            entry.reasoning)
          : null,
        entry.text !== undefined ? h('div', { className: 'mhsr-text' }, entry.text) : null))
    } else {
      const toolName = entry.toolCallId !== undefined && transcript.toolNames[entry.toolCallId] !== undefined
        ? transcript.toolNames[entry.toolCallId]
        : t('sessionPanel.tool')
      rows.push(h('div', { key: `entry:${entry.seq}`, className: `mhsr-tool${entry.isError === true ? ' mhsr-tool-error' : ''}` },
        h('span', { className: 'mhsr-tool-name' }, toolName),
        entry.text !== undefined ? h('span', { className: 'mhsr-tool-result' }, entry.text) : null))
    }
  }
  if (transcript.liveText !== '') {
    rows.push(h('div', { key: 'live', className: 'mhsr-message mhsr-assistant mhsr-live' },
      h('div', { className: 'mhsr-text' }, transcript.liveText)))
  }
  if (streamError !== null) {
    rows.push(h('div', { key: 'error', className: 'mhsr-error', role: 'alert' },
      h('span', null, panelErrorMessage(streamError, t)),
      h('button', { type: 'button', className: 'mhsr-button', onClick: reconnect }, t('sessionPanel.reconnect'))))
  } else if (streamEnded) {
    rows.push(h('div', { key: 'ended', className: 'mhsr-notice' },
      h('span', null, t('sessionPanel.streamEnded')),
      ' ',
      h('button', { type: 'button', className: 'mhsr-button', onClick: reconnect }, t('sessionPanel.reconnect'))))
  } else if (loading && transcript.entries.length === 0 && transcript.liveText === '') {
    rows.push(h('p', { key: 'loading', className: 'mhsr-notice', role: 'status' }, t('sessionPanel.loading')))
  } else if (transcript.entries.length === 0 && transcript.liveText === '') {
    rows.push(h('p', { key: 'empty', className: 'mhsr-notice' }, t('sessionPanel.empty')))
  }

  const onKeyDown = (event: any) => {
    if (event.key !== 'Enter' || event.shiftKey) return
    const native = event.nativeEvent
    if (event.isComposing === true || (native !== undefined && native !== null && native.isComposing === true)) return
    event.preventDefault()
    void send()
  }

  return h('section', { className: 'mhsr-page', 'aria-label': t('sessionPanel.title'), 'data-multi-host-hub-session': '' },
    h('style', null, SESSION_CSS),
    header,
    h('div', {
      className: 'mhsr-transcript',
      role: 'log',
      'aria-live': 'polite',
      ref: transcriptRef,
      onScroll: onTranscriptScroll,
    }, rows),
    h('div', { className: 'mhsr-composer' },
      h('textarea', {
        className: 'mhsr-input',
        value: input,
        placeholder: t('sessionPanel.placeholder'),
        'aria-label': t('sessionPanel.placeholder'),
        rows: 3,
        disabled: sending,
        onChange: (event: any) => { setInput(event.target.value) },
        onKeyDown,
      }),
      composerError !== null ? h('p', { className: 'mhsr-composer-error', role: 'alert' }, composerError) : null,
      h('div', { className: 'mhsr-composer-actions' },
        running
          ? h('button', {
            type: 'button',
            className: 'mhsr-button mhsr-button-danger',
            disabled: stopping || sending,
            onClick: () => { void stop() },
          }, stopping ? t('sessionPanel.stopping') : t('sessionPanel.stop'))
          : null,
        h('button', {
          type: 'button',
          className: 'mhsr-button mhsr-button-primary',
          disabled: sending || stopping,
          onClick: () => { void send() },
        }, sending ? t('sessionPanel.sending') : t('sessionPanel.send')))))
}

function WorkspaceSidebar(props: any) {
  const wide = props.wide !== false
  const t: Translate = props.t
  const hubStore: HubStore | undefined = props.hubStore
  const uiWorkspace = props.uiWorkspace
  const workspacesService = props.workspaces
  const openHosts = typeof props.openHosts === 'function' ? props.openHosts : () => {}
  const openRemoteSession = typeof props.openRemoteSession === 'function' ? props.openRemoteSession : () => {}
  const markRemoteRead = typeof props.markRemoteRead === 'function' ? props.markRemoteRead : () => {}
  const useSessions = props.useSessions
  const useWorkspaces = props.useWorkspaces
  const useSessionStatus = props.useSessionStatus
  const usePanelInfo = props.usePanelInfo
  const useSectionScroller = props.useSectionScroller
  const useDirectoryFlowAvailable = props.useDirectoryFlowAvailable
  const renderFactorySlot = props.renderFactorySlot

  const hubData = useHubData(hubStore)
  const sectionScroller = useSectionScroller()
  const bindScrollerRef = sectionScroller !== null && sectionScroller !== undefined && typeof sectionScroller.bindScrollerRef === 'function'
    ? sectionScroller.bindScrollerRef
    : undefined
  const sessionsSnapshot = useSessions((state: any) => state)
  const workspacesSnapshot = useWorkspaces((state: any) => state)
  const statuses = useSessionStatus((state: SessionStatusSnapshot) => state)
  const activePanelId = usePanelInfo((info: any) => (info !== null && info !== undefined && info.activePanelId !== undefined ? info.activePanelId : null))
  const panelActive = activePanelId !== null
  const remotePanelActive = activePanelId === REMOTE_PANEL_ID
  const remoteSession = hubData.remoteSession ?? null
  const activeRemoteHostId = remotePanelActive && remoteSession !== null ? remoteSession.hostId : null
  const activeRemoteSessionId = remotePanelActive && remoteSession !== null ? remoteSession.sessionId : null
  const directoryFlowAvailable = useDirectoryFlowAvailable((value: boolean) => value) !== false
  const canAddWorkspace = directoryFlowAvailable && typeof renderFactorySlot === 'function'

  const refreshSessionsRef = useRef(typeof props.refreshSessions === 'function' ? props.refreshSessions : null)
  refreshSessionsRef.current = typeof props.refreshSessions === 'function' ? props.refreshSessions : null
  const aggregateFetchedAt = hubData.aggregate !== null ? hubData.aggregate.fetchedAt : null
  useEffect(() => {
    if (aggregateFetchedAt === null) return
    const refresh = refreshSessionsRef.current
    if (refresh === null) return
    try {
      const pending = refresh()
      if (pending !== null && pending !== undefined && typeof pending.catch === 'function') pending.catch(() => {})
    } catch {
      // Catalog refresh is best effort.
    }
  }, [aggregateFetchedAt])

  const [expandedLocal, setExpandedLocal] = useState<Record<string, boolean>>({})
  const [expandedRemote, setExpandedRemote] = useState<Record<string, boolean>>({})
  const [ungroupedExpanded, setUngroupedExpanded] = useState<boolean>(true)
  const [addOpen, setAddOpen] = useState<boolean>(false)
  const [addBusy, setAddBusy] = useState<boolean>(false)
  const [addError, setAddError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<{ workspaceId: string; message: string } | null>(null)

  const byId = isObject(sessionsSnapshot) && isObject(sessionsSnapshot.byId) ? sessionsSnapshot.byId : {}
  let currentSession: any = undefined
  for (const row of Object.values(byId)) {
    if (isObject(row) && (((row.retainedBy && row.retainedBy.mainView) ?? 0) > 0)) {
      currentSession = row
      break
    }
  }
  if (currentSession !== undefined) {
    const seen = new Set<string>()
    while (currentSession !== undefined
      && (currentSession.origin === 'subagent' || currentSession.origin === 'side')
      && typeof currentSession.parentId === 'string'
      && !seen.has(currentSession.id)) {
      seen.add(currentSession.id)
      const parent = byId[currentSession.parentId]
      if (parent === undefined) break
      currentSession = parent
    }
  }
  const currentRowId = currentSession !== undefined && typeof currentSession.id === 'string'
    ? currentSession.id
    : undefined
  let currentRemoteSession: any = undefined
  if (currentRowId !== undefined && hubData.aggregate !== null && Array.isArray(hubData.aggregate.sessions)) {
    for (const session of hubData.aggregate.sessions) {
      if (!isObject(session) || typeof session.hostId !== 'string' || typeof session.sessionId !== 'string') continue
      const virtual = virtualSessionId(session.hostId, session.sessionId)
      if (virtual !== '' && virtual === currentRowId) {
        currentRemoteSession = session
        break
      }
    }
  }
  const currentRemoteUnread = currentRemoteSession !== undefined
    && (currentRemoteSession.unread === true || currentRemoteSession.failed === true)
  const currentRemoteHostId = currentRemoteSession !== undefined ? currentRemoteSession.hostId as string : ''
  const currentRemoteSessionId = currentRemoteSession !== undefined ? currentRemoteSession.sessionId as string : ''
  const markRemoteReadRef = useRef(markRemoteRead)
  markRemoteReadRef.current = markRemoteRead
  useEffect(() => {
    if (panelActive) return undefined
    if (!currentRemoteUnread || currentRemoteHostId === '' || currentRemoteSessionId === '') return undefined
    if (currentRowId === undefined || parseVirtualSessionId(currentRowId) === null) return undefined
    const attemptKey = markReadAttemptKey(currentRemoteHostId, currentRemoteSessionId, aggregateFetchedAt)
    const attempt = (): void => {
      if (!documentIsVisible()) return
      const fn = markRemoteReadRef.current
      if (typeof fn === 'function') fn(currentRemoteHostId, currentRemoteSessionId, false, attemptKey)
    }
    attempt()
    const onVisibility = (): void => { attempt() }
    const onFocus = (): void => { attempt() }
    const hasDocumentListeners = typeof document !== 'undefined' && typeof document.addEventListener === 'function'
    const hasWindowListeners = typeof window !== 'undefined' && typeof window.addEventListener === 'function'
    if (hasDocumentListeners) document.addEventListener('visibilitychange', onVisibility)
    if (hasWindowListeners) window.addEventListener('focus', onFocus)
    return () => {
      if (hasDocumentListeners) document.removeEventListener('visibilitychange', onVisibility)
      if (hasWindowListeners) window.removeEventListener('focus', onFocus)
    }
  }, [panelActive, currentRemoteUnread, currentRemoteHostId, currentRemoteSessionId, currentRowId, aggregateFetchedAt])
  const isActiveRemote = (session: Session): boolean => {
    if (activeRemoteHostId !== null
      && activeRemoteSessionId !== null
      && session.hostId === activeRemoteHostId
      && session.sessionId === activeRemoteSessionId) return true
    if (currentRowId === undefined) return false
    const virtual = virtualSessionId(session.hostId, session.sessionId)
    return virtual !== '' && currentRowId === virtual
  }
  const selectedId = panelActive ? undefined : currentRowId
  const archived = new Set<string>(
    isObject(workspacesSnapshot) && Array.isArray(workspacesSnapshot.archivedSessionIds)
      ? workspacesSnapshot.archivedSessionIds.filter((id: any) => typeof id === 'string')
      : [],
  )
  const workspaceItems: WorkspaceView[] = isObject(workspacesSnapshot) && Array.isArray(workspacesSnapshot.items)
    ? workspacesSnapshot.items.filter((item: any): item is WorkspaceView => isObject(item) && typeof item.workspaceId === 'string')
    : []
  let currentWorkspaceId: string | null = null
  if (currentRowId !== undefined) {
    for (const workspace of workspaceItems) {
      if (Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(currentRowId)) {
        currentWorkspaceId = workspace.workspaceId
        break
      }
    }
  }

  const toggleLocal = useCallback((workspaceId: string, defaultExpanded: boolean) => {
    setExpandedLocal(previous => {
      const current = Object.prototype.hasOwnProperty.call(previous, workspaceId)
        ? previous[workspaceId] === true
        : defaultExpanded
      return { ...previous, [workspaceId]: !current }
    })
  }, [])
  const toggleRemote = useCallback((key: string, defaultExpanded: boolean) => {
    setExpandedRemote(previous => {
      const current = Object.prototype.hasOwnProperty.call(previous, key)
        ? previous[key] === true
        : defaultExpanded
      return { ...previous, [key]: !current }
    })
  }, [])
  const toggleUngrouped = useCallback(() => {
    setUngroupedExpanded(value => !value)
  }, [])
  const openSession = useCallback((sessionId: string) => {
    if (!uiWorkspace || typeof uiWorkspace.openSession !== 'function') return
    try { uiWorkspace.openSession(sessionId) } catch { /* navigation is best effort */ }
  }, [uiWorkspace])
  const startNewSession = useCallback((workspaceId: string) => {
    setExpandedLocal(previous => ({ ...previous, [workspaceId]: true }))
    if (!uiWorkspace || typeof uiWorkspace.startSession !== 'function') return
    try { uiWorkspace.startSession(workspaceId, { clearPreviousDraft: false }) } catch { /* navigation is best effort */ }
  }, [uiWorkspace])
  const editWorkspace = useCallback((workspaceId: string) => {
    if (!uiWorkspace || typeof uiWorkspace.editProject !== 'function') return
    try { uiWorkspace.editProject(workspaceId) } catch { /* the dialog is best effort */ }
  }, [uiWorkspace])
  const removeWorkspace = useCallback(async (workspaceId: string) => {
    if (!workspacesService || typeof workspacesService.delete !== 'function') {
      setDeleteError({ workspaceId, message: t('workspaces.deleteFailed') })
      return
    }
    setDeleting(workspaceId)
    setDeleteError(null)
    try {
      await workspacesService.delete(workspaceId)
      setConfirmDelete(null)
    } catch (error) {
      setDeleteError({
        workspaceId,
        message: error instanceof Error && error.message.trim() !== '' ? error.message : t('workspaces.deleteFailed'),
      })
    } finally {
      setDeleting(null)
    }
  }, [workspacesService, t])
  const addWorkspace = useCallback(async (path: string) => {
    if (!workspacesService || typeof workspacesService.create !== 'function') {
      setAddOpen(false)
      setAddBusy(false)
      setAddError(t('workspaces.addFailed'))
      return
    }
    setAddBusy(true)
    setAddError(null)
    try {
      const created = await workspacesService.create({ path })
      setAddOpen(false)
      setAddBusy(false)
      const workspaceId = isObject(created) && typeof created.workspaceId === 'string' ? created.workspaceId : null
      if (workspaceId !== null) {
        setExpandedLocal(previous => ({ ...previous, [workspaceId]: true }))
        if (uiWorkspace && typeof uiWorkspace.startSession === 'function') {
          try { uiWorkspace.startSession(workspaceId, { clearPreviousDraft: false }) } catch { /* navigation is best effort */ }
        }
      }
    } catch (error) {
      setAddOpen(false)
      setAddBusy(false)
      setAddError(error instanceof Error && error.message.trim() !== '' ? error.message : t('workspaces.addFailed'))
    }
  }, [workspacesService, uiWorkspace, t])
  const refreshHub = useCallback(() => {
    if (hubStore && typeof hubStore.refresh === 'function') void hubStore.refresh(false)
  }, [hubStore])
  const openAdd = useCallback(() => {
    setAddError(null)
    setAddBusy(false)
    setAddOpen(true)
  }, [])
  const cancelAdd = useCallback(() => {
    setAddOpen(false)
    setAddBusy(false)
    setAddError(null)
  }, [])
  const failAdd = useCallback((message: string) => {
    setAddOpen(false)
    setAddBusy(false)
    setAddError(typeof message === 'string' && message !== '' ? message : t('workspaces.addFailed'))
  }, [t])

  const isLocalExpanded = (workspaceId: string, defaultExpanded: boolean): boolean => {
    if (Object.prototype.hasOwnProperty.call(expandedLocal, workspaceId)) return expandedLocal[workspaceId] === true
    return defaultExpanded
  }
  const isRemoteExpanded = (key: string, defaultExpanded: boolean): boolean => {
    if (Object.prototype.hasOwnProperty.call(expandedRemote, key)) return expandedRemote[key] === true
    return defaultExpanded
  }

  const accounted = new Set<string>()
  for (const workspace of workspaceItems) {
    if (Array.isArray(workspace.sessionIds)) {
      for (const id of workspace.sessionIds) {
        if (typeof id === 'string') accounted.add(id)
      }
    }
  }
  const ungrouped: any[] = []
  if (isObject(sessionsSnapshot) && Array.isArray(sessionsSnapshot.ids)) {
    for (const id of sessionsSnapshot.ids) {
      if (typeof id !== 'string' || accounted.has(id)) continue
      const summary = byId[id]
      if (!isLocalSessionVisible(summary, archived, currentRowId)) continue
      ungrouped.push(summary)
    }
  }
  ungrouped.sort((left, right) => (typeof right.updatedAt === 'number' ? right.updatedAt : 0) - (typeof left.updatedAt === 'number' ? left.updatedAt : 0))

  const aggregate = hubData.aggregate
  const aggregateHosts = aggregate !== null && Array.isArray(aggregate.hosts) ? aggregate.hosts : []
  const hostById = new Map<string, any>()
  for (const host of hubData.hosts) {
    if (isObject(host) && typeof host.id === 'string' && typeof host.name === 'string' && typeof host.url === 'string') {
      hostById.set(host.id, host)
    }
  }
  for (const host of aggregateHosts) {
    if (isObject(host) && typeof host.id === 'string' && !hostById.has(host.id)) hostById.set(host.id, host)
  }
  const remoteGroups = groupRemoteSessions(
    aggregate !== null && Array.isArray(aggregate.sessions) ? aggregate.sessions : [],
    t,
  )
  const hostErrors: any[] = []
  const hostWarnings: any[] = []
  for (const host of aggregateHosts) {
    if (!isObject(host) || typeof host.id !== 'string') continue
    const hostName = typeof host.name === 'string' && host.name !== '' ? host.name : host.id
    if (host.status === 'error' && host.error !== null && host.error !== undefined) {
      hostErrors.push(h('li', { key: `error:${host.id}`, className: 'mhs-host-error' }, `${hostName}: ${errorMessage(host.error, t)}`))
    }
    if (host.notifications === 'error') {
      const notificationError = host.notificationsError
      const hasDetail = isObject(notificationError)
        && (typeof notificationError.code === 'string' || typeof notificationError.detail === 'string')
      const detail = hasDetail
        ? ` — ${errorMessage(notificationError, t)}`
        : ''
      hostWarnings.push(h('li', { key: `warning:${host.id}`, className: 'mhs-host-warning' }, `${hostName}: ${t('host.notificationsUnavailable')}${detail}`))
    }
  }
  const remoteLoading = hubData.loading && aggregate === null
  const localReady = isObject(sessionsSnapshot) && sessionsSnapshot.phase === 'ready'
  const workspacesReady = isObject(workspacesSnapshot) && workspacesSnapshot.phase !== 'pending' && workspacesSnapshot.state !== 'loading'
  const localEmpty = workspaceItems.length === 0 && ungrouped.length === 0 && localReady && workspacesReady
  const showNoHosts = hubData.hostsLoaded && hubData.hosts.length === 0 && hubData.loadError === null && localEmpty
  const hasNotices = hostErrors.length > 0
    || hostWarnings.length > 0
    || showNoHosts
    || remoteLoading
    || hubData.loadError !== null

  const remoteGroupTargets = new Map<string, string>()
  for (const group of remoteGroups) {
    if (group.cwd === null) continue
    const target = workspaceItems.find((workspace: any) => typeof workspace.path === 'string' && workspace.path === group.cwd)
    if (target !== undefined) remoteGroupTargets.set(group.key, target.workspaceId)
  }
  const localGroups = workspaceItems.map((workspace: any) => {
    const sessions = visibleLocalSessions(workspace.sessionIds, byId, archived, currentRowId)
    const containsCurrent = currentRowId !== undefined && Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(currentRowId)
    const matchedRemote = remoteGroups.filter(group => remoteGroupTargets.get(group.key) === workspace.workspaceId)
    const remoteSessions = matchedRemote
      .flatMap(group => group.sessions)
      .sort((left, right) => (typeof right.updatedAt === 'number' ? right.updatedAt : 0) - (typeof left.updatedAt === 'number' ? left.updatedAt : 0))
    const containsActiveRemote = remoteSessions.some(isActiveRemote)
    return { workspace, sessions, containsCurrent, remoteSessions, containsActiveRemote }
  })
  const unmatchedRemoteGroups = remoteGroups.filter(group => !remoteGroupTargets.has(group.key))

  const renderLocalSession = (session: any) => h(LocalSessionRow, {
    key: session.id,
    t,
    session,
    selected: session.id === selectedId,
    status: mapValue<SessionStatus>(statuses, session.id),
    onOpen: openSession,
  })
  const renderRemoteSession = (session: Session) => {
    const host = hostDisplay(hostById, session)
    return h(RemoteSessionRow, {
      key: `remote:${session.hostId}:${session.sessionId}`,
      t,
      session,
      host,
      selected: isActiveRemote(session),
      onOpen: openRemoteSession,
    })
  }

  const localBody = localEmpty && unmatchedRemoteGroups.length === 0
    ? h('div', { className: 'mhs-empty' },
      h('p', { className: 'mhs-empty-title' }, t('workspaces.empty')),
      h('p', { className: 'mhs-empty-text' }, t('workspaces.emptyHint')))
    : h(React.Fragment, null,
      localGroups.map((group: any) => {
        const workspace = group.workspace
        const defaultExpanded = workspace.workspaceId === currentWorkspaceId || group.containsActiveRemote
        const expanded = isLocalExpanded(workspace.workspaceId, defaultExpanded)
        const label = workspaceLabel(workspace, t)
        const isConfirming = confirmDelete === workspace.workspaceId
        const workspaceError = deleteError !== null && deleteError.workspaceId === workspace.workspaceId ? deleteError : null
        return h('div', { key: `local:${workspace.workspaceId}`, className: 'mhs-workspace', role: 'none' },
          h(LocalWorkspaceRow, {
            t,
            workspace,
            expanded,
            containsCurrent: group.containsCurrent,
            sessionCount: group.sessions.length + group.remoteSessions.length,
            useWorkspaceAccess: props.useWorkspaceAccess,
            onToggle: () => { toggleLocal(workspace.workspaceId, defaultExpanded) },
            onStartSession: startNewSession,
            onEdit: editWorkspace,
            onDelete: (id: string) => { setConfirmDelete(id); setDeleteError(null) },
          }),
          isConfirming
            ? h('div', { className: 'mhs-confirm', role: 'group' },
              h('span', { className: 'mhs-confirm-text' }, t('workspaces.deleteWarning', { name: label })),
              h('button', {
                type: 'button',
                className: 'mhs-link-button mhs-danger',
                disabled: deleting === workspace.workspaceId,
                onClick: () => { void removeWorkspace(workspace.workspaceId) },
              }, t('workspaces.confirmDelete')),
              h('button', {
                type: 'button',
                className: 'mhs-link-button',
                disabled: deleting === workspace.workspaceId,
                onClick: () => { setConfirmDelete(null); setDeleteError(null) },
              }, t('workspaces.cancel')))
            : null,
          workspaceError !== null
            ? h('p', { className: 'mhs-inline-error', role: 'alert' }, workspaceError.message)
            : null,
          expanded
            ? h('div', { className: 'mhs-session-group', role: 'group' },
              group.sessions.map(renderLocalSession),
              group.remoteSessions.map(renderRemoteSession))
            : null)
      }),
      ungrouped.length > 0
        ? h('div', { key: 'ungrouped', className: 'mhs-workspace', role: 'none' },
          h(PseudoGroupRow, { label: t('workspaces.ungrouped'), expanded: ungroupedExpanded, onToggle: toggleUngrouped }),
          ungroupedExpanded
            ? h('div', { className: 'mhs-session-group', role: 'group' }, ungrouped.map(renderLocalSession))
            : null)
        : null,
      unmatchedRemoteGroups.map((group: RemoteGroup) => {
        const containsActiveRemote = group.sessions.some(isActiveRemote)
        const expanded = isRemoteExpanded(group.key, containsActiveRemote)
        return h('div', { key: `remote:${group.key}`, className: 'mhs-workspace', role: 'none' },
          h(RemoteWorkspaceRow, {
            group,
            expanded,
            onToggle: () => { toggleRemote(group.key, containsActiveRemote) },
          }),
          expanded
            ? h('div', { className: 'mhs-session-group', role: 'group' },
              group.sessions.map(renderRemoteSession))
            : null)
      }))

  const notices = hasNotices
    ? h('div', { className: 'mhs-notices', role: 'none' },
      hostErrors.length > 0 ? h('ul', { className: 'mhs-host-errors' }, hostErrors) : null,
      hostWarnings.length > 0 ? h('ul', { className: 'mhs-host-warnings' }, hostWarnings) : null,
      hubData.loadError !== null
        ? h('div', { className: 'mhs-inline-error', role: 'alert' },
          h('span', { className: 'mhs-inline-error-text' }, t('loadError')),
          hubData.loadError !== '' ? h('span', { className: 'mhs-inline-error-detail' }, hubData.loadError) : null,
          h('button', { type: 'button', className: 'mhs-link-button', onClick: refreshHub }, t('retry')))
        : null,
      showNoHosts
        ? h('div', { className: 'mhs-empty' },
          h('p', { className: 'mhs-empty-title' }, t('noHosts.title')),
          h('p', { className: 'mhs-empty-text' }, t('noHosts.body')),
          h('button', { type: 'button', className: 'mhs-link-button', onClick: () => { openHosts() } }, t('openHosts')))
        : null,
      remoteLoading ? h('p', { className: 'mhs-loading', role: 'status' }, t('loading')) : null)
    : null

  return h('section', {
    className: `mhs-root${wide ? ' mhs-wide' : ''}`,
    'aria-label': t('workspaces.title'),
    'data-multi-host-sidebar': '',
  },
  h('style', null, SIDEBAR_CSS),
  h('div', { className: 'mhs-header', 'data-sidebar-workspace-header': '' },
    wide ? h('span', { className: 'mhs-header-label' }, t('workspaces.title')) : null,
    h('div', { className: 'mhs-header-actions' },
      canAddWorkspace
        ? h('button', {
          type: 'button',
          className: 'mhs-icon-button',
          'aria-label': t('workspaces.add'),
          title: t('workspaces.add'),
          disabled: addBusy,
          onClick: openAdd,
        }, h(PlusIcon, { size: wide ? 16 : 18 }))
        : null,
      h('button', {
        type: 'button',
        className: 'mhs-icon-button',
        'aria-label': t('workspaces.refresh'),
        title: t('workspaces.refresh'),
        disabled: hubData.refreshing,
        'aria-busy': hubData.refreshing,
        onClick: refreshHub,
      }, h(RefreshIcon, { size: wide ? 16 : 18 })))),
  addError !== null
    ? h('div', { className: 'mhs-inline-error', role: 'alert' },
      h('span', { className: 'mhs-inline-error-text' }, addError),
      h('button', { type: 'button', className: 'mhs-link-button', onClick: () => { setAddError(null) } }, t('workspaces.cancel')))
    : null,
  canAddWorkspace
    ? renderFactorySlot('directory.browser', {
      open: addOpen,
      busy: addBusy,
      onPicked: (path: string) => { void addWorkspace(path) },
      onCancel: cancelAdd,
      onError: failAdd,
    }, { fallback: null })
    : null,
  wide
    ? h('div', {
      ref: bindScrollerRef,
      className: 'mhs-list-area',
      'data-sidebar-list-area': '',
    },
    h('div', { className: 'mhs-list', role: 'tree', 'aria-label': t('workspaces.title') },
      notices,
      localBody))
    : null)
}

export const inject = ['slots', 'locale', 'layout', 'uiWorkspace', 'workspaces', 'uiSession', 'uiSession:sessionStatus', 'sessions']

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, ja, zh }), 'multi-host-hub: dictionaries')
  const t = ctx.locale.bind(NS)
  const hubStore = createHubStore()
  const uiWorkspace = readService(ctx, 'uiWorkspace')
  const workspaces = readService(ctx, 'workspaces')
  const sessions = readService(ctx, 'sessions')
  const refreshSessions = () => {
    if (sessions === undefined || sessions === null || typeof sessions.refresh !== 'function') return undefined
    try {
      return sessions.refresh()
    } catch {
      return undefined
    }
  }
  const markReadAttempts = new Map<string, string>()
  const markReadInFlight = new Map<string, Promise<void>>()
  const refreshHubQuietly = (): void => {
    if (!hubStore || typeof hubStore.refresh !== 'function') return
    try {
      const pending = hubStore.refresh(true)
      if (pending !== null && pending !== undefined && typeof pending.catch === 'function') pending.catch(() => {})
    } catch {
      // Aggregate refresh is best effort.
    }
  }
  const markRemoteRead = (hostId: string, sessionId: string, refresh = false, attemptKey?: string): void => {
    if (typeof hostId !== 'string' || hostId === '' || typeof sessionId !== 'string' || sessionId === '') return
    const sessionKey = `${hostId}:${sessionId}`
    const existing = markReadInFlight.get(sessionKey)
    if (attemptKey !== undefined && markReadAttempts.get(sessionKey) === attemptKey) {
      if (refresh === true) {
        if (existing !== undefined) void existing.then(refreshHubQuietly)
        else refreshHubQuietly()
      }
      return
    }
    if (existing !== undefined) {
      if (refresh === true) void existing.then(refreshHubQuietly)
      return
    }
    if (attemptKey !== undefined) markReadAttempts.set(sessionKey, attemptKey)
    let task: Promise<void> | null = null
    task = (async () => {
      try {
        const result = await postSessionAction(hostId, sessionId, 'markRead')
        if (result.ok && isObject(result.data) && result.data.ok === true && refresh === true) {
          refreshHubQuietly()
        }
      } catch {
        // Read-state updates are best effort.
      } finally {
        if (task !== null && markReadInFlight.get(sessionKey) === task) markReadInFlight.delete(sessionKey)
      }
    })()
    markReadInFlight.set(sessionKey, task)
  }
  const directoryFlowAvailable = {
    getSnapshot: () => (ctx.slots as any).entries('sidebar.workspaces.directoryFlow').length > 0,
    subscribe: (listener: () => void) => (ctx.slots as any).subscribe('sidebar.workspaces.directoryFlow', listener),
  }
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
    inject: () => ({ closePanel: () => { ctx.layout.selectPanel(null) }, hubStore }),
  }, HubPage))
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: REMOTE_PANEL_ID,
    locale: NS,
    inject: () => ({ closePanel: () => { ctx.layout.selectPanel(null) }, hubStore }),
  }, RemoteSessionPanel))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 5,
    label: () => t('panel'),
    locale: NS,
  }, HubIcon))
  const transportInstalled = (): boolean => typeof globalThis !== 'undefined'
    && (globalThis as { __DSH_MULTI_HOST_TRANSPORT__?: unknown }).__DSH_MULTI_HOST_TRANSPORT__ === true
  if (!transportInstalled()) {
    ctx.slots.inject('sidebar.workspaces', () => ctx.slots.register({
      name: 'sidebar.workspaces',
      priority: -1,
      locale: NS,
      inject: () => ({
        hubStore,
        uiWorkspace,
        workspaces,
        refreshSessions,
        markRemoteRead,
        openHosts: () => {
          try {
            ctx.layout.selectPanel(PANEL_ID as any)
          } catch {
            // The layout service may already be disposed during page teardown.
          }
        },
        openRemoteSession: async (hostId: string, sessionId: string) => {
          const virtualId = virtualSessionId(hostId, sessionId)
          if (virtualId !== '' && transportInstalled() && uiWorkspace && typeof uiWorkspace.openSession === 'function') {
            try {
              const list = sessions !== undefined && sessions !== null
                && sessions.list !== undefined && sessions.list !== null
                && typeof sessions.list.getSnapshot === 'function'
                ? sessions.list.getSnapshot()
                : null
              const alreadyListed = list !== null && (
                (Array.isArray(list.ids) && list.ids.includes(virtualId))
                || (isObject(list.byId) && Object.prototype.hasOwnProperty.call(list.byId, virtualId))
              )
              if (!alreadyListed) {
                const pending = refreshSessions()
                if (pending !== null && pending !== undefined && typeof pending.then === 'function') {
                  try {
                    await pending
                  } catch {
                    // A catalog refresh failure still allows the open attempt.
                  }
                }
              }
              uiWorkspace.openSession(virtualId)
              const snapshot = typeof hubStore.getSnapshot === 'function' ? hubStore.getSnapshot() : null
              const fetchedAt = snapshot !== null && snapshot !== undefined && snapshot.aggregate !== null
                ? snapshot.aggregate.fetchedAt
                : null
              markRemoteRead(hostId, sessionId, true, markReadAttemptKey(hostId, sessionId, fetchedAt))
              return
            } catch {
              // Fall back to the custom session panel.
            }
          }
          hubStore.openRemoteSession(hostId, sessionId)
          try {
            ctx.layout.selectPanel(REMOTE_PANEL_ID as any)
          } catch {
            // The layout service may already be disposed during page teardown.
          }
        },
        hooks: { directoryFlowAvailable },
      }),
    }, WorkspaceSidebar))
  }
  ctx.effect(() => () => {
    try {
      const panel = ctx.layout.panelInfo.getSnapshot()
      if (panel !== null && panel !== undefined && (panel.activePanelId === PANEL_ID || panel.activePanelId === REMOTE_PANEL_ID)) {
        ctx.layout.selectPanel(null)
      }
    } catch {
      // The layout service may already be disposed during page teardown.
    }
    hubStore.closeRemoteSession()
  }, 'multi-host-hub: leave panel')
}
