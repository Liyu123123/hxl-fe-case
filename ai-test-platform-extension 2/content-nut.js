/**
 * 运行在 nut.xlbsoft.com 页面里：把页面 localStorage 的 token 同步给插件后台。
 * 登录、退出、token 刷新都会在 1 秒内同步过去。
 */
(() => {
  let last = null;

  function readToken() {
    try {
      return localStorage.getItem('token') || '';
    } catch {
      return '';
    }
  }

  function sync(force) {
    const token = readToken();
    if (!force && token === last) return;
    last = token;
    try {
      chrome.runtime.sendMessage({ type: 'NUT_TOKEN', token }, () => {
        // 后台可能还没就绪，忽略 lastError
        void chrome.runtime.lastError;
      });
    } catch {
      // 插件上下文失效（重新加载插件后旧页面），忽略
    }
  }

  sync(true);
  setInterval(() => sync(false), 1000);
  window.addEventListener('storage', () => sync(false));

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'PING_NUT') {
      sendResponse({ token: readToken() });
    }
  });
})();
