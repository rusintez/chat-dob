const PAGE_STYLE = `
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 16px; background: #111; color: #ddd;
    font: 13px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace;
  }
  header { display: flex; flex-wrap: wrap; gap: 12px; align-items: baseline; }
  h1 { font-size: 16px; margin: 0 12px 0 0; }
  h2 { font-size: 13px; margin: 16px 0 6px; color: #9cc4ff; }
  a { color: #7cc4ff; }
  #status { margin: 10px 0; display: flex; flex-wrap: wrap; gap: 6px; }
  .pill {
    padding: 2px 7px; border-radius: 4px; background: #222;
    border: 1px solid #333;
  }
  .pill.ok { color: #7ee787; border-color: #2d5b36; }
  .pill.warn { color: #f2cc60; border-color: #6b5420; }
  .controls, .sendbar {
    display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 10px 0;
  }
  select, input[type=text], input[type=password], button {
    background: #181818; color: #ddd; border: 1px solid #333;
    border-radius: 4px; padding: 5px 8px; font: inherit;
  }
  select { max-width: 420px; }
  input[type=text] { min-width: 180px; }
  #sendText { flex: 1; min-width: 240px; }
  button { cursor: pointer; background: #1f3b57; border-color: #2d5b86; }
  button:disabled { opacity: 0.5; cursor: default; }
  table { width: 100%; border-collapse: collapse; }
  th, td {
    text-align: left; padding: 4px 6px; border-bottom: 1px solid #222;
    vertical-align: top;
  }
  th { position: sticky; top: 0; background: #181818; color: #999; }
  td.time { white-space: nowrap; color: #888; }
  td.summary { word-break: break-word; white-space: pre-wrap; }
  #messages {
    border: 1px solid #222; border-radius: 4px; max-height: 320px;
    overflow: auto; padding: 6px; background: #141414;
  }
  .msg { padding: 3px 0; border-bottom: 1px solid #1e1e1e; }
  .msg.me { color: #b7e4c7; }
  .msg .meta { color: #888; }
  .kind {
    padding: 1px 5px; border-radius: 3px; background: #1f2937;
    color: #9cc4ff; white-space: nowrap;
  }
  .kind.k-message { background: #1d3b2a; color: #8ce99a; }
  .kind.k-connection { background: #1f333a; color: #66d9e8; }
  #qr { width: 300px; height: 300px; background: #fff; border-radius: 4px; }
  pre {
    background: #141414; border: 1px solid #222; border-radius: 4px;
    padding: 8px; overflow: auto; max-height: 360px;
  }
  #updated, #sendResult, #hint, #tokenNote { color: #888; }
`;

