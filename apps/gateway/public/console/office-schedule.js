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

// Repeats are separate from the one-off composer. Navigating to Tasks must
// never submit, persist a draft or silently turn one request into a series.
export function setupRecurrences(root, request) {
  const box = root.querySelector('#office-recurrences');
  const form = box.querySelector('form');
  const { cadence, total, start, consent, instruction } = form.elements;
  const feedback = box.querySelector('[role="status"]');
  const url = '/console/api/office/tasks/recurrences';
  let pending, trial;
  let busy = false;
  const failure = () => {
    feedback.textContent = tr('更新できません。作業一覧を再確認してください。');
  };
  const preview = form.querySelector('#office-repeat-preview');
  const intervalMs = () => (cadence.value === 'daily' ? 1 : 7) * 86400000;
  function updatePreview() {
    const first = new Date(start.value);
    const limit = cadence.value === 'daily' ? 28 : 4;
    const end = Date.parse(trial?.expiresAt) - 60000;
    const selected =
      Number.isFinite(first.getTime()) && localMinute(first) === start.value;
    // An occurrence exactly on the one-minute cutoff is not eligible.
    const count =
      selected && Number.isFinite(end)
        ? Math.min(limit, Math.ceil((end - first.getTime()) / intervalMs()))
        : limit;
    total.max = String(Math.max(2, count));
    const warning =
      count < 2
        ? tr(
            '利用期限までに2回実行できません。開始日時や頻度を変更してください。',
          )
        : '';
    start.setCustomValidity(warning);
    const range =
      tr('実行できる回数') + ': ' + (count === 2 ? '2' : '2–' + count);
    preview.textContent = warning || range;
    if (!warning && selected && total.validity.valid) {
      const last = new Date(
        first.getTime() + (total.valueAsNumber - 1) * intervalMs(),
      );
      preview.textContent +=
        ' · ' +
        tr('初回 → 最終回') +
        ': ' +
        taskTime(first) +
        ' → ' +
        taskTime(last);
    }
  }
  cadence.onchange = start.oninput = total.oninput = updatePreview;
  async function load() {
    const { rules } = await request(url);
    const items = rules.map((rule) => {
      const li = document.createElement('li');
      const status = {
        cancelled: '中止済み',
        finished: '全回受付済み',
        stopped: '権限・期限・利用枠などにより停止',
      };
      li.textContent =
        tr(rule.cadence === 'weekly' ? '毎週' : '毎日') +
        ' · ' +
        taskTime(rule.nextAt) +
        ' · ';
      if (rule.status === 'active') {
        li.textContent =
          tr('次回') +
          ': ' +
          li.textContent +
          tr('残り回数') +
          ': ' +
          rule.remaining;
        const stop = document.createElement('button');
        stop.className = 'button secondary';
        stop.type = 'button';
        stop.textContent = tr('繰り返しを停止');
        stop.onclick = async () => {
          if (
            busy ||
            !window.confirm(
              tr(
                '次回以降を停止しますか？受付済みの作業は別途中止してください。',
              ),
            )
          )
            return;
          busy = true;
          try {
            await request(url + '/' + encodeURIComponent(rule.id), {
              method: 'DELETE',
              mutation: true,
            });
            feedback.textContent = tr('中止済み');
            await load();
          } catch {
            failure();
          } finally {
            busy = false;
          }
        };
        li.append(stop);
      } else li.textContent += tr(status[rule.status]);
      return li;
    });
    box.querySelector('ul').replaceChildren(...items);
  }
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (
      busy ||
      !consent.checked ||
      !instruction.value.trim() ||
      !form.reportValidity()
    )
      return;
    const date = new Date(start.value);
    const interval = intervalMs();
    const last = new Date(
      date.getTime() + interval * (total.valueAsNumber - 1),
    );
    if (
      !Number.isFinite(last.getTime()) ||
      localMinute(date) !== start.value ||
      date.getTime() <= Date.now() ||
      date.getTime() > Date.now() + interval ||
      last.getTime() >= Date.parse(trial.expiresAt) - 60000
    ) {
      feedback.textContent = tr(
        '初回は次の1周期以内、最終回は利用期限の1分前までに設定してください。',
      );
      return;
    }
    if (
      !window.confirm(
        tr('繰り返しを登録') +
          ' · ' +
          cadence.selectedOptions[0].textContent +
          ' × ' +
          total.value +
          '\n' +
          taskTime(date) +
          ' → ' +
          taskTime(last),
      )
    )
      return;
    const data = {
      message: instruction.value.trim(),
      cadence: cadence.value,
      first_at: date.toISOString(),
      total: total.valueAsNumber,
      allow_repeat: true,
    };
    const fingerprint = JSON.stringify(data);
    if (pending?.fingerprint !== fingerprint)
      pending = { id: crypto.randomUUID(), fingerprint };
    busy = true;
    for (const field of form.elements) field.disabled = true;
    try {
      await request(url, {
        method: 'POST',
        mutation: true,
        body: JSON.stringify({ ...data, operation_id: pending.id }),
      });
      pending = undefined;
      form.reset();
      updatePreview();
      box.querySelector('details').open = false;
      feedback.textContent = tr('登録しました。');
      await load();
    } catch (error) {
      if (error?.code === 'conflict') {
        feedback.textContent = tr(
          '登録内容が一致しません。作業一覧を確認してください。',
        );
      } else failure();
    } finally {
      busy = false;
      for (const field of form.elements) field.disabled = false;
    }
  };
  return {
    async refresh(usage) {
      if (busy) return;
      busy = true;
      trial = usage;
      updatePreview();
      box.hidden = false;
      box.querySelector('details').hidden = usage?.status !== 'active';
      try {
        await load();
      } catch {
        failure();
      } finally {
        busy = false;
      }
    },
  };
}
