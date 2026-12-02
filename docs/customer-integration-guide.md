# EAIOS Customer Integration Guide (Controlled Pilot)

## 1. Overview & Boundaries
EAIOS is a vendor-neutral Enterprise Agentic AI integration, orchestration, and governance platform. Customers bring existing agents and frameworks; EAIOS enforces tenant isolation, Four-Eyes human approval (`RECOMMENDATION != ACTION`), and immutable `DBExecutionAuditTrailEvent` auditing.
- **Controlled Pilot Boundaries:** `external_dispatch=0` (`FAIL-CLOSED`), synthetic/non-sensitive data only, WSO2 closed (`F35`), not GA or regulatory certification.

## 2. Python SDK (`EAIOSClient`)
- **Module:** `src/pkg/sdk/eaios_client.py`
- **Auth & Headers:** Bearer JWT (`Authorization: Bearer <token>`), `X-Correlation-ID`, bounded `timeout_seconds`.
- **Methods:** `health_ready()`, `submit_oro_recommendation()`, `list_executions()`, `get_execution()`, `submit_decision()`.

## 3. Runnable Reference Integrations
- **Framework-based:** `examples/integrations/framework_agent_demo.py` (`run_framework_agent`)
- **Generic Python/REST:** `examples/integrations/generic_rest_agent_demo.py` (`inspect_and_list`)

## 4. Reusable Workflow Templates & Degradation
- **Registry:** `src/pkg/workflows/templates.py` (`WorkflowTemplate`, `WorkflowTemplateRegistry.register()`, `compose()`, `execute()`).
- **Domains:** `oro.third_party_disruption` v`1.0.0` (`src/domains/operational_resilience/oro_template.py`) and `tprm.vendor_onboarding` v`1.0.0` (`src/domains/tprm/vendor_onboarding_template.py`).
- **Degradation:** Timeouts or failed steps produce `DEGRADED_PARTIAL` with `evidence_completeness` and `step_metrics`.

## 5. Customer Onboarding & Pre-Flight
- **Module:** `src/pkg/onboarding/customer_onboarding.py` (`validate_deployment_environment`, `validate_tenant_onboarding`).
- **Control Plane:** `src/pkg/onboarding/admin_control_plane.py` (`summarize_tenant_operations`, `export_redacted_diagnostics`).
