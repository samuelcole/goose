import { AGENT_API_VERSION, OFFERED_SCOPES } from './agentScopes';
import { WEB_PANE_BRIDGE_GLOBAL } from './modelContextShim';

// Gives a page in the web pane Harbor's window.agent: capabilities(),
// requestPermissions(), permissions.list() and mcp.register()/unregister(),
// and the Prompt API's LanguageModel in place of Chromium's, answered by the
// user's own model. Runs in the page's main world before its own scripts, like
// the WebMCP shim, and holds nothing a page could use to widen its own access:
// every answer comes from the user and the app, through the preload's bridge
// and main, which checks the page's origin itself. A LanguageModel session's
// history is kept by the app (acp/pagePrompts.ts); the copy here only feeds
// contextUsage. Kept as plain JavaScript source so no bundler helper can leak
// into the page.
//
// Not offered yet, so reported false: agent.run(), chat, and tool calling.
export function agentShimSource(): string {
  return `(function (bridge, version, scopes) {
  if (!bridge || typeof bridge.agent !== 'function' || window.agent) return;

  function features() {
    return {
      textGeneration: true,
      toolCalling: false,
      toolAccess: true,
      browserInteraction: false,
      browserControl: false
    };
  }
  function capabilities() {
    return {
      apiVersion: version,
      features: features(),
      surfaces: {
        languageModel: true,
        run: false,
        browser: { activeTab: false, tabs: false, navigate: false, fetch: false },
        mcp: true,
        chat: false,
        sessions: false,
        modelContext: true
      },
      scopes: scopes.slice()
    };
  }

  function agentError(code, message) {
    var error = new Error(message);
    error.code = code;
    return error;
  }
  function relay(kind, payload) {
    return Promise.resolve(bridge.agent(kind, payload)).then(function (reply) {
      if (reply && reply.error) {
        throw agentError(String(reply.error.code), String(reply.error.message));
      }
      return reply ? reply.ok : undefined;
    });
  }
  function isStringArray(value) {
    return Array.isArray(value) && value.every(function (item) { return typeof item === 'string'; });
  }

  function requestPermissions(options) {
    if (typeof options !== 'object' || options === null || !isStringArray(options.scopes)) {
      return Promise.reject(new TypeError('requestPermissions requires { scopes: string[] }'));
    }
    if (options.reason !== undefined && typeof options.reason !== 'string') {
      return Promise.reject(new TypeError('requestPermissions: reason must be a string'));
    }
    if (options.tools !== undefined && !isStringArray(options.tools)) {
      return Promise.reject(new TypeError('requestPermissions: tools must be a string[]'));
    }
    var payload = { scopes: options.scopes.slice() };
    if (options.reason !== undefined) payload.reason = options.reason;
    if (options.tools !== undefined) payload.tools = options.tools.slice();
    return relay('request', payload);
  }

  function register(options) {
    if (typeof options !== 'object' || options === null || typeof options.url !== 'string') {
      return Promise.reject(new TypeError('mcp.register requires { url: string }'));
    }
    if (options.name !== undefined && typeof options.name !== 'string') {
      return Promise.reject(new TypeError('mcp.register: name must be a string'));
    }
    if (options.tools !== undefined && !isStringArray(options.tools)) {
      return Promise.reject(new TypeError('mcp.register: tools must be a string[]'));
    }
    if (options.transport !== undefined && typeof options.transport !== 'string') {
      return Promise.reject(new TypeError('mcp.register: transport must be a string'));
    }
    var payload = { url: options.url };
    if (options.name !== undefined) payload.name = options.name;
    if (options.tools !== undefined) payload.tools = options.tools.slice();
    if (options.transport !== undefined) payload.transport = options.transport;
    return relay('mcp.register', payload);
  }
  function unregister(serverId) {
    if (typeof serverId !== 'string') {
      return Promise.reject(new TypeError('mcp.unregister requires a server id'));
    }
    return relay('mcp.unregister', { serverId: serverId });
  }

  var agent = {
    capabilities: capabilities,
    requestPermissions: requestPermissions,
    permissions: { list: function () { return relay('list', {}); } },
    mcp: { register: register, unregister: unregister }
  };
  Object.defineProperty(window, 'agent', { value: agent, configurable: true });

  var DOM_ERRORS = {
    ERR_PERMISSION_DENIED: 'NotAllowedError',
    ERR_SESSION_NOT_FOUND: 'InvalidStateError',
    ERR_NOT_SUPPORTED: 'NotSupportedError',
    ERR_QUOTA_EXCEEDED: 'QuotaExceededError'
  };
  function toDomError(error, signal) {
    if (signal && signal.aborted) return signal.reason;
    if (error instanceof DOMException || error instanceof TypeError) return error;
    var message = error && error.message ? String(error.message) : 'The request failed';
    return new DOMException(message, DOM_ERRORS[error && error.code] || 'OperationError');
  }
  function notSupported(message) {
    return new DOMException(message, 'NotSupportedError');
  }

  function textOf(content) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content) && content.length > 0) {
      return content.map(function (part) {
        if (!part || part.type !== 'text' || typeof part.value !== 'string') {
          throw notSupported('Only text content is supported');
        }
        return part.value;
      }).join('');
    }
    throw new TypeError("A message's content must be a string or a list of {type, value} parts");
  }
  function toMessage(raw) {
    if (!raw || typeof raw !== 'object') {
      throw new TypeError('Each message must be an object with { role, content }');
    }
    if (raw.role !== 'system' && raw.role !== 'user' && raw.role !== 'assistant') {
      throw new TypeError("A message's role must be system, user or assistant");
    }
    if (raw.prefix === true) throw notSupported('A prefix message is not supported');
    return { role: raw.role, content: textOf(raw.content) };
  }
  function toInput(input) {
    var messages;
    if (typeof input === 'string') messages = [{ role: 'user', content: input }];
    else if (Array.isArray(input)) messages = input.map(toMessage);
    else throw new TypeError('input must be a string or a list of messages');
    messages.forEach(function (m) {
      if (m.role === 'system') {
        throw new TypeError('A system message may only be the first of initialPrompts');
      }
    });
    return messages;
  }
  function unsupportedOptions(options) {
    var keys = ['expectedInputs', 'expectedOutputs'];
    for (var k = 0; k < keys.length; k++) {
      var list = options[keys[k]];
      if (list === undefined) continue;
      if (!Array.isArray(list)) return 'Only text input and output are supported';
      for (var i = 0; i < list.length; i++) {
        if (!list[i] || list[i].type !== 'text') return 'Only text input and output are supported';
      }
    }
    if (Array.isArray(options.tools) && options.tools.length > 0) return 'Tools are not supported';
    return null;
  }
  function usageOf(messages) {
    return Math.ceil(messages.reduce(function (n, m) { return n + m.content.length; }, 0) / 4);
  }
  function guarded(signal, run) {
    if (signal && signal.aborted) return Promise.reject(signal.reason);
    return new Promise(function (resolve, reject) {
      var onAbort = function () { reject(signal.reason); };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      run().then(resolve, function (error) { reject(toDomError(error, signal)); }).finally(function () {
        if (signal) signal.removeEventListener('abort', onAbort);
      });
    });
  }

  var INTERNAL = {};
  class LanguageModel extends EventTarget {
    #id;
    #window;
    #history;
    #ended = null;
    constructor(token, id, window, history) {
      if (token !== INTERNAL) throw new TypeError('Use LanguageModel.create()');
      super();
      this.#id = id;
      this.#window = window;
      this.#history = history;
    }
    static availability(options) {
      options = options || {};
      if (unsupportedOptions(options)) return Promise.resolve('unavailable');
      return relay('lm.availability', {}).catch(function () { return 'unavailable'; });
    }
    static create(options) {
      options = options || {};
      var signal = options.signal;
      return guarded(signal, function () {
        var unsupported = unsupportedOptions(options);
        if (unsupported) return Promise.reject(notSupported(unsupported));
        var list = options.initialPrompts === undefined ? [] : options.initialPrompts;
        if (!Array.isArray(list)) throw new TypeError('initialPrompts must be a list of messages');
        var initialPrompts = list.map(toMessage);
        initialPrompts.forEach(function (m, i) {
          if (m.role === 'system' && i !== 0) {
            throw new TypeError('A system message may only be the first of initialPrompts');
          }
        });
        return relay('lm.create', { initialPrompts: initialPrompts }).then(function (made) {
          var session = new LanguageModel(INTERNAL, made.sessionId, made.contextWindow, initialPrompts);
          if (signal) signal.addEventListener('abort', function () { session.destroy(); }, { once: true });
          return session;
        });
      });
    }
    get contextWindow() { return this.#window; }
    get contextUsage() { return usageOf(this.#history); }
    get inputQuota() { return this.#window; }
    get inputUsage() { return this.contextUsage; }
    #check(options) {
      if (this.#ended) return Promise.reject(this.#ended);
      if (options && options.responseConstraint !== undefined) {
        return Promise.reject(notSupported('responseConstraint is not supported'));
      }
      return null;
    }
    prompt(input, options) {
      options = options || {};
      var self = this;
      var refused = this.#check(options);
      if (refused) return refused;
      return guarded(options.signal, function () {
        var messages = toInput(input);
        return relay('lm.prompt', { sessionId: self.#id, messages: messages }).then(function (reply) {
          self.#history = self.#history.concat(messages, [{ role: 'assistant', content: reply.text }]);
          return reply.text;
        });
      });
    }
    promptStreaming(input, options) {
      var answer = this.prompt(input, options);
      return new ReadableStream({
        start: function (controller) {
          return answer.then(function (text) {
            controller.enqueue(text);
            controller.close();
          }, function (error) { controller.error(error); });
        }
      });
    }
    append(input, options) {
      options = options || {};
      var self = this;
      var refused = this.#check();
      if (refused) return refused;
      return guarded(options.signal, function () {
        var messages = toInput(input);
        return relay('lm.append', { sessionId: self.#id, messages: messages }).then(function () {
          self.#history = self.#history.concat(messages);
        });
      });
    }
    measureContextUsage(input) {
      var refused = this.#check();
      if (refused) return refused;
      try {
        return Promise.resolve(usageOf(toInput(input)));
      } catch (error) {
        return Promise.reject(error);
      }
    }
    measureInputUsage(input) { return this.measureContextUsage(input); }
    clone(options) {
      options = options || {};
      var self = this;
      var refused = this.#check();
      if (refused) return refused;
      return guarded(options.signal, function () {
        return relay('lm.clone', { sessionId: self.#id }).then(function (made) {
          return new LanguageModel(INTERNAL, made.sessionId, made.contextWindow, self.#history.slice());
        });
      });
    }
    destroy() {
      if (this.#ended) return;
      this.#ended = new DOMException('This LanguageModel session was destroyed', 'AbortError');
      relay('lm.destroy', { sessionId: this.#id }).catch(function () {});
    }
  }
  Object.defineProperty(window, 'LanguageModel', {
    value: LanguageModel,
    configurable: true,
    writable: true
  });

  function ready() {
    window.dispatchEvent(new CustomEvent('agent-ready', {
      detail: { version: version, features: features() }
    }));
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { setTimeout(ready, 0); }, { once: true });
  } else {
    setTimeout(ready, 0);
  }
})(window.${WEB_PANE_BRIDGE_GLOBAL}, ${JSON.stringify(AGENT_API_VERSION)}, ${JSON.stringify(OFFERED_SCOPES)});`;
}
