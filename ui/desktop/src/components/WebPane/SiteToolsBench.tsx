// Your tools for sites, on the pane's toolbar (distro/web-panes.md, "Running
// your tools yourself"): the tools the site on screen offers of its own, and
// the tools your agent made, kept where you left them, for you to run
// yourself with no chat and no model. What a tool says about itself and what
// it returns are shown as plain text, never as markup: the site or the agent
// wrote one, and the site sent the other.
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Wrench } from 'lucide-react';
import {
  learnedMapsOn,
  loadSiteTool,
  mapOrigins,
  mapsVersion,
  siteToolsFor,
  subscribeToMaps,
} from '../../acp/agentMaps';
import type { PageToolDescriptor } from '../../acp/pageTool';
import {
  pageToolRevision,
  siteOwnTools,
  subscribeToPageTools,
  type SitePageTools,
} from '../../acp/pagesRegistry';
import type { SiteTool, SiteToolEntry } from '../../acp/siteTools';
import { toolRevision, type UserRunOutcome } from '../../acp/siteToolsPane';
import { runPageToolByUser, runSiteToolByUser } from '../../acp/webPane';
import { defineMessages, useIntl } from '../../i18n';
import { Button } from '../ui/button';
import JsonSchemaForm, { type JsonSchema } from '../ui/JsonSchemaForm';

const i18n = defineMessages({
  open: { id: 'siteToolsBench.open', defaultMessage: 'Your tools' },
  heading: { id: 'siteToolsBench.heading', defaultMessage: 'Your tools for sites' },
  madeByAgent: {
    id: 'siteToolsBench.madeByAgent',
    defaultMessage: 'Made by your agent. In its words:',
  },
  fromSite: { id: 'siteToolsBench.fromSite', defaultMessage: 'From {site}' },
  fromSiteWords: {
    id: 'siteToolsBench.fromSiteWords',
    defaultMessage: 'From {site}. In its words:',
  },
  failing: { id: 'siteToolsBench.failing', defaultMessage: 'Failed lately' },
  mayChange: {
    id: 'siteToolsBench.mayChange',
    defaultMessage: 'May pay, post, send or delete on {site}',
  },
  run: { id: 'siteToolsBench.run', defaultMessage: 'Run' },
  back: { id: 'siteToolsBench.back', defaultMessage: 'All tools' },
  running: { id: 'siteToolsBench.running', defaultMessage: 'Running on {site}…' },
  confirm: {
    id: 'siteToolsBench.confirm',
    defaultMessage: 'This tool may change things on {site}. Run it?',
  },
  confirmYes: { id: 'siteToolsBench.confirmYes', defaultMessage: 'Run it' },
  cancel: { id: 'siteToolsBench.cancel', defaultMessage: 'Cancel' },
  unsupported: {
    id: 'siteToolsBench.unsupported',
    defaultMessage: "This tool takes inputs that can't be shown as a form yet.",
  },
  missing: {
    id: 'siteToolsBench.missing',
    defaultMessage: "This tool isn't kept any more.",
  },
  shown: { id: 'siteToolsBench.shown', defaultMessage: 'Opened the page with the answer.' },
  returned: { id: 'siteToolsBench.returned', defaultMessage: 'What {site} returned' },
  cut: { id: 'siteToolsBench.cut', defaultMessage: '(cut short here)' },
  failed: { id: 'siteToolsBench.failed', defaultMessage: "It didn't work: {error}" },
  refusedLimit: {
    id: 'siteToolsBench.refusedLimit',
    defaultMessage:
      'Not run: on {site} you let your agent only guide you or point at things, and this tool acts on the site. Change that with the level beside the address.',
  },
  refusedChanged: {
    id: 'siteToolsBench.refusedChanged',
    defaultMessage: 'Not run: the tool changed since you opened it. Look it over again.',
  },
  refusedGone: {
    id: 'siteToolsBench.refusedGone',
    defaultMessage: "Not run: this tool isn't kept any more.",
  },
  refusedMemoryOff: {
    id: 'siteToolsBench.refusedMemoryOff',
    defaultMessage: "Not run: your tools are kept only while Skink's memory is on.",
  },
  refusedNotShown: {
    id: 'siteToolsBench.refusedNotShown',
    defaultMessage: "Not run: {site} didn't open.",
  },
});

const MAX_SHOWN_CHARS = 20_000;
const FORM_TYPES = new Set(['string', 'number', 'integer', 'boolean']);

