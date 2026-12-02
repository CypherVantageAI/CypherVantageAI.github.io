/**
 * EAIOS Operator Workbench (API-backed, zero mock data)
 * Connects to /api/v1/showcase/executions* endpoints with Bearer auth.
 */
export class EAIOSOperatorWorkbench {
  constructor(rootEl) {
    this.root = rootEl;
    this.baseUrl = "http://localhost:8000";
    this.token = "";
    this.templates = [
      { template_id: "oro.third_party_disruption", version: "1.0.0", domain: "operational_resilience" },
      { template_id: "tprm.vendor_onboarding", version: "1.0.0", domain: "third_party_risk_management" },
    ];
    this.selectedTemplate = this.templates[0];
    this.executions = [];
    this.selected = null;
    this.error = null;
  }

  _headers() {
    const h = { "Content-Type": "application/json" };
    if (this.token) h["Authorization"] = `Bearer ${this.token}`;
    return h;
  }

  async loadExecutions() {
    this.error = null;
    try {
      const resp = await fetch(`${this.baseUrl}/api/v1/showcase/executions?limit=25`, {
        headers: this._headers(),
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
      const resp = await fetch(`${this.baseUrl}/api/v1/showcase/executions/${executionId}`, {
        headers: this._headers(),
      });
      if (!resp.ok) {
        const body = await resp.json().catch(() => ({}));
        throw new Error(`HTTP ${resp.status}: ${body.detail || resp.statusText}`);
      }
      this.selected = await resp.json();
    } catch (err) {
      this.error = err.message || "Failed to load execution";
    }
    this.render();
  }

  async submitDecision(executionId, decision, notes = "") {
    this.error = null;
    try {
      const resp = await fetch(`${this.baseUrl}/api/v1/showcase/executions/${executionId}/decision`, {
        method: "POST",
        headers: this._headers(),
        body: JSON.stringify({ decision, notes }),
      });
      if (!resp.ok) {
        const body = await resp.json().catch(() => ({}));
        throw new Error(`HTTP ${resp.status}: ${body.detail || resp.statusText}`);
      }
      this.selected = await resp.json();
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

  render() {
    if (!this.root) return;
    const errHtml = this.error ? `<div class="ow-error" role="alert">${this.error}</div>` : "";
    const listHtml = this.executions.length
      ? this.executions.map((e) => `<li data-id="${e.execution_id}">${e.execution_id} — <strong>${e.status}</strong></li>`).join("")
      : "<li>No live executions loaded.</li>";
    const selHtml = this.selected
      ? `<div class="ow-detail">
          <h4>${this.selected.execution_id} (${this.selected.status})</h4>
          <p>Approval: ${this.selected.human_approval_state || "PENDING"} | Note: RECOMMENDATION != ACTION</p>
          <button data-action="approve">Approve (Four-Eyes)</button>
          <button data-action="reject">Reject (Four-Eyes)</button>
          <pre>${JSON.stringify(this.selected.events || [], null, 2)}</pre>
        </div>`
      : "";
    this.root.innerHTML = `${errHtml}<ul class="ow-list">${listHtml}</ul>${selHtml}`;
  }
}

if (typeof document !== "undefined") {
  const el = document.getElementById("operator-workbench-root");
  if (el) {
    const wb = new EAIOSOperatorWorkbench(el);
    wb.render();
  }
}