const AUTH_SCRIPT = `
var TOKEN_KEY = 'chat-dob-bridge-token';
var $ = function (id) { return document.getElementById(id); };
var getToken = function () { return localStorage.getItem(TOKEN_KEY) || ''; };
var restoreToken = function () {
  var input = $('token');
  if (input) input.value = getToken();
};
var saveToken = function () {
  var input = $('token');
  var value = input ? input.value.trim() : '';
  localStorage.setItem(TOKEN_KEY, value);
  var note = $('tokenNote');
  if (note) note.textContent = value ? 'token saved' : 'token cleared';
  refresh();
};
var authHeaders = function (extra) {
  var headers = {};
  if (extra) {
    for (var key in extra) headers[key] = extra[key];
  }
  var token = getToken();
  if (token) headers['authorization'] = 'Bearer ' + token;
  return headers;
};
var driverParam = (function () {
  var raw = new URLSearchParams(location.search).get('driver');
  if (raw === 'tg' || raw === 'wa') return 'driver=' + raw;
  return '';
})();
var withDriver = function (path) {
  if (!driverParam || path.indexOf('driver=') !== -1) return path;
  return path + (path.indexOf('?') === -1 ? '?' : '&') + driverParam;
};
var apiFetch = function (path, init) {
  var options = {};
  if (init) {
    for (var key in init) options[key] = init[key];
  }
  options.headers = authHeaders(init && init.headers);
  return fetch(withDriver(path), options);
};
if (driverParam) {
  var driverLinks = document.querySelectorAll('nav a');
  for (var driverIndex = 0; driverIndex < driverLinks.length; driverIndex++) {
    var driverHref = driverLinks[driverIndex].getAttribute('href');
    if (driverHref && driverHref.charAt(0) === '/') {
      driverLinks[driverIndex].setAttribute('href', withDriver(driverHref));
    }
  }
}
var readJson = function (response) {
  if (response.ok) return response.json();
  return response.json().then(
    function (body) {
      throw new Error(body && body.error ? body.error : 'HTTP ' + response.status);
    },
    function () { throw new Error('HTTP ' + response.status); }
  );
};
var esc = function (v) {
  return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
};
var timeOf = function (ms) {
  return ms ? new Date(ms).toLocaleTimeString() : '-';
};
var errorText = function (error) {
  return error && error.message ? error.message : String(error);
};
var statusPills = function (s) {
  var pills = [
    ['driver: ' + s.driver, ''],
    ['healthy: ' + s.healthy, s.healthy ? 'ok' : 'warn'],
    ['phase: ' + s.phase, ''],
    ['running: ' + s.running, ''],
    ['paired: ' + s.paired, ''],
    ['messages: ' + s.messages, ''],
    ['opens: ' + s.opens + ' disconnects: ' + s.disconnects, ''],
    ['last frame: ' + timeOf(s.lastFrameAt), ''],
    ['alarm: ' + timeOf(s.alarmAt), ''],
    ['media: ' + s.media.done + ' done / ' + s.media.running + ' running / ' + s.media.pending + ' pending / ' + s.media.error + ' error', '']
  ];
  var html = '';
  for (var i = 0; i < pills.length; i++) {
    html += '<span class="pill ' + pills[i][1] + '">' + esc(pills[i][0]) + '</span>';
  }
  if (s.lastError) html += '<span class="pill warn">' + esc(s.lastError) + '</span>';
  return html;
};
`;

const STATUS_SCRIPT = `
var refresh = async function () {
  try {
    var status = await readJson(await apiFetch('/status'));
    $('status').innerHTML = statusPills(status);
    $('raw').textContent = JSON.stringify(status, null, 2);
    $('updated').textContent = 'updated ' + new Date().toLocaleTimeString();
  } catch (error) {
    $('updated').textContent = 'error: ' + errorText(error);
  }
};
var control = async function (path) {
  try {
    await readJson(await apiFetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    }));
  } catch (error) {
    $('updated').textContent = 'error: ' + errorText(error);
  }
  refresh();
};
$('saveToken').addEventListener('click', saveToken);
$('startBtn').addEventListener('click', function () { control('/start'); });
$('stopBtn').addEventListener('click', function () { control('/stop'); });
restoreToken();
refresh();
setInterval(refresh, 3000);
`;

const STATUS_TEMPLATE = `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>chat-dob bridge</title>
  <style>__STYLE__</style>
</head>
<body>
  <header>
    <h1>chat-dob bridge</h1>
    <nav>
      <a href="/log">log</a> ·
      <a href="/qr">QR</a> ·
      <a href="/status">status JSON</a>
    </nav>
  </header>
  <div class="controls">
    <label>token <input type="password" id="token" placeholder="BRIDGE_TOKEN" autocomplete="off"></label>
    <button id="saveToken">Save token</button>
    <button id="startBtn">Start</button>
    <button id="stopBtn">Stop</button>
    <span id="updated">loading...</span>
    <span id="tokenNote"></span>
  </div>
  <div id="status"></div>
  <h2>Status JSON</h2>
  <pre id="raw"></pre>
  <script>__SCRIPT__</script>
</body>
</html>`;

