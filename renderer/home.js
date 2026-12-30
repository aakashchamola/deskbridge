'use strict';
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PC_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M12 16v4M8 20h8"/></svg>';

const ALLOW = { control: 'control this PC', view: 'see this screen', sound: 'share sound' };
const USING = { control: 'is controlling this PC', view: 'is watching this screen', sound: 'is sharing sound with this PC' };
const ASKS = { control: 'wants to control this PC', view: 'wants to see this screen', sound: 'wants to share sound' };
const NOTES = { declined: 'It said no', 'no answer': 'Nobody answered there', 'could not reach it': 'Could not reach it. Is DeskBridge open there?', 'connection lost': 'Could not reach it. Is DeskBridge open there?', 'not found on this network': 'Not found on this network', busy: 'It is busy with other requests' };

let state = null;
const shown = {}; // what each part was last drawn from, so open menus are not redrawn under the mouse

function draw(part, data, html) {
  const key = JSON.stringify(data);
  if (shown[part] === key) return false;
  shown[part] = key;
  $(`#${part}`).innerHTML = html(data);
  return true;
}

function deviceLine(d) {
  if (d.using === 'asking') return d.code ? `Asking for permission. Its screen should show <span class="code">${esc(d.code)}</span>` : 'Connecting…';
  if (d.using) return d.using === 'sound' ? 'Sharing sound' : 'Connected';
  if (d.note) return esc(NOTES[d.note] || d.note);
  if (!d.online) return 'Not on this network now';
  return d.canAuto ? 'Ready, no need to ask' : 'Ready';
}

function deviceCard(d) {
  const buttons = d.using === 'asking' ? '<button data-act="stop">Cancel</button>'
    : d.using ? '<button class="primary" data-act="show">Open window</button><button class="danger" data-act="stop">Disconnect</button>'
      : `<button class="primary" data-act="control">Control</button><button data-act="sound" title="Hear it and talk to it, without its screen">Just sound</button>`;
  const known = d.allow || d.canAuto;
  return `<div class="device ${d.using === 'asking' ? 'asking' : d.using ? 'live' : d.online ? '' : 'offline'}" data-id="${d.id}">${PC_ICON}
    <div class="device-text"><b>${esc(d.name)}</b><span>${deviceLine(d)}</span></div>
    <div class="device-actions">${buttons}</div>
    ${known ? `<div class="device-foot"><label>Without asking, it may<select data-act="allow">
      ${['', 'sound', 'view', 'control'].map((l) => `<option value="${l}"${l === d.allow ? ' selected' : ''}>${l ? ALLOW[l] : 'do nothing here'}</option>`).join('')}
    </select></label><button class="link" data-act="forget">Forget</button></div>` : ''}</div>`;
}

const LOOKING = `<div class="looking"><i></i><b>Looking for your other PC</b>Open DeskBridge there too, on the same Wi-Fi or network.</div>`;

function requestCard(r) {
  const levels = r.want === 'sound' ? '' : `<label class="field">It may<select data-level>
    <option value="control">use the mouse and keyboard, see and hear</option><option value="view">only see and hear</option></select></label>`;
  return `<div class="request" role="alertdialog" aria-label="Connection request" data-id="${r.requestId}">
    <h2>${esc(r.name)}</h2><p>${ASKS[r.want]}</p><div class="code">${esc(r.code)}</div><p>Allow it only if that PC shows the same number.</p>${levels}
    <div class="request-actions"><button class="primary" data-answer="always">Always allow</button><button data-answer="once">Allow once</button><button class="danger" data-answer="no">Decline</button></div></div>`;
}

