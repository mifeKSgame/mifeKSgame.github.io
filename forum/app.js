(function () {
  'use strict';

  const KEYS = {
    nick: 'forum_nick_v1',
    theme: 'forum_theme_v1',
    rules: 'forum_rules_v1'
  };
  const COMMUNITY_SESSION_KEY = 'rp_session_v1';
  const NICK_RE = /^[A-Za-zА-Яа-яЁё0-9_-]{2,20}$/;
  const POLL_MS = 4000;
  const EMOJI_TITLES = { '👍': 'Круто', '❤️': 'Нравится', '🔥': 'Огонь', '😂': 'Смешно' };
  const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const VERIFIED_SVG =
    '<span class="f-verified verified" data-verified="true" title="Редактор сообщества" aria-label="Редактор сообщества">' +
    '<svg viewBox="0 0 24 24" aria-hidden="true">' +
    '<path d="M12 2.2 14.6 4l3.1-.1.8 3 2.5 1.8-1.2 2.9 1.2 2.9-2.5 1.8-.8 3-3.1-.1L12 21.8 9.4 20l-3.1.1-.8-3-2.5-1.8L4.2 12 3 9.1l2.5-1.8.8-3 3.1.1L12 2.2Z" fill="#6FE7FF"/>' +
    '<path d="m7.6 12.1 2.9 2.9 5.9-6" fill="none" stroke="#0A0D14" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>' +
    '</svg></span>';

  let currentUser = null;
  let messages = [];
  let onlineCount = 14;
  let replyTarget = null;
  let sending = false;
  let deleting = false;
  let lastMessagesSig = '';
  let toastTimer = null;
  let lastFocusedBeforeModal = null;

  const ui = {};

  function $(id) { return document.getElementById(id); }
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) { return ESC_MAP[ch]; });
  }
  function readRaw(key) {
    try { return window.localStorage.getItem(key); } catch (e) { return null; }
  }
  function writeRaw(key, value) {
    try { window.localStorage.setItem(key, value); return true; } catch (e) { return false; }
  }
  function removeRaw(key) {
    try { window.localStorage.removeItem(key); } catch (e) {}
  }
  function readJSON(key) {
    const raw = readRaw(key);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (e) { return null; }
  }
  function canonicalNick(nick) {
    const lower = String(nick || '').trim().toLowerCase();
    const found = ForumApi.EDITOR_NICKS.find(function (n) { return n.toLowerCase() === lower; });
    return found || String(nick || '').trim();
  }
  function isEditorNick(nick) { return ForumApi.isEditorNick(nick); }
  function isEditorUser(user) { return !!(user && (user.role === 'editor' || isEditorNick(user.nick))); }
  function isEditorMessage(msg) { return !!(msg && (msg.role === 'editor' || isEditorNick(msg.nick))); }
  function formatTime(value) {
    const d = new Date(value);
    if (isNaN(d.getTime())) return '';
    const now = new Date();
    const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    const time = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    if (sameDay) return time;
    const date = d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
    return date + ', ' + time;
  }
  function initialOf(nick) {
    const first = Array.from(String(nick || '').trim())[0] || '?';
    return first.toUpperCase();
  }

  function showToast(text, isError) {
    if (!ui.toast) return;
    ui.toast.textContent = text;
    ui.toast.classList.toggle('is-error', !!isError);
    ui.toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { ui.toast.hidden = true; }, 3400);
  }
  function showNotice(text) {
    if (!ui.notice) return;
    ui.notice.textContent = text;
    ui.notice.hidden = false;
  }
  function hideNotice() {
    if (!ui.notice) return;
    ui.notice.hidden = true;
    ui.notice.textContent = '';
  }
  function setSendError(text) {
    if (!ui.sendError) return;
    if (!text) {
      ui.sendError.hidden = true;
      ui.sendError.textContent = '';
      return;
    }
    ui.sendError.textContent = text;
    ui.sendError.hidden = false;
  }
  function setLoginError(text) {
    if (!ui.loginError) return;
    if (!text) {
      ui.loginError.hidden = true;
      ui.loginError.textContent = '';
      return;
    }
    ui.loginError.textContent = text;
    ui.loginError.hidden = false;
  }

  /* ===== Сессия ===== */
  function loadSession() {
    const community = readJSON(COMMUNITY_SESSION_KEY);
    if (community && community.role === 'editor' && isEditorNick(community.login)) {
      return { nick: canonicalNick(community.login), role: 'editor', source: 'community' };
    }
    const saved = readJSON(KEYS.nick);
    if (saved && saved.role === 'user' && typeof saved.nick === 'string') {
      const nick = saved.nick.trim();
      if (NICK_RE.test(nick) && !isEditorNick(nick)) {
        return { nick: nick, role: 'user', source: 'forum' };
      }
    }
    return null;
  }
  function saveSession(user) {
    if (!user) { removeRaw(KEYS.nick); return; }
    if (user.source === 'forum') writeRaw(KEYS.nick, JSON.stringify({ nick: user.nick, role: 'user' }));
  }
  function updateUserUI() {
    const logged = !!currentUser;
    ui.loginOpen.hidden = logged;
    ui.userChip.hidden = !logged;
    if (logged) {
      ui.userName.textContent = currentUser.nick;
      ui.userAvatar.textContent = initialOf(currentUser.nick);
      ui.userVerified.hidden = !isEditorUser(currentUser);
      ui.userName.title = isEditorUser(currentUser) ? 'Редактор сообщества' : 'Твой ник на форуме';
    } else {
      ui.userName.textContent = '';
      ui.userAvatar.textContent = '?';
      ui.userVerified.hidden = true;
    }
    ui.composerHint.hidden = logged;
    ui.input.placeholder = logged ? 'Написать в общий чат…' : 'Войди, чтобы написать сообщение…';
    ui.chatTitle.textContent = logged ? 'Общий чат' : 'Общий чат';
  }
  function setUser(user, persist) {
    currentUser = user;
    if (persist) saveSession(user);
    updateUserUI();
    renderMessages();
  }
  function logout() {
    if (!currentUser) return;
    if (currentUser.source === 'community') removeRaw(COMMUNITY_SESSION_KEY);
    removeRaw(KEYS.nick);
    currentUser = null;
    clearReply();
    updateUserUI();
    renderMessages();
    showToast('Ты вышел из аккаунта.');
  }
  function requireLogin(message) {
    if (currentUser) return true;
    showToast(message || 'Сначала войди на форум.', true);
    openLoginModal();
    return false;
  }

  /* ===== Тема ===== */
  function applyTheme(theme, persist) {
    const next = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    document.documentElement.style.colorScheme = next;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', next === 'light' ? '#F4EFE2' : '#070A10');
    ui.themeButtons.forEach(function (btn) {
      btn.setAttribute('aria-pressed', btn.getAttribute('data-theme-set') === next ? 'true' : 'false');
    });
    if (persist) writeRaw(KEYS.theme, next);
  }

  /* ===== Правила ===== */
  function applyRules(accepted, persist) {
    ui.rulesAccept.classList.toggle('is-accepted', accepted);
    ui.rulesAccept.setAttribute('aria-pressed', accepted ? 'true' : 'false');
    ui.rulesAccept.textContent = accepted ? 'Вы согласились с правилами ✓' : 'Согласен с правилами';
    ui.rulesStatus.textContent = accepted ? 'Правила прочитаны · 8 пунктов' : 'Отметь, что прочитал правила.';
    ui.rulesStatus.classList.toggle('is-accepted', accepted);
    if (persist) {
      if (accepted) writeRaw(KEYS.rules, '1'); else removeRaw(KEYS.rules);
    }
  }

  /* ===== Модальное окно входа ===== */
  function openLoginModal() {
    if (currentUser) return;
    lastFocusedBeforeModal = document.activeElement;
    setLoginError('');
    ui.loginHint.textContent = '2–20 символов: буквы, цифры, «_» и «-».';
    ui.loginHint.classList.remove('is-error');
    ui.loginModal.hidden = false;
    document.body.style.overflow = 'hidden';
    requestAnimationFrame(function () { ui.loginNick.focus(); });
  }
  function closeLoginModal() {
    ui.loginModal.hidden = true;
    document.body.style.overflow = '';
    setLoginError('');
    if (lastFocusedBeforeModal && typeof lastFocusedBeforeModal.focus === 'function') {
      lastFocusedBeforeModal.focus();
    }
    lastFocusedBeforeModal = null;
  }
  function submitLogin(e) {
    if (e) e.preventDefault();
    setLoginError('');
    const raw = ui.loginNick.value.trim();
    if (!raw) {
      setLoginError('Введи ник — он будет виден в чате.');
      ui.loginNick.focus();
      return;
    }
    if (!NICK_RE.test(raw)) {
      setLoginError('Ник: 2–20 символов, буквы, цифры, «_» или «-», без пробелов.');
      ui.loginNick.focus();
      return;
    }
    if (isEditorNick(raw)) {
      setLoginError('Ник «' + raw + '» зарезервирован для редактора — выбери другой ник.');
      ui.loginHint.textContent = 'Редакторы mifeks и grishanius входят через служебный вход на странице сообщества.';
      ui.loginHint.classList.add('is-error');
      ui.loginNick.focus();
      return;
    }
    if (window.__RP_FILTER && window.__RP_FILTER.isBadText(raw)) {
      setLoginError('Ник содержит недопустимые слова — выбери другой.');
      ui.loginNick.focus();
      return;
    }
    const user = { nick: raw, role: 'user', source: 'forum' };
    setUser(user, true);
    closeLoginModal();
    showToast('Добро пожаловать, ' + raw + '! Теперь можно писать в чат.');
    ui.input.focus();
  }

  /* ===== Ответы и ввод ===== */
  function updateCounter() {
    ui.charCounter.textContent = ui.input.value.length + ' / ' + ForumApi.MAX_MESSAGE;
  }
  function updateReplyPreview() {
    if (!replyTarget) {
      ui.replyPreview.hidden = true;
      ui.replyNick.textContent = '';
      ui.replyQuote.textContent = '';
      return;
    }
    ui.replyPreview.hidden = false;
    ui.replyNick.textContent = replyTarget.nick;
    ui.replyQuote.textContent = replyTarget.text;
  }
  function setReply(msg) {
    if (!msg) return;
    const quote = String(msg.text || '').replace(/\s+/g, ' ').trim();
    replyTarget = {
      id: msg.id,
      nick: msg.nick,
      text: quote.length > 160 ? quote.slice(0, 157) + '…' : quote
    };
    updateReplyPreview();
    ui.input.focus();
  }
  function clearReply() {
    replyTarget = null;
    updateReplyPreview();
  }

  async function refreshMessages(options) {
    const opts = options || {};
    try {
      const result = await ForumApi.listMessages();
      messages = Array.isArray(result.messages) ? result.messages : [];
      const nextOnline = Number(result.online);
      onlineCount = Number.isFinite(nextOnline) ? nextOnline : onlineCount;
      ui.onlineCount.textContent = String(onlineCount);
      hideNotice();
      renderMessages({ forceScroll: !!opts.forceScroll });
    } catch (err) {
      if (!opts.silent) {
        showNotice((err && err.message) || 'Не удалось загрузить сообщения. Попробуй обновить страницу позже.');
      }
      if (!messages.length) {
        ui.messages.innerHTML = '<div class="f-empty"><strong>Чат временно недоступен</strong><span>Попробуй обновить страницу чуть позже.</span></div>';
        lastMessagesSig = '';
      }
    }
  }

  function renderReactions(msg) {
    const reactions = msg.reactions || {};
    const userNick = currentUser ? currentUser.nick.toLowerCase() : '';
    return ForumApi.REACTIONS.map(function (emoji) {
      const list = Array.isArray(reactions[emoji]) ? reactions[emoji] : [];
      const active = !!userNick && list.some(function (n) { return String(n).toLowerCase() === userNick; });
      const title = EMOJI_TITLES[emoji] || 'Реакция';
      return (
        '<button type="button" class="f-react-btn' + (active ? ' is-active' : '') + '"' +
          ' data-action="react" data-id="' + esc(msg.id) + '" data-emoji="' + esc(emoji) + '"' +
          ' aria-label="' + esc(title) + ': ' + list.length + '" aria-pressed="' + (active ? 'true' : 'false') + '"' +
          ' title="' + esc(title) + '">' +
          '<span aria-hidden="true">' + emoji + '</span>' +
          '<span class="f-react-count">' + list.length + '</span>' +
        '</button>'
      );
    }).join('');
  }

  function renderMessageHtml(msg) {
    const editor = isEditorMessage(msg);
    const own = !!(currentUser && currentUser.nick.toLowerCase() === String(msg.nick).toLowerCase());
    const canDelete = !!currentUser && (isEditorUser(currentUser) || own);
    const reply = msg.replyTo
      ? '<span class="f-msg-quote"><b>@' + esc(msg.replyTo.nick) + '</b>' + esc(msg.replyTo.text) + '</span>'
      : '';
    return (
      '<article class="f-msg' + (editor ? ' is-editor' : '') + (own ? ' own' : '') + '" data-id="' + esc(msg.id) + '">' +
        '<div class="f-msg-avatar" aria-hidden="true">' + esc(initialOf(msg.nick)) + '</div>' +
        '<div class="f-msg-main">' +
          '<div class="f-msg-head">' +
            '<span class="f-msg-nick">' + esc(msg.nick) + '</span>' +
            (editor ? VERIFIED_SVG + '<span class="f-msg-badge">редактор</span>' : '') +
            '<time class="f-msg-time" datetime="' + esc(msg.createdAt) + '">' + esc(formatTime(msg.createdAt)) + '</time>' +
            (canDelete
              ? '<button type="button" class="f-msg-delete" data-action="delete" data-id="' + esc(msg.id) + '" title="Удалить сообщение">Удалить</button>'
              : '') +
          '</div>' +
          reply +
          '<p class="f-msg-text">' + esc(msg.text) + '</p>' +
          '<div class="f-msg-actions">' +
            renderReactions(msg) +
            '<button type="button" class="f-reply-btn" data-action="reply" data-id="' + esc(msg.id) + '">Ответить</button>' +
          '</div>' +
        '</div>' +
      '</article>'
    );
  }

  function renderMessages(options) {
    const opts = options || {};
    if (!ui.messages) return;
    const sig = JSON.stringify({
      m: messages,
      u: currentUser ? currentUser.nick + ':' + currentUser.role : '',
      o: onlineCount
    });
    if (sig === lastMessagesSig && !opts.forceScroll) return;

    const prevScroll = ui.messages.scrollTop;
    const wasNearBottom = ui.messages.scrollHeight - ui.messages.scrollTop - ui.messages.clientHeight < 90;

    if (!messages.length) {
      ui.messages.innerHTML =
        '<div class="f-empty"><strong>Пока тихо</strong><span>Напиши первое сообщение в общий чат.</span></div>';
    } else {
      ui.messages.innerHTML = messages.map(renderMessageHtml).join('');
    }
    lastMessagesSig = sig;

    if (opts.forceScroll || wasNearBottom) {
      ui.messages.scrollTop = ui.messages.scrollHeight;
    } else {
      ui.messages.scrollTop = prevScroll;
    }
  }

  async function handleSend() {
    setSendError('');
    if (!currentUser) {
      requireLogin('Войди, чтобы писать в чат.');
      return;
    }
    if (sending) return;

    const rawText = ui.input.value;
    const text = rawText.trim();
    if (!text) {
      setSendError('Сообщение не может быть пустым.');
      ui.input.focus();
      return;
    }
    if (rawText.length > ForumApi.MAX_MESSAGE) {
      setSendError('Сообщение слишком длинное — максимум ' + ForumApi.MAX_MESSAGE + ' символов.');
      return;
    }
    if (window.__RP_FILTER && window.__RP_FILTER.isBadText(text)) {
      setSendError('Сообщение содержит недопустимые слова');
      showToast('Сообщение содержит недопустимые слова', true);
      ui.input.focus();
      return;
    }

    sending = true;
    ui.sendBtn.disabled = true;
    ui.sendBtn.textContent = 'Отправляю…';
    try {
      await ForumApi.sendMessage({
        nick: currentUser.nick,
        role: currentUser.role,
        text: text,
        replyTo: replyTarget ? { id: replyTarget.id, nick: replyTarget.nick, text: replyTarget.text } : null
      });
      ui.input.value = '';
      updateCounter();
      clearReply();
      await refreshMessages({ forceScroll: true });
      showToast('Сообщение отправлено.');
    } catch (err) {
      setSendError((err && err.message) || 'Не удалось отправить сообщение. Попробуй ещё раз.');
    } finally {
      sending = false;
      ui.sendBtn.disabled = false;
      ui.sendBtn.textContent = 'Отправить';
    }
  }

  async function handleReact(messageId, emoji) {
    if (!requireLogin('Войди, чтобы ставить реакции.')) return;
    try {
      await ForumApi.react({ messageId: messageId, emoji: emoji, nick: currentUser.nick });
      await refreshMessages({ silent: true });
    } catch (err) {
      showToast((err && err.message) || 'Не удалось поставить реакцию.', true);
    }
  }

  async function handleDelete(messageId) {
    if (!currentUser || deleting) return;
    const msg = messages.find(function (m) { return m.id === messageId; });
    if (!msg) return;
    const own = msg.nick.toLowerCase() === currentUser.nick.toLowerCase();
    if (!own && !isEditorUser(currentUser)) {
      showToast('Можно удалять только свои сообщения.', true);
      return;
    }
    deleting = true;
    try {
      await ForumApi.deleteMessage({ messageId: messageId, nick: currentUser.nick });
      if (replyTarget && replyTarget.id === messageId) clearReply();
      await refreshMessages();
      showToast('Сообщение удалено.');
    } catch (err) {
      showToast((err && err.message) || 'Не удалось удалить сообщение.', true);
    } finally {
      deleting = false;
    }
  }

  function handleMessageClick(e) {
    const btn = e.target.closest ? e.target.closest('button[data-action]') : null;
    if (!btn || !ui.messages.contains(btn)) return;
    const action = btn.getAttribute('data-action');
    const id = btn.getAttribute('data-id');
    if (!id) return;
    if (action === 'react') {
      handleReact(id, btn.getAttribute('data-emoji'));
    } else if (action === 'reply') {
      if (!requireLogin('Войди, чтобы отвечать в чате.')) return;
      const msg = messages.find(function (m) { return m.id === id; });
      if (msg) setReply(msg);
    } else if (action === 'delete') {
      handleDelete(id);
    }
  }

  function bindEvents() {
    ui.themeButtons.forEach(function (btn) {
      btn.addEventListener('click', function () {
        applyTheme(btn.getAttribute('data-theme-set'), true);
      });
    });

    ui.rulesAccept.addEventListener('click', function () {
      const next = ui.rulesAccept.getAttribute('aria-pressed') !== 'true';
      applyRules(next, true);
      showToast(next ? 'Спасибо! Правила приняты.' : 'Отметка о прочтении снята.');
    });

    ui.loginOpen.addEventListener('click', openLoginModal);
    ui.loginClose.addEventListener('click', closeLoginModal);
    ui.loginModal.addEventListener('click', function (e) {
      if (e.target === ui.loginModal) closeLoginModal();
    });
    ui.loginForm.addEventListener('submit', submitLogin);
    ui.loginNick.addEventListener('input', function () {
      setLoginError('');
      ui.loginHint.textContent = '2–20 символов: буквы, цифры, «_» и «-».';
      ui.loginHint.classList.remove('is-error');
      ui.loginHint.hidden = false;
    });
    ui.logoutBtn.addEventListener('click', logout);

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !ui.loginModal.hidden) {
        closeLoginModal();
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && document.activeElement === ui.input) {
        e.preventDefault();
        handleSend();
      }
    });

    ui.input.addEventListener('input', function () {
      updateCounter();
      setSendError('');
    });
    ui.sendBtn.addEventListener('click', handleSend);
    ui.replyCancel.addEventListener('click', clearReply);
    ui.messages.addEventListener('click', handleMessageClick);

    window.addEventListener('storage', function (e) {
      if (e.key === ForumApi.STORAGE_KEY) refreshMessages();
    });
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) refreshMessages();
    });
    window.setInterval(function () {
      if (!document.hidden) refreshMessages({ silent: true });
    }, POLL_MS);
  }

  function cacheDom() {
    ui.themeButtons = Array.from(document.querySelectorAll('[data-theme-set]'));
    ui.loginOpen = $('login-open');
    ui.userChip = $('user-chip');
    ui.userName = $('user-name');
    ui.userAvatar = $('user-avatar');
    ui.userVerified = $('user-verified');
    ui.logoutBtn = $('logout-btn');
    ui.chatTitle = $('chat-title');
    ui.onlineCount = $('online-count');
    ui.notice = $('api-notice');
    ui.messages = $('messages');
    ui.replyPreview = $('reply-preview');
    ui.replyNick = $('reply-nick');
    ui.replyQuote = $('reply-quote');
    ui.replyCancel = $('reply-cancel');
    ui.input = $('message-input');
    ui.sendBtn = $('send-btn');
    ui.charCounter = $('char-counter');
    ui.sendError = $('send-error');
    ui.composerHint = $('composer-hint');
    ui.rulesAccept = $('rules-accept');
    ui.rulesStatus = $('rules-status');
    ui.loginModal = $('login-modal');
    ui.loginClose = $('login-close');
    ui.loginForm = $('login-form');
    ui.loginNick = $('login-nick');
    ui.loginHint = $('login-hint');
    ui.loginError = $('login-error');
    ui.toast = $('toast');
  }

  function init() {
    cacheDom();
    applyTheme(readRaw(KEYS.theme) === 'light' ? 'light' : 'dark', false);
    applyRules(readRaw(KEYS.rules) === '1', false);
    currentUser = loadSession();
    updateUserUI();
    updateCounter();
    updateReplyPreview();
    bindEvents();
    refreshMessages({ forceScroll: true });
    if (currentUser && isEditorUser(currentUser)) {
      showToast('Редактор ' + currentUser.nick + ' на связи — галочка активна.');
    }
  }

  init();
})();
