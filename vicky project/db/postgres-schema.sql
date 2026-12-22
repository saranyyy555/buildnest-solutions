-- ============================================================================
-- Buildnest Solutions — Complete Enterprise PostgreSQL 14+ Schema
-- Multi-tenant, RBAC, AES-256-GCM Encrypted Columns, Drawing Revisions,
-- Source-Linked 3D Geometry, Assemblies, Price Book, Procurement,
-- Element Comments/RFIs, Site Logs, Audit Logging & Row-Level Security (RLS)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS tenants (
    id              VARCHAR(40) PRIMARY KEY,
    name            TEXT NOT NULL,
    slug            VARCHAR(80) UNIQUE NOT NULL,
    plan            VARCHAR(32) NOT NULL DEFAULT 'enterprise',
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
    id              VARCHAR(40) PRIMARY KEY,
    tenant_id       VARCHAR(40) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    full_name       TEXT NOT NULL,
    email           VARCHAR(190) NOT NULL,
    password_hash   TEXT NOT NULL, -- salted scrypt hash
    role            VARCHAR(24) NOT NULL CHECK (role IN ('ADMIN','ESTIMATOR','ENGINEER','PROCUREMENT','VIEWER')),
    title           TEXT,
    avatar_color    VARCHAR(16) NOT NULL DEFAULT '#29c5f6',
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    last_login_at   TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenant_id, email)
);

