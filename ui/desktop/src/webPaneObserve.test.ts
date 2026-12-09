import { describe, expect, it } from 'vitest';
import {
  MAX_FIELDS,
  MAX_LABEL_LENGTH,
  MAX_VALUE_LENGTH,
  clampLabel,
  clampValue,
  clickLabel,
  clickTarget,
  collapseWhitespace,
  collectFormFields,
  elementRole,
  fieldFromElement,
  isSecretField,
  looksLikeCardNumber,
  resolveLabel,
  sanitizeIncomingPayload,
  toObservedField,
} from './webPaneObserve';

describe('collapseWhitespace', () => {
  it('collapses runs of whitespace, including newlines and tabs, and trims the ends', () => {
    expect(collapseWhitespace('  Full \n  Name\t here  ')).toBe('Full Name here');
  });
});

describe('clampLabel and clampValue', () => {
  it('collapses whitespace then truncates a label to 80 characters', () => {
    const long = 'x'.repeat(100);
    const clamped = clampLabel(`  ${long}  `);
    expect(clamped.length).toBe(MAX_LABEL_LENGTH);
    expect(clamped).toBe('x'.repeat(MAX_LABEL_LENGTH));
  });

  it('truncates a value to 200 characters without collapsing whitespace', () => {
    const long = 'y'.repeat(250);
    expect(clampValue(long).length).toBe(MAX_VALUE_LENGTH);
  });
});

describe('looksLikeCardNumber', () => {
  it('accepts a Luhn-valid number with spaces or dashes', () => {
    expect(looksLikeCardNumber('4111 1111 1111 1111')).toBe(true);
    expect(looksLikeCardNumber('4111-1111-1111-1111')).toBe(true);
  });

  it('rejects a same-length number that fails the Luhn check', () => {
    expect(looksLikeCardNumber('4111111111111112')).toBe(false);
  });

  it('rejects numbers outside the 13-19 digit range', () => {
    expect(looksLikeCardNumber('411111111111')).toBe(false); // 12 digits
    expect(looksLikeCardNumber('41111111111111111111')).toBe(false); // 21 digits
  });
});

describe('isSecretField', () => {
  const base = { type: 'text', name: '', id: '', label: '', autocomplete: '', value: 'hello' };

  it('flags a password input', () => {
    expect(isSecretField({ ...base, type: 'password' })).toBe(true);
  });

  it('flags cc-* and known password/one-time-code autocomplete tokens', () => {
    expect(isSecretField({ ...base, autocomplete: 'cc-number' })).toBe(true);
    expect(isSecretField({ ...base, autocomplete: 'current-password' })).toBe(true);
    expect(isSecretField({ ...base, autocomplete: 'new-password' })).toBe(true);
    expect(isSecretField({ ...base, autocomplete: 'one-time-code' })).toBe(true);
  });

  it('flags a name, id or label matching card, cvc, cvv, security code or expir*', () => {
    expect(isSecretField({ ...base, name: 'card_number' })).toBe(true);
    expect(isSecretField({ ...base, id: 'cvc' })).toBe(true);
    expect(isSecretField({ ...base, label: 'CVV' })).toBe(true);
    expect(isSecretField({ ...base, label: 'Security code' })).toBe(true);
    expect(isSecretField({ ...base, label: 'Expiry date' })).toBe(true);
    expect(isSecretField({ ...base, name: 'expiration_month' })).toBe(true);
  });

  it('flags a value that passes the Luhn check as a card number', () => {
    expect(isSecretField({ ...base, value: '4111 1111 1111 1111' })).toBe(true);
  });

  it('does not flag an ordinary text field', () => {
    expect(isSecretField({ ...base, name: 'full_name', label: 'Full name', value: 'Ada' })).toBe(
      false
    );
  });
});

describe('toObservedField', () => {
  it('redacts the value and marks secret for a secret field, but keeps the label', () => {
    const field = toObservedField({
      type: 'password',
      name: 'pw',
      id: '',
      label: 'Password',
      autocomplete: '',
      value: 'hunter2',
    });
    expect(field).toEqual({ label: 'Password', value: '', secret: true });
  });

  it('keeps the value for a non-secret field, and omits the secret key', () => {
    const field = toObservedField({
      type: 'text',
      name: 'q',
      id: '',
      label: 'Search',
      autocomplete: '',
      value: 'ghost squad',
    });
    expect(field).toEqual({ label: 'Search', value: 'ghost squad' });
    expect(field.secret).toBeUndefined();
  });

  it('clamps an overlong label and value', () => {
    const field = toObservedField({
      type: 'text',
      name: 'q',
      id: '',
      label: 'z'.repeat(100),
      autocomplete: '',
      value: 'v'.repeat(300),
    });
    expect(field.label.length).toBe(MAX_LABEL_LENGTH);
    expect(field.value.length).toBe(MAX_VALUE_LENGTH);
  });
});

