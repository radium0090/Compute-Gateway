import { mountPixelOffice } from './office-pixel.js';

// A scripted sample. This module has no Console credentials or task APIs.
const steps = [
  {
    active: [1, 2],
    seconds: 3.2,
    caption: 'リーダーが納期の問い合わせを受け付け、担当者に依頼しました。',
  },
  {
    active: [3],
    seconds: 4.8,
    caption: '担当者が作成した返信案を、レビュー担当が確認しています。',
  },
  {
    active: [],
    caption: '返信案ができました。確認を待っています（未送信）。',
  },
];

// Seats belong to the pinned default upstream layout, not customer data.
const sampleTeam = [
  { id: 1, palette: 0, seat: 'f-1773354670818-r1q2' },
  { id: 2, palette: 2, seat: 'f-1773356768339-eo6u' },
  { id: 3, palette: 3, seat: 'f-1773354880309-yphd' },
];

export async function mountOfficePreview(preview) {
  const canvas = preview.querySelector('canvas');
  const buttons = [...preview.querySelectorAll('[data-preview-step]')];
  const controls = preview.querySelector('[data-preview-controls]');
  const play = preview.querySelector('[data-preview-play]');
  const status = preview.querySelector('[data-preview-status]');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let selected = 0;
  let elapsed = 0;
  let playing = !motion.matches;

  const renderer = await mountPixelOffice(canvas, {
    visibilityThreshold: 0.35,
    projectActors: (index) =>
      sampleTeam.map((actor) => ({
        ...actor,
        active: steps[index].active.includes(actor.id),
        awaiting: index === steps.length - 1 && actor.id === 1,
      })),
    onTick(delta) {
      elapsed += delta;
      if (playing && elapsed >= steps[selected].seconds) showStep(selected + 1);
    },
  });
  if (!renderer) return;

  function updatePlayback() {
    renderer.setPaused(!playing);
    play.hidden = motion.matches;
    play.textContent = playing
      ? '一時停止'
      : selected === 2
        ? 'もう一度見る'
        : '再生';
  }

  function showStep(index) {
    selected = index;
    elapsed = 0;
    if (index === steps.length - 1) playing = false;
    renderer.update(index);
    status.textContent = steps[index].caption;
    buttons.forEach((button, index) => {
      button.setAttribute('aria-pressed', String(index === selected));
    });
    updatePlayback();
  }

  buttons.forEach((button, index) => {
    button.addEventListener('click', () => {
      playing = false;
      showStep(index);
    });
  });
  play.addEventListener('click', () => {
    playing = !playing;
    if (selected === steps.length - 1) showStep(0);
    else updatePlayback();
  });
  motion.addEventListener('change', () => {
    playing = false;
    updatePlayback();
  });
  canvas.hidden = false;
  showStep(0);
  controls.hidden = false;
  status.hidden = false;
  preview.querySelector('[data-preview-fallback]').hidden = true;
}
