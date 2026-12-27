// Reads HTML into a domhandler tree with parse5, which follows the parsing algorithm of the HTML Standard step by step
// (0.3.0). Both sides of a comparison come through here: the page, and the HTML that render.ts makes of the Markdown.
//
// Up to 0.2.77 this package built the tree itself on top of htmlparser2, and the outside audit of 2026-12-26 found 55
// shapes in which that tree was not the browser's. parse5 is pinned to one exact version, because BrowserParser below
// overrides members that parse5 marks as internal.

import { Comment, Document, Element, ProcessingInstruction, Text, type ChildNode } from 'domhandler';
import { defaultTreeAdapter, html, InsertionMode as Mode, Parser, type DefaultTreeAdapterMap, type DefaultTreeAdapterTypes, type Token } from 'parse5';

/** The elements of the tree that are in the SVG or MathML namespace. */
export const FOREIGN_NODES = new WeakSet<object>();
/** The namespace of such an element: 1 for SVG, 2 for MathML. */
export const FOREIGN_NS = new WeakMap<object, number>();
/** The elements that the parser opened again. Their place is that of the original start tag, which is in front of what
 * they hold here. */
export const REOPENED_NODES = new WeakSet<object>();

/** The parse stopped because more elements were open than the caller allows. `depth` is how many were open there. */
export class ParseDepthStop extends Error {
  constructor(readonly depth: number) {
    super(`The parse stopped at nesting depth ${depth}.`);
  }
}

/** The parse stopped because the parser had opened formatting elements again more often than the limit allows. */
export class ParseReopenStop extends Error {
  constructor(readonly limit: number) {
    super(`The document leaves so many formatting elements (such as b, i, a or code) open that a browser opens them again more than ${limit} times. The comparison was not run.`);
  }
}

/** A formatting element that stays open is opened again in every later block, so a short page can ask for a tree that
 * is quadratic in its length. The limit is the length of the input, but never less than the floor, so an ordinary small
 * page with careless markup is read, and never more than the ceiling. */
const REOPEN_FLOOR = 100_000;
const REOPEN_CEILING = 1_000_000;

/** How far past the depth limit the tree may grow before the parse stops at once. A tree between the two is finished and
 * its depth reported exactly. */
const DEPTH_STOP_MARGIN = 4096;
/** How far past the depth limit the parser may still open an element again. The finished tree is nearly always too deep as
 * well. An end tag that comes later can still move the open elements out of each other and leave a tree that is less deep;
 * such a document is rejected all the same. */
const DEPTH_REOPEN_MARGIN = 8;

const $ = html.TAG_ID;
const NS = html.NS;

/** The elements the parser opens again by itself (the list of active formatting elements). */
const FORMATTING_TAGS: ReadonlySet<string> = new Set(['a', 'b', 'big', 'code', 'em', 'font', 'i', 'nobr', 's', 'small', 'strike', 'strong', 'tt', 'u']);

/** The insertion modes in which a select, an input, an option, an optgroup or an hr is not read by the rules of the body
 * or of a table. */
const OUTSIDE_BODY: ReadonlySet<Mode> = new Set([
  Mode.INITIAL, Mode.BEFORE_HTML, Mode.BEFORE_HEAD, Mode.IN_HEAD, Mode.IN_HEAD_NO_SCRIPT, Mode.AFTER_HEAD, Mode.IN_FRAMESET, Mode.AFTER_FRAMESET,
  Mode.AFTER_AFTER_FRAMESET, Mode.IN_TEMPLATE, Mode.IN_COLUMN_GROUP,
]);
/** The insertion modes whose own rule puts an <input type="hidden"> in the table and touches no open element. */
const TABLE_MODES: ReadonlySet<Mode> = new Set([Mode.IN_TABLE, Mode.IN_TABLE_BODY, Mode.IN_ROW]);

/** The insertion mode that an open element below a select sets. */
const MODE_OF: ReadonlyMap<html.TAG_ID, Mode> = new Map([
  [$.TR, Mode.IN_ROW], [$.TBODY, Mode.IN_TABLE_BODY], [$.THEAD, Mode.IN_TABLE_BODY], [$.TFOOT, Mode.IN_TABLE_BODY], [$.CAPTION, Mode.IN_CAPTION],
  [$.COLGROUP, Mode.IN_COLUMN_GROUP], [$.TABLE, Mode.IN_TABLE], [$.BODY, Mode.IN_BODY], [$.FRAMESET, Mode.IN_FRAMESET], [$.TD, Mode.IN_CELL], [$.TH, Mode.IN_CELL],
]);

