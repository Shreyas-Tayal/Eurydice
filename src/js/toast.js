/**
 * Fast, non-intrusive toast notifications (~1.5s normal / ~2.5s error).
 */

const NORMAL_DURATION_MS = 1500;
const ERROR_DURATION_MS = 3200;
const MAX_VISIBLE_TOASTS = 3;

let container = null;
const activeByText = new Map();

function ensureContainer() {
  if (!container) {
    container = document.getElementById('toast-container');
  }
  return container;
}

function dismissToast(key, el) {
  activeByText.delete(key);
  el.classList.remove('toast--visible');
  window.setTimeout(() => el.remove(), 220);
}

export function showToast(message, type = 'normal') {
  const root = ensureContainer();
  if (!root) return;

  const key = `${type}:${message}`;
  const duration = type === 'error' ? ERROR_DURATION_MS : NORMAL_DURATION_MS;

  // Deduplicate identical active toasts by resetting their timer instead of stacking copies
  const existing = activeByText.get(key);
  if (existing && existing.el.isConnected) {
    window.clearTimeout(existing.timer);
    existing.timer = window.setTimeout(() => dismissToast(key, existing.el), duration);
    return;
  }

  // Keep toast stack compact
  while (root.childElementCount >= MAX_VISIBLE_TOASTS && root.firstElementChild) {
    const oldest = root.firstElementChild;
    for (const [k, entry] of activeByText.entries()) {
      if (entry.el === oldest) {
        window.clearTimeout(entry.timer);
        activeByText.delete(k);
        break;
      }
    }
    oldest.remove();
  }

  const toast = document.createElement('div');
  toast.className = `toast toast--${type}`;
  toast.textContent = message;
  root.appendChild(toast);

  // Trigger entrance animation
  requestAnimationFrame(() => {
    toast.classList.add('toast--visible');
  });

  const timer = window.setTimeout(() => dismissToast(key, toast), duration);
  activeByText.set(key, { el: toast, timer });
}
