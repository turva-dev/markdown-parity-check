// The end tag hook both sides parse with, and the scope rule a browser reads most end tags by (0.2.52, O1 of Tek-958).

import { Parser, type ParserOptions } from 'htmlparser2';
import { DomHandler, type Document, type DomHandlerOptions } from 'domhandler';

/** htmlparser2's Parser, which shows each end tag to `endTag` first and skips it when that handled it. It reads the
 * name, the open elements and pops elements through three members htmlparser2 keeps private, readTagName, stack and
 * popElement, so package.json pins htmlparser2 to exactly 12.0.0 (an install never brings another version under it), and
 * test/review-1206-k10d.test.ts and test/review-1206-0252.test.ts fail when any of them stops working. */
export class EndTagParser extends Parser {
  endTag: ((name: string) => boolean) | null = null;

  override onclosetag(start: number, endIndex: number): void {
    const name = (this as unknown as { readTagName(start: number, endIndex: number): string }).readTagName(start, endIndex).toLowerCase();
    if (this.endTag !== null && this.endTag(name)) {
      // What htmlparser2's own onclosetag does with its positions for a tag it ignores.
      this.endIndex = endIndex;
      this.startIndex = endIndex + 1;
      return;
    }
    super.onclosetag(start, endIndex);
  }

  /** The names of the open elements, the innermost first, as htmlparser2 keeps them. */
  openNames(): readonly string[] {
    return (this as unknown as { stack: string[] }).stack;
  }

  /** Pops open elements until `length()` is at most `depth`, the way a matched end tag pops them. */
  popTo(depth: number, length: () => number): void {
    const pop = this as unknown as { popElement(implied: boolean): void };
    while (length() > depth) pop.popElement(true);
  }
}

// The elements that bound the scope an end tag searches in HTML ("has an element in scope"). A browser ignores an end
// tag such as </div>, </section> or </span> when one of them is open inside the element of that name; htmlparser2 pops
// through it. The MathML and SVG ones are left out: the rule is not applied while svg or math is open.
export const SCOPE_BOUNDARY_TAGS = new Set(['applet', 'caption', 'html', 'table', 'td', 'th', 'marquee', 'object', 'template']);

// The end tags of a table's structure search table scope, which only html, table and template bound: </tr> inside a
// table nested in a cell of that row is ignored, and </tr> in the cell itself closes the cell and the row.
const TABLE_SCOPE_END_TAGS = new Set(['table', 'tbody', 'thead', 'tfoot', 'tr', 'td', 'th', 'caption']);
const TABLE_SCOPE_BOUNDARY_TAGS = new Set(['html', 'table', 'template']);

// End tags a browser reads by other rules, left to htmlparser2: </template> closes without a scope check, </br> is a
// line break, </body>, </html> and </form> have rules of their own, and the select family is read inside a select only.
const OTHER_RULE_TAGS = new Set(['template', 'colgroup', 'col', 'br', 'body', 'html', 'head', 'form', 'frameset', 'select', 'option', 'optgroup']);

// A cell or a caption bounds the scope only where a browser has it open: inside a table, with nothing but rows and row
// groups between it and the table. A browser ignores the start tag of one written outside a table, as in
// "<div><td></div>", and one written inside another element in a table first closes that element, as in
// "<td><div><td></div>", while htmlparser2 opens it inside.
const TABLE_ONLY_BOUNDARY_TAGS = new Set(['caption', 'td', 'th']);
const TABLE_PATH_TAGS = new Set(['tr', 'tbody', 'thead', 'tfoot']);

/** Whether the cell or caption at `i` of `open` (innermost first) stands in a table as a browser builds it. */
function inTable(open: readonly string[], i: number): boolean {
  for (let j = i + 1; j < open.length; j++) {
    const n = open[j]!;
    if (n === 'table') return true;
    if (!TABLE_PATH_TAGS.has(n)) return false;
  }
  return false;
}

/**
 * Whether a browser ignores the end tag of `name` where htmlparser2 would pop open elements for it: an element that
 * bounds the scope (SCOPE_BOUNDARY_TAGS, ul or ol for </li>, and only TABLE_SCOPE_BOUNDARY_TAGS for the end tag of a
 * table part) is open inside the innermost open element of that name.
 * `open` is the stack of open element names, the innermost first. Up to 0.2.51 htmlparser2 popped through such an
 * element on both sides, so "<div><template></div>" ended the template and what followed it was compared although a
 * browser keeps it inside the template. The rule is a subset of a browser's: an end tag it reads as "any other end tag"
 * is also ignored where a special element such as a div or a list stands in the way, and a formatting element runs the
 * adoption agency; both are left to htmlparser2.
 */
export function scopeIgnoresEndTag(open: readonly string[], name: string): boolean {
  if (OTHER_RULE_TAGS.has(name)) return false;
  const at = open.indexOf(name);
  if (at <= 0) return false;
  for (const n of open) if (n === 'svg' || n === 'math') return false;
  const listItem = name === 'li';
  const bounds = TABLE_SCOPE_END_TAGS.has(name) ? TABLE_SCOPE_BOUNDARY_TAGS : SCOPE_BOUNDARY_TAGS;
  for (let i = 0; i < at; i++) {
    const n = open[i]!;
    if (TABLE_ONLY_BOUNDARY_TAGS.has(n) && !inTable(open, i)) continue;
    if (bounds.has(n) || (listItem && (n === 'ul' || n === 'ol'))) return true;
  }
  return false;
}

/** htmlparser2's parseDocument, with end tags read by the scope rule (scopeIgnoresEndTag). */
export function parseHtmlDocument(data: string, options: ParserOptions & DomHandlerOptions = {}): Document {
  const handler = new DomHandler(undefined, options);
  const parser = new EndTagParser(handler, options);
  parser.endTag = (name) => scopeIgnoresEndTag(parser.openNames(), name);
  parser.end(data);
  return handler.root;
}
