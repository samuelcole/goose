// Turning what happens on a page into an ObservedAction: resolving an input's
// label, recognizing secrets so their values never leave this module, and
// clamping everything to a safe size. No Electron import, so this runs the
// same way in the page preload (where DOM elements come from) and in a test
// (where jsdom provides them), and main can reuse the clamping and secret
// rules to re-check whatever a page sends it.

export interface ObservedField {
  label: string;
  value: string;
  secret?: true;
  role?: ObservedRole;
}

// The roles a step can name when the agent replays it with webpane_act. Each
// is a fixed word, so nothing a page chooses reaches a map through it.
export const OBSERVED_ROLES = [
  'link',
  'button',
  'tab',
  'menuitem',
  'option',
  'searchbox',
  'textbox',
  'combobox',
  'checkbox',
  'radio',
  'switch',
] as const;
export type ObservedRole = (typeof OBSERVED_ROLES)[number];
const ROLE_SET: ReadonlySet<string> = new Set(OBSERVED_ROLES);
const isObservedRole = (value: unknown): value is ObservedRole =>
  typeof value === 'string' && ROLE_SET.has(value);

export interface ObservedAction {
  kind: 'navigate' | 'submit' | 'choose' | 'click';
  by: 'user' | 'agent';
  at: number;
  url: string;
  title: string;
  label?: string;
  fields?: ObservedField[];
  role?: ObservedRole;
  submitter?: ObservedSubmitter;
}

export const MAX_LABEL_LENGTH = 80;
export const MAX_VALUE_LENGTH = 200;
export const MAX_FIELDS = 30;

export function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export function clampLabel(value: string): string {
  return collapseWhitespace(value).slice(0, MAX_LABEL_LENGTH);
}

export function clampValue(value: string): string {
  return value.slice(0, MAX_VALUE_LENGTH);
}

