// What the agent keeps about each site it has visited (distro/web-panes.md,
// "Agent maps"): what it learned, tools it wrote for itself, and sites' own
// guides. Lets the user see, edit, remove, export and import what's kept.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ChangeEvent } from 'react';
import { ChevronRight, Download, Edit2, Trash2, Upload } from 'lucide-react';
import type { IntlShape } from 'react-intl';
import {
  clearMap,
  describeAction,
  editMapEntry,
  exportMap,
  exportReview,
  importMap,
  mapFor,
  mapOrigins,
  loadMaps,
  mapsLoaded,
  mapsVersion,
  publisherGuideFor,
  publisherOrigins,
  publisherTextFor,
  removeMapEntry,
  removeSiteTool,
  siteToolsFor,
  subscribeToMaps,
  type AgentMap,
  type GuideTopic,
  type MapEntryRef,
  type MapSection,
  type MapStep,
  type MapWorkflow,
  type Provenance,
} from '../../../acp/agentMaps';
import type { SiteToolEntry } from '../../../acp/siteTools';
import { defineMessages, useIntl } from '../../../i18n';
import { cn } from '../../../utils';
import { Button } from '../../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../ui/card';
import { ConfirmationModal } from '../../ui/ConfirmationModal';
import { Input } from '../../ui/input';
import { siteHost } from '../../siteReceiptFormat';