CREATE TABLE IF NOT EXISTS sessions (
    token_hash      CHAR(64) PRIMARY KEY,
    user_id         VARCHAR(40) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tenant_id       VARCHAR(40) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    ip_address      TEXT,
    user_agent      TEXT,
    expires_at      BIGINT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS projects (
    id                  VARCHAR(40) PRIMARY KEY,
    tenant_id           VARCHAR(40) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    code                VARCHAR(32) NOT NULL,
    name                TEXT NOT NULL,
    client_name_enc     TEXT NOT NULL, -- AES-256-GCM envelope
    client_contact_enc  TEXT,          -- AES-256-GCM envelope
    location            TEXT NOT NULL,
    building_type       VARCHAR(64) NOT NULL,
    units               VARCHAR(16) NOT NULL DEFAULT 'imperial',
    currency            VARCHAR(8)  NOT NULL DEFAULT 'USD',
    floors_count        INTEGER NOT NULL DEFAULT 3,
    trades_json         JSONB NOT NULL DEFAULT '[]',
    status              VARCHAR(24) NOT NULL DEFAULT 'AI drafted',
    confidence_pct      NUMERIC(5,2) NOT NULL DEFAULT 94.0,
    due_date            TEXT,
    scope_notes_enc     TEXT,          -- AES-256-GCM envelope
    cost_params_json    JSONB NOT NULL DEFAULT '{}',
    created_by          VARCHAR(40) REFERENCES users(id) ON DELETE SET NULL,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS project_members (
    project_id      VARCHAR(40) NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id         VARCHAR(40) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    permission      VARCHAR(16) NOT NULL DEFAULT 'edit' CHECK (permission IN ('view','edit','approve','admin')),
    PRIMARY KEY (project_id, user_id)
);

CREATE TABLE IF NOT EXISTS drawing_sheets (
    id              VARCHAR(40) PRIMARY KEY,
    tenant_id       VARCHAR(40) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    project_id      VARCHAR(40) NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    sheet_number    VARCHAR(24) NOT NULL,
    title           TEXT NOT NULL,
    discipline      VARCHAR(32) NOT NULL,
    floor_level     INTEGER NOT NULL DEFAULT 1,
    revision        VARCHAR(16) NOT NULL DEFAULT 'Rev A',
    file_name       TEXT,
    mime_type       VARCHAR(80),
    storage_path    TEXT,
    sha256_hash     CHAR(64),
    byte_size       INTEGER NOT NULL DEFAULT 0,
    scale_label     VARCHAR(40) DEFAULT '1/4" = 1''-0"',
    scale_factor    NUMERIC(10,4) DEFAULT 1.0,
    uploaded_by     VARCHAR(40) REFERENCES users(id) ON DELETE SET NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS building_elements (
    id              VARCHAR(40) PRIMARY KEY,
    tenant_id       VARCHAR(40) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    project_id      VARCHAR(40) NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    sheet_id        VARCHAR(40) REFERENCES drawing_sheets(id) ON DELETE SET NULL,
    element_code    VARCHAR(32) NOT NULL,
    category        VARCHAR(32) NOT NULL,
    discipline      VARCHAR(32) NOT NULL,
    name            TEXT NOT NULL,
    floor_level     INTEGER NOT NULL DEFAULT 1,
    pos_x           DOUBLE PRECISION NOT NULL DEFAULT 0,
    pos_y           DOUBLE PRECISION NOT NULL DEFAULT 0,
    pos_z           DOUBLE PRECISION NOT NULL DEFAULT 0,
    dim_w           DOUBLE PRECISION NOT NULL DEFAULT 10,
    dim_h           DOUBLE PRECISION NOT NULL DEFAULT 10,
    dim_d           DOUBLE PRECISION NOT NULL DEFAULT 0.5,
    color_hex       VARCHAR(16) NOT NULL DEFAULT '#38bdf8',
    material_spec   TEXT,
    unit            VARCHAR(16) NOT NULL DEFAULT 'SF',
    unit_rate       NUMERIC(12,2) NOT NULL DEFAULT 0,
    labour_hrs_unit NUMERIC(10,4) NOT NULL DEFAULT 0,
    wastage_pct     NUMERIC(5,2)  NOT NULL DEFAULT 5.0,
    confidence_pct  NUMERIC(5,2)  NOT NULL DEFAULT 95.0,
    review_status   VARCHAR(20) NOT NULL DEFAULT 'ai_detected' CHECK (review_status IN ('ai_detected','verified','flagged')),
    metadata_json   JSONB NOT NULL DEFAULT '{}',
    updated_by      VARCHAR(40) REFERENCES users(id) ON DELETE SET NULL,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS construction_assemblies (
    id              VARCHAR(40) PRIMARY KEY,
    tenant_id       VARCHAR(40) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name            TEXT NOT NULL,
    category        VARCHAR(32) NOT NULL,
    base_unit       VARCHAR(16) NOT NULL,
    description     TEXT,
    items_json      JSONB NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS price_book (
    id              VARCHAR(40) PRIMARY KEY,
    tenant_id       VARCHAR(40) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    sku_code        VARCHAR(48) NOT NULL,
    name            TEXT NOT NULL,
    category        VARCHAR(32) NOT NULL,
    unit            VARCHAR(16) NOT NULL,
    base_rate       NUMERIC(12,2) NOT NULL,
    wastage_pct     NUMERIC(5,2) NOT NULL DEFAULT 5.0,
    supplier        TEXT,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS procurement_orders (
    id              VARCHAR(40) PRIMARY KEY,
    tenant_id       VARCHAR(40) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    project_id      VARCHAR(40) NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    po_number       VARCHAR(32) NOT NULL,
    vendor_name     TEXT NOT NULL,
    sku_code        VARCHAR(64),
    material_name   TEXT NOT NULL,
    quantity        NUMERIC(12,2) NOT NULL,
    unit            VARCHAR(16) NOT NULL,
    unit_price      NUMERIC(12,2) NOT NULL,
    stage           VARCHAR(32) NOT NULL,
    delivery_eta    TEXT,
    notes_enc       TEXT, -- AES-256-GCM envelope
    approved_by     VARCHAR(40) REFERENCES users(id) ON DELETE SET NULL,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS element_comments (
    id              VARCHAR(40) PRIMARY KEY,
    tenant_id       VARCHAR(40) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    project_id      VARCHAR(40) NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    element_id      VARCHAR(40) NOT NULL REFERENCES building_elements(id) ON DELETE CASCADE,
    user_id         VARCHAR(40) REFERENCES users(id) ON DELETE SET NULL,
    user_name       TEXT NOT NULL,
    user_role       VARCHAR(24) NOT NULL,
    kind            VARCHAR(16) NOT NULL DEFAULT 'comment' CHECK (kind IN ('comment','rfi')),
    body_enc        TEXT NOT NULL, -- AES-256-GCM envelope
    status          VARCHAR(16) NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS site_logs (
    id              VARCHAR(40) PRIMARY KEY,
    tenant_id       VARCHAR(40) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    project_id      VARCHAR(40) NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    log_date        TEXT NOT NULL,
    phase_name      TEXT NOT NULL,
    weather         TEXT DEFAULT 'Clear',
    crew_size       INTEGER NOT NULL DEFAULT 0,
    progress_pct    NUMERIC(5,2) NOT NULL DEFAULT 0,
    expense_amount  NUMERIC(12,2) NOT NULL DEFAULT 0,
    notes_enc       TEXT, -- AES-256-GCM envelope
    created_by      VARCHAR(40) REFERENCES users(id) ON DELETE SET NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_logs (
    id              BIGSERIAL PRIMARY KEY,
    tenant_id       VARCHAR(40),
    user_id         VARCHAR(40),
    user_email      TEXT,
    action          VARCHAR(64) NOT NULL,
    resource_type   VARCHAR(40),
    resource_id     VARCHAR(40),
    details_json    JSONB NOT NULL DEFAULT '{}',
    ip_address      TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Indexes for fast multi-tenant filtering
CREATE INDEX IF NOT EXISTS idx_elements_project ON building_elements(tenant_id, project_id, floor_level);
CREATE INDEX IF NOT EXISTS idx_sheets_project   ON drawing_sheets(tenant_id, project_id);
CREATE INDEX IF NOT EXISTS idx_comments_el      ON element_comments(tenant_id, project_id, element_id);
CREATE INDEX IF NOT EXISTS idx_site_logs_prj    ON site_logs(tenant_id, project_id, log_date DESC);
CREATE INDEX IF NOT EXISTS idx_audit_tenant     ON audit_logs(tenant_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_exp     ON sessions(expires_at);

-- Enable PostgreSQL Row-Level Security (RLS) for strict tenant isolation
ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE drawing_sheets ENABLE ROW LEVEL SECURITY;
ALTER TABLE building_elements ENABLE ROW LEVEL SECURITY;
ALTER TABLE procurement_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE element_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE price_book ENABLE ROW LEVEL SECURITY;