const LOG_SCRIPT = `
var paused = false;
var latestEvents = [];
var latestMessages = [];
var selectedChat = '';
var chatOptionLabel = function (c) {
  var label = c.name ? c.name + ' — ' + c.id : c.id;
  return label + ' (' + c.messages + ')';
};
var renderChats = function (list) {
  var sel = $('chat');
  var current = selectedChat || sel.value || '';
  var html = '<option value="">All chats</option>';
  var found = false;
  for (var i = 0; i < list.length; i++) {
    var c = list[i];
    if (c.id === current) found = true;
    html += '<option value="' + esc(c.id) + '">' + esc(chatOptionLabel(c)) + '</option>';
  }
  if (current && !found) {
    html += '<option value="' + esc(current) + '">' + esc(current) + '</option>';
  }
  sel.innerHTML = html;
  sel.value = current;
};
var renderMessages = function (msgs) {
  var q = $('filter').value.trim().toLowerCase();
  var list = msgs.slice().reverse();
  var html = '';
  for (var i = 0; i < list.length; i++) {
    var m = list[i];
    var hay = [m.chat, m.sender, m.kind, m.body].join(' ').toLowerCase();
    if (q && hay.indexOf(q) === -1) continue;
    var who = m.fromMe ? 'me' : (m.sender || '?');
    html += '<div class="msg' + (m.fromMe ? ' me' : '') + '">' +
      '<span class="meta">' + esc(new Date(m.ts * 1000).toLocaleTimeString()) +
      ' | ' + esc(m.chat) + ' | ' + esc(who) + ' | ' + esc(m.kind) + '</span> ' +
      esc(m.body) + '</div>';
  }
  $('messages').innerHTML = html || '<span class="meta">no messages</span>';
  $('messagesTitle').textContent = selectedChat ? selectedChat : 'all chats';
};
var renderEvents = function (events) {
  var q = $('filter').value.trim().toLowerCase();
  var html = '';
  for (var i = 0; i < events.length; i++) {
    var ev = events[i];
    var hay = [ev.kind, ev.chat, ev.sender, ev.summary].join(' ').toLowerCase();
    if (q && hay.indexOf(q) === -1) continue;
    var cls = String(ev.kind).replace(/[^a-z0-9]/gi, '-');
    html += '<tr>' +
      '<td class="time">' + esc(new Date(ev.ts).toLocaleTimeString()) + '</td>' +
      '<td><span class="kind k-' + esc(cls) + '">' + esc(ev.kind) + '</span></td>' +
      '<td>' + esc(ev.chat || '') + '</td>' +
      '<td>' + esc(ev.sender || '') + '</td>' +
      '<td class="summary">' + esc(ev.summary) + '</td>' +
      '</tr>';
  }
  $('rows').innerHTML = html;
};
var eventsUrl = function () {
  var url = '/events?limit=500';
  var kinds = $('kinds').value.trim();
  if (kinds) url += '&kinds=' + encodeURIComponent(kinds);
  if (selectedChat) url += '&chat=' + encodeURIComponent(selectedChat);
  return url;
};
var loadChats = async function () {
  try {
    renderChats(await readJson(await apiFetch('/chats?limit=100')));
  } catch (error) {
    $('updated').textContent = 'chats error: ' + errorText(error);
  }
};
var refresh = async function () {
  if (paused) return;
  try {
    var msgUrl = '/messages?limit=100' +
      (selectedChat ? '&chat=' + encodeURIComponent(selectedChat) : '');
    var results = await Promise.all([
      apiFetch('/status').then(readJson),
      apiFetch(eventsUrl()).then(readJson),
      apiFetch(msgUrl).then(readJson)
    ]);
    var page = results[1] || {};
    $('status').innerHTML = statusPills(results[0]);
    latestEvents = page.events || [];
    latestMessages = results[2];
    renderEvents(latestEvents);
    renderMessages(latestMessages);
    $('updated').textContent = 'updated ' + new Date().toLocaleTimeString();
  } catch (error) {
    $('updated').textContent = 'error: ' + errorText(error);
  }
};
var sendMessage = async function () {
  var text = $('sendText').value;
  if (!selectedChat) {
    $('sendResult').textContent = 'select a chat first';
    return;
  }
  if (!text) {
    $('sendResult').textContent = 'type a message';
    return;
  }
  $('sendBtn').disabled = true;
  $('sendResult').textContent = 'sending...';
  try {
    var data = await readJson(await apiFetch('/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ to: selectedChat, text: text })
    }));
    $('sendText').value = '';
    $('sendResult').textContent = 'sent ' + (data.id || '');
    setTimeout(refresh, 700);
  } catch (error) {
    $('sendResult').textContent = 'error: ' + errorText(error);
  } finally {
    $('sendBtn').disabled = false;
  }
};
$('chat').addEventListener('change', function (e) {
  selectedChat = e.target.value;
  refresh();
});
$('kinds').addEventListener('change', refresh);
$('pause').addEventListener('change', function (e) {
  paused = e.target.checked;
  if (!paused) refresh();
});
$('filter').addEventListener('input', function () {
  renderEvents(latestEvents);
  renderMessages(latestMessages);
});
$('saveToken').addEventListener('click', saveToken);
$('sendBtn').addEventListener('click', sendMessage);
$('sendText').addEventListener('keydown', function (e) {
  if (e.key === 'Enter') sendMessage();
});
restoreToken();
loadChats();
refresh();
setInterval(refresh, 2000);
setInterval(loadChats, 10000);
`;

