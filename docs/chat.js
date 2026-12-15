(() => {
  'use strict';
  const byId = id => document.getElementById(id);
  const ui = Object.fromEntries(['join-view', 'join-form', 'server-name', 'member-name', 'join-button', 'chat-view', 'room-title', 'member-label', 'leave-button', 'messages', 'empty-state', 'message-form', 'message-input', 'send-button', 'counter', 'status', 'storage-status',
    'photo-preview', 'photo-button', 'photo-clear', 'photo-input', 'room-edit', 'my-face', 'join-cancel',
    'image-button', 'image-input', 'image-viewer', 'image-view'].map(id => [id, byId(id)]));   // 2026-12-15 송찬영 [AI] 사진 보내기   // 2026-12-15 송찬영 [AI] 프로필 사진
  // 2026-12-15 송찬영 [AI] 옛 메신저 창틀·오른쪽 프로필. 참여자는 실제 읽은 대화 기준.
  for (const id of ['buddy-title', 'buddy-close', 'buddy-room', 'buddy-photo', 'buddy-profile', 'partner-face', 'partner-name', 'self-face', 'self-name', 'buddy-people', 'buddy-last']) ui[id] = byId(id);
  let selectedPerson = null;
  // 2026-12-15 10:30 송찬영 [AI] 프로필 사진 - 64px JPEG 로 줄여 이 브라우저에 기억하고 입장할 때마다 서버에 올림
  const AVATAR_KEY = 'autowork-chat-avatar-v1';
  const AVATAR = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
  const avatars = new Map();
  let myAvatar = '';
  try { myAvatar = localStorage.getItem(AVATAR_KEY) || ''; } catch (_) { /* 저장소 막힘 - 사진 기억 못 함 */ }
  if (!AVATAR.test(myAvatar)) myAvatar = '';
  const SESSION_KEY = 'autowork-chat-session-v1';
  // 2026-12-15 11:30 송찬영 [AI] 서버별 「나」를 기억 - 같은 서버면 새로 입장하지 않고 닉네임만 바꿈(한 브라우저 = 한 서버에 한 사람)
  const SESSIONS_KEY = 'autowork-chat-sessions-v1';
  const IMAGE = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;
  const images = new Map();      // 메시지 id → 사진 data URL
  const loadingImages = new Set();
  function knownSessions() {
    try { const all = JSON.parse(localStorage.getItem(SESSIONS_KEY) || '{}'); return all && typeof all === 'object' ? all : {}; }
    catch (_) { return {}; }
  }
  function remember(value, drop) {
    const all = knownSessions();
    if (drop) delete all[value.serverName]; else all[value.serverName] = value;
    try { localStorage.setItem(SESSIONS_KEY, JSON.stringify(all)); } catch (_) { /* 기억 못 해도 이번 입장은 됨 */ }
  }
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
    ui['image-button'].disabled = ui['send-button'].disabled;   // 2026-12-15 송찬영 [AI]
    // (원본, 2026-12-15 송찬영 [AI]) ui['send-button'].textContent = sending ? '전송 중…' : '전송';
    ui['send-button'].textContent = sending ? '전송 중…' : '보내기';
    ui['buddy-photo'].disabled = ui['send-button'].disabled;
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
      // (원본, 2026-12-15 송찬영 [AI]) const row = document.createElement('li');
      // (원본, 2026-12-15 송찬영 [AI]) row.className = `message${item.memberId === session.memberId ? ' mine' : ''}`;
      // 2026-12-15 10:30 송찬영 [AI] 줄(li.row) = 남이면 프로필 사진 + 말풍선(div.message)
      const mineRow = item.memberId === session.memberId;
      const line = document.createElement('li');
      line.className = `row${mineRow ? ' mine' : ''}`;
      // (원본, 2026-12-15 송찬영 [AI]) if (!mineRow) line.appendChild(avatarEl(avatars.get(item.memberId), item.name));
      // (원본, 2026-12-15 송찬영 [AI]) 내 메시지는 말풍선 뒤(오른쪽)에 내 사진
      // 2026-12-15 10:57 송찬영 [AI] 사진은 늘 말풍선 왼쪽(내 메시지도)
      line.appendChild(avatarEl(mineRow ? (myAvatar || avatars.get(item.memberId)) : avatars.get(item.memberId), item.name));
      const row = document.createElement('div');
      row.className = `message${mineRow ? ' mine' : ''}`;
      line.appendChild(row);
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
      // (원본, 2026-12-15 송찬영 [AI]) row.append(meta, body);
      row.append(meta);
      if (item.body) row.appendChild(body);
      if (item.hasImage) row.appendChild(imageEl(item.id));   // 2026-12-15 11:30 송찬영 [AI] 사진 메시지
      // (원본, 2026-12-15 송찬영 [AI]) return row;
      return line;
    });
    list.replaceChildren(...rows);
    if (items.length) toApp({ type: 'autowork-chat-seen', lastId: items[items.length - 1].id });   // 2026-12-15 송찬영 [AI]
    ui['empty-state'].hidden = items.length > 0;
    if (atBottom) list.scrollTop = list.scrollHeight;
    renderProfiles();
  }

  function renderProfiles() {
    if (!session) return;
    const people = new Map([[session.memberId, session.memberName]]);
    let latest = null;
    for (const item of messages.values()) { people.set(item.memberId, item.name); latest = item; }
    if (!selectedPerson || !people.has(selectedPerson)) selectedPerson = [...people.keys()].find(id => id !== session.memberId) || null;
    const partner = selectedPerson ? people.get(selectedPerson) : '대화 상대';
    const partnerPhoto = selectedPerson === session.memberId ? myAvatar || avatars.get(selectedPerson) : avatars.get(selectedPerson);
    ui['partner-face'].replaceChildren(avatarEl(partnerPhoto, partner));
    ui['partner-name'].textContent = partner;
    ui['self-face'].replaceChildren(avatarEl(myAvatar || avatars.get(session.memberId), session.memberName));
    ui['self-name'].textContent = session.memberName;
    const rows = [];
    for (const [id, name] of people) {
      const row = document.createElement('div'); row.className = 'buddy-person';
      row.appendChild(avatarEl(id === session.memberId ? myAvatar || avatars.get(id) : avatars.get(id), name));
      const button = document.createElement('button'); button.type = 'button';
      button.textContent = name + (id === session.memberId ? ' (나)' : '');
      button.setAttribute('aria-pressed', String(id === selectedPerson));
      button.title = name;
      button.addEventListener('click', () => { selectedPerson = id; renderProfiles(); });
      row.appendChild(button); rows.push(row);
    }
    ui['buddy-people'].replaceChildren(...rows);
    ui['buddy-title'].textContent = `${session.serverName} - 대화 중`;
    ui['buddy-last'].textContent = latest ? `최근 대화 시각 : ${new Date(latest.createdAt).toLocaleTimeString('ko-KR')}` : '대화를 기다리고 있어요.';
  }

  function validMessage(item) {
    return item && Number.isSafeInteger(item.id) && item.id > 0 &&
      typeof item.memberId === 'string' && typeof item.name === 'string' && typeof item.body === 'string' &&
      typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) && Math.abs(item.createdAt) <= 8640000000000000 &&
      (item.hasImage === undefined || typeof item.hasImage === 'boolean');   // 2026-12-15 송찬영 [AI] 사진 메시지
  }

  // (원본, 2026-12-15 송찬영 [AI]) function returnToJoin(text, clearDraft) {
  function returnToJoin(text, clearDraft, expired) {
    if (expired && session) remember(session, true);   // 2026-12-15 송찬영 [AI] 만료된 나는 잊음(나가기는 기억 - 다시 들어오면 같은 사람)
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
      returnToJoin('참여 정보가 만료되었거나 더 이상 유효하지 않습니다. 다시 입장해 주세요.', false, true);
      return;
    }
    if (error.status === 429) status('요청이 많습니다. 잠시 후 다시 시도해 주세요. 입력 내용은 유지됩니다.');
    else if (error.status === 409) status('이 전송 요청과 기존 내용이 다릅니다. 내용을 확인하고 수정한 뒤 다시 전송해 주세요.');
    else status(action === 'send' ? '메시지 전송에 실패했습니다. 입력 내용을 유지했습니다. 다시 전송해 주세요.' : action === 'join' ? '입장에 실패했습니다. 연결을 확인하고 다시 시도해 주세요.' : '메시지를 조회하지 못했습니다. 연결을 확인하며 다시 조회합니다.');
  }

  function schedule(current) {
    if (current !== generation || !session || !visible()) return;
    if (timer !== null) clearTimeout(timer);
    // (원본, 2026-12-15 송찬영 [AI]) timer = setTimeout(() => { timer = null; return poll(); }, 3000);
    timer = setTimeout(() => { timer = null; return poll(); }, 1500);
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
        let newFace = false;   // 2026-12-15 송찬영 [AI] 프로필 사진(서버가 준 것도 이미지 data URL 만)
        if (data.avatars && typeof data.avatars === 'object') {
          for (const [id, url] of Object.entries(data.avatars)) if (AVATAR.test(url) && avatars.get(id) !== url) { avatars.set(id, url); newFace = true; }
        }
        if (newFace && !ordered.length) render();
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
    selectedPerson = null;
    remember(value);   // 2026-12-15 11:30 송찬영 [AI] 서버별 나
    // (원본, 2026-12-15 송찬영 [AI]) toApp({ type: 'autowork-chat-session', session: { roomId: value.roomId, memberId: value.memberId, token: value.sessionToken } });
    toApp({ type: 'autowork-chat-session', session: { roomId: value.roomId, memberId: value.memberId, memberName: value.memberName, token: value.sessionToken } });   // 2026-12-15 송찬영 [AI] 닉네임도 - 내 것은 알림 안 함
    cursor = null;
    pending = null;
    messages.clear();
    ui.messages.replaceChildren();
    ui['empty-state'].hidden = false;
    ui['server-name'].value = session.serverName;
    ui['member-name'].value = session.memberName;
    ui['room-title'].textContent = session.serverName;
    // (원본, 2026-12-15 송찬영 [AI]) ui['member-label'].textContent = `${session.memberName} · 최근 대화 100개`;
    ui['member-label'].textContent = session.memberName;   // 2026-12-15 10:37 송찬영 [AI] 「최근 대화 100개」 뺌
    ui['join-view'].hidden = true;
    ui['join-cancel'].hidden = true;   // 2026-12-15 송찬영 [AI]
    ui['chat-view'].hidden = false;
    ui['my-face'].replaceChildren(avatarEl(myAvatar, session.memberName));   // 2026-12-15 송찬영 [AI] 위쪽 내 프로필
    renderProfiles();
    controls();
    if (visible()) ui['message-input'].focus();
    if (myAvatar) uploadAvatar();   // 2026-12-15 송찬영 [AI] 다시 입장해도 사진 유지
    return poll();
  }

  // 2026-12-15 10:30 송찬영 [AI] 프로필 사진 ---------------------------------------
  function avatarEl(url, name) {
    const face = document.createElement('span');
    face.className = 'avatar';
    // (원본, 2026-12-15 송찬영 [AI]) face.setAttribute('aria-hidden', 'true');
    if (url && AVATAR.test(url)) {
      face.setAttribute('role', 'button');
      face.setAttribute('tabindex', '0');
      face.setAttribute('aria-label', `${name || ''} 프로필 사진 크게 보기`);
      face.style.cursor = 'zoom-in';
      face.addEventListener('click', event => {
        event.stopPropagation();
        ui['image-view'].src = url;
        ui['image-view'].alt = `${name || ''} 프로필 사진`;
        ui['image-viewer'].hidden = false;
      });
      face.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); face.click(); }
      });
    } else face.setAttribute('aria-hidden', 'true');
    if (url && AVATAR.test(url)) face.style.backgroundImage = `url("${url}")`;   // img 대신 배경 - 정규식으로 이미지 data URL 만
    else face.textContent = Array.from(name || '?')[0];
    if (url) face.style.backgroundSize = 'cover';
    return face;
  }

  function showPreview() {
    const face = avatarEl(myAvatar, ui['member-name'].value || '바보');
    ui['photo-preview'].replaceChildren();
    ui['photo-preview'].style.backgroundImage = face.style.backgroundImage || '';
    ui['photo-preview'].style.backgroundSize = 'cover';
    ui['photo-preview'].textContent = myAvatar ? '' : face.textContent;
  }

  async function uploadAvatar() {
    if (!session) return;
    const current = generation;
    try {
      await request(`/api/chat/rooms/${encodeURIComponent(session.roomId)}/avatar`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${session.sessionToken}` }, body: JSON.stringify({ avatar: myAvatar }) }, current);
      if (current === generation) { if (myAvatar) avatars.set(session.memberId, myAvatar); else avatars.delete(session.memberId); }
    } catch (error) {
      if (current === generation) status('프로필 사진을 올리지 못했습니다. 다시 골라 주세요.');
    }
  }

  function setAvatar(url) {
    myAvatar = url;
    try { if (url) localStorage.setItem(AVATAR_KEY, url); else localStorage.removeItem(AVATAR_KEY); } catch (_) { /* 기억 못 해도 이번 입장에는 씀 */ }
    showPreview();
    if (session) { ui['my-face'].replaceChildren(avatarEl(myAvatar, session.memberName)); render(); }   // 2026-12-15 10:52 송찬영 [AI] 고르자마자 위쪽·내 메시지 사진 바뀜
    return uploadAvatar();
  }

  // (원본, 2026-12-15 송찬영 [AI]) function shrink(file) - 가운데 정사각형 64px 만
  // 2026-12-15 11:30 송찬영 [AI] 프로필(square 64px)·사진 메시지(긴 변 800px) 같이 씀. 흰 바탕 JPEG
  function resize(file, max, square, quality) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const src = URL.createObjectURL(file);
      img.onload = () => {
        const w = img.naturalWidth, h = img.naturalHeight, side = Math.min(w, h);
        const scale = Math.min(1, max / Math.max(w, h));
        const cw = square ? max : Math.max(1, Math.round(w * scale)), ch = square ? max : Math.max(1, Math.round(h * scale));
        const canvas = document.createElement('canvas');
        canvas.width = cw; canvas.height = ch;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cw, ch);   // 투명 PNG 가 JPEG 에서 검게 되지 않게
        if (square) ctx.drawImage(img, (w - side) / 2, (h - side) / 2, side, side, 0, 0, cw, ch);
        else ctx.drawImage(img, 0, 0, cw, ch);
        URL.revokeObjectURL(src);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = () => { URL.revokeObjectURL(src); reject(new Error('image')); };
      img.src = src;
    });
  }

  ui['photo-button'].addEventListener('click', () => ui['photo-input'].click());
  // (원본, 2026-12-15 송찬영 [AI]) ui['room-photo'].addEventListener('click', () => ui['photo-input'].click());
  // 2026-12-15 10:35 송찬영 [AI] 위쪽 서버 이름·프로필을 누르면 바꾸는 화면(대화는 잠시 멈춤, 취소하면 그대로 돌아감)
  ui['room-edit'].addEventListener('click', () => {
    if (!session) return;
    stop();
    ui['chat-view'].hidden = true;
    ui['join-view'].hidden = false;
    ui['join-cancel'].hidden = false;
    showPreview();
    if (visible()) ui['server-name'].focus();
  });
  ui['join-cancel'].addEventListener('click', () => { if (session) enter(session); });
  ui['buddy-room'].addEventListener('click', () => ui['room-edit'].click());
  ui['buddy-profile'].addEventListener('click', () => ui['room-edit'].click());
  ui['buddy-photo'].addEventListener('click', () => ui['image-input'].click());
  ui['buddy-close'].addEventListener('click', () => {
    if (window.parent !== window) window.parent.postMessage({ type: 'autowork-chat-close' }, '*');
    else ui['leave-button'].click();
  });
  ui['photo-clear'].addEventListener('click', () => setAvatar(''));
  ui['photo-input'].addEventListener('change', async () => {
    const file = ui['photo-input'].files && ui['photo-input'].files[0];
    ui['photo-input'].value = '';
    if (!file) return;
    try {
      const url = await resize(file, 64, true, 0.8);   // (원본, 2026-12-15 송찬영 [AI]) await shrink(file)
      if (!AVATAR.test(url) || url.length > 12000) throw new Error('size');
      await setAvatar(url);
      status('');
    } catch (_) { status('이 사진은 쓸 수 없습니다. 다른 사진을 골라 주세요.'); }
  });
  ui['member-name'].addEventListener('input', showPreview);
  showPreview();

  ui['join-form'].addEventListener('submit', async event => {
    event.preventDefault();
    if (!api || joining || !visible()) return;
    const serverName = normalize(ui['server-name'].value);
    const name = normalize(ui['member-name'].value);
    if (!serverName || length(serverName) > 60 || !name || length(name) > 30) {
      status('서버 이름은 1~60자, 닉네임은 1~30자로 입력해 주세요.');
      return;
    }
    // 2026-12-15 10:35 송찬영 [AI] 바꾸는 화면에서 서버·닉네임이 그대로면(사진만 바꿈) 새로 입장 안 하고 돌아감
    if (session && !ui['join-cancel'].hidden && serverName === session.serverName && name === session.memberName) return enter(session);
    stop();
    const current = generation;
    joining = true;
    controls(); status('입장 중입니다…');
    // 2026-12-15 11:30 송찬영 [AI] 이 서버에 들어간 적 있으면 그 「나」 그대로 - 닉네임이 다르면 이름만 바꿈
    const mine = knownSessions()[serverName];
    if (validSession(mine) && mine.serverName === serverName) {
      try {
        if (mine.memberName !== name) {
          const renamed = await request(`/api/chat/rooms/${encodeURIComponent(mine.roomId)}/profile`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${mine.sessionToken}` }, body: JSON.stringify({ name }) }, current);
          if (!renamed || current !== generation) return;
          mine.memberName = typeof renamed.memberName === 'string' ? renamed.memberName : name;
          if (typeof renamed.memberId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(renamed.memberId)) mine.memberId = renamed.memberId;   // 2026-12-15 송찬영 [AI] 같은 닉네임 있던 사람과 합쳐짐
        }
        joining = false;
        storage('setItem', JSON.stringify(mine));
        status('');
        return await enter(mine);
      } catch (error) {
        if (current !== generation) return;
        if (![401, 403, 404].includes(error.status)) { joining = false; controls(); failure(error, 'join'); return; }
        remember(mine, true);   // 만료 - 아래에서 새로 입장
      }
    }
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

  // 2026-12-15 11:30 송찬영 [AI] 사진 메시지 ------------------------------------------
  function imageEl(id) {
    const url = images.get(id);
    if (!url) {
      loadImage(id);
      const wait = document.createElement('p'); wait.className = 'image-wait'; wait.textContent = '사진 불러오는 중…';
      return wait;
    }
    const img = document.createElement('img');
    img.className = 'chat-image'; img.alt = '보낸 사진'; img.src = url;
    img.addEventListener('click', () => { ui['image-view'].src = url; ui['image-viewer'].hidden = false; });
    return img;
  }

  async function loadImage(id) {
    if (!session || loadingImages.has(id)) return;
    loadingImages.add(id);
    const current = generation;
    try {
      const data = await request(`/api/chat/rooms/${encodeURIComponent(session.roomId)}/images/${id}`, { headers: { authorization: `Bearer ${session.sessionToken}` } }, current);
      if (data && current === generation && typeof data.image === 'string' && IMAGE.test(data.image)) { images.set(id, data.image); render(); }
    } catch (_) { /* 다음 그릴 때 다시 받음 */ }
    finally { loadingImages.delete(id); }
  }

  /* (원본, 2026-12-15 송찬영 [AI]) 사진 축소 전에 잠그지 않아 Enter와 겹침. 아래 send로 통합.
  async function sendImage(file) {
    if (!session || sending) return;
    let url;
    try { url = await resize(file, 800, false, 0.8); } catch (_) { status('이 사진은 보낼 수 없습니다. 다른 사진을 골라 주세요.'); return; }
    if (!IMAGE.test(url) || url.length > 300000) { status('사진이 너무 큽니다. 다른 사진을 골라 주세요.'); return; }
    const current = generation;
    sending = true; controls(); status('사진 보내는 중…');
    try {
      const data = await request(`/api/chat/rooms/${encodeURIComponent(session.roomId)}/messages`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${session.sessionToken}` }, body: JSON.stringify({ body: '', clientId: clientId(), image: url }) }, current);
      if (!data || current !== generation) return;
      if (!validMessage(data.message)) throw new Error('Invalid sent message');
      images.set(data.message.id, url);
      messages.set(data.message.id, data.message);
      render(true);
      status('');
    } catch (error) {
      if (current === generation) failure(error, 'send');
    } finally {
      if (current === generation) { sending = false; controls(); }
    }
  }

  */

  ui['image-button'].addEventListener('click', () => ui['image-input'].click());
  ui['image-input'].addEventListener('change', () => {
    const file = ui['image-input'].files && ui['image-input'].files[0];
    ui['image-input'].value = '';
    // (원본, 2026-12-15 송찬영 [AI]) if (file) return sendImage(file);
    if (file) return send(file);
  });
  // 2026-12-15 송찬영 [AI] 사진 붙여넣기(Ctrl+V) - 클립보드에 사진이 있을 때만, 글자 붙여넣기는 그대로
  document.addEventListener('paste', event => {
    if (!session || ui['chat-view'].hidden) return;
    const item = Array.from((event.clipboardData && event.clipboardData.items) || []).find(x => x.kind === 'file' && /^image\//.test(x.type));
    const file = item && item.getAsFile();
    if (!file) return;
    event.preventDefault();
    // (원본, 2026-12-15 송찬영 [AI]) if (!ui['image-button'].disabled) sendImage(file);
    setPasted(file);   // 바로 안 보냄 - Enter·전송 때
    ui['message-input'].focus();
  });
  ui['image-viewer'].addEventListener('click', () => { ui['image-viewer'].hidden = true; ui['image-view'].src = ''; });

  // 2026-12-15 송찬영 [AI] 붙여넣은 사진은 입력칸 위에 두고 Enter·전송 때 보냄
  let pastedImage = null;
  const pasteBox = document.getElementById('paste-preview'), pasteImg = document.getElementById('paste-image');
  function setPasted(file) {
    pastedImage = file;
    if (pasteImg.src) URL.revokeObjectURL(pasteImg.src);
    pasteImg.src = file ? URL.createObjectURL(file) : '';
    if (!file) pasteImg.removeAttribute('src');
    pasteBox.hidden = !file;
  }
  document.getElementById('paste-clear').addEventListener('click', () => { setPasted(null); ui['message-input'].focus(); });

  /* (원본, 2026-12-15 송찬영 [AI]) 사진과 글자 사이 잠금이 풀리는 전송 경로
  async function send() {
    if (!session || sending || !visible() || composing) return;
    if (pastedImage) {   // 2026-12-15 송찬영 [AI] 사진 먼저, 글자 있으면 이어서
      const file = pastedImage;
      setPasted(null);
      await sendImage(file);
      if (!ui['message-input'].value.trim()) return;
    }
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

  */

  // 2026-12-15 송찬영 [AI] 축소 시작부터 응답까지 잠금. 사진·글자를 한 요청으로 보내고 실패 시 같은 clientId 재사용.
  async function send(selectedFile) {
    if (!session || sending || !visible() || composing) return;
    const body = ui['message-input'].value;
    const file = selectedFile || pastedImage;
    if ((!body.trim() && !file) || length(body) > 1000) {
      status('메시지는 공백을 제외한 내용을 포함해 1,000자 이내로 입력해 주세요.');
      return;
    }
    const current = generation;
    sending = true; controls(); status(file ? '사진 보내는 중…' : '');
    try {
      let image;
      if (file) {
        try { image = await resize(file, 800, false, 0.8); }
        catch (_) { if (current === generation) status('이 사진은 보낼 수 없습니다. 다른 사진을 골라 주세요.'); return; }
        if (current !== generation) return;
        if (!IMAGE.test(image) || image.length > 300000) { status('사진이 너무 큽니다. 다른 사진을 골라 주세요.'); return; }
      }
      if (!pending || pending.body !== body || pending.image !== image) pending = { body, clientId: clientId(), ...(image ? { image } : {}) };
      const attempt = pending;
      const data = await request(`/api/chat/rooms/${encodeURIComponent(session.roomId)}/messages`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${session.sessionToken}` }, body: JSON.stringify(attempt) }, current);
      if (!data || current !== generation) return;
      if (!validMessage(data.message)) throw new Error('Invalid sent message');
      if (image) images.set(data.message.id, image);
      messages.set(data.message.id, data.message);
      if (ui['message-input'].value === body) ui['message-input'].value = '';
      if (pastedImage === file) setPasted(null);
      if (pending === attempt) pending = null;
      render(true);
      status('');
    } catch (error) {
      if (current === generation) {
        if (selectedFile && !pastedImage) setPasted(selectedFile);
        failure(error, 'send');
      }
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
      if (event.repeat) return;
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
    // 2026-12-15 10:35 송찬영 [AI] 처음이면 기본값(로비·바보)으로 바로 입장
    else if (normalize(ui['server-name'].value) && normalize(ui['member-name'].value)) ui['join-form'].requestSubmit();
  }
})();