describe('resolveLabel', () => {
  it('finds a label through <label for>', () => {
    document.body.innerHTML = '<label for="n">Full name</label><input id="n" name="full_name">';
    const input = document.getElementById('n')!;
    expect(resolveLabel(input)).toBe('Full name');
  });

  it('finds a wrapping label', () => {
    document.body.innerHTML = '<label>Full name <input name="full_name"></label>';
    const input = document.querySelector('input')!;
    expect(resolveLabel(input)).toBe('Full name');
  });

  it('falls back to aria-label', () => {
    document.body.innerHTML = '<input name="q" aria-label="Search the site">';
    const input = document.querySelector('input')!;
    expect(resolveLabel(input)).toBe('Search the site');
  });

  it('falls back to placeholder, then name', () => {
    document.body.innerHTML = '<input name="q" placeholder="Search…">';
    expect(resolveLabel(document.querySelector('input')!)).toBe('Search…');

    document.body.innerHTML = '<input name="full_name">';
    expect(resolveLabel(document.querySelector('input')!)).toBe('full_name');
  });

  it('collapses whitespace in a multi-line label', () => {
    document.body.innerHTML = '<label for="n">Full\n  name</label><input id="n" name="full_name">';
    expect(resolveLabel(document.getElementById('n')!)).toBe('Full name');
  });
});

describe('fieldFromElement', () => {
  it('returns null for hidden and file inputs', () => {
    document.body.innerHTML = '<input type="hidden" name="h" value="1">';
    expect(fieldFromElement(document.querySelector('input')!)).toBeNull();

    document.body.innerHTML = '<input type="file" name="f">';
    expect(fieldFromElement(document.querySelector('input')!)).toBeNull();
  });

  it('describes a checked checkbox by its own label plus "checked"', () => {
    document.body.innerHTML =
      '<label for="c">Subscribe to newsletter</label><input id="c" type="checkbox" name="sub" checked>';
    const field = fieldFromElement(document.getElementById('c')!)!;
    expect(field.value).toBe('Subscribe to newsletter: checked');
  });

  it('describes an unchecked radio by its own label plus "unchecked"', () => {
    document.body.innerHTML =
      '<label for="r">Small</label><input id="r" type="radio" name="size" value="s">';
    const field = fieldFromElement(document.getElementById('r')!)!;
    expect(field.value).toBe('Small: unchecked');
  });

  it("uses the chosen option's text for a select", () => {
    document.body.innerHTML =
      '<select name="size"><option value="s">Small</option><option value="m" selected>Medium</option></select>';
    const field = fieldFromElement(document.querySelector('select')!)!;
    expect(field.value).toBe('Medium');
  });

  it('uses the raw value for a text input', () => {
    document.body.innerHTML = '<input name="q" value="ghost squad">';
    const field = fieldFromElement(document.querySelector('input')!)!;
    expect(field.value).toBe('ghost squad');
  });
});

describe('collectFormFields', () => {
  it('collects only named fields, skipping hidden, file and unnamed inputs', () => {
    document.body.innerHTML = `
      <form>
        <input name="full_name" value="Ada">
        <input type="hidden" name="csrf" value="xyz">
        <input type="file" name="upload">
        <input value="no name here">
      </form>`;
    const form = document.querySelector('form')!;
    const fields = collectFormFields(form);
    expect(fields).toHaveLength(1);
    expect(fields[0].value).toBe('Ada');
  });

  it('caps the number of fields per submit at 30', () => {
    const inputs = Array.from({ length: 40 }, (_, i) => `<input name="f${i}" value="v${i}">`).join(
      ''
    );
    document.body.innerHTML = `<form>${inputs}</form>`;
    const form = document.querySelector('form')!;
    expect(collectFormFields(form)).toHaveLength(MAX_FIELDS);
  });
});

