/**
 * EAIOS Operator Workbench — Phase 1: Four-Eyes Approval Queue
 *
 * Integrates with the production-qualified ORO API contract (core-platform b59e919):
 *   GET  /api/v1/auth/me
 *   POST /api/v1/auth/logout
 *   GET  /api/v1/eaios/oro/recommendations?limit=N            (1..100)
 *   GET  /api/v1/eaios/oro/recommendations/{id}
 *   GET  /api/v1/eaios/oro/recommendations/{id}/decisions
 *   POST /api/v1/eaios/oro/recommendations/{id}/decision      body: {"decision": "APPROVE" | "REJECT"}
 *
 * Security notes:
 *   - Human identity comes exclusively from the Keycloak BFF session cookie (credentials: "include").
 *   - No access/refresh tokens are read, stored or forwarded by this module (no localStorage/sessionStorage).
 *   - All state-changing requests carry "X-Requested-With: TPRM-Portal" (BFF CSRF contract).
 *   - The UI Four-Eyes check is supplementary; the backend remains authoritative (HTTP 403 on self-approval).
 *   - All untrusted values are HTML-escaped before rendering; payloads are rendered as text only.
 */

const RECOMMENDATION_STATUSES = ["PENDING_APPROVAL", "APPROVED", "REJECTED"];
const STATUS_LABELS = { PENDING_APPROVAL: "Pending approval", APPROVED: "Approved", REJECTED: "Rejected" };
const STATUS_BADGE = { PENDING_APPROVAL: "badge-warning", APPROVED: "badge-success", REJECTED: "badge-danger" };
const QUEUE_LIMIT = 100;
const STALE_AFTER_MS = 120000;
const PROD_ORIGIN = "https://cyphervantageai.duckdns.org";
const STAGING_ORIGIN = "https://cyphervantageai-staging.duckdns.org";

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function notProvided(label = "Not provided") {
  return `<span class="ow-muted ow-italic">${esc(label)}</span>`;
}

function fmtTime(iso) {
  if (!iso) return notProvided();
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return esc(iso);
  return `<time datetime="${esc(iso)}" title="${esc(iso)}">${esc(d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }))}</time>`;
}

function shortId(id) {
  const s = String(id || "");
  return s.length > 13 ? `${s.slice(0, 8)}…${s.slice(-4)}` : s;
}

function parseSnapshot(raw) {
  if (raw === null || raw === undefined || raw === "") return { state: "missing" };
  if (typeof raw === "object") return { state: "ok", value: raw };
  try {
    return { state: "ok", value: JSON.parse(raw) };
  } catch (_e) {
    return { state: "unparsed", value: String(raw) };
  }
}

const ALLOWED_API_ORIGINS = new Set([PROD_ORIGIN, STAGING_ORIGIN, ""]);

function resolveBaseUrl(options = {}) {
  const explicit = options.apiBase ?? (typeof window !== "undefined" ? window.__EAIOS_API_BASE__ : undefined);
  if (explicit !== undefined) {
    if (!ALLOWED_API_ORIGINS.has(explicit)) {
      throw new Error(`Unsupported API origin: ${String(explicit)}`);
    }
    return explicit;
  }
  if (typeof window === "undefined") return PROD_ORIGIN;
  const host = window.location.hostname;
  if (host === "localhost" || host === "127.0.0.1") return "http://localhost:8000";
  if (host === "cyphervantageai.duckdns.org" || host === "cyphervantageai-staging.duckdns.org") return ""; // same-origin BFF
  return PROD_ORIGIN;
}

const OW_STYLES = `
.ow-shell{font-family:var(--font-body,inherit);background:transparent;color:var(--text-primary);max-width:1440px;margin:0 auto}
.ow-header{display:flex;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:16px}
.ow-title{font-family:var(--font-headings,inherit);font-size:1.35rem;font-weight:800;margin:0}
.ow-subtitle{color:var(--text-secondary);font-size:.85rem;margin:4px 0 0;line-height:1.45}
.ow-identity{display:flex;align-items:center;gap:10px;flex-wrap:wrap;background:var(--bg-card);border:1px solid var(--border-subtle,var(--border-color));border-radius:var(--border-radius-sm,8px);padding:8px 12px;font-size:.8rem}
.ow-guardrails{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px;margin-bottom:16px}
.ow-guard{background:var(--bg-card);border:1px solid var(--border-subtle,var(--border-color));border-radius:var(--border-radius-sm,8px);padding:10px 12px;font-size:.78rem;color:var(--text-secondary);line-height:1.45}
.ow-guard strong{color:var(--text-primary)}
.ow-guard code,.ow-code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.78rem;color:var(--text-primary);background:rgba(148,163,184,.12);padding:1px 5px;border-radius:4px;word-break:break-all}
.ow-tag{display:inline-block;font-size:.62rem;font-weight:800;letter-spacing:.06em;text-transform:uppercase;padding:2px 6px;border-radius:4px;margin-right:6px;vertical-align:middle}
.ow-tag-policy{background:rgba(148,163,184,.16);color:var(--text-secondary)}
.ow-tag-live{background:rgba(16,185,129,.16);color:var(--color-success,#10b981)}
.ow-grid{display:grid;grid-template-columns:minmax(300px,380px) minmax(0,1fr);gap:16px;align-items:start}
.ow-panel{background:var(--bg-card);border:1px solid var(--border-subtle,var(--border-color));border-radius:var(--border-radius-md,14px);padding:14px;min-width:0}
.ow-panel-title{font-size:.72rem;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--text-secondary);margin:0 0 10px}
.ow-tabs{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px}
.ow-tab{flex:1 1 auto;min-height:38px;background:var(--bg-card);border:1px solid rgba(255,255,255,.12);color:var(--text-secondary);border-radius:6px;padding:8px 14px;font-size:.78rem;font-weight:700;cursor:pointer;transition:all .2s ease;display:inline-flex;align-items:center;justify-content:center;gap:6px;touch-action:manipulation}
.ow-tab:hover{background:var(--bg-secondary);color:var(--text-primary);border-color:rgba(56,189,248,.4)}
.ow-tab[aria-selected="true"]{background:#2563eb;color:#ffffff;border-color:#60a5fa;box-shadow:0 0 12px rgba(37,99,235,.5)}
.ow-tab .ow-count{display:inline-block;min-width:20px;margin-left:4px;padding:0 6px;border-radius:999px;background:rgba(148,163,184,.18);font-size:.7rem}
.ow-tab[aria-selected="true"] .ow-count{background:rgba(255,255,255,.22);color:#ffffff}
.ow-search{width:100%;box-sizing:border-box;min-height:36px;background:var(--bg-input,var(--bg-secondary));border:1px solid var(--border-subtle,var(--border-color));color:var(--text-primary);border-radius:6px;padding:6px 10px;font-size:.82rem;margin-bottom:10px}
.ow-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px;max-height:62vh;overflow:auto}
.ow-item{width:100%;text-align:left;background:transparent;border:1px solid var(--border-subtle,var(--border-color));border-radius:8px;padding:10px 12px;color:var(--text-primary);cursor:pointer;display:flex;flex-direction:column;gap:4px;font:inherit}
.ow-item:hover{background:var(--bg-card-hover)}
.ow-item[aria-current="true"]{border-color:var(--color-violet,#8b5cf6);background:rgba(139,92,246,.12)}
.ow-item-row{display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:.8rem}
.ow-item-meta{font-size:.72rem;color:var(--text-secondary);overflow-wrap:anywhere}
.ow-muted{color:var(--text-secondary)}
.ow-italic{font-style:italic}
.ow-state{padding:18px 12px;text-align:center;color:var(--text-secondary);font-size:.85rem;line-height:1.5}
.ow-banner{border-radius:8px;padding:10px 12px;font-size:.82rem;line-height:1.45;margin-bottom:12px;border:1px solid}
.ow-banner-info{border-color:rgba(59,130,246,.45);background:rgba(59,130,246,.10)}
.ow-banner-warn{border-color:rgba(251,191,36,.5);background:rgba(251,191,36,.10)}
.ow-banner-error{border-color:rgba(239,68,68,.55);background:rgba(239,68,68,.10)}
.ow-banner-success{border-color:rgba(16,185,129,.5);background:rgba(16,185,129,.10)}
.ow-dl{display:grid;grid-template-columns:minmax(120px,170px) minmax(0,1fr);gap:8px 12px;margin:0 0 14px;font-size:.82rem}
.ow-dl dt{color:var(--text-secondary);font-weight:600}
.ow-dl dd{margin:0;overflow-wrap:anywhere}
.ow-section-h{font-size:.85rem;font-weight:800;margin:18px 0 8px}
.ow-pre{background:var(--bg-secondary,rgba(148,163,184,.12));border:1px solid var(--border-subtle,var(--border-color));border-radius:8px;padding:12px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.76rem;line-height:1.5;white-space:pre-wrap;word-break:break-word;max-height:320px;overflow:auto;margin:0;color:var(--text-primary)}
.ow-actions{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-top:6px}
.ow-btn{min-height:40px;padding:8px 16px;border-radius:8px;font-weight:700;font-size:.85rem;cursor:pointer;border:1px solid transparent}
.ow-btn:disabled{opacity:.45;cursor:not-allowed}
.ow-btn-approve{background:var(--color-success,#10b981);color:#04130d}
.ow-btn-reject{background:transparent;border-color:var(--color-danger,#ef4444);color:var(--color-danger,#ef4444)}
.ow-btn-ghost{background:transparent;border-color:var(--border-subtle,var(--border-color));color:var(--text-primary)}
.ow-details{margin-top:8px;border:1px solid var(--border-subtle,var(--border-color));border-radius:6px;padding:6px 10px;background:transparent}
.ow-details-summary{cursor:pointer;font-size:.78rem;font-weight:700;color:var(--text-secondary);list-style:none}
.ow-details-summary:focus-visible{outline:2px solid var(--color-violet,#8b5cf6);outline-offset:2px}
.ow-btn:focus-visible,.ow-item:focus-visible,.ow-tab:focus-visible,.ow-search:focus-visible{outline:2px solid var(--border-color-focus,#8b5cf6);outline-offset:2px}
.ow-table-wrap{overflow-x:auto}
.ow-table{width:100%;border-collapse:collapse;font-size:.78rem}
.ow-table th,.ow-table td{text-align:left;padding:8px;border-bottom:1px solid var(--border-subtle,var(--border-color));vertical-align:top;overflow-wrap:anywhere}
.ow-table th{color:var(--text-secondary);font-weight:700;font-size:.7rem;text-transform:uppercase;letter-spacing:.05em}
.ow-modal-backdrop{position:fixed;inset:0;background:rgba(2,6,23,.66);display:flex;align-items:center;justify-content:center;z-index:9999;padding:16px}
.ow-modal{background:var(--bg-secondary,#10121d);border:1px solid var(--border-subtle,var(--border-color));border-radius:var(--border-radius-md,14px);max-width:520px;width:100%;padding:20px;box-shadow:0 20px 50px rgba(0,0,0,.5)}
.ow-modal h3{margin:0 0 8px;font-size:1.05rem}
.ow-modal p{color:var(--text-secondary);font-size:.85rem;line-height:1.5;margin:0 0 10px}
.ow-back{display:none}
@media (max-width:900px){
  .ow-grid{grid-template-columns:minmax(0,1fr)}
  .ow-grid.ow-has-selection .ow-queue-panel{display:none}
  .ow-grid:not(.ow-has-selection) .ow-detail-panel{display:none}
  .ow-back{display:inline-flex}
  .ow-list{max-height:none}
  .ow-dl{grid-template-columns:minmax(0,1fr)}
  .ow-dl dt{margin-top:4px}
}
`;

export function computeRemediationOverdue(record, nowUtc = new Date()) {
  const status = (record && record.status) || "";
  const parseUtcDay = (val) => {
    if (!val || typeof val !== "string") return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(val.trim());
    if (m) {
      const y = Number(m[1]), mo = Number(m[2]) - 1, d = Number(m[3]);
      const dt = new Date(Date.UTC(y, mo, d));
      if (dt.getUTCFullYear() === y && dt.getUTCMonth() === mo && dt.getUTCDate() === d) return dt;
      return null;
    }
    const parsed = new Date(val);
    if (Number.isNaN(parsed.getTime())) return null;
    return new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate()));
  };
  const todayUtc = new Date(Date.UTC(nowUtc.getUTCFullYear(), nowUtc.getUTCMonth(), nowUtc.getUTCDate()));
  const createdDay = parseUtcDay(record && record.created_at);
  const ageing_days = createdDay ? Math.max(0, Math.floor((todayUtc - createdDay) / 86400000)) : null;

  if (status === "VERIFIED" || status === "COMPLETED" || status === "CLOSED") {
    return { overdue: false, days_overdue: 0, days_remaining: null, ageing_days, deadline_status: "COMPLETED" };
  }
  if (!record || !record.target_date) {
    return { overdue: false, days_overdue: 0, days_remaining: null, ageing_days, deadline_status: "NO_TARGET_DATE" };
  }
  const targetDay = parseUtcDay(record.target_date);
  if (!targetDay) {
    return { overdue: false, days_overdue: 0, days_remaining: null, ageing_days, deadline_status: "UNKNOWN" };
  }
  const diffDays = Math.floor((targetDay - todayUtc) / 86400000);
  if (diffDays < 0) {
    return { overdue: true, days_overdue: Math.abs(diffDays), days_remaining: 0, ageing_days, deadline_status: "OVERDUE" };
  }
  if (diffDays === 0) {
    return { overdue: false, days_overdue: 0, days_remaining: 0, ageing_days, deadline_status: "DUE_TODAY" };
  }
  return {
    overdue: false,
    days_overdue: 0,
    days_remaining: diffDays,
    ageing_days,
    deadline_status: diffDays <= 7 ? "DUE_SOON" : "ON_TRACK",
  };
}

const TRACKING_TRANSITIONS = {
  NOT_STARTED: ["IN_PROGRESS", "BLOCKED"],
  IN_PROGRESS: ["BLOCKED", "READY_FOR_REVIEW"],
  BLOCKED: ["IN_PROGRESS", "READY_FOR_REVIEW"],
  READY_FOR_REVIEW: ["IN_PROGRESS", "BLOCKED", "VERIFIED"],
  VERIFIED: [],
};

export class EAIOSOperatorWorkbench {
  constructor(rootEl) {
    this.root = rootEl;
    this.baseUrl = resolveBaseUrl();
    this.sessionUser = null;
    this.sessionState = "unknown"; // unknown | authenticated | unauthenticated | error
    this._eventsBound = false;

    // Workspace navigation: "queue" (Phase 1 default) | "agents" (Phase 2A) | "orchestration" (Phase 2B)
    this.workspace = "queue";

    // Queue state
    this.recommendations = [];
    this.recsState = "idle"; // idle | loading | loaded | error
    this.recsError = null;
    this.recsLoadedAt = 0;
    this.filter = "PENDING_APPROVAL";
    this.search = "";

    // Detail state
    this.selectedId = null;
    this.selected = null;
    this.decisions = [];
    this.detailState = "idle"; // idle | loading | loaded | error
    this.detailError = null;
    this.decisionsError = null;

    // Decision workflow state
    this.pendingDecision = null; // "APPROVE" | "REJECT"
    this.submitting = false;
    this.flash = null; // {type, html}
    this.halted = false; // set if server returns action_executed !== false
    this.lastDecision = null;

    // Legacy/compat state (diagnostics + delegated advisory pill)
    this.delegatedExecutions = [];
    this.delegatedError = null;
    this.diagnostics = null;
    this.diagnosticsError = null;
    this._diagnosticsGen = 0;
    this._loadGen = 0;
    this._detailGen = 0;

    this._bindEvents();
  }

  // ---------------------------------------------------------------- HTTP
  _headers(json = false) {
    const h = { Accept: "application/json", "X-Requested-With": "TPRM-Portal" };
    if (json) h["Content-Type"] = "application/json";
    return h;
  }

  async _request(path, { method = "GET", body } = {}) {
    const init = { method, credentials: "include", headers: this._headers(body !== undefined) };
    if (body !== undefined) init.body = JSON.stringify(body);
    let resp;
    try {
      resp = await fetch(`${this.baseUrl}${path}`, init);
    } catch (_err) {
      return { ok: false, status: 0, kind: "network", detail: "Network error — the EAIOS service could not be reached." };
    }
    let data = null;
    try {
      data = await resp.json();
    } catch (_e) {
      data = null;
    }
    if (resp.ok) return { ok: true, status: resp.status, data };
    const detail = (data && typeof data.detail === "string" && data.detail) || resp.statusText || `HTTP ${resp.status}`;
    let kind = "server";
    if (resp.status === 401) kind = "unauthenticated";
    else if (resp.status === 403) kind = "forbidden";
    else if (resp.status === 404) kind = "not_found";
    else if (resp.status === 409 || resp.status === 422) kind = "conflict";
    return { ok: false, status: resp.status, kind, detail };
  }

  _handleUnauthenticated() {
    this.sessionUser = null;
    this.sessionState = "unauthenticated";
    this.pendingDecision = null;
    this.submitting = false;
  }

  // ---------------------------------------------------------------- Session
  async checkSession() {
    this.sessionState = "unknown";
    this.render();
    const res = await this._request("/api/v1/auth/me");
    if (res.ok && res.data && res.data.user_id) {
      this.sessionUser = res.data;
      this.sessionState = "authenticated";
      this.render();
      await this.loadRecommendations();
      return true;
    }
    if (res.kind === "unauthenticated" || res.kind === "forbidden") this._handleUnauthenticated();
    else {
      this.sessionUser = null;
      this.sessionState = "error";
    }
    this.render();
    return false;
  }