const LOG_TEMPLATE = `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>chat-dob bridge log</title>
  <style>__STYLE__</style>
</head>
<body>
  <header>
    <h1>chat-dob bridge log</h1>
    <nav>
      <a href="/">status</a> ·
      <a href="/qr">QR</a> ·
      <a href="/status">status JSON</a> ·
      <a href="/chats">chats JSON</a> ·
      <a href="/messages">messages JSON</a> ·
      <a href="/media">media JSON</a> ·
      <a href="/events?limit=300">events JSON</a>
    </nav>
  </header>
  <div class="controls">
    <label>token <input type="password" id="token" placeholder="BRIDGE_TOKEN" autocomplete="off"></label>
    <button id="saveToken">Save token</button>
    <span id="tokenNote"></span>
  </div>
  <div id="status"></div>
  <div class="controls">
    <label>chat <select id="chat"><option value="">All chats</option></select></label>
    <label>kinds <input type="text" id="kinds" placeholder="message,connection"></label>
    <input type="text" id="filter" placeholder="filter kind / chat / sender / text">
    <label><input type="checkbox" id="pause"> Pause</label>
    <span id="updated">loading...</span>
  </div>
  <div class="sendbar">
    <input type="text" id="sendText" placeholder="message to selected chat">
    <button id="sendBtn">Send</button>
    <span id="sendResult"></span>
  </div>
  <h2>Messages <span id="messagesTitle"></span></h2>
  <div id="messages"></div>
  <h2>Events</h2>
  <table>
    <thead>
      <tr>
        <th>time</th>
        <th>kind</th>
        <th>chat</th>
        <th>sender</th>
        <th>summary</th>
      </tr>
    </thead>
    <tbody id="rows"></tbody>
  </table>
  <script>__SCRIPT__</script>
</body>
</html>`;

