--
-- PostgreSQL database dump
--


-- Dumped from database version 17.11 (Debian 17.11-1.pgdg12+2)
-- Dumped by pg_dump version 17.11 (Debian 17.11-1.pgdg12+2)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: extensions; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA IF NOT EXISTS extensions;


--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--

-- *not* creating schema, since initdb creates it


--
-- Name: storage; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA IF NOT EXISTS storage;


--
-- Name: pg_trgm; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;


--
-- Name: vector; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;
CREATE EXTENSION IF NOT EXISTS "pg_cron" WITH SCHEMA "pg_catalog";
CREATE EXTENSION IF NOT EXISTS "pg_net" WITH SCHEMA "public";
CREATE EXTENSION IF NOT EXISTS "pg_stat_statements" WITH SCHEMA "extensions";
CREATE EXTENSION IF NOT EXISTS "pgcrypto" WITH SCHEMA "extensions";
CREATE EXTENSION IF NOT EXISTS "supabase_vault" WITH SCHEMA "vault";
CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA "extensions";


--
-- Name: brain_entity_kind; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.brain_entity_kind AS ENUM (
    'company',
    'person',
    'project',
    'topic',
    'prospect'
);


--
-- Name: brain_fact_kind; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.brain_fact_kind AS ENUM (
    'event',
    'preference',
    'commitment',
    'belief',
    'fact',
    'idea',
    'lesson'
);


--
-- Name: brain_job_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.brain_job_status AS ENUM (
    'pending',
    'running',
    'done',
    'failed'
);


--
-- Name: brain_loop_detector; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.brain_loop_detector AS ENUM (
    'deterministic_thread',
    'llm_extract',
    'manual'
);


--
-- Name: brain_loop_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.brain_loop_status AS ENUM (
    'open',
    'done',
    'dropped',
    'stale'
);


--
-- Name: brain_loop_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.brain_loop_type AS ENUM (
    'commitment_owed_by_me',
    'commitment_owed_to_me',
    'unanswered_inbound',
    'unanswered_outbound',
    'decision_pending'
);


--
-- Name: brain_notability; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.brain_notability AS ENUM (
    'high',
    'medium',
    'low'
);


--
-- Name: brain_request_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.brain_request_status AS ENUM (
    'new',
    'building',
    'delivered',
    'declined'
);


--
-- Name: brain_take_kind; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.brain_take_kind AS ENUM (
    'fact',
    'take',
    'bet',
    'hypothesis'
);


--
-- Name: brain_visibility; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.brain_visibility AS ENUM (
    'private',
    'world'
);


--
-- Name: deliverable_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.deliverable_status AS ENUM (
    'planned',
    'in_progress',
    'review',
    'completed',
    'blocked'
);


--
-- Name: doc_kind; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.doc_kind AS ENUM (
    'post',
    'newsletter'
);


--
-- Name: doc_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.doc_status AS ENUM (
    'draft',
    'final',
    'scheduled',
    'publishing',
    'published',
    'failed'
);


--
-- Name: document_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.document_type AS ENUM (
    'link',
    'file',
    'transcript'
);


--
-- Name: document_visibility; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.document_visibility AS ENUM (
    'client',
    'internal',
    'draft'
);


--
-- Name: engagement_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.engagement_type AS ENUM (
    'retainer',
    'hourly',
    'project'
);


--
-- Name: invoice_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.invoice_status AS ENUM (
    'draft',
    'sent',
    'paid',
    'void'
);


--
-- Name: issue_event_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.issue_event_type AS ENUM (
    'created',
    'status',
    'priority',
    'assignee',
    'linked_pr'
);


--
-- Name: issue_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.issue_status AS ENUM (
    'backlog',
    'todo',
    'in_progress',
    'in_review',
    'blocked',
    'done',
    'canceled'
);


--
-- Name: project_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.project_status AS ENUM (
    'active',
    'paused',
    'completed'
);


--
-- Name: publish_channel; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.publish_channel AS ENUM (
    'email+web',
    'web'
);


--
-- Name: quote_group; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.quote_group AS ENUM (
    'required',
    'optional'
);


--
-- Name: quote_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.quote_status AS ENUM (
    'draft',
    'sent',
    'accepted',
    'rejected'
);


--
-- Name: user_kind; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.user_kind AS ENUM (
    'human',
    'agent'
);


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: agent_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.agent_runs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    session_id text NOT NULL,
    run_id text NOT NULL,
    started_at timestamp with time zone NOT NULL,
    ended_at timestamp with time zone NOT NULL,
    elapsed_ms integer NOT NULL,
    title text NOT NULL,
    workspace text,
    usage jsonb DEFAULT '[]'::jsonb NOT NULL,
    status text DEFAULT 'proposed'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT agent_run_elapsed_check CHECK ((elapsed_ms >= 0)),
    CONSTRAINT agent_run_span_check CHECK ((ended_at >= started_at)),
    CONSTRAINT agent_run_status_check CHECK ((status = ANY (ARRAY['proposed'::text, 'confirmed'::text, 'dismissed'::text])))
);


--
-- Name: api_keys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.api_keys (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    member_id uuid,
    label text DEFAULT 'Default'::text NOT NULL,
    key_hash text NOT NULL,
    key_prefix text NOT NULL,
    last_used_at timestamp without time zone,
    revoked_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: brain_chunks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.brain_chunks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    page_id uuid NOT NULL,
    chunk_index integer NOT NULL,
    chunk_text text NOT NULL,
    token_count integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    embedding public.vector(1536),
    embedded_at timestamp with time zone,
    embedded_text_hash text
);


--
-- Name: brain_facts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.brain_facts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    entity_slug text NOT NULL,
    fact text NOT NULL,
    kind public.brain_fact_kind DEFAULT 'fact'::public.brain_fact_kind NOT NULL,
    visibility public.brain_visibility DEFAULT 'private'::public.brain_visibility NOT NULL,
    notability public.brain_notability DEFAULT 'medium'::public.brain_notability NOT NULL,
    context text,
    surface text,
    valid_from timestamp with time zone DEFAULT now() NOT NULL,
    valid_until timestamp with time zone,
    expired_at timestamp with time zone,
    superseded_by uuid,
    consolidated_at timestamp with time zone,
    consolidated_into uuid,
    source_table text NOT NULL,
    source_id uuid,
    confidence real DEFAULT 1 NOT NULL,
    fact_hash text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    embedding public.vector(1536),
    embedded_at timestamp with time zone,
    genre text,
    topic text
);