function siteHost(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

/** A schema the generated form shows whole: flat fields of plain types. */
export function formSchema(schema: Record<string, unknown>): JsonSchema | undefined {
  const properties = schema.properties ?? {};
  if (typeof properties !== 'object' || properties === null || Array.isArray(properties)) {
    return undefined;
  }
  for (const value of Object.values(properties)) {
    if (typeof value !== 'object' || value === null) return undefined;
    const prop = value as { type?: unknown; enum?: unknown };
    const isEnum = Array.isArray(prop.enum) && prop.enum.every((v) => typeof v === 'string');
    if (!isEnum && !(typeof prop.type === 'string' && FORM_TYPES.has(prop.type))) {
      return undefined;
    }
  }
  return schema as JsonSchema;
}

function useYourTools(): Array<{ origin: string; tools: SiteToolEntry[] }> {
  useSyncExternalStore(subscribeToMaps, mapsVersion);
  return mapOrigins()
    .map((origin) => ({ origin, tools: siteToolsFor(origin) }))
    .filter((site) => site.tools.length > 0);
}

function usePageTools(sessionId: string): readonly SitePageTools[] {
  return useSyncExternalStore(subscribeToPageTools, () => siteOwnTools(sessionId));
}

export function SiteToolsButton({
  sessionId,
  open,
  onToggle,
}: {
  sessionId: string;
  open: boolean;
  onToggle: () => void;
}) {
  const intl = useIntl();
  const sites = useYourTools();
  const pages = usePageTools(sessionId);
  // The store loads on a chat's first prompt or page; a pane opened in a
  // fresh chat would otherwise show no tools until then.
  useEffect(() => {
    void learnedMapsOn(sessionId);
  }, [sessionId]);
  if (sites.length === 0 && !pages.some((page) => page.tools.length > 0)) return null;
  return (
    <button
      className={`no-drag rounded-md p-1.5 hover:bg-black/10 hover:text-text-primary dark:hover:bg-white/10 ${
        open ? 'bg-black/10 text-text-primary dark:bg-white/10' : 'text-text-secondary'
      }`}
      onClick={onToggle}
      title={intl.formatMessage(i18n.open)}
      aria-label={intl.formatMessage(i18n.open)}
      aria-expanded={open}
      data-testid="site-tools-open"
    >
      <Wrench size={16} />
    </button>
  );
}

function shownValue(value: unknown): string {
  const text = typeof value === 'string' ? value : (JSON.stringify(value, null, 2) ?? 'null');
  return text.length > MAX_SHOWN_CHARS ? text.slice(0, MAX_SHOWN_CHARS) : text;
}

function Outcome({ outcome, origin }: { outcome: UserRunOutcome; origin: string }) {
  const intl = useIntl();
  const site = siteHost(origin);
  if (outcome.kind === 'refused') {
    const message = {
      limit: i18n.refusedLimit,
      confirm: i18n.confirm,
      changed: i18n.refusedChanged,
      gone: i18n.refusedGone,
      memory_off: i18n.refusedMemoryOff,
      not_shown: i18n.refusedNotShown,
    }[outcome.reason];
    return (
      <p className="text-sm text-text-primary" data-testid="site-tools-refused">
        {intl.formatMessage(message, { site })}
      </p>
    );
  }
  if (outcome.kind === 'failed') {
    return (
      <p className="text-sm text-red-500" data-testid="site-tools-failed">
        {intl.formatMessage(i18n.failed, { error: outcome.error.slice(0, 500) })}
      </p>
    );
  }
  const text = shownValue(outcome.value);
  const long = (typeof outcome.value === 'string' ? outcome.value : JSON.stringify(outcome.value))
    ?.length;
  const body = (
    <pre
      className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md bg-background-secondary p-2 text-xs text-text-primary"
      data-testid="site-tools-result"
    >
      {text}
      {long !== undefined && long > MAX_SHOWN_CHARS && `\n${intl.formatMessage(i18n.cut)}`}
    </pre>
  );
  if (!outcome.shown) return body;
  return (
    <div className="space-y-1">
      <p className="text-sm text-text-primary" data-testid="site-tools-shown">
        {intl.formatMessage(i18n.shown)}
      </p>
      <details>
        <summary className="cursor-pointer text-xs text-text-secondary">
          {intl.formatMessage(i18n.returned, { site })}
        </summary>
        {body}
      </details>
    </div>
  );
}

type RunTool = (input: Record<string, unknown>, confirmed: boolean) => Promise<UserRunOutcome>;

function ToolRunnerView({
  origin,
  name,
  provenance,
  description,
  tool,
  onRun,
  onBack,
}: {
  origin: string;
  name: string;
  provenance: string;
  description: string;
  // null when the tool isn't kept any more.
  tool: { destructive: boolean; inputSchema: Record<string, unknown> } | null;
  onRun: RunTool;
  onBack: () => void;
}) {
  const intl = useIntl();
  const site = siteHost(origin);
  const [confirming, setConfirming] = useState<Record<string, unknown> | null>(null);
  const [running, setRunning] = useState(false);
  const [outcome, setOutcome] = useState<UserRunOutcome | null>(null);

  const run = async (input: Record<string, unknown>, confirmed: boolean) => {
    if (!tool) return;
    if (tool.destructive && !confirmed) {
      setConfirming(input);
      return;
    }
    setConfirming(null);
    setRunning(true);
    setOutcome(null);
    try {
      const result = await onRun(input, confirmed);
      if (result.kind === 'refused' && result.reason === 'confirm') setConfirming(input);
      else setOutcome(result);
    } finally {
      setRunning(false);
    }
  };

  const schema = tool ? formSchema(tool.inputSchema) : undefined;
  const hasFields = !!schema?.properties && Object.keys(schema.properties).length > 0;

  return (
    <div className="space-y-2" data-testid="site-tools-runner">
      <button className="text-xs text-text-secondary underline" onClick={onBack}>
        {intl.formatMessage(i18n.back)}
      </button>
      <div>
        <div className="font-medium text-text-primary">
          {name} <span className="font-normal text-text-secondary">· {site}</span>
        </div>
        <p className="text-xs text-text-secondary">{provenance}</p>
        <p className="text-sm text-text-primary">{description}</p>
        {tool?.destructive && (
          <p className="text-xs text-red-500">{intl.formatMessage(i18n.mayChange, { site })}</p>
        )}
      </div>
      {!tool && <p className="text-sm text-text-primary">{intl.formatMessage(i18n.missing)}</p>}
      {tool && !schema && (
        <p className="text-sm text-text-primary">{intl.formatMessage(i18n.unsupported)}</p>
      )}
      {tool && schema && !confirming && hasFields && (
        <JsonSchemaForm
          schema={schema}
          submitLabel={intl.formatMessage(i18n.run)}
          disabled={running}
          onSubmit={(input) => void run(input, false)}
        />
      )}
      {tool && schema && !confirming && !hasFields && (
        <Button size="sm" disabled={running} onClick={() => void run({}, false)}>
          {intl.formatMessage(i18n.run)}
        </Button>
      )}
      {confirming && (
        <div className="space-y-2" data-testid="site-tools-confirm">
          <p className="text-sm text-text-primary">{intl.formatMessage(i18n.confirm, { site })}</p>
          <div className="flex gap-2">
            <Button size="sm" onClick={() => void run(confirming, true)}>
              {intl.formatMessage(i18n.confirmYes)}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>
              {intl.formatMessage(i18n.cancel)}
            </Button>
          </div>
        </div>
      )}
      {running && (
        <p className="text-xs text-text-secondary">{intl.formatMessage(i18n.running, { site })}</p>
      )}
      {outcome && <Outcome outcome={outcome} origin={origin} />}
    </div>
  );
}

function YourToolRunner({
  sessionId,
  origin,
  entry,
  onBack,
}: {
  sessionId: string;
  origin: string;
  entry: SiteToolEntry;
  onBack: () => void;
}) {
  const intl = useIntl();
  const [tool, setTool] = useState<SiteTool | null | undefined>(undefined);

  useEffect(() => {
    let current = true;
    void loadSiteTool(origin, entry.name).then((loaded) => {
      if (current) setTool(loaded ?? null);
    });
    return () => {
      current = false;
    };
  }, [origin, entry.name]);

  if (tool === undefined) return null;
  return (
    <ToolRunnerView
      origin={origin}
      name={entry.name}
      provenance={intl.formatMessage(i18n.madeByAgent)}
      description={entry.description}
      tool={tool}
      onBack={onBack}
      onRun={(input, confirmed) =>
        runSiteToolByUser(sessionId, {
          origin,
          name: entry.name,
          input,
          revision: tool ? toolRevision(tool) : '',
          confirmed,
        })
      }
    />
  );
}

function PageToolRunner({
  sessionId,
  page,
  tool,
  onBack,
}: {
  sessionId: string;
  page: SitePageTools;
  tool: PageToolDescriptor;
  onBack: () => void;
}) {
  const intl = useIntl();
  // The tool as the user chose it: a page that rewrites it meanwhile gets a
  // refusal on Run, never a run of what the user didn't see.
  const [shown] = useState(tool);
  return (
    <ToolRunnerView
      origin={page.origin}
      name={shown.name}
      provenance={intl.formatMessage(i18n.fromSiteWords, { site: siteHost(page.origin) })}
      description={shown.description}
      tool={{
        destructive: shown.annotations?.destructiveHint === true,
        inputSchema: shown.inputSchema ?? {},
      }}
      onBack={onBack}
      onRun={(input, confirmed) =>
        runPageToolByUser(sessionId, {
          documentId: page.documentId,
          name: shown.name,
          input,
          revision: pageToolRevision(shown),
          confirmed,
        })
      }
    />
  );
}

function ToolButton({
  name,
  description,
  failing,
  onChoose,
}: {
  name: string;
  description: string;
  failing?: boolean;
  onChoose: () => void;
}) {
  const intl = useIntl();
  return (
    <button
      className="block w-full rounded-md px-2 py-1 text-left hover:bg-black/5 dark:hover:bg-white/5"
      onClick={onChoose}
      data-testid={`site-tool-${name}`}
    >
      <span className="text-sm font-medium text-text-primary">{name}</span>
      {failing ? (
        <span className="ml-2 text-xs text-red-500">{intl.formatMessage(i18n.failing)}</span>
      ) : null}
      <span className="block truncate text-xs text-text-secondary">{description}</span>
    </button>
  );
}

type Chosen =
  | { kind: 'yours'; origin: string; name: string }
  | { kind: 'page'; documentId: string; name: string };

/** The strip under the toolbar: the site's own tools, then yours, the site on screen first. */
export function SiteToolsStrip({
  sessionId,
  currentOrigin,
}: {
  sessionId: string;
  currentOrigin: string | undefined;
}) {
  const intl = useIntl();
  const sites = useYourTools();
  const pages = usePageTools(sessionId).filter((page) => page.tools.length > 0);
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const ordered = [...sites].sort(
    (a, b) => Number(b.origin === currentOrigin) - Number(a.origin === currentOrigin)
  );
  const back = () => setChosen(null);

  let runner = null;
  if (chosen?.kind === 'yours') {
    const entry = siteToolsFor(chosen.origin).find((tool) => tool.name === chosen.name);
    if (entry) {
      runner = (
        <YourToolRunner
          key={`${chosen.origin} ${chosen.name}`}
          sessionId={sessionId}
          origin={chosen.origin}
          entry={entry}
          onBack={back}
        />
      );
    }
  } else if (chosen?.kind === 'page') {
    const page = pages.find((p) => p.documentId === chosen.documentId);
    const tool = page?.tools.find((t) => t.name === chosen.name);
    if (page && tool) {
      runner = (
        <PageToolRunner
          key={`${page.documentId} ${tool.name}`}
          sessionId={sessionId}
          page={page}
          tool={tool}
          onBack={back}
        />
      );
    }
  }

  return (
    <div
      className="relative z-[60] max-h-[60%] shrink-0 overflow-auto border-b border-border-primary bg-background-primary px-3 py-2"
      data-testid="site-tools-strip"
    >
      {runner ?? (
        <div className="space-y-2">
          {pages.map((page) => (
            <div key={page.documentId} className="space-y-1" data-testid="site-own-tools">
              <p className="text-xs font-medium text-text-secondary">
                {intl.formatMessage(i18n.fromSite, { site: siteHost(page.origin) })}
              </p>
              {page.tools.map((tool) => (
                <ToolButton
                  key={tool.name}
                  name={tool.name}
                  description={tool.description}
                  onChoose={() =>
                    setChosen({ kind: 'page', documentId: page.documentId, name: tool.name })
                  }
                />
              ))}
            </div>
          ))}
          {ordered.length > 0 && (
            <p className="text-xs font-medium text-text-secondary">
              {intl.formatMessage(i18n.heading)}
            </p>
          )}
          {ordered.map((site) => (
            <div key={site.origin} className="space-y-1">
              <p className="text-xs text-text-secondary">{siteHost(site.origin)}</p>
              {site.tools.map((tool) => (
                <ToolButton
                  key={tool.name}
                  name={tool.name}
                  description={tool.description}
                  failing={!!tool.failures}
                  onChoose={() =>
                    setChosen({ kind: 'yours', origin: site.origin, name: tool.name })
                  }
                />
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
