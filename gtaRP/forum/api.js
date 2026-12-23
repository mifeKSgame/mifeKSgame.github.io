/*
 * Единый слой данных форума.
 *
 * API_BASE = '' — локальный режим через localStorage (страница работает без сети).
 * API_BASE = 'https://...' — все данные, аккаунты и действия идут через fetch к API.
 *
 * Контракт облачного API (Yandex Cloud Functions + YDB):
 *   POST   {API_BASE}/auth/register {nick,password,email?} -> 201 {token, user:{nick,role,email}}
 *   POST   {API_BASE}/auth/login {nick,password}           -> 200 {token, user}
 *   GET    {API_BASE}/auth/me (Authorization: Bearer <token>) -> 200 {user}
 *   POST   {API_BASE}/auth/change-password (Bearer) {oldPassword,newPassword} -> 200 {ok:true}
 *   POST   {API_BASE}/auth/recover {nick}                  -> 200 {ok:true}
 *   GET    {API_BASE}/messages?since=<ISO, необязательно>  -> 200 {messages, online}
 *   POST   {API_BASE}/messages (Bearer) {text, replyTo}    -> 201 Message
 *   POST   {API_BASE}/react (Bearer) {messageId, emoji}    -> 200 {message}
 *   DELETE {API_BASE}/messages/{id} (Bearer)               -> 200 {ok:true}
 *
 *   Ник в сообщениях/реакциях/удалении определяется сервером по Bearer-токену.
 *   При 401 на защищённых запросах клиент получает «Сессия истекла — войди заново».
 *   Токен хранится в localStorage под ключом forum_token_v1, ник — forum_nick_v1.
 */
const API_BASE = 'https://d5df6i2mc792jf0nmp1t.c9rejyzt.apigw.yandexcloud.net';
window.FORUM_API_BASE = API_BASE;

