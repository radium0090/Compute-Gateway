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
  const ticket = dialog?.dataset.ticket;
  const until = Number(dialog?.dataset.until);
  if (!ticket || !Number.isSafeInteger(until) || Date.now() >= until) return;
  if (message.type === 'probe') {
    reply({ ticket });
    return;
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
