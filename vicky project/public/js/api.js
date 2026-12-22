/* Buildnest Solutions — Secure API Client */
(function () {
  let csrfToken = null;
  let eventSource = null;

  function setCsrfToken(token) {
    csrfToken = token || null;
  }

  async function request(path, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const headers = { ...(options.headers || {}) };
    if (options.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && csrfToken) {
      headers['X-CSRF-Token'] = csrfToken;
    }
    const res = await fetch(path, {
      ...options,
      method,
      headers,
      credentials: 'same-origin'
    });
    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await res.json() : null;
    if (!res.ok) {
      const err = new Error(data?.error || `Request failed (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function connectEvents(handlers = {}) {
    disconnectEvents();
    if (typeof EventSource === 'undefined') return;
    eventSource = new EventSource('/api/events', { withCredentials: true });
    Object.entries(handlers).forEach(([ev, fn]) => {
      eventSource.addEventListener(ev, (e) => {
        try {
          fn(JSON.parse(e.data));
        } catch (_) {
          fn({});
        }
      });
    });
  }

  function disconnectEvents() {
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
  }

  window.BuildnestAPI = {
    setCsrfToken,
    get: (p) => request(p),
    post: (p, body) => request(p, { method: 'POST', body: JSON.stringify(body) }),
    patch: (p, body) => request(p, { method: 'PATCH', body: JSON.stringify(body) }),
    del: (p) => request(p, { method: 'DELETE' }),
    connectEvents,
    disconnectEvents
  };
})();