const QR_SCRIPT = `
var currentUrl = null;
var lastStatus = null;
var clearQr = function () {
  if (currentUrl) URL.revokeObjectURL(currentUrl);
  currentUrl = null;
  $('qr').removeAttribute('src');
};
var showStatus = function (status) {
  lastStatus = status;
  $('info').textContent = 'driver: ' + status.driver +
    ' | phase: ' + status.phase + ' | paired: ' + status.paired +
    ' | running: ' + status.running;
  if (status.driver === 'tg') return;
  if (status.paired) $('hint').textContent = 'Linked.';
  else if (!status.qr) $('hint').textContent = 'Waiting for a QR code. Press Start if stopped.';
  else $('hint').textContent = 'Scan with WhatsApp > Linked devices.';
};
var showTgLogin = function (login) {
  var row = $('tgPasswordRow');
  if (row) row.style.display = login.phase === 'password' ? 'flex' : 'none';
  if (login.phase === 'qr' || login.phase === 'scanned') {
    $('hint').textContent = 'Scan with Telegram > Settings > Devices > Link Desktop Device.';
  } else if (login.phase === 'password') {
    $('hint').textContent = 'Enter your Telegram 2FA password.';
  } else if (login.error) {
    $('hint').textContent = 'error: ' + login.error;
  } else {
    $('hint').textContent = login.paired ? 'Linked.' : 'Press Start to request a Telegram QR code.';
  }
  if (login.qrSvg) {
    if (currentUrl) URL.revokeObjectURL(currentUrl);
    currentUrl = null;
    $('qr').src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(login.qrSvg);
  } else clearQr();
};
var loadQr = async function () {
  var response = await apiFetch('/qr.svg');
  if (!response.ok) return;
  var blob = await response.blob();
  if (currentUrl) URL.revokeObjectURL(currentUrl);
  currentUrl = URL.createObjectURL(blob);
  $('qr').src = currentUrl;
};
var refresh = async function () {
  try {
    var status = await readJson(await apiFetch('/status'));
    showStatus(status);
    if (status.driver === 'tg') {
      var login = await readJson(await apiFetch('/telegram/login/status'));
      showTgLogin(login);
    } else if (status.qr) await loadQr();
    else clearQr();
    $('updated').textContent = 'updated ' + new Date().toLocaleTimeString();
  } catch (error) {
    $('updated').textContent = 'error: ' + errorText(error);
  }
};
var startBridge = async function () {
  try {
    if (lastStatus && lastStatus.driver === 'tg') {
      await readJson(await apiFetch('/telegram/login/qr', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}'
      }));
    } else {
      await readJson(await apiFetch('/start', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}'
      }));
    }
  } catch (error) {
    $('updated').textContent = 'error: ' + errorText(error);
  }
  refresh();
};
var submitTgPassword = async function () {
  var input = $('tgPassword');
  var password = input ? input.value : '';
  if (!password) return;
  try {
    await readJson(await apiFetch('/telegram/login/password', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: password })
    }));
    if (input) input.value = '';
    $('hint').textContent = 'Password submitted.';
  } catch (error) {
    $('hint').textContent = 'error: ' + errorText(error);
  }
  refresh();
};
$('saveToken').addEventListener('click', saveToken);
$('startBtn').addEventListener('click', startBridge);
if ($('tgPasswordBtn')) $('tgPasswordBtn').addEventListener('click', submitTgPassword);
restoreToken();
refresh();
setInterval(refresh, 3000);
`;

const QR_TEMPLATE = `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>chat-dob bridge QR</title>
  <style>__STYLE__</style>
</head>
<body>
  <header>
    <h1>chat-dob bridge QR</h1>
    <nav>
      <a href="/">status</a> ·
      <a href="/log">log</a> ·
      <a href="/status">status JSON</a>
    </nav>
  </header>
  <div class="controls">
    <label>token <input type="password" id="token" placeholder="BRIDGE_TOKEN" autocomplete="off"></label>
    <button id="saveToken">Save token</button>
    <button id="startBtn">Start</button>
    <span id="updated">loading...</span>
    <span id="tokenNote"></span>
  </div>
  <div class="controls" id="tgPasswordRow" style="display:none">
    <input type="password" id="tgPassword" placeholder="Telegram 2FA password" autocomplete="off">
    <button id="tgPasswordBtn">Submit password</button>
  </div>
  <div id="info"></div>
  <p id="hint"></p>
  <img id="qr" alt="QR code">
  <script>__SCRIPT__</script>
</body>
</html>`;

function fillTemplate({
  template,
  style,
  script,
}: {
  readonly template: string;
  readonly style: string;
  readonly script: string;
}): string {
  return template
    .replace("__STYLE__", () => style)
    .replace("__SCRIPT__", () => script);
}

export function renderStatusPage(): string {
  return fillTemplate({
    template: STATUS_TEMPLATE,
    style: PAGE_STYLE,
    script: AUTH_SCRIPT + STATUS_SCRIPT,
  });
}

export function renderLogPage(): string {
  return fillTemplate({
    template: LOG_TEMPLATE,
    style: PAGE_STYLE,
    script: AUTH_SCRIPT + LOG_SCRIPT,
  });
}

export function renderQrPage(): string {
  return fillTemplate({
    template: QR_TEMPLATE,
    style: PAGE_STYLE,
    script: AUTH_SCRIPT + QR_SCRIPT,
  });
}
