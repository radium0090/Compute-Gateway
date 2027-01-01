import { execFile } from 'node:child_process';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

// A real Chromium smoke of the Console assets with a synthetic authenticated
// request port. No production sessions, cookies, models or Telegram calls.
const chrome = process.env.RCG_BROWSER_BINARY;
if (!chrome)
  throw new Error('Set RCG_BROWSER_BINARY to a local Chromium executable');
const assets = fileURLToPath(
  new URL('../apps/gateway/public/console/', import.meta.url),
);
const html =
  '<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/console/app.css"><main id="app"></main><script type="module" src="/fixture.js"></script></html>';
const fixture = `
import { showOffice } from '/console/office.js';
const app = document.querySelector('#app');
const params = new URLSearchParams(location.search);
const enabled = params.get('features') !== 'off';
const knowledge = params.get('features') === 'knowledge';
const archive = params.get('features') === 'archive';
const mail = params.get('features') === 'mail';
const exchanges = [];
let archiveEnabled = false;
let transcript = [];
const source = {
  id: '00000000-0000-4000-8000-000000000001', title: '対応ルール.txt',
  project: 'サポート', line: 2, excerpt: '退货需在七日内申请。<b>原文</b>',
};
let calls = 0;
let reads = 0;
let writes = 0;
let lookups = 0;
const schedule=params.get('features')==='schedule';
let gmailConnected=true;
let mailRule=null;
let booked;
let series=[];
let recoveredNow=false;
let queued = false;
let admissions = 0;
let id;
const base = '/console/api/office';
const trial = {
  status: 'active', remaining: 9, operationLimit: 9, usedOperations: 0,
  expiresAt: new Date(Date.now() + 30 * 86400000).toISOString(),
  ...(schedule ? {gmail_available:true}:{}),
  ...(enabled ? { background_tasks: { workflow_enabled: true, telegram_enabled: true,scheduling_enabled:schedule,recurrence_enabled:schedule } } : {}),
  ...(knowledge ? { materials_enabled: true, materials_hosted: true } : {}),
  ...(archive ? { chat_history_available: true } : {}),
};
const view = {
  fixtures: [], runs: [], remaining: 9, conversation_enabled: enabled,
  ...(mail ? { conversation_attachment: { max_bytes: 6144, extensions: ['.txt'] } } : {}),
  telegram: archive?'linked':enabled ? 'unlinked' : 'disabled',
  ...(archive?{telegram_context:{personal:true,shared:false,latest:null}}:{}),
  conversation_information: enabled ? { weather: true, web_search: false } : undefined,
};
const runSteps = [
  { position: 0, role: 'writer', action: 'draft', status: 'working', tries: 1 },
  { position: 1, role: 'reviewer', action: 'review', status: 'waiting', tries: 0 },
];
async function request(path, options) {
  if (path === base + '/trial') return trial;
  if(schedule && path===base+'/gmail'){
    if(options?.method==='DELETE' && options.mutation){gmailConnected=false;return {status:'revoked'};}
    return {connected:gmailConnected,reminder:{linked:true,rule:mailRule}};
  }
  if(schedule && path===base+'/gmail/reminder' && options?.mutation && options.method==='POST'){
    const input=JSON.parse(options.body);
    if(!input.consent||input.query!=='label:orders'||input.cadence!=='weekly')throw new Error('incorrect reminder');
    mailRule={...input,id:'rule',outcome:'scheduled',expiresAt:input.firstAt,nextAt:input.firstAt};
    return {linked:true,rule:mailRule};
  }
  if(schedule && path===base+'/gmail/reminder/rule' && options?.mutation && options.method==='DELETE'){
    mailRule=null;
    return null;
  }
  if(schedule && path===base+'/gmail/preview' && options?.mutation && JSON.parse(options.body).query==='label:orders')
    return {messages:[{from:'Test',subject:'<b>Invoice</b>',date:'Monday'}]};
  if(schedule && path.startsWith(base+'/tasks/recurrences')){
    if(options?.method==='POST'){
      const data=JSON.parse(options.body);
      if(!options.mutation || !data.allow_repeat || data.cadence!=='weekly') throw new Error('series consent');
      series.push({id:data.operation_id,cadence:data.cadence,nextAt:data.first_at,remaining:data.total,status:'active'});
    }
    if(options?.method==='DELETE'&&options.mutation&&path.endsWith(series[0].id))series=[];
    return {rules:series};
  }
  if (path === base) return view;
  if(archive&&path===base+'/telegram/context'&&options?.mutation){
    if(options.method==='POST'&&archiveEnabled&&JSON.parse(options.body).consent===true)view.telegram_context.shared=true;
    else if(options.method==='DELETE')view.telegram_context.shared=false;
    else throw new Error('invalid sharing request');
    return null;
  }
  const history = base + '/conversation/history';
  if (archive && path === history) {
    if (options?.method === 'PUT') {
      if (!options.mutation) throw new Error('Missing opt-in CSRF');
      archiveEnabled = JSON.parse(options.body).enabled;
      if (!archiveEnabled) transcript = [];
      return null;
    }
    return { enabled: archiveEnabled, turns: transcript, more: false, retention: { page: 12 } };
  }
  if (archive && path === history + '/search') {
    if (!options.mutation || options.method !== 'POST') throw new Error('Search phrase must stay out of the URL');
    return { enabled: archiveEnabled, turns: transcript.filter(t => t.message.includes(JSON.parse(options.body).query)&&(!JSON.parse(options.body).pinned_only||t.pinned)), more: false, retention: { page: 12 } };
  }
  if(archive && path.endsWith('/pin') && options.method==='PUT') {
    const turn=transcript.find(t=>history+'/'+t.id+'/pin'===path);
    if(!turn||!options.mutation)throw new Error('unauthorized pin');
    turn.pinned=JSON.parse(options.body).pinned;
    return null;
  }
  if (archive && path.startsWith(history + '/') && options?.method === 'DELETE') {
    if (!options.mutation) throw new Error('Missing delete CSRF');
    transcript = transcript.filter(t => history + '/' + t.id !== path);
    return null;
  }
  if (mail && path === base + '/conversation') {
    exchanges.push(JSON.parse(options.body));
    return { text: exchanges.length === 2 ? 'Confidential reply' : 'Ordinary reply' };
  }
  if (archive && path === base + '/conversation') {
    const input = JSON.parse(options.body);
    transcript = [{ can_pin:true, pinned:false,id: input.operation_id, message: input.message, answer: '保存される回答 <b>本文</b>', created_at: '2026-12-21T00:00:00.000Z' }];
    return { saved: true, text: transcript[0].answer };
  }
  if (knowledge && path === base + '/materials/locate') {
    const payload = JSON.parse(options.body);
    if (options.method !== 'POST' || !options.mutation || Object.keys(payload).length !== 1)
      throw new Error('Lookup must send only a same-origin phrase');
    ++lookups;
    return { results: payload.phrase === '怎么申请退货？' ? [source] : [] };
  }
  if (knowledge && path === base + '/materials') return {
    files: [], usedBytes: 0,
    limits: { maxBytes: 10485760, maxFileBytes: 2097152, maxFiles: 25 },
    extensions: ['.txt'],
  };
  if (knowledge && path === base + '/materials/' + source.id) {
    ++reads;
    return { ...source, content: '概要\x5cn' + source.excerpt, bytes: 64 };
  }
  if (options?.method === 'POST') ++writes;
  if (path === base + '/tasks' && options?.method === 'POST') {
    const body = JSON.parse(options.body);
    if (!body.allow_store || body.message !== 'Write a draft for the customer') throw new Error('Bad admission');
    id = body.operation_id;
    queued = true;admissions++;
    if(schedule){
      booked={id,status:'scheduled',created_at:new Date().toISOString(),scheduled_at:body.scheduled_at};
      return {task:booked};
    }
    return { task: { id, status: 'queued' } };
  }
  if(schedule&&booked&&path===base+'/tasks/'+id+'/cancel'&&options?.mutation&&options.method==='POST'){booked.status='cancelled';return null}
  if(schedule && path===base+'/tasks')return {tasks:booked?[booked,{id:'immediate',status:recoveredNow?'completed':'running',created_at:new Date().toISOString()}]:[]};
  if(schedule && path===base+'/tasks/immediate'){recoveredNow=true;return {task:{status:'completed'},text:'Result alongside scheduled work'}}
  if (enabled && path === base + '/tasks') return {tasks:queued && calls<2?[{id,status:'running'}]:[]};
  if (path === base + '/tasks/' + id) {
    calls++;
    if (calls < 2) return { task: { status: 'running' }, steps: runSteps };
    return { task: { status: 'completed' }, text: 'Synthetic reviewed draft',
      steps: runSteps.map((step) => ({ ...step, status: 'completed' })) };
  }
  throw new Error('Unexpected request ' + path);
}
const assert = (condition, text) => { if (!condition) throw new Error(text); };
try {
  await showOffice(app, request);
  const composer = document.querySelector('#office-chat');
  const text = composer.elements.namedItem('message');
  assert(composer.querySelectorAll('textarea').length === 1, 'expected one composer');
  document.querySelector('[data-office-view="settings"]').click();
  const capability = (name) => document.querySelector('[data-office-capability="' + name + '"]').textContent;
  assert(capability('lookup') === (enabled ? '気象庁の天気' : '未提供'), 'incorrect public information access');
  assert(capability('background') === (enabled ? '利用可能' : '未提供'), 'incorrect background access');
  assert(capability('team') === (enabled ? '利用可能' : '未提供'), 'incorrect team access');
  if(!archive)assert(capability('notification') === (enabled ? 'Telegram の連携が必要' : '未提供'), 'unlinked bot cannot send notices');
  const sharing=document.querySelector('#office-telegram-context');
  assert(sharing.hidden===!archive,'Telegram sharing must be gated');
  if(archive)assert(sharing.querySelector('button').disabled,'sharing before history consent');
  assert(capability('materials') === (knowledge ? '利用可能' : '未提供'), 'materials flag must be granted separately');
  const shortcut = (v) => document.querySelector('[data-shortcut="' + v + '"]');
  assert(shortcut('history').hidden === !archive && shortcut('tasks').hidden === !enabled, 'shortcuts must follow server permissions');
  assert(!shortcut('library').hidden, 'library must be discoverable');
  const gmail=document.querySelector('#office-gmail');
  assert(gmail.hidden===!schedule,'mailbox gate');
  if(schedule){
    const form=gmail.querySelector('form');
    const reminder=gmail.querySelector('[data-reminder] form');
    assert(reminder.querySelector('button').disabled,'mail schedule requires preview');
    form.elements.query.value='label:orders';
    form.requestSubmit();
    await new Promise(resolve=>setTimeout(resolve,50));
    assert(gmail.querySelector('li strong')?.textContent==='<b>Invoice</b>'&&!gmail.querySelector('li b'),'mail preview must be plain text');
    assert(!reminder.hidden&&!reminder.querySelector('button').disabled,'missing mail schedule');
    const confirm=window.confirm;
    window.confirm=()=>true;
    reminder.elements.cadence.value='weekly';
    reminder.elements.cadence.dispatchEvent(new Event('change'));
    reminder.elements.firstAt.value=reminder.elements.firstAt.max;
    reminder.requestSubmit();
    await new Promise(resolve=>setTimeout(resolve,50));
    assert(mailRule&&reminder.hidden&&!gmail.querySelector('[data-existing]').hidden,'mail schedule not created');
    assert(document.documentElement.scrollWidth<=innerWidth+1,'mail schedule overflows');
    gmail.querySelector('[data-use]').click();
    assert(form.elements.query.value==='label:orders','mail filter cannot be inspected');
    gmail.querySelector('[data-stop]').click();
    await new Promise(resolve=>setTimeout(resolve,50));
    window.confirm=confirm;
    assert(!mailRule&&!reminder.hidden&&reminder.querySelector('button').disabled,'mail reminder not stopped');
  }
  shortcut('library').click();
  assert(!gmail.querySelector('li')&&!gmail.querySelector('form').elements.query.value,'mail preview must clear when leaving settings');
  if(schedule){
    document.querySelector('[data-office-view="settings"]').click();
    const confirm=window.confirm;
    window.confirm=()=>true;
    gmail.querySelector('[data-disconnect]').click();
    window.confirm=confirm;
    await new Promise(resolve=>setTimeout(resolve,50));
    assert(!gmailConnected && gmail.querySelector('form').hidden && !gmail.querySelector('[data-connect]').hidden,'disconnect must take effect immediately');
    shortcut('library').click();
  }
  assert(!document.querySelector('[data-office-page="library"]').hidden, 'library shortcut failed');
  assert(document.querySelector('#office-library-access').hidden === knowledge && document.querySelector('#office-materials').hidden !== knowledge, 'library must not offer unauthorized uploads');
  document.querySelector('[data-office-view="room"]').click();
  assert(document.querySelector('#office-background').hidden !== enabled, 'background control disagrees with entitlement');
  const locate = document.querySelector('#office-locate');
  assert(locate.hidden !== knowledge, 'composer must respect materials entitlement');
  if(!schedule)assert(document.querySelector('#office-schedule').hidden,'schedule must be gated');
  const paste=document.querySelector('#office-paste-mail');
  assert(paste.hidden===!mail,'email draft must follow attachment entitlement');
  const webpage=document.querySelector('#office-browser-open');
  assert(webpage.hidden===!mail,'webpage requires attachment entitlement');
  if (mail) {
    webpage.click();
    const reader=document.querySelector('#office-browser');
    const article=reader.querySelector('textarea');
    assert(reader.open && reader.scrollWidth<=reader.clientWidth+1,'webpage review overflow');
    article.value='文'.repeat(2049);
    article.dispatchEvent(new Event('input'));
    assert(reader.querySelector('[data-add]').disabled,'oversize page should not be attached');
    const warning=reader.querySelector('[role="alert"]');
    assert(warning.textContent && article.getAttribute('aria-invalid')==='true','missing oversize feedback');
    article.value='文'.repeat(2048);
    article.dispatchEvent(new Event('input'));
    assert(!warning.textContent && article.getAttribute('aria-invalid')==='false','stale oversize feedback');
    assert(!reader.querySelector('[data-add]').disabled,'page at the exact byte limit should be allowed');
    reader.querySelector('[data-dismiss]').click();
    assert(!article.value && exchanges.length===0,'discarded web text must remain local');
    const wait=()=>new Promise(resolve=>setTimeout(resolve,150));
    const dialog=document.querySelector('#office-mail-draft');
    const field=dialog.querySelector('textarea');
    const add=dialog.querySelector('[data-add]');
    const fill=(value)=>{field.value=value;field.dispatchEvent(new Event('input'));};
    const send=async(value)=>{
      text.value=value;
      text.dispatchEvent(new Event('input'));
      composer.requestSubmit();
      await wait();
    };
    await send('Private conversation');
    paste.click();
    assert(dialog.open && add.disabled && dialog.scrollWidth<=dialog.clientWidth+1,'draft dialog invalid');
    fill('日'.repeat(2049));
    assert(add.disabled && dialog.querySelector('[role="alert"]').textContent,'byte limit missed');
    dialog.querySelector('[data-cancel]').click();
    await wait();
    assert(!field.value,'cancel retained content');
    assert(exchanges.length===1,'unexpected request count: '+exchanges.length);
    paste.click();
    fill('Confidential inquiry');
    add.click();
    await wait();
    assert(!dialog.open && !field.value,'draft must clear on add');
    assert(paste.disabled && text.value && exchanges.length===1,'draft must await send');
    assert(document.querySelector('#office-save-task').disabled,'draft cannot be scheduled');
    await send('Reply in Japanese');
    const turn=exchanges[1];
    assert(turn.message==='Reply in Japanese' && turn.history.length===0 && turn.attachment.text==='Confidential inquiry' && turn.attachment.allow_model_processing===true,'wrong draft payload');
    await send('Ordinary follow-up');
    assert(exchanges.length===3 && !exchanges[2].attachment && !JSON.stringify(exchanges[2]).includes('Confidential'),'email leaked to follow-up');
    text.value='Keep my instruction';
    paste.click();
    fill('Other mail');
    add.click();
    await wait();
    assert(text.value==='Keep my instruction','overwrote existing instruction');
    document.querySelector('#office-attachment-remove').click();
    assert(!paste.disabled && exchanges.length===3,'remove must be local');
  } else if (archive) {
    const wait = () => new Promise((resolve) => setTimeout(resolve, 180));
    const link = document.querySelector('[data-office-view="history"]');
    assert(!link.hidden, 'archive not navigable');
    link.click();
    await wait();
    const btn = document.querySelector('#office-history-toggle');
    assert(!archiveEnabled && btn.textContent.includes('有効'), 'history must opt in');
    btn.click();
    await wait();
    assert(archiveEnabled, 'history opt-in did not apply');
    document.querySelector('[data-office-view="settings"]').click();
    const toggle=sharing.querySelector('button');
    window.confirm=()=>false;
    toggle.click();await wait();
    assert(!view.telegram_context.shared,'declined sharing was enabled');
    window.confirm=()=>true;
    toggle.click();await wait();
    assert(view.telegram_context.shared&&toggle.textContent.includes('停止'),'sharing did not start');
    toggle.click();await wait();
    assert(!view.telegram_context.shared&&archiveEnabled,'stopping sharing disabled history');
    document.querySelector('[data-office-view="room"]').click();
    text.value = '日本語の案内';
    text.dispatchEvent(new InputEvent('input', { bubbles: true }));
    composer.requestSubmit();
    await wait();
    assert(transcript.length === 1, 'normal chat not saved');
    await showOffice(app, request);
    assert(document.querySelector('#office-chat-log').textContent.includes('保存される回答'), 'reopening Office did not restore the transcript');
    assert(!document.querySelector('#office-chat-log b'), 'archived reply must not become HTML');
    document.querySelector('[data-office-view="history"]').click();
    await wait();
    const search = document.querySelector('[data-office-page="history"] form');
    search.elements.namedItem('query').value = '案内';
    search.requestSubmit();
    await wait();
    assert(document.querySelector('.office-transcript li')?.textContent.includes('日本語の案内'), 'search result missing');
    window.confirm = () => true;
    const pins=()=>document.querySelector('.office-transcript button[aria-pressed]');
    pins().click();await wait();
    assert(transcript[0].pinned&&pins().getAttribute('aria-pressed')==='true','pin did not persist');
    const filter=document.querySelector('#office-history-pinned');
    filter.click();await wait();pins().click();await wait();
    assert(!pins()&&!transcript[0].pinned,'pin filter showed a removed pin');
    filter.click();await wait();
    document.querySelector('.office-transcript li button:not([aria-pressed])').click();
    await wait();
    assert(!document.querySelector('.office-transcript li') && !document.querySelector('#office-chat-log').textContent.includes('保存される回答'), 'deleting the entry left its content in view');
  } else if (knowledge) {
    const delay = () => new Promise((resolve) => setTimeout(resolve, 350));
    const search = async (value) => {
      text.value = value;
      text.dispatchEvent(new InputEvent('input', { bubbles: true }));
      locate.click();
      await delay();
    };
    assert(locate.disabled, 'an empty composer must not search');
    await search('怎么申请退货？');
    const citation = document.querySelector('.office-library-evidence');
    assert(citation?.textContent.includes('対応ルール.txt · 2 行目'), 'citation did not identify the line');
    assert(citation?.textContent.includes(source.excerpt) && !citation.querySelector('b'), 'excerpt must stay plain text');
    assert(document.documentElement.scrollWidth <= innerWidth + 1, 'citation overflows mobile');
    await search('社外規約の記録');
    assert(document.querySelector('#office-chat-log').textContent.includes('一致する資料は見つかりませんでした'), 'missing explicit empty state');
    citation.querySelector('button').click();
    await delay();
    assert(reads === 1 && lookups === 2 && writes === 0, 'source must be fetched fresh without sending the chat');
    assert(document.querySelector('#materials-open mark')?.textContent.includes(source.excerpt), 'source line not highlighted');
  } else if(schedule){
    const wait=()=>new Promise(resolve=>setTimeout(resolve,180));
    document.querySelector('#office-background').open=true;
    document.querySelector('#office-save-task').click();
    document.querySelector('#office-schedule-later').click();
    const field=document.querySelector('#office-schedule-at');
    const original=field.value;
    assert(!field.disabled&&!field.closest('div').hidden&&original,'missing time selection');
    assert(document.documentElement.scrollWidth<=innerWidth+1,'schedule control overflows');
    text.value='Write a draft for the customer';
    text.dispatchEvent(new InputEvent('input',{bubbles:true}));
    field.value='2020-01-01T11:00';
    composer.requestSubmit();
    assert(!admissions&&!field.validity.valid,'past time was admitted');
    field.value=original;
    field.dispatchEvent(new InputEvent('input',{bubbles:true}));
    window.confirm=()=>false;
    composer.requestSubmit();
    assert(!admissions&&text.value,'confirmation was bypassed');
    window.confirm=()=>true;
    composer.requestSubmit();composer.requestSubmit();
    await wait();
    assert(admissions===1&&booked.scheduled_at===new Date(original).toISOString(),'wrong schedule or duplicate admission');
    await showOffice(app,request);await wait();
    assert(recoveredNow&&document.querySelector('#office-chat-log').textContent.includes('Result alongside scheduled work'),'future booking hid active work');
    assert(!calls&&document.querySelector('.office-work-card')?.textContent.includes('予約済み'),'scheduled job started early or lost on reload');
    document.querySelector('[data-office-view="tasks"]').click();await wait();
    const cancel=[...document.querySelectorAll('#office-saved-list button')].find(b=>b.textContent==='中止');
    assert(cancel,'cancel action missing');cancel.click();await wait();
    assert(booked.status==='cancelled'&&admissions===1&&document.querySelector('#office-saved-list').textContent.includes('中止済み'),'cancel was not reflected');
    const repeats=document.querySelector('#office-recurrences');
    assert(!repeats.hidden,'missing recurring task entry');
    assert(capability('repeat')==='利用可能','missing recurring task capability');
    repeats.querySelector('details').open=true;
    const form=repeats.querySelector('form');
    form.elements.instruction.value='Write weekly text';
    form.elements.start.value=original;
    form.elements.cadence.value='weekly';
    form.elements.cadence.dispatchEvent(new Event('change'));
    const preview=document.querySelector('#office-repeat-preview');
    assert(preview.textContent.includes('初回 → 最終回') && form.elements.total.max==='4','weekly preview missing');
    const expires=trial.expiresAt;
    trial.expiresAt=new Date(Date.now()+7*86400000).toISOString();
    form.elements.start.dispatchEvent(new Event('input'));
    assert(!form.elements.start.validity.valid && preview.textContent.includes('2回実行できません'),'short trial allows weekly repeats');
    form.elements.cadence.value='daily';
    form.elements.cadence.dispatchEvent(new Event('change'));
    assert(form.elements.start.validity.valid && form.elements.total.max==='7','daily limit ignores expiry');
    trial.expiresAt=expires;
    form.elements.cadence.value='weekly';
    form.elements.cadence.dispatchEvent(new Event('change'));
    assert(!form.checkValidity(),'repeat consent missing');
    form.elements.consent.click();
    assert(document.documentElement.scrollWidth<=innerWidth+1,'recurring form overflow');
    form.requestSubmit();form.requestSubmit();await wait();
    assert(series.length===1&&repeats.querySelector('li')?.textContent.includes('毎週'),'recurring series not visible or duplicate');
    repeats.querySelector('li button').click();await wait();
    assert(!series.length&&!repeats.querySelector('li'),'stop repeating failed');
  } else if (enabled) {
    document.querySelector('#office-background').open = true;
    document.querySelector('#office-save-task').click();
    text.value = 'Write a draft for the customer';
    text.dispatchEvent(new InputEvent('input', { bubbles: true }));
    composer.requestSubmit();
    await new Promise((resolve) => setTimeout(resolve, 3600));
    assert(queued && calls >= 2, 'background work was not tracked');
    assert(document.querySelector('.office-work-card')?.textContent.includes('完了'), 'missing foreground progress');
    assert(document.querySelector('#office-chat-log').textContent.includes('Synthetic reviewed draft'), 'missing result');
    const edit=[...document.querySelectorAll('#office-chat-log button')].find(b=>b.textContent==='続けて編集');
    assert(edit,'missing follow-up edit');
    edit.click();
    assert(text.value.includes('Synthetic reviewed draft') && !document.querySelector('#office-save-task').checked,'follow-up must be an editable draft');
    calls=1;
    await showOffice(app,request);
    await new Promise(resolve=>setTimeout(resolve,100));
    assert(admissions===1 && document.querySelector('#office-chat-log').textContent.includes('Synthetic reviewed draft'),'reconnect did not recover the running task exactly once');
  }
  assert(innerWidth === Number(params.get('width')), 'unexpected viewport size');
  assert(document.documentElement.scrollWidth <= innerWidth + 1, 'page overflows viewport');
  document.documentElement.dataset.test = 'passed';
} catch (error) {
  document.documentElement.dataset.test = 'failed';
  document.documentElement.dataset.problem = String(error);
}
parent.postMessage({
  test: document.documentElement.dataset.test,
  problem: document.documentElement.dataset.problem,
}, location.origin);
`;

