// A page-local receipt cannot survive Console navigation or a new task.
let receipt;
let generation = 0;
function revoke() {
  receipt = undefined;
  generation++;
}
window.addEventListener('pagehide', revoke);
window.addEventListener('rax-form-reset', revoke);
// Only the opted-in Office dialog can receive a one-use transfer.
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (
    sender.id !== chrome.runtime.id ||
    sender.url !== chrome.runtime.getURL('popup.html') ||
    location.pathname !== '/console/office' ||
    window !== top
  )
    return;
  const dialog = document.querySelector('dialog#office-browser[open]');
  if (dialog) receipt = undefined;
  if (message.type === 'fill' || message.type === 'submit') {
    if (
      !receipt ||
      dialog ||
      receipt.ticket !== message.ticket ||
      receipt.next !== message.type ||
      Date.now() >= receipt.until ||
      !document.querySelector('#office-browser-open:not([hidden]):enabled')
    )
      return;
    receipt =
      message.type === 'fill' ? { ...receipt, next: 'submit' } : undefined;
    reply({ allowed: true });
    return;
  }
  const ticket = dialog?.dataset.ticket;
  const until = Number(dialog?.dataset.until);
  if (!ticket || !Number.isSafeInteger(until) || Date.now() >= until) return;
  if (message.type === 'probe') {
    reply({ ticket, until, forms: !!dialog.querySelector('[data-form-help]') });
    return;
  }
  if (message.type === 'plan' && message.ticket === ticket) {
    revoke();
    const issued = generation;
    const controller = new AbortController();
    const timer = setTimeout(
      () => {
        controller.abort();
        reply({});
      },
      Math.min(until - Date.now(), 60000),
    );
    dialog.addEventListener(
      'rax-form-result',
      ({ detail }) => {
        const result = JSON.parse(detail);
        if (result.ticket !== ticket) return;
        clearTimeout(timer);
        controller.abort();
        if (
          issued === generation &&
          Date.now() < until &&
          typeof result.text === 'string'
        ) {
          receipt = { ticket, until, next: 'fill' };
          reply({ text: result.text });
        } else reply({});
      },
      { signal: controller.signal },
    );
    dialog.dispatchEvent(
      new CustomEvent('rax-form-plan', {
        detail: JSON.stringify(message),
      }),
    );
    return true;
  }
  if (
    message.type !== 'handoff' ||
    message.ticket !== ticket ||
    typeof message.text !== 'string' ||
    !message.text.trim() ||
    new TextEncoder().encode(message.text).length > 6144
  )
    return;
  const field = dialog.querySelector('textarea');
  if (!field || field.value) return;
  field.value = message.text;
  field.dispatchEvent(new Event('input', { bubbles: true }));
  reply({ received: !dialog.dataset.ticket });
});
