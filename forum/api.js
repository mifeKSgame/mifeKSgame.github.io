/*
 * Единый слой данных форума.
 *
 * API_BASE = ''  — работаем локально через localStorage (страница работает без бэкенда).
 * API_BASE = 'https://...' — все сообщения, реакции и удаления идут через fetch к API.
 *
 * Ожидаемый контракт облачного API (Yandex Cloud Functions + YDB):
 *   GET    {API_BASE}/messages?since=<ISO-время, необязательно>
 *          -> 200 { "messages": [Message, ...], "online": 14 }
 *   POST   {API_BASE}/messages
 *          Тело: { "nick": "Ник", "text": "Текст", "replyTo": { "id", "nick", "text" } | null }
 *          -> 201 Message (созданное сообщение)
 *   POST   {API_BASE}/react
 *          Тело: { "messageId": "id", "emoji": "👍", "nick": "Ник" }
 *          -> 200 { "message": Message }  (или сразу Message)
 *   DELETE {API_BASE}/messages/{id}?nick=<Ник>
 *          -> 200 { "ok": true } или 204
 *
 *   Message = {
 *     "id": "m-123", "nick": "mifeks", "role": "editor" | "user",
 *     "text": "Текст сообщения", "createdAt": "2026-12-23T12:00:00.000Z",
 *     "reactions": { "👍": ["Ник1", "Ник2"], "❤️": [], "🔥": [], "😂": [] },
 *     "replyTo": { "id": "m-100", "nick": "grishanius", "text": "Цитата" } | null
 *   }
 *   Ошибка: не-2xx со статусом и JSON { "error": "Текст ошибки" }.
 *   Сервер сам проверяет длину/фильтр/права на удаление и роль редактора (mifeks, grishanius).
 */
const API_BASE = 'https://d5df6i2mc792jf0nmp1t.c9rejyzt.apigw.yandexcloud.net';
window.FORUM_API_BASE = API_BASE;

const ForumApi = (function () {
  'use strict';
  const STORAGE_KEY = 'forum_messages_v1';
  const EDITOR_NICKS = ['mifeks', 'grishanius'];
  const REACTIONS = ['👍', '❤️', '🔥', '😂'];
  const MAX_MESSAGE = 1000;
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
  async function errorFromResponse(res) {
    let detail = '';
    try {
      const data = await res.json();
      detail = data && (data.error || data.message) ? String(data.error || data.message) : '';
    } catch (e) {}
    return new Error(detail || ('Ошибка сервера форума (' + res.status + ').'));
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

  async function listMessages(options) {
    const since = options && options.since;
    if (API_BASE) {
      const url = apiUrl('/messages') + (since ? '?since=' + encodeURIComponent(since) : '');
      let res;
      try { res = await fetch(url, { headers: { Accept: 'application/json' } }); }
      catch (e) { throw new Error('Не удалось связаться с сервером форума. Попробуй обновить страницу позже.'); }
      if (!res.ok) throw await errorFromResponse(res);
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
    const nick = String((input && input.nick) || '').trim();
    if (!nick) throw new Error('Сначала войди на форум.');
    const text = validateMessageText(input && input.text);
    const replyTo = normalizeReply(input && input.replyTo);
    const role = input && input.role === 'editor' && isEditorNick(nick) ? 'editor' : 'user';
    if (API_BASE) {
      let res;
      try {
        res = await fetch(apiUrl('/messages'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ nick, text, replyTo: replyTo || null })
        });
      } catch (e) { throw new Error('Не удалось связаться с сервером форума. Попробуй ещё раз.'); }
      if (!res.ok) throw await errorFromResponse(res);
      const data = await res.json();
      const created = normalizeMessage(data && data.message ? data.message : data);
      if (!created) throw new Error('Сервер вернул пустой ответ.');
      return created;
    }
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
    const nick = String((input && input.nick) || '').trim();
    if (!nick) throw new Error('Сначала войди на форум.');
    if (REACTIONS.indexOf(emoji) < 0) throw new Error('Неизвестная реакция.');
    if (API_BASE) {
      let res;
      try {
        res = await fetch(apiUrl('/react'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ messageId, emoji, nick })
        });
      } catch (e) { throw new Error('Не удалось связаться с сервером форума. Попробуй ещё раз.'); }
      if (!res.ok) throw await errorFromResponse(res);
      const data = await res.json();
      return normalizeMessage(data && data.message ? data.message : data);
    }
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
    const nick = String((input && input.nick) || '').trim();
    if (!nick) throw new Error('Сначала войди на форум.');
    if (API_BASE) {
      let res;
      try {
        res = await fetch(apiUrl('/messages/' + encodeURIComponent(messageId)) + '?nick=' + encodeURIComponent(nick), {
          method: 'DELETE', headers: { Accept: 'application/json' }
        });
      } catch (e) { throw new Error('Не удалось связаться с сервером форума. Попробуй ещё раз.'); }
      if (!res.ok) throw await errorFromResponse(res);
      return { ok: true };
    }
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
    EDITOR_NICKS,
    REACTIONS,
    MAX_MESSAGE,
    isEditorNick,
    listMessages,
    sendMessage,
    react,
    deleteMessage
  };
})();
window.ForumApi = ForumApi;