function luhnCheck(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = digits.charCodeAt(i) - 48;
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

export function looksLikeCardNumber(value: string): boolean {
  const stripped = value.replace(/[ -]/g, '');
  if (!/^\d{13,19}$/.test(stripped)) return false;
  return luhnCheck(stripped);
}

const SECRET_AUTOCOMPLETE_TOKENS = new Set(['current-password', 'new-password', 'one-time-code']);

function isSecretAutocomplete(autocomplete: string): boolean {
  const token = autocomplete.trim().toLowerCase();
  return token.startsWith('cc-') || SECRET_AUTOCOMPLETE_TOKENS.has(token);
}

// Identifiers (name, id) are often snake_case or camelCase, with no word
// boundary around "card" the way free text would have, so this matches as a
// substring rather than a whole word. Secrets err toward over-redaction.
const SECRET_WORD_PATTERN = /card|cvc|cvv|security\s*code|expir\w*/i;

function matchesSecretWords(...parts: string[]): boolean {
  return parts.some((part) => part !== '' && SECRET_WORD_PATTERN.test(part));
}

export interface FieldInput {
  type: string;
  name: string;
  id: string;
  label: string;
  autocomplete: string;
  value: string;
  role?: ObservedRole;
}

export function isSecretField(field: FieldInput): boolean {
  if (field.type.toLowerCase() === 'password') return true;
  if (isSecretAutocomplete(field.autocomplete)) return true;
  if (matchesSecretWords(field.name, field.id, field.label)) return true;
  if (looksLikeCardNumber(field.value)) return true;
  return false;
}

export function toObservedField(field: FieldInput): ObservedField {
  const label = clampLabel(field.label || field.name || field.id);
  if (isSecretField(field)) {
    return { label, value: '', secret: true };
  }
  return { label, value: clampValue(field.value), ...(field.role ? { role: field.role } : {}) };
}

// --- DOM-facing helpers: run in the page's world, but need only ordinary DOM
// APIs, so jsdom exercises them in tests the same way a real page would. ---

type LabelableElement = Element & { id: string };

function labelForAttribute(el: LabelableElement): string | null {
  if (!el.id) return null;
  const labels = el.ownerDocument?.querySelectorAll('label[for]') ?? [];
  for (const label of Array.from(labels)) {
    if (label.getAttribute('for') === el.id) {
      return label.textContent ?? '';
    }
  }
  return null;
}

function wrappingLabelText(el: Element): string | null {
  const wrapping = el.closest('label');
  return wrapping ? (wrapping.textContent ?? '') : null;
}

export function resolveLabel(el: Element): string {
  const byFor = labelForAttribute(el as LabelableElement);
  if (byFor !== null && collapseWhitespace(byFor) !== '') return collapseWhitespace(byFor);

  const wrapping = wrappingLabelText(el);
  if (wrapping !== null && collapseWhitespace(wrapping) !== '') return collapseWhitespace(wrapping);

  const ariaLabel = el.getAttribute('aria-label');
  if (ariaLabel) return collapseWhitespace(ariaLabel);

  const placeholder = el.getAttribute('placeholder');
  if (placeholder) return collapseWhitespace(placeholder);

  const name = el.getAttribute('name');
  if (name) return collapseWhitespace(name);

  return '';
}

const TEXT_LIKE_INPUT_TYPES = new Set([
  'text',
  'email',
  'tel',
  'url',
  'search',
  'number',
  'password',
]);

function autocompleteOf(el: Element): string {
  return el.getAttribute('autocomplete') ?? '';
}

// Named as in the ObservedField/ObservedAction contract: submit collects every
// named field, choose reports the one field that changed.
const BUTTON_INPUT_TYPES = new Set(['submit', 'button', 'reset', 'image']);

/** The element's ARIA role: an explicit one main knows, else the one its tag implies. */
export function elementRole(el: Element): ObservedRole | undefined {
  const explicit = el.getAttribute('role')?.trim().split(/\s+/)[0];
  if (isObservedRole(explicit)) return explicit;
  const tag = el.tagName.toLowerCase();
  if (tag === 'a') return el.hasAttribute('href') ? 'link' : undefined;
  if (tag === 'button') return 'button';
  if (tag === 'textarea') return 'textbox';
  if (tag === 'select') return 'combobox';
  if (tag !== 'input') return undefined;
  const type = (el.getAttribute('type') || 'text').toLowerCase();
  if (BUTTON_INPUT_TYPES.has(type)) return 'button';
  if (type === 'search') return 'searchbox';
  if (type === 'checkbox' || type === 'radio') return type;
  return TEXT_LIKE_INPUT_TYPES.has(type) ? 'textbox' : undefined;
}

export function fieldFromElement(el: Element): FieldInput | null {
  const tag = el.tagName.toLowerCase();
  const name = el.getAttribute('name') ?? '';
  const id = (el as LabelableElement).id ?? '';
  const label = resolveLabel(el);
  const autocomplete = autocompleteOf(el);

  if (tag === 'select') {
    const select = el as unknown as HTMLSelectElement;
    const selected = select.options[select.selectedIndex] as { text: string } | undefined;
    return {
      type: 'select',
      name,
      id,
      label,
      autocomplete,
      value: selected?.text ?? '',
      role: elementRole(el),
    };
  }

  if (tag === 'textarea') {
    const textarea = el as unknown as { value: string };
    return {
      type: 'textarea',
      name,
      id,
      label,
      autocomplete,
      value: textarea.value,
      role: elementRole(el),
    };
  }

  if (tag !== 'input') return null;

  const input = el as unknown as { type: string; value: string; checked: boolean };
  const type = (input.type || 'text').toLowerCase();
  if (type === 'hidden' || type === 'file') return null;

  if (type === 'checkbox' || type === 'radio') {
    return {
      type,
      name,
      id,
      label,
      autocomplete,
      value: `${label}: ${input.checked ? 'checked' : 'unchecked'}`,
      role: elementRole(el),
    };
  }

  if (!TEXT_LIKE_INPUT_TYPES.has(type)) return null;
  return { type, name, id, label, autocomplete, value: input.value, role: elementRole(el) };
}

export function collectFormFields(form: Element): ObservedField[] {
  const elements = (form as unknown as { elements: Iterable<Element> }).elements;
  const fields: ObservedField[] = [];
  for (const el of Array.from(elements)) {
    if (!el.getAttribute('name')) continue;
    const info = fieldFromElement(el);
    if (!info) continue;
    fields.push(toObservedField(info));
    if (fields.length >= MAX_FIELDS) break;
  }
  return fields;
}

const CLICK_SELECTOR =
  'a, button, input[type="submit"], input[type="button"], ' +
  '[role="button"], [role="link"], [role="option"], [role="menuitem"], [role="tab"]';

export function clickTarget(el: Element): Element | null {
  return el.closest(CLICK_SELECTOR);
}

// Text as the accessibility tree reads it: an image counts by its alt text.
function visibleText(node: Node): string {
  if (node.nodeType === 3) return node.textContent ?? '';
  if (node.nodeType !== 1) return '';
  const el = node as Element;
  if (el.tagName.toLowerCase() === 'img') return ` ${el.getAttribute('alt') ?? ''} `;
  return Array.from(el.childNodes).map(visibleText).join('');
}

// Close to the accessible name the agent sees for the same control
// (webPaneInspect.ts), so a step the user took and one the agent took match.
export function clickLabel(el: Element): string {
  const tag = el.tagName.toLowerCase();
  if (tag === 'input') {
    const value = (el as unknown as { value: string }).value;
    if (value) return value;
  }
  const labelledBy = (el.getAttribute('aria-labelledby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => el.ownerDocument?.getElementById(id)?.textContent ?? '')
    .join(' ');
  if (collapseWhitespace(labelledBy)) return collapseWhitespace(labelledBy);
  const ariaLabel = el.getAttribute('aria-label');
  if (ariaLabel) return ariaLabel;
  const text = collapseWhitespace(visibleText(el));
  if (text) return text;
  return el.getAttribute('title') ?? '';
}

// --- Main-side re-validation of whatever the preload sends over ipc. ---

export interface ObservedSubmitter {
  label: string;
  role: ObservedRole;
}

export interface IncomingObservedPayload {
  kind: 'submit' | 'choose' | 'click';
  label?: string;
  fields?: ObservedField[];
  // A click's target role, and the button that submitted a form.
  role?: ObservedRole;
  submitter?: ObservedSubmitter;
}

const INCOMING_KINDS = new Set(['submit', 'choose', 'click']);

function sanitizeIncomingField(raw: unknown): ObservedField | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const field = raw as Record<string, unknown>;
  const label = typeof field.label === 'string' ? clampLabel(field.label) : '';
  if (field.secret === true) {
    return { label, value: '', secret: true };
  }
  const value = typeof field.value === 'string' ? clampValue(field.value) : '';
  return { label, value, ...(isObservedRole(field.role) ? { role: field.role } : {}) };
}

export function sanitizeIncomingPayload(raw: unknown): IncomingObservedPayload | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const payload = raw as Record<string, unknown>;
  if (typeof payload.kind !== 'string' || !INCOMING_KINDS.has(payload.kind)) return null;

  const result: IncomingObservedPayload = { kind: payload.kind as IncomingObservedPayload['kind'] };
  if (typeof payload.label === 'string') {
    result.label = clampLabel(payload.label);
  }
  if (Array.isArray(payload.fields)) {
    const fields = payload.fields
      .map(sanitizeIncomingField)
      .filter((field): field is ObservedField => field !== null)
      .slice(0, MAX_FIELDS);
    if (fields.length > 0) result.fields = fields;
  }
  if (isObservedRole(payload.role)) result.role = payload.role;
  const submitter = payload.submitter as Record<string, unknown> | undefined;
  if (
    submitter &&
    typeof submitter === 'object' &&
    typeof submitter.label === 'string' &&
    clampLabel(submitter.label) &&
    isObservedRole(submitter.role)
  ) {
    result.submitter = { label: clampLabel(submitter.label), role: submitter.role };
  }
  return result;
}
