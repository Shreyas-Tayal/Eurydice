/**
 * Fast, non-intrusive toast notifications (~1.5s normal / ~2.5s error).
 */

const NORMAL_DURATION_MS = 1500;
const ERROR_DURATION_MS = 2500;

let container = null;

function ensureContainer() {
  if (!container) {
    container = document.getElementById('toast-container');
  }
  return container;
}

export function showToast(message, type = 'normal') {
  const root = ensureContainer();
  if (!root) return;

  const toast = document.createElement('div');
  toast.className = `toast toast--${type}`;
  toast.textContent = message;
  root.appendChild(toast);

  // Trigger entrance animation
  requestAnimationFrame(() => {
    toast.classList.add('toast--visible');
  });

  const duration = type === 'error' ? ERROR_DURATION_MS : NORMAL_DURATION_MS;
  window.setTimeout(() => {
    toast.classList.remove('toast--visible');
    window.setTimeout(() => toast.remove(), 220);
  }, duration);
}
