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
  let moderationPhotos = [];
  let myApplications = [];

  let forumView = 'home';
  let forumSections = [];
  let forumHomeLoaded = false;
  let forumLoading = false;
  let activeForumSection = '';
  let forumTopics = [];
  let activeForumTopicId = '';
  let activeForumTopic = null;
  let forumPosts = [];
  let forumStatsCache = null;
  let forumOnline = { users: [], count: 0, guests: 0, items: [] };
  let forumSectionsError = '';
  let forumTopicsError = '';
  let forumTopicError = '';
  let forumSending = false;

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
  const ROLE_LABELS = {
    techadmin: 'Тех. админ',
    admin: 'Админ',
    editor: 'Редактор',
    moderator: 'Модератор',
    writer: 'Писатель',
    user: 'Пользователь'
  };
  function roleNorm(role, nick) {
    return ForumApi.roleFor(nick, role);
  }
  function roleLabel(role) {
    return ROLE_LABELS[role] || ROLE_LABELS.user;
  }
  function userRole(user) {
    return user ? roleNorm(user.role, user.nick) : 'user';
  }
  function isTechAdminUser(user) { return userRole(user) === 'techadmin'; }
  function isAdminUser(user) {
    const role = userRole(user);
    return role === 'techadmin' || role === 'admin';
  }
  function canModerateUser(user) { return !!user && ForumApi.canModerateRole(userRole(user)); }
  function canCreateBranchUser(user) { return !!user && ForumApi.canCreateBranchRole(userRole(user)); }
  function canDeleteBranchUser(user) { return !!user && ForumApi.canDeleteBranchRole(userRole(user)); }
  function isEditorUser(user) {
    return !!(user && ['techadmin', 'admin', 'editor', 'moderator'].indexOf(userRole(user)) >= 0);
  }
  function isVerifiedRole(role) {
    return ['techadmin', 'admin', 'editor'].indexOf(role) >= 0;
  }
  function isEditorMessage(msg) {
    return !!(msg && (['techadmin', 'admin', 'editor'].indexOf(msg.role) >= 0 ||
      ForumApi.isAdminNick(msg.nick)));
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
    const label = roleLabel(role) + ' · проверенный участник';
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
    document.querySelectorAll('[data-admin-only]').forEach(function (el) { el.hidden = !admin; });
    if (admin) {
      loadAdminPanel();
    } else {
      adminUsersCache = [];
      adminAppsCache = [];
      renderAdminUsers();
      renderAdminApplications();
    }
    updateApplicationManageVisibility();
  }
  function updateUserUI() {
    const logged = !!currentUser;
    ui.loginOpen.hidden = logged;
    ui.userChip.hidden = !logged;
    if (logged) {
      ui.userName.textContent = currentUser.nick;
      ui.userAvatar.textContent = initialOf(currentUser.nick);
      const role = userRole(currentUser);
      currentUser.role = role;
      ui.userRole.textContent = roleLabel(role);
      ui.userRole.dataset.role = role;
      ui.userRole.hidden = false;
      ui.userVerified.hidden = !isVerifiedRole(role);
      ui.userVerified.title = roleLabel(role) + ' · проверенный участник';
      ui.userName.title = roleLabel(role) + ' на форуме';
    } else {
      ui.userName.textContent = '';
      ui.userAvatar.textContent = '?';
      ui.userRole.textContent = '';
      ui.userRole.hidden = true;
      ui.userVerified.hidden = true;
    }
    ui.composerHint.hidden = logged;
    ui.branchHint.hidden = logged && canCreateBranchUser(currentUser);
    ui.friendsHint.hidden = logged;
    ui.groupsHint.hidden = logged;
    ui.input.placeholder = logged ? branchPlaceholder() : 'Войди, чтобы написать сообщение…';
    updateAdminVisibility();
    updateChatHeader();
    renderBranches();
    renderFriends();
    renderGroups();
    updateForumUserState();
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
    groupMessagesSig = '';
    groups = [];
    friends = [];
    searchResults = [];
    friendsLoaded = false;
    applicationsLoaded = false;
    adminUsersCache = [];
    adminAppsCache = [];
    moderationPhotos = [];
    myApplications = [];
    clearGroupDraftPhoto();
    updateUserUI();
    renderMessages();
    renderFriends();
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
    adminUsersCache = [];
    adminAppsCache = [];
    moderationPhotos = [];
    myApplications = [];
    applicationsLoaded = false;
    updateUserUI();
    renderMessages();
    renderFriendSearch();
    renderGroups();
    renderGroupChat();
    showToast(err.message || 'Сессия окончена, войди заново', true);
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
        showToast(roleLabel(user.role) + ' ' + currentUser.nick + ' на связи — галочка активна.');
      }
    } catch (err) {
      if (err && err.status === 401) {
        ForumApi.clearToken();
        removeRaw(KEYS.nick);
        currentUser = null;
        updateUserUI();
        renderMessages();
        showToast('Сессия окончена, войди заново', true);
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
    ui.rulesStatus.textContent = accepted ? 'Правила прочитаны · 9 пунктов' : 'Отметь, что прочитал правила.';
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
        list = [{ id: 'general', name: 'Общий чат', description: 'Общий чат форума', createdBy: 'system', createdAt: '' }];
      } else {
        list = branches;
      }
    }
    branches = Array.isArray(list) && list.length ? list : [{ id: 'general', name: 'Общий чат', description: 'Общий чат форума', createdBy: 'system', createdAt: '' }];
    if (!branches.some(function (b) { return b.id === 'general'; })) {
      branches.unshift({ id: 'general', name: 'Общий чат', description: 'Общий чат форума', createdBy: 'system', createdAt: '' });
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
    const canDelete = canDeleteBranchUser(currentUser);
    const canCreate = canCreateBranchUser(currentUser);
    if (ui.branchForm) ui.branchForm.hidden = !canCreate;
    if (ui.branchHint) ui.branchHint.hidden = canCreate;
    if (!branches.length) {
      ui.branchList.innerHTML = '<div class="f-empty f-empty-sm"><span>Веток пока нет.</span></div>';
      return;
    }
    ui.branchList.innerHTML = branches.map(function (b) {
      const active = b.id === currentBranch;
      const del = canDelete && b.id !== 'general'
        ? '<button type="button" class="f-branch-del" data-action="delete-branch" data-id="' + esc(b.id) + '" title="Удалить ветку" aria-label="Удалить ветку ' + esc(b.name) + '">Удалить</button>'
        : '';
      const desc = b.description ? '<span class="f-branch-desc">' + esc(b.description) + '</span>' : '';
      return (
        '<div class="f-branch-item' + (active ? ' is-active' : '') + '" role="listitem">' +
          '<button type="button" class="f-branch-btn" data-action="select-branch" data-id="' + esc(b.id) + '" aria-pressed="' + (active ? 'true' : 'false') + '">' +
            '<span class="f-branch-name">' + esc(b.name) + '</span>' +
            (b.id === 'general' ? '<span class="f-branch-tag">общий</span>' : '') +
            desc +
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
    if (!canCreateBranchUser(currentUser)) { setError(ui.branchError, 'Создавать ветки могут писатели, редакторы и администрация.'); return; }
    const name = ui.branchName.value.trim();
    const description = ui.branchDescription ? ui.branchDescription.value.trim() : '';
    if (!name) { setError(ui.branchError, 'Название ветки не может быть пустым.'); ui.branchName.focus(); return; }
    if (name.length > 60) { setError(ui.branchError, 'Название ветки слишком длинное — максимум 60 символов.'); ui.branchName.focus(); return; }
    if (description.length > 500) { setError(ui.branchError, 'Описание ветки слишком длинное — максимум 500 символов.'); ui.branchDescription.focus(); return; }
    if (window.__RP_FILTER && (window.__RP_FILTER.isBadText(name) || window.__RP_FILTER.isBadText(description))) {
      setError(ui.branchError, 'Название или описание содержит недопустимые слова.'); return;
    }
    ui.branchSubmit.disabled = true;
    ui.branchSubmit.textContent = 'Создаю…';
    try {
      const branch = await ForumApi.createBranch({ name: name, description: description });
      ui.branchName.value = '';
      if (ui.branchDescription) ui.branchDescription.value = '';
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
    if (!currentUser || !canDeleteBranchUser(currentUser)) {
      showToast('Удалять ветки могут редакторы и администрация.', true);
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
    const badge = norm === 'user' ? '' :
      '<span class="f-msg-badge f-msg-badge-' + esc(norm) + '">' + esc(roleLabel(norm)) + '</span>';
    if (isVerifiedRole(norm)) return verifiedSvg(norm) + badge;
    return badge;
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
      if (handleUnauthorized(err)) setSendError(err.message || 'Сессия окончена, войди заново');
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
    if (!own && !canModerateUser(currentUser)) {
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
  let appsLoading = false;
  function setAppError(text) { setError(ui.appError, text); }
  function contactTypeLabel(type) {
    if (type === 'discord') return 'Discord';
    if (type === 'max') return 'MAX';
    if (type === 'vk') return 'VK';
    return type || '—';
  }
  function applicationCardHtml(a, prefix) {
    const status = a.status || 'new';
    const pending = status === 'new';
    const actions = pending
      ? '<button type="button" class="f-btn f-btn-lime f-btn-sm" data-action="decide-app" data-id="' + esc(a.id) + '" data-decision="accepted">Принять</button>' +
        '<button type="button" class="f-btn f-btn-ghost f-btn-sm" data-action="decide-app" data-id="' + esc(a.id) + '" data-decision="rejected">Отклонить</button>'
      : '<span class="f-app-status f-app-status-' + esc(status) + '">' + esc(appStatusLabel(status)) + '</span>' +
        (a.decidedBy ? '<span class="f-list-state">Решение: ' + esc(a.decidedBy) + '</span>' : '');
    const contactLine = a.contact
      ? '<p class="f-admin-app-meta">Контакт: ' + esc(a.contact) + '</p>'
      : (status === 'accepted' ? '<p class="f-admin-app-meta">Контакт: автор ещё не оставил</p>' : '');
    return (
      '<div class="f-admin-app" data-id="' + esc(a.id) + '" data-app-card="' + esc(prefix) + '">' +
        '<div class="f-admin-app-head">' +
          '<strong>Заявка от ' + esc(a.nick || 'гостя') + '</strong>' +
          '<span class="f-app-status f-app-status-' + esc(status) + '">' + esc(appStatusLabel(status)) + '</span>' +
        '</div>' +
        '<p class="f-admin-app-text"><strong>Почему:</strong> ' + esc(a.why || '') + '</p>' +
        (a.about ? '<p class="f-admin-app-text"><strong>О себе:</strong> ' + esc(a.about || '') + '</p>' : '') +
        contactLine +
        '<p class="f-admin-app-meta">Отправлена: ' + esc(formatTime(a.createdAt)) + '</p>' +
        '<div class="f-list-actions">' + actions + '</div>' +
      '</div>'
    );
  }
  function photoModerationCardHtml(p) {
    return (
      '<div class="f-admin-app f-photo-mod" data-id="' + esc(p.id) + '">' +
        '<div class="f-admin-app-head">' +
          '<strong>' + esc(p.nick || 'Участник') + '</strong>' +
          '<span class="f-app-status f-app-status-new">На проверке</span>' +
        '</div>' +
        '<p class="f-admin-app-meta">Отправлено: ' + esc(formatTime(p.createdAt)) + '</p>' +
        (p.text ? '<p class="f-admin-app-text">' + esc(p.text) + '</p>' : '') +
        '<img class="f-mod-photo" src="' + esc(p.photo) + '" alt="Фото на проверке от ' + esc(p.nick) + '" />' +
        '<div class="f-list-actions">' +
          '<button type="button" class="f-btn f-btn-lime f-btn-sm" data-action="decide-photo" data-id="' + esc(p.id) + '" data-decision="approved">Одобрить</button>' +
          '<button type="button" class="f-btn f-btn-ghost f-btn-sm" data-action="decide-photo" data-id="' + esc(p.id) + '" data-decision="rejected">Отклонить</button>' +
        '</div>' +
      '</div>'
    );
  }
  function renderPhotoModeration() {
    if (!ui.photoModeration || !ui.photoModerationList) return;
    const show = canModerateUser(currentUser);
    ui.photoModeration.hidden = !show;
    if (!show) { ui.photoModerationList.innerHTML = ''; return; }
    if (!moderationPhotos.length) {
      ui.photoModerationList.innerHTML = '<div class="f-list-empty">' + (applicationsLoaded ? 'Фото на проверке нет.' : 'Загружаю…') + '</div>';
      return;
    }
    ui.photoModerationList.innerHTML = moderationPhotos.map(photoModerationCardHtml).join('');
  }
  function renderAppManageList() {
    if (!ui.appManage || !ui.appManageList) return;
    const show = canModerateUser(currentUser);
    ui.appManage.hidden = !show;
    if (!show) { ui.appManageList.innerHTML = ''; renderPhotoModeration(); return; }
    if (!adminAppsCache.length) {
      ui.appManageList.innerHTML = '<div class="f-list-empty">' + (applicationsLoaded ? 'Заявок пока нет.' : 'Загружаю заявки…') + '</div>';
    } else {
      ui.appManageList.innerHTML = adminAppsCache.map(function (a) { return applicationCardHtml(a, 'manage'); }).join('');
    }
    renderPhotoModeration();
  }
  async function loadApplicationsData(force) {
    if (!canModerateUser(currentUser)) {
      adminAppsCache = [];
      moderationPhotos = [];
      applicationsLoaded = false;
      renderAppManageList();
      renderPhotoModeration();
      if (ui.adminApplications) ui.adminApplications.innerHTML = '';
      return;
    }
    if (appsLoading) return;
    appsLoading = true;
    try {
      const results = await Promise.all([
        ForumApi.listApplications().catch(function () { return []; }),
        ForumApi.listModerationPhotos().catch(function () { return []; })
      ]);
      adminAppsCache = Array.isArray(results[0]) ? results[0] : [];
      moderationPhotos = Array.isArray(results[1]) ? results[1] : [];
      applicationsLoaded = true;
      setAdminError('');
    } catch (err) {
      if (!handleUnauthorized(err)) {
        if (err && err.status === 403) setAdminError('Заявки доступны модераторам, редакторам и администрации.');
        else if (ui.appManageList) ui.appManageList.innerHTML = '<div class="f-list-empty">Не удалось загрузить заявки.</div>';
      }
    } finally {
      appsLoading = false;
      renderAppManageList();
      renderAdminApplications();
      renderPhotoModeration();
    }
  }
  function updateApplicationManageVisibility() {
    renderAppManageList();
    renderPhotoModeration();
    if (canModerateUser(currentUser)) loadApplicationsData();
    loadMyApplications();
  }
  async function loadMyApplications() {
    if (!currentUser) {
      myApplications = [];
      renderMyApplications();
      return;
    }
    try {
      const list = await ForumApi.listMyApplications();
      myApplications = Array.isArray(list) ? list : [];
    } catch (err) {
      if (!handleUnauthorized(err)) myApplications = [];
    }
    renderMyApplications();
  }
  function renderMyApplications() {
    if (!ui.myApplications || !ui.myApplicationsList) return;
    if (!currentUser) { ui.myApplications.hidden = true; ui.myApplicationsList.innerHTML = ''; return; }
    ui.myApplications.hidden = false;
    if (!myApplications.length) {
      ui.myApplicationsList.innerHTML = '<div class="f-list-empty">У тебя пока нет заявок.</div>';
      return;
    }
    ui.myApplicationsList.innerHTML = myApplications.map(function (a) {
      const status = a.status || 'new';
      let contactBlock = '';
      if (status === 'accepted') {
        contactBlock =
          '<div class="f-my-contact">' +
            '<p class="f-hint">Не указывайте здесь личные данные, если вам меньше 14 лет — контакт запросит администрация внутри форума</p>' +
            '<div class="f-search-row">' +
              '<label class="f-sr-only" for="my-app-contact-' + esc(a.id) + '">Оставьте контакт для связи (необязательно)</label>' +
              '<input id="my-app-contact-' + esc(a.id) + '" type="text" maxlength="300" placeholder="Оставьте контакт для связи (необязательно)" value="' + esc(a.contact || '') + '" />' +
              '<button type="button" class="f-btn f-btn-lime" data-action="save-contact" data-id="' + esc(a.id) + '">Сохранить контакт</button>' +
            '</div>' +
          '</div>';
      }
      return (
        '<div class="f-admin-app" data-id="' + esc(a.id) + '">' +
          '<div class="f-admin-app-head">' +
            '<strong>Заявка от ' + esc(a.nick || currentUser.nick) + '</strong>' +
            '<span class="f-app-status f-app-status-' + esc(status) + '">' + esc(appStatusLabel(status)) + '</span>' +
          '</div>' +
          '<p class="f-admin-app-text"><strong>Почему:</strong> ' + esc(a.why || '') + '</p>' +
          (a.about ? '<p class="f-admin-app-text"><strong>О себе:</strong> ' + esc(a.about || '') + '</p>' : '') +
          '<p class="f-admin-app-meta">Отправлена: ' + esc(formatTime(a.createdAt)) + '</p>' +
          contactBlock +
        '</div>'
      );
    }).join('');
  }
  async function handleSaveContact(appId) {
    if (!currentUser) { requireLogin('Войди, чтобы оставить контакт.'); return; }
    const input = $('my-app-contact-' + appId);
    if (!input) return;
    const contact = (input.value || '').trim();
    if (contact.length > 300) { showToast('Контакт слишком длинный — максимум 300 символов.', true); return; }
    try {
      await ForumApi.saveApplicationContact({ id: appId, contact: contact });
      showToast('Контакт сохранён — администрация увидит его в заявке.');
      await loadMyApplications();
    } catch (err) {
      if (!handleUnauthorized(err)) showToast((err && err.message) || 'Не удалось сохранить контакт.', true);
    }
  }
  async function submitApplication(e) {
    if (e) e.preventDefault();
    setAppError('');
    const why = (ui.appWhy.value || '').trim();
    const about = (ui.appAbout.value || '').trim();
    if (!why) { setAppError('Напиши, почему ты хочешь работать с нами.'); ui.appWhy.focus(); return; }
    if (why.length > 2000 || about.length > 2000) { setAppError('Текст ответа слишком длинный — максимум 2000 символов.'); return; }
    if (window.__RP_FILTER && [why, about].some(function (v) { return window.__RP_FILTER.isBadText(v); })) {
      setAppError('Заявка содержит недопустимые слова.'); return;
    }
    ui.appSubmit.disabled = true;
    ui.appSubmit.textContent = 'Отправляю…';
    try {
      await ForumApi.createApplication({ why: why, about: about });
      ui.appWhy.value = '';
      ui.appAbout.value = '';
      showToast('Заявка отправлена — её рассмотрит модератор или администрация.');
      await loadMyApplications();
      if (canModerateUser(currentUser)) await loadApplicationsData(true);
    } catch (err) {
      if (!handleUnauthorized(err)) setAppError((err && err.message) || 'Не удалось отправить заявку. Попробуй ещё раз.');
    } finally {
      ui.appSubmit.disabled = false;
      ui.appSubmit.textContent = 'Отправить заявку';
    }
  }
  async function handleApplicationDecision(appId, decision) {
    if (!currentUser || !canModerateUser(currentUser)) { showToast('Решение по заявкам доступно модераторам, редакторам и администрации.', true); return; }
    setAdminError('');
    setAppError('');
    try {
      await ForumApi.decideApplication({ id: appId, decision: decision });
      showToast(decision === 'accepted' || decision === 'approve' ? 'Заявка принята.' : 'Заявка отклонена.');
      await loadApplicationsData(true);
    } catch (err) {
      if (!handleUnauthorized(err)) showToast((err && err.message) || 'Не удалось вынести решение по заявке.', true);
    }
  }
  function handleApplicationListClick(e) {
    const btn = e.target.closest ? e.target.closest('button[data-action="decide-app"]') : null;
    if (!btn) return;
    const id = btn.getAttribute('data-id');
    const decision = btn.getAttribute('data-decision');
    if (id && decision) handleApplicationDecision(id, decision);
  }
  async function handlePhotoModerationDecision(photoId, decision) {
    if (!currentUser || !canModerateUser(currentUser)) { showToast('Модерация фото доступна модераторам, редакторам и администрации.', true); return; }
    try {
      await ForumApi.decideModerationPhoto({ id: photoId, status: decision });
      showToast(decision === 'approved' ? 'Фото одобрено.' : 'Фото отклонено и скрыто.');
      await loadApplicationsData(true);
      if (activeGroupId) await loadGroupMessages(activeGroupId);
    } catch (err) {
      if (!handleUnauthorized(err)) showToast((err && err.message) || 'Не удалось вынести решение по фото.', true);
    }
  }
  function handlePhotoModerationClick(e) {
    const btn = e.target.closest ? e.target.closest('button[data-action="decide-photo"]') : null;
    if (!btn) return;
    const id = btn.getAttribute('data-id');
    const decision = btn.getAttribute('data-decision');
    if (id && decision) handlePhotoModerationDecision(id, decision);
  }

  /* ===== Друзья ===== */
  function setFriendError(text) { setError(ui.friendError, text); }
  function roleTagHtml(role, nick) {
    const r = roleNorm(role, nick);
    return '<span class="f-role-badge" data-role="' + esc(r) + '">' + esc(roleLabel(r)) + '</span>';
  }
  function renderFriends() {
    if (!ui.friendsList) return;
    if (ui.friendsHint) ui.friendsHint.hidden = !!currentUser;
    if (!currentUser) { ui.friendsList.innerHTML = '<div class="f-list-empty">Войди, чтобы увидеть друзей.</div>'; return; }
    if (!friends.length) { ui.friendsList.innerHTML = '<div class="f-list-empty">Друзей пока нет — найди участника по нику и добавь его.</div>'; return; }
    ui.friendsList.innerHTML = friends.map(function (f) {
      return (
        '<div class="f-list-row" data-nick="' + esc(f.nick) + '">' +
          '<div class="f-list-main"><span class="f-list-avatar" aria-hidden="true">' + esc(initialOf(f.nick)) + '</span>' +
            '<span class="f-list-nick">' + esc(f.nick) + '</span>' + roleTagHtml(f.role, f.nick) +
          '</div>' +
          '<div class="f-list-actions">' +
            '<button type="button" class="f-btn f-btn-ghost f-btn-sm" data-action="remove-friend" data-nick="' + esc(f.nick) + '">Удалить</button>' +
          '</div>' +
        '</div>'
      );
    }).join('');
  }
  function renderFriendSearch() {
    if (!ui.friendSearchResults) return;
    if (!currentUser) {
      ui.friendSearchResults.innerHTML = '';
      return;
    }
    if (!searchResults.length) { ui.friendSearchResults.innerHTML = ''; return; }
    const friendsLow = new Set(friends.map(function (f) { return f.nick.toLowerCase(); }));
    ui.friendSearchResults.innerHTML = searchResults.map(function (u) {
      const isSelf = currentUser && u.nick.toLowerCase() === currentUser.nick.toLowerCase();
      const isFriend = friendsLow.has(u.nick.toLowerCase());
      const btn = isSelf
        ? '<span class="f-list-state">это ты</span>'
        : (isFriend
          ? '<span class="f-list-state">уже в друзьях</span>'
          : '<button type="button" class="f-btn f-btn-lime f-btn-sm" data-action="add-friend" data-nick="' + esc(u.nick) + '">Добавить в друзья</button>');
      return (
        '<div class="f-list-row" data-nick="' + esc(u.nick) + '">' +
          '<div class="f-list-main"><span class="f-list-avatar" aria-hidden="true">' + esc(initialOf(u.nick)) + '</span>' +
            '<span class="f-list-nick">' + esc(u.nick) + '</span>' + roleTagHtml(u.role, u.nick) +
          '</div>' +
          '<div class="f-list-actions">' + btn + '</div>' +
        '</div>'
      );
    }).join('');
  }
  async function loadFriendsData() {
    if (!currentUser) {
      friends = [];
      friendsLoaded = false;
      renderFriends();
      renderFriendSearch();
      return;
    }
    try {
      const list = await ForumApi.listFriends();
      friends = Array.isArray(list) ? list : [];
      friendsLoaded = true;
      setFriendError('');
      renderFriends();
      renderFriendSearch();
    } catch (err) {
      if (!handleUnauthorized(err)) setFriendError((err && err.message) || 'Не удалось загрузить друзей.');
    }
  }
  async function doFriendSearch() {
    setFriendError('');
    if (!requireLogin('Войди, чтобы искать пользователей.')) return;
    const q = (ui.friendSearch.value || '').trim();
    if (!q) { searchResults = []; renderFriendSearch(); return; }
    try {
      const list = await ForumApi.searchUsers(q);
      searchResults = Array.isArray(list) ? list : [];
      for (let i = 0; i < searchResults.length; i++) {
        const a = searchResults[i].nick.toLowerCase();
        for (let j = i + 1; j < searchResults.length; j++) {
          if (searchResults[j].nick.toLowerCase() === a) { searchResults.splice(j, 1); j--; }
        }
      }
      renderFriendSearch();
    } catch (err) {
      if (!handleUnauthorized(err)) setFriendError((err && err.message) || 'Не удалось найти пользователей.');
    }
  }
  async function handleFriendAction(action, nick) {
    if (!currentUser) { requireLogin('Войди, чтобы управлять друзьями.'); return; }
    if (!nick) return;
    setFriendError('');
    try {
      if (action === 'add-friend') {
        await ForumApi.sendFriendRequest(nick);
        showToast('Пользователь ' + nick + ' добавлен в друзья.');
        await loadFriendsData();
      } else if (action === 'remove-friend') {
        await ForumApi.removeFriend(nick);
        showToast('Пользователь ' + nick + ' удалён из друзей.');
        await loadFriendsData();
      }
    } catch (err) {
      if (!handleUnauthorized(err)) setFriendError((err && err.message) || 'Не удалось выполнить действие.');
    }
  }

  /* ===== Беседы ===== */
  function setGroupFormError(text) { setError(ui.groupFormError, text); }
  function setGroupChatError(text) { setError(ui.groupChatError, text); }
  function activeGroup() {
    return activeGroupId ? groups.find(function (g) { return g.id === activeGroupId; }) || null : null;
  }
  function pollGroupsSilent() {
    if (currentUser && activeGroupId) loadGroupMessages(activeGroupId, true);
  }
  function renderGroups() {
    renderGroupsList();
    renderGroupChat();
  }
  function renderGroupsList() {
    if (!ui.groupsList) return;
    if (ui.groupForm) ui.groupForm.hidden = !currentUser;
    if (ui.groupsHint) ui.groupsHint.hidden = !!currentUser;
    if (!currentUser) {
      ui.groupsList.innerHTML = '<div class="f-list-empty">Войди, чтобы создавать беседы и писать в них.</div>';
      return;
    }
    if (!groups.length) {
      ui.groupsList.innerHTML = '<div class="f-list-empty">Бесед пока нет — создай первую и пригласи друзей.</div>';
      return;
    }
    ui.groupsList.innerHTML = groups.map(function (g) {
      return (
        '<button type="button" class="f-group-item" data-action="open-group" data-id="' + esc(g.id) + '">' +
          '<span class="f-group-thumb f-group-thumb-fallback" aria-hidden="true">' + esc(initialOf(g.name)) + '</span>' +
          '<span class="f-group-item-main">' +
            '<span class="f-group-item-name">' + esc(g.name) + '</span>' +
            '<span class="f-group-item-sub">' + esc((g.members || []).length) + ' участн. · создатель ' + esc(g.owner || '—') + '</span>' +
          '</span>' +
        '</button>'
      );
    }).join('');
  }
  function groupMessageHtml(m) {
    const own = currentUser && String(m.nick).toLowerCase() === currentUser.nick.toLowerCase();
    const role = roleNorm(m.role, m.nick);
    const badge = '<span class="f-msg-badge f-msg-badge-' + esc(role) + '">' + esc(roleLabel(role)) + '</span>';
    const status = m.status || m.photoStatus || 'approved';
    const photo = m.photo ? '<img class="f-group-msg-photo" src="' + esc(m.photo) + '" alt="Фото в беседе от ' + esc(m.nick) + '" loading="lazy" />' : '';
    const pendingMark = status === 'pending'
      ? '<span class="f-msg-pending">' + (own ? 'Фото на проверке у модератора' : 'Фото на проверке') + '</span>'
      : '';
    return (
      '<article class="f-msg' + (own ? ' own' : '') + (isVerifiedRole(role) ? ' is-editor' : '') + '" data-id="' + esc(m.id) + '">' +
        '<span class="f-msg-avatar" aria-hidden="true">' + esc(initialOf(m.nick)) + '</span>' +
        '<div class="f-msg-main">' +
          '<div class="f-msg-head">' +
            '<span class="f-msg-nick">' + esc(m.nick) + '</span>' + badge + verifiedSvg(role) +
            '<span class="f-msg-time">' + esc(formatTime(m.createdAt)) + '</span>' +
          '</div>' +
          (m.text ? '<p class="f-msg-text">' + esc(m.text) + '</p>' : '') +
          pendingMark +
          photo +
        '</div>' +
      '</article>'
    );
  }
  function renderGroupChatMessages() {
    if (!ui.groupMessages) return;
    if (!groupMessages.length) {
      ui.groupMessages.innerHTML = '<div class="f-empty f-empty-sm"><span>Сообщений пока нет — напиши первым.</span></div>';
      return;
    }
    ui.groupMessages.innerHTML = groupMessages.map(groupMessageHtml).join('');
    ui.groupMessages.scrollTop = ui.groupMessages.scrollHeight;
  }
  function renderGroupChat() {
    const group = activeGroup();
    if (ui.groupChat) ui.groupChat.hidden = !group;
    if (ui.groupsListWrap) ui.groupsListWrap.hidden = !!group;
    if (!group) {
      if (ui.groupMessages) ui.groupMessages.innerHTML = '';
      return;
    }
    if (ui.groupChatTitle) ui.groupChatTitle.textContent = group.name;
    if (ui.groupChatSub) ui.groupChatSub.textContent = (group.members || []).length + ' участн. · создатель ' + (group.owner || '—');
    const canDelete = !!currentUser && (String(group.owner || '').toLowerCase() === currentUser.nick.toLowerCase() || isAdminUser(currentUser));
    if (ui.groupDeleteBtn) ui.groupDeleteBtn.hidden = !canDelete;
    if (ui.groupMembersList) {
      ui.groupMembersList.innerHTML = (group.members || []).map(function (m) {
        const isOwner = String(m).toLowerCase() === String(group.owner || '').toLowerCase();
        const self = currentUser && String(m).toLowerCase() === currentUser.nick.toLowerCase();
        const canRemove = !isOwner && !!currentUser && String(group.owner || '').toLowerCase() === currentUser.nick.toLowerCase() || false;
        const canRemoveAny = !isOwner && !!currentUser && (String(group.owner || '').toLowerCase() === currentUser.nick.toLowerCase() || isAdminUser(currentUser));
        return (
          '<div class="f-list-row" data-nick="' + esc(m) + '">' +
            '<div class="f-list-main"><span class="f-list-avatar" aria-hidden="true">' + esc(initialOf(m)) + '</span>' +
              '<span class="f-list-nick">' + esc(m) + '</span>' +
              (self ? '<span class="f-list-state">это ты</span>' : '') +
              (isOwner ? '<span class="f-role-tag">создатель</span>' : '') +
            '</div>' +
            '<div class="f-list-actions">' +
              (canRemoveAny ? '<button type="button" class="f-btn f-btn-ghost f-btn-sm" data-action="remove-member" data-nick="' + esc(m) + '">Убрать</button>' : '') +
            '</div>' +
          '</div>'
        );
      }).join('');
    }
    renderGroupChatMessages();
    updateGroupCounter();
  }
  async function loadGroupMessages(groupId, silent) {
    if (!groupId) return;
    try {
      const list = await ForumApi.listGroupMessages(groupId);
      const sig = JSON.stringify((list || []).map(function (m) { return [m.id, m.text, m.photo ? m.photo.length : 0]; }));
      if (!silent || sig !== groupMessagesSig) {
        groupMessagesSig = sig;
        groupMessages = Array.isArray(list) ? list : [];
        if (activeGroupId === groupId) renderGroupChatMessages();
      }
    } catch (err) {
      if (!handleUnauthorized(err) && !silent) setGroupChatError((err && err.message) || 'Не удалось загрузить сообщения беседы.');
    }
  }
  async function loadGroups(preferredId) {
    if (!currentUser) {
      groups = [];
      activeGroupId = '';
      groupMessages = [];
      groupMessagesSig = '';
      renderGroups();
      return;
    }
    try {
      const list = await ForumApi.listGroups();
      groups = Array.isArray(list) ? list : [];
      if (activeGroupId && !groups.some(function (g) { return g.id === activeGroupId; })) activeGroupId = '';
      if (preferredId && groups.some(function (g) { return g.id === preferredId; })) activeGroupId = preferredId;
      renderGroups();
      if (activeGroupId) await loadGroupMessages(activeGroupId);
    } catch (err) {
      if (!handleUnauthorized(err)) setGroupFormError((err && err.message) || 'Не удалось загрузить беседы.');
    }
  }
  async function openGroup(groupId) {
    if (!groupId) return;
    setGroupChatError('');
    activeGroupId = groupId;
    groupMessages = [];
    groupMessagesSig = '';
    renderGroups();
    renderGroupChat();
    await loadGroupMessages(groupId);
  }
  async function backToGroupsList() {
    activeGroupId = '';
    groupMessages = [];
    groupMessagesSig = '';
    clearGroupDraftPhoto();
    renderGroups();
    renderGroupChat();
    await loadGroups();
  }
  function clearGroupDraftPhoto() {
    groupDraftPhoto = '';
    if (ui.groupPhotoInput) ui.groupPhotoInput.value = '';
    if (ui.groupPhotoPreviewWrap) ui.groupPhotoPreviewWrap.hidden = true;
    if (ui.groupPhotoPreview) { ui.groupPhotoPreview.removeAttribute('src'); ui.groupPhotoPreview.hidden = true; }
    if (ui.groupPhotoWarning) ui.groupPhotoWarning.hidden = true;
  }
  function fileToDataUrl(file) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result || '')); };
      reader.onerror = function () { reject(new Error('Не удалось прочитать файл.')); };
      reader.readAsDataURL(file);
    });
  }
  function shrinkImageDataUrl(dataUrl, maxBytes) {
    return new Promise(function (resolve, reject) {
      const img = new Image();
      img.onload = function () {
        let scale = Math.min(1, 1200 / Math.max(img.width || 1200, img.height || 1200));
        for (let attempt = 0; attempt < 8; attempt++) {
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round((img.width || 1200) * scale));
          canvas.height = Math.max(1, Math.round((img.height || 1200) * scale));
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          for (let q = 0.9; q >= 0.35; q -= 0.1) {
            let out = '';
            try { out = canvas.toDataURL('image/jpeg', q); } catch (e) { out = ''; }
            if (out && out.length <= maxBytes) { resolve(out); return; }
          }
          scale *= 0.72;
          if (canvas.width <= 24 || canvas.height <= 24) break;
        }
        reject(new Error('Не удалось уменьшить фото до 300 КБ. Попробуй другое фото.'));
      };
      img.onerror = function () { reject(new Error('Не удалось открыть изображение.')); };
      img.src = dataUrl;
    });
  }
  async function handleGroupPhotoChange() {
    const input = ui.groupPhotoInput;
    const file = input && input.files && input.files[0];
    if (!file) { clearGroupDraftPhoto(); return; }
    setGroupChatError('');
    if (file.size > 8 * 1024 * 1024) { clearGroupDraftPhoto(); setGroupChatError('Файл слишком большой — максимум 8 МБ.'); return; }
    try {
      let dataUrl = await fileToDataUrl(file);
      if (dataUrl.length > ForumApi.MAX_GROUP_PHOTO_IN) dataUrl = await shrinkImageDataUrl(dataUrl, ForumApi.MAX_GROUP_PHOTO_IN);
      if (dataUrl.length > ForumApi.MAX_GROUP_PHOTO_IN) throw new Error('Фото слишком большое — максимум 300 КБ.');
      groupDraftPhoto = dataUrl;
      if (ui.groupPhotoPreview) { ui.groupPhotoPreview.src = dataUrl; ui.groupPhotoPreview.hidden = false; }
      if (ui.groupPhotoPreviewWrap) ui.groupPhotoPreviewWrap.hidden = false;
      if (ui.groupPhotoWarning) ui.groupPhotoWarning.hidden = false;
    } catch (err) {
      clearGroupDraftPhoto();
      setGroupChatError((err && err.message) || 'Не удалось подготовить фото.');
    }
  }
  async function submitGroup(e) {
    if (e) e.preventDefault();
    setGroupFormError('');
    if (!requireLogin('Войди, чтобы создать беседу.')) return;
    const name = (ui.groupName.value || '').trim();
    if (!name) { setGroupFormError('Название беседы не может быть пустым.'); ui.groupName.focus(); return; }
    if (name.length > 80) { setGroupFormError('Название беседы слишком длинное — максимум 80 символов.'); ui.groupName.focus(); return; }
    if (window.__RP_FILTER && window.__RP_FILTER.isBadText(name)) { setGroupFormError('Название содержит недопустимые слова.'); ui.groupName.focus(); return; }
    const members = (ui.groupMembers.value || '').split(/[,\s]+/).map(function (x) { return x.trim(); }).filter(Boolean);
    ui.groupSubmit.disabled = true;
    ui.groupSubmit.textContent = 'Создаю…';
    try {
      const group = await ForumApi.createGroup({ name: name, members: members });
      ui.groupName.value = '';
      ui.groupMembers.value = '';
      showToast('Беседа создана.');
      await loadGroups(group.id);
      if (group.id) await openGroup(group.id);
    } catch (err) {
      if (!handleUnauthorized(err)) setGroupFormError((err && err.message) || 'Не удалось создать беседу.');
    } finally {
      ui.groupSubmit.disabled = false;
      ui.groupSubmit.textContent = 'Создать беседу';
    }
  }
  async function submitGroupMessage(e) {
    if (e) e.preventDefault();
    setGroupChatError('');
    if (!requireLogin('Войди, чтобы писать в беседу.')) return;
    const group = activeGroup();
    if (!group || groupSending) return;
    const text = (ui.groupMessageInput.value || '').trim();
    if (!text && !groupDraftPhoto) { setGroupChatError('Сообщение не может быть пустым.'); ui.groupMessageInput.focus(); return; }
    if (text.length > ForumApi.MAX_MESSAGE) { setGroupChatError('Сообщение слишком длинное — максимум ' + ForumApi.MAX_MESSAGE + ' символов.'); return; }
    if (text && window.__RP_FILTER && window.__RP_FILTER.isBadText(text)) { setGroupChatError('Сообщение содержит недопустимые слова'); return; }
    groupSending = true;
    ui.groupSendBtn.disabled = true;
    ui.groupSendBtn.textContent = 'Отправляю…';
    try {
      const hadPhoto = !!groupDraftPhoto;
      const sent = await ForumApi.sendGroupMessage({ groupId: group.id, text: text, photo: groupDraftPhoto });
      ui.groupMessageInput.value = '';
      clearGroupDraftPhoto();
      updateGroupCounter();
      if (hadPhoto && sent && (sent.status === 'pending' || sent.pending)) showToast('Фото отправлено на проверку');
      await loadGroupMessages(group.id);
    } catch (err) {
      if (!handleUnauthorized(err)) setGroupChatError((err && err.message) || 'Не удалось отправить сообщение.');
    } finally {
      groupSending = false;
      ui.groupSendBtn.disabled = false;
      ui.groupSendBtn.textContent = 'Отправить';
    }
  }
  async function submitGroupMemberAdd(e) {
    if (e) e.preventDefault();
    setGroupChatError('');
    if (!requireLogin('Войди, чтобы управлять участниками беседы.')) return;
    const group = activeGroup();
    if (!group) return;
    const nick = (ui.groupMemberAdd.value || '').trim();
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
    setGroupChatError('');
    try {
      await ForumApi.removeGroupMember(group.id, nick);
      await loadGroups(group.id);
      showToast('Участник убран из беседы.');
    } catch (err) {
      if (!handleUnauthorized(err)) setGroupChatError((err && err.message) || 'Не удалось убрать участника.');
    }
  }
  async function handleDeleteGroup() {
    const group = activeGroup();
    if (!group) return;
    setGroupChatError('');
    try {
      await ForumApi.deleteGroup(group.id);
      showToast('Беседа удалена.');
      activeGroupId = '';
      await loadGroups();
    } catch (err) {
      if (!handleUnauthorized(err)) setGroupChatError((err && err.message) || 'Не удалось удалить беседу.');
    }
  }
  function updateGroupCounter() {
    if (ui.groupCharCounter && ui.groupMessageInput) ui.groupCharCounter.textContent = ui.groupMessageInput.value.length + ' / ' + ForumApi.MAX_MESSAGE;
  }
  function handleGroupsListClick(e) {
    const btn = e.target.closest ? e.target.closest('button[data-action="open-group"]') : null;
    if (btn && btn.getAttribute('data-id')) openGroup(btn.getAttribute('data-id'));
  }
  function handleGroupMembersClick(e) {
    const btn = e.target.closest ? e.target.closest('button[data-action="remove-member"]') : null;
    if (btn && btn.getAttribute('data-nick')) handleRemoveGroupMember(btn.getAttribute('data-nick'));
  }

  /* ===== Админ-панель ===== */
  function setAdminError(text) { setError(ui.adminError, text); }
  function appStatusLabel(status) {
    if (status === 'accepted' || status === 'approved') return 'Принята';
    if (status === 'rejected') return 'Отклонена';
    return 'На рассмотрении';
  }
  function renderAdminUsers() {
    if (!ui.adminUsers) return;
    if (!currentUser || !isAdminUser(currentUser)) { ui.adminUsers.innerHTML = ''; return; }
    if (!isTechAdminUser(currentUser)) {
      ui.adminUsers.innerHTML = '<div class="f-list-empty">Назначать роли пользователям может только технический администратор — mifeks.</div>';
      return;
    }
    if (!adminUsersCache.length) {
      ui.adminUsers.innerHTML = '<div class="f-list-empty">Пользователей пока нет.</div>';
      return;
    }
    const assignable = ForumApi.ROLES_ASSIGNABLE || ['admin', 'editor', 'moderator', 'writer', 'user'];
    ui.adminUsers.innerHTML = adminUsersCache.map(function (u) {
      const role = roleNorm(u.role, u.nick);
      const isTech = role === 'techadmin';
      const options = assignable.map(function (r) {
        return '<option value="' + r + '"' + (role === r ? ' selected' : '') + '>' + esc(roleLabel(r)) + '</option>';
      }).join('');
      return (
        '<div class="f-admin-row" data-nick="' + esc(u.nick) + '">' +
          '<div class="f-admin-user-info">' +
            '<span class="f-list-nick">' + esc(u.nick) + '</span>' +
            '<span class="f-role-badge" data-role="' + esc(role) + '">' + esc(roleLabel(role)) + '</span>' +
            (u.email ? '<span class="f-admin-email">' + esc(u.email) + '</span>' : '') +
          '</div>' +
          '<div class="f-admin-role-controls">' +
            (isTech
              ? '<span class="f-list-state">роль закреплена</span>'
              : '<label class="f-sr-only" for="role-select-' + esc(u.nick) + '">Роль пользователя ' + esc(u.nick) + '</label>' +
                '<select id="role-select-' + esc(u.nick) + '" class="f-role-select" data-nick="' + esc(u.nick) + '">' + options + '</select>' +
                '<button type="button" class="f-btn f-btn-lime f-btn-sm" data-action="set-role" data-nick="' + esc(u.nick) + '">Применить</button>') +
          '</div>' +
        '</div>'
      );
    }).join('');
  }
  function renderAdminApplications() {
    if (!ui.adminApplications) return;
    if (!currentUser || !canModerateUser(currentUser)) { ui.adminApplications.innerHTML = ''; return; }
    if (!adminAppsCache.length) {
      ui.adminApplications.innerHTML = '<div class="f-list-empty">' + (applicationsLoaded ? 'Заявок пока нет.' : 'Загружаю заявки…') + '</div>';
      return;
    }
    ui.adminApplications.innerHTML = adminAppsCache.map(function (a) { return applicationCardHtml(a, 'admin'); }).join('');
  }
  async function loadAdminPanel() {
    if (!currentUser || !isAdminUser(currentUser)) {
      adminUsersCache = [];
      adminAppsCache = [];
      renderAdminUsers();
      renderAdminApplications();
      return;
    }
    const startNick = currentUser.nick;
    if (isTechAdminUser(currentUser)) {
      try {
        const list = await ForumApi.adminUsers();
        if (!currentUser || currentUser.nick !== startNick || !isAdminUser(currentUser)) return;
        adminUsersCache = Array.isArray(list) ? list : [];
        setAdminError('');
      } catch (err) {
        if (!handleUnauthorized(err)) {
          adminUsersCache = [];
          if (err && err.status === 403) setAdminError('Список пользователей доступен только техническому администратору.');
          else setAdminError((err && err.message) || 'Не удалось загрузить пользователей.');
        }
      }
    } else {
      adminUsersCache = [];
    }
    renderAdminUsers();
    await loadApplicationsData(true);
  }
  async function handleSetRole(nick) {
    if (!currentUser || !isTechAdminUser(currentUser)) {
      setAdminError('Назначать роли может только технический администратор.');
      return;
    }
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
      await loadAdminPanel();
    } catch (err) {
      if (!handleUnauthorized(err)) setAdminError((err && err.message) || 'Не удалось изменить роль.');
    }
  }
  function handleAdminUsersClick(e) {
    const btn = e.target.closest ? e.target.closest('button[data-action="set-role"]') : null;
    if (!btn || btn.disabled) return;
    const nick = btn.getAttribute('data-nick');
    if (nick) handleSetRole(nick);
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
    if (ui.branchDescription) ui.branchDescription.addEventListener('input', function () { setError(ui.branchError, ''); });

    ui.chatExpandBtn.addEventListener('click', function () { setChatFullscreen(!chatFullscreen); });
    ui.chatBackBtn.addEventListener('click', backToBranchesList);

    ui.applicationForm.addEventListener('submit', submitApplication);
    ['appWhy', 'appAbout'].forEach(function (key) {
      if (ui[key]) ui[key].addEventListener('input', function () { setError(ui.appError, ''); });
    });
    if (ui.appManageList) ui.appManageList.addEventListener('click', handleApplicationListClick);
    if (ui.photoModerationList) ui.photoModerationList.addEventListener('click', handlePhotoModerationClick);
    document.addEventListener('click', handleForumClick);
    if (ui.newTopicBtn) ui.newTopicBtn.addEventListener('click', function () {
      if (!forumCanCreateTopic(activeForumSection)) {
        showToast('Создавать темы в этом разделе может только редактор, модератор или администрация.', true);
        return;
      }
      if (ui.newTopicForm) {
        ui.newTopicForm.hidden = !ui.newTopicForm.hidden;
        if (!ui.newTopicForm.hidden) ui.newTopicTitle.focus();
      }
    });
    if (ui.newTopicCancel) ui.newTopicCancel.addEventListener('click', function () {
      if (ui.newTopicForm) ui.newTopicForm.hidden = true;
      setError(ui.newTopicError, '');
    });
    if (ui.newTopicForm) ui.newTopicForm.addEventListener('submit', submitNewTopic);
    if (ui.forumReplyForm) ui.forumReplyForm.addEventListener('submit', submitForumReply);
    if (ui.myApplicationsList) ui.myApplicationsList.addEventListener('click', function (e) {
      const btn = e.target.closest ? e.target.closest('button[data-action="save-contact"]') : null;
      if (btn && btn.getAttribute('data-id')) handleSaveContact(btn.getAttribute('data-id'));
    });

    ui.friendSearchBtn.addEventListener('click', doFriendSearch);
    ui.friendSearch.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); doFriendSearch(); }
    });
    ui.friendSearch.addEventListener('input', function () { setFriendError(''); });
    ui.friendSearchResults.addEventListener('click', function (e) {
      const btn = e.target.closest ? e.target.closest('button[data-action]') : null;
      if (!btn) return;
      const action = btn.getAttribute('data-action');
      const nick = btn.getAttribute('data-nick');
      if (action && nick) handleFriendAction(action, nick);
    });
    ui.friendsList.addEventListener('click', function (e) {
      const btn = e.target.closest ? e.target.closest('button[data-action]') : null;
      if (!btn) return;
      const action = btn.getAttribute('data-action');
      const nick = btn.getAttribute('data-nick');
      if (action && nick) handleFriendAction(action, nick);
    });

    ui.groupsList.addEventListener('click', handleGroupsListClick);
    ui.groupForm.addEventListener('submit', submitGroup);
    ui.groupName.addEventListener('input', function () { setGroupFormError(''); });
    ui.groupMembers.addEventListener('input', function () { setGroupFormError(''); });
    ui.groupMessageInput.addEventListener('input', function () { updateGroupCounter(); setGroupChatError(''); });
    ui.groupSendBtn.addEventListener('click', submitGroupMessage);
    ui.groupMessageInput.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); submitGroupMessage(); }
    });
    if (ui.groupPhotoBtn) ui.groupPhotoBtn.addEventListener('click', function () { if (ui.groupPhotoInput) ui.groupPhotoInput.click(); });
    if (ui.groupPhotoInput) ui.groupPhotoInput.addEventListener('change', handleGroupPhotoChange);
    if (ui.groupPhotoClear) ui.groupPhotoClear.addEventListener('click', function () { clearGroupDraftPhoto(); setGroupChatError(''); });
    ui.groupBackBtn.addEventListener('click', backToGroupsList);
    ui.groupDeleteBtn.addEventListener('click', handleDeleteGroup);
    ui.groupMemberAddForm.addEventListener('submit', submitGroupMemberAdd);
    ui.groupMembersList.addEventListener('click', handleGroupMembersClick);

    ui.adminUsers.addEventListener('click', handleAdminUsersClick);
    if (ui.adminApplications) ui.adminApplications.addEventListener('click', handleApplicationListClick);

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

  /* ===== Классический форум: разделы, темы, ответы ===== */
  const FORUM_NEWS_ROLES = ['techadmin', 'admin', 'editor', 'moderator'];
  const FORUM_SECTION_ICONS = {
    news: 'Н', help: '?', knowledge: 'Б', rules: 'П', community: 'О', suggestions: 'И'
  };
  function forumSectionById(id) {
    return forumSections.find(function (sec) { return sec.id === id; }) || null;
  }
  function forumCanCreateTopic(sectionId) {
    if (!currentUser) return false;
    if (!sectionId) return false;
    if (sectionId === 'news' && FORUM_NEWS_ROLES.indexOf(userRole(currentUser)) < 0) return false;
    return true;
  }
  function setForumView(view) {
    forumView = view;
    if (ui.forumHome) ui.forumHome.hidden = view !== 'home';
    if (ui.forumSection) ui.forumSection.hidden = view !== 'section';
    if (ui.forumTopic) ui.forumTopic.hidden = view !== 'topic';
    updateForumUserState();
  }
  function updateForumUserState() {
    if (!ui.forumHome) return;
    const canCreate = forumView === 'section' && activeForumSection && forumCanCreateTopic(activeForumSection);
    if (ui.newTopicBtn) ui.newTopicBtn.hidden = !canCreate;
    if (ui.newTopicForm && !canCreate) ui.newTopicForm.hidden = true;
    const logged = !!currentUser;
    if (ui.forumReplyForm) ui.forumReplyForm.hidden = !logged;
    if (ui.forumReplyLoginHint) ui.forumReplyLoginHint.hidden = logged;
    if (forumView === 'home' && !forumHomeLoaded) loadForumHome();
  }
  function forumSectionItemHtml(sec) {
    const lt = sec.lastTopic;
    const lastHtml = lt
      ? '<span class="f-forum-last-title">' + esc(lt.title) + '</span>' +
        '<span class="f-forum-last-meta">' + esc(lt.author || 'Автор') + ' · ' + esc(formatTime(lt.lastAt || lt.createdAt)) +
        (lt.replies ? ' · ' + esc(lt.replies) + ' отв.' : '') + '</span>'
      : '<span class="f-forum-last-empty">Пока нет тем — начни обсуждение</span>';
    return (
      '<button type="button" class="f-forum-section-item" data-action="open-section" data-id="' + esc(sec.id) + '">' +
        '<span class="f-forum-section-icon" aria-hidden="true">' + esc(FORUM_SECTION_ICONS[sec.id] || '💬') + '</span>' +
        '<span class="f-forum-section-main">' +
          '<strong class="f-forum-section-name">' + esc(sec.name) + '</strong>' +
          '<span class="f-forum-section-desc">' + esc(sec.description || '') + '</span>' +
        '</span>' +
        '<span class="f-forum-section-counts">' +
          '<span><b>' + esc(sec.topicsCount || 0) + '</b> тем</span>' +
          '<span><b>' + esc(sec.messagesCount || 0) + '</b> сообщений</span>' +
        '</span>' +
        '<span class="f-forum-last">' + lastHtml + '</span>' +
      '</button>'
    );
  }
  function renderForumHome() {
    if (!ui.forumSectionsList) return;
    if (forumLoading && !forumHomeLoaded) {
      ui.forumSectionsList.innerHTML = '<div class="f-list-empty">Загружаю разделы…</div>';
    } else if (forumSectionsError) {
      ui.forumSectionsList.innerHTML = '<div class="f-list-empty">' + esc(forumSectionsError) + '</div>';
    } else if (!forumSections.length) {
      ui.forumSectionsList.innerHTML = '<div class="f-list-empty">Разделы пока не созданы.</div>';
    } else {
      ui.forumSectionsList.innerHTML = forumSections.map(forumSectionItemHtml).join('');
    }
    if (ui.forumSectionsCount) {
      ui.forumSectionsCount.textContent = forumSections.length ? forumSections.length + ' разделов' : '—';
    }
    // Последние темы по всем разделам
    if (ui.forumLastTopics) {
      const last = [];
      forumSections.forEach(function (sec) {
        if (sec.lastTopic && sec.lastTopic.id) {
          last.push({ sec: sec, topic: sec.lastTopic });
        }
      });
      last.sort(function (a, b) {
        return String(b.topic.lastAt || b.topic.createdAt || '').localeCompare(String(a.topic.lastAt || a.topic.createdAt || ''));
      });
      if (!last.length) {
        ui.forumLastTopics.innerHTML = '<div class="f-list-empty">Пока нет тем — стань первым автором.</div>';
      } else {
        ui.forumLastTopics.innerHTML = last.slice(0, 8).map(function (item) {
          const t = item.topic;
          return (
            '<button type="button" class="f-last-topic" data-action="open-topic" data-id="' + esc(t.id) + '">' +
              '<span class="f-last-topic-title">' + esc(t.title) + '</span>' +
              '<span class="f-last-topic-meta">' + esc(item.sec.name) + ' · ' + esc(t.author || 'Автор') + ' · ' + esc(formatTime(t.lastAt || t.createdAt)) +
              (t.replies ? ' · ' + esc(t.replies) + ' отв.' : '') + '</span>' +
            '</button>'
          );
        }).join('');
      }
    }
    // Статистика
    const st = forumStatsCache;
    if (st) {
      if (ui.statTopics) ui.statTopics.textContent = String(st.topics || 0);
      if (ui.statPosts) ui.statPosts.textContent = String(st.posts || 0);
      if (ui.statUsers) ui.statUsers.textContent = String(st.users || 0);
      if (ui.statNewest) ui.statNewest.textContent = st.newestUser || '—';
    }
    renderForumOnline();
  }
  function forumOnlineChipHtml(item) {
    const nick = typeof item === 'string' ? item : (item.nick || '');
    const role = typeof item === 'string' ? roleNorm('', nick) : roleNorm(item.role, nick);
    return (
      '<span class="f-online-chip" data-role="' + esc(role) + '">' +
        '<span class="f-online-avatar" aria-hidden="true">' + esc(initialOf(nick)) + '</span>' +
        '<span class="f-online-nick">' + esc(nick) + '</span>' +
        '<span class="f-online-role">' + esc(roleLabel(role)) + '</span>' +
      '</span>'
    );
  }
  function renderForumOnline() {
    const list = Array.isArray(forumOnline.users) ? forumOnline.users : [];
    const count = Number(forumOnline.count != null ? forumOnline.count : list.length) || 0;
    onlineCount = count;
    if (ui.onlineCount) ui.onlineCount.textContent = String(count);
    if (ui.onlineTotal) ui.onlineTotal.textContent = String(count);
    if (ui.onlineGuests) ui.onlineGuests.textContent = String(Number(forumOnline.guests || 0) || 0);
    if (ui.forumOnlineList) {
      ui.forumOnlineList.innerHTML = list.length
        ? list.map(forumOnlineChipHtml).join('')
        : '<span class="f-list-empty">Никого нет онлайн</span>';
    }
    if (ui.forumUsersList) {
      const seen = {};
      const chips = [];
      list.forEach(function (nick) { seen[nick.toLowerCase()] = true; });
      const items = Array.isArray(forumOnline.items) && forumOnline.items.length
        ? forumOnline.items
        : list.map(function (n) { return { nick: n, role: roleNorm('', n) }; });
      items.forEach(function (it) {
        if (it && it.nick) chips.push(forumOnlineChipHtml(it));
      });
      const newest = forumStatsCache && forumStatsCache.newestUser;
      if (newest && !seen[String(newest).toLowerCase()]) {
        chips.push(forumOnlineChipHtml({ nick: newest, role: roleNorm('', newest) }));
      }
      ui.forumUsersList.innerHTML = chips.length
        ? chips.join('')
        : '<span class="f-list-empty">Пользователей пока нет</span>';
    }
  }
  async function loadForumHome(force) {
    if (forumLoading) return;
    forumLoading = true;
    if (!forumHomeLoaded) renderForumHome();
    try {
      const results = await Promise.all([
        ForumApi.listSections(),
        ForumApi.getForumStats(),
        ForumApi.getOnline()
      ]);
      forumSections = Array.isArray(results[0]) ? results[0] : [];
      forumStatsCache = results[1] || { topics: 0, posts: 0, users: 0, newestUser: '' };
      forumOnline = results[2] || { users: [], count: 0, guests: 0, items: [] };
      forumSectionsError = '';
      forumHomeLoaded = true;
    } catch (err) {
      forumSectionsError = (err && err.message) || 'Не удалось загрузить разделы форума.';
      forumHomeLoaded = false;
    } finally {
      forumLoading = false;
      renderForumHome();
    }
  }
  function forumSectionHeader() {
    const sec = forumSectionById(activeForumSection);
    if (ui.forumSectionTitle) ui.forumSectionTitle.textContent = sec ? sec.name : 'Раздел';
    if (ui.forumSectionLabel) ui.forumSectionLabel.textContent = sec ? ('Раздел · ' + sec.name) : 'Раздел';
    if (ui.forumSectionDesc) {
      let desc = sec ? (sec.description || '') : '';
      if (activeForumSection === 'news' && currentUser && !forumCanCreateTopic('news')) {
        desc += (desc ? ' · ' : '') + 'Темы в «Новостях» создают только редакторы, модераторы и администрация.';
      }
      if (activeForumSection === 'news' && !currentUser) {
        desc += (desc ? ' · ' : '') + 'Темы в «Новостях» создают только редакторы, модераторы и администрация.';
      }
      ui.forumSectionDesc.textContent = desc;
    }
  }
  function renderForumTopics() {
    if (!ui.forumTopicsList) return;
    if (forumTopicsError) {
      ui.forumTopicsList.innerHTML = '<div class="f-list-empty">' + esc(forumTopicsError) + '</div>';
      return;
    }
    if (!forumTopics.length) {
      ui.forumTopicsList.innerHTML = '<div class="f-list-empty">Пока нет тем — стань первым автором!</div>';
      return;
    }
    ui.forumTopicsList.innerHTML = forumTopics.map(function (t) {
      return (
        '<button type="button" class="f-forum-topic-item" data-action="open-topic" data-id="' + esc(t.id) + '">' +
          '<span class="f-topic-avatar" aria-hidden="true">' + esc(initialOf(t.author)) + '</span>' +
          '<span class="f-topic-main">' +
            '<strong class="f-topic-title">' + esc(t.title) + '</strong>' +
            '<span class="f-topic-meta">Автор: ' + esc(t.author || '—') + ' · ' + esc(formatTime(t.createdAt)) + '</span>' +
          '</span>' +
          '<span class="f-topic-stats">' +
            '<span class="f-topic-replies">' + esc(t.replies || 0) + ' отв.</span>' +
            '<span class="f-topic-last">Последний: ' + esc(formatTime(t.lastAt || t.createdAt)) + '</span>' +
          '</span>' +
        '</button>'
      );
    }).join('');
  }
  async function loadForumTopics(sectionId) {
    forumTopicsError = '';
    forumTopics = [];
    if (ui.forumTopicsList) ui.forumTopicsList.innerHTML = '<div class="f-list-empty">Загружаю темы…</div>';
    try {
      const list = await ForumApi.listTopics(sectionId, 50);
      if (activeForumSection !== sectionId) return;
      forumTopics = Array.isArray(list) ? list : [];
    } catch (err) {
      forumTopicsError = (err && err.message) || 'Не удалось загрузить темы.';
    }
    renderForumTopics();
  }
  function openForumSection(sectionId) {
    activeForumSection = sectionId;
    activeForumTopicId = '';
    activeForumTopic = null;
    forumTopics = [];
    forumTopicsError = '';
    setForumView('section');
    forumSectionHeader();
    if (ui.newTopicForm) ui.newTopicForm.hidden = true;
    setError(ui.newTopicError, '');
    loadForumTopics(sectionId);
    if (ui.forumSection) ui.forumSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function forumPostHtml(post, index) {
    const role = roleNorm(post.role, post.nick);
    return (
      '<article class="f-forum-post" data-post-id="' + esc(post.id) + '">' +
        '<div class="f-forum-post-head">' +
          '<span class="f-forum-post-avatar" aria-hidden="true">' + esc(initialOf(post.nick)) + '</span>' +
          '<span class="f-forum-post-author">' +
            '<strong>' + esc(post.nick || 'Гость') + '</strong>' +
            '<span class="f-role-badge" data-role="' + esc(role) + '">' + esc(roleLabel(role)) + '</span>' +
          '</span>' +
          '<span class="f-forum-post-date">' + esc(formatTime(post.createdAt)) + '</span>' +
        '</div>' +
        '<div class="f-forum-post-text">' + esc(post.text || '') + '</div>' +
        (index === 0 ? '<span class="f-forum-post-badge">Автор темы</span>' : '') +
      '</article>'
    );
  }
  function renderForumTopic() {
    if (!ui.forumPostsList) return;
    const t = activeForumTopic;
    if (!t) {
      ui.forumPostsList.innerHTML = '<div class="f-list-empty">' + esc(forumTopicError || 'Загружаю тему…') + '</div>';
      return;
    }
    const sec = forumSectionById(t.sectionId);
    if (ui.forumTopicSection) ui.forumTopicSection.textContent = sec ? sec.name : (t.sectionName || 'Тема форума');
    if (ui.forumTopicTitle) ui.forumTopicTitle.textContent = t.title || '—';
    if (ui.forumTopicMeta) {
      ui.forumTopicMeta.textContent = 'Автор: ' + (t.author || '—') + ' · создана ' + formatTime(t.createdAt) +
        ' · ' + (t.replies || 0) + ' ответов';
    }
    if (forumTopicError) {
      ui.forumPostsList.innerHTML = '<div class="f-list-empty">' + esc(forumTopicError) + '</div>';
      return;
    }
    if (!forumPosts.length) {
      ui.forumPostsList.innerHTML = '<div class="f-list-empty">В теме пока нет сообщений.</div>';
      return;
    }
    ui.forumPostsList.innerHTML = forumPosts.map(forumPostHtml).join('');
  }
  async function loadForumTopic(topicId) {
    forumTopicError = '';
    forumPosts = [];
    activeForumTopic = null;
    if (ui.forumPostsList) ui.forumPostsList.innerHTML = '<div class="f-list-empty">Загружаю тему…</div>';
    renderForumTopic();
    try {
      const data = await ForumApi.getTopic(topicId);
      if (activeForumTopicId !== topicId) return;
      activeForumTopic = data.topic;
      forumPosts = Array.isArray(data.posts) ? data.posts : [];
    } catch (err) {
      forumTopicError = (err && err.message) || 'Не удалось загрузить тему.';
    }
    renderForumTopic();
    updateForumUserState();
  }
  function openForumTopic(topicId) {
    activeForumTopicId = topicId;
    setForumView('topic');
    if (ui.forumTopic) ui.forumTopic.scrollIntoView({ behavior: 'smooth', block: 'start' });
    loadForumTopic(topicId);
  }
  function showForumHomeScroll(targetId) {
    setForumView('home');
    if (!forumHomeLoaded) loadForumHome();
    if (targetId) {
      const el = $(targetId);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }
  async function submitNewTopic(e) {
    if (e) e.preventDefault();
    setError(ui.newTopicError, '');
    if (!currentUser) { showToast('Войди, чтобы создать тему.', true); return; }
    if (!activeForumSection) return;
    if (!forumCanCreateTopic(activeForumSection)) {
      setError(ui.newTopicError, 'Темы в этом разделе может создавать только редактор, модератор или администрация.');
      return;
    }
    const title = (ui.newTopicTitle.value || '').trim();
    const text = (ui.newTopicText.value || '').trim();
    if (!title) { setError(ui.newTopicError, 'Введи название темы.'); ui.newTopicTitle.focus(); return; }
    if (!text) { setError(ui.newTopicError, 'Введи текст темы.'); ui.newTopicText.focus(); return; }
    if (forumSending) return;
    forumSending = true;
    ui.newTopicSubmit.disabled = true;
    try {
      const topic = await ForumApi.createTopic(activeForumSection, { title: title, text: text });
      ui.newTopicTitle.value = '';
      ui.newTopicText.value = '';
      if (ui.newTopicForm) ui.newTopicForm.hidden = true;
      showToast('Тема опубликована.');
      await loadForumHome(true);
      openForumTopic(topic.id);
    } catch (err) {
      if (!handleUnauthorized(err)) setError(ui.newTopicError, (err && err.message) || 'Не удалось создать тему.');
    } finally {
      forumSending = false;
      ui.newTopicSubmit.disabled = false;
    }
  }
  async function submitForumReply(e) {
    if (e) e.preventDefault();
    setError(ui.forumReplyError, '');
    if (!currentUser) { showToast('Войди, чтобы ответить в теме.', true); return; }
    if (!activeForumTopicId) return;
    const text = (ui.forumReplyText.value || '').trim();
    if (!text) { setError(ui.forumReplyError, 'Введи текст ответа.'); ui.forumReplyText.focus(); return; }
    if (forumSending) return;
    forumSending = true;
    ui.forumReplySubmit.disabled = true;
    try {
      await ForumApi.createPost(activeForumTopicId, { text: text });
      ui.forumReplyText.value = '';
      showToast('Ответ отправлен.');
      await loadForumTopic(activeForumTopicId);
      loadForumHome(true);
    } catch (err) {
      if (!handleUnauthorized(err)) setError(ui.forumReplyError, (err && err.message) || 'Не удалось отправить ответ.');
    } finally {
      forumSending = false;
      ui.forumReplySubmit.disabled = false;
    }
  }
  function handleForumClick(e) {
    const nav = e.target.closest ? e.target.closest('[data-forum-nav]') : null;
    if (nav) {
      const key = nav.getAttribute('data-forum-nav');
      if (key === 'home') { e.preventDefault(); setBurgerOpen(false); showForumHomeScroll(null); return; }
      if (key === 'sections') { e.preventDefault(); setBurgerOpen(false); showForumHomeScroll('forum-sections'); return; }
      if (key === 'users') { e.preventDefault(); setBurgerOpen(false); showForumHomeScroll('forum-users'); return; }
      if (key === 'chat') { setBurgerOpen(false); return; }
    }
    const btn = e.target.closest ? e.target.closest('[data-action]') : null;
    if (!btn) return;
    const action = btn.getAttribute('data-action');
    if (action === 'open-section') {
      const id = btn.getAttribute('data-id');
      if (id) openForumSection(id);
    } else if (action === 'open-topic') {
      const id = btn.getAttribute('data-id');
      if (id) openForumTopic(id);
    } else if (action === 'forum-home') {
      showForumHomeScroll(null);
    } else if (action === 'forum-back-section') {
      if (activeForumSection) openForumSection(activeForumSection);
      else showForumHomeScroll('forum-sections');
    }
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
    ui.forumHome = $('forum-home');
    ui.forumSection = $('forum-section');
    ui.forumTopic = $('forum-topic');
    ui.forumSectionsList = $('forum-sections-list');
    ui.forumSectionsCount = $('forum-sections-count');
    ui.forumLastTopics = $('forum-last-topics');
    ui.forumOnlineList = $('forum-online-list');
    ui.forumUsersList = $('forum-users-list');
    ui.onlineTotal = $('online-total');
    ui.onlineGuests = $('online-guests');
    ui.statTopics = $('stat-topics');
    ui.statPosts = $('stat-posts');
    ui.statUsers = $('stat-users');
    ui.statNewest = $('stat-newest');
    ui.forumSectionTitle = $('forum-section-title');
    ui.forumSectionLabel = $('forum-section-label');
    ui.forumSectionDesc = $('forum-section-desc');
    ui.forumTopicsList = $('forum-topics-list');
    ui.newTopicBtn = $('new-topic-btn');
    ui.newTopicForm = $('new-topic-form');
    ui.newTopicTitle = $('new-topic-title');
    ui.newTopicText = $('new-topic-text');
    ui.newTopicError = $('new-topic-error');
    ui.newTopicSubmit = $('new-topic-submit');
    ui.newTopicCancel = $('new-topic-cancel');
    ui.forumTopicSection = $('forum-topic-section');
    ui.forumTopicTitle = $('forum-topic-title');
    ui.forumTopicMeta = $('forum-topic-meta');
    ui.forumPostsList = $('forum-posts-list');
    ui.forumReplyForm = $('forum-reply-form');
    ui.forumReplyText = $('forum-reply-text');
    ui.forumReplyError = $('forum-reply-error');
    ui.forumReplySubmit = $('forum-reply-submit');
    ui.forumReplyLoginHint = $('forum-reply-login-hint');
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
    ui.branchDescription = $('branch-description');
    ui.branchSubmit = $('branch-submit');
    ui.branchError = $('branch-error');
    ui.branchHint = $('branch-hint');

    ui.applicationForm = $('application-form');
    ui.appWhy = $('app-why');
    ui.appAbout = $('app-about');
    ui.appSubmit = $('app-submit');
    ui.appError = $('app-error');
    ui.appManage = $('app-manage');
    ui.appManageList = $('app-manage-list');
    ui.photoModeration = $('photo-moderation');
    ui.photoModerationList = $('photo-moderation-list');
    ui.myApplications = $('my-applications');
    ui.myApplicationsList = $('my-applications-list');

    ui.friendsSection = $('friends');
    ui.friendSearch = $('friend-search');
    ui.friendSearchBtn = $('friend-search-btn');
    ui.friendError = $('friend-error');
    ui.friendSearchResults = $('friend-search-results');
    ui.friendsList = $('friends-list');
    ui.friendsHint = $('friends-hint');

    ui.groupsSection = $('groups');
    ui.groupsListWrap = $('group-list-wrap');
    ui.groupsList = $('groups-list');
    ui.groupForm = $('group-form');
    ui.groupName = $('group-name');
    ui.groupMembers = $('group-members');
    ui.groupFormError = $('group-form-error');
    ui.groupSubmit = $('group-submit');
    ui.groupChat = $('group-chat');
    ui.groupChatTitle = $('group-chat-title');
    ui.groupChatSub = $('group-chat-sub');
    ui.groupBackBtn = $('group-back-btn');
    ui.groupDeleteBtn = $('group-delete-btn');
    ui.groupMessages = $('group-messages');
    ui.groupChatError = $('group-chat-error');
    ui.groupMessageInput = $('group-message-input');
    ui.groupSendBtn = $('group-send-btn');
    ui.groupCharCounter = $('group-char-counter');
    ui.groupPhotoBtn = $('group-photo-btn');
    ui.groupPhotoInput = $('group-photo-input');
    ui.groupPhotoPreviewWrap = $('group-photo-preview-wrap');
    ui.groupPhotoPreview = $('group-photo-preview');
    ui.groupPhotoClear = $('group-photo-clear');
    ui.groupPhotoWarning = $('group-photo-warning');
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
    loadForumHome();
    window.setInterval(function () {
      if (document.hidden) return;
      loadForumHome();
      if (forumView === 'topic' && activeForumTopicId) loadForumTopic(activeForumTopicId);
    }, 30000);
    restoreSession();
  }

  init();
})();
