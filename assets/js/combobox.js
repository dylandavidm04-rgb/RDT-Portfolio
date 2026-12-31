import { matchesExactSearchKey, normalizeSearchText, scoreSearchEntry } from "./labor-search.js";
import { escapeHtml } from "./utils.js";

export { normalizeSearchText };

/**
 * Convierte un `<select>` existente en un combobox buscable que mantiene el
 * `<select>` sincronizado como fuente de verdad para voz, borradores y pruebas.
 */
export function createSearchableCombobox({
  root,
  input,
  select,
  listbox,
  toggleBtn,
  clearBtn,
  emptyText = "No se encontraron coincidencias.",
  onUserClear = null,
  onUserSelect = null,
  multi = false,
  getSelectedValues = null,
  onCommitMultiValue = null,
  onCommitTokenList = null,
  onBackspaceEmpty = null
}) {
  if (!root || !input || !select || !listbox) {
    return null;
  }

  let items = [];
  let renderedItems = [];
  let isOpen = false;
  let isFiltering = false;
  let activeIndex = -1;
  let syncingFromSelf = false;

  const listboxId = listbox.id || `${input.id || "combobox"}-list`;

  function getMultiValues() {
    if (!multi || typeof getSelectedValues !== "function") return [];
    const values = getSelectedValues();
    return Array.isArray(values) ? values : [];
  }

  function updateClearButton() {
    if (!clearBtn) return;
    const hasContent = Boolean(input.value.trim() || select.value || getMultiValues().length > 0);
    clearBtn.classList.toggle("hidden", !hasContent);
  }

  function filterItems(query) {
    const normQuery = normalizeSearchText(query);
    if (!normQuery) return items.slice();
    const matches = [];
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      const score = scoreSearchEntry(item, normQuery);
      if (score < 0) continue;
      matches.push({ item, score, index });
    }
    matches.sort((a, b) => (a.score - b.score) || (a.index - b.index));
    return matches.map((entry) => entry.item);
  }

  function scrollActiveIntoView() {
    if (activeIndex < 0) return;
    const activeEl = listbox.children[activeIndex];
    if (activeEl && typeof activeEl.scrollIntoView === "function") {
      activeEl.scrollIntoView({ block: "nearest" });
    }
  }

  function updateActiveOption(nextIndex) {
    const options = listbox.querySelectorAll(".pre-combobox-option");
    if (options.length === 0) {
      activeIndex = -1;
      input.removeAttribute("aria-activedescendant");
      return;
    }
    const clamped = ((nextIndex % options.length) + options.length) % options.length;
    activeIndex = clamped;
    options.forEach((optionEl, idx) => {
      optionEl.classList.toggle("is-active", idx === activeIndex);
    });
    const activeEl = options[activeIndex];
    if (activeEl?.id) {
      input.setAttribute("aria-activedescendant", activeEl.id);
    }
    scrollActiveIntoView();
  }

  function renderList() {
    renderedItems = isFiltering ? filterItems(input.value) : items.slice();
    const selectedValue = select.value;
    const multiValues = getMultiValues();
    const multiSet = multiValues.length > 0 ? new Set(multiValues) : null;

    if (renderedItems.length === 0) {
      activeIndex = -1;
      input.removeAttribute("aria-activedescendant");
      listbox.innerHTML = `<li class="pre-combobox-empty" role="presentation">${escapeHtml(emptyText)}</li>`;
      return;
    }

    const fragment = document.createDocumentFragment();
    let selectedRenderIndex = -1;

    renderedItems.forEach((item, idx) => {
      const isInMulti = Boolean(multiSet && multiSet.has(item.value));
      const isSelected = isInMulti || (Boolean(selectedValue) && item.value === selectedValue);
      if (!multiSet && isSelected) selectedRenderIndex = idx;

      const li = document.createElement("li");
      li.id = `${listboxId}-opt-${idx}`;
      li.className = `pre-combobox-option${isSelected ? " is-selected" : ""}`;
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", String(isSelected));
      li.dataset.value = item.value;
      li.dataset.index = String(idx);

      const checkHtml = multi && isInMulti
        ? '<span class="pre-combobox-option-check" aria-hidden="true">✓</span>'
        : "";
      const secondaryHtml = item.secondaryText
        ? `<span class="pre-combobox-option-meta">${escapeHtml(item.secondaryText)}</span>`
        : "";
      li.innerHTML = `
        <span class="pre-combobox-option-main">${checkHtml}${escapeHtml(item.primaryText)}</span>
        ${secondaryHtml}`;
      fragment.append(li);
    });

    listbox.replaceChildren(fragment);

    if (selectedRenderIndex !== -1) {
      updateActiveOption(selectedRenderIndex);
    } else if (isFiltering && renderedItems.length > 0) {
      updateActiveOption(0);
    } else {
      activeIndex = -1;
      input.removeAttribute("aria-activedescendant");
    }
  }

  function open({ showAll = false } = {}) {
    if (showAll) {
      isFiltering = false;
    }
    isOpen = true;
    root.classList.add("is-open");
    listbox.classList.remove("hidden");
    input.setAttribute("aria-expanded", "true");
    renderList();
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    activeIndex = -1;
    root.classList.remove("is-open");
    listbox.classList.add("hidden");
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  }

  function syncFromSelect({ preserveInput = false } = {}) {
    const multiValues = getMultiValues();
    if (multi && multiValues.length > 0) {
      if (!preserveInput) {
        input.value = "";
      }
      isFiltering = Boolean(preserveInput && input.value.trim());
      updateClearButton();
      if (isOpen) {
        renderList();
      }
      return;
    }

    if (!preserveInput) {
      const value = select.value;
      if (!value) {
        input.value = "";
      } else {
        const matched = items.find((item) => item.value === value);
        if (matched) {
          input.value = matched.label;
        } else {
          const selectedOption = select.options[select.selectedIndex];
          input.value = selectedOption && selectedOption.value === value
            ? (selectedOption.textContent || "").trim()
            : "";
        }
      }
    }
    isFiltering = Boolean(preserveInput && input.value.trim());
    updateClearButton();
    if (isOpen) {
      renderList();
    }
  }

  function selectValue(value, { closeList = true, dispatch = true } = {}) {
    const matched = items.find((item) => item.value === value);
    if (!matched) return false;
    if (multi && typeof onCommitMultiValue === "function") {
      const multiValues = getMultiValues();
      const hasExistingDifferentSingle = multiValues.length === 0
        && Boolean(select.value)
        && select.value !== matched.value;
      if (multiValues.length > 0 || hasExistingDifferentSingle) {
        syncingFromSelf = true;
        try {
          onCommitMultiValue(matched, {
            promoteExistingCode: hasExistingDifferentSingle ? select.value : ""
          });
          input.value = "";
          isFiltering = false;
          updateClearButton();
          if (closeList) close();
          else if (isOpen) renderList();
        } finally {
          syncingFromSelf = false;
        }
        return true;
      }
    }
    syncingFromSelf = true;
    try {
      select.value = matched.value;
      input.value = matched.label;
      isFiltering = false;
      updateClearButton();
      if (closeList) close();
      if (dispatch) {
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }
      if (typeof onUserSelect === "function") {
        onUserSelect(matched);
      }
    } finally {
      syncingFromSelf = false;
    }
    return true;
  }

  function clear({ focusInput = false, openList = false, dispatch = true } = {}) {
    syncingFromSelf = true;
    try {
      select.value = "";
      input.value = "";
      isFiltering = false;
      updateClearButton();
      if (typeof onUserClear === "function") {
        onUserClear();
      }
      if (dispatch) {
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }
    } finally {
      syncingFromSelf = false;
    }
    if (focusInput) input.focus();
    if (openList) open({ showAll: true });
    else close();
  }

  /**
   * Intenta resolver el texto escrito por el coordinador contra el catálogo
   * cuando coincide de forma exacta o única.
   */
  function resolveInputText() {
    const raw = input.value.trim();
    if (select.value) {
      const selectedOption = select.options[select.selectedIndex];
      const selectedLabel = items.find((item) => item.value === select.value)?.label
        || (selectedOption ? selectedOption.textContent.trim() : "");
      if (normalizeSearchText(raw) === normalizeSearchText(selectedLabel)) {
        return true;
      }
    }

    const norm = normalizeSearchText(raw);
    if (!norm) {
      if (select.value) {
        clear({ focusInput: false, openList: false, dispatch: true });
      }
      return false;
    }

    const exactMatches = items.filter((item) => matchesExactSearchKey(item, norm));
    if (exactMatches.length === 1) {
      return selectValue(exactMatches[0].value, { closeList: true, dispatch: true });
    }

    const filtered = filterItems(raw);
    if (filtered.length === 1) {
      return selectValue(filtered[0].value, { closeList: true, dispatch: true });
    }

    return false;
  }

  function setItems(nextItems) {
    items = Array.isArray(nextItems) ? nextItems : [];
    syncFromSelect();
  }

  input.addEventListener("click", () => {
    if (!isOpen) {
      open({ showAll: Boolean(select.value) || !input.value.trim() });
    }
  });

  input.addEventListener("input", () => {
    const multiValues = getMultiValues();
    const hasDelimiter = multi && /[,;]/.test(input.value);
    if (multi && multiValues.length > 0) {
      // En modo multi-chip, escribir el siguiente operario no borra los chips acumulados.
    } else if (!hasDelimiter && select.value) {
      syncingFromSelf = true;
      try {
        select.value = "";
      } finally {
        syncingFromSelf = false;
      }
      if (typeof onUserClear === "function") {
        onUserClear();
      }
    }
    if (hasDelimiter && typeof onCommitTokenList === "function") {
      const result = onCommitTokenList(input.value, { isFinal: false });
      if (result && typeof result.remainingText === "string") {
        input.value = result.remainingText;
      }
      isFiltering = Boolean(input.value.trim());
      updateClearButton();
      open({ showAll: !isFiltering });
      return;
    }
    isFiltering = true;
    updateClearButton();
    open({ showAll: false });
  });

  input.addEventListener("keydown", (event) => {
    if (event.key === "Backspace" && multi && !input.value && typeof onBackspaceEmpty === "function") {
      if (onBackspaceEmpty()) {
        event.preventDefault();
        updateClearButton();
        if (isOpen) renderList();
      }
      return;
    }

    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!isOpen) {
        open({ showAll: Boolean(select.value) || !input.value.trim() });
      } else {
        updateActiveOption(activeIndex < 0 ? 0 : activeIndex + 1);
      }
      return;
    }

    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!isOpen) {
        open({ showAll: Boolean(select.value) || !input.value.trim() });
      } else {
        updateActiveOption(activeIndex <= 0 ? renderedItems.length - 1 : activeIndex - 1);
      }
      return;
    }

    if (event.key === "Enter") {
      if (multi && typeof onCommitTokenList === "function" && /[,;]/.test(input.value)) {
        event.preventDefault();
        const result = onCommitTokenList(input.value, { isFinal: true });
        if (result && typeof result.remainingText === "string") {
          input.value = result.remainingText;
        }
        isFiltering = Boolean(input.value.trim());
        updateClearButton();
        if (isOpen) renderList();
        return;
      }
      if (isOpen) {
        if (activeIndex >= 0 && renderedItems[activeIndex]) {
          event.preventDefault();
          const chosen = renderedItems[activeIndex];
          const stayOpen = multi && (
            getMultiValues().length > 0
            || (Boolean(select.value) && select.value !== chosen.value)
          );
          selectValue(chosen.value, { closeList: !stayOpen, dispatch: true });
          return;
        }
        if (multi && getMultiValues().length > 0) {
          if (input.value.trim() && typeof onCommitTokenList === "function") {
            event.preventDefault();
            const result = onCommitTokenList(input.value, { isFinal: true });
            if (result && typeof result.remainingText === "string") {
              input.value = result.remainingText;
            }
            isFiltering = Boolean(input.value.trim());
            updateClearButton();
            renderList();
            return;
          }
          if (!input.value.trim()) {
            close();
            return;
          }
        }
        if (resolveInputText()) {
          event.preventDefault();
          close();
          return;
        }
        event.preventDefault();
        return;
      }
      if (multi && getMultiValues().length > 0 && input.value.trim() && typeof onCommitTokenList === "function") {
        event.preventDefault();
        const result = onCommitTokenList(input.value, { isFinal: true });
        if (result && typeof result.remainingText === "string") {
          input.value = result.remainingText;
        }
        updateClearButton();
        return;
      }
      if (!select.value && input.value.trim()) {
        resolveInputText();
      }
      return;
    }

    if (event.key === "Escape") {
      if (isOpen) {
        event.preventDefault();
        close();
      }
    }
  });

  input.addEventListener("blur", () => {
    if (
      multi
      && input.value.trim()
      && typeof onCommitTokenList === "function"
      && (getMultiValues().length > 0 || /[,;]/.test(input.value))
    ) {
      const result = onCommitTokenList(input.value, { isFinal: true });
      if (result && typeof result.remainingText === "string") {
        input.value = result.remainingText;
      }
      updateClearButton();
    } else if (!select.value && input.value.trim()) {
      resolveInputText();
    }
    close();
  });

  if (toggleBtn) {
    toggleBtn.addEventListener("mousedown", (event) => {
      event.preventDefault();
    });
    toggleBtn.addEventListener("click", () => {
      if (isOpen) {
        close();
      } else {
        input.focus();
        open({ showAll: true });
      }
    });
  }

  if (clearBtn) {
    clearBtn.addEventListener("mousedown", (event) => {
      event.preventDefault();
    });
    clearBtn.addEventListener("click", () => {
      clear({ focusInput: true, openList: true, dispatch: true });
    });
  }

  listbox.addEventListener("mousedown", (event) => {
    event.preventDefault();
  });

  listbox.addEventListener("mousemove", (event) => {
    const optionEl = event.target.closest(".pre-combobox-option");
    if (!optionEl) return;
    const idx = Number.parseInt(optionEl.dataset.index || "-1", 10);
    if (Number.isFinite(idx) && idx >= 0 && idx !== activeIndex) {
      updateActiveOption(idx);
    }
  });

  listbox.addEventListener("click", (event) => {
    const optionEl = event.target.closest(".pre-combobox-option");
    if (!optionEl) return;
    const value = optionEl.dataset.value || "";
    if (value) {
      const stayOpen = multi && (
        getMultiValues().length > 0
        || (Boolean(select.value) && select.value !== value)
      );
      selectValue(value, { closeList: !stayOpen, dispatch: true });
    }
  });

  function handleOutsidePointerDown(event) {
    if (!root.isConnected) {
      document.removeEventListener("pointerdown", handleOutsidePointerDown);
      return;
    }
    if (isOpen && !root.contains(event.target)) {
      close();
    }
  }

  document.addEventListener("pointerdown", handleOutsidePointerDown);

  select.addEventListener("change", () => {
    if (!syncingFromSelf) {
      syncFromSelect();
    }
  });

  select.addEventListener("rdt:sync-combobox", (event) => {
    syncFromSelect(event?.detail || {});
  });

  return {
    setItems,
    syncFromSelect,
    resolveInputText,
    open,
    close,
    clear,
    refreshList: () => {
      updateClearButton();
      if (isOpen) renderList();
    },
    setInputValue: (val) => {
      input.value = String(val ?? "");
      isFiltering = Boolean(input.value.trim());
      updateClearButton();
    },
    destroy: () => document.removeEventListener("pointerdown", handleOutsidePointerDown),
    focus: () => input.focus(),
    hasTypedText: () => Boolean(input.value.trim()),
    getMatchesCount: () => filterItems(input.value).length
  };
}
