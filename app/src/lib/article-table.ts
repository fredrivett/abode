/**
 * Data tables in captured articles. They're stored as HTML inside the article's
 * markdown: markdown's own table syntax can't hold merged cells, header columns
 * or block content. (Readability has already unwrapped layout tables.)
 */

/** Table structure, text blocks and inline formatting; no embeds or forms. */
const KEPT_ELEMENTS = [
  "table, caption, colgroup, col, thead, tbody, tfoot, tr, th, td",
  "p, div, br, hr, ul, ol, li, dl, dt, dd, blockquote, pre, h1, h2, h3, h4, h5, h6",
  "a, img, span, b, strong, i, em, u, s, del, ins, mark, small, sub, sup, code, kbd, samp, var, abbr, cite, q, time",
].join(", ");

const KEPT_ATTRIBUTES = new Set([
  "href",
  "src",
  "alt",
  "title",
  "colspan",
  "rowspan",
  "scope",
]);

/** A tag (quoted attribute values may hold `>`), or the text up to the next. */
const TAG_OR_TEXT = /(<(?:"[^"]*"|[^">])*>)|[^<]+/g;

/** Inline markdown syntax, list markers at the start, and outer whitespace. */
const NEEDS_ENTITY =
  /^\s+|\s+$|[\\`*_~#[\]|\n]|(?<=^\s*)[-+=]|(?<=^\s*\d+)[.)](?=\s|$)/g;

function toEntities(text: string): string {
  return Array.from(text, (char) => `&#${char.codePointAt(0)};`).join("");
}

/**
 * Moves whitespace standing alone between two elements (`<b>a</b> <i>b</i>`)
 * onto the end of the text before it, as the renderer drops it otherwise.
 */
function attachLoneWhitespace(root: Element): void {
  for (const el of [root, ...Array.from(root.querySelectorAll("*"))]) {
    for (const node of Array.from(el.childNodes)) {
      if (node.nodeType !== node.TEXT_NODE || node.textContent?.trim())
        continue;
      let before: Node | null = node.previousSibling;
      while (before?.lastChild) before = before.lastChild;
      if (before?.nodeType !== node.TEXT_NODE) continue;
      before.textContent = `${before.textContent}${node.textContent}`;
      node.parentNode?.removeChild(node);
    }
  }
}

/**
 * Serialises a table so the reader shows its text as written. Its renderer
 * (markdown-to-jsx) parses markdown inside HTML and trims text beside tags, so
 * `__init__` would turn bold, and a blank line in a `<pre>` would end the
 * table; such characters are written as entities. Elements outside
 * `KEPT_ELEMENTS` are reduced to their text, as Turndown does elsewhere.
 */
export function tableToMarkdownSafeHtml(table: Element): string {
  const copy = table.cloneNode(true) as Element;
  for (const el of Array.from(copy.querySelectorAll(`:not(${KEPT_ELEMENTS})`)))
    el.replaceWith(...Array.from(el.childNodes));
  copy.normalize();
  attachLoneWhitespace(copy);
  for (const el of [copy, ...Array.from(copy.querySelectorAll("*"))]) {
    for (const { name } of Array.from(el.attributes)) {
      if (!KEPT_ATTRIBUTES.has(name)) el.removeAttribute(name);
    }
  }
  return copy.outerHTML.replace(TAG_OR_TEXT, (text, tag?: string) =>
    tag ? tag.replace(/\s+/g, " ") : text.replace(NEEDS_ENTITY, toEntities),
  );
}
