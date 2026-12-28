// Writes a parsed Markdown document (an mdast tree) as the HTML that CommonMark and GFM define for it, and remembers
// where each part came from (0.3.0). The HTML is then read by the same parser and the same extraction as the page
// (html.ts), so raw HTML in the Markdown has the effect it has in a browser, across blocks as well as inside one.
//
// The output follows micromark's own compiler tag by tag and line break by line break, with these differences: a link
// has an empty href and its target stands in linkTargets, an image has only its alt text, a footnote is left out
// (markdown.ts reports it), and what the comparison never reads is not written: link titles, the alignment of a table
// cell and the language of a code block. test/render.test.ts compares the two outputs.

import type { ListItem, Nodes, Parent, PhrasingContent, RootContent, Table } from 'mdast';
import type { fromMarkdown } from 'mdast-util-from-markdown';

/** The tree of a Markdown document and its parts. Named through the parser, so the published types import no package that
 * is only a development dependency here. */
export type Root = ReturnType<typeof fromMarkdown>;
export type Footnote = Extract<Root['children'][number], { type: 'footnoteDefinition' }>;

/** A raw HTML block of the Markdown in the rendered HTML, with what the extraction read from it. */
export interface RawBlock {
  /** The offsets of the block in the rendered HTML. */
  start: number;
  end: number;
  /** The source line it starts on. */
  line: number | undefined;
  /** How many blocks of the comparison start in it (counted by html.ts). */
  blocks: number;
  /** The visible pieces of text that start in it (collected by html.ts). */
  texts: string[];
}

/** A stretch of the rendered HTML, up to the next one, that stands on one line of the Markdown. */
interface Stretch {
  start: number;
  line: number | undefined;
  /** The stretch repeats the lines of the source, as raw HTML does. */
  raw: boolean;
}

/** Rendered Markdown: the HTML and the way back to the source. */
export interface Rendered {
  html: string;
  stretches: Stretch[];
  raws: RawBlock[];
  /** The target of every Markdown link, as the Markdown writes it, by the start offset of its <a>. A thousand references
   * to one long definition share one string here, where the HTML would repeat it a thousand times. */
  linkTargets: ReadonlyMap<number, string>;
  /** The start offsets of the links whose text and target a report masks (Link.masked). */
  maskedLinks: ReadonlySet<number>;
  /** The start offsets of the literal autolinks: the addresses that GFM links in running text. */
  literalLinks: ReadonlySet<number>;
  /** The start offsets of elements that do not count as a level of nesting: the <code> of a code block, which is one node
   * in the Markdown and two elements in the HTML. */
  uncounted: ReadonlySet<number>;
  /** The footnote definitions, each at the start offset of the empty comment that stands in its place. */
  footnotes: ReadonlyMap<number, Footnote>;
  /** The offsets of the footnotes that a browser would show, had the footnote been text (filled by html.ts). */
  shownFootnotes: Set<number>;
}

export interface RenderHooks {
  /** Whether a report masks the link (a literal autolink that GFM found inside a hidden part of an address). */
  isMasked(node: object): boolean;
  /** Whether the link is a literal autolink. */
  isLiteral?(node: object): boolean;
}

/** The Markdown leaves out more table cells than the limit. */
export class TableFillStop extends Error {
  constructor() {
    super(`The tables of the Markdown leave out more than ${MAX_FILLED_CELLS} cells at the ends of their rows. The comparison was not run.`);
  }
}

/** GFM fills every short row of a table up to the width of its header, so a wide header over many short rows asks for a
 * tree that is quadratic in the length of the Markdown. */
const MAX_FILLED_CELLS = 1_000_000;

