// The end tag hook both sides parse with, and the scope rule a browser reads most end tags by (0.2.52, O1 of Tek-958).

import { Parser, type ParserOptions } from 'htmlparser2';
import { DomHandler, type Document, type DomHandlerOptions } from 'domhandler';

/** htmlparser2's Parser, which shows each end tag to `endTag` first and skips it when that handled it. It reads the
 * name, the open elements and pops elements through three members htmlparser2 keeps private, readTagName, stack and
 * popElement, so package.json pins htmlparser2 to exactly 12.0.0 (an install never brings another version under it), and
 * test/review-1206-k10d.test.ts and test/review-1206-0252.test.ts fail when any of them stops working. */
export class EndTagParser extends Parser {
  endTag: ((name: string) => boolean) | null = null;

  /** Whether a table's start tags close open elements the way a browser does (tableStartPops, 0.2.53). */
  tableStarts = true;

  /** Whether the start tag of a table part outside any table is dropped, as a browser ignores it (strayTablePart,
   * 0.2.53). Only where the parser sees the whole document or every element still open: a raw HTML block read on its
   * own may sit in a table that an earlier block opened. */
  dropStrayParts = false;

  override onopentagname(start: number, endIndex: number): void {
    if (this.tableStarts) {
      const self = this as unknown as { readTagName(start: number, endIndex: number): string; stack: string[]; popElement(implied: boolean): void };
      const name = self.readTagName(start, endIndex).toLowerCase();
      if (this.dropStrayParts && strayTablePart(self.stack, name)) {
        // What htmlparser2 does with a second <form>: with no tag name read, the attributes, the end of the tag and a
        // self-closing slash are dropped with it, and what the tag held goes to the element around it.
        this.endIndex = endIndex;
        return;
      }
      const pops = TABLE_START_TAGS.has(name) ? tableStartPops(self.stack, name) : null;
      const blockPops = pops === null ? blockStartPops(self.stack, name) : null;
      if (blockPops !== null) {
        // The paragraph a browser closes for this start tag, with what is open inside it; htmlparser2 then reads the
        // tag as usual, so a <li> still closes an open li the way it already did.
        this.endIndex = endIndex;
        for (let i = 0; i < blockPops; i++) self.popElement(true);
      }
      if (pops !== null) {
        // The elements a browser closes get the end position htmlparser2 gives the ones it closes for a start tag.
        this.endIndex = endIndex;
        for (let i = 0; i < pops; i++) self.popElement(true);
        // htmlparser2 then closes elements of its own for some of these tags (a <td> start tag closes an open thead, a
        // <table> start tag a p); the browser's rule above has already done what the browser does, so a placeholder
        // stands on top of the stack while htmlparser2 reads the tag, and is taken out after.
        self.stack.unshift(PLACEHOLDER);
        try {
          super.onopentagname(start, endIndex);
        } finally {
          const at = self.stack.indexOf(PLACEHOLDER);
          if (at !== -1) self.stack.splice(at, 1);
        }
        return;
      }
    }
    super.onopentagname(start, endIndex);
  }

