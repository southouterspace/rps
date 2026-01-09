// client/dropdown.ts

interface DropdownOption {
  value: string;
  label: string;
}

interface DropdownState {
  isOpen: boolean;
  selectedValue: string;
  options: DropdownOption[];
  onChange?: (value: string) => void;
}

const dropdowns = new Map<string, DropdownState>();

function getElementById<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function closeAllDropdowns(exceptId?: string): void {
  for (const [id, state] of dropdowns) {
    if (id !== exceptId && state.isOpen) {
      state.isOpen = false;
      const container = getElementById(`${id}-dropdown`);
      container?.classList.remove("open");
    }
  }
}

function updateDropdownDisplay(id: string): void {
  const state = dropdowns.get(id);
  if (!state) {
    return;
  }

  const selectedEl = getElementById(`${id}-selected`);
  const option = state.options.find((o) => o.value === state.selectedValue);

  if (selectedEl && option) {
    selectedEl.textContent = option.label;
  }

  // Update active state on options
  const optionsContainer = getElementById(`${id}-options`);
  if (optionsContainer) {
    const optionEls = optionsContainer.querySelectorAll(".dropdown-option");
    for (const optionEl of optionEls) {
      const el = optionEl as HTMLElement;
      if (el.dataset.value === state.selectedValue) {
        el.classList.add("active");
      } else {
        el.classList.remove("active");
      }
    }
  }
}

function handleOptionClick(id: string, value: string): void {
  const state = dropdowns.get(id);
  if (!state) {
    return;
  }

  state.selectedValue = value;
  state.isOpen = false;

  const container = getElementById(`${id}-dropdown`);
  container?.classList.remove("open");

  updateDropdownDisplay(id);

  if (state.onChange) {
    state.onChange(value);
  }
}

function handleKeyDown(id: string, event: KeyboardEvent): void {
  const state = dropdowns.get(id);
  if (!state) {
    return;
  }

  const container = getElementById(`${id}-dropdown`);

  switch (event.key) {
    case "Escape": {
      if (state.isOpen) {
        state.isOpen = false;
        container?.classList.remove("open");
        event.preventDefault();
      }
      break;
    }
    case "Enter":
    case " ": {
      if (state.isOpen) {
        // Select the currently focused option
        const optionsContainer = getElementById(`${id}-options`);
        const focusedOption = optionsContainer?.querySelector(
          ".dropdown-option:focus"
        ) as HTMLElement | null;
        if (focusedOption?.dataset.value) {
          handleOptionClick(id, focusedOption.dataset.value);
        }
        event.preventDefault();
      } else {
        state.isOpen = true;
        container?.classList.add("open");
        event.preventDefault();
      }
      break;
    }
    case "ArrowDown": {
      event.preventDefault();
      if (!state.isOpen) {
        state.isOpen = true;
        container?.classList.add("open");
      }
      focusNextOption(id, 1);
      break;
    }
    case "ArrowUp": {
      event.preventDefault();
      if (!state.isOpen) {
        state.isOpen = true;
        container?.classList.add("open");
      }
      focusNextOption(id, -1);
      break;
    }
    default:
      break;
  }
}

function focusNextOption(id: string, direction: number): void {
  const state = dropdowns.get(id);
  if (!state) {
    return;
  }

  const optionsContainer = getElementById(`${id}-options`);
  if (!optionsContainer) {
    return;
  }

  const optionEls = Array.from(
    optionsContainer.querySelectorAll(".dropdown-option")
  ) as HTMLElement[];
  if (optionEls.length === 0) {
    return;
  }

  const currentFocused = optionsContainer.querySelector(
    ".dropdown-option:focus"
  ) as HTMLElement | null;

  let nextIndex: number;

  if (currentFocused) {
    const currentIndex = optionEls.indexOf(currentFocused);
    nextIndex = currentIndex + direction;
    if (nextIndex < 0) {
      nextIndex = optionEls.length - 1;
    }
    if (nextIndex >= optionEls.length) {
      nextIndex = 0;
    }
  } else {
    // Focus the currently selected option, or first option
    const selectedIndex = optionEls.findIndex(
      (el) => el.dataset.value === state.selectedValue
    );
    nextIndex = selectedIndex >= 0 ? selectedIndex : 0;
  }

  optionEls[nextIndex].focus();
}