/** The body tag keeps a <frameset> or a <head> in the Markdown from starting a document of its own. */
const PROLOGUE = '<!doctype html><body>';

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
function escape(text: string): string {
  return text.replace(/[&<>"]/g, (c) => ESCAPES[c]!);
}

const PHRASING_TAGS: Record<string, string> = { emphasis: 'em', strong: 'strong', delete: 'del' };

export function renderMarkdown(tree: Root, definitions: ReadonlyMap<string, { url: string }>, hooks: RenderHooks): Rendered {
  // The pieces of the output, their length together, and whether a block may start without a line break in front of it.
  const parts: string[] = [PROLOGUE];
  let length = PROLOGUE.length;
  let endsInBreak = true;
  const write = (text: string): void => {
    if (text === '') return;
    parts.push(text);
    length += text.length;
    endsInBreak = text.charCodeAt(text.length - 1) === 10;
  };
  const stretches: Stretch[] = [{ start: 0, line: undefined, raw: false }];
  const raws: RawBlock[] = [];
  const linkTargets = new Map<number, string>();
  const maskedLinks = new Set<number>();
  const literalLinks = new Set<number>();
  const footnotes = new Map<number, Footnote>();
  let filledCells = 0;
  const uncounted = new Set<number>();

  /** A line break unless the output already ends in one. */
  const lineBreak = (): void => {
    if (!endsInBreak) write('\n');
  };
  const at = (node: Nodes, raw = false): void => {
    const line = node.position?.start.line;
    const last = stretches[stretches.length - 1]!;
    if (last.line !== line || last.raw || raw) stretches.push({ start: length, line, raw });
  };

  const phrasing = (nodes: readonly PhrasingContent[]): void => {
    for (const node of nodes) inline(node);
  };

  const link = (node: Parent & Nodes, url: string): void => {
    if (hooks.isMasked(node)) maskedLinks.add(length);
    if (hooks.isLiteral?.(node)) literalLinks.add(length);
    linkTargets.set(length, url);
    write('<a href="">');
    phrasing(node.children as PhrasingContent[]);
    write('</a>');
  };

  const inline = (node: PhrasingContent): void => {
    switch (node.type) {
      case 'text':
        write(escape(node.value));
        return;
      case 'inlineCode':
        write(`<code>${escape(node.value)}</code>`);
        return;
      case 'html':
        write(node.value);
        return;
      case 'break':
        write('<br>\n');
        return;
      case 'image':
      case 'imageReference':
        write(`<img alt="${escape(node.alt ?? '')}">`);
        return;
      case 'link':
        link(node, node.url);
        return;
      case 'linkReference': {
        const definition = definitions.get(node.identifier);
        // micromark makes a reference only where there is a definition.
        if (definition) link(node, definition.url);
        else {
          write('[');
          phrasing(node.children);
          write(']');
        }
        return;
      }
      case 'footnoteReference':
        return;
      default: {
        const tag = PHRASING_TAGS[node.type];
        if (tag !== undefined && 'children' in node) {
          write(`<${tag}>`);
          phrasing(node.children);
          write(`</${tag}>`);
        }
      }
    }
  };

  const table = (node: Table): void => {
    const columns = node.align?.length ?? node.children[0]?.children.length ?? 0;
    write('<table>\n');
    node.children.forEach((row, r) => {
      if (r === 0) write('<thead>\n');
      else if (r === 1) write('<tbody>\n');
      at(row);
      write('<tr>\n');
      const tag = r === 0 ? 'th' : 'td';
      // GFM fills a short row with empty cells and leaves out the cells past the last column.
      filledCells += Math.max(0, columns - row.children.length);
      if (filledCells > MAX_FILLED_CELLS) throw new TableFillStop();
      for (let c = 0; c < columns; c++) {
        write(`<${tag}>`);
        phrasing(row.children[c]?.children ?? []);
        write(`</${tag}>\n`);
      }
      write('</tr>\n');
      if (r === 0) write('</thead>\n');
    });
    if (node.children.length > 1) write('</tbody>\n');
    write('</table>');
  };

  const listItem = (item: ListItem, loose: boolean): void => {
    lineBreak();
    at(item);
    write('<li>');
    item.children.forEach((child, i) => {
      const box = i === 0 && typeof item.checked === 'boolean' ? `<input type="checkbox" disabled${item.checked ? ' checked' : ''}> ` : '';
      if (child.type === 'paragraph') {
        // A paragraph in a tight list is written without its tags.
        if (loose) lineBreak();
        else if (i > 0) lineBreak();
        at(child);
        write((loose ? '<p>' : '') + box);
        phrasing(child.children);
        if (loose) write('</p>');
      } else {
        write(box);
        flow(child);
      }
    });
    if (item.children.length > 0 && (loose || item.children[item.children.length - 1]!.type !== 'paragraph')) lineBreak();
    write('</li>');
  };

  const flow = (node: RootContent): void => {
    switch (node.type) {
      case 'definition':
      case 'yaml':
        return;
      case 'footnoteDefinition':
        // The comment tells html.ts where the footnote stood, so it can see whether that place is hidden.
        footnotes.set(length, node);
        write('<!---->');
        return;
      default:
    }
    lineBreak();
    at(node, node.type === 'html');
    switch (node.type) {
      case 'paragraph':
        write('<p>');
        phrasing(node.children);
        write('</p>');
        break;
      case 'heading':
        write(`<h${node.depth}>`);
        phrasing(node.children);
        write(`</h${node.depth}>`);
        break;
      case 'code':
        write('<pre>');
        uncounted.add(length);
        write(`<code>${escape(node.value)}${node.value === '' ? '' : '\n'}</code></pre>`);
        break;
      case 'thematicBreak':
        write('<hr>');
        break;
      case 'html': {
        const start = length;
        write(node.value);
        raws.push({ start, end: length, line: node.position?.start.line, blocks: 0, texts: [] });
        break;
      }
      case 'blockquote':
        write('<blockquote>\n');
        for (const child of node.children) flow(child);
        lineBreak();
        write('</blockquote>');
        break;
      case 'list': {
        const tag = node.ordered === true ? 'ol' : 'ul';
        const start = node.ordered === true && typeof node.start === 'number' && node.start !== 1 ? ` start="${node.start}"` : '';
        // Every item of a loose list has its paragraphs in tags: one that is spread, or that has a spread item.
        const loose = node.spread === true || node.children.some((item) => item.spread === true);
        write(`<${tag}${start}>`);
        for (const item of node.children) listItem(item, loose);
        lineBreak();
        write(`</${tag}>`);
        break;
      }
      case 'table':
        table(node);
        break;
      default:
    }
    lineBreak();
  };

  for (const node of tree.children) flow(node);
  return { html: parts.join(''), stretches, raws, linkTargets, maskedLinks, literalLinks, uncounted, footnotes, shownFootnotes: new Set() };
}
