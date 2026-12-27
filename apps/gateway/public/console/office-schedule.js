import { language, tr } from './office-locale.js';

const display = new Intl.DateTimeFormat(language, {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZoneName: 'short',
});
export const taskTime = (iso) => display.format(new Date(iso));

function localMinute(date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}

// Convert only at the boundary. A local time in a daylight-saving gap must
// never be silently changed or fall back to immediate submission.
export function setupSchedule(root, render) {
  const block = root.querySelector('#office-schedule');
  const toggle = root.querySelector('#office-schedule-later');
  const field = root.querySelector('#office-schedule-at');
  const details = root.querySelector('#office-schedule-details');
  const timezone = display.resolvedOptions().timeZone;
  const invalid = tr(
    '24時間以内で、試用終了の1分前より早い日時を選んでください。',
  );
  const enabled = () => !block.hidden && toggle.checked;
  function reset() {
    toggle.checked = false;
    field.value = '';
  }
  toggle.onchange = () => {
    if (toggle.checked && !field.value)
      field.value = localMinute(new Date(Date.now() + 3600000));
    render();
  };
  field.oninput = () => field.setCustomValidity('');
  block.querySelector('small').textContent = timezone;
  function sync(saved, busy) {
    block.hidden = !saved;
    if (!saved) reset();
    toggle.disabled = busy || !saved;
    details.hidden = !enabled();
    field.disabled = busy || !enabled();
    field.required = enabled();
    if (!enabled()) field.setCustomValidity('');
  }
  function read(expiresAt) {
    if (!enabled()) return undefined;
    const date = new Date(field.value),
      time = date.getTime(),
      now = Date.now();
    if (
      !Number.isFinite(time) ||
      localMinute(date) !== field.value ||
      time <= now ||
      time > now + 86400000 ||
      time >= Date.parse(expiresAt) - 60000
    ) {
      field.setCustomValidity(invalid);
      block.closest('details').open = true;
      field.reportValidity();
      return null;
    }
    if (
      !window.confirm(
        tr(
          'この時刻以降に1回実行します。予約時に利用枠を1回使い、キャンセルしても戻りません。',
        ) +
          '\n' +
          taskTime(date),
      )
    )
      return null;
    return date.toISOString();
  }
  return { sync, enabled, read, reset, invalid };
}
