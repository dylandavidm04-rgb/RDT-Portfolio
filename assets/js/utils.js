export const REASSIGNED_OBSERVATION_PATTERN = /Tarea reasignada a (.+?)\s*\([^)]+\)\.?$/;
const REASSIGNED_SUFFIX_SPLIT_PATTERN = /^(?:(.*?)\s*·\s*)?(Tarea reasignada a .+?\.?)$/;

let toastTimer;

export function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

export function createId() {
  return window.crypto && typeof window.crypto.randomUUID === "function"
    ? window.crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function localDateString(daysFromToday = 0) {
  const date = new Date();
  date.setDate(date.getDate() + daysFromToday);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export function formatDate(date) {
  if (!date) return "—";
  const parsed = new Date(`${date}T00:00:00`);
  return Number.isNaN(parsed.getTime())
    ? date
    : new Intl.DateTimeFormat("es-CO", { day: "2-digit", month: "2-digit", year: "numeric" }).format(parsed);
}

export function formatLongSpanishDate(dateString) {
  if (!dateString) return "";
  const parsed = new Date(`${dateString}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return dateString;
  const formatted = new Intl.DateTimeFormat("es-CO", {
    weekday: "long",
    day: "numeric",
    month: "long"
  }).format(parsed);
  return formatted.charAt(0).toUpperCase() + formatted.slice(1);
}

export function reportStatusLabel(status) {
  if (status === "ENVIADO") return "Enviado a nómina";
  if (status === "EN_JORNADA") return "En jornada";
  return "Programado";
}

export function showToast(message, type = "success") {
  const toast = document.getElementById("toast");
  if (!toast) return;
  window.clearTimeout(toastTimer);
  toast.textContent = message;
  toast.classList.toggle("toast-error", type === "error");
  toast.classList.add("show");
  toastTimer = window.setTimeout(() => toast.classList.remove("show"), 3600);
}

export function splitAbsentObservation(rawObservation) {
  const trimmed = String(rawObservation || "").trim();
  if (!trimmed) return { detail: "", reassignedClause: "" };
  const match = trimmed.match(REASSIGNED_SUFFIX_SPLIT_PATTERN);
  if (match && REASSIGNED_OBSERVATION_PATTERN.test(match[2])) {
    return {
      detail: (match[1] || "").trim(),
      reassignedClause: match[2].trim()
    };
  }
  return { detail: trimmed, reassignedClause: "" };
}

export function buildAbsentObservation(detailText, reassignedClause) {
  const cleanDetail = String(detailText || "").trim();
  const cleanClause = String(reassignedClause || "").trim();
  if (cleanDetail && cleanClause) {
    return `${cleanDetail} · ${cleanClause}`.slice(0, 200);
  }
  return (cleanDetail || cleanClause).slice(0, 200);
}