--
-- Name: brain_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.brain_jobs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    phase text NOT NULL,
    scope text,
    status public.brain_job_status DEFAULT 'pending'::public.brain_job_status NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: brain_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.brain_links (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    from_page_id uuid NOT NULL,
    to_page_id uuid NOT NULL,
    link_type text DEFAULT ''::text NOT NULL,
    context text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: brain_open_loops; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.brain_open_loops (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    dedup_key text NOT NULL,
    loop_type public.brain_loop_type NOT NULL,
    company_id uuid,
    counterparty_slug text,
    counterparty_email text,
    summary text NOT NULL,
    evidence jsonb DEFAULT '[]'::jsonb NOT NULL,
    thread_id uuid,
    page_slug text,
    due_at timestamp with time zone,
    status public.brain_loop_status DEFAULT 'open'::public.brain_loop_status NOT NULL,
    detector public.brain_loop_detector DEFAULT 'deterministic_thread'::public.brain_loop_detector NOT NULL,
    confidence real DEFAULT 1 NOT NULL,
    opened_at timestamp with time zone DEFAULT now() NOT NULL,
    last_activity_at timestamp with time zone DEFAULT now() NOT NULL,
    closed_at timestamp with time zone,
    closed_by text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: brain_pages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.brain_pages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    slug text NOT NULL,
    type text DEFAULT 'entity'::text NOT NULL,
    entity_kind public.brain_entity_kind,
    company_id uuid,
    title text NOT NULL,
    compiled_truth text DEFAULT ''::text NOT NULL,
    timeline_text text DEFAULT ''::text NOT NULL,
    frontmatter jsonb DEFAULT '{}'::jsonb NOT NULL,
    content_hash text,
    emotional_weight real DEFAULT 0 NOT NULL,
    deleted_at timestamp with time zone,
    last_retrieved_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    contact_id uuid
);


--
-- Name: brain_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.brain_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    answers jsonb DEFAULT '{}'::jsonb NOT NULL,
    company text NOT NULL,
    contact_email text NOT NULL,
    job_title text,
    headcount text,
    status public.brain_request_status DEFAULT 'new'::public.brain_request_status NOT NULL,
    source_doc_id uuid,
    prospect_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: brain_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.brain_state (
    key text NOT NULL,
    value jsonb DEFAULT '{}'::jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: brain_takes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.brain_takes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    page_id uuid NOT NULL,
    row_num integer NOT NULL,
    claim text NOT NULL,
    kind public.brain_take_kind DEFAULT 'take'::public.brain_take_kind NOT NULL,
    holder text DEFAULT 'madcactus'::text NOT NULL,
    weight real DEFAULT 0.5 NOT NULL,
    active boolean DEFAULT true NOT NULL,
    superseded_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: brain_timeline; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.brain_timeline (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    page_id uuid NOT NULL,
    date date NOT NULL,
    source text DEFAULT ''::text NOT NULL,
    summary text NOT NULL,
    detail text DEFAULT ''::text NOT NULL,
    source_table text,
    source_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: campaign_companies; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.campaign_companies (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    campaign_id uuid NOT NULL,
    company_name text NOT NULL,
    contact_email text,
    sequence_step integer DEFAULT 1 NOT NULL,
    next_send_at timestamp with time zone,
    next_email_note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: campaigns; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.campaigns (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    description text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    templates jsonb DEFAULT '[]'::jsonb NOT NULL
);


--
-- Name: change_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.change_events (
    id bigint NOT NULL,
    "table" text NOT NULL,
    op text NOT NULL,
    row_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: change_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.change_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: change_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.change_events_id_seq OWNED BY public.change_events.id;


--
-- Name: client_company_members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.client_company_members (
    member_id uuid NOT NULL,
    company_id uuid NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: client_member_emails; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.client_member_emails (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    member_id uuid NOT NULL,
    email text NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: client_members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.client_members (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    email text NOT NULL,
    password_hash text,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: companies; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.companies (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    aliases text
);


--
-- Name: deliverable_updates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.deliverable_updates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    deliverable_id uuid NOT NULL,
    body text NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: deliverables_number_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.deliverables_number_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: deliverables; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.deliverables (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    title text NOT NULL,
    description text DEFAULT ''::text,
    status public.deliverable_status DEFAULT 'planned'::public.deliverable_status NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    number integer DEFAULT nextval('public.deliverables_number_seq'::regclass)
);


--
-- Name: docs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.docs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    title text DEFAULT 'Untitled'::text NOT NULL,
    markdown text DEFAULT ''::text NOT NULL,
    loro_snapshot text DEFAULT ''::text NOT NULL,
    version integer DEFAULT 0 NOT NULL,
    chat_uuid text,
    share_token text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    status public.doc_status DEFAULT 'final'::public.doc_status NOT NULL,
    kind public.doc_kind,
    scheduled_for timestamp with time zone,
    published_at timestamp with time zone,
    publish_error text,
    first_comment text,
    genre text,
    publish_channel public.publish_channel DEFAULT 'email+web'::public.publish_channel NOT NULL,
    web_markdown text,
    issue_number integer,
    email_appendix text DEFAULT ''::text NOT NULL,
    web_appendix text DEFAULT ''::text NOT NULL,
    resend_broadcast_id text,
    opens integer DEFAULT 0 NOT NULL,
    dispatch_token text
);


--
-- Name: documents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.documents (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid,
    type public.document_type DEFAULT 'link'::public.document_type NOT NULL,
    title text NOT NULL,
    url text,
    file_name text,
    file_size bigint,
    mime_type text,
    description text,
    content text,
    visibility public.document_visibility DEFAULT 'client'::public.document_visibility NOT NULL,
    audio_path text,
    audio_file_name text,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    transcript_json text
);


--
-- Name: email_accounts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.email_accounts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    email text NOT NULL,
    refresh_token text NOT NULL,
    scopes text,
    sync_history_id text,
    last_sync_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: email_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.email_messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    thread_id uuid NOT NULL,
    gmail_id text NOT NULL,
    from_name text,
    from_email text,
    to_emails text,
    body_text text DEFAULT ''::text NOT NULL,
    date timestamp with time zone NOT NULL,
    is_sent boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    body_html text,
    attachments jsonb DEFAULT '[]'::jsonb NOT NULL
);


--
-- Name: email_outbox; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.email_outbox (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    thread_id uuid,
    to_email text NOT NULL,
    subject text NOT NULL,
    body text NOT NULL,
    chat_uuid text,
    status text DEFAULT 'draft'::text NOT NULL,
    gmail_message_id text,
    error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    loro_snapshot text DEFAULT ''::text NOT NULL,
    version integer DEFAULT 0 NOT NULL,
    send_at timestamp with time zone,
    cc_email text,
    bcc_email text,
    campaign_company_id uuid,
    campaign_step integer,
    signature text,
    attachments jsonb DEFAULT '[]'::jsonb NOT NULL,
    signature_text text,
    dispatch_token text
);


--
-- Name: email_threads; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.email_threads (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    gmail_thread_id text NOT NULL,
    subject text DEFAULT '(no subject)'::text NOT NULL,
    snippet text,
    from_name text,
    from_email text,
    unread boolean DEFAULT false NOT NULL,
    archived boolean DEFAULT false NOT NULL,
    last_message_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: entity_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.entity_links (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    from_kind text NOT NULL,
    from_id text NOT NULL,
    to_kind text NOT NULL,
    to_id text NOT NULL,
    link_type text DEFAULT 'mentions'::text NOT NULL,
    context text,
    created_by text DEFAULT 'human'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: fix_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.fix_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    finding_id uuid,
    review_id uuid,
    installation_id bigint NOT NULL,
    repo text NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    sandbox_task_id text,
    pr_url text,
    pr_number integer,
    error text,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    reviewer_finding_id uuid
);


--
-- Name: funnel_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.funnel_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    run_id uuid NOT NULL,
    company_name text NOT NULL,
    city text,
    state text,
    source_url text,
    source_kind text,
    raw_data jsonb,
    prospect_id uuid,
    promoted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: funnel_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.funnel_runs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    funnel_id uuid NOT NULL,
    source text DEFAULT 'paste'::text NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    closed_at timestamp with time zone,
    CONSTRAINT funnel_run_status_check CHECK ((status = ANY (ARRAY['open'::text, 'closed'::text])))
);


--
-- Name: funnel_schedules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.funnel_schedules (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    funnel_id uuid NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    discovery_source text,
    discovery_interval_days integer DEFAULT 7 NOT NULL,
    enrich_per_day integer DEFAULT 50 NOT NULL,
    tech_per_day integer DEFAULT 15 NOT NULL,
    last_discovery_at timestamp with time zone,
    last_enrich_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT funnel_schedule_source_check CHECK (((discovery_source IS NULL) OR (discovery_source = ANY (ARRAY['fmcsa'::text, 'prospeo_ai'::text, 'prospeo_company'::text, 'mep'::text]))))
);


--
-- Name: funnel_stage_results; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.funnel_stage_results (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    item_id uuid NOT NULL,
    stage text NOT NULL,
    verdict text NOT NULL,
    evidence_url text,
    note text,
    method text DEFAULT 'human'::text NOT NULL,
    checked_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT funnel_stage_method_check CHECK ((method = ANY (ARRAY['source'::text, 'api'::text, 'agent'::text, 'human'::text]))),
    CONSTRAINT funnel_stage_verdict_check CHECK ((verdict = ANY (ARRAY['pass'::text, 'fail'::text])))
);


--
-- Name: funnels; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.funnels (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    description text,
    stages jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    archived_at timestamp with time zone
);


--
-- Name: github_installations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.github_installations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    installation_id bigint NOT NULL,
    account_login text DEFAULT ''::text NOT NULL,
    repo_selection text DEFAULT ''::text NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: github_users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.github_users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    github_id bigint NOT NULL,
    login text NOT NULL,
    basalt_user_id uuid NOT NULL,
    linked_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: impersonation_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.impersonation_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    admin_email text NOT NULL,
    member_id uuid,
    company_id uuid,
    started_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: invoices; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.invoices (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    number text NOT NULL,
    amount double precision NOT NULL,
    status public.invoice_status DEFAULT 'draft'::public.invoice_status NOT NULL,
    issue_date timestamp without time zone DEFAULT now() NOT NULL,
    due_date timestamp without time zone,
    payment_url text,
    file_name text,
    file_size bigint,
    storage_path text,
    notes text,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: issue_comments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.issue_comments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    issue_id uuid NOT NULL,
    author text NOT NULL,
    body text NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: issue_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.issue_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    issue_id uuid NOT NULL,
    actor text,
    type public.issue_event_type NOT NULL,
    from_value text,
    to_value text,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: issues; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.issues (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    number integer NOT NULL,
    title text NOT NULL,
    description text DEFAULT ''::text,
    status public.issue_status DEFAULT 'backlog'::public.issue_status NOT NULL,
    priority integer DEFAULT 0 NOT NULL,
    assignee text,
    project_id uuid,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text,
    parent_issue_id uuid
);


--
-- Name: issues_number_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.issues ALTER COLUMN number ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.issues_number_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: projects; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.projects (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    company_id uuid NOT NULL,
    engagement_type public.engagement_type DEFAULT 'hourly'::public.engagement_type NOT NULL,
    hourly_rate double precision DEFAULT 0 NOT NULL,
    fixed_price double precision,
    monthly_cap_hours double precision,
    status public.project_status DEFAULT 'active'::public.project_status NOT NULL,
    notes text,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    start_date date,
    end_date date
);


--
-- Name: time_entries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.time_entries (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    entry_date timestamp without time zone DEFAULT now() NOT NULL,
    hours double precision NOT NULL,
    description text NOT NULL,
    billable boolean DEFAULT true NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    deliverable_id uuid,
    quote_item_id uuid
);


--
-- Name: monthly_hours_by_project; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.monthly_hours_by_project AS
 SELECT projects.id,
    projects.name,
    date_trunc('month'::text, time_entries.entry_date) AS month,
    sum(time_entries.hours) AS hours
   FROM (public.projects
     JOIN public.time_entries ON ((time_entries.project_id = projects.id)))
  GROUP BY projects.id, projects.name, (date_trunc('month'::text, time_entries.entry_date));


--
-- Name: newsletter_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.newsletter_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id text NOT NULL,
    type text NOT NULL,
    recipient text,
    doc_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: outreach_prospects; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.outreach_prospects (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    company text NOT NULL,
    contact_name text,
    email text,
    stage text DEFAULT 'proposed'::text NOT NULL,
    next_action_at timestamp with time zone,
    next_action_note text,
    brain_url text,
    notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    brain_activity_key text,
    campaign_id uuid,
    region text DEFAULT 'unknown'::text NOT NULL,
    revenue_band text DEFAULT 'unknown'::text NOT NULL,
    tech_team text DEFAULT 'unknown'::text NOT NULL,
    ai_interest text DEFAULT 'unknown'::text NOT NULL,
    icp_approved boolean DEFAULT false NOT NULL,
    source_note text,
    invited_at timestamp with time zone,
    contact_id uuid,
    company_id uuid,
    sequence_template_id uuid,
    sequence_step integer,
    phone text,
    linkedin_url text,
    prospeo_person_id text,
    title text,
    email_revealed_at timestamp with time zone,
    phone_revealed_at timestamp with time zone,
    CONSTRAINT outreach_stage_check CHECK ((stage = ANY (ARRAY['candidate'::text, 'proposed'::text, 'sent'::text, 'watching'::text, 'replied'::text, 'meeting'::text, 'won'::text, 'shutdown'::text])))
);


--
-- Name: project_proofs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.project_proofs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    baseline text DEFAULT ''::text NOT NULL,
    result text DEFAULT ''::text NOT NULL,
    period text DEFAULT ''::text NOT NULL,
    evidence text DEFAULT ''::text NOT NULL,
    public_draft text DEFAULT ''::text NOT NULL,
    follow_up_on date,
    requested_at timestamp with time zone,
    feedback text DEFAULT ''::text NOT NULL,
    testimonial text DEFAULT ''::text NOT NULL,
    reviewer_id uuid,
    reviewer_name text DEFAULT ''::text NOT NULL,
    reviewed_draft text,
    responded_at timestamp with time zone,
    publication_scope text DEFAULT 'private'::text NOT NULL,
    approved_draft text,
    approved_company_id uuid,
    approved_company_name text DEFAULT ''::text NOT NULL,
    approved_at timestamp with time zone,
    published_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT proof_publication_scope CHECK ((publication_scope = ANY (ARRAY['private'::text, 'anonymous'::text, 'named'::text])))
);


--
-- Name: project_updates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.project_updates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    title text,
    body text NOT NULL,
    emailed_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: prompts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.prompts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    title text NOT NULL,
    body text NOT NULL,
    slug text NOT NULL,
    opens integer DEFAULT 0 NOT NULL,
    copies integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: prospect_touches; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.prospect_touches (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    prospect_id uuid NOT NULL,
    step integer NOT NULL,
    channel text NOT NULL,
    subject text,
    note text,
    completed_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: pull_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.pull_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    github_id bigint NOT NULL,
    repo text NOT NULL,
    number integer NOT NULL,
    title text NOT NULL,
    state text DEFAULT 'open'::text NOT NULL,
    merged boolean DEFAULT false NOT NULL,
    url text NOT NULL,
    author text NOT NULL,
    head_branch text NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: quote_line_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.quote_line_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    quote_id uuid NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    "group" public.quote_group DEFAULT 'required'::public.quote_group NOT NULL,
    name text NOT NULL,
    detail text,
    hours double precision DEFAULT 0 NOT NULL,
    unit_rate double precision DEFAULT 0 NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: quote_signatures; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.quote_signatures (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    quote_id uuid NOT NULL,
    member_id uuid,
    signer_name text NOT NULL,
    ip_address text,
    user_agent text,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: quote_versions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.quote_versions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    quote_id uuid NOT NULL,
    version integer NOT NULL,
    status public.quote_status NOT NULL,
    items_json jsonb NOT NULL,
    subtotal double precision NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: quotes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.quotes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    company_id uuid NOT NULL,
    project_id uuid,
    body_doc_id uuid NOT NULL,
    title text NOT NULL,
    status public.quote_status DEFAULT 'draft'::public.quote_status NOT NULL,
    valid_days integer DEFAULT 30 NOT NULL,
    quoted_cap_hours double precision,
    notes text,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    start_date date,
    end_date date
);


--
-- Name: reviewer_findings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.reviewer_findings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    installation_id bigint NOT NULL,
    repo text NOT NULL,
    pr_number integer,
    pr_github_id bigint,
    finding_key text NOT NULL,
    title text NOT NULL,
    severity text DEFAULT 'medium'::text NOT NULL,
    cwe text DEFAULT ''::text NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    trace_md text DEFAULT ''::text NOT NULL,
    poc_md text DEFAULT ''::text NOT NULL,
    evidence_md text DEFAULT ''::text NOT NULL,
    suggestion_md text,
    fix_ref text,
    static_only boolean DEFAULT false NOT NULL,
    introduced_by_pr boolean DEFAULT true NOT NULL,
    last_checked_sha text,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: reviewer_installations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.reviewer_installations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    installation_id bigint NOT NULL,
    account_login text DEFAULT ''::text NOT NULL,
    company_id uuid,
    approved boolean DEFAULT false NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    note text,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    steward boolean DEFAULT false NOT NULL,
    approvals_mode text DEFAULT 'off'::text NOT NULL,
    audits boolean DEFAULT false NOT NULL
);


--
-- Name: reviewer_reviews; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.reviewer_reviews (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    installation_id bigint NOT NULL,
    repo text NOT NULL,
    pr_number integer NOT NULL,
    pr_github_id bigint NOT NULL,
    commit_sha text NOT NULL,
    lane text DEFAULT 'fast'::text NOT NULL,
    status text DEFAULT 'posted'::text NOT NULL,
    model text,
    fallback_used boolean DEFAULT false NOT NULL,
    requests integer DEFAULT 0 NOT NULL,
    security_count integer DEFAULT 0 NOT NULL,
    quality_count integer DEFAULT 0 NOT NULL,
    tests_passed integer,
    tests_failed integer,
    error text,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    body text,
    kind text,
    sandbox_task_id text
);


--
-- Name: saved_searches; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.saved_searches (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    filters jsonb DEFAULT '{}'::jsonb NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    interval_days integer DEFAULT 7 NOT NULL,
    max_pages integer DEFAULT 4 NOT NULL,
    next_page integer DEFAULT 1 NOT NULL,
    last_run_at timestamp with time zone,
    claimed_at timestamp with time zone,
    last_result text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: secure_share_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.secure_share_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    share_id uuid NOT NULL,
    kind text NOT NULL,
    label text NOT NULL,
    mime_type text,
    size_bytes integer,
    content_cipher text,
    storage_path text,
    storage_iv text,
    uploader_label text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: secure_shares; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.secure_shares (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    title text NOT NULL,
    token text NOT NULL,
    note text,
    status text DEFAULT 'open'::text NOT NULL,
    wrapped_dek text NOT NULL,
    project_id uuid,
    expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: security_findings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.security_findings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    company_id uuid NOT NULL,
    week_of date NOT NULL,
    tool text NOT NULL,
    severity text DEFAULT 'medium'::text NOT NULL,
    fingerprint text NOT NULL,
    title text NOT NULL,
    detail text DEFAULT ''::text NOT NULL,
    fix_text text DEFAULT ''::text NOT NULL,
    "where" text DEFAULT ''::text NOT NULL,
    status text DEFAULT 'new'::text NOT NULL,
    kev boolean DEFAULT false NOT NULL,
    pr_url text,
    first_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    last_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    resolved_at timestamp with time zone
);


--
-- Name: security_reports; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.security_reports (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    company_id uuid NOT NULL,
    week_of date NOT NULL,
    title text NOT NULL,
    verdict text DEFAULT ''::text NOT NULL,
    summary jsonb DEFAULT '{}'::jsonb NOT NULL,
    html_path text NOT NULL,
    pdf_path text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: sequence_templates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.sequence_templates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    description text,
    steps jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: short_ids; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.short_ids (
    short_id text NOT NULL,
    kind text NOT NULL,
    entity_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: short_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.short_links (
    slug text NOT NULL,
    target text NOT NULL,
    clicks integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    doc_id uuid
);


--
-- Name: slack_channels; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.slack_channels (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    slack_id text NOT NULL,
    name text NOT NULL,
    purpose text DEFAULT ''::text NOT NULL,
    is_archived boolean DEFAULT false NOT NULL,
    last_sync_at timestamp with time zone
);


--
-- Name: slack_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.slack_messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    channel_id uuid NOT NULL,
    ts text NOT NULL,
    thread_ts text,
    user_id text,
    user_name text DEFAULT ''::text NOT NULL,
    text text DEFAULT ''::text NOT NULL,
    is_bot boolean DEFAULT false NOT NULL,
    message_at timestamp with time zone NOT NULL,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: slack_users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.slack_users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    slack_id text NOT NULL,
    name text DEFAULT ''::text NOT NULL,
    real_name text DEFAULT ''::text NOT NULL,
    email text,
    is_bot boolean DEFAULT false NOT NULL,
    deleted boolean DEFAULT false NOT NULL,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: social_accounts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.social_accounts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    provider text NOT NULL,
    member_urn text,
    access_token text NOT NULL,
    refresh_token text,
    expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: tech_assets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.tech_assets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    company_id uuid NOT NULL,
    kind text NOT NULL,
    name text NOT NULL,
    cpe text,
    active_scan boolean DEFAULT false NOT NULL,
    notes text,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: text_versions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.text_versions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    entity text NOT NULL,
    entity_id uuid NOT NULL,
    version integer NOT NULL,
    author text DEFAULT 'human'::text NOT NULL,
    content text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: timer; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.timer (
    id integer NOT NULL,
    project_id uuid NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    started_at timestamp without time zone DEFAULT now() NOT NULL,
    CONSTRAINT timer_singleton CHECK ((id = 1))
);


--
-- Name: tools; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.tools (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    company_id uuid NOT NULL,
    name text NOT NULL,
    monthly_cost double precision DEFAULT 0 NOT NULL,
    cutover_date timestamp without time zone,
    notes text,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    client_visible boolean DEFAULT true NOT NULL
);


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    kind public.user_kind DEFAULT 'human'::public.user_kind NOT NULL,
    active boolean DEFAULT true NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: videos; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.videos (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    title text NOT NULL,
    description text,
    url text NOT NULL,
    storage_path text,
    status text DEFAULT 'unwatched'::text NOT NULL,
    view_count integer DEFAULT 0 NOT NULL,
    first_viewed_at timestamp with time zone,
    last_viewed_at timestamp with time zone,
    watch_seconds integer DEFAULT 0 NOT NULL,
    max_position integer DEFAULT 0 NOT NULL,
    duration_seconds integer,
    completed boolean DEFAULT false NOT NULL,
    prospect_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT video_status_check CHECK ((status = ANY (ARRAY['unwatched'::text, 'watching'::text, 'watched'::text, 'completed'::text])))
);


--
-- Name: voice_lesson_reviews; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.voice_lesson_reviews (
    chat_uuid text NOT NULL,
    reviewed_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: voice_lint_overrides; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.voice_lint_overrides (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    pattern_id uuid NOT NULL,
    outbox_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: voice_patterns; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.voice_patterns (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    rule text NOT NULL,
    pattern text NOT NULL,
    pattern_type text DEFAULT 'literal'::text NOT NULL,
    direction text DEFAULT 'avoid'::text NOT NULL,
    category text DEFAULT 'style'::text NOT NULL,
    before_text text,
    after_text text,
    lesson_text text,
    confidence real DEFAULT 1 NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    override_count integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    surface text,
    genre text
);


--
-- Name: webhook_claims; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE IF NOT EXISTS public.webhook_claims (
    key text NOT NULL,
    claimed_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: buckets; Type: TABLE; Schema: storage; Owner: -
--

CREATE TABLE IF NOT EXISTS storage.buckets (
    id text NOT NULL,
    name text,
    public boolean,
    file_size_limit bigint
);


--
-- Name: change_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.change_events ALTER COLUMN id SET DEFAULT nextval('public.change_events_id_seq'::regclass);


--
-- Name: agent_runs agent_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_runs
    ADD CONSTRAINT agent_runs_pkey PRIMARY KEY (id);


--
-- Name: api_keys api_keys_key_hash_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_keys
    ADD CONSTRAINT api_keys_key_hash_unique UNIQUE (key_hash);


--
-- Name: api_keys api_keys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_keys
    ADD CONSTRAINT api_keys_pkey PRIMARY KEY (id);


--
-- Name: brain_chunks brain_chunks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brain_chunks
    ADD CONSTRAINT brain_chunks_pkey PRIMARY KEY (id);


--
-- Name: brain_facts brain_facts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brain_facts
    ADD CONSTRAINT brain_facts_pkey PRIMARY KEY (id);


--
-- Name: brain_jobs brain_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brain_jobs
    ADD CONSTRAINT brain_jobs_pkey PRIMARY KEY (id);


--
-- Name: brain_links brain_links_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brain_links
    ADD CONSTRAINT brain_links_pkey PRIMARY KEY (id);


--
-- Name: brain_open_loops brain_open_loops_dedup_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brain_open_loops
    ADD CONSTRAINT brain_open_loops_dedup_key_unique UNIQUE (dedup_key);


--
-- Name: brain_open_loops brain_open_loops_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brain_open_loops
    ADD CONSTRAINT brain_open_loops_pkey PRIMARY KEY (id);


--
-- Name: brain_pages brain_pages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brain_pages
    ADD CONSTRAINT brain_pages_pkey PRIMARY KEY (id);


--
-- Name: brain_pages brain_pages_slug_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brain_pages
    ADD CONSTRAINT brain_pages_slug_unique UNIQUE (slug);


--
-- Name: brain_requests brain_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brain_requests
    ADD CONSTRAINT brain_requests_pkey PRIMARY KEY (id);


--
-- Name: brain_state brain_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brain_state
    ADD CONSTRAINT brain_state_pkey PRIMARY KEY (key);


--
-- Name: brain_takes brain_takes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brain_takes
    ADD CONSTRAINT brain_takes_pkey PRIMARY KEY (id);


--
-- Name: brain_timeline brain_timeline_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brain_timeline
    ADD CONSTRAINT brain_timeline_pkey PRIMARY KEY (id);


--
-- Name: campaign_companies campaign_companies_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.campaign_companies
    ADD CONSTRAINT campaign_companies_pkey PRIMARY KEY (id);


--
-- Name: campaigns campaigns_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.campaigns
    ADD CONSTRAINT campaigns_pkey PRIMARY KEY (id);


--
-- Name: change_events change_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.change_events
    ADD CONSTRAINT change_events_pkey PRIMARY KEY (id);


--
-- Name: client_company_members client_company_members_member_id_company_id_pk; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.client_company_members
    ADD CONSTRAINT client_company_members_member_id_company_id_pk PRIMARY KEY (member_id, company_id);


--
-- Name: client_member_emails client_member_emails_email_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.client_member_emails
    ADD CONSTRAINT client_member_emails_email_unique UNIQUE (email);


--
-- Name: client_member_emails client_member_emails_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.client_member_emails
    ADD CONSTRAINT client_member_emails_pkey PRIMARY KEY (id);


--
-- Name: client_members client_members_email_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.client_members
    ADD CONSTRAINT client_members_email_unique UNIQUE (email);


--
-- Name: client_members client_members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.client_members
    ADD CONSTRAINT client_members_pkey PRIMARY KEY (id);


--
-- Name: companies companies_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.companies
    ADD CONSTRAINT companies_pkey PRIMARY KEY (id);


--
-- Name: deliverable_updates deliverable_updates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.deliverable_updates
    ADD CONSTRAINT deliverable_updates_pkey PRIMARY KEY (id);


--
-- Name: deliverables deliverables_number_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.deliverables
    ADD CONSTRAINT deliverables_number_unique UNIQUE (number);


--
-- Name: deliverables deliverables_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.deliverables
    ADD CONSTRAINT deliverables_pkey PRIMARY KEY (id);


--
-- Name: docs docs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.docs
    ADD CONSTRAINT docs_pkey PRIMARY KEY (id);


--
-- Name: docs docs_share_token_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.docs
    ADD CONSTRAINT docs_share_token_unique UNIQUE (share_token);


--
-- Name: documents documents_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_pkey PRIMARY KEY (id);


--
-- Name: email_accounts email_accounts_email_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_accounts
    ADD CONSTRAINT email_accounts_email_unique UNIQUE (email);


--
-- Name: email_accounts email_accounts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_accounts
    ADD CONSTRAINT email_accounts_pkey PRIMARY KEY (id);


--
-- Name: email_messages email_messages_gmail_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_messages
    ADD CONSTRAINT email_messages_gmail_id_unique UNIQUE (gmail_id);


--
-- Name: email_messages email_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_messages
    ADD CONSTRAINT email_messages_pkey PRIMARY KEY (id);


--
-- Name: email_outbox email_outbox_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_outbox
    ADD CONSTRAINT email_outbox_pkey PRIMARY KEY (id);


--
-- Name: email_threads email_threads_gmail_thread_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_threads
    ADD CONSTRAINT email_threads_gmail_thread_id_unique UNIQUE (gmail_thread_id);


--
-- Name: email_threads email_threads_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_threads
    ADD CONSTRAINT email_threads_pkey PRIMARY KEY (id);


--
-- Name: entity_links entity_links_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entity_links
    ADD CONSTRAINT entity_links_pkey PRIMARY KEY (id);


--
-- Name: fix_requests fix_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fix_requests
    ADD CONSTRAINT fix_requests_pkey PRIMARY KEY (id);


--
-- Name: funnel_items funnel_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.funnel_items
    ADD CONSTRAINT funnel_items_pkey PRIMARY KEY (id);


--
-- Name: funnel_runs funnel_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.funnel_runs
    ADD CONSTRAINT funnel_runs_pkey PRIMARY KEY (id);


--
-- Name: funnel_schedules funnel_schedules_funnel_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.funnel_schedules
    ADD CONSTRAINT funnel_schedules_funnel_id_unique UNIQUE (funnel_id);


--
-- Name: funnel_schedules funnel_schedules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.funnel_schedules
    ADD CONSTRAINT funnel_schedules_pkey PRIMARY KEY (id);


--
-- Name: funnel_stage_results funnel_stage_results_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.funnel_stage_results
    ADD CONSTRAINT funnel_stage_results_pkey PRIMARY KEY (id);


--
-- Name: funnels funnels_name_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.funnels
    ADD CONSTRAINT funnels_name_unique UNIQUE (name);


--
-- Name: funnels funnels_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.funnels
    ADD CONSTRAINT funnels_pkey PRIMARY KEY (id);


--
-- Name: github_installations github_installations_installation_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.github_installations
    ADD CONSTRAINT github_installations_installation_id_unique UNIQUE (installation_id);


--
-- Name: github_installations github_installations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.github_installations
    ADD CONSTRAINT github_installations_pkey PRIMARY KEY (id);


--
-- Name: github_users github_users_github_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.github_users
    ADD CONSTRAINT github_users_github_id_unique UNIQUE (github_id);


--
-- Name: github_users github_users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.github_users
    ADD CONSTRAINT github_users_pkey PRIMARY KEY (id);


--
-- Name: impersonation_events impersonation_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.impersonation_events
    ADD CONSTRAINT impersonation_events_pkey PRIMARY KEY (id);


--
-- Name: invoices invoices_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoices_pkey PRIMARY KEY (id);


--
-- Name: issue_comments issue_comments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.issue_comments
    ADD CONSTRAINT issue_comments_pkey PRIMARY KEY (id);


--
-- Name: issue_events issue_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.issue_events
    ADD CONSTRAINT issue_events_pkey PRIMARY KEY (id);


--
-- Name: issues issues_number_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.issues
    ADD CONSTRAINT issues_number_unique UNIQUE (number);


--
-- Name: issues issues_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.issues
    ADD CONSTRAINT issues_pkey PRIMARY KEY (id);


--
-- Name: newsletter_events newsletter_events_event_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.newsletter_events
    ADD CONSTRAINT newsletter_events_event_id_unique UNIQUE (event_id);


--
-- Name: outreach_prospects outreach_prospects_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outreach_prospects
    ADD CONSTRAINT outreach_prospects_pkey PRIMARY KEY (id);


--
-- Name: project_proofs project_proofs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_proofs
    ADD CONSTRAINT project_proofs_pkey PRIMARY KEY (id);


--
-- Name: project_proofs project_proofs_project_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_proofs
    ADD CONSTRAINT project_proofs_project_id_unique UNIQUE (project_id);


--
-- Name: project_updates project_updates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_updates
    ADD CONSTRAINT project_updates_pkey PRIMARY KEY (id);


--
-- Name: projects projects_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_pkey PRIMARY KEY (id);


--
-- Name: prompts prompts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.prompts
    ADD CONSTRAINT prompts_pkey PRIMARY KEY (id);


--
-- Name: prompts prompts_slug_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.prompts
    ADD CONSTRAINT prompts_slug_unique UNIQUE (slug);


--
-- Name: prospect_touches prospect_touches_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.prospect_touches
    ADD CONSTRAINT prospect_touches_pkey PRIMARY KEY (id);


--
-- Name: pull_requests pull_requests_github_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pull_requests
    ADD CONSTRAINT pull_requests_github_id_unique UNIQUE (github_id);


--
-- Name: pull_requests pull_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pull_requests
    ADD CONSTRAINT pull_requests_pkey PRIMARY KEY (id);


--
-- Name: quote_line_items quote_line_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quote_line_items
    ADD CONSTRAINT quote_line_items_pkey PRIMARY KEY (id);


--
-- Name: quote_signatures quote_signatures_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quote_signatures
    ADD CONSTRAINT quote_signatures_pkey PRIMARY KEY (id);


--
-- Name: quote_versions quote_versions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quote_versions
    ADD CONSTRAINT quote_versions_pkey PRIMARY KEY (id);


--
-- Name: quotes quotes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quotes
    ADD CONSTRAINT quotes_pkey PRIMARY KEY (id);


--
-- Name: newsletter_events resend_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.newsletter_events
    ADD CONSTRAINT resend_events_pkey PRIMARY KEY (id);


--
-- Name: reviewer_findings reviewer_findings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reviewer_findings
    ADD CONSTRAINT reviewer_findings_pkey PRIMARY KEY (id);


--
-- Name: reviewer_installations reviewer_installations_installation_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reviewer_installations
    ADD CONSTRAINT reviewer_installations_installation_id_unique UNIQUE (installation_id);


--
-- Name: reviewer_installations reviewer_installations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reviewer_installations
    ADD CONSTRAINT reviewer_installations_pkey PRIMARY KEY (id);


--
-- Name: reviewer_reviews reviewer_reviews_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reviewer_reviews
    ADD CONSTRAINT reviewer_reviews_pkey PRIMARY KEY (id);


--
-- Name: saved_searches saved_searches_name_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.saved_searches
    ADD CONSTRAINT saved_searches_name_unique UNIQUE (name);


--
-- Name: saved_searches saved_searches_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.saved_searches
    ADD CONSTRAINT saved_searches_pkey PRIMARY KEY (id);


--
-- Name: secure_share_items secure_share_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.secure_share_items
    ADD CONSTRAINT secure_share_items_pkey PRIMARY KEY (id);


--
-- Name: secure_shares secure_shares_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.secure_shares
    ADD CONSTRAINT secure_shares_pkey PRIMARY KEY (id);


--
-- Name: secure_shares secure_shares_token_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.secure_shares
    ADD CONSTRAINT secure_shares_token_unique UNIQUE (token);


--
-- Name: security_findings security_findings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.security_findings
    ADD CONSTRAINT security_findings_pkey PRIMARY KEY (id);


--
-- Name: security_reports security_reports_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.security_reports
    ADD CONSTRAINT security_reports_pkey PRIMARY KEY (id);


--
-- Name: sequence_templates sequence_templates_name_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sequence_templates
    ADD CONSTRAINT sequence_templates_name_unique UNIQUE (name);


--
-- Name: sequence_templates sequence_templates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sequence_templates
    ADD CONSTRAINT sequence_templates_pkey PRIMARY KEY (id);


--
-- Name: short_ids short_ids_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.short_ids
    ADD CONSTRAINT short_ids_pkey PRIMARY KEY (short_id);


--
-- Name: short_links short_links_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.short_links
    ADD CONSTRAINT short_links_pkey PRIMARY KEY (slug);


--
-- Name: slack_channels slack_channels_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.slack_channels
    ADD CONSTRAINT slack_channels_pkey PRIMARY KEY (id);


--
-- Name: slack_channels slack_channels_slack_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.slack_channels
    ADD CONSTRAINT slack_channels_slack_id_unique UNIQUE (slack_id);


--
-- Name: slack_messages slack_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.slack_messages
    ADD CONSTRAINT slack_messages_pkey PRIMARY KEY (id);


--
-- Name: slack_users slack_users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.slack_users
    ADD CONSTRAINT slack_users_pkey PRIMARY KEY (id);


--
-- Name: slack_users slack_users_slack_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.slack_users
    ADD CONSTRAINT slack_users_slack_id_unique UNIQUE (slack_id);


--
-- Name: social_accounts social_accounts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.social_accounts
    ADD CONSTRAINT social_accounts_pkey PRIMARY KEY (id);


--
-- Name: social_accounts social_accounts_provider_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.social_accounts
    ADD CONSTRAINT social_accounts_provider_unique UNIQUE (provider);


--
-- Name: tech_assets tech_assets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_assets
    ADD CONSTRAINT tech_assets_pkey PRIMARY KEY (id);


--
-- Name: text_versions text_versions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.text_versions
    ADD CONSTRAINT text_versions_pkey PRIMARY KEY (id);


--
-- Name: time_entries time_entries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.time_entries
    ADD CONSTRAINT time_entries_pkey PRIMARY KEY (id);


--
-- Name: timer timer_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.timer
    ADD CONSTRAINT timer_pkey PRIMARY KEY (id);


--
-- Name: tools tools_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tools
    ADD CONSTRAINT tools_pkey PRIMARY KEY (id);


--
-- Name: users users_name_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_name_unique UNIQUE (name);


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


--
-- Name: videos videos_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.videos
    ADD CONSTRAINT videos_pkey PRIMARY KEY (id);


--
-- Name: voice_lesson_reviews voice_lesson_reviews_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.voice_lesson_reviews
    ADD CONSTRAINT voice_lesson_reviews_pkey PRIMARY KEY (chat_uuid);


--
-- Name: voice_lint_overrides voice_lint_overrides_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.voice_lint_overrides
    ADD CONSTRAINT voice_lint_overrides_pkey PRIMARY KEY (id);


--
-- Name: voice_patterns voice_patterns_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.voice_patterns
    ADD CONSTRAINT voice_patterns_pkey PRIMARY KEY (id);


--
-- Name: webhook_claims webhook_claims_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.webhook_claims
    ADD CONSTRAINT webhook_claims_pkey PRIMARY KEY (key);


--
-- Name: buckets buckets_pkey; Type: CONSTRAINT; Schema: storage; Owner: -
-- Conditional: CI/e2e stubs pre-create storage.buckets with the key so the
-- ON CONFLICT bucket rows below replay; bare environments get it added here.
--
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'buckets_pkey') THEN
    ALTER TABLE ONLY storage.buckets ADD CONSTRAINT buckets_pkey PRIMARY KEY (id);
  END IF;
END $$;


--
-- Name: brain_facts_entity_hash_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX IF NOT EXISTS brain_facts_entity_hash_uq ON public.brain_facts USING btree (entity_slug, fact_hash);


--
-- Name: brain_jobs_one_running_cycle; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX IF NOT EXISTS brain_jobs_one_running_cycle ON public.brain_jobs USING btree (phase) WHERE ((phase = 'cycle'::text) AND (status = 'running'::public.brain_job_status));


--
-- Name: brain_links_from_to_type_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX IF NOT EXISTS brain_links_from_to_type_uq ON public.brain_links USING btree (from_page_id, to_page_id, link_type);


--
-- Name: brain_takes_page_row_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX IF NOT EXISTS brain_takes_page_row_uq ON public.brain_takes USING btree (page_id, row_num);


--
-- Name: campaign_company_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX IF NOT EXISTS campaign_company_uq ON public.campaign_companies USING btree (campaign_id, company_name);


--
-- Name: docs_issue_number_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX IF NOT EXISTS docs_issue_number_key ON public.docs USING btree (issue_number) WHERE (issue_number IS NOT NULL);


--
-- Name: entity_links_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX IF NOT EXISTS entity_links_uq ON public.entity_links USING btree (from_kind, from_id, to_kind, to_id, link_type);


--
-- Name: funnel_items_run_company_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX IF NOT EXISTS funnel_items_run_company_uq ON public.funnel_items USING btree (run_id, company_name);


--
-- Name: funnel_stage_results_item_stage_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX IF NOT EXISTS funnel_stage_results_item_stage_uq ON public.funnel_stage_results USING btree (item_id, stage);


--
-- Name: idx_agent_runs_ended; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_agent_runs_ended ON public.agent_runs USING btree (ended_at);


--
-- Name: idx_api_keys_hash; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_api_keys_hash ON public.api_keys USING btree (key_hash);


--
-- Name: idx_api_keys_member; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_api_keys_member ON public.api_keys USING btree (member_id);


--
-- Name: idx_brain_chunks_embedding; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_brain_chunks_embedding ON public.brain_chunks USING hnsw (embedding public.vector_cosine_ops) WHERE (embedding IS NOT NULL);


--
-- Name: idx_brain_chunks_fts; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_brain_chunks_fts ON public.brain_chunks USING gin (to_tsvector('english'::regconfig, chunk_text));


--
-- Name: idx_brain_chunks_page; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_brain_chunks_page ON public.brain_chunks USING btree (page_id);


--
-- Name: idx_brain_facts_embedding; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_brain_facts_embedding ON public.brain_facts USING hnsw (embedding public.vector_cosine_ops) WHERE (embedding IS NOT NULL);


--
-- Name: idx_brain_facts_entity; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_brain_facts_entity ON public.brain_facts USING btree (entity_slug);


--
-- Name: idx_brain_facts_entity_live; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_brain_facts_entity_live ON public.brain_facts USING btree (entity_slug) WHERE (expired_at IS NULL);


--
-- Name: idx_brain_jobs_phase_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_brain_jobs_phase_status ON public.brain_jobs USING btree (phase, status);


--
-- Name: idx_brain_pages_company; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_brain_pages_company ON public.brain_pages USING btree (company_id);


--
-- Name: idx_brain_pages_contact; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_brain_pages_contact ON public.brain_pages USING btree (contact_id);


--
-- Name: idx_brain_pages_fts; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_brain_pages_fts ON public.brain_pages USING gin (to_tsvector('english'::regconfig, ((title || ' '::text) || compiled_truth)));


--
-- Name: idx_brain_pages_trgm; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_brain_pages_trgm ON public.brain_pages USING gin (title public.gin_trgm_ops);


--
-- Name: idx_brain_pages_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_brain_pages_type ON public.brain_pages USING btree (type);


--
-- Name: idx_brain_requests_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_brain_requests_status ON public.brain_requests USING btree (status, created_at);


--
-- Name: idx_brain_timeline_page; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_brain_timeline_page ON public.brain_timeline USING btree (page_id, date);


--
-- Name: idx_change_events_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_change_events_created ON public.change_events USING btree (created_at);


--
-- Name: idx_deliverable_updates_deliverable; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_deliverable_updates_deliverable ON public.deliverable_updates USING btree (deliverable_id);


--
-- Name: idx_deliverables_project; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_deliverables_project ON public.deliverables USING btree (project_id);


--
-- Name: idx_docs_scheduled; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_docs_scheduled ON public.docs USING btree (scheduled_for);


--
-- Name: idx_documents_project; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_documents_project ON public.documents USING btree (project_id);


--
-- Name: idx_email_messages_thread; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_email_messages_thread ON public.email_messages USING btree (thread_id);


--
-- Name: idx_email_outbox_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_email_outbox_status ON public.email_outbox USING btree (status);


--
-- Name: idx_email_threads_inbox; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_email_threads_inbox ON public.email_threads USING btree (account_id, archived, last_message_at);


--
-- Name: idx_entity_links_from; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_entity_links_from ON public.entity_links USING btree (from_kind, from_id);


--
-- Name: idx_entity_links_to; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_entity_links_to ON public.entity_links USING btree (to_kind, to_id);


--
-- Name: idx_fix_requests_finding; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_fix_requests_finding ON public.fix_requests USING btree (finding_id);


--
-- Name: idx_fix_requests_review; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_fix_requests_review ON public.fix_requests USING btree (review_id);


--
-- Name: idx_fix_requests_reviewer_finding; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_fix_requests_reviewer_finding ON public.fix_requests USING btree (reviewer_finding_id);


--
-- Name: idx_github_users_basalt; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_github_users_basalt ON public.github_users USING btree (basalt_user_id);


--
-- Name: idx_invoices_project; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_invoices_project ON public.invoices USING btree (project_id);


--
-- Name: idx_issue_comments_issue; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_issue_comments_issue ON public.issue_comments USING btree (issue_id);


--
-- Name: idx_issue_events_issue; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_issue_events_issue ON public.issue_events USING btree (issue_id);


--
-- Name: idx_issues_parent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_issues_parent ON public.issues USING btree (parent_issue_id);


--
-- Name: idx_issues_project; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_issues_project ON public.issues USING btree (project_id);


--
-- Name: idx_issues_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_issues_status ON public.issues USING btree (status);


--
-- Name: idx_member_emails_member; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_member_emails_member ON public.client_member_emails USING btree (member_id);


--
-- Name: idx_project_updates_project; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_project_updates_project ON public.project_updates USING btree (project_id);


--
-- Name: idx_projects_company; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_projects_company ON public.projects USING btree (company_id);


--
-- Name: idx_prospects_company; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_prospects_company ON public.outreach_prospects USING btree (company_id);


--
-- Name: idx_prospects_contact; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_prospects_contact ON public.outreach_prospects USING btree (contact_id);


--
-- Name: idx_prospects_linkedin; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_prospects_linkedin ON public.outreach_prospects USING btree (linkedin_url);


--
-- Name: idx_prospects_prospeo_person; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_prospects_prospeo_person ON public.outreach_prospects USING btree (prospeo_person_id);


--
-- Name: idx_pull_requests_repo_number; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_pull_requests_repo_number ON public.pull_requests USING btree (repo, number);


--
-- Name: idx_quote_items_quote; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_quote_items_quote ON public.quote_line_items USING btree (quote_id);


--
-- Name: idx_quotes_body_doc; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_quotes_body_doc ON public.quotes USING btree (body_doc_id);


--
-- Name: idx_quotes_company; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_quotes_company ON public.quotes USING btree (company_id);


--
-- Name: idx_quotes_project; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_quotes_project ON public.quotes USING btree (project_id);


--
-- Name: idx_reviewer_findings_installation; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_reviewer_findings_installation ON public.reviewer_findings USING btree (installation_id, status);


--
-- Name: idx_reviewer_findings_repo_pr; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_reviewer_findings_repo_pr ON public.reviewer_findings USING btree (repo, pr_number);


--
-- Name: idx_reviewer_reviews_installation; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_reviewer_reviews_installation ON public.reviewer_reviews USING btree (installation_id, created_at);


--
-- Name: idx_reviewer_reviews_repo_number; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_reviewer_reviews_repo_number ON public.reviewer_reviews USING btree (repo, pr_number);


--
-- Name: idx_reviewer_reviews_sandbox_task; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_reviewer_reviews_sandbox_task ON public.reviewer_reviews USING btree (sandbox_task_id);


--
-- Name: idx_secure_share_items_share; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_secure_share_items_share ON public.secure_share_items USING btree (share_id);


--
-- Name: idx_secure_shares_project; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_secure_shares_project ON public.secure_shares USING btree (project_id);


--
-- Name: idx_security_findings_company; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_security_findings_company ON public.security_findings USING btree (company_id, status);


--
-- Name: idx_slack_messages_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_slack_messages_date ON public.slack_messages USING btree (message_at);


--
-- Name: idx_tech_assets_company; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_tech_assets_company ON public.tech_assets USING btree (company_id, kind);


--
-- Name: idx_time_entries_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_time_entries_date ON public.time_entries USING btree (entry_date);


--
-- Name: idx_time_entries_project; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_time_entries_project ON public.time_entries USING btree (project_id);


--
-- Name: idx_time_entries_quote_item; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_time_entries_quote_item ON public.time_entries USING btree (quote_item_id);


--
-- Name: idx_tools_company; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_tools_company ON public.tools USING btree (company_id);


--
-- Name: idx_touches_prospect; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_touches_prospect ON public.prospect_touches USING btree (prospect_id, completed_at);


--
-- Name: idx_videos_prospect; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX IF NOT EXISTS idx_videos_prospect ON public.videos USING btree (prospect_id);


--
-- Name: quote_signatures_quote_member_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX IF NOT EXISTS quote_signatures_quote_member_key ON public.quote_signatures USING btree (quote_id, member_id);


--
-- Name: quote_versions_quote_version_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX IF NOT EXISTS quote_versions_quote_version_key ON public.quote_versions USING btree (quote_id, version);


--
-- Name: reviewer_findings_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX IF NOT EXISTS reviewer_findings_uq ON public.reviewer_findings USING btree (repo, finding_key);


--
-- Name: reviewer_reviews_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX IF NOT EXISTS reviewer_reviews_uq ON public.reviewer_reviews USING btree (pr_github_id, commit_sha, lane);


--
-- Name: short_ids_kind_entity_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX IF NOT EXISTS short_ids_kind_entity_uq ON public.short_ids USING btree (kind, entity_id);


--
-- Name: slack_messages_channel_ts_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX IF NOT EXISTS slack_messages_channel_ts_uq ON public.slack_messages USING btree (channel_id, ts);


--
-- Name: text_versions_entity_ver_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX IF NOT EXISTS text_versions_entity_ver_idx ON public.text_versions USING btree (entity, entity_id, version);


--
-- Name: uq_agent_runs_session_run; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_runs_session_run ON public.agent_runs USING btree (session_id, run_id);


--
-- Name: uq_security_findings_company_fp; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX IF NOT EXISTS uq_security_findings_company_fp ON public.security_findings USING btree (company_id, fingerprint);


--
-- Name: uq_security_reports_company_week; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX IF NOT EXISTS uq_security_reports_company_week ON public.security_reports USING btree (company_id, week_of);


--
-- Name: voice_patterns_rule_pattern_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX IF NOT EXISTS voice_patterns_rule_pattern_uq ON public.voice_patterns USING btree (rule, pattern);


--
-- Name: api_keys api_keys_member_id_client_members_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_keys
    ADD CONSTRAINT api_keys_member_id_client_members_id_fk FOREIGN KEY (member_id) REFERENCES public.client_members(id) ON DELETE CASCADE;


--
-- Name: brain_chunks brain_chunks_page_id_brain_pages_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brain_chunks
    ADD CONSTRAINT brain_chunks_page_id_brain_pages_id_fk FOREIGN KEY (page_id) REFERENCES public.brain_pages(id) ON DELETE CASCADE;


--
-- Name: brain_links brain_links_from_page_id_brain_pages_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brain_links
    ADD CONSTRAINT brain_links_from_page_id_brain_pages_id_fk FOREIGN KEY (from_page_id) REFERENCES public.brain_pages(id) ON DELETE CASCADE;


--
-- Name: brain_links brain_links_to_page_id_brain_pages_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brain_links
    ADD CONSTRAINT brain_links_to_page_id_brain_pages_id_fk FOREIGN KEY (to_page_id) REFERENCES public.brain_pages(id) ON DELETE CASCADE;


--
-- Name: brain_open_loops brain_open_loops_company_id_companies_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brain_open_loops
    ADD CONSTRAINT brain_open_loops_company_id_companies_id_fk FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE SET NULL;


--
-- Name: brain_open_loops brain_open_loops_thread_id_email_threads_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brain_open_loops
    ADD CONSTRAINT brain_open_loops_thread_id_email_threads_id_fk FOREIGN KEY (thread_id) REFERENCES public.email_threads(id) ON DELETE SET NULL;


--
-- Name: brain_pages brain_pages_company_id_companies_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brain_pages
    ADD CONSTRAINT brain_pages_company_id_companies_id_fk FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE SET NULL;


--
-- Name: brain_pages brain_pages_contact_id_client_members_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brain_pages
    ADD CONSTRAINT brain_pages_contact_id_client_members_id_fk FOREIGN KEY (contact_id) REFERENCES public.client_members(id) ON DELETE SET NULL;


--
-- Name: brain_requests brain_requests_prospect_id_outreach_prospects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brain_requests
    ADD CONSTRAINT brain_requests_prospect_id_outreach_prospects_id_fk FOREIGN KEY (prospect_id) REFERENCES public.outreach_prospects(id) ON DELETE SET NULL;


--
-- Name: brain_requests brain_requests_source_doc_id_docs_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brain_requests
    ADD CONSTRAINT brain_requests_source_doc_id_docs_id_fk FOREIGN KEY (source_doc_id) REFERENCES public.docs(id) ON DELETE SET NULL;


--
-- Name: brain_takes brain_takes_page_id_brain_pages_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brain_takes
    ADD CONSTRAINT brain_takes_page_id_brain_pages_id_fk FOREIGN KEY (page_id) REFERENCES public.brain_pages(id) ON DELETE CASCADE;


--
-- Name: brain_timeline brain_timeline_page_id_brain_pages_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brain_timeline
    ADD CONSTRAINT brain_timeline_page_id_brain_pages_id_fk FOREIGN KEY (page_id) REFERENCES public.brain_pages(id) ON DELETE CASCADE;


--
-- Name: campaign_companies campaign_companies_campaign_id_campaigns_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.campaign_companies
    ADD CONSTRAINT campaign_companies_campaign_id_campaigns_id_fk FOREIGN KEY (campaign_id) REFERENCES public.campaigns(id) ON DELETE CASCADE;


--
-- Name: client_company_members client_company_members_company_id_companies_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.client_company_members
    ADD CONSTRAINT client_company_members_company_id_companies_id_fk FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;


--
-- Name: client_company_members client_company_members_member_id_client_members_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.client_company_members
    ADD CONSTRAINT client_company_members_member_id_client_members_id_fk FOREIGN KEY (member_id) REFERENCES public.client_members(id) ON DELETE CASCADE;


--
-- Name: client_member_emails client_member_emails_member_id_client_members_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.client_member_emails
    ADD CONSTRAINT client_member_emails_member_id_client_members_id_fk FOREIGN KEY (member_id) REFERENCES public.client_members(id) ON DELETE CASCADE;


--
-- Name: deliverable_updates deliverable_updates_deliverable_id_deliverables_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.deliverable_updates
    ADD CONSTRAINT deliverable_updates_deliverable_id_deliverables_id_fk FOREIGN KEY (deliverable_id) REFERENCES public.deliverables(id) ON DELETE CASCADE;


--
-- Name: deliverables deliverables_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.deliverables
    ADD CONSTRAINT deliverables_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: documents documents_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: email_messages email_messages_thread_id_email_threads_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_messages
    ADD CONSTRAINT email_messages_thread_id_email_threads_id_fk FOREIGN KEY (thread_id) REFERENCES public.email_threads(id) ON DELETE CASCADE;


--
-- Name: email_outbox email_outbox_campaign_company_id_campaign_companies_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_outbox
    ADD CONSTRAINT email_outbox_campaign_company_id_campaign_companies_id_fk FOREIGN KEY (campaign_company_id) REFERENCES public.campaign_companies(id) ON DELETE SET NULL;


--
-- Name: email_threads email_threads_account_id_email_accounts_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_threads
    ADD CONSTRAINT email_threads_account_id_email_accounts_id_fk FOREIGN KEY (account_id) REFERENCES public.email_accounts(id) ON DELETE CASCADE;


--
-- Name: fix_requests fix_requests_finding_id_security_findings_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fix_requests
    ADD CONSTRAINT fix_requests_finding_id_security_findings_id_fk FOREIGN KEY (finding_id) REFERENCES public.security_findings(id) ON DELETE CASCADE;


--
-- Name: fix_requests fix_requests_review_id_reviewer_reviews_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fix_requests
    ADD CONSTRAINT fix_requests_review_id_reviewer_reviews_id_fk FOREIGN KEY (review_id) REFERENCES public.reviewer_reviews(id) ON DELETE SET NULL;


--
-- Name: fix_requests fix_requests_reviewer_finding_id_reviewer_findings_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fix_requests
    ADD CONSTRAINT fix_requests_reviewer_finding_id_reviewer_findings_id_fk FOREIGN KEY (reviewer_finding_id) REFERENCES public.reviewer_findings(id) ON DELETE SET NULL;


--
-- Name: funnel_items funnel_items_prospect_id_outreach_prospects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.funnel_items
    ADD CONSTRAINT funnel_items_prospect_id_outreach_prospects_id_fk FOREIGN KEY (prospect_id) REFERENCES public.outreach_prospects(id) ON DELETE SET NULL;


--
-- Name: funnel_items funnel_items_run_id_funnel_runs_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.funnel_items
    ADD CONSTRAINT funnel_items_run_id_funnel_runs_id_fk FOREIGN KEY (run_id) REFERENCES public.funnel_runs(id) ON DELETE CASCADE;


--
-- Name: funnel_runs funnel_runs_funnel_id_funnels_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.funnel_runs
    ADD CONSTRAINT funnel_runs_funnel_id_funnels_id_fk FOREIGN KEY (funnel_id) REFERENCES public.funnels(id) ON DELETE CASCADE;


--
-- Name: funnel_schedules funnel_schedules_funnel_id_funnels_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.funnel_schedules
    ADD CONSTRAINT funnel_schedules_funnel_id_funnels_id_fk FOREIGN KEY (funnel_id) REFERENCES public.funnels(id) ON DELETE CASCADE;


--
-- Name: funnel_stage_results funnel_stage_results_item_id_funnel_items_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.funnel_stage_results
    ADD CONSTRAINT funnel_stage_results_item_id_funnel_items_id_fk FOREIGN KEY (item_id) REFERENCES public.funnel_items(id) ON DELETE CASCADE;


--
-- Name: impersonation_events impersonation_events_company_id_companies_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.impersonation_events
    ADD CONSTRAINT impersonation_events_company_id_companies_id_fk FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE SET NULL;


--
-- Name: impersonation_events impersonation_events_member_id_client_members_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.impersonation_events
    ADD CONSTRAINT impersonation_events_member_id_client_members_id_fk FOREIGN KEY (member_id) REFERENCES public.client_members(id) ON DELETE SET NULL;


--
-- Name: invoices invoices_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoices_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: issue_comments issue_comments_issue_id_issues_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.issue_comments
    ADD CONSTRAINT issue_comments_issue_id_issues_id_fk FOREIGN KEY (issue_id) REFERENCES public.issues(id) ON DELETE CASCADE;


--
-- Name: issue_events issue_events_issue_id_issues_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.issue_events
    ADD CONSTRAINT issue_events_issue_id_issues_id_fk FOREIGN KEY (issue_id) REFERENCES public.issues(id) ON DELETE CASCADE;


--
-- Name: issues issues_parent_issue_id_issues_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.issues
    ADD CONSTRAINT issues_parent_issue_id_issues_id_fk FOREIGN KEY (parent_issue_id) REFERENCES public.issues(id) ON DELETE SET NULL;


--
-- Name: issues issues_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.issues
    ADD CONSTRAINT issues_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE SET NULL;


--
-- Name: newsletter_events newsletter_events_doc_id_docs_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.newsletter_events
    ADD CONSTRAINT newsletter_events_doc_id_docs_id_fk FOREIGN KEY (doc_id) REFERENCES public.docs(id) ON DELETE SET NULL;


--
-- Name: outreach_prospects outreach_prospects_campaign_id_campaigns_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outreach_prospects
    ADD CONSTRAINT outreach_prospects_campaign_id_campaigns_id_fk FOREIGN KEY (campaign_id) REFERENCES public.campaigns(id) ON DELETE SET NULL;


--
-- Name: outreach_prospects outreach_prospects_company_id_companies_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outreach_prospects
    ADD CONSTRAINT outreach_prospects_company_id_companies_id_fk FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE SET NULL;


--
-- Name: outreach_prospects outreach_prospects_contact_id_client_members_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outreach_prospects
    ADD CONSTRAINT outreach_prospects_contact_id_client_members_id_fk FOREIGN KEY (contact_id) REFERENCES public.client_members(id) ON DELETE SET NULL;


--
-- Name: outreach_prospects outreach_prospects_sequence_template_id_sequence_templates_id_f; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outreach_prospects
    ADD CONSTRAINT outreach_prospects_sequence_template_id_sequence_templates_id_f FOREIGN KEY (sequence_template_id) REFERENCES public.sequence_templates(id) ON DELETE SET NULL;


--
-- Name: project_proofs project_proofs_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_proofs
    ADD CONSTRAINT project_proofs_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: project_proofs project_proofs_reviewer_id_client_members_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_proofs
    ADD CONSTRAINT project_proofs_reviewer_id_client_members_id_fk FOREIGN KEY (reviewer_id) REFERENCES public.client_members(id) ON DELETE SET NULL;


--
-- Name: project_updates project_updates_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_updates
    ADD CONSTRAINT project_updates_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: projects projects_company_id_companies_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_company_id_companies_id_fk FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;


--
-- Name: prospect_touches prospect_touches_prospect_id_outreach_prospects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.prospect_touches
    ADD CONSTRAINT prospect_touches_prospect_id_outreach_prospects_id_fk FOREIGN KEY (prospect_id) REFERENCES public.outreach_prospects(id) ON DELETE CASCADE;


--
-- Name: quote_line_items quote_line_items_quote_id_quotes_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quote_line_items
    ADD CONSTRAINT quote_line_items_quote_id_quotes_id_fk FOREIGN KEY (quote_id) REFERENCES public.quotes(id) ON DELETE CASCADE;


--
-- Name: quote_signatures quote_signatures_member_id_client_members_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quote_signatures
    ADD CONSTRAINT quote_signatures_member_id_client_members_id_fk FOREIGN KEY (member_id) REFERENCES public.client_members(id) ON DELETE CASCADE;


--
-- Name: quote_signatures quote_signatures_quote_id_quotes_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quote_signatures
    ADD CONSTRAINT quote_signatures_quote_id_quotes_id_fk FOREIGN KEY (quote_id) REFERENCES public.quotes(id) ON DELETE CASCADE;


--
-- Name: quote_versions quote_versions_quote_id_quotes_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quote_versions
    ADD CONSTRAINT quote_versions_quote_id_quotes_id_fk FOREIGN KEY (quote_id) REFERENCES public.quotes(id) ON DELETE CASCADE;


--
-- Name: quotes quotes_body_doc_id_docs_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quotes
    ADD CONSTRAINT quotes_body_doc_id_docs_id_fk FOREIGN KEY (body_doc_id) REFERENCES public.docs(id) ON DELETE CASCADE;


--
-- Name: quotes quotes_company_id_companies_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quotes
    ADD CONSTRAINT quotes_company_id_companies_id_fk FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;


--
-- Name: quotes quotes_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quotes
    ADD CONSTRAINT quotes_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: reviewer_installations reviewer_installations_company_id_companies_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reviewer_installations
    ADD CONSTRAINT reviewer_installations_company_id_companies_id_fk FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE SET NULL;


--
-- Name: secure_share_items secure_share_items_share_id_secure_shares_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.secure_share_items
    ADD CONSTRAINT secure_share_items_share_id_secure_shares_id_fk FOREIGN KEY (share_id) REFERENCES public.secure_shares(id) ON DELETE CASCADE;


--
-- Name: secure_shares secure_shares_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.secure_shares
    ADD CONSTRAINT secure_shares_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE SET NULL;


--
-- Name: security_findings security_findings_company_id_companies_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.security_findings
    ADD CONSTRAINT security_findings_company_id_companies_id_fk FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;


--
-- Name: security_reports security_reports_company_id_companies_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.security_reports
    ADD CONSTRAINT security_reports_company_id_companies_id_fk FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;


--
-- Name: short_links short_links_doc_id_docs_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.short_links
    ADD CONSTRAINT short_links_doc_id_docs_id_fk FOREIGN KEY (doc_id) REFERENCES public.docs(id) ON DELETE SET NULL;


--
-- Name: slack_messages slack_messages_channel_id_slack_channels_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.slack_messages
    ADD CONSTRAINT slack_messages_channel_id_slack_channels_id_fk FOREIGN KEY (channel_id) REFERENCES public.slack_channels(id) ON DELETE CASCADE;


--
-- Name: tech_assets tech_assets_company_id_companies_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_assets
    ADD CONSTRAINT tech_assets_company_id_companies_id_fk FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;


--
-- Name: time_entries time_entries_deliverable_id_deliverables_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.time_entries
    ADD CONSTRAINT time_entries_deliverable_id_deliverables_id_fk FOREIGN KEY (deliverable_id) REFERENCES public.deliverables(id) ON DELETE SET NULL;


--
-- Name: time_entries time_entries_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.time_entries
    ADD CONSTRAINT time_entries_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: time_entries time_entries_quote_item_id_quote_line_items_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.time_entries
    ADD CONSTRAINT time_entries_quote_item_id_quote_line_items_id_fk FOREIGN KEY (quote_item_id) REFERENCES public.quote_line_items(id) ON DELETE SET NULL;


--
-- Name: timer timer_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.timer
    ADD CONSTRAINT timer_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: tools tools_company_id_companies_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tools
    ADD CONSTRAINT tools_company_id_companies_id_fk FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;


--
-- Name: videos videos_prospect_id_outreach_prospects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.videos
    ADD CONSTRAINT videos_prospect_id_outreach_prospects_id_fk FOREIGN KEY (prospect_id) REFERENCES public.outreach_prospects(id) ON DELETE SET NULL;


--
-- Name: voice_lint_overrides voice_lint_overrides_pattern_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.voice_lint_overrides
    ADD CONSTRAINT voice_lint_overrides_pattern_id_fkey FOREIGN KEY (pattern_id) REFERENCES public.voice_patterns(id) ON DELETE CASCADE;


--
-- Name: issue_comments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.issue_comments ENABLE ROW LEVEL SECURITY;

--
-- Name: issues; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.issues ENABLE ROW LEVEL SECURITY;

--
-- Name: project_proofs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.project_proofs ENABLE ROW LEVEL SECURITY;

--
-- PostgreSQL database dump complete
--




-- Users seed (from 20261130161233): the assignee picker assumes these
-- identities exist; pg_dump --schema-only dropped the rows.
INSERT INTO public.users ("name", "kind") VALUES ('collin', 'human'), ('agent:pi', 'agent') ON CONFLICT ("name") DO NOTHING;

-- ── Platform bits the schema-only dump cannot carry ──

-- Tighten the public schema (from the September baseline, line 1305): the
-- dump ran with --no-privileges, which silently dropped it.
REVOKE USAGE ON SCHEMA "public" FROM PUBLIC;
-- Cron schedules + storage.buckets rows are DATA, not schema: pg_dump
-- --schema-only drops them. Recovered verbatim from the squashed history
-- (chronological order; each block keeps its original replay guard).

-- Squashed storage setup (from old 0002/0003): portal-docs bucket + size limit.
-- Guarded so this replays on any environment; storage schema only exists on Supabase.
insert into storage.buckets (id, name, public)
values ('_portal-docs', '_portal-docs', false)
on conflict (id) do nothing;
update storage.buckets set file_size_limit = 157286400 -- 150 MiB
 where id = '_portal-docs';


do $outer$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron')
     and exists (select 1 from pg_extension where extname = 'pg_net')
  then
    -- Brain cycle: daily 06:00 ET (10:00 UTC).
    perform cron.schedule(
      'brain-cycle',
      '0 10 * * *',
      $job$
      select net.http_post(
        url := 'https://madcactus.org/api/brain/cycle',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'brain-cron-secret')
        ),
        body := jsonb_build_object('trigger', 'supabase-cron')
      );
      $job$
    );

    -- Scheduler tick: every minute, but only POSTs when the DB says work is due.
    -- The dashboard is stateless (auto_stop_machines = stop, min_machines_running
    -- = 0) — this gate means it only spins up around actual publish/send times.
    perform cron.schedule(
      'scheduler-tick',
      '* * * * *',
      $cron$
      do $gate$
      begin
        if
          -- due docs (LinkedIn/newsletter) or scheduled emails
          exists (select 1 from docs where status = 'scheduled' and scheduled_for <= now())
          or exists (select 1 from email_outbox where status = 'draft' and send_at <= now())
          -- crashed dispatches needing stale-reclaim
          or exists (select 1 from docs where status = 'publishing' and updated_at <= now() - interval '5 minutes')
          or exists (select 1 from email_outbox where status = 'sending' and updated_at <= now() - interval '5 minutes')
        then
          perform net.http_post(
            url := 'https://madcactus.org/api/scheduler/tick',
            headers := jsonb_build_object(
              'Content-Type', 'application/json',
              'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'brain-cron-secret')
            ),
            body := jsonb_build_object('trigger', 'supabase-cron'),
            timeout_milliseconds := 30000
          );
        end if;
      end;
      $gate$;
      $cron$
    );
  end if;
end
$outer$;

-- storage.buckets; appended here (baseline precedent) so replay provisions it.
insert into storage.buckets (id, name, public)
values ('secure-shares', 'secure-shares', false)
on conflict (id) do nothing;
update storage.buckets set file_size_limit = 10485760 -- 10 MiB, matches MAX_FILE_BYTES
 where id = 'secure-shares';


-- clients via signed URLs. Drizzle doesn't model storage.buckets; appended
-- here (baseline precedent) so replay provisions it.
insert into storage.buckets (id, name, public)
values ('security-reports', 'security-reports', false)
on conflict (id) do nothing;
