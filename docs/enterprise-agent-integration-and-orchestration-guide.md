# EAIOS Enterprise Agent Integration and Orchestration Architecture Guide

> **Controlled Pilot & Staging Qualification Notice:** EAIOS operates with `EAIOS_EXTERNAL_DISPATCH=0` (fail-closed) by default. Capabilities marked **Staging-Qualified** have been verified on staging (`eaios_staging`) and are not claims of production GA deployment.

---

## 1. Executive Architecture Summary

EAIOS is a **vendor-neutral Enterprise Agentic AI integration, orchestration, and governance platform**. Enterprises do not replace their existing AI agents, frameworks, models, or hosting environments. Instead, EAIOS acts as the common control plane for:
- **Standardised Integration & Registration:** Connecting heterogeneous agents (LangGraph, LangChain, Semantic Kernel, AutoGen, CrewAI, custom Python/Java, or vendor-hosted services) via OpenAPI/REST contracts.
- **Zero-Trust Workload Identity:** Enforcing RFC 8693 token exchange (`principal_type=workload`), mTLS certificate binding (`cnf.x5t#S256`), short-lived tokens (<= 300s), and PostgreSQL `FORCE ROW LEVEL SECURITY` (`eaios_app_role`).
- **Governed Orchestration & Four-Eyes Oversight:** Coordinating multi-agent workflows where agent outputs are **recommendations**, never autonomous actions (`RECOMMENDATION != ACTION`, `action_executed=false`), and requiring independent human operator approval.

---

## 2. Core Architectural Proposition

EAIOS separates **10 distinct platform concerns** so enterprises can adopt capabilities progressively:

1. **Agent Integration:** Connecting existing agent endpoints via REST/OpenAPI or `EAIOSClient` without rewriting internal agent logic.
2. **Agent Registration & Discovery:** Recording agent metadata, capabilities, and owner in the EAIOS registry.
3. **Agent Authentication & Identity:** Separating human BFF sessions (Keycloak OIDC + PKCE S256) from workload identities (RFC 8693 + mTLS `cnf.x5t#S256`).
4. **Agent Invocation:** Bounded-timeout, correlation-ID-tracked calls with structured request/response contracts.
5. **Multi-Agent Orchestration:** Coordinating sequential and parallel steps across independently owned agents (`WorkflowTemplateRegistry`).
6. **Workflow State Management:** Tracking step execution, `DEGRADED_PARTIAL` states, and `evidence_completeness`.
7. **Policy Enforcement:** Pre-progression policy checks, tenant isolation, and `EAIOS_EXTERNAL_DISPATCH=0` fail-closed guardrails.
8. **Human Approval & Decision Management:** BFF-authenticated Operator Workbench enforcing Four-Eyes separation (`recommender_id != approver_id`).
9. **Audit & Observability:** Immutable `DBExecutionAuditTrailEvent` and `oro_human_decisions` records.
10. **Outcome Reporting:** Consolidated, approved evidence packages for downstream reporting.

---

## 3. Running Example: Enterprise with 10 Existing Agents

An enterprise with 10 independently developed and hosted agents integrates them into EAIOS without migrating their runtimes:

