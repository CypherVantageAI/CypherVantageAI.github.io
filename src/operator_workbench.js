/**
 * EAIOS Operator Workbench (API-backed, zero mock data)
 * Connects to /api/v1/showcase/executions* endpoints with Bearer auth.
 */
export class EAIOSOperatorWorkbench {
  constructor(rootEl) {
    this.root = rootEl;
    const isLocal = typeof window !== "undefined" && (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1");
    this.baseUrl = isLocal ? "http://localhost:8000" : "https://cyphervantageai.duckdns.org";
    this.token = "";
    this.sessionUser = null;
    this.csrfToken = "";
    this._eventsBound = false;
    this._bindEvents();
    this.templates = [
      { template_id: "oro.third_party_disruption", version: "1.0.0", domain: "operational_resilience" },
      { template_id: "tprm.vendor_onboarding", version: "1.0.0", domain: "third_party_risk_management" },
    ];
    this.selectedTemplate = this.templates[0];
    this.executions = [];
    this.delegatedExecutions = [];
    this.delegatedError = null;
    this.selected = null;
    this.error = null;
    this.diagnostics = null;
    this.diagnosticsError = null;
    this._diagnosticsGen = 0;
  }

  _headers() {
    const h = { "Content-Type": "application/json", "X-Requested-With": "TPRM-Portal" };
    if (this.token) h["Authorization"] = `Bearer ${this.token}`;
    if (this.csrfToken) h["X-CSRF-Token"] = this.csrfToken;
    return h;
  }

  async fetchDelegatedExecutions() {
    this.delegatedError = null;
    try {
      const resp = await fetch(`${this.baseUrl}/api/v1/operator/delegated-executions`, {
        method: "GET",
        credentials: "include",
        headers: this._headers(),
      });
      if (resp.status === 401 || resp.status === 403) {
        this.delegatedExecutions = [];
        this.delegatedError = resp.status === 401 ? "Session expired or unauthorized" : "Operator role required";
        return [];
      }
      if (!resp.ok) {
        this.delegatedExecutions = [];
        this.delegatedError = `Delegated executions unavailable (${resp.status})`;
        return [];
      }
      const data = await resp.json();
      this.delegatedExecutions = Array.isArray(data) ? data : [];
      return this.delegatedExecutions;
    } catch (_err) {
      this.delegatedExecutions = [];
      this.delegatedError = "Delegated executions unavailable";
      return [];
    }
  }

  _bindEvents() {
    if (!this.root || this._eventsBound) return;
    this._eventsBound = true;
    this.root.addEventListener("click", (e) => {
      const item = e.target.closest("[data-id]");
      if (item && item.dataset.id) {
        this.selectExecution(item.dataset.id);
        return;
      }
      const btn = e.target.closest("button[data-action]");
      if (btn && this.selected && (this.selected.recommendation_id || this.selected.execution_id)) {
        this.submitDecision(this.selected.recommendation_id || this.selected.execution_id, btn.dataset.action);
      }
    });
  }

  async checkSession() {
    try {
      const resp = await fetch(`${this.baseUrl}/auth/me`, { credentials: "include" });
      if (resp.status === 401 || resp.status === 403) {
        this.sessionUser = null;
        this.csrfToken = "";
        this.render();
        return false;
      }
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      this.sessionUser = data;
      this.csrfToken = data.csrf_token || "";
      this.render();
      await Promise.all([this.fetchDiagnostics(), this.loadExecutions()]);
      return true;
    } catch (_err) {
      this.sessionUser = null;
      this.render();
      return false;
    }
  }

  async loadExecutions() {
    this.error = null;
    try {
      const resp = await fetch(`${this.baseUrl}/api/v1/eaios/oro/recommendations?limit=25`, {
        headers: this._headers(),
        credentials: "include",
      });
      if (!resp.ok) {
        const body = await resp.json().catch(() => ({}));
        throw new Error(`HTTP ${resp.status}: ${body.detail || resp.statusText}`);
      }
      this.executions = await resp.json();
    } catch (err) {
      this.executions = [];
      this.error = err.message || "Service unavailable";
    }
    this.render();
  }

  async selectExecution(executionId) {
    this.error = null;
    try {
      const [resp, decResp] = await Promise.all([
        fetch(`${this.baseUrl}/api/v1/eaios/oro/recommendations/${executionId}`, {
          headers: this._headers(),
          credentials: "include",
        }),
        fetch(`${this.baseUrl}/api/v1/eaios/oro/recommendations/${executionId}/decisions`, {
          headers: this._headers(),
          credentials: "include",
        }),
      ]);
      if (!resp.ok) {
        const body = await resp.json().catch(() => ({}));
        throw new Error(`HTTP ${resp.status}: ${body.detail || resp.statusText}`);
      }
      this.selected = await resp.json();
      this.selected.decisions = decResp && decResp.ok ? await decResp.json() : [];
    } catch (err) {
      this.error = err.message || "Failed to load execution";
    }
    this.render();
  }

  async submitDecision(executionId, decision, notes = "") {
    this.error = null;
    try {
      const resp = await fetch(`${this.baseUrl}/api/v1/eaios/oro/recommendations/${executionId}/decision`, {
        method: "POST",
        headers: this._headers(),
        credentials: "include",
        body: JSON.stringify({ decision, notes }),
      });
      if (!resp.ok) {
        const body = await resp.json().catch(() => ({}));
        throw new Error(`HTTP ${resp.status}: ${body.detail || resp.statusText}`);
      }
      await resp.json();
      await this.selectExecution(executionId);
      await this.loadExecutions();
    } catch (err) {
      this.error = err.message || "Decision failed";
      this.render();
    }
  }

  getControlPlaneSummary() {
    const pending = this.executions.filter((e) => e.status === "PAUSED_PENDING_INPUT").length;
    const degraded = this.executions.filter((e) => e.status === "DEGRADED_PARTIAL" || e.status === "FAILED").length;
    return { pendingApprovals: pending, degradedWorkflows: degraded, externalDispatch: "0 (FAIL-CLOSED)" };
  }

  async fetchDiagnostics() {
    const gen = ++this._diagnosticsGen;
    this.diagnosticsError = null;
    try {
      const resp = await fetch(`${this.baseUrl}/api/v1/ops/diagnostics`, {
        headers: this._headers(),
        credentials: "include",
      });
      if (gen !== this._diagnosticsGen) return;
      if (!resp.ok) {
        this.diagnosticsError = `Diagnostics request failed (HTTP ${resp.status})`;
        this.render();
        return;
      }
      const data = await resp.json();
      if (gen !== this._diagnosticsGen) return;
      this.diagnostics = {
        status: data.status || "UNAVAILABLE",
        timestamp: data.timestamp || "",
        correlation_id: data.correlation_id || "",
        database: data.database
          ? {
              status: data.database.status || "UNAVAILABLE",
              latency_ms: data.database.latency_ms ?? null,
              reason: data.database.reason || null,
            }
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
    } catch (_err) {
      if (gen !== this._diagnosticsGen) return;
      this.diagnosticsError = "Diagnostics probe unreachable";
    }
    this.render();
  }

  _renderDiagnostics() {
    if (this.diagnosticsError) {
      return `<div class="ow-diagnostics ow-diag-error" data-testid="ow-diagnostics" role="status" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:8px 10px;border-radius:6px;border:1px solid #f59e0b;margin-bottom:8px;font-size:12px;">
        <strong>DIAGNOSTICS_FETCH_FAILED</strong>
        <span>${this.diagnosticsError}</span>
      </div>`;
    }
    if (!this.diagnostics) return "";
    const d = this.diagnostics;
    const dbPart = d.database
      ? `DB: ${d.database.status}${d.database.latency_ms != null ? ` (${d.database.latency_ms}ms)` : ""}${d.database.reason ? ` [${d.database.reason}]` : ""}`
      : "";
    const qPart = d.queue
      ? `Queue: ${d.queue.status}${d.queue.pending_count != null ? ` (pending=${d.queue.pending_count}, dlq=${d.queue.dead_letter_count ?? 0})` : ""}${d.queue.reason ? ` [${d.queue.reason}]` : ""}`
      : "";
    return `<div class="ow-diagnostics" data-testid="ow-diagnostics" role="status" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:8px 10px;border-radius:6px;border:1px solid #334155;margin-bottom:8px;font-size:12px;">
      <strong data-testid="ow-diagnostics-status">${d.status}</strong>
      ${dbPart ? `<span>${dbPart}</span>` : ""}
      ${qPart ? `<span>${qPart}</span>` : ""}
    </div>`;
  }

  render() {
    if (!this.root) return;
    const diagHtml = this._renderDiagnostics();
    const errHtml = this.error ? `<div class="ow-error" role="alert">${this.error}</div>` : "";
    const listHtml = this.executions.length
      ? this.executions.map((e) => {
          const id = e.recommendation_id || e.execution_id;
          return `<li data-id="${id}" style="cursor:pointer;padding:6px 0;">${id} — <strong>${e.status}</strong> (Recommender: ${e.recommender_id || "unknown"})</li>`;
        }).join("")
      : "<li>No live executions loaded.</li>";
    const selId = this.selected ? (this.selected.recommendation_id || this.selected.execution_id) : "";
    const selHtml = this.selected
      ? `<div class="ow-detail" style="margin-top:16px;padding:16px;border:1px solid rgba(139,92,246,0.35);border-radius:10px;">
          <h4>${selId} (${this.selected.status})</h4>
          <p>Recommender: <strong>${this.selected.recommender_id || "unknown"}</strong> | Template: ${this.selected.template_id || ""} | Note: RECOMMENDATION != ACTION</p>
          <button data-action="approve">Approve (Four-Eyes)</button>
          <button data-action="reject">Reject (Four-Eyes)</button>
          <h5>Supporting Evidence</h5>
          <pre>${typeof this.selected.snapshot_json === "string" ? this.selected.snapshot_json : JSON.stringify(this.selected.snapshot_json || this.selected.events || [], null, 2)}</pre>
          <h5>Human Decision History</h5>
          <pre>${JSON.stringify(this.selected.decisions || [], null, 2)}</pre>
        </div>`
      : "";
    this.root.innerHTML = `${diagHtml}${errHtml}<ul class="ow-list">${listHtml}</ul>${selHtml}`;
  }
}

if (typeof document !== "undefined") {
  const el = document.getElementById("operator-workbench-root");
  if (el) {
    const wb = new EAIOSOperatorWorkbench(el);
    wb.render();
  }
}