function render(next) {
  state = next;
  const s = state.settings;
  $('#me').textContent = state.name;
  $('#version').textContent = `DeskBridge ${state.version}`;
  draw('requests', state.requests, (list) => list.map(requestCard).join(''));
  draw('using', [state.devices.filter((d) => d.usedBy).map((d) => [d.id, d.name, d.usedBy]), state.micOn, state.waitingHere], ([list]) => list.map(([id, name, level]) =>
    `<div class="guest" data-id="${id}"><b>${esc(name)} ${USING[level]}<small>${state.waitingHere && level !== 'sound' ? 'Waiting for the permission question on this screen' : state.micOn ? 'It can hear this microphone' : ''}</small></b><button data-act="kick">Stop</button></div>`).join(''));
  draw('devices', state.devices, (list) => list.map(deviceCard).join('') || LOOKING);

  $('#setup').hidden = state.desktop === 'ready' || state.waitingHere;
  $('#setup-again').hidden = state.platform !== 'linux' || !$('#setup').hidden || state.waitingHere;
  $('#setup-text').textContent = state.desktop === 'view'
    ? 'Other PCs can see this screen but cannot use the mouse and keyboard. Give the permission again with "Allow Remote Interaction" turned on.'
    : 'Ubuntu asks for your permission once. Without it, someone has to be at this PC the first time you connect.';

  for (const key of ['shareMic', 'clipboard']) $(`#${key}`).checked = s[key];
  $('#autostart').checked = state.autostart;
  $('#visible').checked = state.visible;
  if (document.activeElement !== $('#displayName')) $('#displayName').value = state.name;
  $('#mic-field').hidden = !s.shareMic;
  if (s.shareMic) fillMics();
}

async function fillMics() {
  const list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default');
  draw('micId', [list.map((d) => [d.deviceId, d.label]), state.settings.micId], ([mics, chosen]) =>
    `<option value="">Default</option>${mics.map(([id, label]) => `<option value="${esc(id)}"${id === chosen ? ' selected' : ''}>${esc(label || 'Microphone')}</option>`).join('')}`);
}
navigator.mediaDevices.addEventListener('devicechange', () => { if (state?.settings.shareMic) fillMics(); });

const idOf = (el) => el.closest('[data-id]')?.dataset.id;

$('#devices').addEventListener('click', (e) => {
  const act = e.target.closest('button')?.dataset.act, id = idOf(e.target);
  if (act === 'control' || act === 'sound') db.home('connect', id, act);
  else if (act === 'show') db.home('connect', id, state.devices.find((d) => d.id === id)?.using);
  else if (act === 'stop') db.home('disconnect', id, 'out');
  else if (act === 'forget') db.home('forget', id);
});
$('#devices').addEventListener('change', (e) => { if (e.target.dataset.act === 'allow') db.home('setAllow', idOf(e.target), e.target.value); });
$('#using').addEventListener('click', (e) => { if (e.target.dataset.act === 'kick') db.home('disconnect', idOf(e.target), 'in'); });
$('#requests').addEventListener('click', (e) => {
  const decision = e.target.dataset.answer;
  if (!decision) return;
  const card = e.target.closest('.request');
  db.home('answer', card.dataset.id, decision, card.querySelector('[data-level]')?.value || 'sound');
});

for (const key of ['shareMic', 'clipboard']) $(`#${key}`).addEventListener('change', (e) => db.home('set', { [key]: e.target.checked }));
$('#micId').addEventListener('change', (e) => db.home('set', { micId: e.target.value }));
$('#displayName').addEventListener('change', (e) => db.home('set', { displayName: e.target.value.trim() }));
$('#autostart').addEventListener('change', (e) => db.home('setAutostart', e.target.checked));
$('#visible').addEventListener('change', (e) => db.home('setVisible', e.target.checked));
$('#quit').addEventListener('click', () => db.home('quit'));
for (const button of [$('#setup-go'), $('#setup-again')]) button.addEventListener('click', async () => {
  const error = $('#setup-error');
  button.disabled = true;
  error.hidden = true;
  const r = await db.home('setupDesktop');
  button.disabled = false;
  const problem = !r.ok ? (r.message === 'declined' ? 'The permission was not given.' : r.message)
    : !r.control ? '"Allow Remote Interaction" was off, so other PCs can only watch.'
      : !r.remembered ? 'It was not remembered. Keep "Remember This Selection" ticked.' : '';
  error.textContent = problem;
  error.hidden = !problem;
  if (problem) { $('#setup').hidden = false; $('#setup').scrollIntoView({ block: 'center' }); }
});

const logBox = $('#log');
db.onLog((line) => { logBox.textContent += `${line}\n`; logBox.scrollTop = logBox.scrollHeight; });
db.onState(render);
db.home('log').then((text) => { logBox.textContent = text ? `${text}\n` : ''; });
db.home('state').then(render);
