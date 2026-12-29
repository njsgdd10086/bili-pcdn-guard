/*
 * Bili PCDN Guard - MAIN-world interceptor.
 *
 * Bilibili's web player receives its DASH/durl map from a JSON "playurl"
 * response. Blocking PCDN hosts at the network layer can leave audio or video
 * with no usable source, so this script instead rewrites the JSON per stream:
 * use a normal-CDN candidate when one exists, otherwise keep the original
 * PCDN candidate as a safety fallback.
 */
(function installBiliPcdnGuardPage() {
  'use strict';

  const core = globalThis.BiliPcdnGuardCore;
  const PAGE_SOURCE = 'bili-pcdn-guard:page';
  const CONTROL_SOURCE = 'bili-pcdn-guard:control';
  const ENABLED_STORAGE_KEY = 'bili-pcdn-guard:enabled';

  if (!core || globalThis.__biliPcdnGuardInstalled) {
    return;
  }
  globalThis.__biliPcdnGuardInstalled = true;

  const state = {
    enabled: true,
    stats: core.createStats(),
  };

  try {
    if (window.localStorage.getItem(ENABLED_STORAGE_KEY) === '0') {
      state.enabled = false;
    }
  } catch (_error) {
    // Storage can be unavailable in sandboxed frames; enabled is the default.
  }

  function snapshotStats() {
    return Object.assign({}, state.stats);
  }

  function publish(type, payload) {
    try {
      window.postMessage(Object.assign({
        source: PAGE_SOURCE,
        type,
      }, payload || {}), '*');
    } catch (_error) {
      // Never let extension telemetry interfere with playback.
    }
  }

  function processPlayInfo(data) {
    let result;
    try {
      result = core.optimizePlayInfo(data);
    } catch (_error) {
      return { changed: false, inspected: false };
    }
    if (!result.inspected) {
      return result;
    }
    state.stats.responses += 1;
    core.addStreamStats(state.stats, result.stats);
    publish('STATS', { stats: snapshotStats() });
    return result;
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) {
      return;
    }
    const message = event.data;
    if (!message || message.source !== CONTROL_SOURCE) {
      return;
    }
    if (message.type === 'SET_ENABLED') {
      state.enabled = message.enabled !== false;
    } else if (message.type === 'PING') {
      publish('READY', {
        enabled: state.enabled,
        stats: snapshotStats(),
      });
    }
  });

  /*
   * Logged-in Bilibili pages often embed the first playinfo payload as an
   * inline `window.__playinfo__ = {...}` assignment; in that case no
   * fetch/XHR call exists to intercept. Install a lightweight accessor before
   * any page script runs so that the value is rewritten in place as soon as
   * the page assigns it. The getter still returns the same object, preserving
   * the page's normal behaviour.
   */
  let initialPlayInfoValue;
  try {
    const existingDescriptor = Object.getOwnPropertyDescriptor(window, '__playinfo__');
    if (existingDescriptor && Object.prototype.hasOwnProperty.call(existingDescriptor, 'value')) {
      initialPlayInfoValue = existingDescriptor.value;
      if (state.enabled && initialPlayInfoValue && typeof initialPlayInfoValue === 'object') {
        processPlayInfo(initialPlayInfoValue);
      }
    }
    Object.defineProperty(window, '__playinfo__', {
      configurable: true,
      enumerable: true,
      get: function getPlayInfo() {
        return initialPlayInfoValue;
      },
      set: function setPlayInfo(value) {
        initialPlayInfoValue = value;
        if (state.enabled && value && typeof value === 'object') {
          processPlayInfo(value);
        }
      },
    });
  } catch (_error) {
    // A frozen/non-configurable page global is left untouched.
  }

  /**
   * Wrap fetch for the player's JSON API calls. Only responses whose request
   * URL is a Bilibili playurl endpoint are read; everything else is returned
   * untouched and with its original stream/body.
   */
  const originalFetch = window.fetch;
  if (typeof originalFetch === 'function') {
    const guardedFetch = async function guardedFetch() {
      const args = arguments;
      const response = await Reflect.apply(originalFetch, window, args);
      if (!state.enabled) {
        return response;
      }

      let requestUrl = '';
      try {
        const input = args[0];
        requestUrl = typeof input === 'string'
          ? input
          : (input && typeof input.url === 'string' ? input.url : '');
      } catch (_error) {
        return response;
      }
      if (!core.isPlayurlRequest(requestUrl)) {
        return response;
      }

      try {
        const data = await response.clone().json();
        const result = processPlayInfo(data);
        if (!result.changed) {
          return response;
        }

        const headers = new Headers(response.headers);
        // The body is now decoded plain JSON; stale encoding/length headers
        // would make the browser try to decode it a second time.
        headers.delete('content-encoding');
        headers.delete('content-length');

        const rewritten = new Response(JSON.stringify(data), {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
        for (const key of ['url', 'redirected', 'type']) {
          try {
            Object.defineProperty(rewritten, key, {
              configurable: true,
              value: response[key],
            });
          } catch (_error) {
            // Cosmetic fidelity only; the body and headers are what matter.
          }
        }
        return rewritten;
      } catch (_error) {
        // Not JSON, opaque response, network error, etc.: never break the page.
        return response;
      }
    };

    try {
      Object.defineProperty(window, 'fetch', {
        configurable: true,
        writable: true,
        value: guardedFetch,
      });
    } catch (_error) {
      window.fetch = guardedFetch;
    }
  }

  /**
   * Cover the XHR path too. A getter on the individual XHR instance runs
   * before page callbacks can read responseText/response, regardless of
   * whether the callback uses onload, onreadystatechange or addEventListener.
   */
  const NativeXHR = window.XMLHttpRequest;
  if (NativeXHR && NativeXHR.prototype) {
    const nativeOpen = NativeXHR.prototype.open;
    const nativeSend = NativeXHR.prototype.send;
    const responseTextDescriptor = Object.getOwnPropertyDescriptor(NativeXHR.prototype, 'responseText');
    const responseDescriptor = Object.getOwnPropertyDescriptor(NativeXHR.prototype, 'response');

    if (
      typeof nativeOpen === 'function' &&
      typeof nativeSend === 'function' &&
      responseTextDescriptor && typeof responseTextDescriptor.get === 'function' &&
      responseDescriptor && typeof responseDescriptor.get === 'function'
    ) {
      NativeXHR.prototype.open = function guardedOpen(method, url) {
        let urlString = '';
        try {
          urlString = typeof url === 'string' ? url : (url && url.href ? url.href : String(url || ''));
        } catch (_error) {
          urlString = '';
        }
        this.__biliPcdnGuardUrl = urlString;
        this.__biliPcdnGuardProcessed = false;
        this.__biliPcdnGuardText = null;
        return Reflect.apply(nativeOpen, this, arguments);
      };

      NativeXHR.prototype.send = function guardedSend() {
        const xhr = this;
        if (!core.isPlayurlRequest(xhr.__biliPcdnGuardUrl) || !state.enabled) {
          return Reflect.apply(nativeSend, this, arguments);
        }

        function processXhr() {
          if (xhr.__biliPcdnGuardProcessed || xhr.readyState !== 4) {
            return;
          }
          xhr.__biliPcdnGuardProcessed = true;
          if (!state.enabled) {
            return;
          }
          try {
            const responseType = xhr.responseType || '';
            if (responseType === '' || responseType === 'text') {
              const raw = responseTextDescriptor.get.call(xhr);
              if (typeof raw !== 'string' || raw.length === 0) {
                return;
              }
              const data = JSON.parse(raw);
              const result = processPlayInfo(data);
              if (result.changed) {
                xhr.__biliPcdnGuardText = JSON.stringify(data);
              }
            } else if (responseType === 'json') {
              const data = responseDescriptor.get.call(xhr);
              if (data && typeof data === 'object') {
                processPlayInfo(data);
              }
            }
          } catch (_error) {
            // Leave non-JSON or failed XHR responses untouched.
          }
        }

        try {
          Object.defineProperty(xhr, 'responseText', {
            configurable: true,
            enumerable: responseTextDescriptor.enumerable,
            get: function guardedResponseText() {
              if (xhr.readyState === 4) {
                processXhr();
              }
              if (xhr.__biliPcdnGuardText !== null) {
                return xhr.__biliPcdnGuardText;
              }
              return responseTextDescriptor.get.call(xhr);
            },
          });
          Object.defineProperty(xhr, 'response', {
            configurable: true,
            enumerable: responseDescriptor.enumerable,
            get: function guardedResponse() {
              if (xhr.readyState === 4) {
                processXhr();
              }
              const responseType = xhr.responseType || '';
              if (responseType === '' || responseType === 'text') {
                if (xhr.__biliPcdnGuardText !== null) {
                  return xhr.__biliPcdnGuardText;
                }
                return responseTextDescriptor.get.call(xhr);
              }
              return responseDescriptor.get.call(xhr);
            },
          });
        } catch (_error) {
          // If the browser refuses instance-level getters, native XHR still works.
        }

        return Reflect.apply(nativeSend, this, arguments);
      };
    }
  }

  publish('READY', {
    enabled: state.enabled,
    stats: snapshotStats(),
  });
}());