const i18n = defineMessages({
  title: { id: 'settings.agentMaps.title', defaultMessage: 'Agent maps' },
  description: {
    id: 'settings.agentMaps.description',
    defaultMessage:
      "What the agent has learned about how each site works, tools it wrote for itself, and sites' own guides. Review, edit, remove, export or import what it keeps.",
  },
  empty: {
    id: 'settings.agentMaps.empty',
    defaultMessage: "The agent hasn't kept a map or read a site's guide yet.",
  },
  notLoaded: {
    id: 'settings.agentMaps.notLoaded',
    defaultMessage: "Site maps are kept only while Skink's memory is on.",
  },
  learned: { id: 'settings.agentMaps.learned', defaultMessage: 'Learned' },
  shared: { id: 'settings.agentMaps.shared', defaultMessage: 'Shared' },
  fromBrowsing: {
    id: 'settings.agentMaps.fromBrowsing',
    defaultMessage: 'from your browsing',
  },
  editedByYou: { id: 'settings.agentMaps.editedByYou', defaultMessage: 'edited by you' },
  signedIn: { id: 'settings.agentMaps.signedIn', defaultMessage: 'signed in' },
  sectionsHeading: { id: 'settings.agentMaps.sectionsHeading', defaultMessage: 'Sections' },
  workflowsHeading: { id: 'settings.agentMaps.workflowsHeading', defaultMessage: 'Workflows' },
  guideHeading: { id: 'settings.agentMaps.guideHeading', defaultMessage: 'Saved guide' },
  topicsHeading: { id: 'settings.agentMaps.topicsHeading', defaultMessage: 'Guide topics' },
  toolsHeading: {
    id: 'settings.agentMaps.toolsHeading',
    defaultMessage: "The agent's own tools for this site",
  },
  publisherGuideHeading: {
    id: 'settings.agentMaps.publisherGuideHeading',
    defaultMessage: "{site}'s own guide (read from the site, not stored here)",
  },
  editEntry: { id: 'settings.agentMaps.editEntry', defaultMessage: 'Edit {title}' },
  deleteEntry: { id: 'settings.agentMaps.deleteEntry', defaultMessage: 'Delete {title}' },
  save: { id: 'settings.agentMaps.save', defaultMessage: 'Save' },
  cancel: { id: 'settings.agentMaps.cancel', defaultMessage: 'Cancel' },
  titleField: { id: 'settings.agentMaps.titleField', defaultMessage: 'Title' },
  summaryField: { id: 'settings.agentMaps.summaryField', defaultMessage: 'Summary' },
  descriptionField: { id: 'settings.agentMaps.descriptionField', defaultMessage: 'Description' },
  textField: { id: 'settings.agentMaps.textField', defaultMessage: 'Text' },
  deleteAll: {
    id: 'settings.agentMaps.deleteAll',
    defaultMessage: 'Delete everything about {site}',
  },
  deleteAllTitle: {
    id: 'settings.agentMaps.deleteAllTitle',
    defaultMessage: 'Delete everything about {site}?',
  },
  deleteAllMessage: {
    id: 'settings.agentMaps.deleteAllMessage',
    defaultMessage:
      "This removes every section, workflow, guide and tool the agent has kept for {site}. This can't be undone.",
  },
  export: { id: 'settings.agentMaps.export', defaultMessage: 'Export' },
  import: { id: 'settings.agentMaps.import', defaultMessage: 'Import' },
  importFileLabel: {
    id: 'settings.agentMaps.importFileLabel',
    defaultMessage: 'Import a map for {site}',
  },
  exportReviewTitle: {
    id: 'settings.agentMaps.exportReviewTitle',
    defaultMessage: 'Choose what to export',
  },
  exportReviewSignedIn: {
    id: 'settings.agentMaps.exportReviewSignedIn',
    defaultMessage: 'Learned while you were signed in: may include your own words',
  },
  exportReviewNote: {
    id: 'settings.agentMaps.exportReviewNote',
    defaultMessage: "The agent's own tools for this site aren't exported.",
  },
  exportConfirm: { id: 'settings.agentMaps.exportConfirm', defaultMessage: 'Save file' },
  exportCancel: { id: 'settings.agentMaps.exportCancel', defaultMessage: 'Cancel' },
  importOriginLabel: {
    id: 'settings.agentMaps.importOriginLabel',
    defaultMessage: 'Site address',
  },
  importConfirm: { id: 'settings.agentMaps.importConfirm', defaultMessage: 'Import' },
  importCancel: { id: 'settings.agentMaps.importCancel', defaultMessage: 'Cancel' },
  importInvalidOrigin: {
    id: 'settings.agentMaps.importInvalidOrigin',
    defaultMessage: 'Enter the http:// or https:// address of the site this map is for.',
  },
  importSuccess: {
    id: 'settings.agentMaps.importSuccess',
    defaultMessage: 'Imported as a shared map for {site}.',
  },
  importFailure: {
    id: 'settings.agentMaps.importFailure',
    defaultMessage: "That file isn't a map Skink can import.",
  },
  toolInputs: { id: 'settings.agentMaps.toolInputs', defaultMessage: 'Inputs: {inputs}' },
});

function provenanceLine(
  intl: IntlShape,
  p: Provenance | undefined,
  extra: { browsed?: boolean } = {}
): string {
  if (!p) return '';
  const parts = [intl.formatMessage(p.source === 'community' ? i18n.shared : i18n.learned)];
  if (extra.browsed) parts.push(intl.formatMessage(i18n.fromBrowsing));
  if (p.edited) parts.push(intl.formatMessage(i18n.editedByYou));
  if (p.signedIn) parts.push(intl.formatMessage(i18n.signedIn));
  parts.push(intl.formatDate(p.at, { dateStyle: 'short', timeStyle: 'short' }));
  return parts.join(' · ');
}

function stepPlain(step: MapStep): string {
  const action = step['x-skink']?.action;
  if (action) return describeAction(action);
  if (step.tool) return `use the site's ${step.tool} tool`;
  if (step.hint) return step.hint;
  return step.section ? `go to section ${step.section}` : '';
}

const refKey = (ref: MapEntryRef) => `${ref.kind}:${ref.id}`;
const sameRef = (a: MapEntryRef, b: MapEntryRef) => a.kind === b.kind && a.id === b.id;

interface EditState {
  ref: MapEntryRef;
  title?: string;
  summary?: string;
  description?: string;
  text?: string;
  problems: string[];
}