type P5Element = DefaultTreeAdapterTypes.Element;
type P5Parent = DefaultTreeAdapterTypes.ParentNode;

/** What the parser and its tree adapter share during one parse. */
interface ParseState {
  /** The source offset of the start tag being read. */
  startTag: number;
  /** The number of open elements, without those that the parser added. */
  open: number;
  /** The start offset of every formatting element, by the attribute array of its start tag. The parser gives a copy it
   * opens again the array of the original, so an array seen before marks a copy. */
  origins: Map<Token.Attribute[], number>;
}

/**
 * parse5 with the rules that Chromium, Firefox and WebKit follow for select today. parse5 8.1.1 still has the insertion
 * modes "in select" and "in select in table", which drop most tags inside a select. The HTML Standard has given them up:
 * a select is an ordinary element that bounds every scope and ends at its end tag, or at a select or an input start tag.
 * The table scope of parse5 also lacks template, which the standard names.
 */
class BrowserParser extends Parser<DefaultTreeAdapterMap> {
  private modeNow: Mode = Mode.INITIAL;
  private bounded = false;
  private state!: ParseState;
  /** The open elements that the parser added without a tag in the source, such as a tbody. */
  private readonly added = new Set<P5Parent>();

  static read(source: string, state: ParseState, treeAdapter: typeof defaultTreeAdapter): DefaultTreeAdapterTypes.Document {
    const parser = new BrowserParser({ sourceCodeLocationInfo: true, scriptingEnabled: true, treeAdapter });
    parser.state = state;
    parser.readCdataInIntegrationPoints();
    parser.tokenizer.write(source, true);
    return parser.document;
  }

  static {
    // The base class declares insertionMode as a plain property, which TypeScript does not let a subclass turn into an
    // accessor. Its constructor assigns the property, so the assignment reaches this setter.
    Object.defineProperty(this.prototype, 'insertionMode', {
      get(this: BrowserParser): Mode {
        return this.modeNow;
      },
      set(this: BrowserParser, mode: Mode) {
        if (mode !== Mode.IN_SELECT && mode !== Mode.IN_SELECT_IN_TABLE) this.modeNow = mode;
      },
    });
  }

  override onItemPush(node: P5Parent, tid: number, isTop: boolean): void {
    if (this.state !== undefined) this.state.open = this.openElements.depth - this.added.size;
    super.onItemPush(node, tid, isTop);
  }

  override onItemPop(node: P5Parent, isTop: boolean): void {
    super.onItemPop(node, isTop);
    this.added.delete(node);
    this.state.open = this.openElements.depth - this.added.size;
  }

  /** The source has no tag for this element, so it is no level of nesting (nestingDepth in html.ts counts the same way). */
  override _insertFakeElement(tagName: string, tagID: html.TAG_ID): void {
    super._insertFakeElement(tagName, tagID);
    this.added.add(this.openElements.current!);
    this.state.open = this.openElements.depth - this.added.size;
  }

  /** A <![CDATA[ section is text wherever the current node is an svg or math element, and so in a mtext or a desc as well,
   * where parse5 reads it as a comment. */
  private readCdataInIntegrationPoints(): void {
    const tokenizer = this.tokenizer as unknown as { inForeignNode: boolean; _stateMarkupDeclarationOpen(cp: number): void };
    const open = tokenizer._stateMarkupDeclarationOpen;
    tokenizer._stateMarkupDeclarationOpen = (cp) => {
      const foreign = tokenizer.inForeignNode;
      tokenizer.inForeignNode = this.currentNotInHTML;
      open.call(tokenizer, cp);
      tokenizer.inForeignNode = foreign;
    };
  }

  /** Browsers read an empty system identifier as a missing one when they pick quirks mode (measured in Chromium,
   * 2026-12-06), and the standard does not. */
  override _setDocumentType(token: Token.DoctypeToken): void {
    super._setDocumentType(token);
    if (token.publicId !== null && token.systemId === '') token.systemId = null;
  }