| Agent | Enterprise Responsibility | Illustrative Runtime / Framework | Invocation Contract | Auth & Scope |
|---|---|---|---|---|
| **Agent 1** | Risk intelligence | Custom Python / FastAPI | `POST /v1/risk/consolidate` | Workload JWT + mTLS |
| **Agent 2** | Third-party/vendor monitoring | LangGraph service | `POST /v1/vendor/monitor` | Workload JWT + mTLS |
| **Agent 3** | Regulatory analysis | Semantic Kernel (.NET/Java) | `POST /v1/regulatory/assess` | Workload JWT + mTLS |
| **Agent 4** | Contract analysis | LangChain service | `POST /v1/contracts/obligations` | Workload JWT + mTLS |
| **Agent 5** | Cyber threat analysis | Custom Python / SIEM connector | `POST /v1/cyber/threat-eval` | Workload JWT + mTLS |
| **Agent 6** | Financial risk analysis | Java Spring Boot service | `POST /v1/finance/exposure` | Workload JWT + mTLS |
| **Agent 7** | Incident management | AutoGen / ITSM adapter | `POST /v1/incident/impact` | Workload JWT + mTLS |
| **Agent 8** | Business continuity | CrewAI / BCP service | `POST /v1/bcp/recovery-eval` | Workload JWT + mTLS |
| **Agent 9** | Compliance monitoring | Custom Python / OPA | `POST /v1/compliance/check` | Workload JWT + mTLS |
| **Agent 10** | Reporting and insights | Vendor-hosted BI/LLM service | `POST /v1/reporting/compile` | Workload JWT + mTLS |

*Note: These 10 agents are illustrative enterprise examples, not claimed existing EAIOS deployments. Each agent retains its own owner, model, and hosting; timeouts or unavailable agents degrade gracefully to `DEGRADED_PARTIAL`.*

---

## 4. Integration Architecture & Diagrams

### A. Existing Enterprise Agents Connecting to EAIOS
```mermaid
flowchart LR
    A1["Agent 1..5 (Python / LangGraph / Java)"] -->|"OpenAPI / REST + mTLS"| GW["EAIOS Control Plane"]
    A2["Agent 6..10 (CrewAI / AutoGen / Vendor)"] -->|"OpenAPI / REST + mTLS"| GW
    GW -->|"RFC 8693 + RLS"| DB[("PostgreSQL (FORCE RLS)")]
    OP["Human Operators"] -->|"Keycloak OIDC + PKCE (BFF)"| GW
```

### B. Inbound Authentication & Workload Identity Flow (External Workload -> EAIOS, Implemented)
```mermaid
sequenceDiagram
    participant W as External Workload
    participant WSO2 as WSO2 / Token Exchange
    participant API as EAIOS API (uvicorn_mtls)
    W->>WSO2: RFC 8693 Token Exchange (mTLS cert)
    WSO2-->>W: JWT (principal_type=workload, cnf.x5t#S256, aud=eaios-external-agent, TTL<=300s)
    W->>API: Request + Bearer JWT + mTLS Client Cert
    API->>API: Verify JWKS (cache<=60s) & x5t#S256 thumbprint
    API-->>W: 200 OK (tenant-scoped)
```

### C. Outbound Agent Invocation & Response Flow (EAIOS -> Enterprise Agent, Disabled by `EAIOS_EXTERNAL_DISPATCH=0` / Designed)
```mermaid
sequenceDiagram
    participant E as EAIOS Orchestrator (Designed / Dispatch Disabled)
    participant A as Enterprise Agent
    E->>A: POST /invoke (X-Correlation-ID, bounded timeout — requires dispatch enablement)
    A-->>E: 200 OK (structured evidence JSON)
```

### D. Multi-Agent Orchestration (Illustrative)
```mermaid
flowchart TD
    S["Vendor Disruption Signal"] --> W["EAIOS Workflow (oro.third_party_disruption)"]
    W --> P1["Parallel: Agent 2 (Vendor), Agent 5 (Cyber), Agent 3 (Reg), Agent 4 (Contract), Agent 6 (Finance)"]
    P1 --> C1["Agent 1 (Risk Consolidation)"]
    C1 --> P2["Parallel: Agent 7 (Incident), Agent 8 (BCP), Agent 9 (Compliance)"]
    P2 --> R["Persist Recommendation (PENDING_APPROVAL)"]
```

