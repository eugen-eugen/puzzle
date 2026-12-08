// message-modal.js - Simple message window popped up over the game.
// Used e.g. to tell a player the name they entered an online room with.
import { t } from "../i18n.js";

let messageModalOverlay = null;

/**
 * Show a message window with a single OK button.
 * @param {Object} options
 * @param {string} options.message - The message text to display
 * @param {Function} [options.onClose] - Called when the window is dismissed
 */
export function showMessageModal({ message, onClose }) {
  // Avoid duplicate windows
  const existing = document.getElementById("message-modal-overlay");
  if (existing) existing.remove();

  const overlay = document.createElement("div");
  overlay.id = "message-modal-overlay";
  overlay.className = "dialog-overlay";

  const dialog = document.createElement("div");
  dialog.className = "dialog-panel";
  dialog.setAttribute("role", "alertdialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.innerHTML = `
    <p class="dialog-message">${message}</p>
    <button id="message-modal-ok" class="btn-ok">${t("button.ok")}</button>
  `;

  overlay.appendChild(dialog);
  document.body.appendChild(overlay);

  function close() {
    overlay.remove();
    document.removeEventListener("keydown", onKey);
    messageModalOverlay = null;
    if (onClose) onClose();
  }

  function onKey(e) {
    if (e.key === "Escape" || e.key === "Enter") close();
  }
  document.addEventListener("keydown", onKey);

  const okBtn = dialog.querySelector("#message-modal-ok");
  okBtn.addEventListener("click", close);
  okBtn.focus();

  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) close();
  });

  messageModalOverlay = overlay;
}

/**
 * Check if the message modal is currently open.
 * @returns {boolean}
 */
export function isMessageModalOpen() {
  return (
    messageModalOverlay !== null && document.body.contains(messageModalOverlay)
  );
}

/**
 * Close the message modal if it's open.
 */
export function closeMessageModal() {
  const overlay = document.getElementById("message-modal-overlay");
  if (overlay) {
    overlay.remove();
    messageModalOverlay = null;
  }
}