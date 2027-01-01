// src/protocol/routes.ts
const API_ROOT = "/api/multi-host-hub";
const ROUTE_PATHS = {
	hosts: "/hosts",
	aggregate: "/aggregate",
	oauthCallback: "/oauth/callback",
	session: "/session",
	sessionFollow: "/session/follow",
	workspace: "/workspace",
	transportSessions: "/transport/sessions",
	transportRpc: "/transport/rpc",
	transportStream: "/transport/stream",
	transportStreamItem: "/transport/stream/item",
	transportStreamEnd: "/transport/stream/end",
	transportUpload: "/transport/upload"
};
const HOSTS_PATH = `${API_ROOT}${ROUTE_PATHS.hosts}`;
const AGGREGATE_PATH = `${API_ROOT}${ROUTE_PATHS.aggregate}`;
const OAUTH_CALLBACK_PATH = `${API_ROOT}${ROUTE_PATHS.oauthCallback}`;
const SESSION_PATH = `${API_ROOT}${ROUTE_PATHS.session}`;
const SESSION_FOLLOW_PATH = `${API_ROOT}${ROUTE_PATHS.sessionFollow}`;
const WORKSPACE_PATH = `${API_ROOT}${ROUTE_PATHS.workspace}`;
const TRANSPORT_SESSIONS_PATH = `${API_ROOT}${ROUTE_PATHS.transportSessions}`;
const TRANSPORT_RPC_PATH = `${API_ROOT}${ROUTE_PATHS.transportRpc}`;
const TRANSPORT_STREAM_PATH = `${API_ROOT}${ROUTE_PATHS.transportStream}`;
const TRANSPORT_STREAM_ITEM_PATH = `${API_ROOT}${ROUTE_PATHS.transportStreamItem}`;
const TRANSPORT_STREAM_END_PATH = `${API_ROOT}${ROUTE_PATHS.transportStreamEnd}`;
const TRANSPORT_UPLOAD_PATH = `${API_ROOT}${ROUTE_PATHS.transportUpload}`;
const TRANSPORT_MARKER = "__DSH_MULTI_HOST_TRANSPORT__";
const PROJECT_MERGE_MARKER = "__DSH_MULTI_HOST_PROJECT_MERGE__";

export { AGGREGATE_PATH, API_ROOT, HOSTS_PATH, OAUTH_CALLBACK_PATH, PROJECT_MERGE_MARKER, ROUTE_PATHS, SESSION_FOLLOW_PATH, SESSION_PATH, TRANSPORT_MARKER, TRANSPORT_RPC_PATH, TRANSPORT_SESSIONS_PATH, TRANSPORT_STREAM_END_PATH, TRANSPORT_STREAM_ITEM_PATH, TRANSPORT_STREAM_PATH, TRANSPORT_UPLOAD_PATH, WORKSPACE_PATH };