### E. Human Approval & Four-Eyes Decision Flow (Staging-Qualified)
```mermaid
sequenceDiagram
    participant OpA as Operator A (Recommender)
    participant OpB as Operator B (Approver)
    participant API as EAIOS ORO API
    participant DB as PostgreSQL (eaios_app_role + FORCE RLS)
    OpA->>API: POST /api/v1/eaios/oro/recommendations
    API->>DB: set_config('app.current_tenant_id', tenant, true) + INSERT
    OpA->>API: POST /recommendations/{id}/decision (self-approve)
    API-->>OpA: 403 Forbidden (Four-Eyes violation)
    OpB->>API: POST /recommendations/{id}/decision (APPROVE)
    API->>DB: INSERT oro_human_decisions (action_executed=false)
    API-->>OpB: 201 Created (action_executed=false)
```

### F. Failure, Retry & Recovery Handling
```mermaid
flowchart LR
    Call["Invoke Agent"] -->|"Timeout / 5xx"| Retry["Bounded Retry"]
    Retry -->|"Exhausted"| Deg["Mark Step DEGRADED_PARTIAL"]
    Deg -->|"Update evidence_completeness"| Gov["Proceed to Human Review"]
```

---

## 5. Agent Onboarding Lifecycle (15 Steps)

Enterprises onboard Agents 1–10 progressively without a big-bang migration:
1. Identify agent and owner -> 2. Capture business purpose & risk tier -> 3. Define capabilities & invocation contract -> 4. Define input/output schemas -> 5. Register agent with EAIOS -> 6. Establish workload identity -> 7. Configure mTLS & trust -> 8. Configure tenant association -> 9. Define scopes (`eaios:worker:external-agent:invoke`) -> 10. Validate API connectivity -> 11. Run contract & security tests -> 12. Approve onboarding -> 13. Enable controlled workflow participation -> 14. Monitor latency/errors -> 15. Suspend, revoke, or retire when required.

---

## 6. Identity, Security & Trust Model

- **Workload Identity Contract:** RFC 8693 token exchange, `principal_type=workload`, `(tenant_id, workload_id)` binding, audience `eaios-external-agent`, scope `eaios:worker:external-agent:invoke`, token TTL `<= 300s`, mTLS certificate binding via `cnf.x5t#S256`, JWKS cache `<= 60s`.
- **Human vs. Workload Separation:** Human BFF sessions (Keycloak OIDC + PKCE S256, `Secure`/`HttpOnly`/`SameSite` cookies) cannot substitute for workload tokens, and workloads cannot impersonate human operators.
- **Database Isolation:** Application connects as least-privilege `eaios_app_role` (`rolsuper=false`, `rolbypassrls=false`) with transaction-local `set_config('app.current_tenant_id', :tenant_id, true)` and `FORCE ROW LEVEL SECURITY`.

---

## 7. Orchestration & Governance Model

- **Illustrative Scenario (Third-Party Cyber Disruption):** Signal enters EAIOS -> Agents 2, 5, 3, 4, 6 evaluate vendor, cyber, regulatory, contractual, and financial impact -> Agent 1 consolidates -> Agents 7, 8, 9 assess incident, BCP, and compliance -> EAIOS persists a structured recommendation (`PENDING_APPROVAL`) -> Operator A cannot self-approve (`403`) -> Operator B approves (`201`, `action_executed=false`) -> Agent 10 compiles final reporting from approved evidence.
- **Staging-Qualified ORO Persistence:** Verified in `ORO-PERSISTENCE-10/11/12` with `POST /api/v1/eaios/oro/recommendations` (`201`), `GET /api/v1/eaios/oro/recommendations/{id}` (`200`), `POST .../decision` (`403` self-approval / `201` Operator B), `action_executed=false`, and cross-tenant denial (`404`/`403`).

---

## 8. Developer Integration Quick-Start

### A. Python SDK (`EAIOSClient` — Implemented)
*Prerequisites:* Python 3.11+, `src/pkg/sdk/eaios_client.py`, valid Bearer token.
```python
from src.pkg.sdk.eaios_client import EAIOSClient

client = EAIOSClient(base_url="https://<eaios-host>", token="<bearer-token>", timeout_seconds=10.0)
health = client.health_ready()
```

