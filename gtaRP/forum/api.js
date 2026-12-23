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
 *   GET    {API_BASE}/branches                            -> 200 {branches:[{id,name,createdBy,createdAt}]}
 *   POST   {API_BASE}/branches (Bearer) {name}             -> 201 {branch}
 *   DELETE {API_BASE}/branches/{id} (Bearer, админ)        -> 200 {ok:true}
 *   GET    {API_BASE}/messages?branch=<id>&since=<ISO>     -> 200 {messages, online, branch}
 *   POST   {API_BASE}/messages (Bearer) {text, replyTo, branch} -> 201 Message
 *   POST   {API_BASE}/react (Bearer) {messageId, emoji}    -> 200 {message}
 *   DELETE {API_BASE}/messages/{id} (Bearer)               -> 200 {ok:true}
 *   POST   {API_BASE}/applications (Bearer) {title,text}   -> 201 {application}
 *   GET    {API_BASE}/applications (Bearer, админ)         -> 200 {applications}
 *   POST   {API_BASE}/applications/{id}/decide (Bearer, админ) {decision:'approve'|'reject'} -> 200 {application}
 *   GET    {API_BASE}/admin/users (Bearer, админ)          -> 200 {users}
 *   POST   {API_BASE}/admin/set-role (Bearer, админ) {nick, role} -> 200 {user}
 *   GET    {API_BASE}/users/search?q=<ник>                 -> 200 {users:[{nick,role}]}
 *   GET    {API_BASE}/friends (Bearer)                     -> 200 {friends}
 *   GET    {API_BASE}/friends/requests (Bearer)            -> 200 {incoming, requests, outgoing}
 *   POST   {API_BASE}/friends/request (Bearer) {nick}      -> 201 {request}
 *   POST   {API_BASE}/friends/accept (Bearer) {nick}       -> 200 {friend}
 *   POST   {API_BASE}/friends/reject (Bearer) {nick}       -> 200 {ok:true}
 *   DELETE {API_BASE}/friends/{nick} (Bearer)              -> 200 {ok:true}
 *   GET    {API_BASE}/groups (Bearer)                      -> 200 {groups}
 *   POST   {API_BASE}/groups (Bearer) {name, photo?, members?} -> 201 {group}
 *   DELETE {API_BASE}/groups/{id} (Bearer, владелец/админ) -> 200 {ok:true}
 *   POST   {API_BASE}/groups/{id}/members (Bearer) {nick}  -> 200 {group}
 *   DELETE {API_BASE}/groups/{id}/members/{nick} (Bearer)  -> 200 {group}
 *   POST   {API_BASE}/groups/{id}/photo (Bearer) {photo}   -> 200 {group}
 *   GET    {API_BASE}/groups/{id}/messages (Bearer)        -> 200 {messages}
 *   POST   {API_BASE}/groups/{id}/messages (Bearer) {text} -> 201 {message}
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
  const LOCAL_BRANCHES_KEY = 'forum_local_branches_v1';
  const LOCAL_APPS_KEY = 'forum_local_applications_v1';
  const LOCAL_FRIENDS_KEY = 'forum_local_friends_v1';
  const LOCAL_GROUPS_KEY = 'forum_local_groups_v1';
  const LOCAL_GROUP_MESSAGES_KEY = 'forum_local_group_messages_v1';
  const EDITOR_NICKS = ['mifeks', 'grishanius'];
  const ADMIN_NICKS = ['mifeks', 'grishanius'];
  const ROLES = ['user', 'editor', 'admin'];
  const REACTIONS = ['👍', '❤️', '🔥', '😂'];
  const MAX_MESSAGE = 1000;
  const MAX_PHOTO = 1572864;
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
  function isAdminNick(nick) {
    return ADMIN_NICKS.indexOf(String(nick || '').trim().toLowerCase()) >= 0;
  }
  function roleFor(nick, stored) {
    if (isAdminNick(nick)) return 'admin';
    if (stored === 'admin' || stored === 'editor' || stored === 'user') return stored;
    if (isEditorNick(nick)) return 'editor';
    return 'user';
  }
  function normalizeRole(role, nick) {
    if (isAdminNick(nick)) return 'admin';
    if (role === 'admin' || role === 'editor' || role === 'user') return role;
    if (role === 'editor' || isEditorNick(nick)) return 'editor';
    return 'user';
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
    const role = normalizeRole(raw.role, nick);
    const createdAt = raw.createdAt || new Date().toISOString();
    return {
      id: String(raw.id || makeId('msg')),
      nick,
      role,
      text: String(raw.text || ''),
      createdAt: typeof createdAt === 'number' ? new Date(createdAt).toISOString() : String(createdAt),
      reactions: normalizeReactions(raw.reactions),
      replyTo: normalizeReply(raw.replyTo),
      branch: String(raw.branch || raw.branchId || 'general')
    };
  }
  function normalizeUser(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const nick = String(raw.nick || '').trim();
    if (!nick) return null;
    return {
      nick,
      role: normalizeRole(raw.role, nick),
      email: String(raw.email || '').trim()
    };
  }
  function normalizeBranch(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = String(raw.id || '').trim();
    const name = String(raw.name || '').trim();
    if (!id || !name) return null;
    return { id, name, createdBy: String(raw.createdBy || ''), createdAt: String(raw.createdAt || '') };
  }
  function normalizeApplication(raw) {
    if (!raw || typeof raw !== 'object') return null;
    return {
      id: String(raw.id || ''),
      nick: String(raw.nick || ''),
      title: String(raw.title || ''),
      text: String(raw.text || ''),
      status: String(raw.status || 'pending'),
      createdAt: String(raw.createdAt || ''),
      decidedBy: String(raw.decidedBy || ''),
      decidedAt: String(raw.decidedAt || '')
    };
  }
  function normalizeGroup(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = String(raw.id || '').trim();
    const name = String(raw.name || '').trim();
    if (!id || !name) return null;
    const members = Array.isArray(raw.members) ? raw.members.map(x => String(x || '').trim()).filter(Boolean) : [];
    return {
      id, name,
      owner: String(raw.owner || ''),
      photo: String(raw.photo || ''),
      members,
      createdAt: String(raw.createdAt || '')
    };
  }
  function normalizeGroupMessage(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const nick = String(raw.nick || 'Гость').trim().slice(0, 40);
    return {
      id: String(raw.id || makeId('gm')),
      groupId: String(raw.groupId || raw.group_id || ''),
      nick,
      role: normalizeRole(raw.role, nick),
      text: String(raw.text || ''),
      createdAt: String(raw.createdAt || new Date().toISOString())
    };
  }
  function sortByDate(list, field) {
    const key = field || 'createdAt';
    return list.slice().sort((a, b) => new Date(a[key]).getTime() - new Date(b[key]).getTime());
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
  function apiUrl(path) { return String(API_BASE).replace(/\/+$/, '') + path; }
  function sessionExpiredError() {
    const err = new Error('Сессия истекла — войди заново');
    err.status = 401;
    return err;
  }
  async function errorFromResponse(res, sessionAware) {
    let detail = '';
    try {
      const data = await res.clone().json();
      detail = data && (data.error || data.message) ? String(data.error || data.message) : '';
    } catch (e) {}
    if (res.status === 401 && sessionAware) return sessionExpiredError();
    const err = new Error(detail || ('Ошибка сервера форума (' + res.status + ').'));
    err.status = res.status;
    return err;
  }
  async function fetchApi(method, path, body, options) {
    const opts = options || {};
    const headers = { Accept: 'application/json' };
    const token = opts.token !== undefined ? opts.token : getToken();
    if (opts.auth) {
      if (!token) throw sessionExpiredError();
      headers.Authorization = 'Bearer ' + token;
    }
    const init = { method, headers };
    if (body !== undefined && body !== null) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetch(apiUrl(path), init);
    } catch (e) {
      throw new Error('Не удалось связаться с сервером форума. Попробуй ещё раз.');
    }
    if (!res.ok) throw await errorFromResponse(res, !!opts.auth);
    const text = await res.text();
    if (!text) return null;
    try { return JSON.parse(text); } catch (e) { return null; }
  }

  /* ===== Проверки ===== */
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
  function containsBad(text) {
    return !!(window.__RP_FILTER && window.__RP_FILTER.isBadText(String(text || '').trim()));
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
  function validatePhoto(photo) {
    const value = String(photo || '');
    if (!value) return '';
    if (value.length > MAX_PHOTO) throw new Error('Фото должно быть не больше 1,5 МБ.');
    if (value.indexOf('data:image/') !== 0 || value.indexOf(';base64,') < 0) {
      throw new Error('Фото должно быть корректным изображением (data-URL).');
    }
    return value;
  }

  /* ===== Локальный fallback (API_BASE === '') ===== */
  function seedMessages() {
    const now = Date.now();
    return [
      normalizeMessage({
        id: 'seed-1', nick: 'mifeks', role: 'admin',
        text: 'Привет всем! Это общий чат форума «Свободный Город». Здесь можно общаться, задавать вопросы и делиться идеями.',
        createdAt: new Date(now - 3 * 3600 * 1000).toISOString(), reactions: { '👍': ['grishanius'], '❤️': [], '🔥': [], '😂': [] }, replyTo: null, branch: 'general'
      }),
      normalizeMessage({
        id: 'seed-2', nick: 'grishanius', role: 'admin',
        text: 'Не забывайте про правила форума: уважение, без мата, спама и рекламы. Приятного общения!',
        createdAt: new Date(now - 2 * 3600 * 1000).toISOString(), reactions: emptyReactions(), replyTo: null, branch: 'general'
      }),
      normalizeMessage({
        id: 'seed-3', nick: 'mifeks', role: 'admin',
        text: 'Правила и описание сообщества — в блоке слева. Помочь в разработке можно через заявку на GitHub на главной странице.',
        createdAt: new Date(now - 50 * 60 * 1000).toISOString(), reactions: { '👍': [], '❤️': ['grishanius'], '🔥': [], '😂': [] }, replyTo: null, branch: 'general'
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
      return { messages: list.map(normalizeMessage).filter(Boolean) };
    } catch (e) {
      const data = { messages: seedMessages() };
      writeStored(STORAGE_KEY, JSON.stringify(data));
      return data;
    }
  }
  function writeLocalStore(data) {
    return writeStored(STORAGE_KEY, JSON.stringify({ messages: data.messages }));
  }
  function localOnline(messages) {
    const nicks = new Set(messages.map(m => m.nick.toLowerCase()));
    return 12 + Math.min(8, nicks.size);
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
  function readJsonArray(key) {
    try {
      const parsed = JSON.parse(readStored(key) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) { return []; }
  }
  function writeJsonArray(key, list) { writeStored(key, JSON.stringify(list)); }
  function readLocalUsers() { return readJsonArray(LOCAL_USERS_KEY); }
  function writeLocalUsers(users) { writeJsonArray(LOCAL_USERS_KEY, users); }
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
  function localActor(token) { return parseLocalToken(token || getToken()); }
  function localUserPublic(user) {
    return { nick: user.nick, role: roleFor(user.nick, user.role), email: user.email || '' };
  }
  function localRoleOfActor(user) { return roleFor(user.nick, user.role); }
  function localRequireAdmin(token) {
    const user = localActor(token);
    if (localRoleOfActor(user) !== 'admin') {
      const err = new Error('Только для администраторов.'); err.status = 403; throw err;
    }
    return user;
  }
  async function localRegister(input) {
    const nick = String((input && input.nick) || '').trim();
    const password = String((input && input.password) || '');
    const email = normalizeLocalEmail(input && input.email);
    if (nick.length < 2 || nick.length > 24) { const err = new Error('Ник должен быть от 2 до 24 символов.'); err.status = 400; throw err; }
    if (containsBad(nick)) { const err = new Error('Ник содержит недопустимые слова.'); err.status = 400; throw err; }
    if (password.length < 6 || password.length > 100) { const err = new Error('Пароль должен быть от 6 до 100 символов.'); err.status = 400; throw err; }
    if (email === null) { const err = new Error('Некорректный e-mail.'); err.status = 400; throw err; }
    if (findLocalUser(nick, true)) { const err = new Error('Ник уже занят'); err.status = 409; throw err; }
    const users = readLocalUsers();
    const user = { nick, pass_hash: await localHashPassword(password), email, created_at: new Date().toISOString(), role: roleFor(nick) };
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
  function localMe(token) { return { user: localUserPublic(localActor(token || getToken())) }; }
  async function localChangePassword(oldPassword, newPassword, token) {
    const user = localActor(token || getToken());
    if (!(await localVerifyPassword(String(oldPassword || ''), user.pass_hash))) {
      const err = new Error('Неверный старый пароль.'); err.status = 400; throw err;
    }
    const next = String(newPassword || '');
    if (next.length < 6 || next.length > 100) { const err = new Error('Пароль должен быть от 6 до 100 символов.'); err.status = 400; throw err; }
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
    const data = await fetchApi('POST', '/auth/register', { nick, password, email }, { auth: false });
    const user = normalizeUser(data && data.user);
    if (!data || !data.token || !user) throw new Error('Сервер вернул некорректный ответ.');
    setToken(data.token, user.nick);
    return { token: data.token, user };
  }

  async function login(input) {
    const nick = String((input && input.nick) || '').trim();
    const password = String((input && input.password) || '');
    if (!API_BASE) return localLogin({ nick, password });
    const data = await fetchApi('POST', '/auth/login', { nick, password }, { auth: false });
    const user = normalizeUser(data && data.user);
    if (!data || !data.token || !user) throw new Error('Сервер вернул некорректный ответ.');
    setToken(data.token, user.nick);
    return { token: data.token, user };
  }

  async function me(token) {
    const tokenValue = token || getToken();
    if (!tokenValue) throw sessionExpiredError();
    if (!API_BASE) return localMe(tokenValue);
    const data = await fetchApi('GET', '/auth/me', undefined, { auth: true, token: tokenValue });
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
    const data = await fetchApi('POST', '/auth/change-password', { oldPassword, newPassword },
      { auth: true, token: token || undefined });
    return data && typeof data === 'object' ? data : { ok: true };
  }

  async function recover(input) {
    const nick = typeof input === 'string' ? input : String((input && input.nick) || '');
    if (!API_BASE) return { ok: true };
    const data = await fetchApi('POST', '/auth/recover', { nick: nick.trim() }, { auth: false });
    return data && typeof data === 'object' ? data : { ok: true };
  }

  /* ===== Ветки ===== */
  function readLocalBranches() {
    let list = readJsonArray(LOCAL_BRANCHES_KEY).map(normalizeBranch).filter(Boolean);
    if (!list.some(b => b.id === 'general')) {
      list.unshift({ id: 'general', name: 'Общий чат', createdBy: 'system', createdAt: new Date().toISOString() });
      writeJsonArray(LOCAL_BRANCHES_KEY, list);
    }
    list.sort((a, b) => (a.id === 'general' ? 0 : 1) - (b.id === 'general' ? 0 : 1) ||
      String(a.createdAt).localeCompare(String(b.createdAt)));
    return list;
  }
  async function listBranches() {
    if (API_BASE) {
      const data = await fetchApi('GET', '/branches', undefined, { auth: false });
      const raw = data && Array.isArray(data.branches) ? data.branches : [];
      const list = raw.map(normalizeBranch).filter(Boolean);
      if (!list.some(b => b.id === 'general')) {
        list.unshift({ id: 'general', name: 'Общий чат', createdBy: 'system', createdAt: '' });
      }
      return list;
    }
    return readLocalBranches();
  }
  async function createBranch(input) {
    const name = String((input && input.name) || '').trim();
    if (!name) throw new Error('Название ветки не может быть пустым.');
    if (name.length > 60) throw new Error('Название ветки слишком длинное — максимум 60 символов.');
    if (containsBad(name)) throw new Error('Название содержит недопустимые слова.');
    if (API_BASE) {
      const data = await fetchApi('POST', '/branches', { name }, { auth: true });
      const branch = normalizeBranch(data && data.branch ? data.branch : data);
      if (!branch) throw new Error('Сервер вернул некорректный ответ.');
      return branch;
    }
    const actor = localActor();
    const list = readLocalBranches();
    if (list.some(b => b.name.toLowerCase() === name.toLowerCase())) throw new Error('Ветка с таким названием уже существует.');
    const branch = { id: makeId('b'), name, createdBy: actor.nick, createdAt: new Date().toISOString() };
    list.push(branch);
    writeJsonArray(LOCAL_BRANCHES_KEY, list);
    return branch;
  }
  async function deleteBranch(branchId) {
    const id = String(branchId || '').trim();
    if (!id || id === 'general') throw new Error('Общий чат удалить нельзя.');
    if (API_BASE) {
      await fetchApi('DELETE', '/branches/' + encodeURIComponent(id), undefined, { auth: true });
      return { ok: true };
    }
    const actor = localActor();
    if (localRoleOfActor(actor) !== 'admin') throw new Error('Удалять ветки может только администратор.');
    const list = readLocalBranches();
    if (!list.some(b => b.id === id)) throw new Error('Ветка не найдена.');
    writeJsonArray(LOCAL_BRANCHES_KEY, list.filter(b => b.id !== id));
    const store = readLocalStore();
    store.messages = store.messages.filter(m => m.branch !== id);
    writeLocalStore(store);
    return { ok: true };
  }

  /* ===== Сообщения ===== */
  async function listMessages(options) {
    const opts = options || {};
    const branch = String(opts.branch || 'general');
    const since = opts.since;
    if (API_BASE) {
      let url = '/messages?branch=' + encodeURIComponent(branch);
      if (since) url += '&since=' + encodeURIComponent(since);
      const data = await fetchApi('GET', url, undefined, { auth: false });
      const rawList = Array.isArray(data) ? data : (data && Array.isArray(data.messages) ? data.messages : []);
      const messages = sortByDate(rawList.map(normalizeMessage).filter(Boolean));
      const online = data && Number.isFinite(Number(data.online)) ? Number(data.online) : localOnline(messages);
      return { messages, online, branch };
    }
    const data = readLocalStore();
    const messages = sortByDate(data.messages.filter(m => (m.branch || 'general') === branch));
    return { messages, online: localOnline(messages), branch };
  }

  async function sendMessage(input) {
    const text = validateMessageText(input && input.text);
    const replyTo = normalizeReply(input && input.replyTo);
    const branch = String((input && input.branch) || 'general');
    if (API_BASE) {
      const data = await fetchApi('POST', '/messages', { text, replyTo: replyTo || null, branch }, { auth: true });
      const created = normalizeMessage(data && data.message ? data.message : data);
      if (!created) throw new Error('Сервер вернул пустой ответ.');
      return created;
    }
    const actor = localActor();
    const nick = actor.nick;
    const role = localRoleOfActor(actor);
    const branches = readLocalBranches();
    if (!branches.some(b => b.id === branch)) throw new Error('Ветка не найдена.');
    const data = readLocalStore();
    const msg = normalizeMessage({
      id: makeId('msg'), nick, role, text, branch,
      createdAt: new Date().toISOString(), reactions: emptyReactions(), replyTo
    });
    data.messages.push(msg);
    writeLocalStore(data);
    return msg;
  }

  async function react(input) {
    const messageId = String((input && input.messageId) || '');
    const emoji = String((input && input.emoji) || '');
    if (REACTIONS.indexOf(emoji) < 0) throw new Error('Неизвестная реакция.');
    if (API_BASE) {
      const data = await fetchApi('POST', '/react', { messageId, emoji }, { auth: true });
      return normalizeMessage(data && data.message ? data.message : data);
    }
    const actor = localActor();
    const nick = actor.nick;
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
    if (API_BASE) {
      await fetchApi('DELETE', '/messages/' + encodeURIComponent(messageId), undefined, { auth: true });
      return { ok: true };
    }
    const actor = localActor();
    const nick = actor.nick;
    const data = readLocalStore();
    const idx = data.messages.findIndex(m => m.id === messageId);
    if (idx < 0) throw new Error('Сообщение не найдено.');
    const msg = data.messages[idx];
    const role = localRoleOfActor(actor);
    if (msg.nick.toLowerCase() !== nick.toLowerCase() && role !== 'editor' && role !== 'admin') {
      throw new Error('Можно удалять только свои сообщения.');
    }
    data.messages.splice(idx, 1);
    writeLocalStore(data);
    return { ok: true };
  }

  /* ===== Админ-панель и роли ===== */
  async function adminUsers() {
    if (API_BASE) {
      const data = await fetchApi('GET', '/admin/users', undefined, { auth: true });
      const list = data && Array.isArray(data.users) ? data.users : [];
      return list.map(u => ({ nick: String(u.nick || ''), role: roleFor(u.nick, u.role),
        email: String(u.email || ''), createdAt: String(u.createdAt || '') })).filter(u => u.nick);
    }
    localRequireAdmin();
    return readLocalUsers().map(u => ({ nick: u.nick, role: roleFor(u.nick, u.role),
      email: String(u.email || ''), createdAt: String(u.created_at || '') }))
      .sort((a, b) => a.nick.toLowerCase().localeCompare(b.nick.toLowerCase()));
  }
  async function setRole(input) {
    const nick = String((input && input.nick) || '').trim();
    const role = String((input && input.role) || '').trim().toLowerCase();
    if (!nick) throw new Error('Не указан ник.');
    if (ROLES.indexOf(role) < 0) throw new Error('Недопустимая роль. Доступны: user, editor, admin.');
    if (API_BASE) {
      const data = await fetchApi('POST', '/admin/set-role', { nick, role }, { auth: true });
      const u = data && data.user ? data.user : {};
      return { nick: String(u.nick || nick), role: roleFor(u.nick || nick, u.role) };
    }
    localRequireAdmin();
    const users = readLocalUsers();
    const target = users.find(u => u.nick.toLowerCase() === nick.toLowerCase());
    if (!target) { const err = new Error('Пользователь не найден.'); err.status = 404; throw err; }
    if (isAdminNick(target.nick) && role !== 'admin') throw new Error('Нельзя понизить администратора mifeks или grishanius.');
    target.role = role;
    writeLocalUsers(users);
    return { nick: target.nick, role: roleFor(target.nick, target.role) };
  }

  /* ===== Заявки ===== */
  async function createApplication(input) {
    const title = String((input && input.title) || '').trim();
    const text = String((input && input.text) || '').trim();
    if (!title) throw new Error('Укажи заголовок заявки.');
    if (title.length > 120) throw new Error('Заголовок слишком длинный — максимум 120 символов.');
    if (!text) throw new Error('Опиши суть заявки.');
    if (text.length > MAX_MESSAGE) throw new Error('Текст заявки слишком длинный — максимум ' + MAX_MESSAGE + ' символов.');
    if (containsBad(title) || containsBad(text)) throw new Error('Заявка содержит недопустимые слова.');
    if (API_BASE) {
      const data = await fetchApi('POST', '/applications', { title, text }, { auth: true });
      return normalizeApplication(data && data.application ? data.application : data);
    }
    const actor = localActor();
    const app = { id: makeId('a'), nick: actor.nick, title, text, status: 'pending',
      createdAt: new Date().toISOString(), decidedBy: '', decidedAt: '' };
    const list = readJsonArray(LOCAL_APPS_KEY);
    list.push(app);
    writeJsonArray(LOCAL_APPS_KEY, list);
    return app;
  }
  async function listApplications() {
    if (API_BASE) {
      const data = await fetchApi('GET', '/applications', undefined, { auth: true });
      return (data && Array.isArray(data.applications) ? data.applications : [])
        .map(normalizeApplication).filter(Boolean);
    }
    localRequireAdmin();
    return readJsonArray(LOCAL_APPS_KEY).map(normalizeApplication).filter(Boolean)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }
  async function decideApplication(input) {
    const id = String((input && input.id) || '').trim();
    const decision = String((input && input.decision) || '').trim().toLowerCase();
    const status = decision === 'approve' || decision === 'approved' ? 'approved' :
      (decision === 'reject' || decision === 'rejected' ? 'rejected' : '');
    if (!status) throw new Error('Решение должно быть approve или reject.');
    if (API_BASE) {
      const data = await fetchApi('POST', '/applications/' + encodeURIComponent(id) + '/decide', { decision }, { auth: true });
      return normalizeApplication(data && data.application ? data.application : data);
    }
    const actor = localRequireAdmin();
    const list = readJsonArray(LOCAL_APPS_KEY);
    const found = list.find(a => a.id === id);
    if (!found) { const err = new Error('Заявка не найдена.'); err.status = 404; throw err; }
    found.status = status;
    found.decidedBy = actor.nick;
    found.decidedAt = new Date().toISOString();
    writeJsonArray(LOCAL_APPS_KEY, list);
    return normalizeApplication(found);
  }

  /* ===== Поиск пользователей ===== */
  async function searchUsers(query) {
    const q = String(query || '').trim();
    if (!q) return [];
    if (API_BASE) {
      const data = await fetchApi('GET', '/users/search?q=' + encodeURIComponent(q), undefined, { auth: false });
      return (data && Array.isArray(data.users) ? data.users : [])
        .map(u => ({ nick: String(u.nick || ''), role: roleFor(u.nick, u.role) }))
        .filter(u => u.nick);
    }
    const low = q.toLowerCase();
    return readLocalUsers()
      .filter(u => String(u.nick || '').toLowerCase().indexOf(low) >= 0)
      .map(u => ({ nick: u.nick, role: roleFor(u.nick, u.role) }))
      .sort((a, b) => a.nick.toLowerCase().localeCompare(b.nick.toLowerCase()));
  }

  /* ===== Друзья ===== */
  function localFriendRows() { return readJsonArray(LOCAL_FRIENDS_KEY); }
  function localWriteFriendRows(rows) { writeJsonArray(LOCAL_FRIENDS_KEY, rows); }
  function localPublicFriend(nick) {
    const user = findLocalUser(nick, true);
    return { nick: user ? user.nick : nick, role: roleFor(user ? user.nick : nick, user && user.role) };
  }
  async function listFriends() {
    if (API_BASE) {
      const data = await fetchApi('GET', '/friends', undefined, { auth: true });
      return (data && Array.isArray(data.friends) ? data.friends : [])
        .map(f => ({ nick: String(f.nick || ''), role: roleFor(f.nick, f.role) })).filter(f => f.nick);
    }
    const actor = localActor();
    return localFriendRows()
      .filter(r => r.status === 'accepted' && String(r.nick).toLowerCase() === actor.nick.toLowerCase())
      .map(r => localPublicFriend(r.friend_nick))
      .sort((a, b) => a.nick.toLowerCase().localeCompare(b.nick.toLowerCase()));
  }
  async function listFriendRequests() {
    if (API_BASE) {
      const data = await fetchApi('GET', '/friends/requests', undefined, { auth: true });
      const inc = (data && (data.incoming || data.requests) ? (data.incoming || data.requests) : [])
        .map(f => ({ nick: String(f.nick || ''), role: roleFor(f.nick, f.role), createdAt: String(f.createdAt || '') }));
      const out = (data && Array.isArray(data.outgoing) ? data.outgoing : [])
        .map(f => ({ nick: String(f.nick || ''), role: roleFor(f.nick, f.role), createdAt: String(f.createdAt || '') }));
      return { incoming: inc, outgoing: out };
    }
    const actor = localActor();
    const rows = localFriendRows();
    const inc = rows.filter(r => r.status === 'pending' && String(r.friend_nick).toLowerCase() === actor.nick.toLowerCase())
      .map(r => Object.assign(localPublicFriend(r.nick), { createdAt: r.created_at || '' }));
    const out = rows.filter(r => r.status === 'pending' && String(r.nick).toLowerCase() === actor.nick.toLowerCase())
      .map(r => Object.assign(localPublicFriend(r.friend_nick), { createdAt: r.created_at || '' }));
    return { incoming: inc, outgoing: out };
  }
  async function sendFriendRequest(targetNick) {
    const nick = String(targetNick || '').trim();
    if (!nick) throw new Error('Укажи ник пользователя.');
    if (API_BASE) {
      const data = await fetchApi('POST', '/friends/request', { nick }, { auth: true });
      return data || { ok: true };
    }
    const actor = localActor();
    const target = findLocalUser(nick, true);
    if (!target) { const err = new Error('Пользователь не найден.'); err.status = 404; throw err; }
    if (target.nick.toLowerCase() === actor.nick.toLowerCase()) throw new Error('Нельзя добавить себя в друзья.');
    const rows = localFriendRows();
    const rel = rows.filter(r =>
      (String(r.nick).toLowerCase() === actor.nick.toLowerCase() && String(r.friend_nick).toLowerCase() === target.nick.toLowerCase()) ||
      (String(r.nick).toLowerCase() === target.nick.toLowerCase() && String(r.friend_nick).toLowerCase() === actor.nick.toLowerCase()));
    if (rel.some(r => r.status === 'accepted')) throw new Error('Вы уже друзья.');
    if (rel.some(r => r.status === 'pending' && String(r.nick).toLowerCase() === actor.nick.toLowerCase())) throw new Error('Заявка уже отправлена.');
    if (rel.some(r => r.status === 'pending' && String(r.nick).toLowerCase() === target.nick.toLowerCase())) throw new Error('Вам уже отправили заявку — примите её.');
    rows.push({ nick: actor.nick, friend_nick: target.nick, status: 'pending', created_at: new Date().toISOString() });
    localWriteFriendRows(rows);
    return { ok: true };
  }
  async function acceptFriendRequest(fromNick) {
    const nick = String(fromNick || '').trim();
    if (!nick) throw new Error('Не указан ник.');
    if (API_BASE) {
      const data = await fetchApi('POST', '/friends/accept', { nick }, { auth: true });
      return data || { ok: true };
    }
    const actor = localActor();
    const target = findLocalUser(nick, true);
    if (!target) { const err = new Error('Заявка не найдена.'); err.status = 404; throw err; }
    const rows = localFriendRows();
    const row = rows.find(r => r.status === 'pending' &&
      String(r.nick).toLowerCase() === target.nick.toLowerCase() &&
      String(r.friend_nick).toLowerCase() === actor.nick.toLowerCase());
    if (!row) { const err = new Error('Заявка не найдена.'); err.status = 404; throw err; }
    row.status = 'accepted';
    if (!rows.some(r => String(r.nick).toLowerCase() === actor.nick.toLowerCase() && String(r.friend_nick).toLowerCase() === target.nick.toLowerCase())) {
      rows.push({ nick: actor.nick, friend_nick: target.nick, status: 'accepted', created_at: new Date().toISOString() });
    }
    localWriteFriendRows(rows);
    return { ok: true, friend: localPublicFriend(target.nick) };
  }
  async function rejectFriendRequest(fromNick) {
    const nick = String(fromNick || '').trim();
    if (!nick) throw new Error('Не указан ник.');
    if (API_BASE) {
      const data = await fetchApi('POST', '/friends/reject', { nick }, { auth: true });
      return data || { ok: true };
    }
    const actor = localActor();
    const target = findLocalUser(nick, true);
    const targetNick = target ? target.nick : nick;
    const rows = localFriendRows();
    const idx = rows.findIndex(r => r.status === 'pending' &&
      String(r.nick).toLowerCase() === targetNick.toLowerCase() &&
      String(r.friend_nick).toLowerCase() === actor.nick.toLowerCase());
    if (idx < 0) { const err = new Error('Заявка не найдена.'); err.status = 404; throw err; }
    rows.splice(idx, 1);
    localWriteFriendRows(rows);
    return { ok: true };
  }
  async function removeFriend(targetNick) {
    const nick = String(targetNick || '').trim();
    if (!nick) throw new Error('Не указан ник.');
    if (API_BASE) {
      const data = await fetchApi('DELETE', '/friends/' + encodeURIComponent(nick), undefined, { auth: true });
      return data || { ok: true };
    }
    const actor = localActor();
    const target = findLocalUser(nick, true);
    const canonicalNick = target ? target.nick : nick;
    const rows = localFriendRows();
    const next = rows.filter(r => !(
      (String(r.nick).toLowerCase() === actor.nick.toLowerCase() && String(r.friend_nick).toLowerCase() === canonicalNick.toLowerCase()) ||
      (String(r.nick).toLowerCase() === canonicalNick.toLowerCase() && String(r.friend_nick).toLowerCase() === actor.nick.toLowerCase())));
    if (next.length === rows.length) { const err = new Error('Пользователь не найден в друзьях.'); err.status = 404; throw err; }
    localWriteFriendRows(next);
    return { ok: true };
  }

  /* ===== Беседы ===== */
  function localGroups() { return readJsonArray(LOCAL_GROUPS_KEY).map(normalizeGroup).filter(Boolean); }
  function localWriteGroups(list) { writeJsonArray(LOCAL_GROUPS_KEY, list); }
  function localGroupMessages() { return readJsonArray(LOCAL_GROUP_MESSAGES_KEY).map(normalizeGroupMessage).filter(Boolean); }
  function localGroupHasMember(group, nick) {
    return group.members.some(m => String(m).toLowerCase() === String(nick).toLowerCase());
  }
  async function listGroups() {
    if (API_BASE) {
      const data = await fetchApi('GET', '/groups', undefined, { auth: true });
      return (data && Array.isArray(data.groups) ? data.groups : []).map(normalizeGroup).filter(Boolean);
    }
    const actor = localActor();
    return localGroups().filter(g => localGroupHasMember(g, actor.nick));
  }
  async function createGroup(input) {
    const name = String((input && input.name) || '').trim();
    const photo = validatePhoto(input && input.photo);
    const membersRaw = Array.isArray(input && input.members) ? input.members : [];
    if (!name) throw new Error('Название беседы не может быть пустым.');
    if (name.length > 80) throw new Error('Название беседы слишком длинное — максимум 80 символов.');
    if (containsBad(name)) throw new Error('Название содержит недопустимые слова.');
    if (API_BASE) {
      const data = await fetchApi('POST', '/groups', { name, photo, members: membersRaw }, { auth: true });
      const group = normalizeGroup(data && data.group ? data.group : data);
      if (!group) throw new Error('Сервер вернул некорректный ответ.');
      return group;
    }
    const actor = localActor();
    const members = [];
    const seen = new Set();
    [actor.nick].concat(membersRaw.map(x => String(x || '').trim()).filter(Boolean)).forEach(candidate => {
      const user = findLocalUser(candidate, true);
      if (!user) throw new Error('Участник ' + candidate + ' не найден.');
      if (!seen.has(user.nick.toLowerCase())) { seen.add(user.nick.toLowerCase()); members.push(user.nick); }
    });
    if (members.length > 50) throw new Error('В беседе может быть не больше 50 участников.');
    const group = { id: makeId('g'), name, owner: actor.nick, photo, members, createdAt: new Date().toISOString() };
    const list = localGroups();
    list.push(group);
    localWriteGroups(list);
    return group;
  }
  async function deleteGroup(groupId) {
    const id = String(groupId || '').trim();
    if (API_BASE) {
      const data = await fetchApi('DELETE', '/groups/' + encodeURIComponent(id), undefined, { auth: true });
      return data || { ok: true };
    }
    const actor = localActor();
    const list = localGroups();
    const group = list.find(g => g.id === id);
    if (!group) { const err = new Error('Беседа не найдена.'); err.status = 404; throw err; }
    if (group.owner.toLowerCase() !== actor.nick.toLowerCase() && localRoleOfActor(actor) !== 'admin') {
      const err = new Error('Удалить беседу может только владелец или администратор.'); err.status = 403; throw err;
    }
    localWriteGroups(list.filter(g => g.id !== id));
    writeJsonArray(LOCAL_GROUP_MESSAGES_KEY, localGroupMessages().filter(m => m.groupId !== id));
    return { ok: true };
  }
  async function addGroupMember(groupId, targetNick) {
    const id = String(groupId || '').trim();
    const nick = String(targetNick || '').trim();
    if (!nick) throw new Error('Укажи ник участника.');
    if (API_BASE) {
      const data = await fetchApi('POST', '/groups/' + encodeURIComponent(id) + '/members', { nick }, { auth: true });
      return normalizeGroup(data && data.group ? data.group : data);
    }
    const actor = localActor();
    const list = localGroups();
    const group = list.find(g => g.id === id);
    if (!group) { const err = new Error('Беседа не найдена.'); err.status = 404; throw err; }
    if (!localGroupHasMember(group, actor.nick)) { const err = new Error('Вы не участник этой беседы.'); err.status = 403; throw err; }
    const target = findLocalUser(nick, true);
    if (!target) { const err = new Error('Пользователь не найден.'); err.status = 404; throw err; }
    if (!localGroupHasMember(group, target.nick)) {
      if (group.members.length >= 50) throw new Error('В беседе может быть не больше 50 участников.');
      group.members.push(target.nick);
      localWriteGroups(list);
    }
    return group;
  }
  async function removeGroupMember(groupId, targetNick) {
    const id = String(groupId || '').trim();
    const nick = String(targetNick || '').trim();
    if (API_BASE) {
      const data = await fetchApi('DELETE', '/groups/' + encodeURIComponent(id) + '/members/' + encodeURIComponent(nick), undefined, { auth: true });
      return normalizeGroup(data && data.group ? data.group : data);
    }
    const actor = localActor();
    const list = localGroups();
    const group = list.find(g => g.id === id);
    if (!group) { const err = new Error('Беседа не найдена.'); err.status = 404; throw err; }
    if (!localGroupHasMember(group, actor.nick)) { const err = new Error('Вы не участник этой беседы.'); err.status = 403; throw err; }
    const target = group.members.find(m => m.toLowerCase() === nick.toLowerCase());
    if (!target) { const err = new Error('Участник не найден.'); err.status = 404; throw err; }
    if (target.toLowerCase() === group.owner.toLowerCase()) throw new Error('Владельца беседы удалить нельзя.');
    group.members = group.members.filter(m => m.toLowerCase() !== target.toLowerCase());
    localWriteGroups(list);
    return group;
  }
  async function updateGroupPhoto(groupId, photo) {
    const id = String(groupId || '').trim();
    const value = validatePhoto(photo);
    if (API_BASE) {
      const data = await fetchApi('POST', '/groups/' + encodeURIComponent(id) + '/photo', { photo: value }, { auth: true });
      return normalizeGroup(data && data.group ? data.group : data);
    }
    const actor = localActor();
    const list = localGroups();
    const group = list.find(g => g.id === id);
    if (!group) { const err = new Error('Беседа не найдена.'); err.status = 404; throw err; }
    if (!localGroupHasMember(group, actor.nick)) { const err = new Error('Вы не участник этой беседы.'); err.status = 403; throw err; }
    group.photo = value;
    localWriteGroups(list);
    return group;
  }
  async function listGroupMessages(groupId) {
    const id = String(groupId || '').trim();
    if (API_BASE) {
      const data = await fetchApi('GET', '/groups/' + encodeURIComponent(id) + '/messages', undefined, { auth: true });
      return sortByDate((data && Array.isArray(data.messages) ? data.messages : [])
        .map(normalizeGroupMessage).filter(Boolean));
    }
    const actor = localActor();
    const group = localGroups().find(g => g.id === id);
    if (!group) { const err = new Error('Беседа не найдена.'); err.status = 404; throw err; }
    if (!localGroupHasMember(group, actor.nick)) { const err = new Error('Вы не участник этой беседы.'); err.status = 403; throw err; }
    return sortByDate(localGroupMessages().filter(m => m.groupId === id));
  }
  async function sendGroupMessage(input) {
    const groupId = String((input && input.groupId) || '').trim();
    const text = validateMessageText(input && input.text);
    if (API_BASE) {
      const data = await fetchApi('POST', '/groups/' + encodeURIComponent(groupId) + '/messages', { text }, { auth: true });
      const msg = normalizeGroupMessage(data && data.message ? data.message : data);
      if (!msg) throw new Error('Сервер вернул пустой ответ.');
      return msg;
    }
    const actor = localActor();
    const group = localGroups().find(g => g.id === groupId);
    if (!group) { const err = new Error('Беседа не найдена.'); err.status = 404; throw err; }
    if (!localGroupHasMember(group, actor.nick)) { const err = new Error('Вы не участник этой беседы.'); err.status = 403; throw err; }
    const msg = normalizeGroupMessage({ id: makeId('gm'), groupId, nick: actor.nick,
      role: localRoleOfActor(actor), text, createdAt: new Date().toISOString() });
    const list = localGroupMessages();
    list.push(msg);
    writeJsonArray(LOCAL_GROUP_MESSAGES_KEY, list);
    return msg;
  }

  return {
    API_BASE,
    STORAGE_KEY,
    TOKEN_KEY,
    NICK_KEY,
    EDITOR_NICKS,
    ADMIN_NICKS,
    ROLES,
    REACTIONS,
    MAX_MESSAGE,
    MAX_PHOTO,
    isEditorNick,
    isAdminNick,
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
    listBranches,
    createBranch,
    deleteBranch,
    listMessages,
    sendMessage,
    react,
    deleteMessage,
    adminUsers,
    setRole,
    createApplication,
    listApplications,
    decideApplication,
    searchUsers,
    listFriends,
    listFriendRequests,
    sendFriendRequest,
    acceptFriendRequest,
    rejectFriendRequest,
    removeFriend,
    listGroups,
    createGroup,
    deleteGroup,
    addGroupMember,
    removeGroupMember,
    updateGroupPhoto,
    listGroupMessages,
    sendGroupMessage
  };
})();
window.ForumApi = ForumApi;