  override onclosetag(start: number, endIndex: number): void {
    const name = (this as unknown as { readTagName(start: number, endIndex: number): string }).readTagName(start, endIndex).toLowerCase();
    const implied = this.tableStarts ? impliedEndPops(this.openNames(), name) : null;
    if (implied !== null) {
      const pop = this as unknown as { popElement(implied: boolean): void };
      this.endIndex = endIndex;
      for (let i = 0; i < implied; i++) pop.popElement(true);
      this.startIndex = endIndex + 1;
      return;
    }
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

// The start tags a browser reads by the table insertion modes, and the name that stands on htmlparser2's stack while it
// reads one of them (EndTagParser.onopentagname). No element can have that name: it holds a space.
const TABLE_START_TAGS = new Set(['caption', 'colgroup', 'col', 'tbody', 'thead', 'tfoot', 'tr', 'td', 'th', 'table']);
const PLACEHOLDER = ' table start';

// Start tags that close an open p in a browser when one is in button scope (the "in body" insertion mode of HTML).
// htmlparser2 closes a p for some of them, and only while the p is the innermost element. <form> is left out: a
// browser ignores a second form start tag, and htmlparser2 reads that case by a rule of its own.
const P_CLOSING_TAGS = new Set([
  'address', 'article', 'aside', 'blockquote', 'center', 'details', 'dialog', 'dir', 'div', 'dl', 'fieldset',
  'figcaption', 'figure', 'footer', 'header', 'hgroup', 'main', 'menu', 'nav', 'ol', 'p', 'search', 'section',
  'summary', 'ul', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'listing', 'li', 'dd', 'dt', 'plaintext', 'table', 'hr',
  'xmp',
]);

// The formatting elements a browser opens again inside the next element after it closed them with the paragraph. With
// one of them open inside the paragraph, the tool leaves the paragraph open, as htmlparser2 does, because closing it
// would also drop the formatting element and its attributes from what follows.
const FORMATTING_TAGS = new Set(['a', 'b', 'big', 'code', 'em', 'font', 'i', 'nobr', 's', 'small', 'strike', 'strong', 'tt', 'u']);

/** How many elements a browser pops for the start tag `name` of an element that closes an open paragraph, other than
 * <table> (tableStartPops): the paragraph in button scope with every element open inside it, as in "<p>a<li>" or
 * "<p>a<span><div>". null where the rule is not applied: another name, svg or math open, no paragraph in button scope,
 * or a formatting element, another element that closes a paragraph, a form, a select or a template open inside it
 * (paragraphStop). */
export function blockStartPops(open: readonly string[], name: string): number | null {
  if (name === 'table' || !P_CLOSING_TAGS.has(name)) return null;
  for (const n of open) if (n === 'svg' || n === 'math') return null;
  for (let i = 0; i < open.length; i++) {
    const n = open[i]!;
    if (n === 'p') return i + 1;
    if (paragraphStop(n)) return null;
    if (TABLE_ONLY_BOUNDARY_TAGS.has(n) && !inTable(open, i)) continue;
    if (n === 'button' || SCOPE_BOUNDARY_TAGS.has(n)) return null;
  }
  return null;
}

/** An element open inside a paragraph that keeps the paragraph rules away from it. A browser closed the paragraph when
 * an element of P_CLOSING_TAGS or a form started; it reopens a formatting element after it, so closing the paragraph
 * would drop that element from what follows, as in "<p>a<b hidden>b<table></table>x", where x stays hidden; and inside
 * a select or a template other rules read the tag. */
function paragraphStop(n: string): boolean {
  return FORMATTING_TAGS.has(n) || P_CLOSING_TAGS.has(n) || n === 'form' || n === 'select' || n === 'template';
}

type TableMode = 'body' | 'table' | 'group' | 'row' | 'cell' | 'caption' | 'colgroup';

/** The insertion mode a browser is in for the stack `open` (innermost first) with its first `from` elements popped,
 * and the index of the element that sets it, the way a browser resets the mode from its stack. A cell, row, row group,
 * caption or column group that htmlparser2 opened outside a table (inTable) is passed over, as a browser never opened
 * it. null where a template or a select sets the mode, which this rule leaves to htmlparser2. */
function tableModeAt(open: readonly string[], from: number): { mode: TableMode; at: number } | null {
  for (let i = from; i < open.length; i++) {
    const n = open[i]!;
    if (n === 'template' || n === 'select') return null;
    if (n === 'table') return { mode: 'table', at: i };
    if (n === 'html' || n === 'body') return { mode: 'body', at: i };
    if (!inTable(open, i)) continue;
    if (n === 'td' || n === 'th') return { mode: 'cell', at: i };
    if (n === 'tr') return { mode: 'row', at: i };
    if (n === 'tbody' || n === 'thead' || n === 'tfoot') return { mode: 'group', at: i };
    if (n === 'caption') return { mode: 'caption', at: i };
    if (n === 'colgroup') return { mode: 'colgroup', at: i };
  }
  return { mode: 'body', at: open.length };
}

/** How many elements a browser pops for a <table> start tag read in body: the paragraph it closes when one is open in
 * button scope, with every element open inside it, counted from the first `from` elements already popped. A page in
 * quirks mode keeps the paragraph open; the tool reads every page as one with a doctype. With an element of
 * paragraphStop open inside the paragraph none is popped, as in "<p>a<li hidden><table>", where a browser closed the
 * paragraph at the <li>, and in "<p>a<b hidden><table>", where it opens the b again after the table. */
function paragraphPops(open: readonly string[], from: number): number {
  for (let i = from; i < open.length; i++) {
    const n = open[i]!;
    if (n === 'p') return i + 1;
    if (paragraphStop(n)) break;
    if (TABLE_ONLY_BOUNDARY_TAGS.has(n) && !inTable(open, i)) continue;
    if (n === 'button' || SCOPE_BOUNDARY_TAGS.has(n)) break;
  }
  return from;
}

/**
 * How many open elements a browser closes before it inserts the start tag `name` of a table part or a table, or null
 * where the rule leaves the tag to htmlparser2. `open` is the stack of open element names, the innermost first.
 * A browser reads these tags by the insertion mode the innermost table part sets, and closes back to it: a row or cell
 * start tag closes an element written directly in a table, a row group or a row, which stands in front of the table; a
 * row, cell or row group start tag in a cell closes the cell with everything open in it; one in a caption closes the
 * caption; a <table> start tag directly in a table part ends the open table; and a <table> start tag in body closes an
 * open paragraph in button scope, with an inline element such as span open in it. htmlparser2 closes only the innermost
 * element and only some of these, so up to 0.2.52 "<table><div hidden><tr><td>x" kept x inside the hidden div.
 * A start tag of a table part outside any table, which a browser ignores, is left to htmlparser2, and so is everything
 * while svg or math is open.
 */
export function tableStartPops(open: readonly string[], name: string): number | null {
  for (const n of open) if (n === 'svg' || n === 'math') return null;
  let pops = 0;
  for (;;) {
    const m = tableModeAt(open, pops);
    if (m === null) return pops > 0 ? pops : null;
    const before = pops;
    switch (m.mode) {
      case 'body':
        if (name === 'table') return paragraphPops(open, pops);
        return pops > 0 ? pops : null;
      case 'table':
        if (name !== 'table') return m.at;
        pops = m.at + 1;
        break;
      case 'group':
        if (name === 'tr' || name === 'td' || name === 'th') return m.at;
        pops = name === 'table' ? open.indexOf('table', m.at) + 1 : m.at + 1;
        break;
      case 'row':
        if (name === 'td' || name === 'th') return m.at;
        pops = name === 'table' ? open.indexOf('table', m.at) + 1 : m.at + 1;
        break;
      case 'cell':
      case 'caption':
        if (name === 'table') return paragraphPops(open, pops);
        pops = m.at + 1;
        break;
      case 'colgroup':
        if (name === 'col') return m.at;
        pops = m.at + 1;
        break;
    }
    if (pops <= before) return before > 0 ? before : null;
  }
}

/** Whether a browser ignores the start tag `name` of a table part (a row, cell, row group, caption, column or column
 * group) because no table is open to hold it (tableModeAt reads body). `open` is the stack of open element names, the
 * innermost first. htmlparser2 opens it, so up to 0.2.52 "<div><tr hidden>x" hid x, and the stray row could take a
 * closing tag such as </div> meant for an element around it. */
export function strayTablePart(open: readonly string[], name: string): boolean {
  if (name === 'table' || !TABLE_START_TAGS.has(name)) return false;
  for (const n of open) if (n === 'svg' || n === 'math') return false;
  return tableModeAt(open, 0)?.mode === 'body';
}

/**
 * How many open elements a browser pops for </tr> or </tbody> when no element of that name is open in table scope but
 * the browser opened one itself: it gives a cell written directly in a table or a row group a row, and a cell or row
 * written directly in a table a row group. </tr> then closes the cell with everything open in it, and </tbody> closes
 * the cell and the row as well. null where no such element is implied or the tag has one of its own, which htmlparser2
 * and the scope rule read. Up to 0.2.52 "<table hidden><td>x</tr>y" kept y in the hidden cell.
 */
export function impliedEndPops(open: readonly string[], name: string): number | null {
  if (name !== 'tr' && name !== 'tbody') return null;
  for (const n of open) if (n === 'svg' || n === 'math') return null;
  const m = tableModeAt(open, 0);
  if (m === null || (m.mode !== 'cell' && (m.mode !== 'row' || name !== 'tbody'))) return null;
  for (const n of open) {
    if (n === name) return null;
    if (TABLE_SCOPE_BOUNDARY_TAGS.has(n)) break;
  }
  const table = open.indexOf('table', m.at);
  if (table < 0) return null;
  if (name === 'tr') return m.at + 1;
  for (let i = m.at + 1; i < table; i++) if (open[i] === 'thead' || open[i] === 'tfoot') return null;
  return table;
}

/** htmlparser2's parseDocument, with end tags read by the scope rule (scopeIgnoresEndTag) and table start tags by the
 * table rule (tableStartPops); with `dropStrayParts`, a table part's start tag outside a table is dropped
 * (strayTablePart). */
export function parseHtmlDocument(data: string, options: ParserOptions & DomHandlerOptions = {}, dropStrayParts = false): Document {
  const handler = new DomHandler(undefined, options);
  const parser = new EndTagParser(handler, options);
  parser.dropStrayParts = dropStrayParts;
  parser.endTag = (name) => scopeIgnoresEndTag(parser.openNames(), name);
  parser.end(data);
  return handler.root;
}
