const toggle = document.querySelector('.nav-toggle');
const links = document.querySelector('.nav-links');
toggle?.addEventListener('click', () => {
  const open = toggle.getAttribute('aria-expanded') === 'true';
  toggle.setAttribute('aria-expanded', String(!open));
  links?.classList.toggle('open', !open);
});

links?.addEventListener('click', (event) => {
  if (event.target instanceof Element && event.target.closest('a')) {
    toggle?.setAttribute('aria-expanded', 'false');
    links.classList.remove('open');
  }
});

const form = document.querySelector('#contact-form');
const status = document.querySelector('#contact-status');
const inquiryCopy =
  document.documentElement.lang === 'ja'
    ? {
        sending: '送信中…',
        success: 'お問い合わせを受け付けました。',
        failure:
          '送信できませんでした。お手数ですが pokemnn@yahoo.co.jp までご連絡ください。',
      }
    : {
        sending: 'Sending…',
        success: 'Thank you. Your inquiry has been received.',
        failure:
          'We could not send the inquiry. Please email pokemnn@yahoo.co.jp.',
      };

form?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  status.textContent = inquiryCopy.sending;
  const data = new FormData(form);
  const message = data.get('message');
  const topic = form.dataset.inquiryTopic;
  try {
    const response = await fetch(form.action, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: data.get('name'),
        email: data.get('email'),
        company: data.get('company') || undefined,
        message: topic ? '[' + topic + '] ' + message : message,
        accepted_privacy: data.get('accepted_privacy') === 'on',
        website: data.get('website') || undefined,
      }),
    });
    if (!response.ok) throw new Error('request failed');
    form.reset();
    status.textContent = inquiryCopy.success;
  } catch {
    status.textContent = inquiryCopy.failure;
  } finally {
    button.disabled = false;
  }
});

const preview = document.querySelector('[data-office-preview]');
if (preview) {
  const observer = new IntersectionObserver(
    ([entry]) => {
      if (!entry?.isIntersecting) return;
      observer.disconnect();
      import('./office-preview.js')
        .then(({ mountOfficePreview }) => mountOfficePreview(preview))
        .catch(() => {
          // The text fallback and the separate walkthrough stay usable.
        });
    },
    { rootMargin: '160px' },
  );
  observer.observe(preview);
}

const officeDemo = document.querySelector('[data-office-demo]');
if (officeDemo) {
  const stepGroup = officeDemo.querySelector('.office-steps');
  const steps = officeDemo.querySelectorAll('[data-office-step]');
  const scenes = officeDemo.querySelectorAll('[data-office-scene]');
  const approve = officeDemo.querySelector('[data-office-approve]');
  const outcome = officeDemo.querySelector('[data-office-outcome]');

  // This walkthrough uses only the example content already on the page.
  const selectStep = (selected) => {
    for (const step of steps) {
      step.setAttribute(
        'aria-pressed',
        String(step.dataset.officeStep === selected),
      );
    }
    for (const scene of scenes) {
      scene.hidden = scene.dataset.officeScene !== selected;
    }
  };

  for (const step of steps) {
    step.addEventListener('click', () => selectStep(step.dataset.officeStep));
  }
  approve.addEventListener('click', () => {
    if (approve.getAttribute('aria-disabled') === 'true') return;
    approve.setAttribute('aria-disabled', 'true');
    approve.textContent = '承認済み';
    outcome.textContent =
      'デモの下書きを承認しました。メールは送信していません。';
  });
  selectStep('setup');
  stepGroup.hidden = false;
  approve.hidden = false;
}