  async logout() {
    await this._request("/api/v1/auth/logout", { method: "POST" });
    this._handleUnauthenticated();
    this.recommendations = [];
    this.recsState = "idle";
    this.selectedId = null;
    this.selected = null;
    this.decisions = [];
    this.render();
  }

  _isOperator() {
    const roles = (this.sessionUser && this.sessionUser.roles) || [];
    return roles.some((r) => String(r).toUpperCase() === "OPERATOR");
  }

  // ---------------------------------------------------------------- Queue
  async loadRecommendations() {
    const gen = ++this._loadGen;
    this.recsState = "loading";
    this.recsError = null;
    this.render();
    const res = await this._request(`/api/v1/eaios/oro/recommendations?limit=${QUEUE_LIMIT}`);
    if (gen !== this._loadGen) return this.recommendations;
    if (res.ok) {
      this.recommendations = Array.isArray(res.data) ? res.data : [];
      this.recsState = "loaded";
      this.recsLoadedAt = Date.now();
    } else {
      if (res.kind === "unauthenticated") this._handleUnauthenticated();
      this.recsState = "error";
      this.recsError = res;
    }
    this.render();
    return this.recommendations;
  }

  _counts() {
    const c = { PENDING_APPROVAL: 0, APPROVED: 0, REJECTED: 0 };
    for (const r of this.recommendations) if (c[r.status] !== undefined) c[r.status] += 1;
    return c;
  }

  _visibleRecommendations() {
    const q = this.search.trim().toLowerCase();
    return this.recommendations.filter((r) => {
      if (r.status !== this.filter) return false;
      if (!q) return true;
      return [r.recommendation_id, r.template_id, r.recommender_id].some((v) => String(v || "").toLowerCase().includes(q));
    });
  }

  // ---------------------------------------------------------------- Detail
  async selectRecommendation(id) {
    if (!id) return;
    const gen = ++this._detailGen;
    this.selectedId = id;
    this.detailState = "loading";
    this.detailError = null;
    this.decisionsError = null;
    this.pendingDecision = null;
    if (!this.lastDecision || this.lastDecision.recommendation_id !== id) this.flash = null;
    this.render();
    const enc = encodeURIComponent(id);
    const [rec, dec] = await Promise.all([
      this._request(`/api/v1/eaios/oro/recommendations/${enc}`),
      this._request(`/api/v1/eaios/oro/recommendations/${enc}/decisions`),
    ]);
    if (gen !== this._detailGen) return;
    if (rec.ok && rec.data) {
      this.selected = rec.data;
      this.detailState = "loaded";
    } else {
      if (rec.kind === "unauthenticated") this._handleUnauthenticated();
      this.selected = null;
      this.detailState = "error";
      this.detailError = rec;
    }
    if (dec.ok) {
      this.decisions = Array.isArray(dec.data) ? dec.data : [];
    } else {
      this.decisions = [];
      this.decisionsError = dec;
    }
    this.render();
  }

  clearSelection() {
    this.selectedId = null;
    this.selected = null;
    this.decisions = [];
    this.detailState = "idle";
    this.pendingDecision = null;
    this.render();
  }

  _fourEyesBlocked() {
    return Boolean(this.sessionUser && this.selected && this.sessionUser.user_id && this.sessionUser.user_id === this.selected.recommender_id);
  }

  _decisionEligible() {
    return (
      this.sessionState === "authenticated" &&
      this._isOperator() &&
      this.selected &&
      this.selected.status === "PENDING_APPROVAL" &&
      !this._fourEyesBlocked() &&
      !this.halted &&
      !this.submitting
    );
  }

  // ---------------------------------------------------------------- Decisions
  requestDecision(decision) {
    if (!this._decisionEligible()) return;
    if (decision !== "APPROVE" && decision !== "REJECT") return;
    this.pendingDecision = decision;
    this.render();
  }

  cancelDecision() {
    if (this.submitting) return;
    this.pendingDecision = null;
    this.render();
  }

  async confirmDecision() {
    const decision = this.pendingDecision;
    const rec = this.selected;
    if (!decision || !rec || this.submitting) return;
    this.submitting = true;
    this.render();
    const id = rec.recommendation_id;
    const res = await this._request(`/api/v1/eaios/oro/recommendations/${encodeURIComponent(id)}/decision`, {
      method: "POST",
      body: { decision },
    });
    this.submitting = false;
    this.pendingDecision = null;

    if (res.ok) {
      const d = res.data || {};
      if (d.action_executed !== false) {
        this.halted = true;
        this.lastDecision = null;
        this.flash = {
          type: "error",
          html: `<strong>Unexpected server response — decision actions halted.</strong> The server returned <code class="ow-code">action_executed=${esc(JSON.stringify(d.action_executed ?? null))}</code>. The fail-closed outcome could not be confirmed. Do not retry; escalate to the platform administrator.`,
        };
      } else {
        this.lastDecision = d;
        const verb = d.decision === "REJECT" ? "Rejection" : "Approval";
        this.flash = {
          type: "success",
          html: `<strong>${esc(verb)} recorded.</strong> Decision <code class="ow-code">${esc(d.decision_id || "—")}</code> by <code class="ow-code">${esc(d.approver_id || "—")}</code>. <span class="ow-tag ow-tag-live">Server-confirmed</span><code class="ow-code">action_executed=false</code> — no external action was executed.`,
        };
      }
      await Promise.all([this.selectRecommendation(id), this.loadRecommendations()]);
      return;
    }

    this.lastDecision = null;
    if (res.kind === "unauthenticated") {
      this._handleUnauthenticated();
      this.flash = { type: "error", html: "<strong>Session expired.</strong> Your decision was not recorded. Sign in again to continue." };
    } else if (res.kind === "forbidden") {
      this.flash = { type: "error", html: `<strong>Decision refused by server (HTTP 403).</strong> ${esc(res.detail)}` };
    } else if (res.kind === "network") {
      this.flash = { type: "error", html: `<strong>Decision not recorded.</strong> ${esc(res.detail)} Check connectivity and try again.` };
    } else if (res.kind === "conflict" || res.kind === "not_found") {
      this.flash = { type: "warn", html: `<strong>Decision not recorded (HTTP ${esc(res.status)}).</strong> ${esc(res.detail)}` };
    } else {
      this.flash = { type: "error", html: `<strong>Decision not recorded — service error (HTTP ${esc(res.status)}).</strong> ${esc(res.detail)}` };
    }
    this.render();
  }

  // ---------------------------------------------------------------- Compat API
  async loadExecutions() {
    return this.loadRecommendations();
  }

  async selectExecution(id) {
    return this.selectRecommendation(id);
  }

  get executions() {
    return this.recommendations;
  }

  async submitDecision(id, decision) {
    if (!this.selected || this.selected.recommendation_id !== id) await this.selectRecommendation(id);
    const norm = String(decision || "").toUpperCase().startsWith("REJ") ? "REJECT" : "APPROVE";
    this.requestDecision(norm);
  }

  getControlPlaneSummary() {
    const c = this._counts();
    return { pendingApprovals: c.PENDING_APPROVAL, degradedWorkflows: 0, externalDispatch: "0 (FAIL-CLOSED, policy)" };
  }

  async fetchDelegatedExecutions() {
    this.delegatedError = null;
    const res = await this._request("/api/v1/operator/delegated-executions");
    if (res.ok) {
      this.delegatedExecutions = Array.isArray(res.data) ? res.data : [];
      return this.delegatedExecutions;
    }
    this.delegatedExecutions = [];
    if (res.status === 401) this.delegatedError = "Session expired or unauthorized";
    else if (res.status === 403) this.delegatedError = "Operator role required";
    else if (res.status) this.delegatedError = `Delegated executions unavailable (${res.status})`;
    else this.delegatedError = "Delegated executions unavailable";
    return [];
  }

  async fetchDiagnostics() {
    const gen = ++this._diagnosticsGen;
    this.diagnosticsError = null;
    const res = await this._request("/api/v1/ops/diagnostics");
    if (gen !== this._diagnosticsGen) return;
    if (!res.ok) {
      this.diagnosticsError = res.status ? `Diagnostics request failed (HTTP ${res.status})` : "Diagnostics probe unreachable";
      this.render();
      return;
    }
    const data = res.data || {};
    this.diagnostics = {
      status: data.status || "UNAVAILABLE",
      timestamp: data.timestamp || "",
      correlation_id: data.correlation_id || "",
      database: data.database
        ? { status: data.database.status || "UNAVAILABLE", latency_ms: data.database.latency_ms ?? null, reason: data.database.reason || null }
        : null,
      queue: data.queue
        ? {
            status: data.queue.status || "UNAVAILABLE",
            pending_count: data.queue.pending_count ?? null,
            dead_letter_count: data.queue.dead_letter_count ?? null,
            oldest_pending_age_seconds: data.queue.oldest_pending_age_seconds ?? null,
            reason: data.queue.reason || null,
          }
        : null,
    };
    this.render();
  }

  _renderDiagnostics() {
    if (this.diagnosticsError) {
      return `<div class="ow-banner ow-banner-warn" data-testid="ow-diagnostics" role="status"><strong>DIAGNOSTICS_FETCH_FAILED</strong> <span>${esc(this.diagnosticsError)}</span></div>`;
    }
    if (!this.diagnostics) return "";
    const d = this.diagnostics;
    const db = d.database ? `DB: ${d.database.status}${d.database.latency_ms != null ? ` (${d.database.latency_ms}ms)` : ""}${d.database.reason ? ` [${d.database.reason}]` : ""}` : "";
    const q = d.queue ? `Queue: ${d.queue.status}${d.queue.pending_count != null ? ` (pending=${d.queue.pending_count}, dlq=${d.queue.dead_letter_count ?? 0})` : ""}${d.queue.reason ? ` [${d.queue.reason}]` : ""}` : "";
    return `<div class="ow-banner ow-banner-info" data-testid="ow-diagnostics" role="status"><span class="ow-tag ow-tag-live">Live diagnostics</span><strong data-testid="ow-diagnostics-status">${esc(d.status)}</strong>${db ? ` <span>${esc(db)}</span>` : ""}${q ? ` <span>${esc(q)}</span>` : ""}</div>`;
  }