  /** A select sets no mode: the next open element below it that sets one decides. */
  override _resetInsertionModeForSelect(selectIdx: number): void {
    const s = this.openElements;
    for (let i = s.slotBelow(selectIdx); i >= 0; i = s.slotBelow(i)) {
      if (this.treeAdapter.getNamespaceURI(s.items[i] as P5Element) !== NS.HTML) continue;
      if (s.tagIDs[i] === $.TEMPLATE) {
        this.insertionMode = this.tmplInsertionModeStack[this.tmplInsertionModeStack.length - 1]!;
        return;
      }
      const mode = MODE_OF.get(s.tagIDs[i]!);
      if (mode !== undefined) {
        this.insertionMode = mode;
        return;
      }
    }
    this.insertionMode = Mode.IN_BODY;
  }

  /** Makes select bound every scope but the table scope, and template bound the table scope. */
  private boundScopes(): void {
    if (this.bounded) return;
    this.bounded = true;
    const s = this.openElements;
    const top = (tag: html.TAG_ID): number => s.indexOfTopmost(tag);
    const inScope = s.hasInScope.bind(s);
    const inButtonScope = s.hasInButtonScope.bind(s);
    const inListItemScope = s.hasInListItemScope.bind(s);
    const headingInScope = s.hasNumberedHeaderInScope.bind(s);
    const inTableScope = s.hasInTableScope.bind(s);
    const bodyInTableScope = s.hasTableBodyContextInTableScope.bind(s);
    s.hasInScope = (tag, element) => inScope(tag, element) && (tag === $.SELECT || top($.SELECT) < (element ? s._indexOf(element) : top(tag)));
    s.hasInButtonScope = (tag) => inButtonScope(tag) && top($.SELECT) < top(tag);
    s.hasInListItemScope = (tag) => inListItemScope(tag) && top($.SELECT) < top(tag);
    s.hasNumberedHeaderInScope = () => headingInScope() && top($.SELECT) < s.indexOfTopmostOf([$.H1, $.H2, $.H3, $.H4, $.H5, $.H6]);
    s.hasInTableScope = (tag) => inTableScope(tag) && top($.TEMPLATE) < top(tag);
    s.hasTableBodyContextInTableScope = () => bodyInTableScope() && top($.TEMPLATE) < s.indexOfTopmostOf([$.TBODY, $.THEAD, $.TFOOT]);
  }

  override _processStartTag(token: Token.TagToken): void {
    this.state.startTag = token.location?.startOffset ?? 0;
    super._processStartTag(token);
  }

  override _startTagOutsideForeignContent(token: Token.TagToken): void {
    this.boundScopes();
    const tag = token.tagID;
    if ((tag === $.SELECT || tag === $.INPUT || tag === $.OPTION || tag === $.OPTGROUP || tag === $.HR) && !OUTSIDE_BODY.has(this.insertionMode)
      && this.openElements.hasInScope($.SELECT) && !(tag === $.INPUT && TABLE_MODES.has(this.insertionMode) && isHiddenInput(token))) {
      const s = this.openElements;
      if (tag === $.SELECT) {
        s.popUntilTagNamePopped($.SELECT);
        return;
      }
      if (tag === $.INPUT) s.popUntilTagNamePopped($.SELECT);
      else if (tag === $.OPTION) s.generateImpliedEndTagsWithExclusion($.OPTGROUP);
      else s.generateImpliedEndTags();
    }
    super._startTagOutsideForeignContent(token);
  }

  override _endTagOutsideForeignContent(token: Token.TagToken): void {
    this.boundScopes();
    if (token.tagID === $.SELECT && !OUTSIDE_BODY.has(this.insertionMode)) {
      const s = this.openElements;
      if (s.hasInScope($.SELECT)) {
        s.generateImpliedEndTags();
        s.popUntilTagNamePopped($.SELECT);
      }
      return;
    }
    super._endTagOutsideForeignContent(token);
  }
}

function isHiddenInput(token: Token.TagToken): boolean {
  const type = token.attrs.find((a) => a.name === 'type');
  return type !== undefined && type.value.toLowerCase() === 'hidden';
}

