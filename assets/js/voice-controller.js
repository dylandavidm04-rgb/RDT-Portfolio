import {
  VOICE_MULTI_VALUE,
  activeFarm,
  canManuallyEnterWorker,
  data,
  isEmpacadoraCoordinator,
  state
} from "./state.js";
import { showToast } from "./utils.js";

const DEFAULT_VOICE_MSG = '🎙️ Escuchando... di la labor, los operativos con su lote y "siguiente"';
const EMPACADORA_VOICE_MSG = '🎙️ Escuchando... di la labor, los operativos (lote opcional) y "siguiente"';

function getDefaultVoiceMessage() {
  return isEmpacadoraCoordinator() ? EMPACADORA_VOICE_MSG : DEFAULT_VOICE_MSG;
}
let recognition = null;
let processedFinalIndex = -1;

function notifyComboboxSync(selectEl, detail = {}) {
  selectEl?.dispatchEvent(new CustomEvent("rdt:sync-combobox", { detail }));
}

export function clearVoiceSelectedWorkers({ preserveInput = false } = {}) {
  state.voiceSelectedWorkers = [];
  const select = document.getElementById("pre-worker");
  select?.querySelector('option[data-voice-multi="true"]')?.remove();
  if (select && select.value === VOICE_MULTI_VALUE) {
    select.value = "";
  }
  const loteInput = document.getElementById("pre-lote");
  if (loteInput) {
    delete loteInput.dataset.perWorkerLots;
  }
  notifyComboboxSync(select, { preserveInput });
}

export function setVoiceSelectedWorkers(workersList, { preserveInput = false } = {}) {
  const valid = Array.isArray(workersList)
    ? workersList.filter((w) => w && typeof w.code === "string" && w.code.trim() && typeof w.name === "string" && w.name.trim())
    : [];
  state.voiceSelectedWorkers = valid.map((w) => ({
    code: w.code.trim(),
    name: w.name.trim(),
    location: typeof w.location === "string" ? w.location.trim() : ""
  }));
  const select = document.getElementById("pre-worker");
  const loteInput = document.getElementById("pre-lote");
  if (select) {
    select.querySelector('option[data-voice-multi="true"]')?.remove();
  }

  const withLocations = state.voiceSelectedWorkers.filter((w) => Boolean(w.location));
  const distinctLocations = [...new Set(withLocations.map((w) => w.location))];
  if (loteInput) {
    if (state.voiceSelectedWorkers.length > 1 && (distinctLocations.length > 1 || withLocations.length > 0)) {
      loteInput.value = distinctLocations.length === 1 && withLocations.length === state.voiceSelectedWorkers.length
        ? distinctLocations[0]
        : state.voiceSelectedWorkers
          .map((w) => (w.location ? `${w.name.split(/\s+/)[0]}: ${w.location}` : ""))
          .filter(Boolean)
          .join(" · ") || loteInput.value;
      if (distinctLocations.length > 1) {
        loteInput.dataset.perWorkerLots = "true";
      } else {
        delete loteInput.dataset.perWorkerLots;
      }
    } else if (state.voiceSelectedWorkers.length === 1 && state.voiceSelectedWorkers[0].location) {
      loteInput.value = state.voiceSelectedWorkers[0].location;
      delete loteInput.dataset.perWorkerLots;
    }
  }

  if (canManuallyEnterWorker()) {
    const codeInput = document.getElementById("pre-worker-code");
    const nameInput = document.getElementById("pre-worker-name");
    if (state.voiceSelectedWorkers.length === 1) {
      if (codeInput) codeInput.value = state.voiceSelectedWorkers[0].code;
      if (nameInput) nameInput.value = state.voiceSelectedWorkers[0].name;
    } else if (state.voiceSelectedWorkers.length > 1) {
      if (codeInput) codeInput.value = state.voiceSelectedWorkers.map((w) => w.code).join(", ");
      if (nameInput) nameInput.value = state.voiceSelectedWorkers.map((w) => w.name).join(", ");
    }
    return;
  }
  if (!select) return;
  if (state.voiceSelectedWorkers.length === 0) {
    select.value = "";
  } else if (state.voiceSelectedWorkers.length === 1) {
    select.value = state.voiceSelectedWorkers[0].code;
  } else if (state.voiceSelectedWorkers.length > 1) {
    const multiOpt = document.createElement("option");
    multiOpt.value = VOICE_MULTI_VALUE;
    multiOpt.dataset.voiceMulti = "true";
    const workerLabels = state.voiceSelectedWorkers.map((w) => (
      w.location ? `${w.code} — ${w.name} (${w.location})` : `${w.code} — ${w.name}`
    ));
    multiOpt.textContent = `${state.voiceSelectedWorkers.length} operativos: ${workerLabels.join(", ")}`;
    if (select.options.length > 0) {
      select.insertBefore(multiOpt, select.options[1] || null);
    } else {
      select.append(multiOpt);
    }
    select.value = VOICE_MULTI_VALUE;
  }
  notifyComboboxSync(select, { preserveInput });
}

