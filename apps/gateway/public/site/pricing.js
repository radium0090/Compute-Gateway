// Optional enhancements. Prices, navigation and the estimate form work without JS.
const form = document.querySelector('#estimate form');
const output = form.querySelector('output');
const extras = [...form.querySelectorAll('select')];
form.addEventListener('change', () => {
  const amount = extras.reduce(
    (sum, field) => sum + Number(field.value) * Number(field.dataset.fee),
    Number(output.dataset.base),
  );
  output.value =
    (output.dataset.currency === 'USD' ? '$' : '¥') +
    amount.toLocaleString('en-US');
  for (const link of document.querySelectorAll('a[data-switch]')) {
    const url = new URL(link.href);
    for (const field of extras) url.searchParams.set(field.name, field.value);
    link.href = url.href;
  }
});
form.querySelector('button[type="submit"]').hidden = true;

const motion = document.querySelector('#motion');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
let paused = false;
const scenes = [];
function sync() {
  motion.hidden = reduced.matches || !scenes.length;
  motion.textContent = paused ? motion.dataset.play : motion.dataset.pause;
  for (const scene of scenes) scene.setPaused(paused);
}
motion.addEventListener('click', () => {
  paused = !paused;
  sync();
});
reduced.addEventListener('change', sync);

async function illustrate(room) {
  const { mountPixelOffice } = await import('./office-pixel.js');
  const canvas = room.querySelector('canvas');
  const picks = [...room.querySelectorAll('button')];
  let actorId = 0;
  const groups = picks.map((pick) =>
    Array.from({ length: Number(pick.dataset.people) }, () => ({
      id: ++actorId,
      palette: (actorId - 1) % 6,
      active: true,
      awaiting: false,
    })),
  );
  let staff = groups[0];
  let elapsed = 0,
    step = 0;
  const scene = await mountPixelOffice(canvas, {
    projectActors: () => staff,
    onTick(delta) {
      elapsed += delta;
      if (elapsed < 4) return;
      elapsed = 0;
      step++;
      for (const actor of staff) {
        actor.active = (actor.id + step) % 3 !== 0;
        actor.awaiting = actor.id === 1 && !actor.active;
      }
      scene.update();
    },
  });
  if (!scene) return;
  for (const [i, pick] of picks.entries()) {
    pick.disabled = picks.length === 1;
    pick.onclick = () => {
      staff = groups[i];
      for (const item of picks)
        item.setAttribute('aria-pressed', String(item === pick));
      scene.update();
    };
  }
  scene.update();
  canvas.hidden = false;
  scenes.push(scene);
  sync();
}
for (const room of document.querySelectorAll('.tour')) {
  illustrate(room).catch(() => {
    room.hidden = true;
  });
}
