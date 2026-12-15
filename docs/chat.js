(() => {
  'use strict';
  const byId = id => document.getElementById(id);
  const ui = Object.fromEntries(['join-view', 'join-form', 'server-name', 'member-name', 'join-button', 'chat-view', 'room-title', 'member-label', 'leave-button', 'messages', 'empty-state', 'message-form', 'message-input', 'send-button', 'counter', 'status', 'storage-status'].map(id => [id, byId(id)]));
  const SESSION_KEY = 'autowork-chat-session-v1';
  const length = value => Array.from(value).length;
  const normalize = value => value.normalize('NFC').trim();
  let api = '';
  try {
    const configured = new URL(window.AUTOWORK_SHARE_API);
    if (configured.protocol === 'https:' || configured.protocol === 'http:') api = configured.href.replace(/\/$/, '');
  } catch (_) { /* A missing API is reported below; no request is made. */ }

  let session = null;
  let generation = 0;
  let timer = null;
  let polling = null;
  let joining = false;
  let sending = false;
  let composing = false;
  let cursor = null;
  let pending = null;
  const messages = new Map();
  const requests = new Map();
  const visible = () => !document.hidden;
  // 2026-12-15 10:15 송찬영 [AI] PC 앱(127.0.0.1) 안에서 열렸을 때만 입장 정보·본 위치를 앱에 넘김 - 앱이 새 채팅을 트레이 빨간 점으로 알림
  const host = window.location?.ancestorOrigins?.[0] || '';
  const toApp = /^http:\/\/127\.0\.0\.1:\d+$/.test(host) && window.parent !== window
    ? data => window.parent.postMessage(data, host) : () => {};
  const status = text => { ui.status.textContent = text; };

  function storage(method, value) {
    try { return localStorage[method](SESSION_KEY, value); }
    catch (_) {
      ui['storage-status'].textContent = '브라우저 저장소를 사용할 수 없어 참여 정보를 기억하지 못합니다. 이 화면에서는 계속 대화할 수 있습니다.';
      return null;
    }
  }

  function validSession(value) {
    return value && typeof value === 'object' &&
      ['roomId', 'memberId'].every(key => typeof value[key] === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value[key])) &&
      typeof value.sessionToken === 'string' && /^[^\s]{1,1024}$/.test(value.sessionToken) &&
      typeof value.serverName === 'string' && length(value.serverName) >= 1 && length(value.serverName) <= 60 &&
      typeof value.memberName === 'string' && length(value.memberName) >= 1 && length(value.memberName) <= 30;
  }

  function controls() {
    ui['join-button'].disabled = joining || !api;
    ui['join-button'].textContent = joining ? '입장 중…' : '입장';
    ui['send-button'].disabled = sending || !session || !visible();
    ui['send-button'].textContent = sending ? '전송 중…' : '전송';
    ui.counter.textContent = `${length(ui['message-input'].value).toLocaleString('ko-KR')} / 1,000`;
  }

  // All asynchronous work owns a generation. Hiding/leaving invalidates even
  // responses whose network request could not be cancelled in time.
  function stop() {
    generation++;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    for (const [controller, timeout] of requests) { clearTimeout(timeout); controller.abort(); }
    requests.clear();
    polling = null;
    joining = false;
    sending = false;
    controls();
  }

  async function request(path, options, current) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    requests.set(controller, timeout);
    try {
      const reply = await fetch(`${api}${path}`, { ...options, signal: controller.signal, cache: 'no-store' });
      if (current !== generation) return null;
      let data;
      try { data = await reply.json(); } catch (_) { data = null; }
      if (current !== generation) return null;
      if (!reply.ok) {
        const error = new Error('Chat API request failed');
        error.status = reply.status;
        throw error;
      }
      if (!data || typeof data !== 'object') throw new Error('Invalid chat API response');
      return data;
    } finally {
      clearTimeout(timeout);
      requests.delete(controller);
    }
  }

  function render(forceBottom = false) {
    const list = ui.messages;
    const atBottom = forceBottom || list.scrollHeight - list.scrollTop - list.clientHeight < 70;
    const items = [...messages.values()].sort((a, b) => a.id - b.id).slice(-100);
    messages.clear();
    const rows = items.map(item => {
      messages.set(item.id, item);
      const row = document.createElement('li');
      row.className = `message${item.memberId === session.memberId ? ' mine' : ''}`;
      const meta = document.createElement('div'); meta.className = 'message-meta';
      const author = document.createElement('span'); author.className = 'message-author'; author.textContent = item.name;
      meta.appendChild(author);
      if (item.memberId === session.memberId) {
        const mine = document.createElement('span'); mine.textContent = '나'; meta.appendChild(mine);
      }
      const time = document.createElement('time');
      time.setAttribute('datetime', new Date(item.createdAt).toISOString());
      time.textContent = new Date(item.createdAt).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
      meta.appendChild(time);
      const body = document.createElement('p'); body.className = 'message-body'; body.textContent = item.body;
      row.append(meta, body);
      return row;
    });
    list.replaceChildren(...rows);
    if (items.length) toApp({ type: 'autowork-chat-seen', lastId: items[items.length - 1].id });   // 2026-12-15 송찬영 [AI]
    ui['empty-state'].hidden = items.length > 0;
    if (atBottom) list.scrollTop = list.scrollHeight;
  }

  function validMessage(item) {
    return item && Number.isSafeInteger(item.id) && item.id > 0 &&
      typeof item.memberId === 'string' && typeof item.name === 'string' && typeof item.body === 'string' &&
      typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) && Math.abs(item.createdAt) <= 8640000000000000;
  }

  function returnToJoin(text, clearDraft) {
    stop();
    session = null;
    pending = null;
    cursor = null;
    messages.clear();
    storage('removeItem');
    toApp({ type: 'autowork-chat-session', session: null });   // 2026-12-15 송찬영 [AI] 앱도 조회 멈춤
    ui.messages.replaceChildren();
    ui['empty-state'].hidden = false;
    ui['chat-view'].hidden = true;
    ui['join-view'].hidden = false;
    if (clearDraft) ui['message-input'].value = '';
    controls();
    status(text);
    if (visible()) ui['server-name'].focus();
  }

  function failure(error, action) {
    if ([401, 403, 404].includes(error.status)) {
      returnToJoin('참여 정보가 만료되었거나 더 이상 유효하지 않습니다. 다시 입장해 주세요.', false);
      return;
    }
    if (error.status === 429) status('요청이 많습니다. 잠시 후 다시 시도해 주세요. 입력 내용은 유지됩니다.');
    else if (error.status === 409) status('이 전송 요청과 기존 내용이 다릅니다. 내용을 확인하고 수정한 뒤 다시 전송해 주세요.');
    else status(action === 'send' ? '메시지 전송에 실패했습니다. 입력 내용을 유지했습니다. 다시 전송해 주세요.' : action === 'join' ? '입장에 실패했습니다. 연결을 확인하고 다시 시도해 주세요.' : '메시지를 조회하지 못했습니다. 연결을 확인하며 다시 조회합니다.');
  }

  function schedule(current) {
    if (current !== generation || !session || !visible()) return;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; return poll(); }, 3000);
  }

  async function poll() {
    if (!session || !visible() || polling !== null) return;
    const current = generation;
    polling = current;
    try {
      let more;
      do {
        const previous = cursor;
        const path = `/api/chat/rooms/${encodeURIComponent(session.roomId)}/messages${cursor === null ? '' : `?after=${cursor}`}`;
        const data = await request(path, { headers: { authorization: `Bearer ${session.sessionToken}` } }, current);
        if (!data || current !== generation) return;
        if (!Array.isArray(data.messages) || typeof data.hasMore !== 'boolean' || !data.messages.every(validMessage)) throw new Error('Invalid message page');
        const ordered = data.messages.slice().sort((a, b) => a.id - b.id);
        if (ordered.some(item => previous !== null && item.id <= previous)) throw new Error('Invalid message cursor');
        for (const item of ordered) messages.set(item.id, item);
        // Only GET advances this cursor. A POST response can arrive before an
        // earlier message from another member and must not skip that message.
        cursor = ordered.length ? ordered[ordered.length - 1].id : (cursor ?? 0);
        if (ordered.length) render();
        more = data.hasMore;
        if (more && (previous === cursor || !ordered.length)) throw new Error('Message cursor did not advance');
      } while (more && current === generation && visible());
      if (!sending) status('');
    } catch (error) {
      if (current === generation) failure(error, 'poll');
    } finally {
      if (current === generation) { polling = null; schedule(current); }
    }
  }

  function enter(value) {
    session = value;
    toApp({ type: 'autowork-chat-session', session: { roomId: value.roomId, memberId: value.memberId, token: value.sessionToken } });   // 2026-12-15 송찬영 [AI]
    cursor = null;
    pending = null;
    messages.clear();
    ui.messages.replaceChildren();
    ui['empty-state'].hidden = false;
    ui['server-name'].value = session.serverName;
    ui['member-name'].value = session.memberName;
    ui['room-title'].textContent = session.serverName;
    ui['member-label'].textContent = `${session.memberName} · 최근 대화 100개`;
    ui['join-view'].hidden = true;
    ui['chat-view'].hidden = false;
    controls();
    if (visible()) ui['message-input'].focus();
    return poll();
  }

  ui['join-form'].addEventListener('submit', async event => {
    event.preventDefault();
    if (!api || joining || !visible()) return;
    const serverName = normalize(ui['server-name'].value);
    const name = normalize(ui['member-name'].value);
    if (!serverName || length(serverName) > 60 || !name || length(name) > 30) {
      status('서버 이름은 1~60자, 닉네임은 1~30자로 입력해 주세요.');
      return;
    }
    stop();
    const current = generation;
    joining = true;
    controls(); status('입장 중입니다…');
    try {
      const data = await request('/api/chat/join', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ serverName, name }) }, current);
      if (!data || current !== generation) return;
      if (!validSession(data)) throw new Error('Invalid chat session');
      joining = false;
      // Keep only the documented fields, never arbitrary response properties.
      const saved = Object.fromEntries(['roomId', 'serverName', 'memberId', 'memberName', 'sessionToken'].map(key => [key, data[key]]));
      storage('setItem', JSON.stringify(saved));
      status('');
      await enter(saved);
    } catch (error) {
      if (current === generation) failure(error, 'join');
    } finally {
      if (current === generation) { joining = false; controls(); }
    }
  });

  function clientId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
    const bytes = new Uint8Array(16);
    window.crypto.getRandomValues(bytes);
    return Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
  }

  async function send() {
    if (!session || sending || !visible() || composing) return;
    const body = ui['message-input'].value;
    if (!body.trim() || length(body) > 1000) {
      status('메시지는 공백을 제외한 내용을 포함해 1,000자 이내로 입력해 주세요.');
      return;
    }
    if (!pending || pending.body !== body) pending = { body, clientId: clientId() };
    const attempt = pending;
    const current = generation;
    sending = true; controls(); status('');
    try {
      const data = await request(`/api/chat/rooms/${encodeURIComponent(session.roomId)}/messages`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${session.sessionToken}` }, body: JSON.stringify(attempt) }, current);
      if (!data || current !== generation) return;
      if (!validMessage(data.message)) throw new Error('Invalid sent message');
      messages.set(data.message.id, data.message);
      render(true);
      if (ui['message-input'].value === attempt.body) ui['message-input'].value = '';
      if (pending === attempt) pending = null;
      status('');
    } catch (error) {
      if (current === generation) failure(error, 'send');
    } finally {
      if (current === generation) { sending = false; controls(); }
    }
  }

  ui['message-form'].addEventListener('submit', event => { event.preventDefault(); return send(); });
  ui['message-input'].addEventListener('input', controls);
  ui['message-input'].addEventListener('compositionstart', () => { composing = true; });
  ui['message-input'].addEventListener('compositionend', () => { composing = false; controls(); });
  ui['message-input'].addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229 && !composing) {
      event.preventDefault();
      return send();
    }
  });
  ui['leave-button'].addEventListener('click', () => returnToJoin('서버에서 나왔습니다.', true));
  document.addEventListener('visibilitychange', () => {
    if (!visible()) stop();
    else { controls(); return poll(); }
  });
  window.addEventListener('pagehide', stop);
  window.addEventListener('pageshow', () => { controls(); return poll(); });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.repeat && window.parent !== window) {
      window.parent.postMessage({ type: 'autowork-chat-close' }, '*');
    }
  });

  controls();
  if (!api) status('채팅 API 주소가 설정되지 않았습니다. 연결 설정을 확인해 주세요.');
  else {
    const saved = storage('getItem');
    if (saved) {
      let value;
      try { value = JSON.parse(saved); } catch (_) { /* Cleared below. */ }
      if (validSession(value)) enter(value);
      else { storage('removeItem'); status('저장된 참여 정보를 읽지 못했습니다. 다시 입장해 주세요.'); }
    }
  }
})();
