# Buildnest Solutions

Encrypted, multi-user AI construction takeoff, WebGL 3D BIM model studio, BOQ cost estimation, and procurement ERP built with **HTML, CSS, JavaScript**, a **Node.js 24** API server, and a **SQL database** (`node:sqlite` WAL mode out of the box + PostgreSQL enterprise schema).

## Quick Start

```powershell
cd "c:\vicky project"
node server.js
```

Open `http://127.0.0.1:3000` in your browser.

### Demo Multi-User Accounts (Password: `Buildnest@2026`)
| Name | Email | Role | Access |
|---|---|---|---|
| Aarav Sharma | `admin@buildnest.io` | `ADMIN` | Full access + user role management |
| Maya Patel | `estimator@buildnest.io` | `ESTIMATOR` | Projects, 2D/3D takeoff, BOQ, RFQs |
| Vikram Nair | `engineer@buildnest.io` | `ENGINEER` | 3D validation, PE approval, deletions |
| Dana Mills | `procurement@buildnest.io` | `PROCUREMENT` | RFQs, vendors, PO stage advancement |

You can also create new accounts via the **Create Account** tab.

## Core Capabilities Implemented
1. **Multi-User Security & Encryption**
   - Salted `scrypt` password hashing (`N=16384, r=8, p=1`) with timing-safe verification.
   - Real **AES-256-GCM** field encryption for confidential client names, contacts, project scope notes, and procurement commercial terms.
   - Real **AES-256-GCM** binary file encryption + **SHA-256** integrity checksums for uploaded drawing sheets (`data/encrypted_drawings/*.bnes`).
   - SQL-backed sessions (`HttpOnly`, `SameSite=Strict`), HMAC-SHA256 `X-CSRF-Token` validation, strict CSP headers, rate limiting on auth endpoints, RBAC enforcement, tenant isolation, and immutable audit logs.
   - Live multi-user synchronization via Server-Sent Events (`/api/events`).
2. **SQL Database**
   - Runs zero-config using Node 24's built-in ACID `node:sqlite` (`data/buildnest.db`, WAL mode, foreign keys ON).
   - 100% parameterized prepared statements.
   - Matching enterprise **PostgreSQL schema with Row-Level Security (RLS)** provided in `db/postgres-schema.sql`.
3. **Interactive WebGL 3D Model Studio**
   - Zero-dependency custom WebGL renderer (`public/js/engine3d.js`) with Phong + hemisphere lighting, ground blueprint grid, wireframe edges, smooth orbit/pan/zoom, **Exploded Floor View**, **X-Ray MEP mode**, **Floor Isolation**, and **Discipline Toggles** (Structural Framing, Exterior Envelope, Interior Walls, Doors & Windows, Plumbing, Electrical, HVAC, Architectural Finishes).
   - Click any 3D element to inspect its linked drawing sheet and edit dimensions/rates/validation status — saving immediately updates SQL, 2D Takeoff, and BOQ across all logged-in users.
4. **2D Takeoff Workspace**
   - Sheet browser (`A-101`, `A-102`, `S-101`, `M-101`, `E-101` + encrypted upload), AI detection overlay, manual Wall LF / Door Count tools, and natural-language takeoff command bar.
5. **Deterministic Calculation Engine, BOQ & Procurement**
   - Interactive Flooring Takeoff Calculator (matching PDF pages 6–7).
   - Configurable Construction Assemblies breakdown (stud walls, slabs, tile flooring).
   - Low / Average / High cost scenario BOQ with CSV/Excel export and printable PDF report.
   - Complete 10-step Procurement & Vendor Management workflow.

## Deployment Options

### Option 1: Render (Recommended — One-Click)
1. Push this folder to a GitHub repository.
2. On Render, choose **New → Blueprint** and select the repo.
3. Render automatically reads [render.yaml](render.yaml), mounts a persistent `/app/data` disk for the SQLite database & encrypted drawings, auto-generates strong `BUILDNEST_ENCRYPTION_KEY` & `BUILDNEST_SESSION_SECRET`, enables HTTPS cookies, and configures health checks on `/api/health`.

### Option 2: Docker (Any Cloud / VPS)
```bash
docker build -t buildnest-solutions .
docker run -d \
  -p 3000:3000 \
  -v buildnest_data:/app/data \
  -e BUILDNEST_ENCRYPTION_KEY="$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")" \
  -e BUILDNEST_SESSION_SECRET="$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")" \
  -e COOKIE_SECURE=true \
  --name buildnest buildnest-solutions
```

### Option 3: Railway / Fly.io / Node VPS
1. Copy `.env.example` to `.env` and set strong random values for `BUILDNEST_ENCRYPTION_KEY` and `BUILDNEST_SESSION_SECRET`.
2. Start with `node server.js` (uses `Procfile` on PaaS hosts; binds `0.0.0.0:$PORT` automatically in production).
3. Terminate TLS (HTTPS) via your platform/reverse proxy and set `COOKIE_SECURE=true`.
4. For multi-node horizontal scaling, apply `db/postgres-schema.sql` to PostgreSQL/Supabase/Azure SQL and swap the query adapter in `db/database.js`.

## Verification
```powershell
npm run check
npm test
```
