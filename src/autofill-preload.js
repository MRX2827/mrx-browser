/**
 * Скрипт автозаполнения, который Nova внедряет в веб-страницы.
 * • Сообщает Nova, есть ли на странице форма входа (чтобы показать кнопку-ключ).
 * • По команде Nova заполняет логин и пароль (пароль идёт из главного процесса
 *   напрямую в страницу, минуя интерфейс браузера).
 */
try {
  const { ipcRenderer } = require('electron');
  if (window.top === window) {
    const vis = (el) => el && el.offsetParent !== null && !el.disabled && el.type !== 'hidden';
    const pwFields = () => [...document.querySelectorAll('input[type="password"]')].filter(vis);
    const host = () => location.hostname.replace(/^www\./, '');

    const setVal = (el, val) => {
      try {
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement;
        const setter = Object.getOwnPropertyDescriptor(proto.prototype, 'value').set;
        setter.call(el, val);
      } catch { el.value = val; }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };

    let last = null;
    const report = () => {
      const has = pwFields().length > 0;
      const key = host() + '|' + has;
      if (key === last) return;
      last = key;
      ipcRenderer.send('autofill:page', { host: host(), hasLogin: has });
    };

    ipcRenderer.on('autofill:do', (_e, cred) => {
      if (!cred || cred.origin !== location.origin) return;
      const pw = pwFields()[0];
      if (!pw) return;
      const scope = pw.form || document;
      if (cred.username) {
        const user = scope.querySelector(
          'input[autocomplete="username"],input[type="email"],input[name*="user" i],input[name*="login" i],input[name*="email" i],input[id*="user" i],input[id*="login" i],input[id*="email" i],input[type="text"]:not([type="hidden"])'
        );
        if (user && vis(user)) setVal(user, cred.username);
      }
      setVal(pw, cred.password);
      pw.focus();
    });

    const onReady = () => { report(); setTimeout(report, 1200); };
    if (document.readyState !== 'loading') onReady();
    else document.addEventListener('DOMContentLoaded', onReady);
    let t = null;
    new MutationObserver(() => { clearTimeout(t); t = setTimeout(report, 600); })
      .observe(document.documentElement, { childList: true, subtree: true });
  }
} catch {}
