(function () {
  'use strict';

  const KEYS = {
    nick: 'forum_nick_v1',
    theme: 'forum_theme_v1',
    rules: 'forum_rules_v1'
  };
  const NICK_MIN = 2;
  const NICK_MAX = 24;
  const PASSWORD_MIN = 6;
  const PASSWORD_MAX = 100;
  const POLL_MS = 4000;
  const FORGOT_OK = 'Если такой ник есть и у него указана почта, восстановление придёт на неё';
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
  let authMode = 'login';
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
  function isEditorNick(nick) { return ForumApi.isEditorNick(nick); }
  function isEditorUser(user) { return !!(user && (user.role === 'editor' || isEditorNick(user.nick))); }
  function isEditorMessage(msg) { return !!(msg && (msg.role === 'editor' || isEditorNick(msg.nick))); }
  function normalizeAuthUser(user) {
    if (!user || !user.nick) return null;
    const nick = String(user.nick).trim();
    if (!nick) return null;
    return {
      nick: nick,
      role: user.role === 'editor' || isEditorNick(nick) ? 'editor' : 'user',
      email: String(user.email || '')
    };
  }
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
    toastTimer = setTimeout(function () { ui.toast.hidden = true; }, 3600);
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
  function setError(el, text) {
    if (!el) return;
    if (!text) {
      el.hidden = true;
      el.textContent = '';
      return;
    }
    el.textContent = text;
    el.hidden = false;
  }
  function setSendError(text) { setError(ui.sendError, text); }
  function setLoginError(text) { setError(ui.loginError, text); }
  function setForgotError(text) { setError(ui.forgotError, text); }
  function setPasswordError(text) { setError(ui.passwordError, text); }

  /* ===== Сессия и аккаунт ===== */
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
  }
  function applyAuthResult(data, welcomeText) {
    const token = data && data.token;
    const user = normalizeAuthUser(data && data.user);
    if (!token || !user) throw new Error('Сервер вернул некорректный ответ.');
    ForumApi.setToken(token, user.nick);
    writeRaw(KEYS.nick, user.nick);
    currentUser = user;
    updateUserUI();
    closeLoginModal();
    renderMessages();
    showToast(welcomeText || ('Добро пожаловать, ' + user.nick + '!'));
    ui.input.focus();
  }
  function logout() {
    if (!currentUser) return;
    ForumApi.clearToken();
    removeRaw(KEYS.nick);
    currentUser = null;
    clearReply();
    closePasswordModal();
    updateUserUI();
    renderMessages();
    showToast('Ты вышел из аккаунта.');
  }
  function requireLogin(message) {
    if (currentUser) return true;
    showToast(message || 'Сначала войди или зарегистрируйся.', true);
    openLoginModal('login');
    return false;
  }
  function handleUnauthorized(err) {
    if (!err || err.status !== 401) return false;
    ForumApi.clearToken();
    removeRaw(KEYS.nick);
    currentUser = null;
    clearReply();
    updateUserUI();
    renderMessages();
    showToast(err.message || 'Сессия истекла — войди заново', true);
    return true;
  }
  async function restoreSession() {
    const token = ForumApi.getToken();
    if (!token) {
      currentUser = null;
      updateUserUI();
      return;
    }
    try {
      const data = await ForumApi.me(token);
      const user = normalizeAuthUser(data && data.user ? data.user : data);
      if (!user) throw new Error('Сервер вернул некорректный ответ.');
      currentUser = user;
      writeRaw(KEYS.nick, user.nick);
      updateUserUI();
      renderMessages();
      if (isEditorUser(currentUser)) {
        showToast('Редактор ' + currentUser.nick + ' на связи — галочка активна.');
      }
    } catch (err) {
      if (err && err.status === 401) {
        ForumApi.clearToken();
        removeRaw(KEYS.nick);
        currentUser = null;
        updateUserUI();
        renderMessages();
        showToast('Сессия истекла — войди заново', true);
      } else {
        const cached = String(ForumApi.getNick() || '').trim();
        if (cached) {
          currentUser = { nick: cached, role: isEditorNick(cached) ? 'editor' : 'user', email: '' };
          writeRaw(KEYS.nick, cached);
        } else {
          currentUser = null;
        }
        updateUserUI();
        renderMessages();
        showNotice((err && err.message) || 'Не удалось проверить сессию. Попробуй обновить страницу позже.');
      }
    }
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

  /* ===== Модальное окно входа / регистрации ===== */
  function updateAuthSubmitLabel() {
    ui.loginSubmit.textContent = authMode === 'register' ? 'Зарегистрироваться' : 'Войти';
    ui.forgotSubmit.textContent = 'Восстановить';
  }
  function setAuthMode(mode) {
    authMode = mode === 'register' ? 'register' : 'login';
    const isRegister = authMode === 'register';
    ui.authTabLogin.classList.toggle('is-active', !isRegister);
    ui.authTabRegister.classList.toggle('is-active', isRegister);
    ui.authTabLogin.setAttribute('aria-selected', !isRegister ? 'true' : 'false');
    ui.authTabRegister.setAttribute('aria-selected', isRegister ? 'true' : 'false');
    ui.authTabLogin.setAttribute('aria-pressed', !isRegister ? 'true' : 'false');
    ui.authTabRegister.setAttribute('aria-pressed', isRegister ? 'true' : 'false');
    ui.registerFields.hidden = !isRegister;
    ui.loginLabel.textContent = isRegister ? 'Регистрация' : 'Вход на форум';
    ui.loginTitle.textContent = isRegister ? 'Регистрация' : 'Вход на форум';
    ui.loginLead.textContent = isRegister
      ? 'Придумай ник и пароль. E-mail можно указать для восстановления доступа — он не обязателен.'
      : 'Войди под своим ником и паролем — аккаунт защищает ник от чужих сообщений.';
    ui.loginHint.textContent = '2–24 символа: буквы, цифры, «_» и «-».';
    ui.loginHint.classList.remove('is-error');
    ui.loginPassword.setAttribute('autocomplete', isRegister ? 'new-password' : 'current-password');
    ui.loginPassword2.required = isRegister;
    ui.tabs.hidden = false;
    ui.loginForm.hidden = false;
    ui.forgotOpen.hidden = false;
    ui.forgotForm.hidden = true;
    updateAuthSubmitLabel();
    setLoginError('');
    setForgotError('');
    setError(ui.forgotSuccess, '');
  }
  function openLoginModal(mode) {
    if (currentUser) return;
    lastFocusedBeforeModal = document.activeElement;
    ui.loginNick.value = '';
    ui.loginPassword.value = '';
    ui.loginPassword2.value = '';
    ui.loginEmail.value = '';
    setAuthMode(mode || 'login');
    ui.loginModal.hidden = false;
    ui.passwordModal.hidden = true;
    document.body.style.overflow = 'hidden';
    requestAnimationFrame(function () { ui.loginNick.focus(); });
  }
  function closeLoginModal() {
    if (ui.loginModal.hidden) return;
    ui.loginModal.hidden = true;
    ui.loginPassword.value = '';
    ui.loginPassword2.value = '';
    ui.loginEmail.value = '';
    setLoginError('');
    setForgotError('');
    setError(ui.forgotSuccess, '');
    if (!ui.passwordModal.hidden) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
      if (lastFocusedBeforeModal && typeof lastFocusedBeforeModal.focus === 'function') {
        lastFocusedBeforeModal.focus();
      }
      lastFocusedBeforeModal = null;
    }
  }
  function showForgotForm() {
    ui.tabs.hidden = true;
    ui.loginForm.hidden = true;
    ui.forgotOpen.hidden = true;
    ui.forgotForm.hidden = false;
    ui.loginLabel.textContent = 'Восстановление доступа';
    ui.loginTitle.textContent = 'Забыли пароль?';
    ui.loginLead.textContent = 'Укажи ник — если у аккаунта есть почта, восстановление придёт на неё.';
    setLoginError('');
    setForgotError('');
    setError(ui.forgotSuccess, '');
    ui.forgotNick.value = ui.loginNick.value.trim();
    requestAnimationFrame(function () { ui.forgotNick.focus(); });
  }
  function backToLogin() {
    setAuthMode(authMode);
    setForgotError('');
    setError(ui.forgotSuccess, '');
    requestAnimationFrame(function () { ui.loginNick.focus(); });
  }
  async function submitAuth(e) {
    if (e) e.preventDefault();
    setLoginError('');
    const nick = ui.loginNick.value.trim();
    const password = ui.loginPassword.value;
    if (!nick) {
      setLoginError('Введи ник.');
      ui.loginNick.focus();
      return;
    }
    if (nick.length < NICK_MIN || nick.length > NICK_MAX) {
      setLoginError('Ник должен быть от 2 до 24 символов.');
      ui.loginNick.focus();
      return;
    }
    if (window.__RP_FILTER && window.__RP_FILTER.isBadText(nick)) {
      setLoginError('Ник содержит недопустимые слова.');
      ui.loginNick.focus();
      return;
    }
    if (!password) {
      setLoginError('Введи пароль.');
      ui.loginPassword.focus();
      return;
    }
    if (authMode === 'register') {
      if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
        setLoginError('Пароль должен быть от 6 до 100 символов.');
        ui.loginPassword.focus();
        return;
      }
      if (ui.loginPassword2.value !== password) {
        setLoginError('Пароли не совпадают.');
        ui.loginPassword2.focus();
        return;
      }
      const email = ui.loginEmail.value.trim();
      if (email && (email.indexOf('@') < 0 || email.indexOf('.') < 0 || email.indexOf(' ') >= 0)) {
        setLoginError('Некорректный e-mail.');
        ui.loginEmail.focus();
        return;
      }
    }
    ui.loginSubmit.disabled = true;
    ui.loginSubmit.textContent = authMode === 'register' ? 'Регистрирую…' : 'Вхожу…';
    try {
      if (authMode === 'register') {
        const data = await ForumApi.register({ nick: nick, password: password, email: ui.loginEmail.value.trim() });
        applyAuthResult(data, 'Аккаунт создан — добро пожаловать, ' + data.user.nick + '!');
      } else {
        const data = await ForumApi.login({ nick: nick, password: password });
        applyAuthResult(data, 'Добро пожаловать, ' + data.user.nick + '!');
      }
    } catch (err) {
      let msg = (err && err.message) || 'Не удалось выполнить вход. Попробуй ещё раз.';
      if (authMode === 'login' && err && err.status === 401) {
        msg = 'Неверный ник или пароль';
      }
      setLoginError(msg);
      if (authMode === 'login' && err && err.status === 401) ui.loginPassword.focus();
    } finally {
      ui.loginSubmit.disabled = false;
      updateAuthSubmitLabel();
    }
  }
  async function submitForgot(e) {
    if (e) e.preventDefault();
    setForgotError('');
    setError(ui.forgotSuccess, '');
    const nick = ui.forgotNick.value.trim();
    if (!nick) {
      setForgotError('Введи ник.');
      ui.forgotNick.focus();
      return;
    }
    ui.forgotSubmit.disabled = true;
    ui.forgotSubmit.textContent = 'Отправляю…';
    try {
      await ForumApi.recover({ nick: nick });
      setForgotError('');
      ui.forgotSuccess.textContent = FORGOT_OK;
      ui.forgotSuccess.hidden = false;
    } catch (err) {
      setForgotError((err && err.message) || 'Не удалось отправить запрос. Попробуй ещё раз.');
    } finally {
      ui.forgotSubmit.disabled = false;
      ui.forgotSubmit.textContent = 'Восстановить';
    }
  }

  /* ===== Смена пароля ===== */
  function openPasswordModal() {
    if (!currentUser) {
      openLoginModal('login');
      return;
    }
    lastFocusedBeforeModal = document.activeElement;
    ui.oldPassword.value = '';
    ui.newPassword.value = '';
    ui.newPassword2.value = '';
    setPasswordError('');
    ui.passwordModal.hidden = false;
    ui.loginModal.hidden = true;
    document.body.style.overflow = 'hidden';
    requestAnimationFrame(function () { ui.oldPassword.focus(); });
  }
  function closePasswordModal() {
    if (ui.passwordModal.hidden) return;
    ui.passwordModal.hidden = true;
    ui.oldPassword.value = '';
    ui.newPassword.value = '';
    ui.newPassword2.value = '';
    setPasswordError('');
    if (!ui.loginModal.hidden) {
      document.body.style.overflow = 'hidden';
      return;
    }
    document.body.style.overflow = '';
    if (lastFocusedBeforeModal && typeof lastFocusedBeforeModal.focus === 'function') {
      lastFocusedBeforeModal.focus();
    }
    lastFocusedBeforeModal = null;
  }
  async function submitChangePassword(e) {
    if (e) e.preventDefault();
    setPasswordError('');
    if (!currentUser) {
      closePasswordModal();
      openLoginModal('login');
      return;
    }
    const oldPassword = ui.oldPassword.value;
    const newPassword = ui.newPassword.value;
    const newPassword2 = ui.newPassword2.value;
    if (!oldPassword) {
      setPasswordError('Введи старый пароль.');
      ui.oldPassword.focus();
      return;
    }
    if (newPassword.length < PASSWORD_MIN || newPassword.length > PASSWORD_MAX) {
      setPasswordError('Пароль должен быть от 6 до 100 символов.');
      ui.newPassword.focus();
      return;
    }
    if (newPassword !== newPassword2) {
      setPasswordError('Пароли не совпадают.');
      ui.newPassword2.focus();
      return;
    }
    ui.passwordSubmit.disabled = true;
    ui.passwordSubmit.textContent = 'Меняю…';
    try {
      await ForumApi.changePassword({ oldPassword: oldPassword, newPassword: newPassword });
      closePasswordModal();
      showToast('Пароль изменён.');
    } catch (err) {
      if (err && err.status === 401) {
        closePasswordModal();
        handleUnauthorized(err);
      } else {
        setPasswordError((err && err.message) || 'Не удалось сменить пароль. Попробуй ещё раз.');
      }
    } finally {
      ui.passwordSubmit.disabled = false;
      ui.passwordSubmit.textContent = 'Сменить пароль';
    }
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
      if (handleUnauthorized(err)) {
        setSendError(err.message || 'Сессия истекла — войди заново');
      } else {
        setSendError((err && err.message) || 'Не удалось отправить сообщение. Попробуй ещё раз.');
      }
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
      if (!handleUnauthorized(err)) {
        showToast((err && err.message) || 'Не удалось поставить реакцию.', true);
      }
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
      if (!handleUnauthorized(err)) {
        showToast((err && err.message) || 'Не удалось удалить сообщение.', true);
      }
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

    ui.loginOpen.addEventListener('click', function () { openLoginModal('login'); });
    ui.loginClose.addEventListener('click', closeLoginModal);
    ui.loginModal.addEventListener('click', function (e) {
      if (e.target === ui.loginModal) closeLoginModal();
    });
    ui.authTabLogin.addEventListener('click', function () { setAuthMode('login'); });
    ui.authTabRegister.addEventListener('click', function () { setAuthMode('register'); });
    ui.loginForm.addEventListener('submit', submitAuth);
    ui.loginNick.addEventListener('input', function () { setLoginError(''); });
    ui.loginPassword.addEventListener('input', function () { setLoginError(''); });
    ui.loginPassword2.addEventListener('input', function () { setLoginError(''); });
    ui.loginEmail.addEventListener('input', function () { setLoginError(''); });
    ui.forgotOpen.addEventListener('click', showForgotForm);
    ui.forgotBack.addEventListener('click', backToLogin);
    ui.forgotForm.addEventListener('submit', submitForgot);
    ui.forgotNick.addEventListener('input', function () {
      setForgotError('');
      setError(ui.forgotSuccess, '');
    });

    ui.changePasswordBtn.addEventListener('click', openPasswordModal);
    ui.passwordClose.addEventListener('click', closePasswordModal);
    ui.passwordModal.addEventListener('click', function (e) {
      if (e.target === ui.passwordModal) closePasswordModal();
    });
    ui.passwordForm.addEventListener('submit', submitChangePassword);
    ui.oldPassword.addEventListener('input', function () { setPasswordError(''); });
    ui.newPassword.addEventListener('input', function () { setPasswordError(''); });
    ui.newPassword2.addEventListener('input', function () { setPasswordError(''); });

    ui.logoutBtn.addEventListener('click', logout);

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (!ui.passwordModal.hidden) closePasswordModal();
        else if (!ui.loginModal.hidden) closeLoginModal();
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
    ui.changePasswordBtn = $('change-password-btn');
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
    ui.loginLabel = $('login-label');
    ui.loginTitle = $('login-title');
    ui.loginLead = $('login-lead');
    ui.tabs = document.querySelector('.f-auth-tabs');
    ui.authTabLogin = $('auth-tab-login');
    ui.authTabRegister = $('auth-tab-register');
    ui.loginForm = $('login-form');
    ui.loginNick = $('login-nick');
    ui.loginPassword = $('login-password');
    ui.loginPassword2 = $('login-password2');
    ui.loginEmail = $('login-email');
    ui.registerFields = $('register-fields');
    ui.loginHint = $('login-hint');
    ui.loginError = $('login-error');
    ui.loginSubmit = $('login-submit');
    ui.forgotOpen = $('forgot-open');
    ui.forgotForm = $('forgot-form');
    ui.forgotNick = $('forgot-nick');
    ui.forgotError = $('forgot-error');
    ui.forgotSuccess = $('forgot-success');
    ui.forgotSubmit = $('forgot-submit');
    ui.forgotBack = $('forgot-back');

    ui.passwordModal = $('password-modal');
    ui.passwordClose = $('password-close');
    ui.passwordForm = $('password-form');
    ui.oldPassword = $('old-password');
    ui.newPassword = $('new-password');
    ui.newPassword2 = $('new-password2');
    ui.passwordError = $('password-error');
    ui.passwordSubmit = $('password-submit');

    ui.toast = $('toast');
  }

  function init() {
    cacheDom();
    applyTheme(readRaw(KEYS.theme) === 'light' ? 'light' : 'dark', false);
    applyRules(readRaw(KEYS.rules) === '1', false);
    updateUserUI();
    updateCounter();
    updateReplyPreview();
    bindEvents();
    restoreSession();
    refreshMessages({ forceScroll: true });
  }

  init();
})();