### B. BFF-Authenticated ORO Recommendation & Decision (Staging-Qualified)
```bash
# Create synthetic recommendation (Operator A, BFF session + CSRF header)
curl -X POST "https://<eaios-host>/api/v1/eaios/oro/recommendations" \
  -H "X-Requested-With: TPRM-Portal" -H "Content-Type: application/json" \
  -d '{"template_id":"oro.third_party_disruption","template_version":"1.0.0","snapshot":{"vendor":"synthetic-01"}}'
```

---

## 9. Capability & Status Matrix

| Capability | Implementation | Environment / Evidence | Operational Availability |
|---|---|---|---|
| Human BFF Auth (Keycloak OIDC + PKCE) | Implemented | Verified in Staging & Production | **Available Today** |
| `EAIOSClient` (`src/pkg/sdk/eaios_client.py`) | Implemented | Verified in `core-platform` | **Available Today** (inbound SDK) |
| Inbound Workload Identity (RFC 8693 + mTLS `cnf.x5t#S256`) | Implemented | Verified in `uvicorn_mtls.py` & WSO2 extension | **Available Today** (inbound) |
| ORO Persistence, `FORCE RLS`, Four-Eyes (`action_executed=false`) | Implemented | **Staging-Qualified** (`ORO-PERSISTENCE-10/11/12`) | **Staging Only** (pending prod promotion) |
| Outbound EAIOS-to-Agent Dispatch | Guardrailed (`EAIOS_EXTERNAL_DISPATCH=0`) | Fail-closed in `oro_template.py` | **Disabled** (requires separate authorisation) |
| 10-Agent Cross-Enterprise Orchestration | Designed / Illustrative | `oro_template.py` pattern | **Illustrative** (not live) |

## 10. What an Enterprise Can Use Today vs What Requires Enablement

1. **Implemented & Verified:** Human BFF authentication (Keycloak OIDC + PKCE), `EAIOSClient` inbound SDK, and inbound workload identity (RFC 8693 + mTLS `cnf.x5t#S256` + JWKS <= 60s).
2. **Qualified Only on Staging:** BFF-authenticated ORO recommendation persistence (`POST /api/v1/eaios/oro/recommendations`), `eaios_app_role` (`NOBYPASSRLS`) + `FORCE ROW LEVEL SECURITY`, Four-Eyes self-approval denial (`403`), independent Operator B decision (`201`, `action_executed=false`), and cross-tenant isolation (`ORO-PERSISTENCE-10/11/12`).
3. **Designed or Illustrative:** The 10-agent cross-enterprise orchestration sequence and outbound EAIOS-to-enterprise-agent mTLS invocation.
4. **Disabled by Runtime Guardrails:** Outbound external dispatch is fail-closed (`EAIOS_EXTERNAL_DISPATCH=0`).
5. **Required for Future Outbound Enablement:** Explicit architectural implementation of outbound agent-invocation adapters, outbound credential/mTLS lifecycle, and separate security/operational authorisation to lift `EAIOS_EXTERNAL_DISPATCH=0`.

---

## 10. Enterprise Adoption Roadmap & Checklists

- **Phased Roadmap:** Phase 1 (Connect 1 agent) -> Phase 2 (Secure: mTLS/RLS) -> Phase 3 (Orchestrate 2–3 agents) -> Phase 4 (Govern: Four-Eyes) -> Phase 5 (Expand: Agents 4–10) -> Phase 6 (Optimise).
- **Onboarding & Security Checklists:** Confirm owner & risk tier, OpenAPI contract, `(tenant_id, workload_id)` binding, `cnf.x5t#S256` mTLS, `eaios_app_role` (`NOBYPASSRLS`), `EAIOS_EXTERNAL_DISPATCH=0`, and Four-Eyes `action_executed=false`.
