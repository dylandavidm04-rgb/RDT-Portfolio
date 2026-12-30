import { apiRequest, downloadWorkbookFromApi } from "../api-client.js";
import { adminData, data, isFarmAdmin, state } from "../state.js";
import { escapeHtml, formatDate, formatLongSpanishDate, reportStatusLabel, showToast } from "../utils.js";
import { renderAdminCharts } from "./admin-charts.js";

export function buildDashboardQuery() {
  const params = new URLSearchParams();
  if (!isFarmAdmin() && state.adminSelectedFarmFilter) {
    params.set("farm", state.adminSelectedFarmFilter);
  }
  if (state.dashStatusFilter && state.dashStatusFilter !== "ALL") {
    params.set("status", state.dashStatusFilter);
  }
  if (state.dashSectionFilter && state.dashSectionFilter !== "ALL") {
    params.set("section", state.dashSectionFilter);
  }
  if (state.dashDaysRange) {
    params.set("days", String(state.dashDaysRange));
  }
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

export async function exportAdminReport(reportId, farm, date, button) {
  return downloadWorkbookFromApi(
    `/api/admin/reports/${encodeURIComponent(reportId)}/export`,
    farm,
    date,
    button,
    "No se pudo exportar el reporte desde administración."
  );
}

export function renderAdminDashboard() {
  const dash = adminData.dashboard;
  if (!dash) return;
  const metrics = dash.metrics || {};
  const coords = metrics.coordinators || { total: 0, campo: 0, empacadora: 0 };
  const labors = metrics.labors || { total: 0, campo: 0, empacadora: 0, custom: 0 };
  const reportsSummary = metrics.reportsSummary || { total: 0, prereparto: 0, enJornada: 0, enviado: 0 };

  document.getElementById("dash-kpi-workers").textContent = String(metrics.activeWorkers || 0);
  document.getElementById("dash-kpi-workers-sub").textContent = dash.farm
    ? `Activos en ${dash.farm}`
    : "En todas las fincas";

  document.getElementById("dash-kpi-coordinators").textContent = String(coords.total || 0);
  document.getElementById("dash-kpi-coord-campo").textContent = `${coords.campo || 0} Campo`;
  document.getElementById("dash-kpi-coord-empacadora").textContent = `${coords.empacadora || 0} Empacadora`;

  document.getElementById("dash-kpi-labors").textContent = String(labors.total || 0);
  document.getElementById("dash-kpi-labors-campo").textContent = `${labors.campo || 0} Campo`;
  document.getElementById("dash-kpi-labors-empacadora").textContent = `${labors.empacadora || 0} Empacadora`;

  document.getElementById("dash-kpi-reports-total").textContent = String(reportsSummary.total || 0);
  document.getElementById("dash-kpi-prereparto").textContent = `${reportsSummary.prereparto || 0} programados`;
  document.getElementById("dash-kpi-jornada").textContent = `${reportsSummary.enJornada || 0} en jornada`;
  document.getElementById("dash-kpi-enviado").textContent = `${reportsSummary.enviado || 0} cerrados`;

  renderAdminCharts(dash);

  const recentSubtitle = document.getElementById("dash-recent-subtitle");
  const recentList = document.getElementById("dash-recent-reports");
  const recentEmpty = document.getElementById("dash-recent-empty");
  const filtered = (dash.recentReports || []).filter((report) => {
    if (state.dashStatusFilter !== "ALL" && report.status !== state.dashStatusFilter) return false;
    if (state.dashSectionFilter !== "ALL" && (report.coordinatorType || "Campo") !== state.dashSectionFilter) return false;
    return true;
  });

  if (recentSubtitle) {
    const countLabel = `${filtered.length} ${filtered.length === 1 ? "jornada" : "jornadas"}`;
    recentSubtitle.textContent = dash.farm
      ? `Seguimiento operativo de jornadas en ${dash.farm}${dash.company ? ` (${dash.company})` : ""} (${countLabel}).`
      : `Seguimiento operativo de jornadas (${countLabel}).`;
  }

  recentEmpty.hidden = filtered.length > 0;
  recentList.innerHTML = filtered.map((report) => {
    const statusClass = report.status === "ENVIADO"
      ? "sent"
      : report.status === "EN_JORNADA" ? "active" : "draft";
    const statusText = reportStatusLabel(report.status);
    const sectionTag = report.coordinatorType === "Empacadora" ? "Empacadora" : "Campo";
    const progressText = report.status === "BORRADOR"
      ? `${report.pendingCount || 0} por confirmar`
      : `${report.completedTasksCount || 0}/${report.taskCount || 0} tareas cerradas`;
    return `
      <article class="dash-report-row">
        <div class="dash-report-main">
          <div class="dash-report-title">
            <strong>${escapeHtml(formatDate(report.date))}</strong>
            <span class="table-status ${statusClass}">${escapeHtml(statusText)}</span>
            <span class="admin-tag">${escapeHtml(sectionTag)}</span>
            ${!dash.farm ? `<span class="admin-tag">${escapeHtml(report.farm)}</span>` : ""}
          </div>
          <div class="dash-report-sub">
            ${escapeHtml(report.coordinatorName || "Coordinador")} · ${report.workerCount || 0} ${(report.workerCount || 0) === 1 ? "operativo" : "operativos"} · ${report.taskCount || 0} ${(report.taskCount || 0) === 1 ? "tarea" : "tareas"} · ${escapeHtml(progressText)}
          </div>
        </div>
        <div class="dash-report-metrics">
          <button type="button" class="dash-report-view" data-dash-view="${escapeHtml(report.id)}" aria-label="Ver reporte del ${escapeHtml(formatDate(report.date))}">Ver</button>
          <button type="button" class="dash-report-export" data-dash-export="${escapeHtml(report.id)}" data-farm="${escapeHtml(report.farm)}" data-date="${escapeHtml(report.date)}">Excel</button>
        </div>
      </article>`;
  }).join("");
}

function attendanceBadge(attendance) {
  if (attendance === "PRESENTE") return { label: "Presente", className: "is-present" };
  if (attendance === "AUSENTE") return { label: "Ausente", className: "is-absent" };
  return { label: "Pendiente", className: "is-pending" };
}

function noveltyLabel(novelty) {
  const match = (data?.novedades || []).find((item) => item.value === novelty);
  return match ? match.label : (novelty || "Ninguna");
}

function formatDetailQuantity(detail, reportStatus) {
  if (detail.attendance === "AUSENTE") return `0 ${detail.unit || ""}`.trim();
  const raw = detail.quantity;
  const emptyValue = raw === "" || raw === null || raw === undefined;
  if (emptyValue || (reportStatus === "BORRADOR" && Number(raw) === 0)) return "—";
  return `${raw} ${detail.unit || ""}`.trim();
}

function formatDetailHours(detail) {
  const raw = detail.hours;
  if (raw === "" || raw === null || raw === undefined) return "—";
  return `${raw} h`;
}

export function renderAdminReportModal(report) {
  const dialog = document.getElementById("admin-report-dialog");
  if (!dialog) return;
  const details = Array.isArray(report.details) ? report.details : [];
  const statusClass = report.status === "ENVIADO"
    ? "sent"
    : report.status === "EN_JORNADA" ? "active" : "draft";
  const statusText = reportStatusLabel(report.status);
  const sectionTag = report.coordinatorType === "Empacadora" ? "Empacadora" : "Campo";
  const uniqueWorkers = new Set(details.map((d) => d.workerCode)).size;
  const totalHours = details.reduce((sum, d) => {
    const val = Number(d.hours);
    return Number.isFinite(val) ? sum + val : sum;
  }, 0);
  const completedCount = details.filter((d) => (
    report.status === "ENVIADO" || d.attendance === "AUSENTE" || (Number(d.quantity) >= 0 && d.hours !== null && d.hours !== "")
  )).length;
  const laborNameById = new Map(
    (adminData.labors || []).map((labor) => [labor.id, labor.name])
  );

  document.getElementById("admin-report-dialog-tags").innerHTML = `
    <span class="table-status ${statusClass}">${escapeHtml(statusText)}</span>
    <span class="admin-tag">${escapeHtml(sectionTag)}</span>
    <span class="admin-tag">${escapeHtml(report.farm || "—")}${report.company ? ` · ${escapeHtml(report.company)}` : ""}</span>
  `;
  document.getElementById("admin-report-dialog-title").textContent = formatLongSpanishDate(report.date) || formatDate(report.date);
  document.getElementById("admin-report-dialog-subtitle").textContent = `${report.coordinator || "Coordinador"} · ${formatDate(report.date)}${report.section ? ` · Sección ${report.section}` : ""}`;

  document.getElementById("admin-report-summary").innerHTML = `
    <div class="admin-report-stat"><span>Operativos</span><strong>${uniqueWorkers}</strong></div>
    <div class="admin-report-stat"><span>Tareas</span><strong>${details.length}</strong></div>
    <div class="admin-report-stat"><span>Completadas</span><strong>${completedCount}/${details.length}</strong></div>
    <div class="admin-report-stat"><span>Horas</span><strong>${Number(totalHours.toFixed(2))} h</strong></div>
  `;

  const detailsContainer = document.getElementById("admin-report-details");
  if (details.length === 0) {
    detailsContainer.innerHTML = '<p class="admin-empty">Este reporte aún no tiene tareas registradas.</p>';
  } else {
    detailsContainer.innerHTML = `
      <div class="admin-report-table-wrap">
        <table class="admin-report-table">
          <thead>
            <tr>
              <th>Operativo</th>
              <th>Labor</th>
              <th>Lote / Área</th>
              <th>Asistencia</th>
              <th>Cantidad</th>
              <th>Horas</th>
              <th>Novedad</th>
            </tr>
          </thead>
          <tbody>
            ${details.map((detail) => {
              const att = attendanceBadge(detail.attendance);
              const laborName = detail.laborName || laborNameById.get(detail.laborId) || detail.laborId || "—";
              const novelty = noveltyLabel(detail.novelty);
              const obs = String(detail.observation || "").trim();
              return `
                <tr>
                  <td data-label="Operativo">
                    <div class="admin-report-worker">
                      <strong>${escapeHtml(detail.workerName || "—")}</strong>
                      <small>Cód. ${escapeHtml(detail.workerCode || "—")}</small>
                    </div>
                  </td>
                  <td data-label="Labor">${escapeHtml(laborName)}</td>
                  <td data-label="Lote / Área">${escapeHtml(String(detail.location || "").trim() || "—")}</td>
                  <td data-label="Asistencia"><span class="admin-report-att ${att.className}">${escapeHtml(att.label)}</span></td>
                  <td data-label="Cantidad">${escapeHtml(formatDetailQuantity(detail, report.status))}</td>
                  <td data-label="Horas">${escapeHtml(formatDetailHours(detail))}</td>
                  <td data-label="Novedad">
                    <div>${escapeHtml(novelty)}</div>
                    ${obs ? `<small class="admin-report-obs">${escapeHtml(obs)}</small>` : ""}
                  </td>
                </tr>`;
            }).join("")}
          </tbody>
        </table>
      </div>
    `;
  }

  const exportBtn = document.getElementById("admin-report-export-btn");
  if (exportBtn) {
    exportBtn.dataset.reportId = report.id || "";
    exportBtn.dataset.farm = report.farm || "";
    exportBtn.dataset.date = report.date || "";
  }
  dialog.showModal();
}

export async function viewAdminReport(reportId, button) {
  if (!reportId) return;
  if (button) button.disabled = true;
  try {
    const result = await apiRequest(`/api/admin/reports/${encodeURIComponent(reportId)}`);
    if (!result?.report) {
      showToast("No se encontró el reporte solicitado.", "error");
      return;
    }
    renderAdminReportModal(result.report);
  } catch (error) {
    console.error("No se pudo cargar el detalle del reporte.", error);
    showToast(error.message || "No se pudo abrir el reporte.", "error");
  } finally {
    if (button) button.disabled = false;
  }
}

export async function loadAdminDashboard() {
  const dashboard = await apiRequest(`/api/admin/dashboard${buildDashboardQuery()}`);
  adminData.dashboard = dashboard;
  renderAdminDashboard();
}
