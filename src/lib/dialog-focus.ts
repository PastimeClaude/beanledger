/** Keep keyboard navigation inside the active dialog, including nested editors. */
export function dialogFocus(node: HTMLElement, dismiss: () => void) {
  const opener = document.activeElement;
  const controls = () => Array.from(node.querySelectorAll<HTMLElement>(
    'button, input, select, textarea, a[href], summary, [tabindex]'
  )).filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && el.getClientRects().length);
  // Run after Svelte mounts the controls. Prefer the first editable field.
  queueMicrotask(() => {
    if (!node.isConnected) return;
    const items = controls();
    (items.find(el => el.matches('input:not([type=checkbox]), textarea')) ?? items[0] ?? node).focus();
  });
  function keydown(event: KeyboardEvent) {
    if (event.defaultPrevented) return;
    // An open popover inside the dialog takes Escape first. The browser closes
    // it and returns focus to its trigger, and the dialog stays open.
    if (event.key === 'Escape' && node.querySelector(':popover-open')) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    } else if (event.key === 'Tab') {
      const items = controls();
      const first = items[0], last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    }
  }
  node.addEventListener('keydown', keydown);
  return {
    destroy() {
      node.removeEventListener('keydown', keydown);
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    }
  };
}