function stopListening() {
  const voiceBtn = document.getElementById("pre-voice-btn");
  const voiceMsg = document.getElementById("pre-voice-msg");
  if (voiceBtn) {
    voiceBtn.classList.remove("recording");
    voiceBtn.setAttribute("aria-pressed", "false");
  }
  if (voiceMsg) {
    voiceMsg.textContent = getDefaultVoiceMessage();
    voiceMsg.hidden = true;
  }
  recognition = null;
  processedFinalIndex = -1;
}

export function stopPrerepartoVoice() {
  if (recognition) {
    try {
      recognition.stop();
    } catch (_err) {}
  }
  stopListening();
}

function applySingleStepToForm(step) {
  const rawWorkers = Array.isArray(step.workers) && step.workers.length
    ? step.workers
    : (step.worker ? [step.worker] : []);
  const sharedStepLoc = (!Array.isArray(step.locations) || step.locations.length <= 1)
    ? (step.location || "")
    : "";
  const dictatedWorkers = rawWorkers.map((w) => ({
    code: w.code,
    name: w.name,
    location: w.location !== undefined ? w.location : sharedStepLoc
  }));

  if (step.labor) {
    const laborSelect = document.getElementById("pre-labor");
    if (laborSelect) {
      laborSelect.value = step.labor.id;
      notifyComboboxSync(laborSelect);
    }
  }

  const loteInput = document.getElementById("pre-lote");

  if (dictatedWorkers.length > 0) {
    const laborSelect = document.getElementById("pre-labor");
    const select = document.getElementById("pre-worker");
    if (!step.labor && laborSelect && laborSelect.value) {
      let existing = [];
      if (state.voiceSelectedWorkers.length > 0) {
        existing = state.voiceSelectedWorkers.map((w) => ({ ...w }));
      } else if (!canManuallyEnterWorker() && select && select.value && state.workerDirectory.has(select.value)) {
        const currentLote = loteInput && !loteInput.dataset.perWorkerLots ? loteInput.value.trim() : "";
        existing = [{
          code: select.value,
          name: state.workerDirectory.get(select.value),
          location: currentLote
        }];
      }
      const merged = existing.slice();
      for (const w of dictatedWorkers) {
        const existingMatch = merged.find((item) => (
          item.code === w.code && (!item.location || !w.location || item.location === w.location)
        ));
        if (existingMatch) {
          if (w.location) existingMatch.location = w.location;
        } else {
          merged.push(w);
        }
      }
      setVoiceSelectedWorkers(merged);
    } else {
      setVoiceSelectedWorkers(dictatedWorkers);
    }
  } else if (step.location) {
    if (state.voiceSelectedWorkers.length > 0) {
      const withoutLoc = state.voiceSelectedWorkers.filter((w) => !w.location);
      if (withoutLoc.length > 0) {
        for (const w of withoutLoc) {
          w.location = step.location;
        }
      } else {
        state.voiceSelectedWorkers[state.voiceSelectedWorkers.length - 1].location = step.location;
      }
      setVoiceSelectedWorkers(state.voiceSelectedWorkers);
    } else if (loteInput) {
      loteInput.value = step.location;
      delete loteInput.dataset.perWorkerLots;
    }
  }

  if (step.location && dictatedWorkers.length === 0 && state.voiceSelectedWorkers.length === 0 && loteInput) {
    loteInput.value = step.location;
  }

  return dictatedWorkers;
}