function buildDropdownHTML(
  id: string,
  options: DropdownOption[],
  defaultValue: string
): void {
  const container = getElementById(`${id}-dropdown`);
  if (!container) {
    return;
  }

  // Clear existing content
  while (container.firstChild) {
    container.removeChild(container.firstChild);
  }

  const selectedOption = options.find((o) => o.value === defaultValue);

  // Create trigger element
  const trigger = document.createElement("div");
  trigger.className = "dropdown-trigger";
  trigger.id = `${id}-trigger`;
  trigger.tabIndex = 0;
  trigger.setAttribute("role", "combobox");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-haspopup", "listbox");

  const selectedSpan = document.createElement("span");
  selectedSpan.className = "dropdown-selected";
  selectedSpan.id = `${id}-selected`;
  selectedSpan.textContent = selectedOption?.label || "";
  trigger.appendChild(selectedSpan);

  const arrowSpan = document.createElement("span");
  arrowSpan.className = "dropdown-arrow";
  arrowSpan.textContent = "\u25BE"; // Down arrow
  trigger.appendChild(arrowSpan);

  container.appendChild(trigger);

  // Create options container
  const optionsContainer = document.createElement("div");
  optionsContainer.className = "dropdown-options";
  optionsContainer.id = `${id}-options`;
  optionsContainer.setAttribute("role", "listbox");

  for (const opt of options) {
    const optionEl = document.createElement("div");
    optionEl.className = "dropdown-option";
    if (opt.value === defaultValue) {
      optionEl.classList.add("active");
    }
    optionEl.dataset.value = opt.value;
    optionEl.setAttribute("role", "option");
    optionEl.tabIndex = -1;
    optionEl.textContent = opt.label;
    optionsContainer.appendChild(optionEl);
  }

  container.appendChild(optionsContainer);
}

export function initCustomDropdown(
  id: string,
  options: DropdownOption[],
  defaultValue: string,
  onChange?: (value: string) => void
): void {
  const container = getElementById(`${id}-dropdown`);
  if (!container) {
    return;
  }

  // Initialize state
  dropdowns.set(id, {
    isOpen: false,
    selectedValue: defaultValue,
    options,
    onChange,
  });

  // Build the dropdown using safe DOM methods
  buildDropdownHTML(id, options, defaultValue);

  const trigger = getElementById(`${id}-trigger`);
  const optionsContainer = getElementById(`${id}-options`);

  // Toggle dropdown on trigger click
  trigger?.addEventListener("click", () => {
    const state = dropdowns.get(id);
    if (!state) {
      return;
    }

    if (state.isOpen) {
      state.isOpen = false;
      container.classList.remove("open");
      trigger.setAttribute("aria-expanded", "false");
    } else {
      closeAllDropdowns(id);
      state.isOpen = true;
      container.classList.add("open");
      trigger.setAttribute("aria-expanded", "true");
    }
  });

  // Handle keyboard navigation on trigger
  trigger?.addEventListener("keydown", (e) => handleKeyDown(id, e));

  // Handle option clicks
  optionsContainer?.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    const optionEl = target.closest(".dropdown-option") as HTMLElement | null;
    if (optionEl?.dataset.value) {
      handleOptionClick(id, optionEl.dataset.value);
      trigger?.focus();
    }
  });

  // Handle keyboard on options
  optionsContainer?.addEventListener("keydown", (e) => handleKeyDown(id, e));
}

export function getDropdownValue(id: string): string {
  const state = dropdowns.get(id);
  return state?.selectedValue || "";
}

export function setDropdownValue(id: string, value: string): void {
  const state = dropdowns.get(id);
  if (!state) {
    return;
  }

  const option = state.options.find((o) => o.value === value);
  if (!option) {
    return;
  }

  state.selectedValue = value;
  updateDropdownDisplay(id);
}

// Close dropdowns when clicking outside
document.addEventListener("click", (e) => {
  const target = e.target as HTMLElement;
  if (!target.closest(".custom-dropdown")) {
    closeAllDropdowns();
  }
});

// Close dropdowns on Escape key
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeAllDropdowns();
  }
});
