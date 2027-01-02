/** Markup that is already safe to insert. */
export class Html {
  constructor(readonly text: string) {}
}

type Value = Html | Html[] | string | number | null | false;

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const render = (value: Value): string => {
  if (value === null || value === false) return '';
  if (Array.isArray(value)) return value.map(render).join('');
  if (value instanceof Html) return value.text;
  return String(value).replace(/[&<>"']/g, (char) => ESCAPES[char]!);
};

/** Builds markup, escaping every inserted value that isn't markup itself. */
export const html = (strings: TemplateStringsArray, ...values: Value[]): Html =>
  new Html(
    strings.reduce((out, part, i) => out + render(values[i - 1]!) + part)
  );
