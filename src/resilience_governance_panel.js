/**
 * Stage 173 Operational Resilience Governance Workbench Panel
 * Connects to /api/v1/operational-resilience and /api/v1/evidence.
 * Preserves recommendation != approval, approval != execution, action_executed=false.
 */
(function (global) {
  "use strict";

  async function apiJson(url, options) {
    const resp = await fetch(url, Object.assign({ credentials: "include" }, options || {}));
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data.detail || `HTTP ${resp.status}`);
    }
    return data;
  }

  function renderResilienceGovernancePanel(container, apiBase) {
    if (!container) return;
    const base = (apiBase || "").replace(/\/$/, "");
    container.innerHTML = `
      <section data-testid="resilience-governance-panel" aria-label="Operational Resilience Governance">
        <header>
          <h2>Operational Resilience Governance</h2>
          <p>Governance only — <code>action_executed=false</code></p>
        </header>
        <div class="rg-controls">
          <label for="rg-root-entity">Root Entity ID</label>
          <input id="rg-root-entity" data-testid="rg-root-entity" type="text" placeholder="e.g. gov-svc-1" />
          <label for="rg-max-depth">Max Depth (1-10)</label>
          <input id="rg-max-depth" data-testid="rg-max-depth" type="number" min="1" max="10" value="3" />
          <button id="rg-run-analysis" data-testid="rg-run-analysis" type="button">Run Dependency Analysis</button>
        </div>
        <div id="rg-status" data-testid="rg-status" role="status" aria-live="polite"></div>
        <div id="rg-findings" data-testid="rg-findings"></div>
        <hr />
        <section data-testid="rg-impact-section" aria-label="Supplier and Service Impact Analysis">
          <h3>Supplier / Service Impact Analysis (Hypothetical Advisory)</h3>
          <div class="rg-controls">
            <label for="rg-impact-subject">Subject Entity ID</label>
            <input id="rg-impact-subject" data-testid="rg-impact-subject" type="text" placeholder="e.g. imp-sup-1" />
            <label for="rg-impact-scenario">Disruption Scenario</label>
            <select id="rg-impact-scenario" data-testid="rg-impact-scenario">
              <option value="SUPPLIER_UNAVAILABLE">SUPPLIER_UNAVAILABLE</option>
              <option value="SUPPLIER_DEGRADED">SUPPLIER_DEGRADED</option>
              <option value="DEPENDENCY_UNAVAILABLE">DEPENDENCY_UNAVAILABLE</option>
              <option value="SHARED_DEPENDENCY_DISRUPTION">SHARED_DEPENDENCY_DISRUPTION</option>
            </select>
            <label for="rg-impact-depth">Max Depth (1-10)</label>
            <input id="rg-impact-depth" data-testid="rg-impact-depth" type="number" min="1" max="10" value="3" />
            <button id="rg-run-impact" data-testid="rg-run-impact" type="button">Run Impact Analysis</button>
          </div>
          <div id="rg-impact-status" data-testid="rg-impact-status" role="status" aria-live="polite"></div>
          <div id="rg-impact-results" data-testid="rg-impact-results"></div>
        </section>
        <hr />
        <section data-testid="rg-nth-party-section" aria-label="Nth-Party Dependency Explorer">
          <h3>Nth-Party Dependency Explorer</h3>
          <div class="rg-controls">
            <label for="rg-nth-focal">Focal Entity ID</label>
            <input id="rg-nth-focal" data-testid="rg-nth-focal" type="text" placeholder="e.g. svc-1" />
            <label for="rg-nth-depth">Max Depth (1-10)</label>
            <input id="rg-nth-depth" data-testid="rg-nth-depth" type="number" min="1" max="10" value="4" />
            <button id="rg-run-nth" data-testid="rg-run-nth" type="button">Explore Nth-Party Tiers</button>
          </div>
          <div id="rg-nth-status" data-testid="rg-nth-status" role="status" aria-live="polite"></div>
          <div id="rg-nth-results" data-testid="rg-nth-results"></div>
        </section>
        <hr />
        <section data-testid="rg-aggregation-section" aria-label="Cross-Domain Resilience Aggregation">
          <h3>Cross-Domain Resilience Aggregation (Advisory Only)</h3>
          <div class="rg-controls">
            <label for="rg-agg-subject">Subject Entity ID</label>
            <input id="rg-agg-subject" data-testid="rg-agg-subject" type="text" placeholder="e.g. svc-1" />
            <button id="rg-run-agg" data-testid="rg-run-agg" type="button">Run Cross-Domain Aggregation</button>
          </div>
          <div id="rg-agg-status" data-testid="rg-agg-status" role="status" aria-live="polite"></div>
          <div id="rg-agg-results" data-testid="rg-agg-results"></div>
        </section>
      </section>
    `;

    const btn = container.querySelector("#rg-run-analysis");
    const statusEl = container.querySelector("#rg-status");
    const findingsEl = container.querySelector("#rg-findings");

    btn.addEventListener("click", async () => {
      const rootId = (container.querySelector("#rg-root-entity").value || "").trim();
      const maxDepth = Number(container.querySelector("#rg-max-depth").value || 3);
      if (!rootId) {
        statusEl.textContent = "Root Entity ID is required.";
        return;
      }
      statusEl.textContent = "Running bounded dependency analysis...";
      try {
        const anl = await apiJson(`${base}/api/v1/operational-resilience/analyses`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ root_entity_id: rootId, max_depth: maxDepth }),
        });
        const findings = await apiJson(
          `${base}/api/v1/operational-resilience/analyses/${encodeURIComponent(anl.analysis_id)}/findings`
        );
        statusEl.textContent = `Analysis ${anl.analysis_id} completed (${findings.length} findings).`;
        findingsEl.innerHTML = findings
          .map(
            (f) => `
            <article data-testid="rg-finding-${f.finding_id}">
              <strong>${f.category}</strong> [${f.severity}] — ${f.explanation}
            </article>`
          )
          .join("");
      } catch (err) {
        statusEl.textContent = `Analysis failed: ${err.message}`;
      }
    });

    const impBtn = container.querySelector("#rg-run-impact");
    const impStatusEl = container.querySelector("#rg-impact-status");
    const impResultsEl = container.querySelector("#rg-impact-results");
    impBtn.addEventListener("click", async () => {
      const subj = (container.querySelector("#rg-impact-subject").value || "").trim();
      const scenario = container.querySelector("#rg-impact-scenario").value;
      const maxDepth = Number(container.querySelector("#rg-impact-depth").value || 3);
      if (!subj) {
        impStatusEl.textContent = "Subject Entity ID is required.";
        return;
      }
      impStatusEl.textContent = "Running hypothetical impact analysis...";
      try {
        const res = await apiJson(`${base}/api/v1/operational-resilience/impact-analyses`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ subject_entity_id: subj, scenario, max_depth: maxDepth }),
        });
        impStatusEl.textContent = `Impact analysis ${res.analysis_id} (${res.status}) — action_executed=${res.action_executed}`;
        const items = (res.impacted_entities || [])
          .map(
            (i) =>
              `<li><strong>${i.entity_id}</strong> [${i.impact_classification} / ${i.impact_status} / ${i.evidence_sufficiency}] Path: ${(i.propagation_path || []).join(" -> ")}</li>`
          )
          .join("");
        impResultsEl.innerHTML = `<p>Unknown dimensions: ${(res.unknown_dimensions || []).join(", ")}</p><ul>${items}</ul>`;
      } catch (err) {
        impStatusEl.textContent = `Impact analysis failed: ${err.message}`;
      }
    });

    const nthBtn = container.querySelector("#rg-run-nth");
    const nthStatusEl = container.querySelector("#rg-nth-status");
    const nthResultsEl = container.querySelector("#rg-nth-results");
    nthBtn.addEventListener("click", async () => {
      const focal = (container.querySelector("#rg-nth-focal").value || "").trim();
      const maxDepth = Number(container.querySelector("#rg-nth-depth").value || 4);
      if (!focal) {
        nthStatusEl.textContent = "Focal Entity ID is required.";
        return;
      }
      nthStatusEl.textContent = "Loading multi-tier dependency graph...";
      try {
        const res = await apiJson(
          `${base}/api/v1/operational-resilience/entities/${encodeURIComponent(focal)}/nth-party-graph?max_depth=${maxDepth}`
        );
        nthStatusEl.textContent = `Loaded ${(res.relationships || []).length} relationships; shared providers: ${(res.shared_providers || []).length}`;
        nthResultsEl.innerHTML = (res.relationships || [])
          .map(
            (r) =>
              `<div>Tier ${r.tier}: ${r.source_entity_id} -> ${r.target_entity_id} [${r.evidence_classification}]</div>`
          )
          .join("");
      } catch (err) {
        nthStatusEl.textContent = `Nth-party lookup failed: ${err.message}`;
      }
    });

    const aggBtn = container.querySelector("#rg-run-agg");
    const aggStatusEl = container.querySelector("#rg-agg-status");
    const aggResultsEl = container.querySelector("#rg-agg-results");
    aggBtn.addEventListener("click", async () => {
      const subj = (container.querySelector("#rg-agg-subject").value || "").trim();
      if (!subj) {
        aggStatusEl.textContent = "Subject Entity ID is required.";
        return;
      }
      aggStatusEl.textContent = "Running cross-domain aggregation...";
      try {
        const res = await apiJson(`${base}/api/v1/operational-resilience/aggregations`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ subject_entity_id: subj, max_depth: 3 }),
        });
        aggStatusEl.textContent = `Aggregation ${res.analysis_id} — action_executed=${res.action_executed}`;
        aggResultsEl.innerHTML = `<p>Unavailable/Unknown: ${(res.unknown_or_unavailable || []).join(", ")}</p>`;
      } catch (err) {
        aggStatusEl.textContent = `Aggregation failed: ${err.message}`;
      }
    });
  }

  global.EaiosResilienceGovernancePanel = { render: renderResilienceGovernancePanel };
})(typeof window !== "undefined" ? window : globalThis);
