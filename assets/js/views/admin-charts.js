/**
 * Gráficos SVG interactivos del Dashboard administrativo (evolución diaria,
 * dona de estados, top de labores y comparativo por finca o coordinador).
 */
import { escapeHtml } from "../utils.js";

const SHORT_MONTHS = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];

let tooltipBound = false;

function formatShortDay(isoDate) {
  if (!isoDate || typeof isoDate !== "string") return "";
  const parts = isoDate.split("-");
  if (parts.length !== 3) return isoDate;
  const monthIdx = Number(parts[1]) - 1;
  const day = Number(parts[2]);
  if (!Number.isInteger(monthIdx) || monthIdx < 0 || monthIdx > 11 || !Number.isFinite(day)) {
    return isoDate;
  }
  return `${day} ${SHORT_MONTHS[monthIdx]}`;
}

function getTooltipEl() {
  return document.getElementById("dash-chart-tooltip");
}

function showTooltip(event, html) {
  const tip = getTooltipEl();
  if (!tip) return;
  tip.innerHTML = html;
  tip.classList.add("is-visible");
  const pad = 12;
  const rect = tip.getBoundingClientRect();
  let left = event.clientX + pad;
  let top = event.clientY - rect.height - pad;
  if (left + rect.width > window.innerWidth - 8) left = event.clientX - rect.width - pad;
  if (top < 8) top = event.clientY + pad;
  tip.style.left = `${Math.max(8, left)}px`;
  tip.style.top = `${Math.max(8, top)}px`;
}

function hideTooltip() {
  const tip = getTooltipEl();
  if (tip) tip.classList.remove("is-visible");
}

function ensureTooltipDelegation() {
  if (tooltipBound) return;
  const root = document.getElementById("dash-charts-section");
  if (!root) return;
  tooltipBound = true;
  root.addEventListener("mousemove", (event) => {
    const target = event.target.closest("[data-chart-tip]");
    if (!target) {
      hideTooltip();
      return;
    }
    showTooltip(event, decodeURIComponent(target.getAttribute("data-chart-tip") || ""));
  });
  root.addEventListener("mouseleave", hideTooltip);
  const laborsListEl = document.getElementById("dash-chart-labors");
  if (laborsListEl) {
    laborsListEl.addEventListener("scroll", hideTooltip, { passive: true });
  }
}