describe('clickTarget and clickLabel', () => {
  it('finds the closest clickable ancestor from a deep target', () => {
    document.body.innerHTML = '<button>Add to <span>cart</span></button>';
    const span = document.querySelector('span')!;
    const target = clickTarget(span);
    expect(target?.tagName).toBe('BUTTON');
    expect(clickLabel(target!)).toBe('Add to cart');
  });

  it('matches a[href], input[type=submit|button] and role-based elements', () => {
    document.body.innerHTML = `
      <a href="/next">Next page</a>
      <input type="submit" value="Place order">
      <div role="button">Dismiss</div>
      <div role="tab">Settings</div>
      <div>Not clickable</div>`;
    const [a, input, div1, div2, div3] = Array.from(document.body.children);
    expect(clickTarget(a)?.tagName).toBe('A');
    expect(clickLabel(clickTarget(input)!)).toBe('Place order');
    expect(clickLabel(clickTarget(div1)!)).toBe('Dismiss');
    expect(clickLabel(clickTarget(div2)!)).toBe('Settings');
    expect(clickTarget(div3)).toBeNull();
  });
});

describe('sanitizeIncomingPayload', () => {
  it('rejects a payload with an unknown kind', () => {
    expect(sanitizeIncomingPayload({ kind: 'navigate' })).toBeNull();
    expect(sanitizeIncomingPayload({ kind: 'nonsense' })).toBeNull();
    expect(sanitizeIncomingPayload('not an object')).toBeNull();
  });

  it('re-clamps label length and field count even if the sender sent more', () => {
    const payload = sanitizeIncomingPayload({
      kind: 'submit',
      label: 'z'.repeat(500),
      fields: Array.from({ length: 50 }, (_, i) => ({ label: `f${i}`, value: 'v' })),
    });
    expect(payload?.label?.length).toBe(MAX_LABEL_LENGTH);
    expect(payload?.fields).toHaveLength(MAX_FIELDS);
  });

  it('forces an empty value for any field marked secret, regardless of what arrived', () => {
    const payload = sanitizeIncomingPayload({
      kind: 'submit',
      fields: [{ label: 'Card number', value: '4111111111111111', secret: true }],
    });
    expect(payload?.fields?.[0]).toEqual({ label: 'Card number', value: '', secret: true });
  });
});

describe("an element's role, so a step the user took can be replayed by role and name", () => {
  it('uses the implied role of links, buttons and fields', () => {
    document.body.innerHTML = `
      <a href="/x">Link</a><button>Btn</button><input type="submit" value="Go">
      <input type="search" name="q"><input type="text" name="t"><textarea name="a"></textarea>
      <select name="s"></select><input type="checkbox" name="c"><a>No href</a>`;
    const roles = [...document.body.children].map((el) => elementRole(el) ?? null);
    expect(roles).toEqual([
      'link',
      'button',
      'button',
      'searchbox',
      'textbox',
      'textbox',
      'combobox',
      'checkbox',
      null,
    ]);
  });

  it('prefers an explicit role it knows, and ignores one it does not', () => {
    document.body.innerHTML = '<div role="tab">A</div><a href="/" role="presentation">B</a>';
    const [tab, link] = [...document.body.children];
    expect(elementRole(tab)).toBe('tab');
    expect(elementRole(link)).toBe('link');
  });

  it("gives a field its role, and keeps it through main's re-check", () => {
    document.body.innerHTML = '<input type="search" name="q" aria-label="Search books">';
    const field = toObservedField(fieldFromElement(document.querySelector('input')!)!);
    expect(field).toMatchObject({ label: 'Search books', role: 'searchbox' });
    const payload = sanitizeIncomingPayload({
      kind: 'submit',
      fields: [field, { label: 'Odd', value: 'v', role: 'alert' }],
      submitter: { label: 'Go', role: 'button' },
    });
    expect(payload?.fields?.map((f) => f.role)).toEqual(['searchbox', undefined]);
    expect(payload?.submitter).toEqual({ label: 'Go', role: 'button' });
  });

  it("keeps a click's role only when it's one main knows", () => {
    expect(sanitizeIncomingPayload({ kind: 'click', label: 'A', role: 'link' })?.role).toBe('link');
    expect(
      sanitizeIncomingPayload({ kind: 'click', label: 'A', role: '<b>' })?.role
    ).toBeUndefined();
  });
});

describe("a control's name, as the accessibility tree the agent reads names it", () => {
  it('names an icon-only button by its image text, and a control by aria-labelledby', () => {
    document.body.innerHTML = `
      <button id="close"><img src="x.svg" alt="Close"></button>
      <span id="lbl">Next page</span><a href="/2" id="next" aria-labelledby="lbl">→</a>
      <button id="titled" title="Share"></button>`;
    expect(clickLabel(document.getElementById('close')!)).toBe('Close');
    expect(clickLabel(document.getElementById('next')!)).toBe('Next page');
    expect(clickLabel(document.getElementById('titled')!)).toBe('Share');
  });
});