const served = new Map([
  ['/console/app.css', ['app.css', 'text/css']],
  ...[
    'office.js',
    'office-locale.js',
    'office-files.js',
    'office-browser.js',
    'office-materials.js',
    'office-chat-history.js',
    'office-schedule.js',
    'office-gmail.js',
    'office-pixel.js',
    'pixel-agents/engine.js',
  ].map((name) => ['/console/' + name, [name, 'text/javascript']]),
  [
    '/console/pixel-agents/assets.json',
    ['pixel-agents/assets.json.gz', 'application/json', 'gzip'],
  ],
]);
const server = createServer((request, response) => {
  void (async () => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;
    if (path === '/') {
      const desktop = url.searchParams.get('width') === '1440';
      const requested = url.searchParams.get('features');
      const features = [
        'off',
        'knowledge',
        'archive',
        'schedule',
        'mail',
      ].includes(requested)
        ? requested
        : 'on';
      const [width, height] = desktop ? [1440, 940] : [390, 844];
      const runner = `<!doctype html><html><script>
        addEventListener('message', (event) => {
          if (event.origin !== location.origin) return;
          document.documentElement.dataset.test = event.data.test;
          if (event.data.problem) document.documentElement.dataset.problem = event.data.problem;
        });
      </script><iframe title="Office preview" width="${width}" height="${height}" src="/console/office?width=${width}&amp;features=${features}"></iframe></html>`;
      return response
        .writeHead(200, { 'content-type': 'text/html' })
        .end(runner);
    }
    if (path === '/console/office')
      return response.writeHead(200, { 'content-type': 'text/html' }).end(html);
    if (path === '/fixture.js')
      return response
        .writeHead(200, { 'content-type': 'text/javascript' })
        .end(fixture);
    const file = served.get(path);
    if (!file) return response.writeHead(404).end();
    const [name, type, encoding] = file;
    const bytes = await readFile(resolve(assets, name));
    response.writeHead(200, {
      'content-type': type,
      ...(encoding ? { 'content-encoding': encoding } : {}),
    });
    return response.end(bytes);
  })().catch(() => response.writeHead(500).end());
});

