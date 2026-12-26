import {
  getCurrentChatId,
  getCurrentChatTitle,
  readModelForMeter,
  readTokenCountFromDom,
} from '../adapters/aistudio/selectors';
import {
  MainBridgeHost,
  STALE_TAB_BLOCKED_ERROR_NAME,
  isStaleTabBlockedError,
  readMainFlagsSync,
} from '../core/bridge';
import type {
  HookStatsSnapshot,
  MainWorldFlags,
  MainWorldHooksStatus,
  StaleBlockedEndpoint,
} from '../core/types';
import {
  extractModelFromRequest,
  stripLargeBase64Payloads,
} from '../plugins/usage-meter/parsers';

(() => {
  const win = window as Window & { __aisppMainBooted?: boolean };
  if (win.__aisppMainBooted) return;
  win.__aisppMainBooted = true;

  // Read mirrored MAIN flags synchronously at document_start before chrome.storage resolves
  let flags: MainWorldFlags = readMainFlagsSync();

  const hookStats: HookStatsSnapshot = {
    fetchCalls: 0,
    xhrCalls: 0,
    responseStreams: 0,
    responseMethods: 0,
    matchedGen: 0,
    matchedCount: 0,
    matchedUpdate: 0,
    errors: 0,
  };

  const installedHooks: MainWorldHooksStatus = {
    fetch: false,
    xhr: false,
    history: false,
    matchMedia: false,
  };

  let keepAliveTimerId: number | null = null;
  let staleLockedChatId: string | null = null;

  function isStaleLockActiveForCurrentPath(): boolean {
    if (!staleLockedChatId) return false;
    const normalizedPath = window.location.pathname.replace(/\/+$/, '');
    return normalizedPath === `/prompts/${staleLockedChatId}`;
  }

  function syncKeepAliveInterval(): void {
    if (flags.noIdleKeepAlive) {
      if (keepAliveTimerId !== null) return;
      keepAliveTimerId = window.setInterval(() => {
        if (document.hidden || !flags.noIdleKeepAlive) return;
        try {
          const moveOpts = { bubbles: false, cancelable: false };
          window.dispatchEvent(new MouseEvent('mousemove', moveOpts));
          document.dispatchEvent(new MouseEvent('mousemove', moveOpts));
          if (typeof PointerEvent === 'function') {
            window.dispatchEvent(new PointerEvent('pointermove', moveOpts));
            document.dispatchEvent(new PointerEvent('pointermove', moveOpts));
          }
        } catch {
          // ignore
        }
      }, 20_000);
    } else if (keepAliveTimerId !== null) {
      window.clearInterval(keepAliveTimerId);
      keepAliveTimerId = null;
    }
  }

  const bridge = new MainBridgeHost({
    initialFlags: flags,
    onFlagsChange: (next) => {
      flags = { ...next };
      syncKeepAliveInterval();
    },
    onStatsRequest: () => ({ ...hookStats }),
    onStaleLock: (chatId, locked) => {
      staleLockedChatId = locked && chatId ? chatId : null;
    },
    onPing: () => ({
      ok: true,
      hooks: { ...installedHooks },
      ts: Date.now(),
    }),
  });

  syncKeepAliveInterval();

  // =========================================================================
  // 1. SPA History Hook -> emits `route:change` over the bridge
  // =========================================================================
  let lastUrl = location.href;
  let lastPathname = location.pathname;
  let lastRouteChangeAt = 0;
  let staleCrossRouteDomModel: string | null = null;
  const CROSS_ROUTE_MODEL_GRACE_MS = 3000;

  function capturePreModel(url: string, reqBodyText: string): string | null {
    const fromReq = extractModelFromRequest(url, reqBodyText);
    if (fromReq && fromReq !== 'unknown') return fromReq;
    const domModel = readModelForMeter('unknown');
    if (!domModel || domModel === 'unknown') return null;
    if (
      staleCrossRouteDomModel &&
      Date.now() - lastRouteChangeAt < CROSS_ROUTE_MODEL_GRACE_MS &&
      domModel === staleCrossRouteDomModel
    ) {
      return null;
    }
    return domModel;
  }

  function emitRouteChange(
    source: 'pushState' | 'replaceState' | 'popstate',
    urlArg?: string | URL | null
  ): void {
    const nextUrl = urlArg ? new URL(String(urlArg), location.origin).href : location.href;
    const nextParsed = new URL(nextUrl);
    const prevUrl = lastUrl;
    const prevPathname = lastPathname;
    const prevChatId = getCurrentChatId(prevUrl);
    const nextChatId = getCurrentChatId(nextParsed.href);
    if (nextChatId !== prevChatId) {
      const domModel = readModelForMeter('unknown');
      lastRouteChangeAt = Date.now();
      staleCrossRouteDomModel = domModel !== 'unknown' ? domModel : null;
    }
    lastUrl = nextParsed.href;
    lastPathname = nextParsed.pathname;

    bridge.send({
      type: 'route:change',
      payload: {
        url: nextParsed.href,
        pathname: nextParsed.pathname,
        search: nextParsed.search,
        prevUrl,
        prevPathname,
        source,
      },
    });
  }

  try {
    const origPushState = history.pushState.bind(history);
    const origReplaceState = history.replaceState.bind(history);

    history.pushState = function (
      data: unknown,
      unused: string,
      url?: string | URL | null
    ): void {
      origPushState(data, unused, url);
      emitRouteChange('pushState', url);
    };

    history.replaceState = function (
      data: unknown,
      unused: string,
      url?: string | URL | null
    ): void {
      origReplaceState(data, unused, url);
      emitRouteChange('replaceState', url);
    };

    window.addEventListener('popstate', () => {
      emitRouteChange('popstate');
    });
    installedHooks.history = true;
  } catch (err) {
    console.warn('[AISPP:main] history hook failed:', err);
  }

  // =========================================================================
  // 2. No-Idle-FX Layer 1: Toggleable prefers-reduced-motion matchMedia Spoof
  // =========================================================================
  try {
    const origMatchMedia = window.matchMedia.bind(window);
    window.matchMedia = function (query: string): MediaQueryList {
      const mql = origMatchMedia(query);
      if (
        flags.noIdleMatchMedia &&
        typeof query === 'string' &&
        /prefers-reduced-motion/i.test(query)
      ) {
        const wantsReduce = /\breduce\b/i.test(query);
        const wantsNoPref = /\bno-preference\b/i.test(query);
        if (wantsReduce || wantsNoPref) {
          const spoofed = wantsReduce;
          return new Proxy(mql, {
            get(target, prop) {
              if (prop === 'matches') return spoofed;
              const val = Reflect.get(target, prop);
              return typeof val === 'function' ? val.bind(target) : val;
            },
          });
        }
      }
      return mql;
    };
    installedHooks.matchMedia = true;
  } catch (err) {
    console.warn('[AISPP:main] matchMedia hook failed:', err);
  }

  // =========================================================================
  // 3. Usage Meter 3-Layer Network Interceptors (fetch + Response/Stream + XHR)
  // =========================================================================
  function extractUrlString(input: unknown): string {
    if (typeof input === 'string') return input;
    if (input instanceof URL) return input.href;
    if (input && typeof input === 'object') {
      const rec = input as { url?: unknown; href?: unknown };
      if (typeof rec.url === 'string') return rec.url;
      if (typeof rec.href === 'string') return rec.href;
    }
    try {
      return String(input || '');
    } catch {
      return '';
    }
  }

  const sharedTextDecoder =
    typeof TextDecoder === 'function' ? new TextDecoder() : null;

  function decodeBodySync(body: unknown): string {
    if (!body) return '';
    if (typeof body === 'string') return body;
    try {
      if (body instanceof URLSearchParams) return body.toString();
      if (body instanceof ArrayBuffer && sharedTextDecoder) {
        return sharedTextDecoder.decode(new Uint8Array(body));
      }
      if (ArrayBuffer.isView(body) && sharedTextDecoder) {
        return sharedTextDecoder.decode(body);
      }
    } catch {}
    return '';
  }

  /** Fast O(1) host pre-filter so static assets, fonts, media, and telemetry skip all hook work. */
  function isRelevantGoogleApiUrl(url: string): boolean {
    if (!url) return false;
    return url.includes('clients6.google.com') || url.includes('googleapis.com');
  }

  function hasRequestBodyMethod(method: string | undefined): boolean {
    if (!method) return true;
    const upper = method.toUpperCase();
    return upper !== 'GET' && upper !== 'HEAD' && upper !== 'OPTIONS';
  }

  function isGenerateUrl(url: string): boolean {
    return (
      ((url.includes('clients6.google.com') || url.includes('googleapis.com')) &&
        /GenerateContent/i.test(url)) ||
      (url.includes('generativelanguage.googleapis.com') && /:(stream)?generateContent/i.test(url))
    );
  }

  function isQuotaCapableApiUrl(url: string): boolean {
    return (
      !isDriveSaveUrl(url) &&
      (url.includes('clients6.google.com') || url.includes('generativelanguage.googleapis.com'))
    );
  }

  function isCountTokensUrl(url: string): boolean {
    return (
      (url.includes('clients6.google.com') && /CountTokens/i.test(url)) ||
      (url.includes('generativelanguage.googleapis.com') && /:countTokens/i.test(url))
    );
  }

  function isUpdatePromptUrl(url: string): boolean {
    return url.includes('clients6.google.com') && /(?:UpdatePrompt|CreatePrompt)/i.test(url);
  }

  function getStaleBlockedEndpoint(url: string): StaleBlockedEndpoint | null {
    if (isGenerateUrl(url)) return 'GenerateContent';
    if (
      (url.includes('clients6.google.com') || url.includes('googleapis.com')) &&
      /UpdatePrompt/i.test(url)
    ) {
      return 'UpdatePrompt';
    }
    return null;
  }

  function notifyStaleNetBlocked(chatId: string, endpoint: StaleBlockedEndpoint): void {
    bridge.send({
      type: 'aispp:stale-net-blocked',
      payload: { chatId, endpoint, ts: Date.now() },
    });
  }

  function createNetEvent(type: string): Event {
    try {
      return new ProgressEvent(type);
    } catch {
      return new Event(type);
    }
  }

  function isDriveSaveUrl(url: string): boolean {
    return (
      url.includes('googleapis.com/upload/drive/') || url.includes('googleapis.com/drive/v3/files')
    );
  }

  function classifyRpcKind(url: string): 'generate' | 'count_tokens' | 'update_prompt' | null {
    if (isGenerateUrl(url)) return 'generate';
    if (isCountTokensUrl(url)) return 'count_tokens';
    if (isUpdatePromptUrl(url)) return 'update_prompt';
    return null;
  }

  function reportHookError(transport: string, url: string, err: unknown): void {
    if (isStaleTabBlockedError(err)) return;
    hookStats.errors++;
    const message = err instanceof Error ? err.message : String(err || 'unknown error');
    bridge.send({ type: 'net:hook-error', payload: { transport, url, message } });
  }

  function isAbortError(err: unknown): boolean {
    return (
      typeof err === 'object' &&
      err !== null &&
      (err as { name?: string }).name === 'AbortError'
    );
  }

  /** Lightweight signal: an intercepted generation request was aborted by the page/user. */
  function emitNetAborted(url: string, transport: string, chatId?: string): void {
    if (!flags.usageMeterNet) return;
    if (classifyRpcKind(url) !== 'generate') return;
    bridge.send({
      type: 'net:aborted',
      payload: { url, ts: Date.now(), chatId: chatId || getCurrentChatId(), transport },
    });
  }

  function emitRpcComplete(opts: {
    url: string;
    reqBodyText?: string;
    status?: number;
    resText?: string;
    preDomTokens?: number | null;
    preModel?: string | null;
    chatId?: string;
    chatTitle?: string;
    transport: string;
    forceKind?: 'generate' | 'count_tokens' | 'update_prompt';
  }): void {
    if (!flags.usageMeterNet) return;
    const kind = opts.forceKind ?? classifyRpcKind(opts.url);
    if (!kind) return;
    if (kind === 'generate') hookStats.matchedGen++;
    else if (kind === 'count_tokens') hookStats.matchedCount++;
    else if (kind === 'update_prompt') hookStats.matchedUpdate++;

    const reqBodyText = stripLargeBase64Payloads(opts.reqBodyText || '');
    const fromReq = extractModelFromRequest(opts.url, reqBodyText);
    const currentChatId = getCurrentChatId();
    const sameRoute = !opts.chatId || opts.chatId === currentChatId;
    const rawPreModel =
      fromReq && fromReq !== 'unknown'
        ? fromReq
        : sameRoute && opts.preModel && opts.preModel !== 'unknown'
          ? opts.preModel
          : null;
    const preModel =
      !fromReq &&
      rawPreModel &&
      staleCrossRouteDomModel &&
      Date.now() - lastRouteChangeAt < CROSS_ROUTE_MODEL_GRACE_MS &&
      rawPreModel === staleCrossRouteDomModel
        ? null
        : rawPreModel;

    bridge.send({
      type: 'net:rpc-complete',
      payload: {
        kind,
        url: opts.url,
        reqBodyText,
        status: opts.status ?? 200,
        resText: opts.resText || '',
        preDomTokens: opts.preDomTokens ?? null,
        preModel,
        chatId: opts.chatId || currentChatId,
        chatTitle: opts.chatTitle || getCurrentChatTitle(),
        transport: opts.transport,
      },
    });
  }

  async function readResponseStreamSafe(res: Response, onAbort?: () => void): Promise<string> {
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let acc = '';
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (value) acc += decoder.decode(value, { stream: true });
          if (done) break;
        }
      } catch (err) {
        // Keep everything received prior to abort/cancel
        if (isAbortError(err)) onAbort?.();
      } finally {
        try {
          acc += decoder.decode();
        } catch {}
      }
      return acc;
    }
    return await res.text();
  }

  interface StreamMeta {
    res: Response;
    url: string;
    status: number;
    preDomTokens: number | null;
    preModel: string | null;
    chatId: string;
    chatTitle: string;
  }

  const handledResponses = new WeakSet<Response>();
  const streamMetaMap = new WeakMap<ReadableStream, StreamMeta>();

  // Layer 1: window.fetch
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    installedHooks.fetch = true;
    window.fetch = function (
      input: RequestInfo | URL,
      init?: RequestInit
    ): Promise<Response> {
      const url = extractUrlString(input);

      // Fast-path short-circuit: non-AI-Studio / static / media / telemetry URLs bypass all hook work
      if (!isRelevantGoogleApiUrl(url)) {
        if (flags.usageMeterNet) hookStats.fetchCalls++;
        return origFetch.call(this, input, init);
      }

      if (isStaleLockActiveForCurrentPath() && staleLockedChatId) {
        const blockedEndpoint = getStaleBlockedEndpoint(url);
        if (blockedEndpoint) {
          notifyStaleNetBlocked(staleLockedChatId, blockedEndpoint);
          return Promise.reject(
            new DOMException(
              'Blocked by AI Studio Powerpack Stale Tab Guard',
              STALE_TAB_BLOCKED_ERROR_NAME
            )
          );
        }
      }

      if (!flags.usageMeterNet) {
        return origFetch.call(this, input, init);
      }

      hookStats.fetchCalls++;

      const driveSave = isDriveSaveUrl(url);
      const kind = driveSave ? null : classifyRpcKind(url);
      const isQuotaHost = !driveSave && !kind && isQuotaCapableApiUrl(url);

      // Short-circuit unrelated googleapis.com endpoints BEFORE reading/cloning request bodies
      if (!driveSave && !kind && !isQuotaHost) {
        return origFetch.call(this, input, init);
      }

      const method = init?.method ?? (input instanceof Request ? input.method : undefined);
      const mayHaveBody = hasRequestBodyMethod(method);
      const shouldEagerlyReadBody = (driveSave || Boolean(kind)) && mayHaveBody;
      const reqBodyText =
        shouldEagerlyReadBody && init && init.body
          ? stripLargeBase64Payloads(decodeBodySync(init.body))
          : '';
      let reqBodyPromise: Promise<string> | null = null;
      if (shouldEagerlyReadBody && !reqBodyText && input instanceof Request) {
        try {
          reqBodyPromise = input
            .clone()
            .text()
            .then((txt) => stripLargeBase64Payloads(txt))
            .catch(() => '');
        } catch {}
      }

      if (driveSave && reqBodyText) {
        bridge.send({ type: 'net:drive-save', payload: { url, reqBodyText } });
      }

      const isGen = kind === 'generate';
      const preDomTokens = isGen || isQuotaHost ? readTokenCountFromDom() : null;
      const preModel = isGen || isQuotaHost ? capturePreModel(url, reqBodyText) : null;
      const chatId = kind || isQuotaHost ? getCurrentChatId() : '';
      const chatTitle = isGen || isQuotaHost ? getCurrentChatTitle() : '';

      const promise = origFetch.call(this, input, init);

      if (kind || isQuotaHost) {
        void (async () => {
          try {
            const res = await promise;
            const status = res.status;
            if (!kind && status !== 429) return;
            const cloned = res.clone();
            handledResponses.add(res);
            const [resText, asyncReqBody] = await Promise.all([
              readResponseStreamSafe(cloned, () => emitNetAborted(url, 'fetch', chatId)),
              reqBodyPromise ?? Promise.resolve(reqBodyText),
            ]);
            emitRpcComplete({
              url,
              reqBodyText: asyncReqBody || reqBodyText,
              status,
              resText,
              preDomTokens,
              preModel,
              chatId,
              chatTitle,
              transport: 'fetch',
              forceKind: kind ?? 'generate',
            });
          } catch (err) {
            if (isGen && (isAbortError(err) || init?.signal?.aborted)) {
              emitNetAborted(url, 'fetch', chatId);
            } else if (isGen) {
              reportHookError('fetch', url, err);
            }
          }
        })();
      }

      return promise;
    };
  }

  // Layer 2: Response.prototype + ReadableStream.prototype.getReader
  try {
    const RespProto = window.Response?.prototype;
    const StreamProto = window.ReadableStream?.prototype;

    if (RespProto) {
      const bodyDesc = Object.getOwnPropertyDescriptor(RespProto, 'body');
      if (bodyDesc && typeof bodyDesc.get === 'function' && bodyDesc.configurable) {
        const origBodyGet = bodyDesc.get;
        Object.defineProperty(RespProto, 'body', {
          configurable: true,
          enumerable: bodyDesc.enumerable,
          get(this: Response) {
            const stream = origBodyGet.call(this) as ReadableStream | null;
            try {
              if (
                flags.usageMeterNet &&
                stream &&
                isRelevantGoogleApiUrl(this.url) &&
                !handledResponses.has(this) &&
                classifyRpcKind(this.url)
              ) {
                streamMetaMap.set(stream, {
                  res: this,
                  url: this.url,
                  status: this.status,
                  preDomTokens: isGenerateUrl(this.url) ? readTokenCountFromDom() : null,
                  preModel: isGenerateUrl(this.url) ? capturePreModel(this.url, '') : null,
                  chatId: getCurrentChatId(),
                  chatTitle: isGenerateUrl(this.url) ? getCurrentChatTitle() : '',
                });
              }
            } catch {}
            return stream;
          },
        });
      }

      for (const methodName of ['text', 'json', 'arrayBuffer'] as const) {
        const origMethod = RespProto[methodName] as (this: Response) => Promise<unknown>;
        if (typeof origMethod !== 'function') continue;

        RespProto[methodName] = function (this: Response) {
          if (!flags.usageMeterNet) {
            return origMethod.call(this) as never;
          }
          const url = this?.url ? String(this.url) : '';
          const shouldTap =
            isRelevantGoogleApiUrl(url) &&
            !handledResponses.has(this) &&
            Boolean(classifyRpcKind(url));
          const status = shouldTap ? this.status : 0;
          const preDomTokens = shouldTap && isGenerateUrl(url) ? readTokenCountFromDom() : null;
          const preModel = shouldTap && isGenerateUrl(url) ? capturePreModel(url, '') : null;
          const chatId = shouldTap ? getCurrentChatId() : '';
          const chatTitle = shouldTap && isGenerateUrl(url) ? getCurrentChatTitle() : '';

          if (shouldTap) {
            handledResponses.add(this);
            hookStats.responseMethods++;
          }

          const p = origMethod.call(this);
          if (shouldTap) {
            void (async () => {
              try {
                const val = await p;
                let resText = '';
                if (methodName === 'text') resText = typeof val === 'string' ? val : '';
                else if (methodName === 'json') resText = JSON.stringify(val);
                else if (methodName === 'arrayBuffer' && val instanceof ArrayBuffer && sharedTextDecoder) {
                  resText = sharedTextDecoder.decode(new Uint8Array(val));
                }
                emitRpcComplete({
                  url,
                  status,
                  resText,
                  preDomTokens,
                  preModel,
                  chatId,
                  chatTitle,
                  transport: `resp.${methodName}`,
                });
              } catch (err) {
                reportHookError(`resp.${methodName}`, url, err);
              }
            })();
          }
          return p as never;
        };
      }
    }

    if (StreamProto && typeof StreamProto.pipeThrough === 'function') {
      const origPipeThrough = StreamProto.pipeThrough;
      StreamProto.pipeThrough = function <T>(
        this: ReadableStream,
        transform: ReadableWritablePair<T, unknown>,
        options?: StreamPipeOptions
      ): ReadableStream<T> {
        const outStream = origPipeThrough.call(this, transform, options) as ReadableStream<T>;
        try {
          const meta = streamMetaMap.get(this);
          if (meta && outStream && typeof outStream === 'object') {
            streamMetaMap.set(outStream, meta);
          }
        } catch {}
        return outStream;
      };
    }

    if (StreamProto && typeof StreamProto.getReader === 'function') {
      const origGetReader = StreamProto.getReader;
      StreamProto.getReader = function (this: ReadableStream, options?: { mode?: 'byob' }) {
        const reader = origGetReader.call(this, options as never);
        const meta = streamMetaMap.get(this);
        if (
          flags.usageMeterNet &&
          meta &&
          !handledResponses.has(meta.res) &&
          reader &&
          typeof (reader as ReadableStreamDefaultReader).read === 'function'
        ) {
          handledResponses.add(meta.res);
          hookStats.responseStreams++;
          const defaultReader = reader as ReadableStreamDefaultReader<Uint8Array | string>;
          const decoder = new TextDecoder();
          let acc = '';
          let finalized = false;

          const finalize = () => {
            if (finalized) return;
            finalized = true;
            try {
              acc += decoder.decode();
            } catch {}
            if (acc || meta.status >= 400) {
              emitRpcComplete({
                url: meta.url,
                status: meta.status,
                resText: acc,
                preDomTokens: meta.preDomTokens,
                preModel: meta.preModel,
                chatId: meta.chatId,
                chatTitle: meta.chatTitle,
                transport: 'resp.stream',
              });
            }
          };

          const origRead = defaultReader.read.bind(defaultReader);
          defaultReader.read = async () => {
            try {
              const chunk = await origRead();
              try {
                if (chunk && chunk.value) {
                  acc +=
                    typeof chunk.value === 'string'
                      ? chunk.value
                      : decoder.decode(chunk.value, { stream: true });
                }
                if (chunk && chunk.done) finalize();
              } catch {}
              return chunk;
            } catch (err) {
              if (isAbortError(err)) emitNetAborted(meta.url, 'resp.stream', meta.chatId);
              try {
                if (acc || meta.status >= 400) finalize();
              } catch {}
              throw err;
            }
          };

          if (typeof defaultReader.cancel === 'function') {
            const origCancel = defaultReader.cancel.bind(defaultReader);
            defaultReader.cancel = (reason?: unknown) => {
              try {
                if (acc || meta.status >= 400) finalize();
              } catch {}
              return origCancel(reason);
            };
          }
        }
        return reader;
      } as typeof StreamProto.getReader;
    }
  } catch (err) {
    reportHookError('ResponseProtoInit', '', err);
  }

  // Layer 3: XMLHttpRequest
  interface TrackedXhr extends XMLHttpRequest {
    __asumUrl?: string;
    __asumMethod?: string;
    __asumLastText?: string;
    __asumDone?: boolean;
  }

  function extractXhrTextSync(xhr: XMLHttpRequest): string {
    try {
      const rt = xhr.responseType || '';
      if (rt === '' || rt === 'text') {
        return typeof xhr.responseText === 'string' ? xhr.responseText : '';
      }
      if (rt === 'arraybuffer' && xhr.response instanceof ArrayBuffer && sharedTextDecoder) {
        return sharedTextDecoder.decode(new Uint8Array(xhr.response));
      }
      if (rt === 'json' && xhr.response != null) {
        return JSON.stringify(xhr.response);
      }
    } catch {}
    return '';
  }

  const origXhrOpen = XMLHttpRequest.prototype.open;
  const origXhrSend = XMLHttpRequest.prototype.send;
  installedHooks.xhr = true;

  XMLHttpRequest.prototype.open = function (
    this: TrackedXhr,
    method: string,
    url: string | URL,
    async?: boolean,
    username?: string | null,
    password?: string | null
  ): void {
    this.__asumUrl = extractUrlString(url);
    this.__asumMethod = typeof method === 'string' ? method.toUpperCase() : 'GET';
    this.__asumLastText = '';
    this.__asumDone = false;
    origXhrOpen.call(this, method, url, async ?? true, username ?? null, password ?? null);
  };

  XMLHttpRequest.prototype.send = function (
    this: TrackedXhr,
    body?: Document | XMLHttpRequestBodyInit | null
  ): void {
    const url = this.__asumUrl || '';

    // Fast-path short-circuit: non-AI-Studio / static / media / telemetry XHRs skip body decode & hooks
    if (!isRelevantGoogleApiUrl(url)) {
      if (flags.usageMeterNet) hookStats.xhrCalls++;
      origXhrSend.call(this, body);
      return;
    }

    if (isStaleLockActiveForCurrentPath() && staleLockedChatId) {
      const blockedEndpoint = getStaleBlockedEndpoint(url);
      if (blockedEndpoint) {
        this.__asumDone = true;
        notifyStaleNetBlocked(staleLockedChatId, blockedEndpoint);
        queueMicrotask(() => {
          try {
            this.dispatchEvent(createNetEvent('error'));
          } catch {}
          try {
            this.dispatchEvent(createNetEvent('loadend'));
          } catch {}
        });
        return;
      }
    }

    if (!flags.usageMeterNet) {
      origXhrSend.call(this, body);
      return;
    }

    hookStats.xhrCalls++;

    const driveSave = isDriveSaveUrl(url);
    const kind = driveSave ? null : classifyRpcKind(url);
    const isQuotaHost = !driveSave && !kind && isQuotaCapableApiUrl(url);

    // Short-circuit unrelated googleapis.com endpoints BEFORE decoding request body
    if (!driveSave && !kind && !isQuotaHost) {
      origXhrSend.call(this, body);
      return;
    }

    const mayHaveBody = hasRequestBodyMethod(this.__asumMethod);
    const reqBodyText =
      (driveSave || Boolean(kind)) && mayHaveBody
        ? stripLargeBase64Payloads(decodeBodySync(body))
        : '';

    if (driveSave && reqBodyText) {
      bridge.send({ type: 'net:drive-save', payload: { url, reqBodyText } });
    }

    const isGen = kind === 'generate';

    if (kind || isQuotaHost) {
      const preDomTokens = isGen || isQuotaHost ? readTokenCountFromDom() : null;
      const preModel = isGen || isQuotaHost ? capturePreModel(url, reqBodyText) : null;
      const chatId = getCurrentChatId();
      const chatTitle = isGen || isQuotaHost ? getCurrentChatTitle() : '';

      const snapshotChunk = () => {
        const chunkText = extractXhrTextSync(this);
        if (chunkText && chunkText.length >= (this.__asumLastText || '').length) {
          this.__asumLastText = chunkText;
        }
      };

      const finishXhr = () => {
        if (this.__asumDone) return;
        this.__asumDone = true;
        try {
          const status = this.status;
          if (!kind && status !== 429) return;
          const rt = this.responseType || '';
          if (rt === 'blob' && this.response && typeof (this.response as Blob).text === 'function') {
            void (async () => {
              try {
                const text = await (this.response as Blob).text();
                emitRpcComplete({
                  url,
                  reqBodyText,
                  status,
                  resText: text || this.__asumLastText || '',
                  preDomTokens,
                  preModel,
                  chatId,
                  chatTitle,
                  transport: 'xhr.blob',
                  forceKind: kind ?? 'generate',
                });
              } catch (err) {
                reportHookError('xhr.blob', url, err);
              }
            })();
            return;
          }
          const text = extractXhrTextSync(this) || this.__asumLastText || '';
          emitRpcComplete({
            url,
            reqBodyText,
            status,
            resText: text,
            preDomTokens,
            preModel,
            chatId,
            chatTitle,
            transport: rt ? `xhr.${rt}` : 'xhr',
            forceKind: kind ?? 'generate',
          });
        } catch (err) {
          reportHookError('xhr', url, err);
        }
      };

      if (isGen) {
        this.addEventListener('abort', () => emitNetAborted(url, 'xhr', chatId));
      }
      if (kind) {
        this.addEventListener('progress', snapshotChunk);
        this.addEventListener('readystatechange', () => {
          if (this.readyState >= 3) snapshotChunk();
        });
      }
      this.addEventListener('loadend', finishXhr);
    }

    origXhrSend.call(this, body);
  };
})();