const ForumApi = (function () {
  'use strict';
  const STORAGE_KEY = 'forum_messages_v1';
  const TOKEN_KEY = 'forum_token_v1';
  const NICK_KEY = 'forum_nick_v1';
  const LOCAL_USERS_KEY = 'forum_local_users_v1';
  const EDITOR_NICKS = ['mifeks', 'grishanius'];
  const REACTIONS = ['👍', '❤️', '🔥', '😂'];
  const MAX_MESSAGE = 1000;
  const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
  const memoryStore = {};

  function readStored(key) {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw !== null) return raw;
    } catch (e) {}
    return Object.prototype.hasOwnProperty.call(memoryStore, key) ? memoryStore[key] : null;
  }
  function writeStored(key, raw) {
    memoryStore[key] = raw;
    try { window.localStorage.setItem(key, raw); return true; } catch (e) { return false; }
  }
  function removeStored(key) {
    delete memoryStore[key];
    try { window.localStorage.removeItem(key); } catch (e) {}
  }
  function makeId(prefix) {
    return (prefix || 'm') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }
  function emptyReactions() {
    const out = {};
    REACTIONS.forEach(e => { out[e] = []; });
    return out;
  }
  function isEditorNick(nick) {
    return EDITOR_NICKS.indexOf(String(nick || '').trim().toLowerCase()) >= 0;
  }
  function normalizeReactions(raw) {
    const out = {};
    REACTIONS.forEach(e => {
      const list = raw && Array.isArray(raw[e]) ? raw[e] : [];
      out[e] = list.filter(x => typeof x === 'string');
    });
    return out;
  }
  function normalizeReply(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const nick = String(raw.nick || '').trim();
    const text = String(raw.text || '').trim();
    if (!nick && !text) return null;
    return { id: raw.id ? String(raw.id) : '', nick: nick || 'Гость', text: text.slice(0, MAX_MESSAGE) };
  }
  function normalizeMessage(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const nick = String(raw.nick || (raw.author && raw.author.nick) || raw.author || 'Гость').trim().slice(0, 40);
    const role = raw.role === 'editor' || raw.verified === true || isEditorNick(nick) ? 'editor' : 'user';
    const createdAt = raw.createdAt || new Date().toISOString();
    return {
      id: String(raw.id || makeId('msg')),
      nick,
      role,
      text: String(raw.text || ''),
      createdAt: typeof createdAt === 'number' ? new Date(createdAt).toISOString() : String(createdAt),
      reactions: normalizeReactions(raw.reactions),
      replyTo: normalizeReply(raw.replyTo)
    };
  }
  function normalizeUser(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const nick = String(raw.nick || '').trim();
    if (!nick) return null;
    const email = String(raw.email || '').trim();
    return {
      nick,
      role: raw.role === 'editor' || isEditorNick(nick) ? 'editor' : 'user',
      email
    };
  }

  /* ===== Токен и ник в localStorage ===== */
  function getToken() { return readStored(TOKEN_KEY) || ''; }
  function getNick() { return readStored(NICK_KEY) || ''; }
  function setToken(token, nick) {
    if (token) writeStored(TOKEN_KEY, String(token));
    if (nick) writeStored(NICK_KEY, String(nick));
  }
  function clearToken() {
    removeStored(TOKEN_KEY);
    removeStored(NICK_KEY);
  }

  /* ===== Локальный fallback (API_BASE === '') ===== */
  function seedMessages() {
    const now = Date.now();
    return [
      normalizeMessage({
        id: 'seed-1', nick: 'mifeks', role: 'editor',
        text: 'Привет всем! Это общий чат форума «Свободный Город». Здесь можно общаться, задавать вопросы и делиться идеями.',
        createdAt: new Date(now - 3 * 3600 * 1000).toISOString(), reactions: { '👍': ['grishanius'], '❤️': [], '🔥': [], '😂': [] }, replyTo: null
      }),
      normalizeMessage({
        id: 'seed-2', nick: 'grishanius', role: 'editor',
        text: 'Не забывайте про правила форума: уважение, без мата, спама и рекламы. Приятного общения!',
        createdAt: new Date(now - 2 * 3600 * 1000).toISOString(), reactions: emptyReactions(), replyTo: null
      }),
      normalizeMessage({
        id: 'seed-3', nick: 'mifeks', role: 'editor',
        text: 'Правила и описание сообщества — в блоке слева. Помочь в разработке можно через заявку на GitHub на главной странице.',
        createdAt: new Date(now - 50 * 60 * 1000).toISOString(), reactions: { '👍': [], '❤️': ['grishanius'], '🔥': [], '😂': [] }, replyTo: null
      })
    ];
  }
  function readLocalStore() {
    const raw = readStored(STORAGE_KEY);
    if (raw === null) {
      const data = { messages: seedMessages() };
      writeStored(STORAGE_KEY, JSON.stringify(data));
      return data;
    }
    try {
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.messages) ? parsed.messages : []);
      const messages = list.map(normalizeMessage).filter(Boolean);
      return { messages };
    } catch (e) {
      const data = { messages: seedMessages() };
      writeStored(STORAGE_KEY, JSON.stringify(data));
      return data;
    }
  }
  function writeLocalStore(data) {
    return writeStored(STORAGE_KEY, JSON.stringify({ messages: data.messages }));
  }
  function sortMessages(list) {
    return list.slice().sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  }
  function localOnline(messages) {
    const nicks = new Set(messages.map(m => m.nick.toLowerCase()));
    return 12 + Math.min(8, nicks.size);
  }
  function apiUrl(path) {
    return String(API_BASE).replace(/\/+$/, '') + path;
  }
  function sessionExpiredError() {
    const err = new Error('Сессия истекла — войди заново');
    err.status = 401;
    return err;
  }
  async function errorFromResponse(res, sessionAware) {
    let detail = '';
    try {
      const data = await res.json();
      detail = data && (data.error || data.message) ? String(data.error || data.message) : '';
    } catch (e) {}
    if (res.status === 401 && sessionAware) return sessionExpiredError();
    const err = new Error(detail || ('Ошибка сервера форума (' + res.status + ').'));
    err.status = res.status;
    return err;
  }
  function validateMessageText(text) {
    const raw = String(text == null ? '' : text);
    const trimmed = raw.trim();
    if (!trimmed) throw new Error('Сообщение не может быть пустым.');
    if (raw.length > MAX_MESSAGE) throw new Error('Сообщение слишком длинное — максимум ' + MAX_MESSAGE + ' символов.');
    if (window.__RP_FILTER && window.__RP_FILTER.isBadText(trimmed)) {
      throw new Error('Сообщение содержит недопустимые слова');
    }
    return trimmed;
  }
  function badNickError(nick) {
    if (window.__RP_FILTER && window.__RP_FILTER.isBadText(nick)) {
      const err = new Error('Ник содержит недопустимые слова.');
      err.status = 400;
      return err;
    }
    return null;
  }
  function normalizeLocalEmail(raw) {
    const email = String(raw || '').trim().toLowerCase();
    if (!email) return '';
    if (email.length > 120 || email.indexOf(' ') >= 0 || email.indexOf('@') < 0 || email.indexOf('.') < 0) return null;
    const at = email.indexOf('@');
    if (at === 0 || at === email.length - 1) return null;
    const domain = email.slice(at + 1);
    if (domain.charAt(0) === '.' || domain.charAt(domain.length - 1) === '.') return null;
    return email;
  }
  async function localDigest(password, salt) {
    const input = String(salt) + ':' + String(password);
    try {
      if (window.crypto && window.crypto.subtle) {
        const buf = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
        return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
      }
    } catch (e) {}
    let h1 = 0xdeadbeef ^ input.length;
    let h2 = 0x41c6ce57 ^ input.length;
    for (let i = 0; i < input.length; i++) {
      const ch = input.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return 'fnv' + (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
  }
  async function localHashPassword(password) {
    const salt = makeId('salt');
    return salt + '$' + await localDigest(password, salt);
  }
  async function localVerifyPassword(password, stored) {
    const parts = String(stored || '').split('$');
    if (parts.length < 2) return false;
    const actual = await localDigest(password, parts[0]);
    return actual === parts.slice(1).join('$');
  }
  function readLocalUsers() {
    try {
      const parsed = JSON.parse(readStored(LOCAL_USERS_KEY) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) { return []; }
  }
  function writeLocalUsers(users) {
    writeStored(LOCAL_USERS_KEY, JSON.stringify(users));
  }
  function findLocalUser(nick, ci) {
    const target = String(nick || '').trim();
    const users = readLocalUsers();
    if (!target) return null;
    if (ci) {
      const low = target.toLowerCase();
      return users.find(u => String(u.nick || '').toLowerCase() === low) || null;
    }
    return users.find(u => String(u.nick || '') === target) || null;
  }
  function makeLocalToken(nick) {
    const exp = Date.now() + TOKEN_TTL_MS;
    const encoded = encodeURIComponent(String(nick)).replace(/\./g, '%2E');
    return 'local.' + exp + '.' + encoded;
  }
  function parseLocalToken(token) {
    const parts = String(token || '').split('.');
    if (parts.length !== 3 || parts[0] !== 'local') throw sessionExpiredError();
    const exp = Number(parts[1]);
    if (!Number.isFinite(exp) || exp <= Date.now()) throw sessionExpiredError();
    let nick = '';
    try { nick = decodeURIComponent(parts[2]); } catch (e) { throw sessionExpiredError(); }
    const user = findLocalUser(nick, true);
    if (!user) throw sessionExpiredError();
    return user;
  }
  function localUserPublic(user) {
    return { nick: user.nick, role: isEditorNick(user.nick) || user.role === 'editor' ? 'editor' : 'user', email: user.email || '' };
  }
  async function localRegister(input) {
    const nick = String((input && input.nick) || '').trim();
    const password = String((input && input.password) || '');
    const email = normalizeLocalEmail(input && input.email);
    if (nick.length < 2 || nick.length > 24) {
      const err = new Error('Ник должен быть от 2 до 24 символов.'); err.status = 400; throw err;
    }
    const bad = badNickError(nick);
    if (bad) throw bad;
    if (password.length < 6 || password.length > 100) {
      const err = new Error('Пароль должен быть от 6 до 100 символов.'); err.status = 400; throw err;
    }
    if (email === null) {
      const err = new Error('Некорректный e-mail.'); err.status = 400; throw err;
    }
    if (findLocalUser(nick, true)) {
      const err = new Error('Ник уже занят'); err.status = 409; throw err;
    }
    const users = readLocalUsers();
    const user = { nick, pass_hash: await localHashPassword(password), email, created_at: new Date().toISOString() };
    users.push(user);
    writeLocalUsers(users);
    const token = makeLocalToken(nick);
    setToken(token, nick);
    return { token, user: localUserPublic(user) };
  }
  async function localLogin(input) {
    const nick = String((input && input.nick) || '').trim();
    const password = String((input && input.password) || '');
    const user = findLocalUser(nick, true);
    if (!user || !(await localVerifyPassword(password, user.pass_hash))) {
      const err = new Error('Неверный ник или пароль'); err.status = 401; throw err;
    }
    const token = makeLocalToken(user.nick);
    setToken(token, user.nick);
    return { token, user: localUserPublic(user) };
  }
  function localMe(token) {
    const user = parseLocalToken(token || getToken());
    return { user: localUserPublic(user) };
  }
  async function localChangePassword(oldPassword, newPassword, token) {
    const user = parseLocalToken(token || getToken());
    if (!(await localVerifyPassword(String(oldPassword || ''), user.pass_hash))) {
      const err = new Error('Неверный старый пароль.'); err.status = 400; throw err;
    }
    const next = String(newPassword || '');
    if (next.length < 6 || next.length > 100) {
      const err = new Error('Пароль должен быть от 6 до 100 символов.'); err.status = 400; throw err;
    }
    const users = readLocalUsers();
    const found = users.find(u => String(u.nick).toLowerCase() === String(user.nick).toLowerCase());
    if (found) found.pass_hash = await localHashPassword(next);
    writeLocalUsers(users);
    return { ok: true };
  }

  /* ===== Auth API ===== */
  async function register(input) {
    const nick = String((input && input.nick) || '').trim();
    const password = String((input && input.password) || '');
    const email = String((input && input.email) || '').trim();
    if (!API_BASE) return localRegister({ nick, password, email });
    let res;
    try {
      res = await fetch(apiUrl('/auth/register'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ nick, password, email })
      });
    } catch (e) { throw new Error('Не удалось связаться с сервером форума. Попробуй ещё раз.'); }
    if (!res.ok) throw await errorFromResponse(res, false);
    const data = await res.json();
    const user = normalizeUser(data && data.user);
    if (!data || !data.token || !user) throw new Error('Сервер вернул некорректный ответ.');
    setToken(data.token, user.nick);
    return { token: data.token, user };
  }

  async function login(input) {
    const nick = String((input && input.nick) || '').trim();
    const password = String((input && input.password) || '');
    if (!API_BASE) return localLogin({ nick, password });
    let res;
    try {
      res = await fetch(apiUrl('/auth/login'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ nick, password })
      });
    } catch (e) { throw new Error('Не удалось связаться с сервером форума. Попробуй ещё раз.'); }
    if (!res.ok) throw await errorFromResponse(res, false);
    const data = await res.json();
    const user = normalizeUser(data && data.user);
    if (!data || !data.token || !user) throw new Error('Сервер вернул некорректный ответ.');
    setToken(data.token, user.nick);
    return { token: data.token, user };
  }

  async function me(token) {
    const tokenValue = token || getToken();
    if (!tokenValue) throw sessionExpiredError();
    if (!API_BASE) return localMe(tokenValue);
    let res;
    try {
      res = await fetch(apiUrl('/auth/me'), {
        method: 'GET',
        headers: { Accept: 'application/json', Authorization: 'Bearer ' + tokenValue }
      });
    } catch (e) { throw new Error('Не удалось связаться с сервером форума. Попробуй обновить страницу позже.'); }
    if (!res.ok) throw await errorFromResponse(res, true);
    const data = await res.json();
    const user = normalizeUser(data && data.user ? data.user : data);
    if (!user) throw new Error('Сервер вернул некорректный ответ.');
    if (getToken() === tokenValue) writeStored(NICK_KEY, user.nick);
    return { user };
  }

  async function changePassword(input, maybeNewPassword) {
    let oldPassword = '';
    let newPassword = '';
    let token = '';
    if (typeof input === 'string') {
      oldPassword = input;
      newPassword = String(maybeNewPassword || '');
    } else {
      oldPassword = String((input && input.oldPassword) || '');
      newPassword = String((input && input.newPassword) || '');
      token = String((input && input.token) || '');
    }
    if (!API_BASE) return localChangePassword(oldPassword, newPassword, token);
    const tokenValue = token || getToken();
    if (!tokenValue) throw sessionExpiredError();
    let res;
    try {
      res = await fetch(apiUrl('/auth/change-password'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: 'Bearer ' + tokenValue },
        body: JSON.stringify({ oldPassword, newPassword })
      });
    } catch (e) { throw new Error('Не удалось связаться с сервером форума. Попробуй ещё раз.'); }
    if (!res.ok) throw await errorFromResponse(res, true);
    const data = await res.json();
    return data && typeof data === 'object' ? data : { ok: true };
  }

  async function recover(input) {
    const nick = typeof input === 'string' ? input : String((input && input.nick) || '');
    if (!API_BASE) return { ok: true };
    let res;
    try {
      res = await fetch(apiUrl('/auth/recover'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ nick: nick.trim() })
      });
    } catch (e) { throw new Error('Не удалось связаться с сервером форума. Попробуй ещё раз.'); }
    if (!res.ok) throw await errorFromResponse(res, false);
    const data = await res.json();
    return data && typeof data === 'object' ? data : { ok: true };
  }

  /* ===== Сообщения ===== */
  async function listMessages(options) {
    const since = options && options.since;
    if (API_BASE) {
      const url = apiUrl('/messages') + (since ? '?since=' + encodeURIComponent(since) : '');
      let res;
      try { res = await fetch(url, { headers: { Accept: 'application/json' } }); }
      catch (e) { throw new Error('Не удалось связаться с сервером форума. Попробуй обновить страницу позже.'); }
      if (!res.ok) throw await errorFromResponse(res, false);
      const data = await res.json();
      const rawList = Array.isArray(data) ? data : (data && Array.isArray(data.messages) ? data.messages : []);
      const messages = sortMessages(rawList.map(normalizeMessage).filter(Boolean));
      const online = data && Number.isFinite(Number(data.online)) ? Number(data.online) : localOnline(messages);
      return { messages, online };
    }
    const data = readLocalStore();
    const messages = sortMessages(data.messages.map(normalizeMessage).filter(Boolean));
    return { messages, online: localOnline(messages) };
  }

  async function sendMessage(input) {
    const text = validateMessageText(input && input.text);
    const replyTo = normalizeReply(input && input.replyTo);
    const nick = String((input && input.nick) || getNick() || '').trim();
    const role = input && input.role === 'editor' && isEditorNick(nick) ? 'editor' : (isEditorNick(nick) ? 'editor' : 'user');
    if (API_BASE) {
      const token = getToken();
      if (!token) throw sessionExpiredError();
      let res;
      try {
        res = await fetch(apiUrl('/messages'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: 'Bearer ' + token },
          body: JSON.stringify({ text, replyTo: replyTo || null })
        });
      } catch (e) { throw new Error('Не удалось связаться с сервером форума. Попробуй ещё раз.'); }
      if (!res.ok) throw await errorFromResponse(res, true);
      const data = await res.json();
      const created = normalizeMessage(data && data.message ? data.message : data);
      if (!created) throw new Error('Сервер вернул пустой ответ.');
      return created;
    }
    if (!nick) throw new Error('Сначала войди на форум.');
    const data = readLocalStore();
    const msg = normalizeMessage({
      id: makeId('msg'), nick, role, text,
      createdAt: new Date().toISOString(), reactions: emptyReactions(), replyTo
    });
    data.messages.push(msg);
    writeLocalStore(data);
    return msg;
  }

  async function react(input) {
    const messageId = String((input && input.messageId) || '');
    const emoji = String((input && input.emoji) || '');
    const nick = String((input && input.nick) || getNick() || '').trim();
    if (REACTIONS.indexOf(emoji) < 0) throw new Error('Неизвестная реакция.');
    if (API_BASE) {
      const token = getToken();
      if (!token) throw sessionExpiredError();
      let res;
      try {
        res = await fetch(apiUrl('/react'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: 'Bearer ' + token },
          body: JSON.stringify({ messageId, emoji })
        });
      } catch (e) { throw new Error('Не удалось связаться с сервером форума. Попробуй ещё раз.'); }
      if (!res.ok) throw await errorFromResponse(res, true);
      const data = await res.json();
      return normalizeMessage(data && data.message ? data.message : data);
    }
    if (!nick) throw new Error('Сначала войди на форум.');
    const data = readLocalStore();
    const msg = data.messages.find(m => m.id === messageId);
    if (!msg) throw new Error('Сообщение не найдено.');
    const list = Array.isArray(msg.reactions[emoji]) ? msg.reactions[emoji].slice() : [];
    const idx = list.findIndex(n => n.toLowerCase() === nick.toLowerCase());
    if (idx >= 0) list.splice(idx, 1); else list.push(nick);
    msg.reactions[emoji] = list;
    writeLocalStore(data);
    return normalizeMessage(msg);
  }

  async function deleteMessage(input) {
    const messageId = String((input && input.messageId) || '');
    const nick = String((input && input.nick) || getNick() || '').trim();
    if (API_BASE) {
      const token = getToken();
      if (!token) throw sessionExpiredError();
      let res;
      try {
        res = await fetch(apiUrl('/messages/' + encodeURIComponent(messageId)), {
          method: 'DELETE',
          headers: { Accept: 'application/json', Authorization: 'Bearer ' + token }
        });
      } catch (e) { throw new Error('Не удалось связаться с сервером форума. Попробуй ещё раз.'); }
      if (!res.ok) throw await errorFromResponse(res, true);
      return { ok: true };
    }
    if (!nick) throw new Error('Сначала войди на форум.');
    const data = readLocalStore();
    const idx = data.messages.findIndex(m => m.id === messageId);
    if (idx < 0) throw new Error('Сообщение не найдено.');
    const msg = data.messages[idx];
    if (msg.nick.toLowerCase() !== nick.toLowerCase() && !isEditorNick(nick)) {
      throw new Error('Можно удалять только свои сообщения.');
    }
    data.messages.splice(idx, 1);
    writeLocalStore(data);
    return { ok: true };
  }

  return {
    API_BASE,
    STORAGE_KEY,
    TOKEN_KEY,
    NICK_KEY,
    EDITOR_NICKS,
    REACTIONS,
    MAX_MESSAGE,
    isEditorNick,
    getToken,
    getNick,
    setToken,
    clearToken,
    clearSession: clearToken,
    register,
    login,
    me,
    changePassword,
    recover,
    listMessages,
    sendMessage,
    react,
    deleteMessage
  };
})();
window.ForumApi = ForumApi;
