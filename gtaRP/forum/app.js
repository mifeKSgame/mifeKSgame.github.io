(function () {
  'use strict';

  const KEYS = {
    nick: 'forum_nick_v1',
    theme: 'forum_theme_v1',
    rules: 'forum_rules_v1',
    branch: 'forum_branch_v1'
  };
  const NICK_MIN = 2;
  const NICK_MAX = 24;
  const PASSWORD_MIN = 6;
  const PASSWORD_MAX = 100;
  const POLL_MS = 4000;
  const MAX_PHOTO = 1572864;
  const FORGOT_OK = 'Если такой ник есть и у него указана почта, восстановление придёт на неё';
  const EMOJI_TITLES = { '👍': 'Круто', '❤️': 'Нравится', '🔥': 'Огонь', '😂': 'Смешно' };
  const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const VERIFIED_PATH =
    '<svg viewBox="0 0 24 24" aria-hidden="true">' +
    '<path d="M12 2.2 14.6 4l3.1-.1.8 3 2.5 1.8-1.2 2.9 1.2 2.9-2.5 1.8-.8 3-3.1-.1L12 21.8 9.4 20l-3.1.1-.8-3-2.5-1.8L4.2 12 3 9.1l2.5-1.8.8-3 3.1.1L12 2.2Z" fill="#6FE7FF"/>' +
    '<path d="m7.6 12.1 2.9 2.9 5.9-6" fill="none" stroke="#0A0D14" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>' +
    '</svg>';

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

  let branches = [];
  let currentBranch = 'general';
  let chatFullscreen = false;

  let applicationsLoaded = false;
  let friends = [];
  let friendRequests = { incoming: [], outgoing: [] };
  let searchResults = [];
  let friendsLoaded = false;

  let groups = [];
  let activeGroupId = '';
  let groupMessages = [];
  let groupMessagesSig = '';
  let groupDraftPhoto = '';
  let groupSending = false;

  let adminUsersCache = [];
  let adminAppsCache = [];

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
  function roleNorm(role, nick) {
    if (ForumApi.isAdminNick(nick) || role === 'admin') return 'admin';
    if (role === 'editor' || ForumApi.isEditorNick(nick)) return 'editor';
    return 'user';
  }
  function roleLabel(role) {
    if (role === 'admin') return 'Админ';
    if (role === 'editor') return 'Редактор';
    return 'Пользователь';
  }
  function isAdminUser(user) { return !!(user && roleNorm(user.role, user.nick) === 'admin'); }
  function isEditorUser(user) {
    return !!(user && (roleNorm(user.role, user.nick) === 'admin' || roleNorm(user.role, user.nick) === 'editor'));
  }
  function isEditorMessage(msg) {
    return !!(msg && (msg.role === 'admin' || msg.role === 'editor' ||
      ForumApi.isAdminNick(msg.nick) || ForumApi.isEditorNick(msg.nick)));
  }
  function normalizeAuthUser(user) {
    if (!user || !user.nick) return null;
    const nick = String(user.nick).trim();
    if (!nick) return null;
    return { nick: nick, role: roleNorm(user.role, nick), email: String(user.email || '') };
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
  function verifiedSvg(role) {
    const label = role === 'admin' ? 'Администратор сообщества' : 'Редактор сообщества';
    return '<span class="f-verified verified" data-verified="true" title="' + label + '" aria-label="' + label + '">' + VERIFIED_PATH + '</span>';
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
    if (!text) { el.hidden = true; el.textContent = ''; return; }
    el.textContent = text;
    el.hidden = false;
  }
  function setSendError(text) { setError(ui.sendError, text); }
  function setLoginError(text) { setError(ui.loginError, text); }
  function setForgotError(text) { setError(ui.forgotError, text); }
  function setPasswordError(text) { setError(ui.passwordError, text); }

  /* ===== Сессия и аккаунт ===== */
  function updateAdminVisibility() {
    const admin = !!(currentUser && isAdminUser(currentUser));
    document.querySelectorAll('[data-admin-only]').forEach(function (el) {
      if (el.id === 'admin-panel') {
        el.hidden = !admin;
      } else {
        el.hidden = !admin;
      }
    });
    if (!admin) {
      adminUsersCache = [];
      adminAppsCache = [];
      renderAdminUsers();
      renderAdminApplications();
    }
  }
  function updateUserUI() {
    const logged = !!currentUser;
    ui.loginOpen.hidden = logged;
    ui.userChip.hidden = !logged;
    if (logged) {
      ui.userName.textContent = currentUser.nick;
      ui.userAvatar.textContent = initialOf(currentUser.nick);
      ui.userRole.textContent = roleLabel(currentUser.role);
      ui.userRole.dataset.role = currentUser.role;
      ui.userRole.hidden = false;
      ui.userVerified.hidden = !isEditorUser(currentUser);
      ui.userVerified.title = isAdminUser(currentUser) ? 'Администратор сообщества' : 'Редактор сообщества';
      ui.userName.title = currentUser.role === 'admin' ? 'Администратор форума' :
        (currentUser.role === 'editor' ? 'Редактор форума' : 'Твой ник на форуме');
    } else {
      ui.userName.textContent = '';
      ui.userAvatar.textContent = '?';
      ui.userRole.textContent = '';
      ui.userRole.hidden = true;
      ui.userVerified.hidden = true;
    }
    ui.appNick.value = logged ? currentUser.nick : '';
    ui.composerHint.hidden = logged;
    ui.branchHint.hidden = logged;
    ui.friendsHint.hidden = logged;
    ui.groupsHint.hidden = logged;
    ui.input.placeholder = logged ? branchPlaceholder() : 'Войди, чтобы написать сообщение…';
    updateAdminVisibility();
    updateChatHeader();
    renderBranches();
    renderFriends();
    renderGroups();
  }
  function branchPlaceholder() {
    const branch = branches.find(function (b) { return b.id === currentBranch; });
    const name = branch ? branch.name : 'Общий чат';
    if (currentBranch === 'general') return 'Написать в общий чат…';
    return 'Написать в ветку «' + name + '»…';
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
    loadFriendsData();
    loadGroups();
    if (isAdminUser(currentUser)) loadAdminPanel();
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
    activeGroupId = '';
    groupMessages = [];
    groupDraftPhoto = '';
    groups = [];
    friends = [];
    friendRequests = { incoming: [], outgoing: [] };
    searchResults = [];
    friendsLoaded = false;
    adminUsersCache = [];
    adminAppsCache = [];
    updateUserUI();
    renderMessages();
    renderFriendSearch();
    renderGroups();
    renderGroupChat();
    renderAdminUsers();
    renderAdminApplications();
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
    activeGroupId = '';
    groupMessages = [];
    updateUserUI();
    renderMessages();
    renderFriendSearch();
    renderGroups();
    renderGroupChat();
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
      loadFriendsData();
      loadGroups();
      if (isAdminUser(currentUser)) loadAdminPanel();
      if (isEditorUser(currentUser)) {
        showToast((isAdminUser(currentUser) ? 'Администратор ' : 'Редактор ') + currentUser.nick + ' на связи — галочка активна.');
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
          currentUser = { nick: cached, role: roleNorm('', cached), email: '' };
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
      if (lastFocusedBeforeModal && typeof lastFocusedBeforeModal.focus === 'function') lastFocusedBeforeModal.focus();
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
      if (authMode === 'login' && err && err.status === 401) msg = 'Неверный ник или пароль';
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
    if (!currentUser) { openLoginModal('login'); return; }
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
    if (!ui.loginModal.hidden) { document.body.style.overflow = 'hidden'; return; }
    if (!chatFullscreen) document.body.style.overflow = '';
    if (lastFocusedBeforeModal && typeof lastFocusedBeforeModal.focus === 'function') lastFocusedBeforeModal.focus();
    lastFocusedBeforeModal = null;
  }
  async function submitChangePassword(e) {
    if (e) e.preventDefault();
    setPasswordError('');
    if (!currentUser) { closePasswordModal(); openLoginModal('login'); return; }
    const oldPassword = ui.oldPassword.value;
    const newPassword = ui.newPassword.value;
    const newPassword2 = ui.newPassword2.value;
    if (!oldPassword) { setPasswordError('Введи старый пароль.'); ui.oldPassword.focus(); return; }
    if (newPassword.length < PASSWORD_MIN || newPassword.length > PASSWORD_MAX) {
      setPasswordError('Пароль должен быть от 6 до 100 символов.'); ui.newPassword.focus(); return;
    }
    if (newPassword !== newPassword2) {
      setPasswordError('Пароли не совпадают.'); ui.newPassword2.focus(); return;
    }
    ui.passwordSubmit.disabled = true;
    ui.passwordSubmit.textContent = 'Меняю…';
    try {
      await ForumApi.changePassword({ oldPassword: oldPassword, newPassword: newPassword });
      closePasswordModal();
      showToast('Пароль изменён.');
    } catch (err) {
      if (err && err.status === 401) { closePasswordModal(); handleUnauthorized(err); }
      else setPasswordError((err && err.message) || 'Не удалось сменить пароль. Попробуй ещё раз.');
    } finally {
      ui.passwordSubmit.disabled = false;
      ui.passwordSubmit.textContent = 'Сменить пароль';
    }
  }

  /* ===== Ветки ===== */
  async function loadBranches(preferredId) {
    let list;
    try {
      list = await ForumApi.listBranches();
    } catch (err) {
      showNotice((err && err.message) || 'Не удалось загрузить ветки. Попробуй обновить страницу позже.');
      if (!branches.length) {
        list = [{ id: 'general', name: 'Общий чат', createdBy: 'system', createdAt: '' }];
      } else {
        list = branches;
      }
    }
    branches = Array.isArray(list) && list.length ? list : [{ id: 'general', name: 'Общий чат', createdBy: 'system', createdAt: '' }];
    if (!branches.some(function (b) { return b.id === 'general'; })) {
      branches.unshift({ id: 'general', name: 'Общий чат', createdBy: 'system', createdAt: '' });
    }
    let wanted = preferredId || currentBranch || readRaw(KEYS.branch) || 'general';
    if (!branches.some(function (b) { return b.id === wanted; })) wanted = 'general';
    const changed = wanted !== currentBranch;
    currentBranch = wanted;
    writeRaw(KEYS.branch, currentBranch);
    renderBranches();
    updateChatHeader();
    return changed;
  }
  function updateChatHeader() {
    if (!ui.chatTitle) return;
    const branch = branches.find(function (b) { return b.id === currentBranch; });
    const name = branch ? branch.name : 'Общий чат';
    ui.chatTitle.textContent = name;
    if (ui.input) ui.input.placeholder = currentUser ? branchPlaceholder() : 'Войди, чтобы написать сообщение…';
  }
  function renderBranches() {
    if (!ui.branchList) return;
    const admin = !!(currentUser && isAdminUser(currentUser));
    if (!branches.length) {
      ui.branchList.innerHTML = '<div class="f-empty f-empty-sm"><span>Веток пока нет.</span></div>';
      return;
    }
    ui.branchList.innerHTML = branches.map(function (b) {
      const active = b.id === currentBranch;
      const del = admin && b.id !== 'general'
        ? '<button type="button" class="f-branch-del" data-action="delete-branch" data-id="' + esc(b.id) + '" title="Удалить ветку" aria-label="Удалить ветку ' + esc(b.name) + '">Удалить</button>'
        : '';
      return (
        '<div class="f-branch-item' + (active ? ' is-active' : '') + '" role="listitem">' +
          '<button type="button" class="f-branch-btn" data-action="select-branch" data-id="' + esc(b.id) + '" aria-pressed="' + (active ? 'true' : 'false') + '">' +
            '<span class="f-branch-name">' + esc(b.name) + '</span>' +
            (b.id === 'general' ? '<span class="f-branch-tag">общий</span>' : '') +
          '</button>' + del +
        '</div>'
      );
    }).join('');
  }
  async function selectBranch(branchId) {
    if (!branchId || !branches.some(function (b) { return b.id === branchId; })) return;
    if (branchId === currentBranch) {
      renderBranches();
      updateChatHeader();
      return;
    }
    currentBranch = branchId;
    writeRaw(KEYS.branch, currentBranch);
    clearReply();
    messages = [];
    lastMessagesSig = '';
    updateChatHeader();
    renderBranches();
    await refreshMessages({ forceScroll: true });
  }
  async function submitBranch(e) {
    if (e) e.preventDefault();
    setError(ui.branchError, '');
    if (!requireLogin('Войди, чтобы создать ветку.')) return;
    const name = ui.branchName.value.trim();
    if (!name) { setError(ui.branchError, 'Название ветки не может быть пустым.'); ui.branchName.focus(); return; }
    if (name.length > 60) { setError(ui.branchError, 'Название ветки слишком длинное — максимум 60 символов.'); ui.branchName.focus(); return; }
    if (window.__RP_FILTER && window.__RP_FILTER.isBadText(name)) {
      setError(ui.branchError, 'Название содержит недопустимые слова.'); ui.branchName.focus(); return;
    }
    ui.branchSubmit.disabled = true;
    ui.branchSubmit.textContent = 'Создаю…';
    try {
      const branch = await ForumApi.createBranch({ name: name });
      ui.branchName.value = '';
      await loadBranches(branch.id);
      currentBranch = branch.id;
      writeRaw(KEYS.branch, currentBranch);
      messages = [];
      lastMessagesSig = '';
      renderBranches();
      updateChatHeader();
      await refreshMessages({ forceScroll: true });
      showToast('Ветка создана.');
    } catch (err) {
      if (!handleUnauthorized(err)) setError(ui.branchError, (err && err.message) || 'Не удалось создать ветку. Попробуй ещё раз.');
    } finally {
      ui.branchSubmit.disabled = false;
      ui.branchSubmit.textContent = 'Создать ветку';
    }
  }
  async function handleDeleteBranch(branchId) {
    if (!currentUser || !isAdminUser(currentUser)) {
      showToast('Удалять ветки может только администратор.', true);
      return;
    }
    const branch = branches.find(function (b) { return b.id === branchId; });
    if (!branch) return;
    try {
      await ForumApi.deleteBranch(branchId);
      const wasActive = currentBranch === branchId;
      if (wasActive) { currentBranch = 'general'; messages = []; lastMessagesSig = ''; }
      await loadBranches(currentBranch);
      if (wasActive) await refreshMessages({ forceScroll: true });
      showToast('Ветка удалена.');
    } catch (err) {
      if (!handleUnauthorized(err)) showToast((err && err.message) || 'Не удалось удалить ветку.', true);
    }
  }

  /* ===== Полноэкранный чат ===== */
  function setChatFullscreen(on) {
    chatFullscreen = !!on;
    if (ui.chat) ui.chat.classList.toggle('is-fullscreen', chatFullscreen);
    document.body.classList.toggle('is-chat-fullscreen', chatFullscreen);
    if (ui.chatExpandBtn) {
      ui.chatExpandBtn.textContent = chatFullscreen ? 'Свернуть' : 'Развернуть';
      ui.chatExpandBtn.setAttribute('aria-pressed', chatFullscreen ? 'true' : 'false');
    }
    if (ui.chatBackBtn) ui.chatBackBtn.hidden = !chatFullscreen;
    if (chatFullscreen) {
      document.body.style.overflow = 'hidden';
      if (ui.input && currentUser) ui.input.focus();
    } else {
      if (ui.loginModal.hidden && ui.passwordModal.hidden) document.body.style.overflow = '';
    }
  }
  function backToBranchesList() {
    setChatFullscreen(false);
    if (ui.branchesSection) ui.branchesSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const activeBtn = ui.branchList ? ui.branchList.querySelector('.f-branch-btn.is-active') || ui.branchList.querySelector('.f-branch-btn') : null;
    if (activeBtn) activeBtn.focus();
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
    replyTarget = { id: msg.id, nick: msg.nick, text: quote.length > 160 ? quote.slice(0, 157) + '…' : quote };
    updateReplyPreview();
    ui.input.focus();
  }
  function clearReply() {
    replyTarget = null;
    updateReplyPreview();
  }

  async function refreshMessages(options) {
    const opts = options || {};
    const requestedBranch = currentBranch;
    try {
      const result = await ForumApi.listMessages({ branch: requestedBranch });
      if (requestedBranch !== currentBranch) return;
      messages = Array.isArray(result.messages) ? result.messages : [];
      const nextOnline = Number(result.online);
      onlineCount = Number.isFinite(nextOnline) ? nextOnline : onlineCount;
      ui.onlineCount.textContent = String(onlineCount);
      hideNotice();
      renderMessages({ forceScroll: !!opts.forceScroll });
    } catch (err) {
      if (requestedBranch !== currentBranch) return;
      if (!opts.silent) {
        showNotice((err && err.message) || 'Не удалось загрузить сообщения. Попробуй обновить страницу позже.');
      }
      if (err && err.status === 404) {
        await loadBranches('general');
        refreshMessages({ forceScroll: true });
        return;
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

  function renderMessageRole(role, nick) {
    const norm = roleNorm(role, nick);
    if (norm === 'admin') return verifiedSvg('admin') + '<span class="f-msg-badge f-msg-badge-admin">' + roleLabel('admin') + '</span>';
    if (norm === 'editor') return verifiedSvg('editor') + '<span class="f-msg-badge">' + roleLabel('editor') + '</span>';
    return '';
  }
  function renderMessageHtml(msg) {
    const editor = isEditorMessage(msg);
    const own = !!(currentUser && currentUser.nick.toLowerCase() === String(msg.nick).toLowerCase());
    const canDelete = !!currentUser && (isEditorUser(currentUser) || own);
    const reply = msg.replyTo
      ? '<span class="f-msg-quote"><b>@' + esc(msg.replyTo.nick) + '</b>' + esc(msg.replyTo.text) + '</span>'
      : '';
    return (
      '<article class="f-msg' + (editor ? ' is-editor' : '') + (own ? ' own' : '') + (msg.role === 'admin' ? ' is-admin' : '') + '" data-id="' + esc(msg.id) + '">' +
        '<div class="f-msg-avatar" aria-hidden="true">' + esc(initialOf(msg.nick)) + '</div>' +
        '<div class="f-msg-main">' +
          '<div class="f-msg-head">' +
            '<span class="f-msg-nick">' + esc(msg.nick) + '</span>' +
            renderMessageRole(msg.role, msg.nick) +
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
      o: onlineCount,
      b: currentBranch
    });
    if (sig === lastMessagesSig && !opts.forceScroll) return;
    const prevScroll = ui.messages.scrollTop;
    const wasNearBottom = ui.messages.scrollHeight - ui.messages.scrollTop - ui.messages.clientHeight < 90;
    if (!messages.length) {
      const branch = branches.find(function (b) { return b.id === currentBranch; });
      const name = branch ? branch.name : 'общий чат';
      ui.messages.innerHTML = '<div class="f-empty"><strong>Пока тихо</strong><span>Напиши первое сообщение в ветку «' + esc(name) + '».</span></div>';
    } else {
      ui.messages.innerHTML = messages.map(renderMessageHtml).join('');
    }
    lastMessagesSig = sig;
    if (opts.forceScroll || wasNearBottom) ui.messages.scrollTop = ui.messages.scrollHeight;
    else ui.messages.scrollTop = prevScroll;
  }

  async function handleSend() {
    setSendError('');
    if (!currentUser) { requireLogin('Войди, чтобы писать в чат.'); return; }
    if (sending) return;
    const rawText = ui.input.value;
    const text = rawText.trim();
    if (!text) { setSendError('Сообщение не может быть пустым.'); ui.input.focus(); return; }
    if (rawText.length > ForumApi.MAX_MESSAGE) {
      setSendError('Сообщение слишком длинное — максимум ' + ForumApi.MAX_MESSAGE + ' символов.'); return;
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
        nick: currentUser.nick, role: currentUser.role, text: text, branch: currentBranch,
        replyTo: replyTarget ? { id: replyTarget.id, nick: replyTarget.nick, text: replyTarget.text } : null
      });
      ui.input.value = '';
      updateCounter();
      clearReply();
      sending = false;
      ui.sendBtn.disabled = false;
      ui.sendBtn.textContent = 'Отправить';
      await refreshMessages({ forceScroll: true });
      showToast('Сообщение отправлено.');
    } catch (err) {
      if (handleUnauthorized(err)) setSendError(err.message || 'Сессия истекла — войди заново');
      else setSendError((err && err.message) || 'Не удалось отправить сообщение. Попробуй ещё раз.');
    } finally {
      sending = false;
      ui.sendBtn.disabled = false;
      ui.sendBtn.textContent = 'Отправить';
    }
  }

  async function handleReact(messageId, emoji) {
    if (!requireLogin('Войди, чтобы ставить реакции.')) return;
    try {
      await ForumApi.react({ messageId: messageId, emoji: emoji });
      await refreshMessages({ silent: true });
    } catch (err) {
      if (!handleUnauthorized(err)) showToast((err && err.message) || 'Не удалось поставить реакцию.', true);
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
      if (!handleUnauthorized(err)) showToast((err && err.message) || 'Не удалось удалить сообщение.', true);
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
    if (action === 'react') handleReact(id, btn.getAttribute('data-emoji'));
    else if (action === 'reply') {
      if (!requireLogin('Войди, чтобы отвечать в чате.')) return;
      const msg = messages.find(function (m) { return m.id === id; });
      if (msg) setReply(msg);
    } else if (action === 'delete') handleDelete(id);
  }

  /* ===== Заявки администрации ===== */
  async function submitApplication(e) {
    if (e) e.preventDefault();
    setError(ui.appError, '');
    if (!requireLogin('Войди, чтобы отправить заявку администрации.')) return;
    const title = ui.appTitle.value.trim();
    const text = ui.appText.value.trim();
    if (!title) { setError(ui.appError, 'Укажи заголовок заявки.'); ui.appTitle.focus(); return; }
    if (title.length > 120) { setError(ui.appError, 'Заголовок слишком длинный — максимум 120 символов.'); ui.appTitle.focus(); return; }
    if (!text) { setError(ui.appError, 'Опиши суть заявки.'); ui.appText.focus(); return; }
    if (text.length > 1000) { setError(ui.appError, 'Текст заявки слишком длинный — максимум 1000 символов.'); ui.appText.focus(); return; }
    if (window.__RP_FILTER && (window.__RP_FILTER.isBadText(title) || window.__RP_FILTER.isBadText(text))) {
      setError(ui.appError, 'Заявка содержит недопустимые слова.'); return;
    }
    ui.appSubmit.disabled = true;
    ui.appSubmit.textContent = 'Отправляю…';
    try {
      await ForumApi.createApplication({ title: title, text: text });
      ui.appTitle.value = '';
      ui.appText.value = '';
      ui.appNick.value = currentUser.nick;
      applicationsLoaded = true;
      showToast('Заявка отправлена администрации.');
      if (isAdminUser(currentUser)) loadAdminPanel();
    } catch (err) {
      if (!handleUnauthorized(err)) setError(ui.appError, (err && err.message) || 'Не удалось отправить заявку. Попробуй ещё раз.');
    } finally {
      ui.appSubmit.disabled = false;
      ui.appSubmit.textContent = 'Отправить заявку';
    }
  }

  /* ===== Друзья ===== */
  function setFriendError(text) { setError(ui.friendError, text); }
  function renderFriends() {
    if (!ui.friendsList) return;
    if (!currentUser) {
      ui.friendRequests.innerHTML = '<div class="f-list-empty">Войди, чтобы увидеть заявки в друзья.</div>';
      ui.friendsList.innerHTML = '<div class="f-list-empty">Войди, чтобы увидеть своих друзей.</div>';
      ui.friendOutgoingWrap.hidden = true;
      ui.friendOutgoing.innerHTML = '';
      return;
    }
    const incoming = (friendRequests && friendRequests.incoming) || [];
    const outgoing = (friendRequests && friendRequests.outgoing) || [];
    if (!incoming.length) {
      ui.friendRequests.innerHTML = '<div class="f-list-empty">Входящих заявок нет.</div>';
    } else {
      ui.friendRequests.innerHTML = incoming.map(function (f) {
        return (
          '<div class="f-list-row" data-nick="' + esc(f.nick) + '">' +
            '<div class="f-list-main"><span class="f-list-avatar" aria-hidden="true">' + esc(initialOf(f.nick)) + '</span>' +
              '<span class="f-list-nick">' + esc(f.nick) + '</span>' +
              '<span class="f-role-tag">' + esc(roleLabel(roleNorm(f.role, f.nick))) + '</span></div>' +
            '<div class="f-list-actions">' +
              '<button type="button" class="f-btn f-btn-lime f-btn-sm" data-action="accept-friend" data-nick="' + esc(f.nick) + '">Принять</button>' +
              '<button type="button" class="f-btn f-btn-ghost f-btn-sm" data-action="reject-friend" data-nick="' + esc(f.nick) + '">Отклонить</button>' +
            '</div>' +
          '</div>'
        );
      }).join('');
    }
    if (!friends.length) {
      ui.friendsList.innerHTML = '<div class="f-list-empty">Пока нет друзей — найди пользователя по нику.</div>';
    } else {
      ui.friendsList.innerHTML = friends.map(function (f) {
        return (
          '<div class="f-list-row" data-nick="' + esc(f.nick) + '">' +
            '<div class="f-list-main"><span class="f-list-avatar" aria-hidden="true">' + esc(initialOf(f.nick)) + '</span>' +
              '<span class="f-list-nick">' + esc(f.nick) + '</span>' +
              '<span class="f-role-tag">' + esc(roleLabel(roleNorm(f.role, f.nick))) + '</span></div>' +
            '<div class="f-list-actions">' +
              '<button type="button" class="f-btn f-btn-ghost f-btn-sm" data-action="remove-friend" data-nick="' + esc(f.nick) + '">Удалить из друзей</button>' +
            '</div>' +
          '</div>'
        );
      }).join('');
    }
    ui.friendOutgoingWrap.hidden = !outgoing.length;
    ui.friendOutgoing.innerHTML = outgoing.map(function (f) {
      return '<div class="f-list-row"><div class="f-list-main"><span class="f-list-avatar" aria-hidden="true">' + esc(initialOf(f.nick)) + '</span><span class="f-list-nick">' + esc(f.nick) + '</span><span class="f-list-state">Заявка отправлена</span></div></div>';
    }).join('');
    renderFriendSearch();
  }
  function renderFriendSearch() {
    if (!ui.friendSearchResults) return;
    if (!currentUser) { ui.friendSearchResults.innerHTML = ''; return; }
    if (!searchResults.length) { ui.friendSearchResults.innerHTML = ''; return; }
    const meLow = currentUser.nick.toLowerCase();
    ui.friendSearchResults.innerHTML = searchResults.map(function (u) {
      const low = u.nick.toLowerCase();
      const isSelf = low === meLow;
      const isFriend = friends.some(function (f) { return f.nick.toLowerCase() === low; });
      const isOutgoing = ((friendRequests && friendRequests.outgoing) || []).some(function (f) { return f.nick.toLowerCase() === low; });
      const isIncoming = ((friendRequests && friendRequests.incoming) || []).some(function (f) { return f.nick.toLowerCase() === low; });
      let action = '';
      if (isSelf) action = '<span class="f-list-state">Это ты</span>';
      else if (isFriend) action = '<span class="f-list-state">В друзьях</span>';
      else if (isOutgoing) action = '<span class="f-list-state">Заявка отправлена</span>';
      else if (isIncoming) action = '<button type="button" class="f-btn f-btn-lime f-btn-sm" data-action="accept-friend" data-nick="' + esc(u.nick) + '">Принять заявку</button>';
      else action = '<button type="button" class="f-btn f-btn-lime f-btn-sm" data-action="add-friend" data-nick="' + esc(u.nick) + '">Добавить в друзья</button>';
      return (
        '<div class="f-list-row" data-nick="' + esc(u.nick) + '">' +
          '<div class="f-list-main"><span class="f-list-avatar" aria-hidden="true">' + esc(initialOf(u.nick)) + '</span>' +
            '<span class="f-list-nick">' + esc(u.nick) + '</span>' +
            '<span class="f-role-tag">' + esc(roleLabel(roleNorm(u.role, u.nick))) + '</span></div>' +
          '<div class="f-list-actions">' + action + '</div>' +
        '</div>'
      );
    }).join('');
  }
  async function loadFriendsData() {
    if (!currentUser) { friends = []; friendRequests = { incoming: [], outgoing: [] }; renderFriends(); return; }
    const nickAtStart = currentUser.nick;
    try {
      const results = await Promise.all([ForumApi.listFriends(), ForumApi.listFriendRequests()]);
      if (!currentUser || currentUser.nick !== nickAtStart) return;
      friends = Array.isArray(results[0]) ? results[0] : [];
      friendRequests = results[1] && typeof results[1] === 'object' ? results[1] : { incoming: [], outgoing: [] };
      friendsLoaded = true;
      setFriendError('');
      renderFriends();
    } catch (err) {
      if (!handleUnauthorized(err)) setFriendError((err && err.message) || 'Не удалось загрузить друзей.');
    }
  }
  async function searchUsers() {
    setFriendError('');
    if (!requireLogin('Войди, чтобы искать друзей.')) return;
    const q = ui.friendSearch.value.trim();
    if (!q) { setFriendError('Введи ник для поиска.'); ui.friendSearch.focus(); return; }
    ui.friendSearchBtn.disabled = true;
    try {
      searchResults = await ForumApi.searchUsers(q);
      if (!searchResults.length) {
        ui.friendSearchResults.innerHTML = '<div class="f-list-empty">Никого не нашёл по запросу «' + esc(q) + '».</div>';
      } else {
        renderFriendSearch();
      }
    } catch (err) {
      if (!handleUnauthorized(err)) setFriendError((err && err.message) || 'Не удалось выполнить поиск.');
    } finally {
      ui.friendSearchBtn.disabled = false;
    }
  }
  async function handleFriendAction(action, nick) {
    if (!requireLogin('Войди, чтобы управлять друзьями.')) return;
    try {
      if (action === 'add-friend') {
        await ForumApi.sendFriendRequest(nick);
        showToast('Заявка в друзья отправлена.');
      } else if (action === 'accept-friend') {
        await ForumApi.acceptFriendRequest(nick);
        showToast('Заявка в друзья принята.');
      } else if (action === 'reject-friend') {
        await ForumApi.rejectFriendRequest(nick);
        showToast('Заявка в друзья отклонена.');
      } else if (action === 'remove-friend') {
        await ForumApi.removeFriend(nick);
        showToast('Пользователь удалён из друзей.');
      }
      await loadFriendsData();
    } catch (err) {
      if (!handleUnauthorized(err)) showToast((err && err.message) || 'Не удалось выполнить действие.', true);
    }
  }
  function handleFriendsClick(e) {
    const btn = e.target.closest ? e.target.closest('button[data-action]') : null;
    if (!btn) return;
    const action = btn.getAttribute('data-action');
    if (['add-friend', 'accept-friend', 'reject-friend', 'remove-friend'].indexOf(action) < 0) return;
    const nick = btn.getAttribute('data-nick');
    if (nick) handleFriendAction(action, nick);
  }

  /* ===== Беседы ===== */
  function setGroupFormError(text) { setError(ui.groupFormError, text); }
  function setGroupChatError(text) { setError(ui.groupChatError, text); }
  function activeGroup() {
    return activeGroupId ? groups.find(function (g) { return g.id === activeGroupId; }) || null : null;
  }
  function renderGroups() {
    renderGroupsList();
    renderGroupChat();
  }
  function renderGroupsList() {
    if (!ui.groupsList) return;
    if (!currentUser) {
      ui.groupsList.innerHTML = '<div class="f-list-empty">Войди, чтобы увидеть свои беседы.</div>';
      return;
    }
    if (!groups.length) {
      ui.groupsList.innerHTML = '<div class="f-list-empty">Бесед пока нет — создай первую форму ниже.</div>';
      return;
    }
    ui.groupsList.innerHTML = groups.map(function (g) {
      const thumb = g.photo
        ? '<img class="f-group-thumb" src="' + esc(g.photo) + '" alt="" />'
        : '<span class="f-group-thumb f-group-thumb-fallback" aria-hidden="true">' + esc(initialOf(g.name)) + '</span>';
      const count = g.members.length;
      return (
        '<div class="f-group-item" data-id="' + esc(g.id) + '">' +
          thumb +
          '<div class="f-group-item-main">' +
            '<span class="f-group-item-name">' + esc(g.name) + '</span>' +
            '<span class="f-group-item-sub">' + (count === 1 ? '1 участник' : count + ' участников') + '</span>' +
          '</div>' +
          '<button type="button" class="f-btn f-btn-lime f-btn-sm" data-action="open-group" data-id="' + esc(g.id) + '">Открыть</button>' +
        '</div>'
      );
    }).join('');
  }
  function renderGroupChat() {
    if (!ui.groupChat) return;
    const group = activeGroup();
    if (!group) {
      ui.groupChat.hidden = true;
      ui.groupListWrap.hidden = false;
      renderGroupsList();
      return;
    }
    ui.groupListWrap.hidden = true;
    ui.groupChat.hidden = false;
    ui.groupChatTitle.textContent = group.name;
    ui.groupChatSub.textContent = 'Владелец: ' + group.owner + ' · ' + (group.members.length === 1 ? '1 участник' : group.members.length + ' участников');
    if (group.photo) {
      ui.groupChatPhoto.src = group.photo;
      ui.groupChatPhoto.hidden = false;
    } else {
      ui.groupChatPhoto.removeAttribute('src');
      ui.groupChatPhoto.hidden = true;
    }
    const canDelete = !!currentUser && (group.owner.toLowerCase() === currentUser.nick.toLowerCase() || isAdminUser(currentUser));
    ui.groupDeleteBtn.hidden = !canDelete;
    ui.groupMembersList.innerHTML = group.members.map(function (m) {
      const isOwner = m.toLowerCase() === group.owner.toLowerCase();
      const canRemove = !isOwner && !!currentUser;
      const self = currentUser && m.toLowerCase() === currentUser.nick.toLowerCase();
      return (
        '<div class="f-list-row" data-nick="' + esc(m) + '">' +
          '<div class="f-list-main"><span class="f-list-avatar" aria-hidden="true">' + esc(initialOf(m)) + '</span>' +
            '<span class="f-list-nick">' + esc(m) + '</span>' +
            (self ? '<span class="f-list-state">это ты</span>' : '') +
            (isOwner ? '<span class="f-role-tag">владелец</span>' : '') +
          '</div>' +
          '<div class="f-list-actions">' +
            (canRemove ? '<button type="button" class="f-btn f-btn-ghost f-btn-sm" data-action="remove-group-member" data-nick="' + esc(m) + '">Убрать</button>' : '') +
          '</div>' +
        '</div>'
      );
    }).join('');
    renderGroupMessages();
  }
  function renderGroupMessages(options) {
    const opts = options || {};
    if (!ui.groupMessages) return;
    const sig = JSON.stringify({
      g: activeGroupId, m: groupMessages,
      u: currentUser ? currentUser.nick + ':' + currentUser.role : ''
    });
    if (sig === groupMessagesSig && !opts.forceScroll) return;
    const prevScroll = ui.groupMessages.scrollTop;
    const wasNearBottom = ui.groupMessages.scrollHeight - ui.groupMessages.scrollTop - ui.groupMessages.clientHeight < 90;
    if (!groupMessages.length) {
      ui.groupMessages.innerHTML = '<div class="f-empty"><strong>Пока тихо</strong><span>Напиши первое сообщение в беседу.</span></div>';
    } else {
      ui.groupMessages.innerHTML = groupMessages.map(function (msg) {
        const own = !!(currentUser && currentUser.nick.toLowerCase() === msg.nick.toLowerCase());
        return (
          '<article class="f-msg' + (own ? ' own' : '') + (msg.role === 'admin' ? ' is-admin' : '') + '" data-id="' + esc(msg.id) + '">' +
            '<div class="f-msg-avatar" aria-hidden="true">' + esc(initialOf(msg.nick)) + '</div>' +
            '<div class="f-msg-main">' +
              '<div class="f-msg-head">' +
                '<span class="f-msg-nick">' + esc(msg.nick) + '</span>' +
                renderMessageRole(msg.role, msg.nick) +
                '<time class="f-msg-time" datetime="' + esc(msg.createdAt) + '">' + esc(formatTime(msg.createdAt)) + '</time>' +
              '</div>' +
              '<p class="f-msg-text">' + esc(msg.text) + '</p>' +
            '</div>' +
          '</article>'
        );
      }).join('');
    }
    groupMessagesSig = sig;
    if (opts.forceScroll || wasNearBottom) ui.groupMessages.scrollTop = ui.groupMessages.scrollHeight;
    else ui.groupMessages.scrollTop = prevScroll;
  }
  async function refreshGroupMessages(options) {
    const opts = options || {};
    const id = activeGroupId;
    if (!id || !currentUser) return;
    try {
      const list = await ForumApi.listGroupMessages(id);
      if (activeGroupId !== id) return;
      groupMessages = Array.isArray(list) ? list : [];
      setGroupChatError('');
      renderGroupMessages({ forceScroll: !!opts.forceScroll });
    } catch (err) {
      if (activeGroupId !== id) return;
      if (!handleUnauthorized(err)) {
        if (err && (err.status === 403 || err.status === 404)) {
          activeGroupId = '';
          groupMessages = [];
          groupMessagesSig = '';
          await loadGroups();
          showToast(err.status === 404 ? 'Беседа была удалена.' : 'Беседа больше недоступна.', true);
          return;
        }
        if (!opts.silent) setGroupChatError((err && err.message) || 'Не удалось загрузить сообщения беседы.');
      }
    }
  }
  async function pollGroupsSilent() {
    if (!currentUser || !activeGroupId) return;
    const id = activeGroupId;
    try {
      const list = await ForumApi.listGroups();
      if (!currentUser || !activeGroupId || activeGroupId !== id) return;
      groups = Array.isArray(list) ? list : [];
      if (!groups.some(function (g) { return g.id === id; })) {
        activeGroupId = '';
        groupMessages = [];
        groupMessagesSig = '';
        setGroupChatError('');
        renderGroupsList();
        renderGroupChat();
        showToast('Беседа была удалена.', true);
        return;
      }
      renderGroupsList();
      renderGroupChat();
      await refreshGroupMessages({ silent: true });
    } catch (err) {
      if (err && err.status === 401) handleUnauthorized(err);
    }
  }
  async function loadGroups(preferredId) {
    if (!currentUser) {
      groups = [];
      activeGroupId = '';
      groupMessages = [];
      groupMessagesSig = '';
      renderGroupsList();
      renderGroupChat();
      return;
    }
    const nickAtStart = currentUser.nick;
    try {
      const list = await ForumApi.listGroups();
      if (!currentUser || currentUser.nick !== nickAtStart) return;
      groups = Array.isArray(list) ? list : [];
      if (preferredId && groups.some(function (g) { return g.id === preferredId; })) activeGroupId = preferredId;
      if (activeGroupId && !groups.some(function (g) { return g.id === activeGroupId; })) activeGroupId = '';
      renderGroupsList();
      renderGroupChat();
      if (activeGroupId) await refreshGroupMessages({ forceScroll: true });
    } catch (err) {
      if (!handleUnauthorized(err)) {
        showToast((err && err.message) || 'Не удалось загрузить беседы.', true);
        renderGroupsList();
        renderGroupChat();
      }
    }
  }
  async function openGroup(groupId) {
    if (!requireLogin('Войди, чтобы открыть беседу.')) return;
    activeGroupId = groupId;
    groupMessages = [];
    groupMessagesSig = '';
    setGroupChatError('');
    renderGroupsList();
    renderGroupChat();
    await refreshGroupMessages({ forceScroll: true });
    if (ui.groupsSection) ui.groupsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (ui.groupMessageInput) ui.groupMessageInput.focus();
  }
  function backToGroupsList() {
    activeGroupId = '';
    groupMessages = [];
    groupMessagesSig = '';
    setGroupChatError('');
    setGroupFormError('');
    renderGroupsList();
    renderGroupChat();
  }
  function handleGroupPhotoChange() {
    setGroupFormError('');
    const file = ui.groupPhoto.files && ui.groupPhoto.files[0];
    if (!file) { clearGroupDraftPhoto(); return; }
    if (!/^image\//.test(file.type || '')) {
      setGroupFormError('Выбери изображение (JPG, PNG, WebP и т.п.).');
      ui.groupPhoto.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = function () {
      const dataUrl = String(reader.result || '');
      if (dataUrl.length > MAX_PHOTO) {
        setGroupFormError('Фото должно быть не больше 1,5 МБ.');
        ui.groupPhoto.value = '';
        clearGroupDraftPhoto();
        return;
      }
      groupDraftPhoto = dataUrl;
      ui.groupPhotoPreview.src = dataUrl;
      ui.groupPhotoPreviewWrap.hidden = false;
    };
    reader.onerror = function () {
      setGroupFormError('Не удалось прочитать файл фото.');
      ui.groupPhoto.value = '';
    };
    reader.readAsDataURL(file);
  }
  function clearGroupDraftPhoto() {
    groupDraftPhoto = '';
    if (ui.groupPhoto) ui.groupPhoto.value = '';
    if (ui.groupPhotoPreview) ui.groupPhotoPreview.removeAttribute('src');
    if (ui.groupPhotoPreviewWrap) ui.groupPhotoPreviewWrap.hidden = true;
  }
  async function submitGroup(e) {
    if (e) e.preventDefault();
    setGroupFormError('');
    if (!requireLogin('Войди, чтобы создать беседу.')) return;
    const name = ui.groupName.value.trim();
    if (!name) { setGroupFormError('Название беседы не может быть пустым.'); ui.groupName.focus(); return; }
    if (name.length > 80) { setGroupFormError('Название беседы слишком длинное — максимум 80 символов.'); ui.groupName.focus(); return; }
    if (window.__RP_FILTER && window.__RP_FILTER.isBadText(name)) {
      setGroupFormError('Название содержит недопустимые слова.'); ui.groupName.focus(); return;
    }
    if (groupDraftPhoto && groupDraftPhoto.length > MAX_PHOTO) {
      setGroupFormError('Фото должно быть не больше 1,5 МБ.'); return;
    }
    const members = ui.groupMembers.value.split(/[,\s]+/).map(function (s) { return s.trim(); }).filter(Boolean);
    ui.groupSubmit.disabled = true;
    ui.groupSubmit.textContent = 'Создаю…';
    try {
      const group = await ForumApi.createGroup({ name: name, photo: groupDraftPhoto, members: members });
      ui.groupName.value = '';
      ui.groupMembers.value = '';
      clearGroupDraftPhoto();
      activeGroupId = group.id;
      groupMessages = [];
      groupMessagesSig = '';
      await loadGroups(group.id);
      if (ui.groupsSection) ui.groupsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
      showToast('Беседа создана.');
      if (ui.groupMessageInput) ui.groupMessageInput.focus();
    } catch (err) {
      if (!handleUnauthorized(err)) setGroupFormError((err && err.message) || 'Не удалось создать беседу. Попробуй ещё раз.');
    } finally {
      ui.groupSubmit.disabled = false;
      ui.groupSubmit.textContent = 'Создать беседу';
    }
  }
  async function submitGroupMessage() {
    if (!requireLogin('Войди, чтобы писать в беседу.')) return;
    const group = activeGroup();
    if (!group || groupSending) return;
    setGroupChatError('');
    const raw = ui.groupMessageInput.value;
    const text = raw.trim();
    if (!text) { setGroupChatError('Сообщение не может быть пустым.'); ui.groupMessageInput.focus(); return; }
    if (raw.length > ForumApi.MAX_MESSAGE) { setGroupChatError('Сообщение слишком длинное — максимум ' + ForumApi.MAX_MESSAGE + ' символов.'); return; }
    if (window.__RP_FILTER && window.__RP_FILTER.isBadText(text)) {
      setGroupChatError('Сообщение содержит недопустимые слова');
      showToast('Сообщение содержит недопустимые слова', true);
      return;
    }
    groupSending = true;
    ui.groupSendBtn.disabled = true;
    ui.groupSendBtn.textContent = 'Отправляю…';
    try {
      await ForumApi.sendGroupMessage({ groupId: group.id, text: text });
      ui.groupMessageInput.value = '';
      updateGroupCounter();
      groupSending = false;
      ui.groupSendBtn.disabled = false;
      ui.groupSendBtn.textContent = 'Отправить';
      await refreshGroupMessages({ forceScroll: true });
    } catch (err) {
      if (handleUnauthorized(err)) setGroupChatError(err.message || 'Сессия истекла — войди заново');
      else setGroupChatError((err && err.message) || 'Не удалось отправить сообщение в беседу.');
    } finally {
      groupSending = false;
      ui.groupSendBtn.disabled = false;
      ui.groupSendBtn.textContent = 'Отправить';
    }
  }
  function updateGroupCounter() {
    if (ui.groupCharCounter && ui.groupMessageInput) ui.groupCharCounter.textContent = ui.groupMessageInput.value.length + ' / ' + ForumApi.MAX_MESSAGE;
  }
  async function submitGroupMemberAdd(e) {
    if (e) e.preventDefault();
    setGroupChatError('');
    if (!requireLogin('Войди, чтобы управлять участниками беседы.')) return;
    const group = activeGroup();
    if (!group) return;
    const nick = ui.groupMemberAdd.value.trim();
    if (!nick) { setGroupChatError('Укажи ник нового участника.'); ui.groupMemberAdd.focus(); return; }
    ui.groupMemberAddBtn.disabled = true;
    try {
      await ForumApi.addGroupMember(group.id, nick);
      ui.groupMemberAdd.value = '';
      await loadGroups(group.id);
      showToast('Участник добавлен в беседу.');
    } catch (err) {
      if (!handleUnauthorized(err)) setGroupChatError((err && err.message) || 'Не удалось добавить участника.');
    } finally {
      ui.groupMemberAddBtn.disabled = false;
    }
  }
  async function handleRemoveGroupMember(nick) {
    const group = activeGroup();
    if (!group || !nick) return;
    try {
      await ForumApi.removeGroupMember(group.id, nick);
      await loadGroups(group.id);
      showToast('Участник удалён из беседы.');
    } catch (err) {
      if (!handleUnauthorized(err)) setGroupChatError((err && err.message) || 'Не удалось удалить участника.');
    }
  }
  async function handleDeleteGroup() {
    const group = activeGroup();
    if (!group) return;
    if (!currentUser || (group.owner.toLowerCase() !== currentUser.nick.toLowerCase() && !isAdminUser(currentUser))) {
      showToast('Удалить беседу может только владелец или администратор.', true);
      return;
    }
    try {
      await ForumApi.deleteGroup(group.id);
      activeGroupId = '';
      groupMessages = [];
      groupMessagesSig = '';
      await loadGroups();
      showToast('Беседа удалена.');
    } catch (err) {
      if (!handleUnauthorized(err)) setGroupChatError((err && err.message) || 'Не удалось удалить беседу.');
    }
  }
  function handleGroupsClick(e) {
    const btn = e.target.closest ? e.target.closest('button[data-action]') : null;
    if (!btn) return;
    const action = btn.getAttribute('data-action');
    const id = btn.getAttribute('data-id');
    if (action === 'open-group' && id) openGroup(id);
    else if (action === 'remove-group-member') handleRemoveGroupMember(btn.getAttribute('data-nick'));
  }

  /* ===== Админ-панель ===== */
  function setAdminError(text) { setError(ui.adminError, text); }
  function appStatusLabel(status) {
    if (status === 'approved') return 'Одобрена';
    if (status === 'rejected') return 'Отклонена';
    return 'На рассмотрении';
  }
  function renderAdminUsers() {
    if (!ui.adminUsers) return;
    if (!currentUser || !isAdminUser(currentUser)) { ui.adminUsers.innerHTML = ''; return; }
    if (!adminUsersCache.length) {
      ui.adminUsers.innerHTML = '<div class="f-list-empty">Пользователей пока нет.</div>';
      return;
    }
    ui.adminUsers.innerHTML = adminUsersCache.map(function (u) {
      const protectedAdmin = ForumApi.isAdminNick(u.nick);
      const role = roleNorm(u.role, u.nick);
      const options = [['user', 'Пользователь'], ['editor', 'Редактор'], ['admin', 'Админ']].map(function (pair) {
        return '<option value="' + pair[0] + '"' + (role === pair[0] ? ' selected' : '') + '>' + pair[1] + '</option>';
      }).join('');
      return (
        '<div class="f-admin-row" data-nick="' + esc(u.nick) + '">' +
          '<div class="f-admin-user-info">' +
            '<span class="f-list-nick">' + esc(u.nick) + '</span>' +
            '<span class="f-role-badge" data-role="' + esc(role) + '">' + esc(roleLabel(role)) + '</span>' +
            (u.email ? '<span class="f-admin-email">' + esc(u.email) + '</span>' : '') +
          '</div>' +
          '<div class="f-admin-role-controls">' +
            '<label class="f-sr-only" for="role-select-' + esc(u.nick) + '">Роль пользователя ' + esc(u.nick) + '</label>' +
            '<select id="role-select-' + esc(u.nick) + '" class="f-role-select" data-nick="' + esc(u.nick) + '"' + (protectedAdmin ? ' disabled' : '') + '>' + options + '</select>' +
            '<button type="button" class="f-btn f-btn-lime f-btn-sm" data-action="set-role" data-nick="' + esc(u.nick) + '"' + (protectedAdmin ? ' disabled title="Нельзя изменить роль администратора"' : '') + '>Применить</button>' +
          '</div>' +
        '</div>'
      );
    }).join('');
  }
  function renderAdminApplications() {
    if (!ui.adminApplications) return;
    if (!currentUser || !isAdminUser(currentUser)) { ui.adminApplications.innerHTML = ''; return; }
    if (!adminAppsCache.length) {
      ui.adminApplications.innerHTML = '<div class="f-list-empty">Заявок пока нет.</div>';
      return;
    }
    ui.adminApplications.innerHTML = adminAppsCache.map(function (a) {
      const status = a.status || 'pending';
      const decided = status !== 'pending';
      const actions = decided
        ? '<span class="f-app-status f-app-status-' + esc(status) + '">' + esc(appStatusLabel(status)) + '</span>' +
          (a.decidedBy ? '<span class="f-list-state">Решение: ' + esc(a.decidedBy) + '</span>' : '')
        : '<button type="button" class="f-btn f-btn-lime f-btn-sm" data-action="decide-app" data-id="' + esc(a.id) + '" data-decision="approve">Одобрить</button>' +
          '<button type="button" class="f-btn f-btn-ghost f-btn-sm" data-action="decide-app" data-id="' + esc(a.id) + '" data-decision="reject">Отклонить</button>';
      return (
        '<div class="f-admin-app" data-id="' + esc(a.id) + '">' +
          '<div class="f-admin-app-head">' +
            '<strong>' + esc(a.title) + '</strong>' +
            '<span class="f-app-status f-app-status-' + esc(status) + '">' + esc(appStatusLabel(status)) + '</span>' +
          '</div>' +
          '<p class="f-admin-app-meta">От ' + esc(a.nick) + ' · ' + esc(formatTime(a.createdAt)) + '</p>' +
          '<p class="f-admin-app-text">' + esc(a.text) + '</p>' +
          '<div class="f-list-actions">' + actions + '</div>' +
        '</div>'
      );
    }).join('');
  }
  async function loadAdminPanel() {
    if (!currentUser || !isAdminUser(currentUser)) {
      adminUsersCache = [];
      adminAppsCache = [];
      renderAdminUsers();
      renderAdminApplications();
      return;
    }
    const rangeStartNick = currentUser.nick;
    try {
      const results = await Promise.all([ForumApi.adminUsers(), ForumApi.listApplications()]);
      if (!currentUser || currentUser.nick !== rangeStartNick || !isAdminUser(currentUser)) return;
      adminUsersCache = Array.isArray(results[0]) ? results[0] : [];
      adminAppsCache = Array.isArray(results[1]) ? results[1] : [];
      applicationsLoaded = true;
      setAdminError('');
      renderAdminUsers();
      renderAdminApplications();
    } catch (err) {
      if (!handleUnauthorized(err)) setAdminError((err && err.message) || 'Не удалось загрузить админ-панель.');
    }
  }
  async function handleSetRole(nick) {
    if (!currentUser || !isAdminUser(currentUser)) return;
    const row = ui.adminUsers.querySelector('.f-admin-row[data-nick="' + (window.CSS && CSS.escape ? CSS.escape(nick) : nick) + '"]');
    const select = row ? row.querySelector('.f-role-select') : null;
    if (!select) return;
    const role = select.value;
    setAdminError('');
    try {
      const res = await ForumApi.setRole({ nick: nick, role: role });
      showToast('Роль пользователя ' + res.nick + ' изменена: ' + roleLabel(res.role) + '.');
      if (currentUser && currentUser.nick.toLowerCase() === nick.toLowerCase()) {
        currentUser.role = res.role;
        updateUserUI();
      }
      if (currentUser && isAdminUser(currentUser)) await loadAdminPanel();
    } catch (err) {
      if (!handleUnauthorized(err)) setAdminError((err && err.message) || 'Не удалось изменить роль.');
    }
  }
  async function handleAdminDecision(appId, decision) {
    if (!currentUser || !isAdminUser(currentUser)) return;
    setAdminError('');
    try {
      await ForumApi.decideApplication({ id: appId, decision: decision });
      showToast(decision === 'approve' || decision === 'approved' ? 'Заявка одобрена.' : 'Заявка отклонена.');
      await loadAdminPanel();
    } catch (err) {
      if (!handleUnauthorized(err)) setAdminError((err && err.message) || 'Не удалось вынести решение по заявке.');
    }
  }
  function handleAdminUsersClick(e) {
    const btn = e.target.closest ? e.target.closest('button[data-action="set-role"]') : null;
    if (!btn || btn.disabled) return;
    const nick = btn.getAttribute('data-nick');
    if (nick) handleSetRole(nick);
  }
  function handleAdminAppsClick(e) {
    const btn = e.target.closest ? e.target.closest('button[data-action="decide-app"]') : null;
    if (!btn) return;
    const id = btn.getAttribute('data-id');
    const decision = btn.getAttribute('data-decision');
    if (id && decision) handleAdminDecision(id, decision);
  }

  /* ===== Гамбургер-меню ===== */
  function setBurgerOpen(open) {
    if (!ui.burgerMenu) return;
    ui.burgerMenu.hidden = !open;
    ui.burgerBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    ui.burgerBtn.setAttribute('aria-label', open ? 'Закрыть меню навигации' : 'Открыть меню навигации');
    ui.burgerBtn.classList.toggle('is-open', !!open);
  }

  function bindEvents() {
    ui.themeButtons.forEach(function (btn) {
      btn.addEventListener('click', function () { applyTheme(btn.getAttribute('data-theme-set'), true); });
    });
    ui.rulesAccept.addEventListener('click', function () {
      const next = ui.rulesAccept.getAttribute('aria-pressed') !== 'true';
      applyRules(next, true);
      showToast(next ? 'Спасибо! Правила приняты.' : 'Отметка о прочтении снята.');
    });

    ui.burgerBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      setBurgerOpen(ui.burgerMenu.hidden);
    });
    ui.burgerMenu.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('a')) setBurgerOpen(false);
    });
    document.addEventListener('click', function (e) {
      if (!ui.burgerMenu.hidden && !ui.burgerMenu.contains(e.target) && !ui.burgerBtn.contains(e.target)) setBurgerOpen(false);
    });

    ui.loginOpen.addEventListener('click', function () { openLoginModal('login'); });
    ui.loginClose.addEventListener('click', closeLoginModal);
    ui.loginModal.addEventListener('click', function (e) { if (e.target === ui.loginModal) closeLoginModal(); });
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
    ui.forgotNick.addEventListener('input', function () { setForgotError(''); setError(ui.forgotSuccess, ''); });

    ui.changePasswordBtn.addEventListener('click', openPasswordModal);
    ui.passwordClose.addEventListener('click', closePasswordModal);
    ui.passwordModal.addEventListener('click', function (e) { if (e.target === ui.passwordModal) closePasswordModal(); });
    ui.passwordForm.addEventListener('submit', submitChangePassword);
    ui.oldPassword.addEventListener('input', function () { setPasswordError(''); });
    ui.newPassword.addEventListener('input', function () { setPasswordError(''); });
    ui.newPassword2.addEventListener('input', function () { setPasswordError(''); });
    ui.logoutBtn.addEventListener('click', logout);

    ui.branchList.addEventListener('click', function (e) {
      const btn = e.target.closest ? e.target.closest('button[data-action]') : null;
      if (!btn) return;
      const action = btn.getAttribute('data-action');
      const id = btn.getAttribute('data-id');
      if (!id) return;
      if (action === 'select-branch') selectBranch(id);
      else if (action === 'delete-branch') handleDeleteBranch(id);
    });
    ui.branchForm.addEventListener('submit', submitBranch);
    ui.branchName.addEventListener('input', function () { setError(ui.branchError, ''); });

    ui.chatExpandBtn.addEventListener('click', function () { setChatFullscreen(!chatFullscreen); });
    ui.chatBackBtn.addEventListener('click', backToBranchesList);

    ui.applicationForm.addEventListener('submit', submitApplication);
    ui.appTitle.addEventListener('input', function () { setError(ui.appError, ''); });
    ui.appText.addEventListener('input', function () { setError(ui.appError, ''); });

    ui.friendSearchBtn.addEventListener('click', searchUsers);
    ui.friendSearch.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); searchUsers(); }
    });
    ui.friendsSection.addEventListener('click', handleFriendsClick);

    ui.groupsSection.addEventListener('click', handleGroupsClick);
    ui.groupForm.addEventListener('submit', submitGroup);
    ui.groupName.addEventListener('input', function () { setGroupFormError(''); });
    ui.groupPhoto.addEventListener('change', handleGroupPhotoChange);
    ui.groupPhotoClear.addEventListener('click', function () { clearGroupDraftPhoto(); setGroupFormError(''); });
    ui.groupMessageInput.addEventListener('input', function () { updateGroupCounter(); setGroupChatError(''); });
    ui.groupSendBtn.addEventListener('click', submitGroupMessage);
    ui.groupMessageInput.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); submitGroupMessage(); }
    });
    ui.groupBackBtn.addEventListener('click', backToGroupsList);
    ui.groupDeleteBtn.addEventListener('click', handleDeleteGroup);
    ui.groupMemberAddForm.addEventListener('submit', submitGroupMemberAdd);

    ui.adminUsers.addEventListener('click', handleAdminUsersClick);
    ui.adminApplications.addEventListener('click', handleAdminAppsClick);

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (!ui.burgerMenu.hidden) setBurgerOpen(false);
        else if (!ui.passwordModal.hidden) closePasswordModal();
        else if (!ui.loginModal.hidden) closeLoginModal();
        else if (chatFullscreen) setChatFullscreen(false);
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && document.activeElement === ui.input) {
        e.preventDefault();
        handleSend();
      }
    });

    ui.input.addEventListener('input', function () { updateCounter(); setSendError(''); });
    ui.sendBtn.addEventListener('click', handleSend);
    ui.replyCancel.addEventListener('click', clearReply);
    ui.messages.addEventListener('click', handleMessageClick);

    window.addEventListener('storage', function (e) {
      if (e.key === ForumApi.STORAGE_KEY) refreshMessages();
    });
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) {
        refreshMessages();
        if (currentUser && activeGroupId) pollGroupsSilent();
      }
    });
    window.setInterval(function () {
      if (!document.hidden) {
        refreshMessages({ silent: true });
        if (currentUser && activeGroupId) pollGroupsSilent();
      }
    }, POLL_MS);
  }

  function cacheDom() {
    ui.themeButtons = Array.from(document.querySelectorAll('[data-theme-set]'));
    ui.burgerBtn = $('burger-btn');
    ui.burgerMenu = $('burger-menu');
    ui.loginOpen = $('login-open');
    ui.userChip = $('user-chip');
    ui.userName = $('user-name');
    ui.userAvatar = $('user-avatar');
    ui.userRole = $('user-role');
    ui.userVerified = $('user-verified');
    ui.changePasswordBtn = $('change-password-btn');
    ui.logoutBtn = $('logout-btn');
    ui.chat = $('chat');
    ui.chatTitle = $('chat-title');
    ui.chatExpandBtn = $('chat-expand-btn');
    ui.chatBackBtn = $('chat-back-btn');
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

    ui.branchesSection = $('branches');
    ui.branchList = $('branch-list');
    ui.branchForm = $('branch-form');
    ui.branchName = $('branch-name');
    ui.branchSubmit = $('branch-submit');
    ui.branchError = $('branch-error');
    ui.branchHint = $('branch-hint');

    ui.applicationForm = $('application-form');
    ui.appNick = $('app-nick');
    ui.appTitle = $('app-title');
    ui.appText = $('app-text');
    ui.appSubmit = $('app-submit');
    ui.appError = $('app-error');

    ui.friendsSection = $('friends');
    ui.friendSearch = $('friend-search');
    ui.friendSearchBtn = $('friend-search-btn');
    ui.friendError = $('friend-error');
    ui.friendSearchResults = $('friend-search-results');
    ui.friendRequests = $('friend-requests');
    ui.friendsList = $('friends-list');
    ui.friendOutgoingWrap = $('friend-outgoing-wrap');
    ui.friendOutgoing = $('friend-outgoing');
    ui.friendsHint = $('friends-hint');

    ui.groupsSection = $('groups');
    ui.groupListWrap = $('group-list-wrap');
    ui.groupsList = $('groups-list');
    ui.groupForm = $('group-form');
    ui.groupName = $('group-name');
    ui.groupPhoto = $('group-photo');
    ui.groupMembers = $('group-members');
    ui.groupPhotoPreviewWrap = $('group-photo-preview-wrap');
    ui.groupPhotoPreview = $('group-photo-preview');
    ui.groupPhotoClear = $('group-photo-clear');
    ui.groupFormError = $('group-form-error');
    ui.groupSubmit = $('group-submit');
    ui.groupChat = $('group-chat');
    ui.groupChatPhoto = $('group-chat-photo');
    ui.groupChatTitle = $('group-chat-title');
    ui.groupChatSub = $('group-chat-sub');
    ui.groupBackBtn = $('group-back-btn');
    ui.groupDeleteBtn = $('group-delete-btn');
    ui.groupMessages = $('group-messages');
    ui.groupChatError = $('group-chat-error');
    ui.groupMessageInput = $('group-message-input');
    ui.groupSendBtn = $('group-send-btn');
    ui.groupCharCounter = $('group-char-counter');
    ui.groupMembersList = $('group-members-list');
    ui.groupMemberAddForm = $('group-member-add-form');
    ui.groupMemberAdd = $('group-member-add');
    ui.groupMemberAddBtn = $('group-member-add-btn');
    ui.groupsHint = $('groups-hint');

    ui.adminPanel = $('admin-panel');
    ui.adminError = $('admin-error');
    ui.adminUsers = $('admin-users');
    ui.adminApplications = $('admin-applications');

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
    const savedBranch = readRaw(KEYS.branch);
    if (savedBranch) currentBranch = savedBranch;
    setChatFullscreen(false);
    updateCounter();
    updateGroupCounter();
    updateReplyPreview();
    updateUserUI();
    bindEvents();
    loadBranches().then(function () { refreshMessages({ forceScroll: true }); });
    restoreSession();
  }

  init();
})();
