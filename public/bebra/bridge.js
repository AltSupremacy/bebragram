// Connects a page of an extension with the app around it
(() => {
  const listeners = [];
  const waiting = [];

  window.addEventListener('message', (e) => {
    if (e.source !== window.parent || e.origin !== window.location.origin || !e.data || !('bebra' in e.data)) return;
    if (listeners.length) listeners.forEach((listener) => listener(e.data.bebra));
    else waiting.push(e.data.bebra);
  });

  window.bebra = {
    post: (data) => window.parent.postMessage({ bebra: data }, window.location.origin),
    onMessage: (listener) => {
      listeners.push(listener);
      waiting.splice(0).forEach(listener);
    },
  };
})();
