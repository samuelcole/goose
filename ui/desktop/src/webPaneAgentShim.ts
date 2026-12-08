import { AGENT_API_VERSION, AGENT_SCOPES } from './agentScopes';
import { WEB_PANE_BRIDGE_GLOBAL } from './modelContextShim';

// Gives a page in the web pane Harbor's window.agent: capabilities(),
// requestPermissions() and permissions.list(). Runs in the page's main world
// before its own scripts, like the WebMCP shim, and holds nothing a page could
// use to widen its own access: every answer comes from the user, through the
// preload's bridge and main, which checks the page's origin itself. Kept as
// plain JavaScript source so no bundler helper can leak into the page.
//
// Only the permission surface is live. Nothing uses the grant yet, so every
// feature and surface but WebMCP reports false.
export function agentShimSource(): string {
  return `(function (bridge, version, scopes) {
  if (!bridge || typeof bridge.agent !== 'function' || window.agent) return;

  function features() {
    return {
      textGeneration: false,
      toolCalling: false,
      toolAccess: false,
      browserInteraction: false,
      browserControl: false
    };
  }
  function capabilities() {
    return {
      apiVersion: version,
      features: features(),
      surfaces: {
        languageModel: false,
        run: false,
        browser: { activeTab: false, tabs: false, navigate: false, fetch: false },
        mcp: false,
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

  var agent = {
    capabilities: capabilities,
    requestPermissions: requestPermissions,
    permissions: { list: function () { return relay('list', {}); } }
  };
  Object.defineProperty(window, 'agent', { value: agent, configurable: true });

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
})(window.${WEB_PANE_BRIDGE_GLOBAL}, ${JSON.stringify(AGENT_API_VERSION)}, ${JSON.stringify(AGENT_SCOPES)});`;
}