const profile = await mkdtemp(join(tmpdir(), 'rax-office-ui-'));
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const run = promisify(execFile);
  for (const [size, features] of [
    ['390,844', 'mail'],
    ['1440,940', 'mail'],
    ['1440,940', 'on'],
    ['390,844', 'on'],
    ['390,844', 'off'],
    ['390,844', 'knowledge'],
    ['390,844', 'archive'],
    ['390,844', 'schedule'],
    ['1440,940', 'schedule'],
  ]) {
    const { stdout } = await run(
      chrome,
      [
        '--headless=new',
        '--no-first-run',
        '--disable-background-networking',
        '--disable-sync',
        '--user-data-dir=' + profile,
        '--window-size=' + size,
        '--virtual-time-budget=9000',
        '--dump-dom',
        'http://127.0.0.1:' +
          String(port) +
          '/?width=' +
          size.split(',')[0] +
          '&features=' +
          features,
      ],
      { maxBuffer: 400_000, timeout: 25_000 },
    );
    if (!stdout.includes('data-test="passed"'))
      throw new Error(
        'Console UI smoke failed at ' +
          size +
          ' (features ' +
          features +
          ')' +
          ': ' +
          (stdout.match(/data-problem="([^"]+)"/u)?.[1] ??
            'fixture did not settle'),
      );
    process.stdout.write(
      'Console UI smoke passed at ' + size + ' (features ' + features + ')\n',
    );
  }
} finally {
  await new Promise((resolve) => server.close(resolve));
  await rm(profile, { recursive: true, force: true });
}
