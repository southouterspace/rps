// client/modal.ts
// Reusable modal utilities to replace browser dialogs (alert, confirm)

type ModalCallback = () => void;

function getElementById<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function focusFirstButton(modal: HTMLElement): void {
  const button = modal.querySelector("button");
  button?.focus();
}

function setupKeyboardHandler(onDismiss: ModalCallback): () => void {
  function handleKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      onDismiss();
    }
  }
  document.addEventListener("keydown", handleKeydown);
  return () => document.removeEventListener("keydown", handleKeydown);
}

// ============ Info Modal (replaces alert) ============

let infoCleanup: (() => void) | null = null;

export function showInfoModal(
  title: string,
  message: string,
  onDismiss?: ModalCallback
): void {
  const modal = getElementById("info-modal");
  const titleEl = getElementById("info-modal-title");
  const messageEl = getElementById("info-modal-message");
  const okBtn = getElementById("btn-info-ok");

  if (!(modal && titleEl && messageEl && okBtn)) {
    return;
  }

  const modalEl = modal;
  titleEl.textContent = title;
  messageEl.textContent = message;

  function dismiss(): void {
    modalEl.classList.add("hidden");
    infoCleanup?.();
    infoCleanup = null;
    onDismiss?.();
  }

  okBtn.onclick = dismiss;
  infoCleanup = setupKeyboardHandler(dismiss);

  modal.classList.remove("hidden");
  focusFirstButton(modal);
}

// ============ Confirm Modal (replaces confirm) ============

let confirmCleanup: (() => void) | null = null;

export function showConfirmModal(
  title: string,
  message: string,
  onConfirm: ModalCallback,
  onCancel?: ModalCallback
): void {
  const modal = getElementById("confirm-modal");
  const titleEl = getElementById("confirm-modal-title");
  const messageEl = getElementById("confirm-modal-message");
  const yesBtn = getElementById("btn-confirm-yes");
  const noBtn = getElementById("btn-confirm-no");

  if (!(modal && titleEl && messageEl && yesBtn && noBtn)) {
    return;
  }

  const modalEl = modal;
  titleEl.textContent = title;
  messageEl.textContent = message;

  function close(): void {
    modalEl.classList.add("hidden");
    confirmCleanup?.();
    confirmCleanup = null;
  }

  yesBtn.onclick = () => {
    close();
    onConfirm();
  };

  noBtn.onclick = () => {
    close();
    onCancel?.();
  };

  confirmCleanup = setupKeyboardHandler(() => {
    close();
    onCancel?.();
  });

  modal.classList.remove("hidden");
  focusFirstButton(modal);
}

// ============ Forfeit Modal ============

let forfeitCleanup: (() => void) | null = null;

export function showForfeitModal(
  onConfirm: ModalCallback,
  onCancel?: ModalCallback
): void {
  const modal = getElementById("forfeit-modal");
  const confirmBtn = getElementById("btn-forfeit-confirm");
  const cancelBtn = getElementById("btn-forfeit-cancel");

  if (!(modal && confirmBtn && cancelBtn)) {
    return;
  }

  const modalEl = modal;

  function close(): void {
    modalEl.classList.add("hidden");
    forfeitCleanup?.();
    forfeitCleanup = null;
  }

  confirmBtn.onclick = () => {
    close();
    onConfirm();
  };

  cancelBtn.onclick = () => {
    close();
    onCancel?.();
  };

  forfeitCleanup = setupKeyboardHandler(() => {
    close();
    onCancel?.();
  });

  modal.classList.remove("hidden");
  focusFirstButton(modal);
}

// ============ Error Modal (specialized error display) ============

let errorCleanup: (() => void) | null = null;

export function showErrorModal(
  message: string,
  onDismiss?: ModalCallback
): void {
  const modal = getElementById("error-modal");
  const messageEl = getElementById("error-modal-message");
  const okBtn = getElementById("btn-error-ok");

  if (!(modal && messageEl && okBtn)) {
    return;
  }

  const modalEl = modal;
  messageEl.textContent = message;

  function dismiss(): void {
    modalEl.classList.add("hidden");
    errorCleanup?.();
    errorCleanup = null;
    onDismiss?.();
  }

  okBtn.onclick = dismiss;
  errorCleanup = setupKeyboardHandler(dismiss);

  modal.classList.remove("hidden");
  focusFirstButton(modal);
}