  // ---------------------------------------------------------------- Events
  _bindEvents() {
    if (!this.root || this._eventsBound) return;
    this._eventsBound = true;
    this.root.addEventListener("click", (e) => {
      const jBtn = e.target.closest(".ow-journey-step");
      if (jBtn && this.root.contains(jBtn)) {
        const ws = jBtn.getAttribute("data-journey-ws");
        const stage = jBtn.getAttribute("data-journey-stage");
        if (ws) this.workspace = ws;
        if (stage) this.activeJourneyStage = stage;
        this.render();
        return;
      }
      const t = e.target.closest("[data-ow]");
      if (!t || !this.root.contains(t)) return;
      const action = t.dataset.ow;
      if (action === "workspace") {
        this.workspace = t.dataset.ws || "queue";
        this.render();
      } else if (action === "select") this.selectRecommendation(t.dataset.id);
      else if (action === "filter") {
        this.filter = t.dataset.status;
        this.render();
      } else if (action === "refresh") this.loadRecommendations();
      else if (action === "decide") this.requestDecision(t.dataset.decision);
      else if (action === "confirm") this.confirmDecision();
      else if (action === "cancel") this.cancelDecision();
      else if (action === "back") this.clearSelection();
      else if (action === "retry-session") this.checkSession();
      else if (action === "logout") this.logout();
      else if (action === "modal-backdrop" && e.target === t) this.cancelDecision();
    });
    this.root.addEventListener("input", (e) => {
      if (e.target && e.target.dataset && e.target.dataset.ow === "search") {
        this.search = e.target.value;
        const pos = e.target.selectionStart;
        this.render();
        const input = this.root.querySelector('[data-ow="search"]');
        if (input) {
          input.focus();
          try { input.setSelectionRange(pos, pos); } catch (_e) { /* noop */ }
        }
      }
    });
    this.root.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.pendingDecision) {
        e.preventDefault();
        this.cancelDecision();
        return;
      }
      if (this.pendingDecision && e.key === "Tab") {
        const focusables = Array.from(this.root.querySelectorAll(".ow-modal button:not([disabled])"));
        if (focusables.length) {
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        }
        return;
      }
      const item = e.target.closest && e.target.closest(".ow-item");
      if (item && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        e.preventDefault();
        const items = Array.from(this.root.querySelectorAll(".ow-item"));
        const idx = items.indexOf(item);
        const next = items[e.key === "ArrowDown" ? Math.min(idx + 1, items.length - 1) : Math.max(idx - 1, 0)];
        if (next) next.focus();
      }
      const tab = e.target.closest && e.target.closest(".ow-tab");
      if (tab && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
        e.preventDefault();
        const tabs = Array.from(this.root.querySelectorAll(".ow-tab"));
        const idx = tabs.indexOf(tab);
        const next = tabs[(idx + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
        this.filter = next.dataset.status;
        this.render();
        const nt = this.root.querySelector(`.ow-tab[data-status="${next.dataset.status}"]`);
        if (nt) nt.focus();
      }
    });
  }

  // ---------------------------------------------------------------- Rendering
  _ensureStyles() {
    if (typeof document === "undefined" || document.getElementById("ow-styles")) return;
    const style = document.createElement("style");
    style.id = "ow-styles";
    style.textContent = OW_STYLES;
    document.head.appendChild(style);
  }

  _renderHeader() {
    let identity;
    if (this.sessionState === "authenticated" && this.sessionUser) {
      const u = this.sessionUser;
      identity = `<div class="ow-identity" data-testid="ow-identity">
        <span class="badge badge-success">Signed in</span>
        <span>Operator <code class="ow-code">${esc(u.user_id)}</code></span>
        <span class="ow-muted">Tenant ${esc(u.tenant_id || "—")}</span>
        <button type="button" class="ow-btn ow-btn-ghost" data-ow="logout" style="min-height:32px;padding:4px 10px;font-size:.75rem;">Sign out</button>
      </div>`;
    } else if (this.sessionState === "unknown") {
      identity = `<div class="ow-identity" role="status"><span class="ow-muted">Verifying session…</span></div>`;
    } else {
      identity = "";
    }
    return `<header class="ow-header" data-testid="ow-product-header">
      <div>
        <h2 class="ow-title" data-testid="ow-product-heading">EAIOS CONTROL TOWER</h2>
        <p class="ow-subtitle">Enterprise Agentic AI Orchestration, Governance and Operational Oversight.</p>
      </div>
      ${identity}
    </header>`;
  }

  _renderGuardrails() {
    return `<section class="ow-guardrails" aria-label="Governance guardrails">
      <div class="ow-guard" data-testid="ow-guard-dispatch"><span class="ow-tag ow-tag-policy">Policy</span><strong>External dispatch disabled</strong><br><code>EAIOS_EXTERNAL_DISPATCH=0</code> — approving records a human decision only; this workbench never triggers execution.</div>
      <div class="ow-guard"><span class="ow-tag ow-tag-policy">Policy</span><strong>Four-Eyes separation</strong><br>The recommender cannot decide on their own recommendation. The server enforces this (HTTP 403); the UI check is advisory.</div>
      <div class="ow-guard" data-testid="ow-guard-action"><span class="ow-tag ${this.lastDecision ? "ow-tag-live" : "ow-tag-policy"}">${this.lastDecision ? "Server-confirmed" : "Policy"}</span><strong>Fail-closed outcome</strong><br>${this.lastDecision ? `Last decision returned <code>action_executed=false</code>.` : `Each confirmed decision must return <code>action_executed=false</code>.`}</div>
    </section>`;
  }

  _renderSignIn() {
    const returnTo = encodeURIComponent(`${window.location.origin}${window.location.pathname}#operator-workbench`);
    const loginHref = `${this.baseUrl}/api/v1/auth/login?return_to=${returnTo}`;
    const isNetErr = this.sessionState === "error";
    const banner = isNetErr
      ? `<div class="ow-banner ow-banner-info" role="status"><strong>Operator Workbench Sign-In.</strong> Sign in with your individual enterprise Keycloak account to access the Four-Eyes Approval Queue.</div>`
      : `<div class="ow-banner ow-banner-info" role="status"><strong>Sign in required.</strong> The approval queue is available to individually authenticated operators (Keycloak SSO). Shared accounts are not permitted.</div>`;
    return `<div class="ow-panel" data-testid="ow-signin">
      ${banner}
      <div class="ow-actions" style="margin-bottom:16px;"><a class="ow-btn ow-btn-approve" style="text-decoration:none;display:inline-flex;align-items:center;" href="${esc(loginHref)}">Sign in with SSO</a>
      <button type="button" class="ow-btn ow-btn-ghost" data-ow="retry-session">I've signed in — refresh</button></div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;border-top:1px solid var(--border-subtle,var(--border-color));padding-top:14px;">
        <div class="ow-guard">
          <span class="ow-tag ow-tag-live">CONTROLLED PILOT</span><strong>Available Capabilities</strong>
          <ul style="margin:6px 0 0;padding-left:18px;color:var(--text-secondary);">
            <li><strong>Four-Eyes Approval Queue:</strong> Review pending, approved and rejected Operational Resilience Orchestration (ORO) recommendations.</li>
            <li><strong>Evidence &amp; Audit History:</strong> Inspect structured governance evidence and decision history.</li>
            <li><strong>Fail-Closed Guardrails:</strong> Independent approval enforcement, tenant isolation and non-executing recommendations.</li>
          </ul>
        </div>
        <div class="ow-guard">
          <span class="ow-tag ow-tag-policy">ROLE- AND DEPLOYMENT-GATED</span><strong>Additional Platform Capabilities</strong>
          <ul style="margin:6px 0 0;padding-left:18px;color:var(--text-secondary);">
            <li><strong>Agent Lifecycle Management:</strong> Register, manage, suspend and retire enterprise agents through authorised interfaces.</li>
            <li><strong>Orchestration &amp; Operational Monitoring:</strong> Coordinate event-driven workflows and inspect execution state, workflow progress and operational telemetry. Execution remains subject to deployment controls.</li>
            <li><strong>Governance Administration:</strong> Manage policy governance, agent trust, governance assessments, evidence lineage and remediation planning.</li>
          </ul>
        </div>
      </div>
      <p class="ow-muted" style="margin:12px 0 0;font-size:.82rem;">Capabilities depend on deployment configuration, operator permissions and operational readiness. EAIOS is currently a Controlled Enterprise Pilot, not generally available (GA). External execution is disabled in this deployment (<code>EAIOS_EXTERNAL_DISPATCH=0</code>).</p>
    </div>`;
  }

  _renderQueue() {
    const counts = this._counts();
    const tabs = RECOMMENDATION_STATUSES.map(
      (s) => `<button type="button" role="tab" class="ow-tab" data-ow="filter" data-status="${s}" aria-selected="${this.filter === s}" tabindex="${this.filter === s ? 0 : -1}" data-testid="ow-tab-${s}">${esc(STATUS_LABELS[s])}<span class="ow-count">${counts[s]}</span></button>`
    ).join("");

    let body;
    let stale = "";
    if (this.recsState === "loading" && !this.recsLoadedAt) {
      body = `<div class="ow-state" role="status" data-testid="ow-queue-loading">Loading recommendations…</div>`;
    } else if (this.recsState === "error" && !this.recsLoadedAt) {
      body = `<div class="ow-banner ow-banner-error" role="alert" data-testid="ow-queue-error"><strong>Queue unavailable.</strong> ${esc(this.recsError ? this.recsError.detail : "")}</div>
        <button type="button" class="ow-btn ow-btn-ghost" data-ow="refresh">Retry</button>`;
    } else {
      if (this.recsState === "error") {
        stale = `<div class="ow-banner ow-banner-warn" role="status" data-testid="ow-queue-stale"><strong>Showing last loaded data.</strong> Refresh failed: ${esc(this.recsError ? this.recsError.detail : "")}</div>`;
      } else if (this.recsLoadedAt && Date.now() - this.recsLoadedAt > STALE_AFTER_MS) {
        stale = `<div class="ow-banner ow-banner-warn" role="status" data-testid="ow-queue-stale">This list may be out of date. Refresh to see the latest decisions.</div>`;
      }
      const rows = this._visibleRecommendations();
      if (!rows.length) {
        const msg = this.search.trim()
          ? "No recommendations match your search."
          : this.filter === "PENDING_APPROVAL"
          ? "No recommendations are awaiting approval. You're all caught up."
          : `No ${STATUS_LABELS[this.filter].toLowerCase()} recommendations.`;
        body = `<div class="ow-state" data-testid="ow-queue-empty">${esc(msg)}</div>`;
      } else {
        body = `<ul class="ow-list" role="list" aria-label="${esc(STATUS_LABELS[this.filter])} recommendations" data-testid="ow-queue-list">${rows
          .map((r) => {
            const mine = this.sessionUser && r.recommender_id === this.sessionUser.user_id;
            return `<li><button type="button" class="ow-item" data-ow="select" data-id="${esc(r.recommendation_id)}" aria-current="${r.recommendation_id === this.selectedId}" data-testid="ow-item">
              <span class="ow-item-row"><strong title="${esc(r.recommendation_id)}">${esc(shortId(r.recommendation_id))}</strong><span class="badge ${STATUS_BADGE[r.status] || ""}">${esc(STATUS_LABELS[r.status] || r.status)}</span></span>
              <span class="ow-item-meta">${r.template_id ? esc(r.template_id) : "Template not provided"}</span>
              <span class="ow-item-meta">Recommender ${esc(shortId(r.recommender_id) || "unknown")}${mine ? " · <strong>You</strong>" : ""} · ${fmtTime(r.created_at)}</span>
            </button></li>`;
          })
          .join("")}</ul>`;
      }
    }

    return `<section class="ow-panel ow-queue-panel" aria-label="Approval queue">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
        <h3 class="ow-panel-title" style="margin:0;">Queue</h3>
        <button type="button" class="ow-btn ow-btn-ghost" data-ow="refresh" style="min-height:30px;padding:4px 10px;font-size:.75rem;" ${this.recsState === "loading" ? "disabled" : ""} data-testid="ow-refresh">${this.recsState === "loading" ? "Refreshing…" : "Refresh"}</button>
      </div>
      <div class="ow-tabs" role="tablist" aria-label="Filter by status">${tabs}</div>
      <label class="ow-muted" style="font-size:.72rem;display:block;margin-bottom:4px;" for="ow-search-input">Search by ID, template or recommender</label>
      <input id="ow-search-input" class="ow-search" type="search" data-ow="search" value="${esc(this.search)}" autocomplete="off" placeholder="Search…">
      ${stale}${body}
    </section>`;
  }

  _renderEvidence(rec) {
    const snap = parseSnapshot(rec.snapshot_json);
    if (snap.state === "missing") return `<div class="ow-state">${notProvided("No evidence snapshot provided")}</div>`;
    if (snap.state === "unparsed") {
      return `<div class="ow-banner ow-banner-warn">Evidence is not valid JSON; shown as raw text.</div><pre class="ow-pre" data-testid="ow-evidence">${esc(snap.value)}</pre>`;
    }
    const v = snap.value;
    let summary = "";
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const keys = Object.keys(v);
      if (keys.length) {
        summary = `<dl class="ow-dl">${keys
          .slice(0, 12)
          .map((k) => {
            const val = v[k];
            const display = val === null ? notProvided("null") : typeof val === "object" ? `<span class="ow-muted">${Array.isArray(val) ? `List (${val.length})` : "Object"} — see JSON below</span>` : esc(String(val));
            return `<dt>${esc(k)}</dt><dd>${display}</dd>`;
          })
          .join("")}</dl>`;
      }
    }
    return `${summary}<pre class="ow-pre" data-testid="ow-evidence">${esc(JSON.stringify(v, null, 2))}</pre>`;
  }

  _renderDecisionPanel(rec) {
    if (this.halted) {
      return `<div class="ow-banner ow-banner-error" role="alert" data-testid="ow-halted"><strong>Decision actions halted.</strong> An unexpected server response was received. Reload the page after the platform administrator confirms the guardrail state.</div>`;
    }
    if (rec.status !== "PENDING_APPROVAL") {
      return `<div class="ow-banner ow-banner-info" role="status" data-testid="ow-decided">This recommendation has already been decided (<strong>${esc(STATUS_LABELS[rec.status] || rec.status)}</strong>). No further decision is possible.</div>`;
    }
    const blocked = this._fourEyesBlocked();
    const notOperator = this.sessionState === "authenticated" && !this._isOperator();
    const eligible = this._decisionEligible();
    let notice = "";
    if (blocked) {
      notice = `<div class="ow-banner ow-banner-warn" role="note" data-testid="ow-four-eyes-block"><strong>Four-Eyes Policy: You created this recommendation and cannot approve it.</strong><br>Another authorised operator must review and decide.</div>`;
    } else if (notOperator) {
      notice = `<div class="ow-banner ow-banner-warn" role="note">Your account does not hold the OPERATOR role required to decide.</div>`;
    } else if (eligible) {
      notice = `<p class="ow-muted" style="font-size:.8rem;margin:0 0 8px;">You are an independent reviewer for this recommendation. Your decision will be attributed to your identity and recorded in the audit history.</p>`;
    }
    const dis = eligible ? "" : "disabled";
    const describedBy = blocked ? 'aria-describedby="ow-four-eyes-reason"' : "";
    return `${notice}<div class="ow-actions">
      <button type="button" class="ow-btn ow-btn-approve" data-ow="decide" data-decision="APPROVE" data-action="approve" ${dis} ${describedBy} data-testid="ow-approve">Approve</button>
      <button type="button" class="ow-btn ow-btn-reject" data-ow="decide" data-decision="REJECT" data-action="reject" ${dis} ${describedBy} data-testid="ow-reject">Reject</button>
      ${blocked ? '<span id="ow-four-eyes-reason" class="ow-muted" style="font-size:.75rem;">Disabled by Four-Eyes policy</span>' : ""}
    </div>`;
  }

  _renderHistory() {
    if (this.decisionsError) {
      return `<div class="ow-banner ow-banner-warn" role="status">Decision history unavailable: ${esc(this.decisionsError.detail)}</div>`;
    }
    if (!this.decisions.length) return `<div class="ow-state" data-testid="ow-history-empty">No decisions recorded yet.</div>`;
    const sorted = [...this.decisions].sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")));
    return `<div class="ow-table-wrap"><table class="ow-table" data-testid="ow-history"><thead><tr><th scope="col">When</th><th scope="col">Decision</th><th scope="col">Approver</th><th scope="col">action_executed</th><th scope="col">Decision ID</th></tr></thead><tbody>${sorted
      .map((d) => {
        const ae = d.action_executed;
        const aeHtml = ae === false ? '<span class="badge badge-success">false</span>' : `<span class="badge badge-danger">${esc(JSON.stringify(ae ?? null))}</span>`;
        const decBadge = d.decision === "APPROVE" ? "badge-success" : d.decision === "REJECT" ? "badge-danger" : "";
        return `<tr><td>${fmtTime(d.created_at)}</td><td><span class="badge ${decBadge}">${esc(d.decision || "—")}</span></td><td><code class="ow-code">${esc(d.approver_id || "—")}</code></td><td>${aeHtml}</td><td><code class="ow-code" title="${esc(d.decision_id)}">${esc(shortId(d.decision_id) || "—")}</code></td></tr>`;
      })
      .join("")}</tbody></table></div>
      <p class="ow-muted" style="font-size:.74rem;margin:8px 0 0;">An approval records a governed human decision. It does not execute any external action.</p>`;
  }

  _renderDetail() {
    if (!this.selectedId) {
      return `<section class="ow-panel ow-detail-panel" aria-label="Recommendation detail"><div class="ow-state" data-testid="ow-detail-empty"><strong>Select a recommendation</strong><br>Choose an item from the queue to review its evidence and decision history.</div></section>`;
    }
    const back = `<button type="button" class="ow-btn ow-btn-ghost ow-back" data-ow="back" style="margin-bottom:10px;">← Back to queue</button>`;
    if (this.detailState === "loading" && !this.selected) {
      return `<section class="ow-panel ow-detail-panel" aria-label="Recommendation detail">${back}<div class="ow-state" role="status">Loading recommendation…</div></section>`;
    }
    if (this.detailState === "error" || !this.selected) {
      const e = this.detailError || {};
      const msg = e.kind === "not_found" ? "This recommendation was not found or is not visible to your tenant." : esc(e.detail || "Recommendation unavailable.");
      return `<section class="ow-panel ow-detail-panel" aria-label="Recommendation detail">${back}<div class="ow-banner ow-banner-error" role="alert" data-testid="ow-detail-error"><strong>Unable to load recommendation.</strong> ${msg}</div></section>`;
    }
    const r = this.selected;
    const mine = this.sessionUser && r.recommender_id === this.sessionUser.user_id;
    const flash = this.flash ? `<div class="ow-banner ow-banner-${this.flash.type}" role="${this.flash.type === "success" ? "status" : "alert"}" data-testid="ow-flash">${this.flash.html}</div>` : "";
    return `<section class="ow-panel ow-detail-panel" aria-label="Recommendation detail" data-testid="ow-detail">
      ${back}
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
        <div><h3 style="margin:0;font-size:1.05rem;">Recommendation review</h3><code class="ow-code" data-testid="ow-detail-id">${esc(r.recommendation_id)}</code></div>
        <span class="badge ${STATUS_BADGE[r.status] || ""}" data-testid="ow-detail-status">${esc(STATUS_LABELS[r.status] || r.status || "Unknown")}</span>
      </div>
      ${flash}
      <dl class="ow-dl">
        <dt>Template</dt><dd>${r.template_id ? `${esc(r.template_id)}${r.template_version ? ` <span class="ow-muted">v${esc(r.template_version)}</span>` : ""}` : notProvided()}</dd>
        <dt>Recommender</dt><dd><code class="ow-code" data-testid="ow-detail-recommender">${esc(r.recommender_id || "")}</code>${mine ? ' <span class="badge badge-accent">You</span>' : ""}</dd>
        <dt>Tenant</dt><dd>${r.tenant_id ? esc(r.tenant_id) : notProvided()}</dd>
        <dt>Created</dt><dd>${fmtTime(r.created_at)}</dd>
        <dt>Correlation ID</dt><dd>${r.correlation_id ? `<code class="ow-code">${esc(r.correlation_id)}</code>` : notProvided()}</dd>
      </dl>
      <h4 class="ow-section-h">Decision</h4>
      ${this._renderDecisionPanel(r)}
      <h4 class="ow-section-h">Evidence snapshot</h4>
      ${this._renderEvidence(r)}
      <h4 class="ow-section-h">Decision history</h4>
      ${this._renderHistory()}
    </section>`;
  }

  _renderModal() {
    if (!this.pendingDecision || !this.selected) return "";
    const approve = this.pendingDecision === "APPROVE";
    const verb = approve ? "Approve" : "Reject";
    return `<div class="ow-modal-backdrop" data-ow="modal-backdrop">
      <div class="ow-modal" role="dialog" aria-modal="true" aria-labelledby="ow-modal-title" aria-describedby="ow-modal-desc" data-testid="ow-confirm">
        <h3 id="ow-modal-title">${verb} this recommendation?</h3>
        <p id="ow-modal-desc">You are recording a <strong>${approve ? "APPROVE" : "REJECT"}</strong> decision for <code class="ow-code">${esc(this.selected.recommendation_id)}</code>. The decision is attributed to you and cannot be changed afterwards.</p>
        <p><span class="ow-tag ow-tag-policy">Policy</span>No external action will be executed (<code class="ow-code">EAIOS_EXTERNAL_DISPATCH=0</code>).</p>
        <div class="ow-actions" style="justify-content:flex-end;">
          <button type="button" class="ow-btn ow-btn-ghost" data-ow="cancel" ${this.submitting ? "disabled" : ""} data-testid="ow-confirm-cancel">Cancel</button>
          <button type="button" class="ow-btn ${approve ? "ow-btn-approve" : "ow-btn-reject"}" data-ow="confirm" ${this.submitting ? 'disabled aria-busy="true"' : ""} data-testid="ow-confirm-submit">${this.submitting ? "Submitting…" : `Confirm ${verb.toLowerCase()}`}</button>
        </div>
      </div>
    </div>`;
  }

  _renderWorkspaceNav() {
    const groups = [
      {
        group: "Approvals & Resilience",
        items: [
          { id: "queue", label: "Four-Eyes Approval Queue", tag: "Live" },
          { id: "orchestration", label: "Orchestration / Run Monitor", tag: "Demo" },
        ],
      },
      {
        group: "Agents & Assurance",
        items: [
          { id: "agents", label: "Agent Onboarding / Offboarding", tag: "Demo" },
          { id: "observability", label: "Agent Observability", tag: "Read-Only" },
          { id: "trust", label: "Agent Trust", tag: "Assurance" },
          { id: "lifecycle_intel", label: "Lifecycle Intelligence", tag: "Read-Only" },
          { id: "agent_gov", label: "Agent Governance", tag: "Read-Only" },
        ],
      },
      {
        group: "Governance & Policy",
        items: [
          { id: "policy", label: "Policy Intelligence", tag: "Read-Only" },
          { id: "policy_gov", label: "Policy Governance", tag: "Four-Eyes" },
          { id: "gov_intel", label: "Governance Intelligence", tag: "Read-Only" },
          { id: "remediation_plan", label: "Remediation Planning", tag: "Read-Only" },
        ],
      },
      {
        group: "Workflows",
        items: [{ id: "designer", label: "Workflow Designer", tag: "Authoring" }],
      },
      {
        group: "Evidence & Admin",
        items: [{ id: "governance", label: "Governance / Admin Console", tag: "Read-Only" }],
      },
    ];
    let activeGroup = "Approvals & Resilience";
    let activeLabel = "Four-Eyes Approval Queue";
    for (const g of groups) {
      const hit = g.items.find((w) => w.id === this.workspace);
      if (hit) {
        activeGroup = g.group;
        activeLabel = hit.label;
        break;
      }
    }
    const breadcrumb = `<div class="ow-breadcrumb" aria-label="Breadcrumb" data-testid="ow-breadcrumb"><span>EAIOS Operator Workbench</span> <span aria-hidden="true">/</span> <span>${esc(activeGroup)}</span> <span aria-hidden="true">/</span> <strong>${esc(activeLabel)}</strong></div>`;
    const navHtml = groups
      .map(
        (g) =>
          `<div class="ow-nav-group"><div class="ow-nav-group-label">${esc(g.group)}</div><div class="ow-tabs" role="tablist" aria-label="${esc(g.group)}">${g.items
            .map(
              (w) =>
                `<button type="button" role="tab" class="ow-tab" data-ow="workspace" data-ws="${w.id}" aria-selected="${this.workspace === w.id}" data-testid="ow-ws-${w.id}">${esc(w.label)} <span class="ow-count">${esc(w.tag)}</span></button>`
            )
            .join("")}</div></div>`
      )
      .join("");
    return `${breadcrumb}<nav class="ow-nav-groups" aria-label="Operator Workbench workspaces" data-testid="ow-ws-nav">${navHtml}</nav>`;
  }

  _renderAgentLifecycle() {
    const agents = [
      { id: "agent:oro-intake", owner: "Resilience Ops", tenant: "CypherVantage", type: "Signal Intake", protocol: "OpenAPI / REST", trust: "mTLS cnf.x5t#S256 (Configured)", state: "ACTIVE", availability: "CONFIGURED_NOT_LIVE" },
      { id: "agent:oro-impact", owner: "Risk Analytics", tenant: "CypherVantage", type: "Impact Assessment", protocol: "OpenAPI / REST", trust: "RFC 8693 + mTLS (Pending)", state: "PENDING", availability: "UNAVAILABLE" },
      { id: "agent:oro-policy", owner: "Compliance Eng", tenant: "CypherVantage", type: "Policy Evaluation", protocol: "OpenAPI / REST", trust: "mTLS cnf.x5t#S256 (Verified)", state: "APPROVED", availability: "CONFIGURED_NOT_LIVE" },
      { id: "agent:vendor-mon-02", owner: "TPRM Team", tenant: "CypherVantage", type: "Vendor Monitoring", protocol: "LangGraph REST", trust: "Draft", state: "REQUESTED", availability: "UNAVAILABLE" },
      { id: "agent:legacy-fin-06", owner: "Finance Risk", tenant: "CypherVantage", type: "Financial Exposure", protocol: "Java REST", trust: "Revoked", state: "SUSPENDED", availability: "UNAVAILABLE" },
      { id: "agent:retired-v1", owner: "Platform Eng", tenant: "CypherVantage", type: "Legacy Adapter", protocol: "REST", trust: "Decommissioned", state: "DECOMMISSIONED", availability: "UNAVAILABLE" },
    ];
    const badgeFor = (s) => (s === "ACTIVE" || s === "APPROVED" ? "badge-success" : s === "PENDING" || s === "PENDING_APPROVAL" || s === "REQUESTED" || s === "REGISTERED" ? "badge-warning" : "badge-danger");
    const agState = this._f151Agents || {
      loading: false,
      error: null,
      agents: [],
      submitting: false,
      lastMessage: null,
    };
    const liveAgentsPanel = `
      <div class="ow-panel" style="margin-bottom:14px;" data-testid="ow-f151-agents-live-panel">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
          <div>
            <span class="ow-tag ow-tag-policy">Live PostgreSQL API</span>
            <strong>Enterprise Agent Registry &amp; Governed Lifecycle</strong>
          </div>
          <button type="button" class="ow-btn ow-btn-secondary" data-action="f151-agents-refresh" data-testid="ow-f151-agents-refresh">Refresh Agents</button>
        </div>
        ${agState.loading ? `<div class="ow-muted" data-testid="ow-f151-agents-loading">Loading registered agents...</div>` : ""}
        ${agState.error ? `<div class="ow-banner ow-banner-danger" role="alert" data-testid="ow-f151-agents-error">${esc(agState.error)}</div>` : ""}
        ${agState.lastMessage ? `<div class="ow-banner ow-banner-info" role="status" data-testid="ow-f151-agents-msg">${esc(agState.lastMessage)}</div>` : ""}
        ${agState.agents.length === 0
          ? `<div class="ow-muted" data-testid="ow-f151-agents-empty">No persisted agents in this tenant.</div>`
          : `<div class="ow-table-wrap"><table class="ow-table" data-testid="ow-f151-agents-table"><thead><tr>
              <th scope="col">Agent ID</th><th scope="col">Name / Protocol</th><th scope="col">State</th><th scope="col">Invocation Eligible</th><th scope="col">Creator / Version</th>
            </tr></thead><tbody>${agState.agents.map((a) => `<tr>
              <td><code class="ow-code">${esc(a.agent_id)}</code></td>
              <td><strong>${esc(a.agent_name)}</strong><br><span class="ow-muted">${esc(a.protocol)}</span></td>
              <td><span class="badge ${badgeFor(a.state)}">${esc(a.state)}</span></td>
              <td><code class="ow-code">${a.invocation_eligible ? "true" : "false"}</code></td>
              <td>${esc(a.created_by)} · v${esc(String(a.version_seq ?? 1))}</td>
            </tr>`).join("")}</tbody></table></div>`}
      </div>`;
    return `<section class="ow-panel" aria-label="Agent Onboarding and Offboarding" data-testid="ow-ws-agents-panel">
      ${liveAgentsPanel}
      <div class="ow-banner ow-banner-info" role="status" data-testid="ow-agents-synthetic-banner">
        <span class="ow-tag ow-tag-policy">Synthetic Demonstration Data</span>
        <strong>Non-Executable Controls:</strong> Inventory entries are illustrative. Listing an agent does not imply live connectivity or dispatch.
      </div>
      <div class="ow-table-wrap"><table class="ow-table" data-testid="ow-agents-table"><thead><tr>
        <th scope="col">Agent ID</th><th scope="col">Owner</th><th scope="col">Tenant</th><th scope="col">Type / Protocol</th><th scope="col">Trust &amp; Auth</th><th scope="col">Lifecycle</th><th scope="col">Availability</th>
      </tr></thead><tbody>${agents
        .map(
          (a) => `<tr>
            <td><code class="ow-code">${esc(a.id)}</code></td>
            <td>${esc(a.owner)}</td>
            <td>${esc(a.tenant)}</td>
            <td>${esc(a.type)}<br><span class="ow-muted">${esc(a.protocol)}</span></td>
            <td>${esc(a.trust)}</td>
            <td><span class="badge ${badgeFor(a.state)}">${esc(a.state)}</span></td>
            <td><code class="ow-code">${esc(a.availability)}</code></td>
          </tr>`
        )
        .join("")}</tbody></table></div>
      <div class="ow-actions" style="margin-top:14px;">
        <button type="button" class="ow-btn ow-btn-ghost" disabled title="Demonstration only — no backend mutation">Request Onboarding (Demo)</button>
        <button type="button" class="ow-btn ow-btn-ghost" disabled title="Demonstration only — no backend mutation">Suspend Access (Demo)</button>
        <button type="button" class="ow-btn ow-btn-ghost" disabled title="Demonstration only — no backend mutation">Decommission (Demo)</button>
      </div>
    </section>`;
  }

  _renderOrchestrationMonitor() {
    const wfState = this._f150 || {
      loading: false,
      error: null,
      templates: [],
      runs: [],
      selectedTemplate: null,
      selectedRun: null,
      submitting: false,
      lastSubmitResult: null,
    };
    const liveSection = `
      <div class="ow-panel" style="margin-bottom:14px;" data-testid="ow-f150-live-panel">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
          <div>
            <span class="ow-tag ow-tag-policy">Live PostgreSQL API</span>
            <strong>Reusable Workflow Catalogue &amp; Governed Runs</strong>
          </div>
          <button type="button" class="ow-btn ow-btn-secondary" data-action="f150-refresh" data-testid="ow-f150-refresh">Refresh Live Workflows</button>
        </div>
        ${wfState.loading ? `<div class="ow-muted" data-testid="ow-f150-loading">Loading workflow templates and runs...</div>` : ""}
        ${wfState.error ? `<div class="ow-banner ow-banner-danger" role="alert" data-testid="ow-f150-error">${esc(wfState.error)}</div>` : ""}
        ${wfState.lastSubmitResult ? `<div class="ow-banner ow-banner-info" role="status" data-testid="ow-f150-submit-result">Run <code class="ow-code">${esc(wfState.lastSubmitResult.run_id)}</code> created in state <strong>${esc(wfState.lastSubmitResult.state)}</strong></div>` : ""}
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:12px;">
          <div>
            <h4 style="margin:0 0 8px 0;">Workflow Templates (${wfState.templates.length})</h4>
            ${wfState.templates.length === 0 ? `<div class="ow-muted" data-testid="ow-f150-templates-empty">No live templates loaded.</div>` : wfState.templates.map((t) => `
              <div style="border:1px solid var(--border-subtle,var(--border-color));border-radius:8px;padding:10px;margin-bottom:8px;" data-testid="ow-f150-template-item">
                <div><strong>${esc(t.template_name)}</strong> <code class="ow-code">${esc(t.template_id)}@${esc(t.template_version)}</code></div>
                <div class="ow-muted" style="font-size:.78rem;">Status: ${esc(t.status)} · Scope: ${esc(t.tenant_id)} · Tasks: ${(t.tasks || []).length}</div>
                <div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap;">
                  <button type="button" class="ow-btn ow-btn-secondary" data-action="f150-select-template" data-template-id="${esc(t.template_id)}" data-template-version="${esc(t.template_version)}">Inspect</button>
                  ${t.status === "PUBLISHED" ? `<button type="button" class="ow-btn ow-btn-primary" ${wfState.submitting ? "disabled" : ""} data-action="f150-start-run" data-template-id="${esc(t.template_id)}" data-template-version="${esc(t.template_version)}">Start Run</button>` : ""}
                </div>
              </div>
            `).join("")}
          </div>
          <div>
            <h4 style="margin:0 0 8px 0;">Persisted Workflow Runs (${wfState.runs.length})</h4>
            ${wfState.runs.length === 0 ? `<div class="ow-muted" data-testid="ow-f150-runs-empty">No persisted runs yet.</div>` : wfState.runs.map((r) => `
              <div style="border:1px solid var(--border-subtle,var(--border-color));border-radius:8px;padding:10px;margin-bottom:8px;" data-testid="ow-f150-run-item">
                <div><code class="ow-code">${esc(r.run_id)}</code> · <strong>${esc(r.state)}</strong></div>
                <div class="ow-muted" style="font-size:.78rem;">${esc(r.template_id)}@${esc(r.template_version)} · Corr: ${esc(r.correlation_id)}</div>
                <div class="ow-muted" style="font-size:.75rem;">Tasks: ${(r.task_records || []).length} · Action Executed: ${r.action_executed ? "true" : "false"}</div>
              </div>
            `).join("")}
          </div>
        </div>
      </div>`;
    const runs = [
      {
        runId: "run-oro-demo-001",
        workflow: "oro.third_party_disruption v1.0.0",
        state: "WAITING_FOUR_EYES",
        started: "2026-12-12T22:00:00Z",
        duration: "4.2s",
        steps: [
          { agent: "agent:oro-intake", role: "Signal Intake", status: "COMPLETED", retry: "0/2", note: "Normalized vendor outage signal" },
          { agent: "agent:oro-impact", role: "Impact Analysis", status: "COMPLETED", retry: "0/2", note: "Assessed Tier-1 blast radius" },
          { agent: "agent:oro-policy", role: "Policy Check", status: "WAITING", retry: "0/2", note: "Awaiting independent Four-Eyes approval (RECOMMENDATION != ACTION)" },
        ],
      },
      {
        runId: "run-oro-demo-002",
        workflow: "oro.third_party_disruption v1.0.0",
        state: "DEGRADED_PARTIAL",
        started: "2026-12-12T21:45:00Z",
        duration: "10.0s",
        steps: [
          { agent: "agent:oro-intake", role: "Signal Intake", status: "COMPLETED", retry: "0/2", note: "Signal ingested" },
          { agent: "agent:oro-impact", role: "Impact Analysis", status: "FAILED", retry: "2/2 (Escalated)", note: "Timeout — degraded partial evidence" },
          { agent: "agent:oro-policy", role: "Policy Check", status: "BLOCKED", retry: "—", note: "Blocked pending upstream evidence" },
        ],
      },
    ];
    const stepBadge = (s) => (s === "COMPLETED" ? "badge-success" : s === "WAITING" ? "badge-warning" : "badge-danger");
    return `<section class="ow-panel" aria-label="Multi-Agent Orchestration and Run Monitor" data-testid="ow-ws-orchestration-panel">
      ${liveSection}
      <div class="ow-banner ow-banner-info" role="status" data-testid="ow-orch-synthetic-banner">
        <span class="ow-tag ow-tag-policy">Illustrative Synthetic Data</span>
        <strong>No Live Execution:</strong> <code>EAIOS_EXTERNAL_DISPATCH=0</code> — runs are illustrative only; no live agent dispatch or autonomous action occurs.
      </div>
      ${runs
        .map(
          (run) => `<div style="border:1px solid var(--border-subtle,var(--border-color));border-radius:10px;padding:14px;margin-bottom:12px;">
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
              <div><code class="ow-code">${esc(run.runId)}</code> · <strong>${esc(run.workflow)}</strong></div>
              <div class="ow-muted" style="font-size:.78rem;">State: <strong>${esc(run.state)}</strong> · Duration: ${esc(run.duration)}</div>
            </div>
            <div class="ow-table-wrap"><table class="ow-table"><thead><tr>
              <th scope="col">Agent</th><th scope="col">Responsibility</th><th scope="col">Step Status</th><th scope="col">Retry / Escalation</th><th scope="col">Evidence Note</th>
            </tr></thead><tbody>${run.steps
              .map(
                (st) => `<tr>
                  <td><code class="ow-code">${esc(st.agent)}</code></td>
                  <td>${esc(st.role)}</td>
                  <td><span class="badge ${stepBadge(st.status)}">${esc(st.status)}</span></td>
                  <td>${esc(st.retry)}</td>
                  <td>${esc(st.note)}</td>
                </tr>`
              )
              .join("")}</tbody></table></div>
          </div>`
        )
        .join("")}
    </section>`;
  }

  _renderGovernanceConsole() {
    const c = this._counts();
    const policies = [
      { id: "POL-01", name: "Four-Eyes Approval", scope: "ORO Decisions", status: "ENFORCED", evidence: "Verified (HTTP 403)" },
      { id: "POL-02", name: "Tenant Isolation (FORCE RLS)", scope: "PostgreSQL", status: "ENFORCED", evidence: "Verified (eaios_app_role)" },
      { id: "POL-03", name: "Workload Auth (RFC 8693)", scope: "External Agents", status: "ENFORCED", evidence: "Verified (principal_type=workload)" },
      { id: "POL-04", name: "mTLS Certificate Binding", scope: "WSO2 / Ingress", status: "ENFORCED", evidence: "Verified (cnf.x5t#S256)" },
      { id: "POL-05", name: "Token TTL & Audience", scope: "JWT", status: "ENFORCED", evidence: "TTL <= 300s, aud=eaios-external-agent" },
      { id: "POL-06", name: "External Dispatch Guardrail", scope: "Runtime", status: "FAIL-CLOSED", evidence: "EAIOS_EXTERNAL_DISPATCH=0" },
      { id: "POL-07", name: "Recommendation != Action", scope: "Workflows", status: "ENFORCED", evidence: "action_executed=false" },
    ];
    return `<section class="ow-panel" aria-label="Governance and Administration Console" data-testid="ow-ws-governance-panel">
      <div class="ow-banner ow-banner-info" role="status" data-testid="ow-gov-readonly-banner">
        <span class="ow-tag ow-tag-policy">Read-Only Governance</span>
        <strong>Non-Executable Console:</strong> Administrative mutations (role edits, user/workload provisioning, policy changes, dispatch) are disabled.
      </div>
      <h4 class="ow-section-h" style="margin-top:4px;">A. Governance Dashboard</h4>
      <div class="ow-guardrails">
        <div class="ow-guard"><span class="ow-tag ow-tag-live">Live Queue</span><strong>Pending Reviews:</strong> ${c.PENDING_APPROVAL} pending, ${c.APPROVED} approved, ${c.REJECTED} rejected</div>
        <div class="ow-guard"><span class="ow-tag ow-tag-policy">Synthetic</span><strong>Agent Inventory:</strong> 6 illustrative (1 Active, 1 Approved, 1 Pending, 1 Requested, 1 Suspended, 1 Decommissioned)</div>
        <div class="ow-guard"><span class="ow-tag ow-tag-policy">Policy</span><strong>Dispatch &amp; Exceptions:</strong> <code>EAIOS_EXTERNAL_DISPATCH=0</code> · 0 control exceptions</div>
      </div>
      <h4 class="ow-section-h">B. Identity &amp; Access Governance</h4>
      <dl class="ow-dl">
        <dt>Human BFF Identity</dt><dd>Keycloak OIDC + PKCE S256 (<code>OPERATOR</code> role, tenant-scoped). Cannot substitute for workload identity.</dd>
        <dt>Workload Identity</dt><dd>RFC 8693 token exchange (<code>principal_type=workload</code>, <code>(tenant_id, workload_id)</code>, mTLS <code>cnf.x5t#S256</code>).</dd>
        <dt>Database Role</dt><dd><code>eaios_app_role</code> (<code>rolsuper=false</code>, <code>rolbypassrls=false</code>, <code>FORCE ROW LEVEL SECURITY</code>).</dd>
      </dl>
      <h4 class="ow-section-h">C. Policy &amp; Control Catalogue</h4>
      <div class="ow-table-wrap"><table class="ow-table" data-testid="ow-gov-policies"><thead><tr>
        <th scope="col">ID</th><th scope="col">Control</th><th scope="col">Scope</th><th scope="col">Status</th><th scope="col">Evidence</th>
      </tr></thead><tbody>${policies
        .map((p) => `<tr><td><code class="ow-code">${esc(p.id)}</code></td><td>${esc(p.name)}</td><td>${esc(p.scope)}</td><td><span class="badge badge-success">${esc(p.status)}</span></td><td>${esc(p.evidence)}</td></tr>`)
        .join("")}</tbody></table></div>
      <h4 class="ow-section-h">D. Audit &amp; Evidence Explorer</h4>
      <div class="ow-banner ow-banner-info" role="status"><span class="ow-tag ow-tag-policy">Illustrative</span> Synthetic governance audit view: live ORO recommendations (${this.recommendations.length} loaded) and immutable Four-Eyes decisions (<code>action_executed=false</code>).</div>
      <h4 class="ow-section-h">E. Environment &amp; Configuration Governance</h4>
      <dl class="ow-dl" data-testid="ow-gov-env">
        <dt>Production Caddy</dt><dd><code class="ow-code">infra/caddy/Caddyfile.prod</code> (environment-specific)</dd>
        <dt>Staging Caddy</dt><dd><code class="ow-code">infra/caddy/Caddyfile.staging</code> (environment-specific)</dd>
        <dt>Parity Runbook</dt><dd><code class="ow-code">docs/operations/environment-parity-and-deployment.md</code></dd>
        <dt>Backend Baseline</dt><dd><code class="ow-code">b59e919a32b2548d0ee5ffd2ac8b306b81adc5dc</code> · <code class="ow-code">EAIOS_EXTERNAL_DISPATCH=0</code></dd>
      </dl>
      <h4 class="ow-section-h">F. Governance Evidence Export</h4>
      <div class="ow-card" data-testid="ow-gov-evidence-export" style="padding:14px;border:1px solid var(--ow-border,#2a3548);border-radius:8px;">
        <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;">
          <label style="display:flex;flex-direction:column;gap:4px;font-size:0.85rem;">
            Subject Type
            <select data-testid="ow-export-subject-type" id="ow-export-subject-type" class="ow-input">
              <option value="workflow_run">workflow_run</option>
              <option value="oro_recommendation">oro_recommendation</option>
              <option value="four_eyes_decision">four_eyes_decision</option>
              <option value="agent_lifecycle">agent_lifecycle</option>
            </select>
          </label>
          <label style="display:flex;flex-direction:column;gap:4px;font-size:0.85rem;flex:1;min-width:180px;">
            Record ID
            <input data-testid="ow-export-subject-id" id="ow-export-subject-id" class="ow-input" type="text" placeholder="e.g. run_id or agent_id" />
          </label>
          <label style="display:flex;flex-direction:column;gap:4px;font-size:0.85rem;">
            Format
            <select data-testid="ow-export-format" id="ow-export-format" class="ow-input">
              <option value="json">JSON</option>
              <option value="csv">CSV</option>
            </select>
          </label>
          <button type="button" class="btn btn-primary" data-testid="ow-export-submit" id="ow-export-submit">Generate &amp; Download Export</button>
        </div>
        <div data-testid="ow-export-status" id="ow-export-status" role="status" style="margin-top:10px;font-size:0.85rem;"></div>
      </div>
    </section>`;
  }

  render() {
    if (!this.root) return;
    this._ensureStyles();
    const hadModal = Boolean(this.root.querySelector(".ow-modal"));
    let main;
    if (this.workspace === "agents") {
      main = this._renderAgentLifecycle();
    } else if (this.workspace === "orchestration") {
      main = this._renderOrchestrationMonitor();
    } else if (this.workspace === "governance") {
      main = this._renderGovernanceConsole();
    } else if (this.workspace === "designer") {
      main = this._renderWorkflowDesigner();
    } else if (this.workspace === "observability") {
      main = this._renderAgentObservability();
    } else if (this.workspace === "policy") {
      main = this._renderPolicyIntelligence();
    } else if (this.workspace === "policy_gov") {
      main = this._renderPolicyGovernance();
    } else if (this.workspace === "trust") {
      main = this._renderAgentTrust();
    } else if (this.workspace === "lifecycle_intel") {
      main = this._renderLifecycleIntelligence();
    } else if (this.workspace === "gov_intel") {
      main = this._renderGovernanceIntelligence();
    } else if (this.workspace === "agent_gov") {
      main = this._renderAgentGovernance();
    } else if (this.workspace === "remediation_plan") {
      main = this._renderRemediationPlanning();
    } else if (this.sessionState === "authenticated") {
      main = `<div class="ow-grid ${this.selectedId ? "ow-has-selection" : ""}">${this._renderQueue()}${this._renderDetail()}</div>`;
    } else if (this.sessionState === "unknown") {
      main = `<div class="ow-panel"><div class="ow-state" role="status" data-testid="ow-session-loading">Verifying your session…</div></div>`;
    } else {
      const flash = this.flash ? `<div class="ow-banner ow-banner-${this.flash.type}" role="alert" data-testid="ow-flash">${this.flash.html}</div>` : "";
      main = `${flash}${this._renderSignIn()}`;
    }
    const isAuth = this.sessionState === "authenticated";
    this.root.innerHTML = isAuth
      ? `<div class="ow-shell" data-testid="ow-shell">${this._renderHeader()}${this._renderDiagnostics()}${this._renderGuardrails()}${this._renderWorkspaceNav()}${main}${this._renderModal()}</div>`
      : `<div class="ow-shell" data-testid="ow-shell">${this._renderHeader()}${main}${this._renderDiagnostics()}${this._renderGuardrails()}${this._renderWorkspaceNav()}${this._renderModal()}</div>`;
    const exportBtn = this.root.querySelector("#ow-export-submit");
    if (exportBtn) {
      exportBtn.addEventListener("click", () => this._handleGovernanceExport());
    }
    this._bindDesignerEvents();
    this._bindObservabilityEvents();
    this._bindPolicyGovernanceEvents();
    this._bindGovernanceIntelligenceEvents();
    this._bindAgentGovernanceEvents();
    this._bindRemediationPlanningEvents();
    this._bindAgentTrustEvents();
    this._bindLifecycleIntelligenceEvents();
    this._bindPolicyEvents();
    if (this.pendingDecision && !hadModal) {
      const btn = this.root.querySelector('[data-ow="confirm"]');
      if (btn) btn.focus();
    }
  }

  async _handleGovernanceExport() {
    const typeEl = this.root.querySelector("#ow-export-subject-type");
    const idEl = this.root.querySelector("#ow-export-subject-id");
    const fmtEl = this.root.querySelector("#ow-export-format");
    const statusEl = this.root.querySelector("#ow-export-status");
    if (!typeEl || !idEl || !fmtEl || !statusEl) return;
    const subject_type = typeEl.value;
    const subject_id = (idEl.value || "").trim();
    const format = fmtEl.value;
    if (!subject_id) {
      statusEl.innerHTML = `<span class="ow-banner ow-banner-warn" role="alert">Please enter a Record ID to export.</span>`;
      return;
    }
    statusEl.textContent = "Generating governance evidence export…";
    try {
      const base = this.baseUrl || resolveBaseUrl();
      const resp = await fetch(`${base}/api/v1/eaios/governance/evidence-export`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", "X-Requested-With": "TPRM-Portal" },
        body: JSON.stringify({ subject_type, subject_id, format }),
      });
      if (!resp.ok) {
        let detail = `HTTP ${resp.status}`;
        try { const err = await resp.json(); if (err && err.detail) detail = err.detail; } catch (_) {}
        statusEl.innerHTML = `<span class="ow-banner ow-banner-error" role="alert">Export failed: ${esc(detail)}</span>`;
        return;
      }
      const safeId = subject_id.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 64);
      const filename = `eaios-evidence-${subject_type}-${safeId}.${format}`;
      if (format === "csv") {
        const csvText = await resp.text();
        const blob = new Blob([csvText], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url; a.download = filename; a.click();
        URL.revokeObjectURL(url);
        statusEl.innerHTML = `<span class="ow-banner ow-banner-success">CSV export downloaded (${esc(filename)}).</span>`;
      } else {
        const data = await resp.json();
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url; a.download = filename; a.click();
        URL.revokeObjectURL(url);
        const m = data.manifest || {};
        const warn = m.incomplete_evidence ? ` <span class="ow-tag ow-tag-policy">Incomplete: ${esc((m.missing_evidence || []).join(", "))}</span>` : "";
        statusEl.innerHTML = `<span class="ow-banner ow-banner-success">JSON export downloaded (${esc(filename)}). Source SHA-256: <code class="ow-code">${esc(String(m.source_record_sha256 || "").slice(0, 12))}…</code> · Package SHA-256: <code class="ow-code">${esc(String(m.package_sha256 || "").slice(0, 12))}…</code>${warn}</span>`;
      }
    } catch (e) {
      statusEl.innerHTML = `<span class="ow-banner ow-banner-error" role="alert">Export error: ${esc(e && e.message ? e.message : "Network error")}</span>`;
    }
  }

  _ensureDesignerState() {
    if (!this.designerState) {
      this.designerState = {
        workflow_id: "wf-design-01",
        name: "New Governed Workflow",
        description: "Design-time workflow definition",
        version: "1.0.0",
        status: "DRAFT",
        nodes: [
          { node_id: "n1", node_type: "start", label: "Start", config: {} },
          { node_id: "n2", node_type: "agent_task", label: "Agent Triage", config: { capability: "triage.read_only" } },
          { node_id: "n3", node_type: "human_approval", label: "Four-Eyes Approval", config: { four_eyes: true } },
          { node_id: "n4", node_type: "end", label: "End", config: {} },
        ],
        edges: [
          { edge_id: "e1", from_node: "n1", to_node: "n2" },
          { edge_id: "e2", from_node: "n2", to_node: "n3" },
          { edge_id: "e3", from_node: "n3", to_node: "n4" },
        ],
        selectedNodeId: "n2",
        statusMessage: "",
      };
    }
    return this.designerState;
  }

  _renderWorkflowDesigner() {
    const d = this._ensureDesignerState();
    const sel = d.nodes.find((n) => n.node_id === d.selectedNodeId) || d.nodes[0];
    return `<section class="ow-panel" aria-label="Visual Workflow Designer" data-testid="ow-ws-designer-panel">
      <div class="ow-panel-head"><h3>Visual Workflow Designer</h3><span class="ow-tag ow-tag-policy">${esc(d.status)} · v${esc(d.version)}</span></div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px;">
        <input id="ow-des-id" data-testid="ow-des-id" class="ow-input" value="${esc(d.workflow_id)}" placeholder="workflow_id" />
        <input id="ow-des-name" data-testid="ow-des-name" class="ow-input" value="${esc(d.name)}" placeholder="Workflow Name" style="flex:1;min-width:160px;" />
        <input id="ow-des-ver" data-testid="ow-des-ver" class="ow-input" value="${esc(d.version)}" placeholder="1.0.0" style="width:80px;" />
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px;" data-testid="ow-des-palette">
        ${["start","agent_task","workflow_ref","conditional","human_approval","evidence_collect","end"].map((t) => `<button type="button" class="btn" data-des-add="${t}">+ ${t}</button>`).join("")}
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:12px;">
        <div style="flex:2;min-width:240px;border:1px solid var(--ow-border,#2a3548);border-radius:8px;padding:10px;" data-testid="ow-des-canvas">
          <h4 class="ow-section-h" style="margin-top:0;">Canvas (${d.nodes.length} nodes, ${d.edges.length} edges)</h4>
          <div style="display:flex;flex-wrap:wrap;gap:8px;">
            ${d.nodes.map((n) => `<button type="button" class="btn ${n.node_id === d.selectedNodeId ? "btn-primary" : ""}" data-des-sel="${esc(n.node_id)}">${esc(n.node_id)}: ${esc(n.label)} (${esc(n.node_type)})</button>`).join("")}
          </div>
        </div>
        <div style="flex:1;min-width:220px;border:1px solid var(--ow-border,#2a3548);border-radius:8px;padding:10px;" data-testid="ow-des-props">
          <h4 class="ow-section-h" style="margin-top:0;">Node Properties</h4>
          ${sel ? `<div><code class="ow-code">${esc(sel.node_id)}</code> (${esc(sel.node_type)})</div><input id="ow-des-node-label" class="ow-input" style="margin-top:6px;width:100%;" value="${esc(sel.label)}" />` : "No node selected"}
        </div>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:12px;">
        <button type="button" class="btn" id="ow-des-validate" data-testid="ow-des-validate">Validate</button>
        <button type="button" class="btn" id="ow-des-save" data-testid="ow-des-save">Save Draft</button>
        <button type="button" class="btn" id="ow-des-preview" data-testid="ow-des-preview">Preview (Read-Only)</button>
        <button type="button" class="btn btn-primary" id="ow-des-publish" data-testid="ow-des-publish">Publish</button>
      </div>
      <div id="ow-des-status" data-testid="ow-des-status" role="status" style="margin-top:10px;font-size:0.85rem;">${esc(d.statusMessage)}</div>
    </section>`;
  }

  _bindDesignerEvents() {
    if (this.workspace !== "designer") return;
    const d = this._ensureDesignerState();
    this.root.querySelectorAll("[data-des-add]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const t = btn.getAttribute("data-des-add");
        const id = `n${d.nodes.length + 1}`;
        d.nodes.push({ node_id: id, node_type: t, label: t, config: t === "agent_task" ? { capability: "triage.read_only" } : t === "workflow_ref" ? { template_id: "oro.third_party_disruption" } : {} });
        d.selectedNodeId = id;
        this.render();
      });
    });
    this.root.querySelectorAll("[data-des-sel]").forEach((btn) => {
      btn.addEventListener("click", () => { d.selectedNodeId = btn.getAttribute("data-des-sel"); this.render(); });
    });
    const lbl = this.root.querySelector("#ow-des-node-label");
    if (lbl) lbl.addEventListener("change", () => {
      const sel = d.nodes.find((n) => n.node_id === d.selectedNodeId);
      if (sel) sel.label = lbl.value;
    });
    const callDes = async (path, body) => {
      const base = this.baseUrl || resolveBaseUrl();
      const r = await fetch(`${base}/api/v1/eaios/workflow-designer/${path}`, {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json", "X-Requested-With": "TPRM-Portal" },
        body: JSON.stringify(body),
      });
      const data = await r.json();
      return { ok: r.ok, status: r.status, data };
    };
    const payload = () => ({ workflow_id: d.workflow_id, name: d.name, description: d.description, version: d.version, nodes: d.nodes, edges: d.edges });
    const valBtn = this.root.querySelector("#ow-des-validate");
    if (valBtn) valBtn.addEventListener("click", async () => {
      const res = await callDes("validate", payload());
      d.statusMessage = res.data.valid ? "Validation PASSED (0 errors)." : `Validation FAILED: ${(res.data.errors || []).map((e) => e.message).join("; ")}`;
      this.render();
    });
    const saveBtn = this.root.querySelector("#ow-des-save");
    if (saveBtn) saveBtn.addEventListener("click", async () => {
      const res = await callDes("drafts", payload());
      d.statusMessage = res.ok ? `Draft saved (${res.data.workflow_id}@${res.data.version}).` : `Save failed: ${res.data.detail || res.status}`;
      this.render();
    });
    const prevBtn = this.root.querySelector("#ow-des-preview");
    if (prevBtn) prevBtn.addEventListener("click", async () => {
      const res = await callDes("preview", payload());
      d.statusMessage = res.ok ? `Read-only preview: ${res.data.node_count} nodes, ${res.data.edge_count} edges, executed=${res.data.executed}.` : `Preview failed: ${res.status}`;
      this.render();
    });
    const pubBtn = this.root.querySelector("#ow-des-publish");
    if (pubBtn) pubBtn.addEventListener("click", async () => {
      const res = await callDes("publish", { workflow_id: d.workflow_id, version: d.version });
      if (res.ok) d.status = "PUBLISHED";
      d.statusMessage = res.ok ? `Published ${res.data.workflow_id}@${res.data.version} (immutable).` : `Publish failed: ${res.data.detail || res.status}`;
      this.render();
    });
  }

  _renderAgentObservability() {
    const items = this.observabilityItems || [];
    const filter = this.observabilityFilter || "";
    return `<section class="ow-panel" aria-label="Agent Observability" data-testid="ow-ws-observability-panel">
      <div class="ow-panel-head"><h3>Agent Observability</h3><span class="ow-tag ow-tag-policy">Read-Only · Operational Visibility</span></div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px;">
        <input id="ow-obs-corr" data-testid="ow-obs-corr" class="ow-input" value="${esc(filter)}" placeholder="Filter by correlation_id" style="flex:1;min-width:180px;" />
        <button type="button" class="btn btn-primary" id="ow-obs-refresh" data-testid="ow-obs-refresh">Load Traces</button>
      </div>
      <div data-testid="ow-obs-list">
        ${items.length === 0 ? `<div class="ow-banner ow-banner-info" role="status">No correlated execution traces loaded. Click Load Traces.</div>` : items.map((t) => `
          <div class="ow-card" style="padding:10px;border:1px solid var(--ow-border,#2a3548);border-radius:8px;margin-bottom:8px;">
            <div><code class="ow-code">${esc(t.correlation_id)}</code> · <strong>${esc(t.workflow_id || "")}</strong> · Status: <span class="badge">${esc(t.workflow_status)}</span></div>
            <div style="font-size:0.82rem;margin-top:4px;">Event: <code class="ow-code">${esc(t.event_id)}</code> · Invocation: <code class="ow-code">${esc(t.invocation_status)}</code> · Approval: <code class="ow-code">${esc(t.approval_status)}</code> · action_executed=${esc(String(t.action_executed))}</div>
          </div>`).join("")}
      </div>
    </section>`;
  }

  _bindObservabilityEvents() {
    if (this.workspace !== "observability") return;
    const btn = this.root.querySelector("#ow-obs-refresh");
    if (btn) btn.addEventListener("click", async () => {
      const inp = this.root.querySelector("#ow-obs-corr");
      this.observabilityFilter = inp ? inp.value.trim() : "";
      const base = this.baseUrl || resolveBaseUrl();
      const qs = this.observabilityFilter ? `?correlation_id=${encodeURIComponent(this.observabilityFilter)}` : "";
      const r = await fetch(`${base}/api/v1/eaios/observability/agents${qs}`, { credentials: "include" });
      if (r.ok) {
        const data = await r.json();
        this.observabilityItems = data.items || [];
      }
      this.render();
    });
  }

  _renderPolicyIntelligence() {
    const res = this.policyResult;
    return `<section class="ow-panel" aria-label="Policy Intelligence" data-testid="ow-ws-policy-panel">
      <div class="ow-panel-head"><h3>Policy Intelligence</h3><span class="ow-tag ow-tag-policy">Read-Only Simulation</span></div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px;">
        <select id="ow-pol-id" data-testid="ow-pol-id" class="ow-input">
          <option value="eaios.hitl.four_eyes">eaios.hitl.four_eyes@1.0.0</option>
          <option value="eaios.dispatch.fail_closed">eaios.dispatch.fail_closed@1.0.0</option>
        </select>
        <input id="ow-pol-res" data-testid="ow-pol-res" class="ow-input" value="run-1" placeholder="resource_id" style="flex:1;min-width:140px;" />
        <button type="button" class="btn btn-primary" id="ow-pol-sim" data-testid="ow-pol-sim">Simulate Policy</button>
        <button type="button" class="ow-btn" id="ow-pol-eval" data-testid="ow-pol-eval">Evaluate &amp; Persist</button>
        <button type="button" class="ow-btn" id="ow-pol-get" data-testid="ow-pol-get">Retrieve Decision</button>
      </div>
      <div id="ow-pol-out" data-testid="ow-pol-out">
        ${res ? `<div class="ow-card" style="padding:10px;border:1px solid var(--ow-border,#2a3548);border-radius:8px;">
          <div><strong>${esc(res.decision)}</strong> · <code class="ow-code">${esc(res.policy_id)}@${esc(res.policy_version)}</code> · id=<code class="ow-code" data-testid="ow-pol-dec-id">${esc(res.decision_id || "")}</code> · action_executed=${esc(String(res.action_executed))}</div>
          <div style="font-size:0.85rem;margin-top:4px;">${esc(res.explanation)}</div>
          <div style="font-size:0.8rem;margin-top:4px;">Reason Codes: <code class="ow-code">${esc((res.reason_codes || []).join(", "))}</code></div>
        </div>` : `<div class="ow-banner ow-banner-info" role="status">Run a read-only policy simulation to inspect structured explanations.</div>`}
      </div>
    </section>`;
  }

  _bindPolicyEvents() {
    if (this.workspace !== "policy") return;
    const base = this.baseUrl || resolveBaseUrl();
    const runEval = async (endpoint) => {
      const pid = (this.root.querySelector("#ow-pol-id") || {}).value || "eaios.hitl.four_eyes";
      const rid = ((this.root.querySelector("#ow-pol-res") || {}).value || "run-1").trim();
      const r = await fetch(`${base}/api/v1/eaios/policy/${endpoint}`, {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json", "X-Requested-With": "TPRM-Portal" },
        body: JSON.stringify({
          policy_id: pid, policy_version: "1.0.0",
          subject_type: "agent", subject_id: "current",
          resource_type: "workflow_run", resource_id: rid,
          context: { require_hitl: true },
        }),
      });
      if (r.ok) this.policyResult = await r.json();
      this.render();
    };
    const simBtn = this.root.querySelector("#ow-pol-sim");
    if (simBtn) simBtn.addEventListener("click", () => runEval("simulate"));
    const evalBtn = this.root.querySelector("#ow-pol-eval");
    if (evalBtn) evalBtn.addEventListener("click", () => runEval("evaluate"));
    const getBtn = this.root.querySelector("#ow-pol-get");
    if (getBtn) getBtn.addEventListener("click", async () => {
      const decId = this.policyResult && this.policyResult.decision_id;
      if (!decId) return;
      const r = await fetch(`${base}/api/v1/eaios/policy/decisions/${encodeURIComponent(decId)}`, {
        credentials: "include", headers: { "X-Requested-With": "TPRM-Portal" },
      });
      if (r.ok) this.policyResult = await r.json();
      this.render();
    });
  }

  _renderPolicyGovernance() {
    const items = this.policyGovList || [];
    const rows = items.map((p) => {
      const st = p.state || p.status || "DRAFT";
      const isPub = st === "PUBLISHED";
      return `<div class="ow-card" data-testid="ow-pg-item-${esc(p.policy_id)}" style="padding:10px;border:1px solid #d0d7de;border-radius:8px;margin-bottom:8px;">
        <div><strong>${esc(p.policy_id)}@${esc(p.version)}</strong> · State: <code>${esc(st)}</code> ${isPub ? "· <em>Immutable</em>" : ""}</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;">
          ${st === "DRAFT" ? `<button type="button" class="ow-btn" data-pg-act="validate" data-pg-id="${esc(p.policy_id)}" data-pg-ver="${esc(p.version)}">Validate</button>` : ""}
          ${st === "VALIDATED" ? `<button type="button" class="ow-btn" data-pg-act="submit" data-pg-id="${esc(p.policy_id)}" data-pg-ver="${esc(p.version)}">Submit</button>` : ""}
          ${st === "PENDING_APPROVAL" ? `<button type="button" class="ow-btn" data-pg-act="approve" data-pg-id="${esc(p.policy_id)}" data-pg-ver="${esc(p.version)}">Approve (Four-Eyes)</button>` : ""}
          ${st === "APPROVED" ? `<button type="button" class="ow-btn" data-pg-act="publish" data-pg-id="${esc(p.policy_id)}" data-pg-ver="${esc(p.version)}">Publish</button>` : ""}
        </div>
      </div>`;
    }).join("");
    return `<section class="ow-panel" aria-label="Policy Governance" data-testid="ow-ws-policy_gov-panel">
      <div class="ow-panel-head"><h3>Policy Governance</h3><span class="ow-tag">Four-Eyes Lifecycle</span></div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px;">
        <input id="ow-pg-pid" data-testid="ow-pg-pid" class="ow-input" value="pol-wb-1" placeholder="policy_id" />
        <button type="button" class="ow-btn" id="ow-pg-create" data-testid="ow-pg-create">Create Draft</button>
        <button type="button" class="ow-btn" id="ow-pg-refresh" data-testid="ow-pg-refresh">Refresh Policies</button>
      </div>
      ${this.policyGovError ? `<div class="ow-banner ow-banner-error" role="alert">${esc(this.policyGovError)}</div>` : ""}
      <div data-testid="ow-pg-list">${items.length ? rows : '<p class="ow-muted">No persisted policy versions loaded. Click Refresh Policies or Create Draft.</p>'}</div>
    </section>`;
  }

  _bindPolicyGovernanceEvents() {
    if (this.workspace !== "policy_gov") return;
    const base = this.baseUrl || resolveBaseUrl();
    const refresh = async () => {
      const r = await fetch(`${base}/api/v1/eaios/policy/governance/policies`, { credentials: "include", headers: { "X-Requested-With": "TPRM-Portal" } });
      if (r.ok) this.policyGovList = await r.json();
      this.render();
    };
    const refBtn = this.root.querySelector("#ow-pg-refresh");
    if (refBtn) refBtn.addEventListener("click", refresh);
    const crBtn = this.root.querySelector("#ow-pg-create");
    if (crBtn) crBtn.addEventListener("click", async () => {
      const pid = ((this.root.querySelector("#ow-pg-pid") || {}).value || "pol-wb-1").trim();
      const r = await fetch(`${base}/api/v1/eaios/policy/governance/drafts`, {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json", "X-Requested-With": "TPRM-Portal" },
        body: JSON.stringify({ policy_id: pid, version: "1.0.0", name: pid, rules: { allow: false } }),
      });
      this.policyGovError = r.ok ? null : `Draft failed (HTTP ${r.status})`;
      await refresh();
    });
    this.root.querySelectorAll("[data-pg-act]").forEach((b) => {
      b.addEventListener("click", async () => {
        const act = b.getAttribute("data-pg-act");
        const pid = b.getAttribute("data-pg-id");
        const ver = b.getAttribute("data-pg-ver");
        const r = await fetch(`${base}/api/v1/eaios/policy/governance/${encodeURIComponent(pid)}/${encodeURIComponent(ver)}/${act}`, {
          method: "POST", credentials: "include",
          headers: { "Content-Type": "application/json", "X-Requested-With": "TPRM-Portal" },
          body: "{}",
        });
        this.policyGovError = r.ok ? null : `Transition ${act} denied (HTTP ${r.status})`;
        await refresh();
      });
    });
  }

  _renderAgentTrust() {
    const items = this.trustProfilesList || [];
    const rows = items.map((p) => `<div class="ow-card" data-testid="ow-tr-item-${esc(p.agent_id)}" style="padding:10px;border:1px solid #d0d7de;border-radius:8px;margin-bottom:8px;">
      <div><strong>${esc(p.agent_id)}@${esc(p.agent_version)}</strong> · Cert: <code>${esc(p.certification_status || "DRAFT")}</code> · execution_authorised=false</div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;">
        ${p.certification_status === "DRAFT" ? `<button type="button" class="ow-btn" data-tr-act="assess" data-tr-id="${esc(p.agent_id)}">Assess</button>` : ""}
        ${p.certification_status === "ASSESSED" ? `<button type="button" class="ow-btn" data-tr-act="submit" data-tr-id="${esc(p.agent_id)}">Submit</button>` : ""}
      </div>
    </div>`).join("");
    return `<section class="ow-panel" aria-label="Agent Trust Governance" data-testid="ow-ws-trust-panel">
      <div class="ow-panel-head"><h3>Agent Trust Governance</h3><span class="ow-tag">8-Dimension Assurance</span></div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px;">
        <input id="ow-tr-aid" data-testid="ow-tr-aid" class="ow-input" value="ag-wb-1" placeholder="agent_id" />
        <button type="button" class="ow-btn" id="ow-tr-create" data-testid="ow-tr-create">Create Profile</button>
        <button type="button" class="ow-btn" id="ow-tr-refresh" data-testid="ow-tr-refresh">Refresh Profiles</button>
      </div>
      ${this.trustError ? `<div class="ow-banner ow-banner-error" role="alert">${esc(this.trustError)}</div>` : ""}
      <div data-testid="ow-tr-list">${items.length ? rows : '<p class="ow-muted">No trust profiles loaded. Click Refresh Profiles or Create Profile.</p>'}</div>
    </section>`;
  }

  _bindAgentTrustEvents() {
    if (this.workspace !== "trust") return;
    const base = this.baseUrl || resolveBaseUrl();
    const refresh = async () => {
      const r = await fetch(`${base}/api/v1/eaios/agents/trust/profiles`, { credentials: "include", headers: { "X-Requested-With": "TPRM-Portal" } });
      if (r.ok) this.trustProfilesList = await r.json();
      this.render();
    };
    const refBtn = this.root.querySelector("#ow-tr-refresh");
    if (refBtn) refBtn.addEventListener("click", refresh);
    const crBtn = this.root.querySelector("#ow-tr-create");
    if (crBtn) crBtn.addEventListener("click", async () => {
      const aid = ((this.root.querySelector("#ow-tr-aid") || {}).value || "ag-wb-1").trim();
      const r = await fetch(`${base}/api/v1/eaios/agents/trust/profiles`, {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json", "X-Requested-With": "TPRM-Portal" },
        body: JSON.stringify({ agent_id: aid, agent_version: "1.0.0", workload_id: `${aid}-wl` }),
      });
      this.trustError = r.ok ? null : `Create profile failed (HTTP ${r.status})`;
      await refresh();
    });
    this.root.querySelectorAll("[data-tr-act]").forEach((b) => {
      b.addEventListener("click", async () => {
        const act = b.getAttribute("data-tr-act");
        const aid = b.getAttribute("data-tr-id");
        const r = await fetch(`${base}/api/v1/eaios/agents/trust/${encodeURIComponent(aid)}/${act}`, {
          method: "POST", credentials: "include",
          headers: { "Content-Type": "application/json", "X-Requested-With": "TPRM-Portal" },
          body: "{}",
        });
        this.trustError = r.ok ? null : `Action ${act} denied (HTTP ${r.status})`;
        await refresh();
      });
    });
  }

  _renderLifecycleIntelligence() {
    const items = (this.lifecycleIntelData && this.lifecycleIntelData.items) || [];
    const cards = items
      .map((item) => {
        const lc = item.lifecycle || {};
        const tr = item.trust || {};
        const dr = item.drift || {};
        const po = item.policy || {};
        const ob = item.observability || {};
        const ec = item.evidence_correlation || {};
        const ov = item.overall_intelligence || {};
        const risks = item.risk_indicators || [];
        const evItems = ec.evidence_items || [];
        return `<article class="ow-card" data-testid="ow-li-agent-${esc(item.agent_id)}" style="border:1px solid #d0d7de;border-radius:8px;padding:12px;margin-bottom:12px;">
          <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;">
            <strong>${esc(item.agent_id)}</strong>
            <span>Lifecycle: <code>${esc(lc.status || "EVIDENCE_UNAVAILABLE")}</code> | Cert: <code>${esc(tr.certification_status || "EVIDENCE_UNAVAILABLE")}</code></span>
          </div>
          <p class="ow-muted">Timeline events: ${esc(String((lc.history || []).length))} (${esc(lc.evidence_status || "EVIDENCE_UNAVAILABLE")}) | Drift: <code>${esc(dr.drift_status || "INSUFFICIENT_EVIDENCE")}</code> | Policy: <code>${esc(po.status || "EVIDENCE_UNAVAILABLE")}</code> (${esc(po.freshness || "UNKNOWN")}) | Observability: <code>${esc(ob.event_stage || ob.status || "NOT_CORRELATED")}</code> (exec_confirmed=${ob.execution_confirmed ? "true" : "false"})</p>
          <p class="ow-muted">Correlated evidence items: ${esc(String(evItems.length))} ${ec.ambiguity_detected ? "| <strong>AMBIGUITY DETECTED</strong>" : ""} | Evidence complete: ${ov.evidence_complete ? "Yes" : "No"} ${ov.blocking_conditions && ov.blocking_conditions.length ? `| Gaps: ${esc(ov.blocking_conditions.join(", "))}` : ""}</p>
          <div style="display:grid;gap:6px;margin-top:8px;">
            ${risks
              .map(
                (r) =>
                  `<div class="ow-risk-item" data-severity="${esc(r.severity)}" style="padding:6px 8px;border-left:3px solid #6e7781;background:#f6f8fa;">
                    <strong>[${esc(r.severity)}] ${esc(r.category)}</strong>: ${esc(r.explanation)}
                    <div class="ow-muted">Follow-up (advisory): ${esc(r.recommended_followup || "None")}</div>
                  </div>`
              )
              .join("")}
          </div>
        </article>`;
      })
      .join("");

    return `<section class="ow-panel" aria-label="Agent Lifecycle Intelligence" data-testid="ow-ws-lifecycle-intel-panel">
      <div class="ow-panel-head"><h3>Agent Lifecycle Intelligence</h3><span class="ow-tag">Read-Only | No Automated Remediation</span></div>
      <p class="ow-muted">Tenant-scoped, evidence-backed lifecycle, assurance, drift, policy posture, and explainable risk indicators (<code>execution_authorised=false</code>).</p>
      <div style="margin:10px 0;"><button type="button" class="ow-btn" id="ow-li-refresh" data-testid="ow-li-refresh">Load Lifecycle Intelligence</button></div>
      <div data-testid="ow-li-results">${items.length ? cards : '<p class="ow-muted">Click "Load Lifecycle Intelligence" to fetch tenant-scoped agent intelligence.</p>'}</div>
    </section>`;
  }

  _bindLifecycleIntelligenceEvents() {
    const btn = this.root.querySelector("#ow-li-refresh");
    if (!btn) return;
    btn.addEventListener("click", async () => {
      const r = await fetch(`${this.baseUrl}/api/v1/eaios/agents/intelligence`, {
        credentials: "include",
        headers: { "X-Requested-With": "TPRM-Portal" },
      });
      if (r.ok) this.lifecycleIntelData = await r.json();
      this.render();
    });
  }

  _renderGovernanceJourneyBar(activeStage) {
    const ctx = this.governanceContext || {};
    const stages = [
      { id: "governance_intel", label: "1. Governance Intelligence", ws: "governance_intel" },
      { id: "decision_intel", label: "2. Decision Intelligence", ws: "governance_intel" },
      { id: "remediation_plan", label: "3. Remediation Planning", ws: "remediation_plan" },
      { id: "remediation_track", label: "4. Remediation Tracking", ws: "remediation_plan" },
    ];
    const ctxParts = [];
    if (ctx.assessmentId) ctxParts.push(`Assessment: <code>${esc(ctx.assessmentId)}</code>`);
    if (ctx.planId) ctxParts.push(`Plan: <code>${esc(ctx.planId)}</code>`);
    if (ctx.trackingId) ctxParts.push(`Tracking: <code>${esc(ctx.trackingId)}</code>`);
    return `<nav class="ow-journey-bar" aria-label="Enterprise Governance Journey" data-testid="ow-governance-journey-bar" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:12px;padding:8px 12px;border:1px solid rgba(148,163,184,0.25);border-radius:8px;">
      ${stages.map((s) => `<button type="button" class="ow-btn ow-journey-step${activeStage === s.id ? " ow-btn-primary" : ""}" data-journey-ws="${s.ws}" data-journey-stage="${s.id}" data-testid="ow-journey-step-${s.id}" aria-current="${activeStage === s.id ? "step" : "false"}">${esc(s.label)}</button>`).join("")}
      ${ctxParts.length ? `<span class="ow-muted" data-testid="ow-journey-context" style="margin-left:auto;font-size:0.85em;">${ctxParts.join(" · ")}</span>` : ""}
    </nav>`;
  }

  _renderGovernanceIntelligence() {
    const d = this.govIntelData || null;
    if (d && d.assessment_id) {
      this.governanceContext = { ...(this.governanceContext || {}), assessmentId: d.assessment_id };
    }
    const dims = d && d.dimensions ? Object.entries(d.dimensions) : [];
    const findings = d && Array.isArray(d.findings) ? d.findings : [];
    const attention = d && Array.isArray(d.attention_items) ? d.attention_items : [];
    const body = !d
      ? `<p class="ow-muted" data-testid="ow-gov-intel-empty">Click "Load Posture" to aggregate tenant-scoped governance intelligence.</p>`
      : `<div class="ow-summary" data-testid="ow-gov-intel-summary">
           <div><strong>Assessment ID:</strong> <code>${esc(d.assessment_id)}</code></div>
           <div><strong>Overall Posture:</strong> <span class="ow-badge" data-testid="ow-gov-intel-posture">${esc(d.overall_posture)}</span></div>
           <div><strong>Read-Only:</strong> ${d.read_only ? "true" : "false"} | <strong>Action Executed:</strong> ${d.action_executed ? "true" : "false"}</div>
         </div>
         <h3>Dimensions (7)</h3>
         <ul class="ow-list" data-testid="ow-gov-intel-dimensions">
           ${dims.map(([k, v]) => `<li><strong>${esc(k)}</strong>: <span>${esc(v.state)}</span></li>`).join("")}
         </ul>
         <h3>Attention Items (${attention.length})</h3>
         <ul class="ow-list" data-testid="ow-gov-intel-attention">
           ${attention.length ? attention.map((a) => `<li>[${esc(a.category)}] ${esc(a.id)} — ${esc(a.status)}: ${esc(a.reason)}</li>`).join("") : "<li>None</li>"}
         </ul>
         <h3>Findings (${findings.length})</h3>
         <ul class="ow-list" data-testid="ow-gov-intel-findings">
           ${findings.length ? findings.map((f) => `<li>[${esc(f.severity)}] ${esc(f.code)}: ${esc(f.message)}</li>`).join("") : "<li>None</li>"}
         </ul>`;
    return `<section class="ow-panel" aria-label="Enterprise Governance Intelligence" data-testid="ow-ws-gov-intel-panel">
      ${this._renderGovernanceJourneyBar(this.activeJourneyStage === "decision_intel" ? "decision_intel" : "governance_intel")}
      <div class="ow-panel-header">
        <h2>Enterprise Governance Intelligence</h2>
        <div>
          <button type="button" class="ow-btn ow-btn-primary" id="ow-gov-intel-load" data-testid="ow-gov-intel-load">Load Posture</button>
          <button type="button" class="ow-btn" id="ow-gov-trends-load" data-testid="ow-gov-trends-load">Load Trends</button>
        </div>
      </div>
      ${body}
      ${this._renderGovernanceLineage()}
      ${this._renderGovernanceTrends()}
    </section>`;
  }

  _renderGovernanceLineage() {
    const l = this.govLineageData || null;
    if (!this.govIntelData) return "";
    const btn = `<button type="button" class="ow-btn" id="ow-gov-lineage-load" data-testid="ow-gov-lineage-load">Inspect Lineage</button>`;
    if (!l) {
      return `<div class="ow-subsection" data-testid="ow-gov-lineage-empty"><h3>Evidence Lineage</h3>${btn}</div>`;
    }
    const dims = Array.isArray(l.dimensions) ? l.dimensions : [];
    return `<div class="ow-subsection" data-testid="ow-gov-lineage-panel">
      <h3>Evidence Lineage</h3>${btn}
      <ul class="ow-list" data-testid="ow-gov-lineage-list">
        ${dims.map((d) => `<li><details><summary><strong>${esc(d.dimension_id)}</strong> — ${esc(d.status)} (${esc(d.evidence_availability)})</summary><div>${esc(d.explanation)} | Source: ${esc(d.source_type)} | Hash: <code>${esc(d.reference_hash)}</code>${d.unavailable_reason ? ` | Reason: ${esc(d.unavailable_reason)}` : ""}</div></details></li>`).join("")}
      </ul>
    </div>`;
  }

  _renderGovernanceTrends() {
    const t = this.govTrendsData || null;
    if (!t) {
      return `<div class="ow-subsection" data-testid="ow-gov-trends-empty"><h3>Governance Trends</h3><p class="ow-muted">Click "Load Trends" to compare current posture against historical baseline.</p></div>`;
    }
    const changes = t.dimension_changes ? Object.entries(t.dimension_changes) : [];
    return `<div class="ow-subsection" data-testid="ow-gov-trends-summary">
      <h3>Governance Trends</h3>
      <div><strong>Overall Change:</strong> <span class="ow-badge" data-testid="ow-gov-trends-overall">${esc(t.overall_change)}</span> | <strong>Confidence:</strong> ${esc(t.confidence)} | <strong>History Source:</strong> ${esc(t.history_source)}</div>
      <div><strong>Current:</strong> ${esc(t.current_posture)} | <strong>Baseline:</strong> ${esc(t.baseline_posture || "UNAVAILABLE")} | <strong>Freshness:</strong> ${esc(t.evidence_freshness)}</div>
      <ul class="ow-list" data-testid="ow-gov-trends-dimensions">
        ${changes.map(([k, v]) => `<li><strong>${esc(k)}</strong>: <span>${esc(v.classification)}</span> — ${esc(v.reason)}</li>`).join("")}
      </ul>
    </div>`;
  }

  _bindGovernanceIntelligenceEvents() {
    const btn = this.root.querySelector("#ow-gov-intel-load");
    if (btn) {
      btn.addEventListener("click", async () => {
        const r = await fetch(`${this.baseUrl}/api/v1/eaios/governance/intelligence`, {
          credentials: "include",
          headers: { "X-Requested-With": "TPRM-Portal" },
        });
        if (r.ok) this.govIntelData = await r.json();
        this.render();
      });
    }
    const tbtn = this.root.querySelector("#ow-gov-trends-load");
    if (tbtn) {
      tbtn.addEventListener("click", async () => {
        const r = await fetch(`${this.baseUrl}/api/v1/eaios/governance/intelligence/trends`, {
          credentials: "include",
          headers: { "X-Requested-With": "TPRM-Portal" },
        });
        if (r.ok) this.govTrendsData = await r.json();
        this.render();
      });
    }
    const lbtn = this.root.querySelector("#ow-gov-lineage-load");
    if (lbtn && this.govIntelData && this.govIntelData.assessment_id) {
      lbtn.addEventListener("click", async () => {
        const r = await fetch(`${this.baseUrl}/api/v1/eaios/governance/intelligence/${encodeURIComponent(this.govIntelData.assessment_id)}/lineage`, {
          credentials: "include",
          headers: { "X-Requested-With": "TPRM-Portal" },
        });
        if (r.ok) this.govLineageData = await r.json();
        this.render();
      });
    }
  }

  _renderAgentGovernance() {
    const d = this.agentGovData || null;
    const dims = d && d.dimensions ? Object.entries(d.dimensions) : [];
    const body = !d
      ? `<p class="ow-muted" data-testid="ow-agent-gov-empty">Enter an Agent ID and click "Load Agent Governance" to inspect its unified posture.</p>`
      : `<div class="ow-summary" data-testid="ow-agent-gov-summary">
           <div><strong>Agent ID:</strong> <code>${esc(d.agent_id)}</code> | <strong>Read-Only:</strong> ${d.read_only ? "true" : "false"} | <strong>Action Executed:</strong> ${d.action_executed ? "true" : "false"}</div>
         </div>
         <ul class="ow-list" data-testid="ow-agent-gov-dimensions">
           ${dims.map(([k, v]) => `<li><strong>${esc(k)}</strong>: <span>${esc(v.status)}</span> (${esc(v.availability)}) — ${esc(v.explanation)}</li>`).join("")}
         </ul>`;
    return `<section class="ow-panel" aria-label="Agent Governance Control Plane" data-testid="ow-ws-agent-gov-panel">
      <div class="ow-panel-header">
        <h2>Agent Governance Control Plane</h2>
        <div>
          <input type="text" id="ow-agent-gov-id" data-testid="ow-agent-gov-id" placeholder="Agent ID" value="${esc(this.agentGovId || "")}" />
          <button type="button" class="ow-btn ow-btn-primary" id="ow-agent-gov-load" data-testid="ow-agent-gov-load">Load Agent Governance</button>
        </div>
      </div>
      ${body}
      ${this._renderAgentReadiness()}
      ${this._renderAgentPortfolio()}
      ${this._renderDecisionIntelligence()}
    </section>`;
  }

  _renderDecisionIntelligence() {
    const d = this.decisionIntelData || null;
    const btn = `<button type="button" class="ow-btn" id="ow-agent-di-load" data-testid="ow-agent-di-load">Load Decision Intelligence</button>`;
    if (!d) {
      return `<div class="ow-subsection" data-testid="ow-agent-di-empty"><h3>Cross-Agent Decision Intelligence (Recommendation Only)</h3>${btn}</div>`;
    }
    const pats = Array.isArray(d.exposure_patterns) ? d.exposure_patterns : [];
    const deps = Array.isArray(d.dependencies) ? d.dependencies : [];
    const recs = Array.isArray(d.recommendations) ? d.recommendations : [];
    return `<div class="ow-subsection" data-testid="ow-agent-di-summary">
      <h3>Cross-Agent Decision Intelligence (Recommendation Only)</h3>${btn}
      <div><strong>Patterns:</strong> ${esc(pats.length)} | <strong>Shared Dependencies:</strong> ${esc(deps.length)} | <strong>Recommendations:</strong> ${esc(recs.length)}</div>
      <div><strong>Read-Only:</strong> ${d.read_only ? "true" : "false"} | <strong>Action Executed:</strong> ${d.action_executed ? "true" : "false"} | <strong>Recommendation Only:</strong> ${d.recommendation_only ? "true" : "false"}</div>
      <h4>Exposure Patterns (${pats.length})</h4>
      <ul class="ow-list" data-testid="ow-agent-di-patterns">
        ${pats.length ? pats.map((p) => `<li><strong>${esc(p.pattern_id)}</strong> (${esc(p.severity)}, Confidence: ${esc(p.confidence)}) — ${esc(p.rationale)}</li>`).join("") : "<li>None</li>"}
      </ul>
      <h4>Shared Dependencies (${deps.length})</h4>
      <ul class="ow-list" data-testid="ow-agent-di-deps">
        ${deps.length ? deps.map((dp) => `<li><strong>${esc(dp.dependency_type)}</strong>: <code>${esc(dp.target_id)}</code> (${esc(dp.affected_agents.join(", "))})</li>`).join("") : "<li>None</li>"}
      </ul>
      <h4>Prioritised Recommendations (${recs.length})</h4>
      <ul class="ow-list" data-testid="ow-agent-di-recs">
        ${recs.length ? recs.map((r) => `<li><strong>[P${esc(r.priority)} ${esc(r.severity)}] ${esc(r.recommendation_id)}</strong>: ${esc(r.suggested_next_step)} (Approval: ${r.human_approval_required ? "Yes" : "No"})</li>`).join("") : "<li>None</li>"}
      </ul>
    </div>`;
  }

  _renderAgentPortfolio() {
    const p = this.agentPortfolioData || null;
    const btn = `<button type="button" class="ow-btn" id="ow-agent-portfolio-load" data-testid="ow-agent-portfolio-load">Load Enterprise Portfolio</button>`;
    if (!p) {
      return `<div class="ow-subsection" data-testid="ow-agent-portfolio-empty"><h3>Enterprise Agent Portfolio</h3>${btn}</div>`;
    }
    const s = p.summary || {};
    const q = Array.isArray(p.attention_queue) ? p.attention_queue : [];
    const rec = Array.isArray(p.recurring_findings) ? p.recurring_findings : [];
    return `<div class="ow-subsection" data-testid="ow-agent-portfolio-summary">
      <h3>Enterprise Agent Portfolio</h3>${btn}
      <div><strong>Registered Agents:</strong> ${esc(s.total_registered_agents)} | <strong>Assessed:</strong> ${esc(s.assessed_agents)} | <strong>Unassessed:</strong> ${esc(s.unassessed_agents)} | <strong>Coverage:</strong> ${esc(s.assessment_coverage_pct)}%</div>
      <div><strong>Read-Only:</strong> ${p.read_only ? "true" : "false"} | <strong>Action Executed:</strong> ${p.action_executed ? "true" : "false"} | <strong>Recommendation Only:</strong> ${p.recommendation_only ? "true" : "false"}</div>
      <h4>Attention Queue (${q.length})</h4>
      <ul class="ow-list" data-testid="ow-agent-portfolio-queue">
        ${q.length ? q.map((item) => `<li><strong>${esc(item.agent_id)}</strong> (${esc(item.readiness)} / ${esc(item.highest_severity)}) — ${esc(item.main_concern)} <button type="button" class="ow-btn ow-portfolio-drill" data-agent-id="${esc(item.agent_id)}">Inspect</button></li>`).join("") : "<li>None</li>"}
      </ul>
      <h4>Recurring Findings (${rec.length})</h4>
      <ul class="ow-list" data-testid="ow-agent-portfolio-recurring">
        ${rec.length ? rec.map((r) => `<li><strong>${esc(r.category)}</strong>: ${esc(r.affected_agent_count)} agent(s) — ${esc(r.rationale)}</li>`).join("") : "<li>None</li>"}
      </ul>
    </div>`;
  }

  _renderAgentReadiness() {
    if (!this.agentGovId) return "";
    const r = this.agentReadyData || null;
    const btn = `<button type="button" class="ow-btn" id="ow-agent-ready-load" data-testid="ow-agent-ready-load">Check Readiness</button>`;
    if (!r) {
      return `<div class="ow-subsection" data-testid="ow-agent-ready-empty"><h3>Governance Readiness (Recommendation Only)</h3>${btn}</div>`;
    }
    const findings = Array.isArray(r.findings) ? r.findings : [];
    return `<div class="ow-subsection" data-testid="ow-agent-ready-summary">
      <h3>Governance Readiness (Recommendation Only)</h3>${btn}
      <div><strong>Overall Readiness:</strong> <span class="ow-badge" data-testid="ow-agent-ready-status">${esc(r.overall_readiness)}</span> | <strong>Evidence Quality:</strong> ${esc(r.evidence_quality)} | <strong>Recommendation Only:</strong> ${r.recommendation_only ? "true" : "false"}</div>
      <ul class="ow-list" data-testid="ow-agent-ready-findings">
        ${findings.length ? findings.map((f) => `<li><strong>[${esc(f.severity)} P${esc(f.priority)}] ${esc(f.finding_id)}</strong>: ${esc(f.explanation)} — <em>Next:</em> ${esc(f.recommended_next_step)} (Approval Required: ${f.human_approval_required ? "Yes" : "No"})</li>`).join("") : "<li>No blocking or warning findings.</li>"}
      </ul>
    </div>`;
  }

  _bindAgentGovernanceEvents() {
    const btn = this.root.querySelector("#ow-agent-gov-load");
    const inp = this.root.querySelector("#ow-agent-gov-id");
    if (!btn || !inp) return;
    btn.addEventListener("click", async () => {
      const aid = (inp.value || "").trim();
      this.agentGovId = aid;
      if (!aid) return;
      const r = await fetch(`${this.baseUrl}/api/v1/eaios/agents/intelligence/${encodeURIComponent(aid)}/governance`, {
        credentials: "include",
        headers: { "X-Requested-With": "TPRM-Portal" },
      });
      if (r.ok) this.agentGovData = await r.json();
      this.render();
    });
    const rbtn = this.root.querySelector("#ow-agent-ready-load");
    if (rbtn) {
      rbtn.addEventListener("click", async () => {
        const aid = (inp.value || this.agentGovId || "").trim();
        if (!aid) return;
        const res = await fetch(`${this.baseUrl}/api/v1/eaios/agents/intelligence/${encodeURIComponent(aid)}/readiness`, {
          credentials: "include",
          headers: { "X-Requested-With": "TPRM-Portal" },
        });
        if (res.ok) this.agentReadyData = await res.json();
        this.render();
      });
    }
    const pbtn = this.root.querySelector("#ow-agent-portfolio-load");
    if (pbtn) {
      pbtn.addEventListener("click", async () => {
        const res = await fetch(`${this.baseUrl}/api/v1/eaios/agents/governance/portfolio`, {
          credentials: "include",
          headers: { "X-Requested-With": "TPRM-Portal" },
        });
        if (res.ok) this.agentPortfolioData = await res.json();
        this.render();
      });
    }
    this.root.querySelectorAll(".ow-portfolio-drill").forEach((el) => {
      el.addEventListener("click", async () => {
        const aid = el.getAttribute("data-agent-id") || "";
        if (!aid) return;
        this.agentGovId = aid;
        const r = await fetch(`${this.baseUrl}/api/v1/eaios/agents/intelligence/${encodeURIComponent(aid)}/governance`, {
          credentials: "include",
          headers: { "X-Requested-With": "TPRM-Portal" },
        });
        if (r.ok) this.agentGovData = await r.json();
        this.render();
      });
    });
    const dbtn = this.root.querySelector("#ow-agent-di-load");
    if (dbtn) {
      dbtn.addEventListener("click", async () => {
        const res = await fetch(`${this.baseUrl}/api/v1/eaios/governance/decision-intelligence`, {
          credentials: "include",
          headers: { "X-Requested-With": "TPRM-Portal" },
        });
        if (res.ok) this.decisionIntelData = await res.json();
        this.render();
      });
    }
  }

  _renderRemediationPlanning() {
    const d = this.remediationPlanData || null;
    const btn = `<button type="button" class="ow-btn ow-btn-primary" id="ow-remediation-load" data-testid="ow-remediation-load">Load Remediation Plans</button>`;
    const body = !d
      ? `<p class="ow-muted" data-testid="ow-remediation-empty">Click "Load Remediation Plans" to view prioritised, recommendation-only remediation plans.</p>`
      : `<div class="ow-summary" data-testid="ow-remediation-summary">
           <div><strong>Total Plans:</strong> ${esc(d.total_plans)} | <strong>Read-Only:</strong> ${d.read_only ? "true" : "false"} | <strong>Action Executed:</strong> ${d.action_executed ? "true" : "false"} | <strong>Recommendation Only:</strong> ${d.recommendation_only ? "true" : "false"}</div>
         </div>
         <ul class="ow-list" data-testid="ow-remediation-list">
           ${(d.plans || []).length ? d.plans.map((p) => `<li><strong>[P${esc(p.priority)} ${esc(p.severity)}] ${esc(p.plan_id)}</strong> (${esc(p.status)}) — ${esc(p.remediation_objective)} <button type="button" class="ow-btn ow-remediation-inspect" data-plan-id="${esc(p.plan_id)}">Inspect Plan</button></li>`).join("") : "<li>No remediation plans required.</li>"}
         </ul>
         ${this._renderRemediationPlanDetail()}
         ${this._renderRemediationTracking()}`;
    return `<section class="ow-panel" aria-label="Enterprise Governance Remediation Planning" data-testid="ow-ws-remediation-plan-panel">
      ${this._renderGovernanceJourneyBar(this.activeJourneyStage === "remediation_track" ? "remediation_track" : "remediation_plan")}
      <div class="ow-panel-header">
        <h2>Enterprise Governance Remediation Planning</h2>
        ${btn}
      </div>
      ${body}
    </section>`;
  }

  _renderRemediationPlanDetail() {
    const p = this.remediationPlanDetail || null;
    if (!p) return "";
    return `<div class="ow-subsection" data-testid="ow-remediation-detail">
      <h4>Plan Detail: <code>${esc(p.plan_id)}</code></h4>
      <div><strong>Status:</strong> ${esc(p.status)} | <strong>Source Pattern:</strong> <code>${esc(p.source_pattern_id)}</code> | <strong>Confidence:</strong> ${esc(p.confidence)} | <strong>Evidence:</strong> ${esc(p.evidence_availability)}</div>
      <div><strong>Rationale:</strong> ${esc(p.priority_rationale)}</div>
      <div><strong>Prerequisites:</strong> ${(p.prerequisites || []).length ? esc(p.prerequisites.join("; ")) : "None"}</div>
      ${p.missing_evidence_notes ? `<div><strong>Missing Evidence:</strong> ${esc(p.missing_evidence_notes)}</div>` : ""}
      <div><strong>Expected Outcome:</strong> ${esc(p.expected_outcome)}</div>
      <div><strong>Verification Criteria:</strong> ${esc(p.verification_evidence_required)}</div>
    </div>`;
  }

  _renderRemediationTracking() {
    const items = Array.isArray(this.remediationTrackingItems) ? this.remediationTrackingItems : null;
    const selectedPlanId = (this.remediationPlanDetail && this.remediationPlanDetail.plan_id) || (this.governanceContext && this.governanceContext.planId) || null;
    const filterMode = this.remediationTrackingFilter || "ALL";
    const planScoped = items && selectedPlanId ? items.filter((t) => t.plan_id === selectedPlanId) : items;
    const enriched = planScoped ? planScoped.map((t) => ({ ...t, _due: computeRemediationOverdue(t) })) : null;
    const filtered = enriched
      ? enriched.filter((t) => {
          if (filterMode === "OVERDUE") return t._due.overdue;
          if (filterMode === "DUE_SOON") return t._due.deadline_status === "DUE_SOON" || t._due.deadline_status === "DUE_TODAY";
          if (filterMode === "COMPLETED") return t._due.deadline_status === "COMPLETED";
          return true;
        })
      : null;

    const btn = `<button type="button" class="ow-btn" id="ow-remediation-track-load" data-testid="ow-remediation-track-load" ${this.remediationTrackingBusy ? "disabled" : ""}>Load Tracking</button>`;
    const fb = this.remediationTrackingFeedback
      ? `<div class="ow-banner ${this.remediationTrackingFeedback.ok ? "ow-banner-ok" : "ow-banner-err"}" data-testid="ow-track-feedback">${esc(this.remediationTrackingFeedback.message)}</div>`
      : "";
    const createForm = `<div class="ow-card" data-testid="ow-track-create-form" style="margin:8px 0;padding:8px;">
      <strong>Initiate Tracking</strong>
      <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;">
        <input type="text" id="ow-track-create-plan" placeholder="Plan ID" value="${esc(selectedPlanId || "")}" aria-label="Plan ID" />
        <input type="date" id="ow-track-create-target" aria-label="Target Date" />
        <input type="text" id="ow-track-create-notes" placeholder="Progress notes" aria-label="Progress notes" />
        <button type="button" class="ow-btn ow-btn-primary" id="ow-track-create-submit" data-testid="ow-track-create-submit" ${this.remediationTrackingBusy ? "disabled" : ""}>Create Tracking</button>
      </div>
    </div>`;

    if (!items) {
      return `<div class="ow-subsection" data-testid="ow-remediation-track-empty"><h3>Remediation Progress Tracking</h3>${btn}${fb}${createForm}</div>`;
    }

    const filterBar = `<div style="display:flex;flex-wrap:wrap;gap:6px;margin:8px 0;" data-testid="ow-track-filters">
      ${["ALL", "OVERDUE", "DUE_SOON", "COMPLETED"].map((f) => `<button type="button" class="ow-btn ow-track-filter${filterMode === f ? " ow-btn-primary" : ""}" data-track-filter="${f}" data-testid="ow-track-filter-${f}">${f}</button>`).join("")}
    </div>`;

    const d = this.remediationTrackingDetail;
    const dDue = d ? computeRemediationOverdue(d) : null;
    const nextStates = d ? (TRACKING_TRANSITIONS[d.status] || []) : [];
    const hist = Array.isArray(this.remediationTrackingHistory) ? this.remediationTrackingHistory : [];
    const detailHtml = d
      ? `<div class="ow-card" data-testid="ow-track-detail" style="margin-top:10px;padding:10px;">
          <h4>Tracking Detail: <code>${esc(d.tracking_id)}</code></h4>
          <div><strong>Plan:</strong> <code>${esc(d.plan_id)}</code> | <strong>Owner:</strong> ${esc(d.owner_id)} | <strong>Status:</strong> <span class="ow-badge">${esc(d.status)}</span></div>
          <div><strong>Deadline:</strong> <span class="ow-badge" data-testid="ow-track-deadline-status">${esc(dDue.deadline_status)}</span>${dDue.overdue ? ` (${dDue.days_overdue}d overdue)` : dDue.days_remaining !== null ? ` (${dDue.days_remaining}d remaining)` : ""}${dDue.ageing_days !== null ? ` | <strong>Ageing:</strong> ${dDue.ageing_days}d` : ""}</div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;">
            <input type="date" id="ow-track-edit-target" value="${esc(d.target_date || "")}" aria-label="Edit Target Date" />
            <input type="text" id="ow-track-edit-notes" value="${esc(d.progress_notes || "")}" placeholder="Progress notes" aria-label="Edit Progress Notes" />
            <button type="button" class="ow-btn" id="ow-track-edit-submit" data-testid="ow-track-edit-submit" ${this.remediationTrackingBusy ? "disabled" : ""}>Save Update</button>
          </div>
          ${nextStates.length ? `<div style="margin-top:8px;" data-testid="ow-track-transitions">
            <input type="text" id="ow-track-transition-note" placeholder="Transition note / rationale" aria-label="Transition note" />
            <input type="text" id="ow-track-transition-evidence" placeholder="Evidence ref (required for VERIFIED)" aria-label="Evidence ref" />
            ${nextStates.map((st) => `<button type="button" class="ow-btn ow-track-transition" data-to-status="${st}" data-testid="ow-track-to-${st}" ${this.remediationTrackingBusy ? "disabled" : ""}>Transition → ${st}</button>`).join(" ")}
          </div>` : `<div class="ow-muted" style="margin-top:6px;">Terminal state (${esc(d.status)})</div>`}
          <h5 style="margin-top:10px;">Audit History (${hist.length})</h5>
          <ul class="ow-list" data-testid="ow-track-history">
            ${hist.length ? hist.map((h) => `<li><code>${esc(h.created_at)}</code> — ${esc(h.from_status || "NONE")} → <strong>${esc(h.to_status)}</strong> by ${esc(h.actor_id)}: ${esc(h.note)}</li>`).join("") : "<li>No history events.</li>"}
          </ul>
        </div>`
      : "";

    return `<div class="ow-subsection" data-testid="ow-remediation-track-panel">
      <h3>Remediation Progress Tracking (${filtered.length}${selectedPlanId ? ` for ${esc(selectedPlanId)}` : ""})</h3>${btn}${fb}${createForm}${filterBar}
      <ul class="ow-list" data-testid="ow-remediation-track-list">
        ${filtered.length ? filtered.map((t) => `<li><strong>${esc(t.tracking_id)}</strong> — Plan: <code>${esc(t.plan_id)}</code> | Status: <span class="ow-badge">${esc(t.status)}</span> | <span class="ow-badge">${esc(t._due.deadline_status)}</span> | Owner: ${esc(t.owner_id)} <button type="button" class="ow-btn ow-track-inspect" data-tracking-id="${esc(t.tracking_id)}">Inspect</button></li>`).join("") : "<li>No tracking records match.</li>"}
      </ul>
      ${detailHtml}
    </div>`;
  }

  _bindRemediationPlanningEvents() {
    const btn = this.root.querySelector("#ow-remediation-load");
    if (btn) {
      btn.addEventListener("click", async () => {
        const res = await fetch(`${this.baseUrl}/api/v1/eaios/governance/remediation-plans`, {
          credentials: "include",
          headers: { "X-Requested-With": "TPRM-Portal" },
        });
        if (res.ok) this.remediationPlanData = await res.json();
        this.render();
      });
    }
    this.root.querySelectorAll(".ow-remediation-inspect").forEach((el) => {
      el.addEventListener("click", async () => {
        const pid = el.getAttribute("data-plan-id") || "";
        if (!pid) return;
        const res = await fetch(`${this.baseUrl}/api/v1/eaios/governance/remediation-plans/${encodeURIComponent(pid)}`, {
          credentials: "include",
          headers: { "X-Requested-With": "TPRM-Portal" },
        });
        if (res.ok) {
          this.remediationPlanDetail = await res.json();
          this.governanceContext = { ...(this.governanceContext || {}), planId: pid, trackingId: null };
        }
        this.render();
      });
    });
    const tbtn = this.root.querySelector("#ow-remediation-track-load");
    if (tbtn) {
      tbtn.addEventListener("click", async () => {
        if (this.remediationTrackingBusy) return;
        this.remediationTrackingBusy = true;
        try {
          const res = await fetch(`${this.baseUrl}/api/v1/eaios/governance/remediation-tracking`, {
            credentials: "include",
            headers: { "X-Requested-With": "TPRM-Portal" },
          });
          if (res.ok) {
            const data = await res.json();
            this.remediationTrackingItems = data.items || [];
            const activePlanId = (this.remediationPlanDetail && this.remediationPlanDetail.plan_id) || (this.governanceContext && this.governanceContext.planId) || null;
            const match = activePlanId ? this.remediationTrackingItems.find((t) => t.plan_id === activePlanId) : null;
            this.governanceContext = { ...(this.governanceContext || {}), trackingId: match ? match.tracking_id : null };
            this.remediationTrackingFeedback = null;
          } else {
            this.remediationTrackingFeedback = { ok: false, message: `Failed to load tracking (${res.status})` };
          }
        } finally {
          this.remediationTrackingBusy = false;
          this.render();
        }
      });
    }
    this.root.querySelectorAll(".ow-track-filter").forEach((el) => {
      el.addEventListener("click", () => {
        this.remediationTrackingFilter = el.getAttribute("data-track-filter") || "ALL";
        this.render();
      });
    });
    const cbtn = this.root.querySelector("#ow-track-create-submit");
    if (cbtn) {
      cbtn.addEventListener("click", async () => {
        if (this.remediationTrackingBusy) return;
        const planId = (this.root.querySelector("#ow-track-create-plan")?.value || "").trim();
        const targetDate = (this.root.querySelector("#ow-track-create-target")?.value || "").trim() || null;
        const progressNotes = (this.root.querySelector("#ow-track-create-notes")?.value || "").trim();
        if (!planId) {
          this.remediationTrackingFeedback = { ok: false, message: "Plan ID is required." };
          this.render();
          return;
        }
        this.remediationTrackingBusy = true;
        try {
          const res = await fetch(`${this.baseUrl}/api/v1/eaios/governance/remediation-tracking`, {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json", "X-Requested-With": "TPRM-Portal" },
            body: JSON.stringify({ plan_id: planId, target_date: targetDate, progress_notes: progressNotes }),
          });
          const data = await res.json().catch(() => ({}));
          if (res.ok) {
            this.remediationTrackingDetail = data;
            this.governanceContext = { ...(this.governanceContext || {}), planId: data.plan_id, trackingId: data.tracking_id };
            this.remediationTrackingFeedback = { ok: true, message: `Tracking ${data.tracking_id} created.` };
          } else {
            this.remediationTrackingFeedback = { ok: false, message: data.detail || `Create failed (${res.status})` };
          }
        } finally {
          this.remediationTrackingBusy = false;
          this.render();
        }
      });
    }
    this.root.querySelectorAll(".ow-track-inspect").forEach((el) => {
      el.addEventListener("click", async () => {
        if (this.remediationTrackingBusy) return;
        const tid = el.getAttribute("data-tracking-id") || "";
        if (!tid) return;
        this.remediationTrackingBusy = true;
        try {
          const [rRec, rHist] = await Promise.all([
            fetch(`${this.baseUrl}/api/v1/eaios/governance/remediation-tracking/${encodeURIComponent(tid)}`, { credentials: "include", headers: { "X-Requested-With": "TPRM-Portal" } }),
            fetch(`${this.baseUrl}/api/v1/eaios/governance/remediation-tracking/${encodeURIComponent(tid)}/history`, { credentials: "include", headers: { "X-Requested-With": "TPRM-Portal" } }),
          ]);
          if (rRec.ok) {
            this.remediationTrackingDetail = await rRec.json();
            this.governanceContext = { ...(this.governanceContext || {}), trackingId: this.remediationTrackingDetail.tracking_id };
          }
          if (rHist.ok) {
            const hData = await rHist.json();
            this.remediationTrackingHistory = hData.history || [];
          }
        } finally {
          this.remediationTrackingBusy = false;
          this.render();
        }
      });
    });
    const ebtn = this.root.querySelector("#ow-track-edit-submit");
    if (ebtn) {
      ebtn.addEventListener("click", async () => {
        if (this.remediationTrackingBusy || !this.remediationTrackingDetail) return;
        const tid = this.remediationTrackingDetail.tracking_id;
        const targetDate = (this.root.querySelector("#ow-track-edit-target")?.value || "").trim() || null;
        const progressNotes = (this.root.querySelector("#ow-track-edit-notes")?.value || "").trim();
        this.remediationTrackingBusy = true;
        try {
          const res = await fetch(`${this.baseUrl}/api/v1/eaios/governance/remediation-tracking/${encodeURIComponent(tid)}`, {
            method: "PATCH",
            credentials: "include",
            headers: { "Content-Type": "application/json", "X-Requested-With": "TPRM-Portal" },
            body: JSON.stringify({ target_date: targetDate, progress_notes: progressNotes }),
          });
          const data = await res.json().catch(() => ({}));
          if (res.ok) {
            this.remediationTrackingDetail = data;
            this.remediationTrackingFeedback = { ok: true, message: "Tracking updated." };
          } else {
            this.remediationTrackingFeedback = { ok: false, message: data.detail || `Update failed (${res.status})` };
          }
        } finally {
          this.remediationTrackingBusy = false;
          this.render();
        }
      });
    }
    this.root.querySelectorAll(".ow-track-transition").forEach((el) => {
      el.addEventListener("click", async () => {
        if (this.remediationTrackingBusy || !this.remediationTrackingDetail) return;
        const tid = this.remediationTrackingDetail.tracking_id;
        const toStatus = el.getAttribute("data-to-status") || "";
        const note = (this.root.querySelector("#ow-track-transition-note")?.value || "").trim();
        const ev = (this.root.querySelector("#ow-track-transition-evidence")?.value || "").trim();
        this.remediationTrackingBusy = true;
        try {
          const res = await fetch(`${this.baseUrl}/api/v1/eaios/governance/remediation-tracking/${encodeURIComponent(tid)}/transition`, {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json", "X-Requested-With": "TPRM-Portal" },
            body: JSON.stringify({
              to_status: toStatus,
              note,
              evidence_refs: ev ? [ev] : [],
              verification_rationale: toStatus === "VERIFIED" ? note : undefined,
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (res.ok) {
            this.remediationTrackingDetail = data;
            this.remediationTrackingFeedback = { ok: true, message: `Transitioned to ${data.status}.` };
          } else {
            this.remediationTrackingFeedback = { ok: false, message: data.detail || `Transition rejected (${res.status})` };
          }
        } finally {
          this.remediationTrackingBusy = false;
          this.render();
        }
      });
    });
  }
}

if (typeof document !== "undefined") {
  const el = document.getElementById("operator-workbench-root");
  if (el && !el.dataset.owMounted) {
    el.dataset.owMounted = "1";
  }
}