function renderSparkline(daily) {
  const container = document.getElementById("dash-spark-workers");
  if (!container) return;
  const points = (daily || []).filter((d) => typeof d.attendanceRate === "number");
  if (points.length < 2) {
    container.innerHTML = "";
    return;
  }
  const w = 92;
  const h = 28;
  const pad = 3;
  const vals = points.map((p) => p.attendanceRate);
  const min = Math.min(...vals) - 4;
  const max = Math.max(...vals) + 2;
  const coords = vals.map((v, idx) => {
    const x = pad + (idx / Math.max(vals.length - 1, 1)) * (w - pad * 2);
    const y = h - pad - ((v - min) / Math.max(max - min, 1)) * (h - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
  container.innerHTML = `
    <svg viewBox="0 0 ${w} ${h}" class="dash-spark-svg" aria-hidden="true">
      <polyline fill="none" stroke="var(--primary-mid)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="${coords}" />
    </svg>
  `;
}

function renderKpiEnhancements(dash) {
  const metrics = dash.metrics || {};
  const coords = metrics.coordinators || { total: 0, campo: 0, empacadora: 0 };
  const labors = metrics.labors || { total: 0, campo: 0, empacadora: 0 };
  const reportsSummary = metrics.reportsSummary || { total: 0, prereparto: 0, enJornada: 0, enviado: 0 };
  const charts = dash.charts || {};

  const attPill = document.getElementById("dash-kpi-attendance-pill");
  if (attPill) {
    if (typeof charts.attendanceAvg === "number") {
      attPill.textContent = `${charts.attendanceAvg}% asist.`;
      attPill.hidden = false;
    } else {
      attPill.hidden = true;
    }
  }

  const closeRateEl = document.getElementById("dash-kpi-close-rate");
  if (closeRateEl) {
    const totalRep = reportsSummary.total || 0;
    const pct = totalRep > 0 ? Math.round(((reportsSummary.enviado || 0) / totalRep) * 100) : 0;
    closeRateEl.textContent = `${pct}% cerrados`;
  }

  const coordTotal = Math.max(1, (coords.campo || 0) + (coords.empacadora || 0));
  const barCoordCampo = document.getElementById("dash-bar-coords-campo");
  const barCoordEmp = document.getElementById("dash-bar-coords-emp");
  if (barCoordCampo && barCoordEmp) {
    barCoordCampo.style.width = `${((coords.campo || 0) / coordTotal) * 100}%`;
    barCoordEmp.style.width = `${((coords.empacadora || 0) / coordTotal) * 100}%`;
  }

  const laborTotal = Math.max(1, (labors.campo || 0) + (labors.empacadora || 0));
  const barLaborCampo = document.getElementById("dash-bar-labors-campo");
  const barLaborEmp = document.getElementById("dash-bar-labors-emp");
  if (barLaborCampo && barLaborEmp) {
    barLaborCampo.style.width = `${((labors.campo || 0) / laborTotal) * 100}%`;
    barLaborEmp.style.width = `${((labors.empacadora || 0) / laborTotal) * 100}%`;
  }

  renderSparkline(charts.daily || []);
}

function renderDailyChart(daily) {
  const container = document.getElementById("dash-chart-daily");
  if (!container) return;
  const rows = Array.isArray(daily) ? daily : [];
  const hasAny = rows.some((d) => d.total > 0);
  if (!rows.length || !hasAny) {
    container.innerHTML = '<p class="dash-chart-empty">Aún no hay jornadas registradas en este rango de días.</p>';
    return;
  }

  const W = 640;
  const H = 230;
  const m = { top: 18, right: 40, bottom: 32, left: 32 };
  const cw = W - m.left - m.right;
  const ch = H - m.top - m.bottom;

  const maxStack = Math.max(3, ...rows.map((d) => d.total));
  const stepX = cw / rows.length;
  const barW = Math.min(28, Math.max(8, stepX * 0.56));

  let gridHtml = "";
  const steps = Math.min(4, maxStack);
  for (let i = 0; i <= steps; i += 1) {
    const val = Math.round((maxStack / steps) * i);
    const y = m.top + ch - (ch / steps) * i;
    gridHtml += `
      <line x1="${m.left}" y1="${y.toFixed(1)}" x2="${W - m.right}" y2="${y.toFixed(1)}" stroke="#E2E8F0" stroke-dasharray="3 3" />
      <text x="${m.left - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="10" fill="#64748B">${val}</text>
    `;
  }

  [0, 50, 100].forEach((pct) => {
    const y = m.top + ch - (pct / 100) * ch;
    gridHtml += `<text x="${W - m.right + 6}" y="${(y + 4).toFixed(1)}" text-anchor="start" font-size="10" fill="#64748B">${pct}%</text>`;
  });

  let barsHtml = "";
  const attPoints = [];
  const labelStride = rows.length > 16 ? 4 : rows.length > 8 ? 2 : 1;

  rows.forEach((d, i) => {
    const cx = m.left + stepX * i + stepX / 2;
    const x = cx - barW / 2;
    let currentY = m.top + ch;
    const dayLabel = formatShortDay(d.date);
    const attText = typeof d.attendanceRate === "number" ? `${d.attendanceRate}%` : "Sin confirmar";

    const tip = encodeURIComponent(
      `<div class="dash-tip-title">${escapeHtml(dayLabel)}</div>`
      + `<div class="dash-tip-row"><span>Cerrados</span><strong>${d.closed}</strong></div>`
      + `<div class="dash-tip-row"><span>En jornada</span><strong>${d.active}</strong></div>`
      + `<div class="dash-tip-row"><span>Programados</span><strong>${d.draft}</strong></div>`
      + `<div class="dash-tip-row dash-tip-sep"><span>Asistencia</span><strong>${escapeHtml(attText)}</strong></div>`
    );

    const segments = [
      { val: d.closed, color: "#1B5E20" },
      { val: d.active, color: "#D97706" },
      { val: d.draft, color: "#94A3B8" }
    ];

    segments.forEach((seg) => {
      if (seg.val <= 0) return;
      const h = (seg.val / maxStack) * ch;
      currentY -= h;
      barsHtml += `
        <rect class="dash-chart-bar" x="${x.toFixed(1)}" y="${currentY.toFixed(1)}"
          width="${barW.toFixed(1)}" height="${Math.max(2, h).toFixed(1)}" rx="3"
          fill="${seg.color}" data-chart-tip="${tip}" />
      `;
    });

    if (i % labelStride === 0 || i === rows.length - 1) {
      barsHtml += `<text x="${cx.toFixed(1)}" y="${H - 10}" text-anchor="middle" font-size="10" fill="#64748B">${escapeHtml(dayLabel)}</text>`;
    }

    if (typeof d.attendanceRate === "number") {
      const attY = m.top + ch - (Math.max(0, Math.min(100, d.attendanceRate)) / 100) * ch;
      attPoints.push({ x: cx, y: attY, tip });
    }
  });

  const lineHtml = attPoints.length >= 2
    ? `<polyline fill="none" stroke="#4F46E5" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" points="${attPoints.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}" />`
    : "";
  const dotsHtml = attPoints.map((p) => `
    <circle class="dash-chart-bar" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.5" fill="#FFFFFF" stroke="#4F46E5" stroke-width="2" data-chart-tip="${p.tip}" />
  `).join("");

  container.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" class="dash-chart-svg" role="img" aria-label="Evolución diaria de jornadas y porcentaje de asistencia">
      ${gridHtml}
      ${barsHtml}
      ${lineHtml}
      ${dotsHtml}
    </svg>
  `;
}

function renderStatusDonut(statusTotals) {
  const donutContainer = document.getElementById("dash-chart-donut");
  const legendContainer = document.getElementById("dash-chart-donut-legend");
  if (!donutContainer || !legendContainer) return;

  const totals = statusTotals || { closed: 0, active: 0, draft: 0, total: 0 };
  const total = totals.total || (totals.closed + totals.active + totals.draft);

  const items = [
    { label: "Cerrados", val: totals.closed || 0, color: "#1B5E20" },
    { label: "En jornada", val: totals.active || 0, color: "#D97706" },
    { label: "Programados", val: totals.draft || 0, color: "#94A3B8" }
  ];

  const closePct = total > 0 ? Math.round(((totals.closed || 0) / total) * 100) : 0;
  const R = 58;
  const C = 2 * Math.PI * R;
  let offset = 0;

  const segmentsHtml = total > 0
    ? items.map((item) => {
        if (item.val <= 0) return "";
        const frac = item.val / total;
        const dash = frac * C;
        const tip = encodeURIComponent(
          `<div class="dash-tip-title">${escapeHtml(item.label)}</div>`
          + `<div class="dash-tip-row"><span>Jornadas</span><strong>${item.val} (${Math.round(frac * 100)}%)</strong></div>`
        );
        const seg = `
          <circle class="dash-donut-seg" cx="80" cy="80" r="${R}" fill="none"
            stroke="${item.color}" stroke-width="18"
            stroke-dasharray="${dash.toFixed(2)} ${(C - dash).toFixed(2)}"
            stroke-dashoffset="${(-offset).toFixed(2)}"
            transform="rotate(-90 80 80)"
            data-chart-tip="${tip}" />
        `;
        offset += dash;
        return seg;
      }).join("")
    : "";

  donutContainer.innerHTML = `
    <svg viewBox="0 0 160 160" class="dash-donut-svg" role="img" aria-label="Distribución de estados de jornadas: ${closePct}% cerradas">
      <circle cx="80" cy="80" r="${R}" fill="none" stroke="#F1F5F9" stroke-width="18" />
      ${segmentsHtml}
      <text x="80" y="76" text-anchor="middle" font-size="22" font-weight="800" fill="#1E293B">${closePct}%</text>
      <text x="80" y="94" text-anchor="middle" font-size="11" fill="#64748B">Cerrados</text>
    </svg>
  `;

  legendContainer.innerHTML = items.map((item) => {
    const pct = total > 0 ? Math.round((item.val / total) * 100) : 0;
    return `
      <div class="dash-donut-row">
        <span class="dash-donut-label"><i style="background:${item.color}"></i>${escapeHtml(item.label)}</span>
        <span class="dash-donut-val"><strong>${item.val}</strong> <small>(${pct}%)</small></span>
      </div>
    `;
  }).join("");
}

function renderTopLabors(topLabors) {
  const container = document.getElementById("dash-chart-labors");
  const subEl = document.getElementById("dash-chart-labors-sub");
  if (!container) return;
  const list = Array.isArray(topLabors) ? topLabors : [];
  if (subEl) {
    subEl.textContent = list.length
      ? `Tareas registradas y horas acumuladas por labor (${list.length} ${list.length === 1 ? "labor" : "labores"}).`
      : "Tareas registradas y horas acumuladas por labor.";
  }
  if (!list.length) {
    container.innerHTML = '<p class="dash-chart-empty">No hay tareas registradas todavía para calcular las labores ejecutadas.</p>';
    return;
  }
  const maxTasks = Math.max(1, ...list.map((item) => item.tasks || 0));
  container.innerHTML = list.map((item) => {
    const pct = Math.max(6, Math.round(((item.tasks || 0) / maxTasks) * 100));
    const isEmp = item.section === "Empacadora";
    const barColor = isEmp ? "#4F46E5" : "#2E7D32";
    const tip = encodeURIComponent(
      `<div class="dash-tip-title">${escapeHtml(item.name)}</div>`
      + `<div class="dash-tip-row"><span>Sección</span><strong>${escapeHtml(item.section)}</strong></div>`
      + `<div class="dash-tip-row"><span>Asignaciones</span><strong>${item.tasks}</strong></div>`
      + `<div class="dash-tip-row"><span>Horas</span><strong>${item.hours} h</strong></div>`
    );
    return `
      <div class="dash-hbar-item" data-chart-tip="${tip}">
        <div class="dash-hbar-head">
          <span class="dash-hbar-name">${escapeHtml(item.name)} <small>· ${escapeHtml(item.section)}</small></span>
          <span class="dash-hbar-meta"><strong>${item.tasks}</strong> asig. · ${item.hours} h</span>
        </div>
        <div class="dash-hbar-track">
          <div class="dash-hbar-fill" style="width:${pct}%;background:${barColor}"></div>
        </div>
      </div>
    `;
  }).join("");
}

function renderComparisonChart(comparison, farmName) {
  const container = document.getElementById("dash-chart-compare");
  const titleEl = document.getElementById("dash-chart-compare-title");
  const subEl = document.getElementById("dash-chart-compare-sub");
  if (!container) return;

  const mode = comparison?.mode || "farms";
  const items = Array.isArray(comparison?.items) ? comparison.items : [];

  if (mode === "coordinators") {
    if (titleEl) titleEl.textContent = `Operativos por coordinador${farmName ? ` (${farmName})` : ""}`;
    if (subEl) subEl.textContent = "Operativos asignados a cargo y cierres por coordinador.";
  } else {
    if (titleEl) titleEl.textContent = "Carga operativa por finca";
    if (subEl) subEl.textContent = "Operativos asignados en Campo vs Empacadora por finca.";
  }

  if (!items.length) {
    container.innerHTML = '<p class="dash-chart-empty">No hay datos operativos disponibles para comparar.</p>';
    return;
  }

  const W = 460;
  const H = 205;
  const m = { top: 20, right: 16, bottom: 34, left: 34 };
  const cw = W - m.left - m.right;
  const ch = H - m.top - m.bottom;

  const maxVal = mode === "coordinators"
    ? Math.max(4, ...items.map((g) => g.assignedWorkers || 0))
    : Math.max(4, ...items.map((g) => Math.max(g.campo || 0, g.empacadora || 0)));

  let svg = "";
  for (let i = 0; i <= 4; i += 1) {
    const val = Math.round((maxVal / 4) * i);
    const y = m.top + ch - (ch / 4) * i;
    svg += `
      <line x1="${m.left}" y1="${y.toFixed(1)}" x2="${W - m.right}" y2="${y.toFixed(1)}" stroke="#E2E8F0" stroke-dasharray="3 3" />
      <text x="${m.left - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="10" fill="#64748B">${val}</text>
    `;
  }

  const stepX = cw / items.length;

  items.forEach((g, idx) => {
    const cx = m.left + stepX * idx + stepX / 2;
    if (mode === "farms") {
      const bw = Math.min(28, stepX * 0.28);
      const valA = g.campo || 0;
      const valB = g.empacadora || 0;
      const hA = (valA / maxVal) * ch;
      const hB = (valB / maxVal) * ch;
      const tipA = encodeURIComponent(
        `<div class="dash-tip-title">${escapeHtml(g.label)} · Campo</div>`
        + `<div class="dash-tip-row"><span>Asignados</span><strong>${valA}</strong></div>`
        + `<div class="dash-tip-row"><span>Padrón finca</span><strong>${g.totalWorkers || 0}</strong></div>`
      );
      const tipB = encodeURIComponent(
        `<div class="dash-tip-title">${escapeHtml(g.label)} · Empacadora</div>`
        + `<div class="dash-tip-row"><span>Asignados</span><strong>${valB}</strong></div>`
        + `<div class="dash-tip-row"><span>Padrón finca</span><strong>${g.totalWorkers || 0}</strong></div>`
      );
      if (valA > 0) {
        svg += `<rect class="dash-chart-bar" x="${(cx - bw - 3).toFixed(1)}" y="${(m.top + ch - hA).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(2, hA).toFixed(1)}" rx="4" fill="#2E7D32" data-chart-tip="${tipA}" />`;
        svg += `<text x="${(cx - bw / 2 - 3).toFixed(1)}" y="${(m.top + ch - hA - 5).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="700" fill="#1E293B">${valA}</text>`;
      }
      if (valB > 0) {
        svg += `<rect class="dash-chart-bar" x="${(cx + 3).toFixed(1)}" y="${(m.top + ch - hB).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(2, hB).toFixed(1)}" rx="4" fill="#4F46E5" data-chart-tip="${tipB}" />`;
        svg += `<text x="${(cx + bw / 2 + 3).toFixed(1)}" y="${(m.top + ch - hB - 5).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="700" fill="#1E293B">${valB}</text>`;
      }
    } else {
      const val = g.assignedWorkers || 0;
      const color = g.section === "Empacadora" ? "#4F46E5" : "#2E7D32";
      const h = (val / maxVal) * ch;
      const bw = Math.min(38, stepX * 0.42);
      const tip = encodeURIComponent(
        `<div class="dash-tip-title">${escapeHtml(g.fullName)}</div>`
        + `<div class="dash-tip-row"><span>Sección</span><strong>${escapeHtml(g.section)}</strong></div>`
        + `<div class="dash-tip-row"><span>Operativos a cargo</span><strong>${val}</strong></div>`
        + `<div class="dash-tip-row"><span>Reportes cerrados</span><strong>${g.closedReports || 0}/${g.totalReports || 0}</strong></div>`
      );
      if (val > 0) {
        svg += `<rect class="dash-chart-bar" x="${(cx - bw / 2).toFixed(1)}" y="${(m.top + ch - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(2, h).toFixed(1)}" rx="5" fill="${color}" data-chart-tip="${tip}" />`;
      }
      svg += `<text x="${cx.toFixed(1)}" y="${(m.top + ch - h - 5).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="700" fill="#1E293B">${val}</text>`;
    }
    svg += `<text x="${cx.toFixed(1)}" y="${H - 12}" text-anchor="middle" font-size="11" fill="#64748B">${escapeHtml(g.label)}</text>`;
  });

  container.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" class="dash-chart-svg dash-chart-svg-sm" role="img" aria-label="${escapeHtml(titleEl?.textContent || "Comparativo operativo")}">
      ${svg}
    </svg>
  `;
}

export function renderAdminCharts(dash) {
  if (!dash) return;
  ensureTooltipDelegation();
  renderKpiEnhancements(dash);
  const charts = dash.charts || {};
  renderDailyChart(charts.daily || []);
  renderStatusDonut(charts.statusTotals || null);
  renderTopLabors(charts.topLabors || []);
  renderComparisonChart(charts.comparison || null, dash.farm || null);
}

