/* global HTMLLinkElement */
import { contextBridge, ipcRenderer, webFrame } from 'electron';
import { WEB_PANE_BRIDGE_GLOBAL, webPaneShimSource } from './modelContextShim';
import { agentShimSource } from './webPaneAgentShim';
import {
  clampLabel,
  clickLabel,
  clickTarget,
  collectFormFields,
  elementRole,
  fieldFromElement,
  toObservedField,
} from './webPaneObserve';

// Runs at the start of every document loaded in a web pane. Only top-level
// documents count: frames inside the page get no bridge.
type CallHandler = (id: string, name: string, args: Record<string, unknown>) => Promise<unknown>;
type CancelHandler = (id: string, reason?: string) => void;

if (process.isMainFrame) {
  const documentId = window.crypto.randomUUID();
  let callHandler: CallHandler | null = null;
  let cancelHandler: CancelHandler | null = null;

  ipcRenderer.send('web-pane-page:document', documentId, window.location.host);

  ipcRenderer.on(
    'web-pane-page:call',
    async (
      _event,
      { callId, name, args }: { callId: string; name: string; args: Record<string, unknown> }
    ) => {
      const result = callHandler
        ? await callHandler(callId, name, args).catch((error: unknown) => ({
            text: String(error),
            isError: true,
          }))
        : { text: 'This page has no tools.', isError: true };
      ipcRenderer.send('web-pane-page:call-result', callId, result);
    }
  );
  ipcRenderer.on('web-pane-page:cancel', (_event, { callId }: { callId: string }) => {
    cancelHandler?.(callId, 'The agent cancelled the call.');
  });

  contextBridge.exposeInMainWorld(WEB_PANE_BRIDGE_GLOBAL, {
    sync: (tools: unknown) => ipcRenderer.send('web-pane-page:sync', documentId, tools),
    onCall: (handler: CallHandler) => {
      callHandler = handler;
    },
    onCancel: (handler: CancelHandler) => {
      cancelHandler = handler;
    },
    // window.agent's requests. Main checks the document, the page's origin and
    // the payload itself: the page's world can call this directly.
    agent: (kind: unknown, payload: unknown) =>
      ipcRenderer.invoke('web-pane-page:agent', documentId, kind, payload),
  });

  // Page scripts haven't run yet, so registerTool and window.agent exist
  // before they look for them.
  void webFrame.executeJavaScript(webPaneShimSource());
  void webFrame.executeJavaScript(agentShimSource());

  // A page can name its site's MCP server with <link rel="mcp-server">, which
  // the agent can use alongside the page's own tools. rel="mcp" is accepted too,
  // matching Harbor, since no name is registered yet.
  window.addEventListener('DOMContentLoaded', () => {
    const link = document.querySelector<HTMLLinkElement>(
      'link[rel~="mcp-server"][href], link[rel~="mcp"][href]'
    );
    if (!link) return;
    ipcRenderer.send('web-pane-page:mcp-server', documentId, {
      url: link.href,
      title: link.title,
      transport: link.dataset.transport ?? '',
    });
  });

  // Most pages never register a tool, so they never sync. Saying they loaded
  // lets the agent's open stop waiting for tools that won't come. The task
  // queues it behind a tool list the page's load handlers just registered.
  window.addEventListener('load', (event) => {
    if (!event.isTrusted) return;
    setTimeout(() => ipcRenderer.send('web-pane-page:loaded', documentId), 0);
  });

  // What the user or agent does on the page, reported to main for the chat's
  // "what happened" narration. Labels are resolved and secret values are
  // redacted here, in the preload, before anything goes over ipc: a secret
  // value never reaches main, let alone the renderer or the model.
  // Only trusted events count: a page's own scripts can dispatch synthetic
  // clicks and submits, which would otherwise be remembered as the user's.
  window.addEventListener(
    'submit',
    (event) => {
      if (!event.isTrusted) return;
      const form = event.target;
      if (!(form instanceof Element) || form.tagName !== 'FORM') return;
      const fields = collectFormFields(form);
      const submitter = (event as { submitter?: Element | null }).submitter;
      const label = clampLabel(
        form.getAttribute('name') || (submitter ? clickLabel(submitter) : '')
      );
      const submitterRole = submitter ? elementRole(submitter) : undefined;
      const submitterLabel = submitter ? clampLabel(clickLabel(submitter)) : '';
      ipcRenderer.send('web-pane-page:observed', documentId, {
        kind: 'submit',
        label: label || undefined,
        fields,
        ...(submitterRole && submitterLabel
          ? { submitter: { label: submitterLabel, role: submitterRole } }
          : {}),
      });
    },
    true
  );

  window.addEventListener(
    'change',
    (event) => {
      if (!event.isTrusted) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const info = fieldFromElement(target);
      if (!info) return;
      const field = toObservedField(info);
      ipcRenderer.send('web-pane-page:observed', documentId, {
        kind: 'choose',
        label: field.label || undefined,
        fields: [field],
      });
    },
    true
  );

  window.addEventListener(
    'click',
    (event) => {
      if (!event.isTrusted) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const el = clickTarget(target);
      if (!el) return;
      const label = clampLabel(clickLabel(el));
      ipcRenderer.send('web-pane-page:observed', documentId, {
        kind: 'click',
        label: label || undefined,
        role: elementRole(el),
      });
    },
    true
  );
}
