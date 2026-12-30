import { state } from "../state.js";

export function renderHome() {
  const plannedReports = state.reports.filter((report) => report.status === "BORRADOR");
  const activeReports = state.reports.filter((report) => report.status === "EN_JORNADA");
  const pendingAttendance = plannedReports.reduce((count, report) => (
    count + (report.details || []).filter((detail) => (
      !detail.attendance || detail.attendance === "PENDIENTE"
    )).length
  ), 0);
  const activeDetails = activeReports.flatMap((report) => report.details || []);
  const completedDetails = activeReports.reduce((count, report) => {
    const details = report.details || [];
    const workersWithPositiveHours = new Set(
      details
        .filter((d) => (
          d.attendance !== "AUSENTE"
          && d.hours !== null && d.hours !== undefined && String(d.hours).trim() !== ""
          && Number(d.hours) > 0
        ))
        .map((d) => String(d.workerCode || "").trim())
        .filter(Boolean)
    );
    return count + details.filter((detail) => {
      if (detail.attendance === "AUSENTE") return true;
      const qtyRaw = String(detail.quantity ?? "").trim();
      const hrsRaw = String(detail.hours ?? "").trim();
      if (qtyRaw === "" || !Number.isFinite(Number(qtyRaw)) || Number(qtyRaw) < 0) return false;
      if (hrsRaw === "" || !Number.isFinite(Number(hrsRaw)) || Number(hrsRaw) < 0) return false;
      const numHrs = Number(hrsRaw);
      if (numHrs > 0) return true;
      const code = String(detail.workerCode || "").trim();
      return Boolean(code && workersWithPositiveHours.has(code));
    }).length;
  }, 0);

  document.getElementById("home-pre-badge").textContent = (
    `${plannedReports.length} ${plannedReports.length === 1 ? "programada" : "programadas"}`
  );
  document.getElementById("home-rep-badge").textContent = (
    `${pendingAttendance} ${pendingAttendance === 1 ? "persona" : "personas"} por confirmar`
  );
  document.getElementById("home-cie-badge").textContent = (
    `${completedDetails}/${activeDetails.length} tareas completas`
  );
}