export function initPrerepartoVoice({ onSubmitEntry, onSyncDraft } = {}) {
  const voiceBtn = document.getElementById("pre-voice-btn");
  const voiceMsg = document.getElementById("pre-voice-msg");
  if (!voiceBtn || !voiceMsg) return;

  function applyTranscript(rawTranscript) {
    const parser = window.RDTVoiceParser;
    const coordinatorType = state.currentUser?.coordinatorType === "Empacadora" ? "Empacadora" : "Campo";
    const laborsPool = state.allLaborsCatalog.length ? state.allLaborsCatalog : data.labors;
    const parsed = parser
      ? parser.parsePrerepartoTranscript(rawTranscript, state.currentFarmWorkers, laborsPool, { coordinatorType })
      : { labor: null, rejectedLabor: null, workers: [], worker: null, location: "", rejectedEmpacadora: false, submitAfter: false, steps: [] };
    const steps = Array.isArray(parsed.steps) && parsed.steps.length ? parsed.steps : [parsed];

    const rejectedEmpacadora = Boolean(
      parsed.rejectedEmpacadora || steps.some((step) => step.rejectedEmpacadora)
    );
    const rejectedLabor = parsed.rejectedLabor || steps.find((step) => step.rejectedLabor)?.rejectedLabor || null;
    const unrecognizedCodes = [];
    const ambiguousTokens = [];
    for (const step of steps) {
      for (const code of step.unrecognizedCodes || []) {
        if (!unrecognizedCodes.includes(code)) unrecognizedCodes.push(code);
      }
      for (const token of step.ambiguousTokens || []) {
        if (!ambiguousTokens.includes(token)) ambiguousTokens.push(token);
      }
    }

    let anyRecognized = false;
    const committedSummaries = [];
    let pendingParts = [];

    for (const step of steps) {
      if (step.rejectedLabor) continue;
      const dictatedWorkers = applySingleStepToForm(step);
      const hasStepContent = Boolean(step.labor || dictatedWorkers.length > 0 || step.location);
      const stepHasInvalidCode = Array.isArray(step.unrecognizedCodes) && step.unrecognizedCodes.length > 0;
      if (hasStepContent || step.submitAfter) {
        anyRecognized = true;
      }

      if (step.submitAfter && !step.rejectedEmpacadora && !stepHasInvalidCode) {
        const result = onSubmitEntry ? onSubmitEntry({ fromVoice: true, silentToast: true }) : null;
        if (result) {
          const workerSummary = result.workers
            .map((w) => (w.location ? `${w.name} [${w.location}]` : w.name))
            .join(", ");
          committedSummaries.push(`${result.labor.name} (${workerSummary})`);
          pendingParts = [];
        }
      } else if (hasStepContent) {
        pendingParts = [];
        const activeLaborId = step.labor?.id || document.getElementById("pre-labor")?.value;
        const activeLabor = data.labors.find((item) => item.id === activeLaborId);
        if (activeLabor) pendingParts.push(activeLabor.name);
        if (state.voiceSelectedWorkers.length === 1) {
          const w = state.voiceSelectedWorkers[0];
          pendingParts.push(w.location ? `${w.name} (${w.code} · ${w.location})` : `${w.name} (${w.code})`);
        } else if (state.voiceSelectedWorkers.length > 1) {
          pendingParts.push(
            `${state.voiceSelectedWorkers.length} operativos (${state.voiceSelectedWorkers.map((w) => (
              w.location ? `${w.name} [${w.location}]` : `${w.name} [${w.code}]`
            )).join(", ")})`
          );
        } else if (step.location) {
          pendingParts.push(step.location);
        }
      }
    }

    if (state.hasUnsavedPrereparto && onSyncDraft) {
      onSyncDraft();
    }

    if (rejectedLabor) {
      showToast(
        `La labor "${rejectedLabor.name}" pertenece a ${rejectedLabor.coordinatorType || "otro tipo"} y no está disponible para ${coordinatorType}.`,
        "error"
      );
    } else if (rejectedEmpacadora) {
      showToast('Solo los coordinadores de Empacadora pueden asignar "Empacadora" como lote.', "error");
    } else if (unrecognizedCodes.length > 0) {
      showToast(
        `Código(s) no encontrados en el padrón de ${activeFarm() || "la finca"}: ${unrecognizedCodes.join(", ")}. Verifica antes de asignar.`,
        "error"
      );
    } else if (ambiguousTokens.length > 0 && committedSummaries.length === 0) {
      showToast(
        `Nombre ambiguo (${ambiguousTokens.join(", ")}): dicta el nombre completo o el código del operario.`,
        "error"
      );
    } else if (committedSummaries.length > 0) {
      const committedMsg = `Asignado: ${committedSummaries.join(" · ")}`;
      const fullMsg = pendingParts.length > 0
        ? `${committedMsg} · En formulario: ${pendingParts.join(" · ")}`
        : `${committedMsg} · Di la siguiente labor`;
      showToast(fullMsg);
      if (recognition) {
        voiceMsg.textContent = "🎙️ Asignación agregada. Di la siguiente labor y sus operativos…";
      }
    } else if (pendingParts.length > 0) {
      showToast(`Dictado: ${pendingParts.join(" · ")}`);
    } else if (!anyRecognized) {
      showToast("No se reconoció la labor o los operativos en el dictado.", "error");
    }
  }

  voiceBtn.addEventListener("click", async () => {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      showToast("El dictado por voz no está disponible en este navegador.", "error");
      return;
    }
    if (recognition) {
      recognition.stop();
      stopListening();
      return;
    }

    const instance = new SpeechRecognition();
    instance.lang = "es-CO";
    instance.continuous = true;
    instance.interimResults = true;
    instance.maxAlternatives = 1;

    if (typeof SpeechRecognition.available === "function") {
      try {
        const localStatus = await SpeechRecognition.available({
          langs: ["es-CO"],
          processLocally: true
        });
        if (localStatus === "available" || localStatus === "readily") {
          instance.processLocally = true;
        } else if (!navigator.onLine) {
          showToast(
            "Sin conexión: instala el paquete de voz en español del navegador o captura la tarea manualmente.",
            "error"
          );
          return;
        }
      } catch (_availErr) {}
    }

    recognition = instance;
    processedFinalIndex = -1;
    voiceBtn.classList.add("recording");
    voiceBtn.setAttribute("aria-pressed", "true");
    voiceMsg.textContent = getDefaultVoiceMessage();
    voiceMsg.hidden = false;

    recognition.onresult = (event) => {
      let interim = "";
      let finalTranscript = "";
      const startIdx = typeof event.resultIndex === "number" ? event.resultIndex : 0;
      for (let i = startIdx; i < event.results.length; i += 1) {
        const result = event.results[i];
        if (result.isFinal) {
          if (i > processedFinalIndex) {
            processedFinalIndex = i;
            finalTranscript += ` ${result[0].transcript}`;
          }
        } else {
          interim += result[0].transcript;
        }
      }
      if (interim) {
        voiceMsg.textContent = `🎙️ "${interim.trim()}"`;
      }
      if (finalTranscript.trim()) {
        applyTranscript(finalTranscript.trim());
      }
    };

    recognition.onerror = (event) => {
      if (event.error === "network") {
        showToast(
          "Sin conexión: el dictado por voz requiere internet o paquete de voz en español instalado en el dispositivo.",
          "error"
        );
      } else if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        showToast("Permiso de micrófono denegado en el navegador.", "error");
      } else if (event.error === "no-speech") {
        showToast("No se detectó voz. Intenta hablar más cerca del micrófono.", "error");
      } else if (event.error !== "aborted") {
        showToast("No se pudo capturar el audio del micrófono.", "error");
      }
      stopListening();
    };

    recognition.onend = stopListening;
    try {
      recognition.start();
    } catch (_err) {
      stopListening();
    }
  });
}