/** The tree adapter of one parse: the default one of parse5, with the limits that stop a parse in the middle. */
function limitedAdapter(state: ParseState, reopenLimit: number, maxDepth: number): typeof defaultTreeAdapter {
  let reopened = 0;
  return {
    ...defaultTreeAdapter,
    createElement(tagName: string, namespaceURI: html.NS, attrs: Token.Attribute[]): P5Element {
      if (state.open > maxDepth + DEPTH_STOP_MARGIN) throw new ParseDepthStop(state.open);
      if (FORMATTING_TAGS.has(tagName)) {
        if (!state.origins.has(attrs)) state.origins.set(attrs, state.startTag);
        else {
          if (state.open > maxDepth + DEPTH_REOPEN_MARGIN) throw new ParseDepthStop(state.open);
          if (++reopened > reopenLimit) throw new ParseReopenStop(reopenLimit);
        }
      }
      return defaultTreeAdapter.createElement(tagName, namespaceURI, attrs);
    },
    // A second <html> or <body> tag gives its attributes to the element that is already there. When the parser had added
    // that element itself, the tag makes it one that the source writes, so it gets the place of the tag.
    adoptAttributes(recipient: P5Element, attrs: Token.Attribute[]): void {
      defaultTreeAdapter.adoptAttributes(recipient, attrs);
      if (!recipient.sourceCodeLocation) recipient.sourceCodeLocation = { startLine: 1, startCol: 1, startOffset: state.startTag, endLine: 1, endCol: 1, endOffset: state.startTag + 1 };
    },
  };
}

/**
 * The tree of a whole document as a browser builds it with scripts on, as domhandler nodes. Every node carries its place
 * in `source` as startIndex and endIndex. An element that the parser added without a tag for it (html, head, body, tbody,
 * tr, colgroup, a p for a stray </p>) has no place: its startIndex is null. An element that the parser opened again has the place of its start tag.
 *
 * Throws ParseDepthStop when many more than `maxDepth` elements are open, and ParseReopenStop when the parser opens
 * formatting elements again more often than the limit. A tree a little deeper than maxDepth is returned whole, so the
 * caller can report its depth.
 */
export function parseHtmlDocument(source: string, maxDepth = Number.POSITIVE_INFINITY): Document {
  // A byte order mark in front of the page is no text. A space keeps every offset, and white space there is nothing.
  const data = source.charCodeAt(0) === 0xfeff ? ` ${source.slice(1)}` : source;
  const state: ParseState = { startTag: 0, open: 0, origins: new Map() };
  const reopenLimit = Math.min(REOPEN_CEILING, Math.max(REOPEN_FLOOR, data.length + 64));
  const tree = BrowserParser.read(data, state, limitedAdapter(state, reopenLimit, maxDepth));
  const root = new Document([]);
  root.startIndex = 0;
  root.endIndex = data.length;
  const stack: Array<[P5Parent, Document | Element]> = [[tree, root]];
  while (stack.length > 0) {
    const [from, to] = stack.pop()!;
    // The children of a template are in a fragment of their own.
    const source = 'content' in from ? from.content : from;
    let prev: ChildNode | null = null;
    for (const node of source.childNodes) {
      let made: ChildNode;
      const loc = node.sourceCodeLocation ?? null;
      let start = loc ? loc.startOffset : null;
      if ('tagName' in node) {
        const attribs: Record<string, string> = {};
        for (const a of node.attrs) attribs[(a.prefix ? `${a.prefix}:` : '') + a.name.toLowerCase()] = a.value;
        const name = node.tagName.toLowerCase();
        const element = new Element(name, attribs, []);
        if (node.namespaceURI === NS.SVG || node.namespaceURI === NS.MATHML) {
          FOREIGN_NODES.add(element);
          FOREIGN_NS.set(element, node.namespaceURI === NS.SVG ? 1 : 2);
        }
        if (start === null && state.origins.has(node.attrs)) {
          start = state.origins.get(node.attrs)!;
          REOPENED_NODES.add(element);
        }
        stack.push([node, element]);
        made = element;
      } else if ('value' in node) made = new Text(node.value);
      else if ('data' in node) made = new Comment(node.data);
      else made = new ProcessingInstruction('!doctype', `!doctype ${node.name}`);
      made.startIndex = start;
      made.endIndex = loc ? loc.endOffset - 1 : null;
      made.parent = to;
      made.prev = prev;
      if (prev !== null) prev.next = made;
      prev = made;
      to.children.push(made);
    }
    // The parse5 tree is not read again, so its lists can go while this one grows.
    source.childNodes = [];
  }
  return root;
}