interface ImportDraft {
  text: string;
  origin: string;
  error?: string;
}

function EntryActions({
  intl,
  title,
  onEdit,
  onDelete,
}: {
  intl: IntlShape;
  title: string;
  onEdit?: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="flex shrink-0 gap-1">
      {onEdit && (
        <Button
          variant="ghost"
          size="sm"
          shape="round"
          aria-label={intl.formatMessage(i18n.editEntry, { title })}
          onClick={onEdit}
        >
          <Edit2 className="h-4 w-4" />
        </Button>
      )}
      <Button
        variant="ghost"
        size="sm"
        shape="round"
        aria-label={intl.formatMessage(i18n.deleteEntry, { title })}
        onClick={onDelete}
      >
        <Trash2 className="h-4 w-4" />
      </Button>
    </div>
  );
}

function EntryEditor({
  intl,
  edit,
  fields,
  onChange,
  onSave,
  onCancel,
}: {
  intl: IntlShape;
  edit: EditState;
  fields: Array<'title' | 'summary' | 'description' | 'text'>;
  onChange: (patch: Partial<EditState>) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const labelFor = {
    title: i18n.titleField,
    summary: i18n.summaryField,
    description: i18n.descriptionField,
    text: i18n.textField,
  } as const;
  return (
    <div className="mt-2 space-y-2">
      {fields.map((field) =>
        field === 'summary' || field === 'text' ? (
          <label key={field} className="block text-xs text-text-muted">
            {intl.formatMessage(labelFor[field])}
            <textarea
              className="mt-1 w-full rounded-md border border-border-primary bg-background-primary p-2 text-sm text-text-primary"
              rows={field === 'text' ? 6 : 3}
              value={edit[field] ?? ''}
              onChange={(e) => onChange({ [field]: e.target.value })}
            />
          </label>
        ) : (
          <label key={field} className="block text-xs text-text-muted">
            {intl.formatMessage(labelFor[field])}
            <Input
              className="mt-1"
              value={edit[field] ?? ''}
              onChange={(e) => onChange({ [field]: e.target.value })}
            />
          </label>
        )
      )}
      {edit.problems.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-4 text-xs text-red-500">
          {edit.problems.map((problem, i) => (
            <li key={i}>{problem}</li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <Button size="sm" onClick={onSave}>
          {intl.formatMessage(i18n.save)}
        </Button>
        <Button size="sm" variant="outline" onClick={onCancel}>
          {intl.formatMessage(i18n.cancel)}
        </Button>
      </div>
    </div>
  );
}

function ExportReview({
  intl,
  origin,
  site,
  onClose,
}: {
  intl: IntlShape;
  origin: string;
  site: string;
  onClose: () => void;
}) {
  const entries = exportReview(origin);
  const [checked, setChecked] = useState<Set<string>>(() => new Set(entries.map((e) => refKey(e))));
  const toggle = (key: string) =>
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const handleConfirm = () => {
    const omit: MapEntryRef[] = entries
      .filter((e) => !checked.has(refKey(e)))
      .map((e) => ({ kind: e.kind, id: e.id }));
    const json = exportMap(origin, { omit });
    if (json) {
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${site}-agent-map.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }
    onClose();
  };

  return (
    <div
      data-testid={`agent-map-export-${origin}`}
      className="mt-2 space-y-2 rounded-md border border-border-primary p-3"
    >
      <p className="text-sm font-medium text-text-primary">
        {intl.formatMessage(i18n.exportReviewTitle)}
      </p>
      <ul className="space-y-1">
        {entries.map((entry) => {
          const key = refKey(entry);
          return (
            <li key={key} className="flex items-start gap-2 text-sm text-text-primary">
              <input
                type="checkbox"
                className="mt-1"
                checked={checked.has(key)}
                onChange={() => toggle(key)}
                aria-label={entry.title}
              />
              <span>
                {entry.title}
                {entry.signedIn && (
                  <span className="ml-2 text-xs text-text-muted">
                    {intl.formatMessage(i18n.exportReviewSignedIn)}
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="text-xs text-text-muted">{intl.formatMessage(i18n.exportReviewNote)}</p>
      <div className="flex gap-2">
        <Button size="sm" onClick={handleConfirm}>
          {intl.formatMessage(i18n.exportConfirm)}
        </Button>
        <Button size="sm" variant="outline" onClick={onClose}>
          {intl.formatMessage(i18n.exportCancel)}
        </Button>
      </div>
    </div>
  );
}

function ImportReview({
  intl,
  siteOrigin,
  draft,
  onClose,
  onImported,
}: {
  intl: IntlShape;
  siteOrigin: string;
  draft: ImportDraft;
  onClose: () => void;
  onImported: (origin: string) => void;
}) {
  const [origin, setOrigin] = useState(draft.origin);
  const [error, setError] = useState(draft.error ?? '');

  const handleConfirm = () => {
    let normalized: string;
    try {
      const url = new URL(origin);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('scheme');
      normalized = url.origin;
    } catch {
      setError(intl.formatMessage(i18n.importInvalidOrigin));
      return;
    }
    if (!importMap(normalized, draft.text)) {
      setError(intl.formatMessage(i18n.importFailure));
      return;
    }
    onImported(normalized);
  };

  return (
    <div
      data-testid={`agent-map-import-${siteOrigin}`}
      className="mt-2 space-y-2 rounded-md border border-border-primary p-3"
    >
      <label className="block text-xs text-text-muted">
        {intl.formatMessage(i18n.importOriginLabel)}
        <Input className="mt-1" value={origin} onChange={(e) => setOrigin(e.target.value)} />
      </label>
      {error && <p className="text-xs text-red-500">{error}</p>}
      <div className="flex gap-2">
        <Button size="sm" onClick={handleConfirm}>
          {intl.formatMessage(i18n.importConfirm)}
        </Button>
        <Button size="sm" variant="outline" onClick={onClose}>
          {intl.formatMessage(i18n.importCancel)}
        </Button>
      </div>
    </div>
  );
}

function PublisherGuideBlock({
  intl,
  site,
  guide,
  text,
}: {
  intl: IntlShape;
  site: string;
  guide?: AgentMap;
  text?: string;
}) {
  return (
    <div className="rounded-md border border-dashed border-border-primary p-2">
      <div className="font-medium text-text-primary">
        {intl.formatMessage(i18n.publisherGuideHeading, { site })}
      </div>
      {guide?.sections.map((section) => (
        <div key={section.id} className="mt-1 text-sm text-text-primary">
          <span className="font-medium">{section.title}</span>
          {section.summary ? `: ${section.summary}` : ''}
        </div>
      ))}
      {guide?.workflows.map((workflow) => (
        <div key={workflow.id} className="mt-1 text-sm text-text-primary">
          <span className="font-medium">{workflow.title}</span>
          <ol className="list-decimal space-y-0.5 pl-4 text-xs text-text-muted">
            {workflow.steps.map((step, i) => (
              <li key={i}>{stepPlain(step)}</li>
            ))}
          </ol>
        </div>
      ))}
      {guide?.['x-skink']?.guide && (
        <pre className="mt-1 whitespace-pre-wrap font-sans text-sm text-text-primary">
          {guide['x-skink'].guide.text}
        </pre>
      )}
      {(guide?.['x-skink']?.guide?.topics ?? []).map((topic) => (
        <div key={topic.name} className="mt-1 text-sm text-text-primary">
          <span className="font-medium">{topic.title || topic.name}</span>
          <pre className="whitespace-pre-wrap font-sans text-xs text-text-muted">{topic.text}</pre>
        </div>
      ))}
      {text && (
        <pre className="mt-1 whitespace-pre-wrap font-sans text-sm text-text-primary">{text}</pre>
      )}
    </div>
  );
}

function SiteMapRow({ origin }: { origin: string }) {
  const intl = useIntl();
  const [open, setOpen] = useState(false);
  const [edit, setEdit] = useState<EditState | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [importDraft, setImportDraft] = useState<ImportDraft | null>(null);
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const map = mapFor(origin);
  const tools = siteToolsFor(origin);
  const pubGuide = publisherGuideFor(origin);
  const pubText = publisherTextFor(origin);
  const site = siteHost(origin);
  const guide = map?.['x-skink']?.guide;

  const isEditing = (ref: MapEntryRef) => !!edit && sameRef(edit.ref, ref);

  const startEdit = (ref: MapEntryRef, values: Partial<EditState>) =>
    setEdit({ ref, problems: [], ...values });
  const cancelEdit = () => setEdit(null);
  const changeEdit = (patch: Partial<EditState>) =>
    setEdit((prev) => (prev ? { ...prev, ...patch, problems: [] } : prev));
  const saveEdit = () => {
    if (!edit) return;
    const { title, summary, description, text } = edit;
    const { problems } = editMapEntry(origin, edit.ref, { title, summary, description, text });
    if (problems.length > 0) setEdit({ ...edit, problems });
    else setEdit(null);
  };

  const handleFileChosen = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    file.text().then((text) => {
      let origin = '';
      try {
        const parsed = JSON.parse(text);
        if (typeof parsed?.origin === 'string') origin = parsed.origin;
      } catch {
        setImportMessage(intl.formatMessage(i18n.importFailure));
        return;
      }
      setImportMessage(null);
      setImportDraft({ text, origin });
    });
  };

  return (
    <li className="rounded-md border border-border-primary px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex min-w-0 items-center gap-1 text-sm text-text-primary"
        >
          <ChevronRight
            className={cn('h-4 w-4 shrink-0 transition-transform', open && 'rotate-90')}
          />
          <span className="truncate">{site}</span>
        </button>
        {map && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setConfirmingDelete(true)}
            aria-label={intl.formatMessage(i18n.deleteAll, { site })}
            className="flex items-center gap-2"
          >
            <Trash2 className="h-4 w-4" />
            {intl.formatMessage(i18n.deleteAll, { site })}
          </Button>
        )}
      </div>

      {open && (
        <div data-testid={`agent-map-${origin}`} className="mt-2 space-y-3 pl-5">
          <div className="flex items-center gap-2">
            {map && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setReviewing(true)}
                className="flex items-center gap-1"
              >
                <Download className="h-4 w-4" />
                {intl.formatMessage(i18n.export)}
              </Button>
            )}
            <Button
              size="sm"
              variant="secondary"
              onClick={() => fileInputRef.current?.click()}
              className="flex items-center gap-1"
            >
              <Upload className="h-4 w-4" />
              {intl.formatMessage(i18n.import)}
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json"
              aria-label={intl.formatMessage(i18n.importFileLabel, { site })}
              onChange={handleFileChosen}
              style={{ display: 'none' }}
            />
          </div>
          {importMessage && <p className="text-xs text-text-muted">{importMessage}</p>}

          {map && map.sections.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-medium text-text-muted">
                {intl.formatMessage(i18n.sectionsHeading)}
              </div>
              {map.sections.map((section: MapSection) => {
                const ref: MapEntryRef = { kind: 'section', id: section.id };
                return (
                  <div key={section.id} className="rounded-md border border-border-primary p-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="font-medium text-text-primary">{section.title}</div>
                        {(section.url || section.urlPattern) && (
                          <div className="text-xs text-text-muted">
                            {section.url ?? section.urlPattern}
                          </div>
                        )}
                        {section.summary && (
                          <p className="text-sm text-text-primary">{section.summary}</p>
                        )}
                        <div className="text-xs text-text-muted">
                          {provenanceLine(intl, section['x-skink'])}
                        </div>
                      </div>
                      <EntryActions
                        intl={intl}
                        title={section.title}
                        onEdit={() =>
                          startEdit(ref, { title: section.title, summary: section.summary ?? '' })
                        }
                        onDelete={() => removeMapEntry(origin, ref)}
                      />
                    </div>
                    {isEditing(ref) && edit && (
                      <EntryEditor
                        intl={intl}
                        edit={edit}
                        fields={['title', 'summary']}
                        onChange={changeEdit}
                        onSave={saveEdit}
                        onCancel={cancelEdit}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {map && map.workflows.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-medium text-text-muted">
                {intl.formatMessage(i18n.workflowsHeading)}
              </div>
              {map.workflows.map((workflow: MapWorkflow) => {
                const ref: MapEntryRef = { kind: 'workflow', id: workflow.id };
                return (
                  <div key={workflow.id} className="rounded-md border border-border-primary p-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="font-medium text-text-primary">{workflow.title}</div>
                        <ol className="list-decimal space-y-0.5 pl-4 text-xs text-text-muted">
                          {workflow.steps.map((step, i) => (
                            <li key={i}>{stepPlain(step)}</li>
                          ))}
                        </ol>
                        <div className="text-xs text-text-muted">
                          {provenanceLine(intl, workflow['x-skink'], {
                            browsed: workflow['x-skink']?.browsed,
                          })}
                        </div>
                      </div>
                      <EntryActions
                        intl={intl}
                        title={workflow.title}
                        onEdit={() => startEdit(ref, { title: workflow.title })}
                        onDelete={() => removeMapEntry(origin, ref)}
                      />
                    </div>
                    {isEditing(ref) && edit && (
                      <EntryEditor
                        intl={intl}
                        edit={edit}
                        fields={['title']}
                        onChange={changeEdit}
                        onSave={saveEdit}
                        onCancel={cancelEdit}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {guide && (
            <div className="space-y-2">
              {(() => {
                const ref: MapEntryRef = { kind: 'guide', id: 'guide' };
                return (
                  <div className="rounded-md border border-border-primary p-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="font-medium text-text-primary">
                          {intl.formatMessage(i18n.guideHeading)}
                        </div>
                        <pre className="whitespace-pre-wrap font-sans text-sm text-text-primary">
                          {guide.text}
                        </pre>
                        <div className="text-xs text-text-muted">{provenanceLine(intl, guide)}</div>
                      </div>
                      <EntryActions
                        intl={intl}
                        title={intl.formatMessage(i18n.guideHeading)}
                        onEdit={() => startEdit(ref, { text: guide.text })}
                        onDelete={() => removeMapEntry(origin, ref)}
                      />
                    </div>
                    {isEditing(ref) && edit && (
                      <EntryEditor
                        intl={intl}
                        edit={edit}
                        fields={['text']}
                        onChange={changeEdit}
                        onSave={saveEdit}
                        onCancel={cancelEdit}
                      />
                    )}
                  </div>
                );
              })()}

              {(guide.topics ?? []).length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-medium text-text-muted">
                    {intl.formatMessage(i18n.topicsHeading)}
                  </div>
                  {(guide.topics ?? []).map((topic: GuideTopic) => {
                    const ref: MapEntryRef = { kind: 'topic', id: topic.name };
                    const title = topic.title || topic.name;
                    return (
                      <div key={topic.name} className="rounded-md border border-border-primary p-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="font-medium text-text-primary">{title}</div>
                            {topic.description && (
                              <p className="text-xs text-text-muted">{topic.description}</p>
                            )}
                            <pre className="whitespace-pre-wrap font-sans text-sm text-text-primary">
                              {topic.text}
                            </pre>
                          </div>
                          <EntryActions
                            intl={intl}
                            title={title}
                            onEdit={() =>
                              startEdit(ref, {
                                title: topic.title ?? '',
                                description: topic.description ?? '',
                                text: topic.text,
                              })
                            }
                            onDelete={() => removeMapEntry(origin, ref)}
                          />
                        </div>
                        {isEditing(ref) && edit && (
                          <EntryEditor
                            intl={intl}
                            edit={edit}
                            fields={['title', 'description', 'text']}
                            onChange={changeEdit}
                            onSave={saveEdit}
                            onCancel={cancelEdit}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {tools.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-medium text-text-muted">
                {intl.formatMessage(i18n.toolsHeading)}
              </div>
              {tools.map((tool: SiteToolEntry) => (
                <div key={tool.name} className="rounded-md border border-border-primary p-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-text-primary">{tool.name}</div>
                      <p className="text-sm text-text-primary">{tool.description}</p>
                      {tool.inputs && tool.inputs.length > 0 && (
                        <div className="text-xs text-text-muted">
                          {intl.formatMessage(i18n.toolInputs, { inputs: tool.inputs.join(', ') })}
                        </div>
                      )}
                    </div>
                    <EntryActions
                      intl={intl}
                      title={tool.name}
                      onDelete={() => removeSiteTool(origin, tool.name)}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}

          {(pubGuide || pubText) && (
            <PublisherGuideBlock intl={intl} site={site} guide={pubGuide} text={pubText} />
          )}

          {reviewing && map && (
            <ExportReview
              intl={intl}
              origin={origin}
              site={site}
              onClose={() => setReviewing(false)}
            />
          )}
          {importDraft && (
            <ImportReview
              intl={intl}
              siteOrigin={origin}
              draft={importDraft}
              onClose={() => setImportDraft(null)}
              onImported={(importedOrigin) => {
                setImportDraft(null);
                setImportMessage(
                  intl.formatMessage(i18n.importSuccess, { site: siteHost(importedOrigin) })
                );
              }}
            />
          )}
        </div>
      )}

      <ConfirmationModal
        isOpen={confirmingDelete}
        title={intl.formatMessage(i18n.deleteAllTitle, { site })}
        message={intl.formatMessage(i18n.deleteAllMessage, { site })}
        onConfirm={() => {
          clearMap(origin);
          setConfirmingDelete(false);
        }}
        onCancel={() => setConfirmingDelete(false)}
        confirmLabel={intl.formatMessage(i18n.deleteAll, { site })}
        confirmVariant="destructive"
      />
    </li>
  );
}

const RETRY_LOAD_MS = 2000;

export default function AgentMapsCard() {
  const intl = useIntl();
  useSyncExternalStore(subscribeToMaps, mapsVersion);
  const origins = [...new Set([...mapOrigins(), ...publisherOrigins()])].sort();
  const loaded = mapsLoaded();
  // Maps otherwise load only when a chat first needs them. loadMaps is safe
  // to repeat (StrictMode runs this twice) and finds nothing with memory off.
  const [checked, setChecked] = useState(loaded);
  // The memory server can still be starting when Settings opens, so try again
  // until the maps load or Settings closes. With memory off each try finds
  // no store and costs nothing.
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = () =>
      void loadMaps().then((ok) => {
        if (!live) return;
        setChecked(true);
        if (!ok) timer = setTimeout(attempt, RETRY_LOAD_MS);
      });
    attempt();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, []);

  return (
    <Card className="rounded-lg">
      <CardHeader className="pb-0">
        <CardTitle className="mb-1">{intl.formatMessage(i18n.title)}</CardTitle>
        <CardDescription>{intl.formatMessage(i18n.description)}</CardDescription>
      </CardHeader>
      <CardContent className="pt-4 px-4">
        {origins.length === 0 ? (
          checked && (
            <p className="text-sm text-text-muted">
              {intl.formatMessage(loaded ? i18n.empty : i18n.notLoaded)}
            </p>
          )
        ) : (
          <ul className="space-y-2">
            {origins.map((origin) => (
              <SiteMapRow key={origin} origin={origin} />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
