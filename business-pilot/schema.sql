-- Run in a NEW database dedicated to exactly one business. Never use the personal MCP database.
CREATE TABLE IF NOT EXISTS public.wa_mcp_state (
 id text PRIMARY KEY, payload bytea NOT NULL
);
CREATE TABLE IF NOT EXISTS public.wa_mcp_messages (
 id text PRIMARY KEY, ts bigint NOT NULL, payload bytea NOT NULL
);
CREATE INDEX IF NOT EXISTS wa_mcp_messages_ts ON public.wa_mcp_messages(ts DESC,id DESC);
CREATE TABLE IF NOT EXISTS public.wa_business_inbox (
 id text PRIMARY KEY, ts bigint NOT NULL,
 status text NOT NULL CHECK (status IN ('pending','handled','handoff','attempted','submitted','uncertain')),
 payload bytea NOT NULL
);
CREATE INDEX IF NOT EXISTS wa_business_inbox_status_ts ON public.wa_business_inbox(status,ts,id);

CREATE TABLE IF NOT EXISTS public.wa_business_instance (
 id integer PRIMARY KEY CHECK(id=1), origin text NOT NULL
);
