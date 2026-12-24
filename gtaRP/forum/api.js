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
  const TECHADMIN_NICK = 'mifeks';
  const EDITOR_NICKS = [];
  const ADMIN_NICKS = ['mifeks'];
  const ROLES = ['techadmin', 'admin', 'editor', 'moderator', 'writer', 'user'];
  const ROLES_ASSIGNABLE = ['admin', 'editor', 'moderator', 'writer', 'user'];
  const REACTIONS = ['👍', '❤️', '🔥', '😂'];
  const MAX_MESSAGE = 1000;
  const MAX_PHOTO = 1572864;
  const MAX_GROUP_PHOTO_IN = 300 * 1024;
  const MAX_GROUP_PHOTO_STORE = 200 * 1024;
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
  function isTechAdminNick(nick) {
    return String(nick || '').trim().toLowerCase() === TECHADMIN_NICK;
  }
  function roleFor(nick, stored) {
    if (isTechAdminNick(nick)) return 'techadmin';
    if (ROLES_ASSIGNABLE.indexOf(stored) >= 0) return stored;
    return 'user';
  }
  function normalizeRole(role, nick) {
    if (isTechAdminNick(nick)) return 'techadmin';
    if (ROLES_ASSIGNABLE.indexOf(role) >= 0) return role;
    return 'user';
  }
  function canCreateBranchRole(role) {
    return ['techadmin', 'admin', 'editor', 'writer'].indexOf(role) >= 0;
  }
  function canDeleteBranchRole(role) {
    return ['techadmin', 'admin', 'editor'].indexOf(role) >= 0;
  }
  function canModerateRole(role) {
    return ['techadmin', 'admin', 'editor', 'moderator'].indexOf(role) >= 0;
  }
  function canViewUsersRole(role) {
    return ['techadmin', 'admin'].indexOf(role) >= 0;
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
    return {
      id, name,
      description: String(raw.description || ''),
      createdBy: String(raw.createdBy || raw.created_by || ''),
      createdAt: String(raw.createdAt || raw.created_at || '')
    };
  }
  function normalizeApplication(raw) {
    if (!raw || typeof raw !== 'object') return null;
    let status = String(raw.status || 'new');
    if (status === 'pending') status = 'new';
    if (status === 'approved') status = 'accepted';
    return {
      id: String(raw.id || ''),
      nick: String(raw.nick || raw.author || ''),
      author: String(raw.author || raw.nick || ''),
      contactType: String(raw.contactType || raw.contact_type || ''),
      contact: String(raw.contact || ''),
      robloxNick: String(raw.robloxNick || raw.roblox_nick || ''),
      name: String(raw.name || ''),
      age: raw.age === 0 ? 0 : (raw.age || ''),
      why: String(raw.why || ''),
      about: String(raw.about || ''),
      status,
      createdAt: String(raw.createdAt || raw.created_at || ''),
      decidedBy: String(raw.decidedBy || raw.decided_by || '')
    };
  }
  function normalizeGroup(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = String(raw.id || '').trim();
    const name = String(raw.name || '').trim();
    if (!id || !name) return null;
    const members = Array.isArray(raw.members) ? raw.members.map(x => String(x || '').trim()).filter(Boolean) : [];
    const owner = String(raw.createdBy || raw.created_by || raw.owner || '');
    return {
      id, name,
      owner: owner,
      createdBy: owner,
      members,
      createdAt: String(raw.createdAt || raw.created_at || '')
    };
  }
  function normalizeGroupMessage(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const nick = String(raw.nick || 'Гость').trim().slice(0, 40);
    const status = String(raw.status || raw.photoStatus || 'approved');
    return {
      id: String(raw.id || makeId('gm')),
      groupId: String(raw.groupId || raw.group_id || ''),
      nick,
      role: normalizeRole(raw.role, nick),
      text: String(raw.text || ''),
      photo: String(raw.photo || ''),
      status,
      photoStatus: status,
      pending: status === 'pending',
      photoHidden: !!raw.photoHidden,
      createdAt: String(raw.createdAt || raw.created_at || new Date().toISOString())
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
    clearToken();
    const err = new Error('Сессия окончена, войди заново');
    err.status = 401;
    return err;
  }
  async function errorFromResponse(res, sessionAware) {
    let detail = '';
    try {
      const data = await res.clone().json();
      detail = data && (data.error || data.message) ? String(data.error || data.message) : '';
    } catch (e) {}
    if (res.status === 401 && sessionAware) { clearToken(); return sessionExpiredError(); }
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
    } else if (token && opts.withToken !== false) {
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
  function validateGroupPhoto(photo) {
    const value = String(photo == null ? '' : photo);
    if (!value) return '';
    if (value.length > MAX_GROUP_PHOTO_IN) throw new Error('Фото слишком большое — максимум 300 КБ.');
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
        id: 'seed-1', nick: 'mifeks', role: 'techadmin',
        text: 'Привет всем! Это общий чат форума «Свободный Город». Здесь можно общаться, задавать вопросы и делиться идеями.',
        createdAt: new Date(now - 3 * 3600 * 1000).toISOString(), reactions: { '👍': ['grishanius'], '❤️': [], '🔥': [], '😂': [] }, replyTo: null, branch: 'general'
      }),
      normalizeMessage({
        id: 'seed-2', nick: 'grishanius', role: 'user',
        text: 'Не забывайте про правила форума: уважение, без мата, спама и рекламы. Приятного общения!',
        createdAt: new Date(now - 2 * 3600 * 1000).toISOString(), reactions: emptyReactions(), replyTo: null, branch: 'general'
      }),
      normalizeMessage({
        id: 'seed-3', nick: 'mifeks', role: 'techadmin',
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
    if (localRoleOfActor(user) !== 'techadmin') {
      const err = new Error('Только для технического администратора.'); err.status = 403; throw err;
    }
    return user;
  }
  function localRequireModerator(token) {
    const user = localActor(token);
    if (!canModerateRole(localRoleOfActor(user))) {
      const err = new Error('Только для модераторов, редакторов и администрации.'); err.status = 403; throw err;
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
    if (data && data.token) setToken(data.token, getNick());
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
      list.unshift({ id: 'general', name: 'Общий чат', description: 'Общий чат форума', createdBy: 'system', createdAt: new Date().toISOString() });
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
        list.unshift({ id: 'general', name: 'Общий чат', description: 'Общий чат форума', createdBy: 'system', createdAt: '' });
      }
      return list;
    }
    return readLocalBranches();
  }
  async function createBranch(input) {
    const name = String((input && input.name) || '').trim();
    const description = String((input && input.description) || '').trim();
    if (!name) throw new Error('Название ветки не может быть пустым.');
    if (name.length > 60) throw new Error('Название ветки слишком длинное — максимум 60 символов.');
    if (description.length > 500) throw new Error('Описание ветки слишком длинное — максимум 500 символов.');
    if (containsBad(name) || containsBad(description)) throw new Error('Название или описание содержит недопустимые слова.');
    if (API_BASE) {
      const data = await fetchApi('POST', '/branches', { name, description }, { auth: true });
      const branch = normalizeBranch(data && data.branch ? data.branch : data);
      if (!branch) throw new Error('Сервер вернул некорректный ответ.');
      return branch;
    }
    const actor = localActor();
    if (!canCreateBranchRole(localRoleOfActor(actor))) throw new Error('Создавать ветки могут писатели, редакторы и администрация.');
    const list = readLocalBranches();
    if (list.some(b => b.name.toLowerCase() === name.toLowerCase())) throw new Error('Ветка с таким названием уже существует.');
    const branch = { id: makeId('b'), name, description, createdBy: actor.nick, createdAt: new Date().toISOString() };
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
    if (!canDeleteBranchRole(localRoleOfActor(actor))) throw new Error('Удалять ветки могут редакторы и администрация.');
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
    if (msg.nick.toLowerCase() !== nick.toLowerCase() && !canModerateRole(role)) {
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
    if (ROLES.indexOf(role) < 0) throw new Error('Недопустимая роль. Доступны: techadmin, admin, editor, moderator, writer, user.');
    if (API_BASE) {
      const data = await fetchApi('POST', '/admin/set-role', { nick, role }, { auth: true });
      const u = data && data.user ? data.user : {};
      return { nick: String(u.nick || nick), role: roleFor(u.nick || nick, u.role) };
    }
    localRequireAdmin();
    const users = readLocalUsers();
    const target = users.find(u => u.nick.toLowerCase() === nick.toLowerCase());
    if (!target) { const err = new Error('Пользователь не найден.'); err.status = 404; throw err; }
    if (localRoleOfActor(target) === 'techadmin') throw new Error('Нельзя изменить роль технического администратора.');
    if (role === 'techadmin') throw new Error('Технический администратор может быть только один — mifeks.');
    target.role = role;
    writeLocalUsers(users);
    return { nick: target.nick, role: roleFor(target.nick, target.role) };
  }

  /* ===== Заявки ===== */
  async function createApplication(input) {
    const why = String((input && input.why) || '').trim();
    const about = String((input && input.about) || '').trim();
    if (!why) throw new Error('Напиши, почему ты хочешь работать с нами.');
    if (why.length > 2000) throw new Error('Ответ слишком длинный — максимум 2000 символов.');
    if (about.length > 2000) throw new Error('Рассказ о себе слишком длинный — максимум 2000 символов.');
    if (containsBad(why) || containsBad(about)) throw new Error('Заявка содержит недопустимые слова.');
    if (API_BASE) {
      const data = await fetchApi('POST', '/applications', { why: why, about: about }, { auth: false });
      return normalizeApplication(data && data.application ? data.application : data);
    }
    let author = '';
    try { author = localActor().nick; } catch (e) {}
    const app = normalizeApplication({
      id: makeId('a'), nick: author, why, about, status: 'new', created_at: new Date().toISOString(), decided_by: ''
    });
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
    localRequireModerator();
    return readJsonArray(LOCAL_APPS_KEY).map(normalizeApplication).filter(Boolean)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }
  async function listMyApplications() {
    if (API_BASE) {
      const data = await fetchApi('GET', '/applications/my', undefined, { auth: true });
      return (data && Array.isArray(data.applications) ? data.applications : [])
        .map(normalizeApplication).filter(Boolean);
    }
    const actor = localActor();
    return readJsonArray(LOCAL_APPS_KEY).map(normalizeApplication).filter(Boolean)
      .filter(a => String(a.nick).toLowerCase() === actor.nick.toLowerCase())
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }
  async function saveApplicationContact(input) {
    const id = String((input && input.id) || '').trim();
    const contact = String((input && input.contact) || '').trim();
    if (!id) throw new Error('Не указана заявка.');
    if (contact.length > 300) throw new Error('Контакт слишком длинный — максимум 300 символов.');
    if (API_BASE) {
      const data = await fetchApi('POST', '/applications/' + encodeURIComponent(id) + '/contact', { contact: contact }, { auth: true });
      return normalizeApplication(data && data.application ? data.application : data);
    }
    const actor = localActor();
    const list = readJsonArray(LOCAL_APPS_KEY);
    const found = list.find(a => a.id === id);
    if (!found) { const err = new Error('Заявка не найдена.'); err.status = 404; throw err; }
    if (String(found.nick || '').toLowerCase() !== actor.nick.toLowerCase()) { const err = new Error('Контакт может оставить только автор заявки.'); err.status = 403; throw err; }
    if (found.status !== 'accepted') { const err = new Error('Контакт можно оставить только по принятой заявке.'); err.status = 400; throw err; }
    found.contact = contact;
    writeJsonArray(LOCAL_APPS_KEY, list);
    return normalizeApplication(found);
  }
  async function decideApplication(input) {
    const id = String((input && input.id) || '').trim();
    const decisionRaw = String((input && (input.decision || input.status)) || '').trim().toLowerCase();
    let status = '';
    if (['approve', 'approved', 'accept', 'accepted'].indexOf(decisionRaw) >= 0) status = 'accepted';
    else if (['reject', 'rejected'].indexOf(decisionRaw) >= 0) status = 'rejected';
    if (!status) throw new Error('Решение должно быть accepted или rejected.');
    if (API_BASE) {
      const data = await fetchApi('POST', '/applications/' + encodeURIComponent(id) + '/decide', { status: status }, { auth: true });
      return normalizeApplication(data && data.application ? data.application : data);
    }
    const actor = localRequireModerator();
    const list = readJsonArray(LOCAL_APPS_KEY);
    const found = list.find(a => a.id === id);
    if (!found) { const err = new Error('Заявка не найдена.'); err.status = 404; throw err; }
    found.status = status;
    found.decidedBy = actor.nick;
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
      const data = await fetchApi('POST', '/friends/add', { nick }, { auth: true });
      return data || { ok: true };
    }
    const actor = localActor();
    const target = findLocalUser(nick, true);
    if (!target) { const err = new Error('Пользователь не найден.'); err.status = 404; throw err; }
    if (target.nick.toLowerCase() === actor.nick.toLowerCase()) throw new Error('Нельзя добавить себя в друзья.');
    const rows = localFriendRows();
    const rel = rows.filter(r =>
      String(r.nick).toLowerCase() === actor.nick.toLowerCase() && String(r.friend_nick).toLowerCase() === target.nick.toLowerCase());
    if (rel.length) { const err = new Error('Пользователь уже в друзьях.'); err.status = 409; throw err; }
    rows.push({ nick: actor.nick, friend_nick: target.nick, status: 'accepted', created_at: new Date().toISOString() });
    rows.push({ nick: target.nick, friend_nick: actor.nick, status: 'accepted', created_at: new Date().toISOString() });
    localWriteFriendRows(rows);
    return { ok: true, friend: localPublicFriend(target.nick) };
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
    const membersRaw = Array.isArray(input && input.members) ? input.members : [];
    if (!name) throw new Error('Название беседы не может быть пустым.');
    if (name.length > 80) throw new Error('Название беседы слишком длинное — максимум 80 символов.');
    if (containsBad(name)) throw new Error('Название содержит недопустимые слова.');
    if (API_BASE) {
      const data = await fetchApi('POST', '/groups', { name, members: membersRaw }, { auth: true });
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
    if (members.length > 100) throw new Error('В беседе может быть не больше 100 участников.');
    const group = { id: makeId('g'), name, owner: actor.nick, createdBy: actor.nick, members, createdAt: new Date().toISOString() };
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
    if (group.owner.toLowerCase() !== actor.nick.toLowerCase() && ['techadmin', 'admin'].indexOf(localRoleOfActor(actor)) < 0) {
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
    const textRaw = String((input && input.text) || '').trim();
    const photo = validateGroupPhoto(input && input.photo);
    if (!textRaw && !photo) throw new Error('Сообщение не может быть пустым.');
    if (textRaw.length > MAX_MESSAGE) throw new Error('Сообщение слишком длинное — максимум ' + MAX_MESSAGE + ' символов.');
    if (textRaw && containsBad(textRaw)) throw new Error('Сообщение содержит недопустимые слова');
    if (API_BASE) {
      const body = { text: textRaw };
      if (photo) body.photo = photo;
      const data = await fetchApi('POST', '/groups/' + encodeURIComponent(groupId) + '/messages', body, { auth: true });
      const msg = normalizeGroupMessage(data && data.message ? data.message : data);
      if (!msg) throw new Error('Сервер вернул пустой ответ.');
      return msg;
    }
    const actor = localActor();
    const group = localGroups().find(g => g.id === groupId);
    if (!group) { const err = new Error('Беседа не найдена.'); err.status = 404; throw err; }
    if (!localGroupHasMember(group, actor.nick)) { const err = new Error('Вы не участник этой беседы.'); err.status = 403; throw err; }
    const status = photo ? 'pending' : 'approved';
    const msg = normalizeGroupMessage({ id: makeId('gm'), groupId, nick: actor.nick,
      role: localRoleOfActor(actor), text: textRaw, photo: photo, status: status, createdAt: new Date().toISOString() });
    const list = localGroupMessagesRaw();
    list.push(msg);
    writeJsonArray(LOCAL_GROUP_MESSAGES_KEY, list);
    return msg;
  }
  function localGroupMessagesRaw() { return readJsonArray(LOCAL_GROUP_MESSAGES_KEY); }
  async function listModerationPhotos() {
    if (API_BASE) {
      const data = await fetchApi('GET', '/moderation/photos', undefined, { auth: true });
      const list = data && Array.isArray(data.photos) ? data.photos : [];
      return list.map(function (p) {
        return { id: String(p.id || ''), groupId: String(p.groupId || p.group_id || ''), nick: String(p.nick || ''),
          text: String(p.text || ''), photo: String(p.photo || ''), createdAt: String(p.createdAt || p.created_at || '') };
      });
    }
    localRequireModerator();
    return localGroupMessagesRaw().filter(m => (m.status || m.photoStatus) === 'pending' && m.photo)
      .map(m => ({ id: m.id, groupId: m.groupId, nick: m.nick, text: m.text, photo: m.photo, createdAt: m.createdAt }));
  }
  async function decideModerationPhoto(input) {
    const id = String((input && input.id) || '').trim();
    const raw = String((input && (input.status || input.decision)) || '').trim().toLowerCase();
    let status = '';
    if (['approved', 'approve', 'accept', 'accepted'].indexOf(raw) >= 0) status = 'approved';
    else if (['rejected', 'reject'].indexOf(raw) >= 0) status = 'rejected';
    if (!status) throw new Error('Статус решения должен быть approved или rejected.');
    if (API_BASE) {
      const data = await fetchApi('POST', '/moderation/photos/' + encodeURIComponent(id) + '/decide', { status: status }, { auth: true });
      return data || { ok: true, id: id, status: status };
    }
    localRequireModerator();
    const list = localGroupMessagesRaw();
    const found = list.find(m => m.id === id);
    if (!found) { const err = new Error('Сообщение с фото не найдено.'); err.status = 404; throw err; }
    found.status = status;
    found.photoStatus = status;
    if (status === 'rejected') { found.photo = ''; }
    writeJsonArray(LOCAL_GROUP_MESSAGES_KEY, list);
    return { ok: true, id: id, status: status };
  }

  /* ===== Классический форум: разделы, темы, ответы ===== */
  const FORUM_SECTIONS_KEY = 'forum_sections_v1';
  const FORUM_TOPICS_KEY = 'forum_topics_v1';
  const FORUM_POSTS_KEY = 'forum_posts_v1';
  const DEFAULT_SECTIONS = [
    { id: 'news', name: 'Новости', description: 'Объявления и новости сообщества', sort: '10' },
    { id: 'help', name: 'Помощь', description: 'Вопросы по игре, форуму и сайту', sort: '20' },
    { id: 'knowledge', name: 'База знаний', description: 'Гайды, инструкции и полезные материалы', sort: '30' },
    { id: 'rules', name: 'Правила', description: 'Правила проекта и разбор спорных ситуаций', sort: '40' },
    { id: 'community', name: 'Общение', description: 'Свободное общение участников', sort: '50' },
    { id: 'suggestions', name: 'Заявки/предложения', description: 'Идеи и предложения по развитию', sort: '60' }
  ];
  function normalizeForumTopic(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const postsCount = Number(raw.posts_count || raw.postsCount || 0) || 0;
    const replies = raw.replies != null ? Number(raw.replies) || 0 : Math.max(0, postsCount - 1);
    return {
      id: String(raw.id || ''),
      sectionId: String(raw.section_id || raw.sectionId || ''),
      sectionName: String(raw.section_name || raw.sectionName || ''),
      title: String(raw.title || ''),
      author: String(raw.author || raw.author_nick || raw.authorNick || ''),
      createdAt: String(raw.created_at || raw.createdAt || ''),
      lastAt: String(raw.last_at || raw.lastAt || raw.created_at || raw.createdAt || ''),
      lastAuthor: String(raw.last_author || raw.lastAuthor || raw.author || raw.author_nick || ''),
      replies: replies,
      postsCount: postsCount
    };
  }
  function normalizeForumPost(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const nick = String(raw.nick || raw.author || 'Гость');
    return {
      id: String(raw.id || ''),
      topicId: String(raw.topic_id || raw.topicId || ''),
      nick: nick,
      role: roleFor(nick, raw.role),
      text: String(raw.text || ''),
      createdAt: String(raw.created_at || raw.createdAt || '')
    };
  }
  function normalizeForumSection(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const lt = raw.last_topic || raw.lastTopic || null;
    return {
      id: String(raw.id || ''),
      name: String(raw.name || ''),
      description: String(raw.description || ''),
      sort: String(raw.sort || ''),
      topicsCount: Number(raw.topics_count || raw.topicsCount || 0) || 0,
      messagesCount: Number(raw.messages_count || raw.messagesCount || 0) || 0,
      lastTopic: lt ? normalizeForumTopic(lt) : null
    };
  }
  function localForumSections() {
    let list = readJsonArray(FORUM_SECTIONS_KEY);
    if (!list.length) { list = DEFAULT_SECTIONS.slice(); writeJsonArray(FORUM_SECTIONS_KEY, list); }
    return list;
  }
  function localForumPosts() { return readJsonArray(FORUM_POSTS_KEY); }
  function localForumTopics() { return readJsonArray(FORUM_TOPICS_KEY); }
  async function listSections() {
    if (API_BASE) {
      const data = await fetchApi('GET', '/sections', undefined, { auth: false });
      const list = Array.isArray(data) ? data : (data && Array.isArray(data.sections) ? data.sections : []);
      return list.map(normalizeForumSection).filter(Boolean);
    }
    const topics = localForumTopics(); const posts = localForumPosts();
    return localForumSections().map(function (sec) {
      const st = topics.filter(t => t.sectionId === sec.id);
      const postsBy = {};
      posts.forEach(p => { (postsBy[p.topicId] = postsBy[p.topicId] || []).push(p); });
      let lt = null;
      st.slice().sort((a, b) => String(b.lastAt).localeCompare(String(a.lastAt))).forEach(t => {
        if (!lt) lt = { id: t.id, sectionId: sec.id, title: t.title, author: t.author, lastAt: t.lastAt, replies: Math.max(0, (postsBy[t.id] || []).length - 1) };
      });
      return normalizeForumSection({ id: sec.id, name: sec.name, description: sec.description, sort: sec.sort,
        topics_count: st.length, messages_count: st.reduce((n, t) => n + (postsBy[t.id] || []).length, 0), last_topic: lt });
    });
  }
  async function listTopics(sectionId, limit) {
    const lim = Math.max(1, Math.min(Number(limit || 50) || 50, 200));
    if (API_BASE) {
      const data = await fetchApi('GET', '/sections/' + encodeURIComponent(sectionId) + '/topics?limit=' + lim, undefined, { auth: false });
      const list = Array.isArray(data) ? data : (data && Array.isArray(data.topics) ? data.topics : []);
      return list.map(normalizeForumTopic).filter(Boolean);
    }
    const posts = localForumPosts();
    return localForumTopics().filter(t => t.sectionId === sectionId)
      .sort((a, b) => String(b.lastAt).localeCompare(String(a.lastAt))).slice(0, lim)
      .map(t => normalizeForumTopic(Object.assign({}, t, { replies: Math.max(0, posts.filter(p => p.topicId === t.id).length - 1), posts_count: posts.filter(p => p.topicId === t.id).length })));
  }
  async function getTopic(topicId) {
    if (API_BASE) {
      const data = await fetchApi('GET', '/topics/' + encodeURIComponent(topicId), undefined, { auth: false });
      return { topic: normalizeForumTopic(data && data.topic), posts: ((data && data.posts) || []).map(normalizeForumPost).filter(Boolean) };
    }
    const topic = localForumTopics().find(t => t.id === topicId);
    if (!topic) { const err = new Error('Тема не найдена.'); err.status = 404; throw err; }
    const posts = localForumPosts().filter(p => p.topicId === topicId).map(normalizeForumPost).filter(Boolean);
    return { topic: normalizeForumTopic(Object.assign({}, topic, { replies: Math.max(0, posts.length - 1), posts_count: posts.length })), posts: posts };
  }
  async function createTopic(sectionId, input) {
    const title = String((input && input.title) || '').trim();
    const text = String((input && input.text) || '').trim();
    if (!title) throw new Error('Название темы не может быть пустым.');
    if (title.length > 120) throw new Error('Название темы слишком длинное — максимум 120 символов.');
    if (!text) throw new Error('Текст темы не может быть пустым.');
    if (text.length > MAX_MESSAGE) throw new Error('Текст слишком длинный — максимум ' + MAX_MESSAGE + ' символов.');
    if (containsBad(title) || containsBad(text)) throw new Error('Тема содержит недопустимые слова.');
    if (API_BASE) {
      const data = await fetchApi('POST', '/sections/' + encodeURIComponent(sectionId) + '/topics', { title: title, text: text }, { auth: true });
      const topic = normalizeForumTopic(data && data.topic ? data.topic : data);
      if (!topic) throw new Error('Сервер вернул пустой ответ.');
      return topic;
    }
    const actor = localActor(); const now = new Date().toISOString();
    const topic = { id: makeId('t'), sectionId: sectionId, title: title, author: actor.nick, createdAt: now, lastAt: now, replies: 0, postsCount: 1 };
    const list = localForumTopics(); list.push(topic); writeJsonArray(FORUM_TOPICS_KEY, list);
    const posts = localForumPosts(); posts.push({ id: makeId('p'), topicId: topic.id, nick: actor.nick, role: localRoleOfActor(actor), text: text, createdAt: now }); writeJsonArray(FORUM_POSTS_KEY, posts);
    return normalizeForumTopic(topic);
  }
  async function createPost(topicId, input) {
    const text = String((input && input.text) || '').trim();
    if (!text) throw new Error('Текст ответа не может быть пустым.');
    if (text.length > MAX_MESSAGE) throw new Error('Текст слишком длинный — максимум ' + MAX_MESSAGE + ' символов.');
    if (containsBad(text)) throw new Error('Ответ содержит недопустимые слова.');
    if (API_BASE) {
      const data = await fetchApi('POST', '/topics/' + encodeURIComponent(topicId) + '/posts', { text: text }, { auth: true });
      const post = normalizeForumPost(data && data.post ? data.post : data);
      if (!post) throw new Error('Сервер вернул пустой ответ.');
      return post;
    }
    const actor = localActor(); const now = new Date().toISOString();
    const post = { id: makeId('p'), topicId: topicId, nick: actor.nick, role: localRoleOfActor(actor), text: text, createdAt: now };
    const posts = localForumPosts(); posts.push(post); writeJsonArray(FORUM_POSTS_KEY, posts);
    const topics = localForumTopics(); const t = topics.find(x => x.id === topicId); if (t) { t.lastAt = now; writeJsonArray(FORUM_TOPICS_KEY, topics); }
    return normalizeForumPost(post);
  }
  async function getForumStats() {
    if (API_BASE) {
      const data = await fetchApi('GET', '/forum/stats', undefined, { auth: false });
      return {
        topics: Number(data && data.topics || 0) || 0,
        posts: Number(data && data.posts || 0) || 0,
        users: Number(data && data.users || 0) || 0,
        newestUser: String((data && (data.newest_user || data.newestUser)) || '')
      };
    }
    return { topics: localForumTopics().length, posts: localForumPosts().length, users: readLocalUsers().length, newestUser: 'mifeks' };
  }
  async function getOnline() {
    if (API_BASE) {
      const data = await fetchApi('GET', '/online', undefined, { auth: false });
      const users = Array.isArray(data && data.users) ? data.users.map(x => String(x || '')).filter(Boolean) : [];
      return { users: users, count: Number(data && data.count != null ? data.count : users.length) || 0,
        guests: Number(data && data.guests || 0) || 0,
        items: Array.isArray(data && data.items) ? data.items : users.map(n => ({ nick: n, role: roleFor(n) })) };
    }
    const nick = getNick();
    return { users: nick ? [nick] : [], count: nick ? 1 : 0, guests: 0, items: nick ? [{ nick: nick, role: roleFor(nick) }] : [] };
  }

  return {
    API_BASE,
    STORAGE_KEY,
    TOKEN_KEY,
    NICK_KEY,
    TECHADMIN_NICK,
    EDITOR_NICKS,
    ADMIN_NICKS,
    ROLES,
    ROLES_ASSIGNABLE,
    REACTIONS,
    MAX_MESSAGE,
    MAX_PHOTO,
    MAX_GROUP_PHOTO_IN,
    isEditorNick,
    isAdminNick,
    isTechAdminNick,
    roleFor,
    canCreateBranchRole,
    canDeleteBranchRole,
    canModerateRole,
    canViewUsersRole,
    getToken,
    getNick,
    setToken,
    clearToken,
    clearSession: clearToken,
    register,
    login,
    me,
    changePassword,
    listModerationPhotos,
    decideModerationPhoto,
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
    listMyApplications,
    saveApplicationContact,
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
    sendGroupMessage,
    listSections,
    listTopics,
    getTopic,
    createTopic,
    createPost,
    getForumStats,
    getOnline
  };
})();
window.ForumApi = ForumApi;
