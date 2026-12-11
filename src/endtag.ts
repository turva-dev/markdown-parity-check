// The tree builder rules both sides parse with: the end tag hook, the scope rule a browser reads most end tags by
// (0.2.52, O1 of Tek-958), the table and paragraph start tag rules (0.2.53, Tek-960), and the list of active formatting
// elements with its reconstruction and the adoption agency algorithm (0.2.54, Tek-961).

import { Parser, type ParserOptions } from 'htmlparser2';
import { DomHandler, Element, type ChildNode, type Document, type DomHandlerOptions, type ParentNode } from 'domhandler';

/** What the parser needs from the handler it feeds to move elements the way the adoption agency algorithm does and to
 * open the elements a browser opens again. The DOM handler (TreeHandler) moves real nodes; the wrapper tracker of
 * markdown.ts keeps only the stack. Nodes are the handler's own objects. */
export interface TreeOps {
  /** The node of the element the handler opened last, through onopentag. */
  opened(): unknown;
  /** A new element that is not in the tree and not open. */
  create(name: string, attribs: Record<string, string>): unknown;
  /** Moves `node` with what it holds to the end of `parent`. */
  append(node: unknown, parent: unknown): void;
  /** Moves every child of `from` to the end of `to`. */
  moveChildren(from: unknown, to: unknown): void;
  /** The node `node` sits in, where the tree can say: the adoption agency's common ancestor when nothing is open
   * outside the formatting element, as in a parse without html and body. */
  parentOf?(node: unknown): unknown;
  /** The handler's open elements are now `nodes`, the outermost first. */
  restack(nodes: unknown[]): void;
  /** `node` left the stack from under `inner` (the open elements opened inside it, the outermost first), which stay
   * inside it in the tree: a </form> that is not the current node's. */
  detached?(node: unknown, inner: unknown[]): void;
  /** Updates the open-wrapper depths of active Markdown containers after multi-round adoption (EndTagParser.adoptWithContainers). */
  setContainerDepths?(depths: number[]): void;
  /** `node` was removed from the stack by adoption from around `innerWrappers` and `innerContainerIndices` (0-based into active containers). */
  liftedNode?(node: unknown, innerWrappers: unknown[], innerContainerIndices: number[]): void;
}

/** An element the parser holds open, in step with htmlparser2's own stack of names. */
interface Open {
  name: string;
  attribs: Record<string, string>;
  node: unknown;
  /** An element in the SVG or MathML namespace: svg, math, or one opened inside them outside an integration point. */
  foreign: boolean;
  /** Its namespace, as htmlparser2 numbers the foreign contexts: 1 SVG, 2 MathML, 0 or missing HTML. */
  ns?: number;
  /** Its entry in the list of active formatting elements while it is in that list. */
  entry: Entry | null;
  /** Opening it put a marker on that list (a cell, a caption, applet, marquee, object, template). */
  marker: boolean;
  /** htmlparser2 has pushed its name and the handler has not opened it yet (between emitOpenTag and endOpenTag). */
  pending?: boolean;
  /** The handler pushed a MathML foreign context for it (an mglyph or malignmark in a MathML text integration point),
   * which it takes off again when the element is popped. */
  context?: boolean;
  /** An svg opened directly in a MathML element, or a math directly in an SVG element, with no integration point between:
   * a browser makes it an element of the namespace around it, where this parser reads it as a namespace of its own. */
  mixed?: boolean;
  /** The namespace a browser gives it (1 SVG, 2 MathML, 0 HTML), which differs from `ns` inside a `mixed` element: there
   * every element is in the namespace around, whatever its name, up to an integration point of that namespace. */
  bns?: number;
  /** It is an integration point in the namespace a browser gives it. */
  bpoint?: boolean;
  /** Opened as a font element inside svg or math; breaks out to HTML if color, face or size is read on it. */
  fontForeign?: boolean;
  /** Opened in foreign content under a name htmlparser2 treats as an HTML void element (e.g. <math><input>). */
  foreignVoid?: boolean;
  /** Start index captured at emitOpenTag for foreignVoid elements so endOpenTag restores startIndex without void close. */
  openStart?: number;
  /** O(1) bottom-up stack summaries maintained at push, font breakout, annotation-xml update, and restack. */
  sDepth?: number;
  sBname?: string;
  sMixed?: boolean;
  sHtmlTemplate?: boolean;
  sFormTemplate?: boolean;
  sInTable?: boolean;
  sTableHeadOrFoot?: boolean;
  sTableNoTpl?: boolean;
  sIntState?: 0 | 1 | 2;
  sMode?: TableMode | 'select' | null;
  sModeAt?: number;
  sStrayNull?: boolean;
  sForeignDepth?: number;
  sTableDepth?: number;
  sTrBeforeTable?: boolean;
  sTbodyBeforeTable?: boolean;
  sPDepth?: number;
}

/** An entry of the list of active formatting elements: the start tag a browser opens again, and the element it opened
 * for it when that element is still open. */
interface Entry {
  name: string;
  attribs: Record<string, string>;
  /** The name with the attributes, for the rule that keeps at most three equal entries after the last marker. */
  key: string;
  open: Open | null;
  /** The count of entries by key after the marker this entry follows, kept so that a push need not scan the list. */
  scope: Map<string, number>;
}

const MARKER = 'marker' as const;
type Item = Entry | typeof MARKER;

/** A start tag a browser reopens: its name and attributes. */
export interface Reopen {
  name: string;
  attribs: Record<string, string>;
}

/** A parse whose open elements grow past the cap is rejected by the caller's depth check anyway (every open element is
 * inside the one before it), so the parser stops opening clones and moving elements there and keeps the work linear.
 * Callers pass their own limit with a margin; this default is for a parse with no limit of its own. */
const DEFAULT_DEPTH_CAP = 4096;

/** htmlparser2's Parser with the browser's tree builder rules where htmlparser2 differs in what an element holds. It
 * reads the name, the open elements and pops elements through members htmlparser2 keeps private (readTagName, stack,
 * popElement, emitOpenTag, endOpenTag, closeCurrentTag, cbs, attribs, foreignContext), so package.json pins
 * htmlparser2 to exactly 12.0.0, and test/review-1206-k10d.test.ts, test/review-1206-0252.test.ts and
 * test/review-1206-0254.test.ts fail when any of them stops working. */
export class EndTagParser extends Parser {
  endTag: ((name: string) => boolean) | null = null;

  /** Whether a table's start tags close open elements the way a browser does (tableStartPops, 0.2.53), and the other
   * start and end tag rules of this class apply. */
  tableStarts = true;

  /** Whether the start tag of a table part outside any table is dropped, as a browser ignores it (strayTablePart,
   * 0.2.53). Only where the parser sees the whole document or every element still open: a raw HTML block read on its
   * own may sit in a table that an earlier block opened. */
  dropStrayParts = false;

  /** Whether a doctype decides quirks mode (a whole page; 0.2.54). A page without one, or with a doctype a browser
   * reads in quirks mode, keeps an open paragraph open at a <table> start tag. */
  detectQuirks = false;

  /** The page is read in quirks mode. */
  quirks = false;

  /** The adoption agency may move the element at this index of the open elements (the outermost is 0) and what is
   * open inside it; markdown.ts says no where a Markdown container started inside it. */
  adoptable: ((index: number) => boolean) | null = null;

  /** Above this many open elements the caller's depth check rejects the parse, so no element is reopened or moved. */
  depthCap = DEFAULT_DEPTH_CAP;

  /** The parse stops with ParseDepthStop once the tree is deeper than this and no later step can make it shallower
   * (checkDepth). Off unless the caller sets it. */
  stopDepth = Number.POSITIVE_INFINITY;

  /** The caller's depth limit itself (0.2.55). Where a reconstruction of the active formatting elements is cut by
   * depthCap, the tree is already deeper than the limit; if checkDepth proves that no later step can make it shallower
   * than the limit, the parse stops there (ParseDepthStop) instead of cutting the same reconstruction at every later
   * start tag, which made "<p><b i=1>t<p><b i=2>t" and the like take time in proportion to the input times the limit.
   * Off unless the caller sets it. */
  cutStopDepth = Number.POSITIVE_INFINITY;

  private tree: TreeOps | null;
  private readonly opens: Open[] = [];
  private afe: Item[] = [];
  /** How many entries of each key are on the list after its last marker, and the counts saved under each marker. */
  private scope = new Map<string, number>();
  private scopes: Map<string, number>[] = [];
  private seenContent = false;
  private popsInCall = 0;
  private clonesLeft = 0;
  // The browser's form element pointer: the form opened last with no template open, until a </form>.
  private formPointer: Open | null = null;
  // The end tag htmlparser2 is reading, while it pops for it (closed).
  private endName: string | null = null;
  // A form start tag read in a table: the form closes as soon as it is open.
  private formInTable = false;
  // The open p elements, and the open svg and math elements, on htmlparser2's stack (counted).
  private pOpen = 0;
  private foreignRoots = 0;
  /** How many open elements are `mixed` (Open.mixed), so that the rules that read them skip their stack walk when none is. */
  private mixedRoots = 0;

  constructor(cbs: ConstructorParameters<typeof Parser>[0], options?: ParserOptions, tree?: TreeOps) {
    super(cbs, options);
    this.tree = tree ?? null;
    // htmlparser2 calls these through `this`, so instance properties stand in for its private methods.
    const self = this as unknown as Internals;
    const popElement = self.popElement;
    self.popElement = (implied: boolean) => {
      this.popsInCall++;
      this.counted(self.stack[0], -1);
      const open = this.opens.shift();
      popElement.call(this, implied);
      if (open?.context === true) self.foreignContext.shift();
      if (open?.mixed === true) this.mixedRoots--;
      if (open !== undefined) this.closed(open);
    };
    const emitOpenTag = self.emitOpenTag;
    self.emitOpenTag = (name: string) => {
      const before = self.stack.length;
      const openStart = this.startIndex;
      const foreignVoid = this.tableStarts && this.foreignRoots > 0 && HTML_VOID_TAGS.has(name) && this.inForeign();
      this.popsInCall = 0;
      emitOpenTag.call(this, name);
      if (foreignVoid && self.tagname === name) self.stack.unshift(name);
      if (self.stack.length === before - this.popsInCall + 1 && self.stack[0] === name) {
        const below = this.realTop();
        if (this.foreignRoots === 0 && name !== 'svg' && name !== 'math') {
          if (
            below !== undefined
            && below.sMode === 'body'
            && below.sInTable === false
            && below.sTableNoTpl === false
            && below.sMixed === false
            && (below.sForeignDepth ?? -1) < 0
            && below.sIntState === 0
            && below.sStrayNull === false
            && !SUMMARY_COMPLEX_HTML_TAGS.has(name)
          ) {
            const depth = below.sDepth! + 1;
            const open: Open = {
              name, attribs: EMPTY_ATTRIBS, node: null, foreign: false, ns: 0, entry: null, marker: false,
              pending: true, context: undefined, mixed: undefined, bns: 0, bpoint: false,
              fontForeign: undefined, foreignVoid: undefined, openStart: undefined,
              sDepth: depth, sBname: name, sMixed: false,
              sHtmlTemplate: below.sHtmlTemplate, sFormTemplate: below.sFormTemplate,
              sInTable: false, sTableHeadOrFoot: false, sTableNoTpl: false, sIntState: 0,
              sMode: 'body', sModeAt: below.sModeAt, sStrayNull: false,
              sForeignDepth: -1, sTableDepth: below.sTableDepth,
              sTrBeforeTable: below.sTrBeforeTable, sTbodyBeforeTable: below.sTbodyBeforeTable,
              sPDepth: name === 'p' ? depth : P_RESET_PLAIN_TAGS.has(name) ? -1 : below.sPDepth,
            };
            this.opens.unshift(open);
            this.counted(name, 1);
            return;
          }
          const open: Open = makeOpen(name, false, 0, true, undefined, undefined, 0, false, undefined, undefined, undefined);
          this.opens.unshift(open);
          this.syncSummary(open, below);
          this.counted(name, 1);
          return;
        }
        const fc = self.foreignContext;
        const root = name === 'svg' || name === 'math';
        const point = INTEGRATION_NAMES.has(name);
        // An mglyph or malignmark in a MathML text integration point is a MathML element in a browser, and what it holds
        // is foreign content, where htmlparser2 reads both as HTML (check round 10 of 0.2.55).
        const glyph = this.mathGlyph(name);
        if (glyph) fc.unshift(2);
        // htmlparser2 pushed a context for svg, math and every integration point name; the namespace is the one around.
        const ns = name === 'svg' ? 1 : name === 'math' ? 2 : (point ? fc[1] : fc[0]) ?? 0;
        if (point) {
          // htmlparser2 reads each of these names as an integration point in either namespace (0.2.54): an mtext in svg
          // or a desc in math holds foreign content in a browser. An annotation-xml in math is an integration point only
          // with an HTML encoding, which endOpenTag reads.
          if (ns === 1 && !SVG_POINTS.has(name)) fc[0] = 1;
          else if (ns === 2 && !MATH_TEXT_POINTS.has(name)) fc[0] = 2;
        }
        const foreign = root || ns !== 0;
        // The namespace a browser gives the element, from the one its parent gives what it holds (check round 10 of 0.2.55).
        const parent = below;
        const around = parent === undefined || this.bnsOf(parent) === 0 || this.bpointOf(parent) ? 0 : this.bnsOf(parent);
        // An mglyph or malignmark is MathML in a MathML text integration point as a browser has it.
        const bglyph = around === 0 && (name === 'mglyph' || name === 'malignmark') && parent !== undefined && this.bnsOf(parent) === 2 && MATH_TEXT_POINTS.has(parent.name);
        const bns = around === 0 ? (name === 'svg' ? 1 : name === 'math' || bglyph ? 2 : 0) : around === 2 && name === 'svg' && parent!.name === 'annotation-xml' ? 1 : around;
        const bpoint = bns === 1 ? SVG_POINTS.has(name) : bns === 2 ? MATH_TEXT_POINTS.has(name) : false;
        const mixed = root && bns !== ns ? true : undefined;
        if (mixed) this.mixedRoots++;
        const open: Open = makeOpen(
          name, foreign, foreign ? ns : 0, true, glyph || undefined, mixed, bns, bpoint,
          (name === 'font' && around !== 0) || undefined,
          foreignVoid || undefined,
          foreignVoid ? openStart : undefined,
        );
        this.opens.unshift(open);
        this.syncSummary(open, below);
        this.counted(name, 1);
      }
    };
    const endOpenTag = self.endOpenTag;
    self.endOpenTag = (implied: boolean) => {
      const name = self.tagname;
      const attribs = self.attribs !== null ? { ...self.attribs } : EMPTY_ATTRIBS;
      let open = this.opens[0];
      const fresh = open !== undefined && open.pending === true && open.name === name && self.stack[0] === name;
      if (fresh && open !== undefined && this.tableStarts && name === 'font' && open.fontForeign === true && this.hasFontBreakoutAttr(self.attribs)) {
        // In "in foreign content", <font> with color, face or size pops out to HTML/integration point and reopens as HTML.
        self.stack.shift();
        this.opens.shift();
        this.breakOutForeign();
        if (this.opens.length <= this.depthCap) this.formattingStart('font');
        self.stack.unshift('font');
        open = makeOpen('font', false, 0, true, undefined, undefined, 0, false, undefined, undefined, undefined);
        this.opens.unshift(open);
        this.syncSummary(open, this.realBelow(1));
        self.cbs.onopentagname?.('font');
      }
      if (fresh && open !== undefined && open.foreignVoid === true) {
        // Mirrors htmlparser2 12.0.0 Parser.prototype.endOpenTag (dist/Parser.js) without its isVoidElement onclosetag branch.
        this.startIndex = open.openStart ?? this.startIndex;
        if (self.attribs !== null) {
          self.cbs.onopentag?.(name, self.attribs, implied);
          self.attribs = null;
        }
        self.tagname = '';
      } else {
        endOpenTag.call(this, implied);
      }
      if (fresh && open !== undefined) {
        open.pending = false;
        open.attribs = attribs;
        open.node = this.tree !== null ? this.tree.opened() : null;
        const nodeNs = this.bnsOf(open);
        if (nodeNs !== 0 && typeof open.node === 'object' && open.node !== null) {
          FOREIGN_NODES.add(open.node);
          FOREIGN_NS.set(open.node, nodeNs);
        }
        if (name === 'annotation-xml' && open.ns === 2 && HTML_ENCODINGS.has((attribs['encoding'] ?? '').toLowerCase()) && self.stack[0] === name) {
          self.foreignContext[0] = 0;
        }
        if (name === 'annotation-xml' && open.bns === 2) {
          open.bpoint = HTML_ENCODINGS.has((attribs['encoding'] ?? '').toLowerCase());
          this.syncSummary(open, this.realBelow(1));
        }
        this.inserted(open);
        if (this.opens.length > this.stopDepth && (this.opens.length & 63) === 0) this.checkDepth(this.stopDepth);
        if (this.formInTable && name === 'form' && self.stack[0] === 'form') {
          this.formInTable = false;
          self.popElement(true);
        }
      }
    };
  }

  /** Begins a parse of `data`; the budget for reopened elements is the length of the input. */
  override write(chunk: string): void {
    this.clonesLeft += chunk.length + 64;
    super.write(chunk);
  }

  override end(chunk?: string): void {
    if (chunk !== undefined) this.clonesLeft += chunk.length + 64;
    super.end(chunk);
  }

  override ondeclaration(start: number, endIndex: number): void {
    if (this.detectQuirks && !this.seenContent) {
      this.quirks = doctypeQuirks((this as unknown as Internals).getSlice(start, endIndex));
      this.seenContent = true;
    }
    super.ondeclaration(start, endIndex);
  }

  override ontext(start: number, endIndex: number): void {
    const data = (this as unknown as Internals).getSlice(start, endIndex);
    this.beforeText(data);
    super.ontext(start, endIndex);
  }

  override ontextentity(cp: number, endIndex: number): void {
    this.beforeText(String.fromCodePoint(cp));
    super.ontextentity(cp, endIndex);
  }

  override onselfclosingtag(endIndex: number): void {
    const open = this.opens[0];
    if (this.tableStarts && open !== undefined && open !== PLACEHOLDER_OPEN && open.pending === true) {
      if (open.name === 'font' && open.fontForeign === true && this.hasFontBreakoutAttr((this as unknown as Internals).attribs)) {
        // A font with color, face or size breaks out to HTML where a self-closing slash does not close it.
        this.onopentagend(endIndex);
        return;
      }
      // A browser acknowledges the self-closing slash of an element it inserts in svg or math, an integration point such
      // as title, mi or an annotation-xml with an HTML encoding included, and ignores it on an HTML element. htmlparser2
      // reads the slash by the context inside the element, so it kept "<svg><mi><title/>" open, and with svg and math open
      // inside each other it can read the namespace of the element itself wrong (check round 10 of 0.2.55).
      const mixed = this.mixedForeign();
      const browserForeign = mixed ? this.bnsOf(open) !== 0 : open.foreign && (open.ns ?? 0) !== 0;
      const parserForeign = this.isInForeignContext();
      if (browserForeign && !parserForeign) {
        const self = this as unknown as Internals;
        this.endIndex = endIndex;
        self.closeCurrentTag(false);
        this.startIndex = endIndex + 1;
        return;
      }
      if (mixed && !browserForeign && parserForeign) {
        this.onopentagend(endIndex);
        return;
      }
    }
    super.onselfclosingtag(endIndex);
  }

  override onopentagname(start: number, endIndex: number): void {
    const self = this as unknown as Internals;
    const name = self.readTagName(start, endIndex).toLowerCase();
    if (this.detectQuirks && !this.seenContent) {
      this.seenContent = true;
      this.quirks = true;
    }
    if (!this.tableStarts) {
      super.onopentagname(start, endIndex);
      return;
    }
    if (this.foreignRoots > 0 && this.breaksOut(name)) {
      // A browser leaves svg or math for this start tag (an HTML element such as div, p, b or table), up to the nearest
      // HTML element or integration point, and reads the tag there.
      this.endIndex = endIndex;
      this.breakOutForeign();
    }
    if (this.dropStrayParts && name !== 'table' && TABLE_START_TAGS.has(name) && !this.inForeign() && this.strayPart(name)) {
      // What htmlparser2 does with a second <form>: with no tag name read, the attributes, the end of the tag and a
      // self-closing slash are dropped with it, and what the tag held goes to the element around it.
      this.endIndex = endIndex;
      return;
    }
    if (name === 'form' && !this.inForeign() && this.formPointer !== null && !this.templateOpen()) {
      // A browser drops a form start tag while its form element pointer is set, also after an end tag of another
      // element closed that form, as in "<div><form></div><form>z" (0.2.54). What htmlparser2 does with a second <form>:
      // the attributes, the end of the tag and a self-closing slash are dropped with it.
      this.endIndex = endIndex;
      return;
    }
    if (name === 'form' && self.stack.includes('form')) {
      // The pointer was cleared by a </form> that left its form open (outside the scope, as across a table): a browser
      // opens the new form inside it, while htmlparser2 drops a form start tag whenever one is open, so the open ones
      // are hidden from it while it reads the tag.
      const at: number[] = [];
      self.stack.forEach((n, i) => {
        if (n === 'form') at.push(i);
      });
      for (const i of at) self.stack[i] = HIDDEN_FORM;
      try {
        this.onopentagname(start, endIndex);
      } finally {
        for (let i = 0; i < self.stack.length; i++) if (self.stack[i] === HIDDEN_FORM) self.stack[i] = 'form';
      }
      return;
    }
    const foreign = this.foreignRoots > 0 && (this.inForeign() || this.mathGlyph(name));
    this.formInTable = false;
    if (!foreign && (name === 'select' || name === 'input')) {
      const at = selectInScope(self.stack, (i) => this.foreignAt(i));
      if (at !== null) {
        // The select parser of current browsers (0.2.54): a select start tag with a select in scope ends that select and
        // is dropped, and an input start tag ends it and opens after it. Up to 0.2.53 htmlparser2 opened the new select
        // inside the open one.
        this.endIndex = endIndex;
        for (let i = 0; i <= at; i++) self.popElement(true);
        if (name === 'select') return;
      }
    }
    if (!foreign && name === 'form') {
      // A browser reads a form start tag in a table by the table rule: the form opens and closes at once, and what
      // follows stays in the table (0.2.54).
      const mode = this.realTop()?.sMode ?? 'body';
      // In HTML5 "in column group", <form> pops colgroup and reprocesses in "in table" where it closes immediately.
      this.formInTable = mode === 'table' || mode === 'group' || mode === 'row' || mode === 'colgroup';
    }
    // The table rules read the names a browser gives the open elements in svg and math (via bottom-up sBname summaries):
    // an element named template or table there is not one, and with svg and math open inside each other the parser may
    // hold an integration point in the wrong namespace (check rounds 9 and 10 of 0.2.55).
    const pops = foreign || !TABLE_START_TAGS.has(name) ? null : this.tableStartPopsFast(name, this.quirks);
    // In svg or math no start tag closes an element the way htmlparser2's table and list rules do (0.2.55): a td after a
    // td, a tr after a tr and an a after an a nest there, as a browser reads them, so the placeholder below stands on top
    // for every start tag read in foreign content when htmlparser2's openImpliesClose could otherwise pop stack[0].
    let own = pops !== null || foreign || FORM_CONTROL_TAGS.has(name) || (this.containerInnermost !== null && this.containerInnermost());
    if (pops !== null) {
      this.endIndex = endIndex;
      for (let i = 0; i < pops; i++) self.popElement(true);
    } else if (!foreign) {
      // A list item start tag first closes an open list item of its kind, then the paragraph in button scope; the rule
      // decides both, so htmlparser2's own (the innermost li only) is kept away.
      if (name === 'li' || name === 'dd' || name === 'dt') {
        own = true;
        // A Markdown container is special, so the search for an open list item stops at the innermost one (0.2.54): in
        // "<dd><abbr hidden>" before a blockquote, a <dd> in the blockquote opens inside it, where htmlparser2's stack
        // without the container closed the dd, the abbr and the blockquote.
        const inner = this.containerDepth === null ? -1 : this.containerDepth();
        const item = itemStartPops(inner < 0 ? self.stack : self.stack.slice(0, Math.max(0, self.stack.length - inner)), name, (i) => (this.opens[i]?.foreign === true ? 1 : 0));
        this.endIndex = endIndex;
        if (item !== null) for (let i = 0; i < item; i++) self.popElement(true);
      }
      const block = this.pOpen === 0 ? null : blockStartPops(self.stack, name, (i) => (this.opens[i]?.foreign === true ? 1 : 0));
      if (block !== null) {
        this.endIndex = endIndex;
        for (let i = 0; i < block; i++) self.popElement(true);
        // After the paragraph, a heading start tag ends a heading that is the current node: htmlparser2's own rule.
        if (!HEADING_TAGS.has(name)) own = true;
      }
    }
    if (!foreign && (this.afe.length > 0 || name === 'a' || name === 'button' || name === 'nobr') && this.opens.length <= this.depthCap) this.formattingStart(name);
    if (own && self.stack.length > 0 && (HTMLPARSER2_OPEN_IMPLIES_CLOSE.get(name)?.has(self.stack[0]!) ?? false)) {
      // htmlparser2 closes elements of its own for some of these tags (a <td> start tag closes an open thead, a <li> an
      // innermost li) when openImpliesClose matches stack[0]; the browser's rule above has already done what the browser
      // does, so a placeholder stands on top only when htmlparser2 could pop stack[0], and is taken out after.
      self.stack.unshift(PLACEHOLDER);
      this.opens.unshift(PLACEHOLDER_OPEN);
      try {
        super.onopentagname(start, endIndex);
      } finally {
        const at = self.stack.indexOf(PLACEHOLDER);
        if (at !== -1) {
          self.stack.splice(at, 1);
          this.opens.splice(at, 1);
        }
      }
      return;
    }
    super.onopentagname(start, endIndex);
  }

  override onclosetag(start: number, endIndex: number): void {
    const self = this as unknown as Internals;
    // htmlparser2 gives an SVG element its mixed-case name (foreignObject, clipPath), and keeps it on the stack so. A
    // browser gives the end tag that name only while the current node is in SVG, and then it closes the element, as in
    // "<svg><foreignObject><b></b></foreignObject>"; with any other current node the end tag keeps its lower-case name and
    // passes the SVG element by, as in "<svg><foreignObject><math></foreignObject>", while an element a browser has in
    // MathML or HTML under that mixed-case name (svg and math open inside each other) has a lower-case name there and is
    // closed by it. Up to 0.2.54 the end tag was read in lower case, found no open element and was ignored (check round 10
    // of 0.2.55).
    const read = self.readTagName(start, endIndex);
    const lower = read.toLowerCase();
    let name = lower;
    // Only the SVG names htmlparser2 writes in mixed case can stand on the stack under another case, so other end tags
    // skip the search, which read the whole stack for each stray end tag deep in a page (check round 13 of 0.2.55).
    const at = this.foreignRoots > 0 && SVG_MIXED_CASE_NAMES.has(lower) ? self.stack.findIndex((n) => n !== lower && n.toLowerCase() === lower) : -1;
    if (at !== -1) {
      const svgCurrent = this.opens.length > 0 && this.foreignAt(0) === 1;
      if (svgCurrent === (this.foreignAt(at) === 1)) name = self.stack[at]!;
    }
    if (!this.tableStarts) {
      this.closeTag(name, start, endIndex);
      return;
    }
    if (this.foreignRoots > 0 && (name === 'p' || name === 'br') && this.inForeign()) {
      // A browser leaves svg or math for a </p> or </br> end tag, up to the nearest HTML element or integration point, and
      // reads the tag there (0.2.55): in "<table hidden><math></p><td>a" the cell goes into the hidden table. With svg and
      // math open inside each other it reads them by the namespaces a browser gives them: "<svg><math></br>" leaves both,
      // and "<svg><math><foreignObject></br>" stays in the foreignObject, an SVG integration point there (check round 10).
      this.endIndex = endIndex;
      this.breakOutForeign();
    }
    if (name === 'template' && this.foreignRoots > 0 && this.opens.length > 0 && this.foreignAt(0) === 0 && this.realTop()?.sHtmlTemplate !== true) {
      // With an HTML element as the current node a </template> is read by the HTML rules, and with no HTML template open
      // it is ignored: an element named template in svg or math is not one, as in "<math><template><mtext><p></template>"
      // (check round 10 of 0.2.55). htmlparser2 closed it. With an element of svg or math as the current node, an
      // integration point such as mo included, the end tag closes the nearest foreign element of its name, as before.
      this.ignoreEnd(endIndex);
      return;
    }
    const implied = this.impliedEndPopsFast(name);
    if (implied !== null) {
      this.endIndex = endIndex;
      for (let i = 0; i < implied; i++) self.popElement(true);
      this.startIndex = endIndex + 1;
      return;
    }
    if ((name === 'body' || name === 'html') && !this.foreignNamedOpen(name)) {
      // A browser closes nothing for these: what follows is read in body with the same elements open. Not when an
      // element of that name stands in svg or math above the nearest HTML element ("<math><html hidden>x</html>y"): there
      // the end tag closes it like any other foreign one (0.2.62).
      this.ignoreEnd(endIndex);
      return;
    }
    const foreign = this.foreignRoots > 0;
    // With svg or math open the adoption agency runs too where the formatting element and every element open inside it
    // are HTML ones, as in "<svg><desc><b><p></b>": it stands in an integration point and moves nothing out of it (check
    // round 10 of 0.2.55; up to 0.2.54 the end tag was read as "any other end tag" and ignored there).
    if (FORMATTING_TAGS.has(name) && (!foreign || this.htmlUpTo(name))) {
      this.endIndex = endIndex;
      if (this.adoption(name)) {
        this.startIndex = endIndex + 1;
        return;
      }
    }
    if (foreign && FORMATTING_TAGS.has(name)) {
      // With svg or math open the end tag pops the HTML formatting element as htmlparser2 does (where the foreign rule
      // does not ignore it), and its entry leaves the list of active formatting elements, as the adoption agency takes
      // it off when no special element is open inside it: "<small><math><mi></small>" does not open small again.
      let target: Open | undefined;
      for (const o of this.opens) {
        if (o.name !== name) continue;
        if (!o.foreign) target = o;
        break;
      }
      this.closeTag(name, start, endIndex);
      if (target?.entry != null && !this.opens.includes(target)) this.removeEntry(target.entry);
      return;
    }
    if (!foreign && HEADING_TAGS.has(name)) {
      // Any heading in scope ends at the end tag of any heading level.
      const at = headingInScope(self.stack);
      this.endIndex = endIndex;
      if (at === null) this.ignoreEnd(endIndex);
      else {
        for (let i = 0; i <= at; i++) self.popElement(i < at);
        this.startIndex = endIndex + 1;
      }
      return;
    }
    if (name === 'form' && !this.templateOpen() && (!foreign || this.reachesHtmlRules(name)) && this.formEnd(endIndex)) return;
    if (name === 'p' && this.pOpen > 0 && !this.inForeign() && blockStartPops(self.stack, 'p', (i) => (this.opens[i]?.foreign === true ? 1 : 0)) === null) {
      // No paragraph in button scope: a browser opens an empty one where it stands and closes it (htmlparser2 does that
      // only when no p is open at all, and otherwise pops through the button or the element around it).
      this.endIndex = endIndex;
      self.emitOpenTag('p');
      self.closeCurrentTag(true);
      this.startIndex = endIndex + 1;
      return;
    }
    this.closeTag(name, start, endIndex, read);
  }

  private closeTag(name: string, start: number, endIndex: number, read?: string): void {
    if (this.endTag !== null && this.endTag(name)) {
      this.ignoreEnd(endIndex);
      return;
    }
    const self = this as unknown as Internals;
    if (this.tableStarts && read !== undefined && name !== read && this.opens.length > 0 && this.foreignAt(0) === 2) {
      // htmlparser2 adjusts SVG mixed-case names when foreignContext[0] is SVG (e.g. <math><clipPath><svg><mi></clipPath>),
      // while the MathML-outer element sits on the stack in lower case. Pop up to that MathML element manually.
      let at = -1;
      for (let i = 0; i < this.opens.length && this.foreignAt(i) !== 0; i++) {
        if (self.stack[i] === name) {
          at = i;
          break;
        }
      }
      if (at !== -1) {
        this.endName = name;
        try {
          this.endIndex = endIndex;
          for (let i = 0; i <= at; i++) self.popElement(i < at);
          this.startIndex = endIndex + 1;
        } finally {
          this.endName = null;
        }
        return;
      }
    }
    if (this.tableStarts && HTML_VOID_TAGS.has(name) && this.opens.length > 0 && this.foreignAt(0) !== 0) {
      let at = -1;
      for (let i = 0; i < this.opens.length && this.foreignAt(i) !== 0; i++) {
        if (self.stack[i] === name) {
          at = i;
          break;
        }
      }
      if (at !== -1) {
        this.endName = name;
        try {
          this.endIndex = endIndex;
          for (let i = 0; i <= at; i++) self.popElement(i < at);
          this.startIndex = endIndex + 1;
        } finally {
          this.endName = null;
        }
        return;
      }
    }
    this.endName = name;
    try {
      super.onclosetag(start, endIndex);
    } finally {
      this.endName = null;
    }
  }

  /** Keeps the counts of open p, svg and math elements, so that the rules that need one open skip their stack scan when
   * none is (0.2.54): with a thousand spans open, each of 300 000 <hr> start tags scanned them all for a paragraph. */
  private counted(name: string | undefined, by: number): void {
    if (name === 'p') this.pOpen += by;
    else if (name === 'svg' || name === 'math') this.foreignRoots += by;
  }

  /**
   * Stops the parse when the tree is already deeper than stopDepth for good (0.2.54). htmlparser2 keeps its open
   * elements in an array it shifts and unshifts, so each start and end tag costs time in proportion to the depth, and
   * 100 000 nested elements took 20 s before the caller's depth check rejected them. The adoption agency moves only what
   * is open inside a formatting element still in the list of active formatting elements, and no other step moves or
   * removes an element, so the depth of the outermost such element (or of the current node when there is none) stays
   * a lower bound of the finished tree's depth.
   */
  private checkDepth(limit: number): void {
    let at = this.opens.length - 1;
    while (at > 0 && this.opens[at]!.entry === null) at--;
    if (this.opens[at]!.entry === null) at = 0;
    let depth = 0;
    for (let n: unknown = this.opens[at]!.node; n instanceof Element; n = n.parent) depth++;
    // Below that element the adoption agency moves only a furthest block, which is a special element, with what is inside
    // it, and at most up to the parent of the formatting element above it. So an element between two special elements can
    // leave the path, but the first special element still lies at least at that depth, each further one one level deeper,
    // and the elements inside the innermost one keep their depth below it. The count holds where each open element's node
    // is the child of the next outer one's node; elsewhere the depth of that outer element is the bound, as before.
    let special = 0;
    let tail = 0;
    for (let i = at - 1; i >= 0; i--) {
      const open = this.opens[i]!;
      const node = open.node;
      if (!(node instanceof Element) || node.parent !== this.opens[i + 1]!.node) {
        special = 0;
        tail = 0;
        break;
      }
      if (isSpecial(open)) {
        special++;
        tail = 0;
      } else tail++;
    }
    depth += (special > 0 ? special - 1 : 0) + tail;
    if (depth > limit) throw new ParseDepthStop(depth);
  }

  /** Whether an end tag read with svg or math open reaches the HTML rules (0.2.54): the browser's foreign content rule
   * pops to a foreign element of that name among those open on top, and otherwise reads the tag by the HTML rules at
   * the first HTML element below them. So "<form><applet><math></form>" ignores the </form>, as the form is out of
   * scope, where htmlparser2 popped through the applet. */
  private reachesHtmlRules(name: string): boolean {
    for (const o of this.opens) {
      if (!o.foreign) return true;
      if (o.name === name) return false;
    }
    return false;
  }

  /** Whether an element named `name` is open with only HTML elements, itself included, from it to the current node, or
   * the list of active formatting elements holds an entry of that name whose element is no longer open, which the
   * adoption agency only takes off the list, as in "<svg><desc><p><b><p></b>". */
  private htmlUpTo(name: string): boolean {
    for (let i = 0; i < this.opens.length; i++) {
      if (this.foreignAt(i) !== 0) break;
      if (this.opens[i]!.name === name) return true;
    }
    const entry = this.lastEntry(name);
    return entry !== null && entry.open === null;
  }

  /** Whether svg or math is open anywhere on the stack. */
  foreignRootOpen(): boolean {
    return this.foreignRoots > 0;
  }

  /** Whether an HTML template is open: inside one a browser reads form tags without the form element pointer. */
  private templateOpen(): boolean {
    return this.realTop()?.sFormTemplate === true;
  }

  /**
   * </form> with no template open, by the browser's rule (0.2.54): the form element pointer is cleared; a form out of
   * the scope stays open, and one in scope leaves the stack after the implied end tags, without what is open inside it,
   * which stays inside the form. Up to 0.2.53 htmlparser2 popped to the innermost form, so in "<form><div></form>x" the x
   * left the form, while a browser keeps it in the div inside the form. Returns false where the tag goes to htmlparser2:
   * a Markdown container began inside the form (adoptable).
   */
  private formEnd(endIndex: number): boolean {
    const self = this as unknown as Internals;
    const node = this.formPointer;
    const at = node === null ? -1 : this.opens.indexOf(node);
    if (at !== -1 && at > 0 && this.adoptable !== null && !this.adoptable(this.opens.length - 1 - at)) return false;
    this.formPointer = null;
    this.endIndex = endIndex;
    if (at === -1 || boundedBefore(self.stack, at, (i) => this.foreignAt(i))) {
      this.startIndex = endIndex + 1;
      return true;
    }
    while (this.opens[0] !== node && this.opens[0]?.foreign !== true && IMPLIED_END_TAGS.has(self.stack[0]!)) self.popElement(true);
    if (this.opens[0] === node) self.popElement(false);
    else {
      const from = this.opens.indexOf(node!);
      if (this.tree?.detached !== undefined) {
        const inner: unknown[] = [];
        for (let i = from - 1; i >= 0; i--) inner.push(this.opens[i]!.node);
        this.tree.detached(node!.node, inner);
      }
      this.dropContext(from);
      this.opens.splice(from, 1);
      self.stack.splice(from, 1);
      this.restack();
    }
    this.startIndex = endIndex + 1;
    return true;
  }

  private ignoreEnd(endIndex: number): void {
    // What htmlparser2's own onclosetag does with its positions for a tag it ignores.
    this.endIndex = endIndex;
    this.startIndex = endIndex + 1;
  }

  /** The names of the open elements, the innermost first, as htmlparser2 keeps them. */
  openNames(): readonly string[] {
    return (this as unknown as Internals).stack;
  }

  /** The namespace of the open element at `i` of openNames(): 1 SVG, 2 MathML, 0 HTML. While svg and math are open
   * inside each other it is the namespace a browser gives the element (Open.bns, check round 10 of 0.2.55). */
  foreignAt(i: number): number {
    const open = this.opens[i];
    if (open === undefined) return 0;
    if (this.mixedRoots > 0) return this.bnsOf(open);
    return open.foreign ? open.ns ?? 0 : 0;
  }

  /** The namespace a browser gives `open`: Open.bns, or for an entry without one (a placeholder, an element opened again
   * for the list of active formatting elements) the parser's own. */
  private bnsOf(open: Open): number {
    if (open.bns !== undefined) return open.bns;
    return open.foreign ? open.ns ?? 0 : 0;
  }

  /** Whether `open` is an integration point in the namespace a browser gives it. */
  private bpointOf(open: Open): boolean {
    if (open.bpoint !== undefined) return open.bpoint;
    const ns = this.bnsOf(open);
    return ns !== 0 && foreignSpecial(open.name, ns);
  }

  /** Set by the Markdown extractor: whether a Markdown container is the current node, opened after the innermost element
   * of the stack. htmlparser2 closes some elements when they are the current node (a heading at a heading start tag, a
   * p at a p), which a browser does not do with the container's element in between. */
  containerInnermost: (() => boolean) | null = null;

  /** Set by the Markdown extractor: how many elements of the stack were open when the innermost open Markdown container
   * began, or -1 with none open. */
  containerDepth: (() => number) | null = null;

  /** Set by the Markdown extractor: the open-wrapper depths of active Markdown containers, outermost first. */
  openContainerDepths: (() => number[]) | null = null;

  /** Pops open elements until `length()` is at most `depth`, the way a matched end tag pops them. */
  popTo(depth: number, length: () => number): void {
    const pop = this as unknown as Internals;
    while (length() > depth) pop.popElement(true);
  }

  /** The start tags a browser would open again before the next text: the entries of the list of active formatting
   * elements after the last marker and the last open one, the outermost first. */
  reopenable(): Reopen[] {
    const out: Reopen[] = [];
    for (let i = this.afe.length - 1; i >= 0; i--) {
      const item = this.afe[i]!;
      if (item === MARKER || item.open !== null) break;
      out.unshift({ name: item.name, attribs: { ...item.attribs } });
    }
    return out;
  }

  /** Seeds closed entries onto the list of active formatting elements from an earlier block, outermost first. */
  seedAfe(items: readonly Reopen[]): void {
    for (const item of items) {
      const attribs = { ...item.attribs };
      this.pushEntry({ name: item.name, attribs, key: entryKey(item.name, attribs), open: null, scope: this.scope });
    }
  }

  /** Processes text content (quirks detection and active formatting element reconstruction) without writing into the tokenizer. */
  handleText(data: string): void {
    if (data.length > 0) this.beforeText(data);
  }


  /** An element was opened through htmlparser2: put it on the list of active formatting elements or put a marker. */
  private inserted(open: Open): void {
    if (open.foreign) return;
    if (open.name === 'form' && !this.templateOpen()) this.formPointer = open;
    if (FORMATTING_TAGS.has(open.name)) {
      const entry: Entry = { name: open.name, attribs: open.attribs, key: entryKey(open.name, open.attribs), open, scope: this.scope };
      open.entry = entry;
      this.pushEntry(entry);
    } else if (MARKER_TAGS.has(open.name) || (TABLE_ONLY_BOUNDARY_TAGS.has(open.name) && open.sInTable === true)) {
      open.marker = true;
      this.afe.push(MARKER);
      this.scopes.push(this.scope);
      this.scope = new Map();
    }
  }

  /** An element left the stack: its entry stays on the list, closed. A cell or caption clears the list back to its marker,
   * and so does an applet, marquee, object or template closed by its own end tag; one that another tag pops, as a
   * <table> start tag in a table pops an applet opened in it, leaves its marker on the list, which keeps the entries
   * before it from opening again ("<table><i hidden><applet><table>x" shows x). */
  private closed(open: Open): void {
    if (open.entry !== null) open.entry.open = null;
    if (open.marker && (TABLE_ONLY_BOUNDARY_TAGS.has(open.name) || this.endName === open.name)) {
      let marker = false;
      while (this.afe.length > 0) {
        const item = this.afe.pop()!;
        if (item === MARKER) {
          marker = true;
          break;
        }
        if (item.open !== null) item.open.entry = null;
      }
      this.scope = marker ? (this.scopes.pop() ?? new Map()) : new Map();
    }
  }

  /** Adds an entry, after removing the earliest of three equal ones after the last marker (the Noah's Ark clause). The
   * count per key comes from the scope, so the list is scanned only when three equal entries are on it; a scan over the
   * whole list on every push made n nested formatting elements with different attributes take time in n squared. */
  private pushEntry(entry: Entry): void {
    const equal = this.scope.get(entry.key) ?? 0;
    if (equal >= 3) {
      let seen = 0;
      for (let i = this.afe.length - 1; i >= 0; i--) {
        const item = this.afe[i]!;
        if (item === MARKER) break;
        if (item.key === entry.key && ++seen === equal) {
          const gone = this.afe.splice(i, 1)[0] as Entry;
          this.uncount(gone);
          if (gone.open !== null) gone.open.entry = null;
          break;
        }
      }
    }
    this.afe.push(entry);
    this.scope.set(entry.key, (this.scope.get(entry.key) ?? 0) + 1);
  }

  /** An entry left the list: one fewer of its key after its marker. */
  private uncount(entry: Entry): void {
    const left = (entry.scope.get(entry.key) ?? 1) - 1;
    if (left > 0) entry.scope.set(entry.key, left);
    else entry.scope.delete(entry.key);
  }

  /** Before text: a browser opens again the formatting elements that a block or a paragraph closed, except where the
   * text goes into raw text, foreign content or, as white space only, into a table's structure. */
  private beforeText(data: string): void {
    if (this.detectQuirks && !this.seenContent && NON_SPACE.test(data.charCodeAt(0) === 0xfeff ? data.slice(1) : data)) {
      this.seenContent = true;
      this.quirks = true;
    }
    if (!this.tableStarts || this.afe.length === 0) return;
    const self = this as unknown as Internals;
    const current = self.stack[0];
    // An SVG title is an integration point, not the raw text element of HTML: text in it reconstructs the formatting
    // elements, as in "<svg><desc><mo><b></mo></desc><title>x" (check round 10 of 0.2.55).
    if ((current !== undefined && RAW_TEXT_TAGS.has(current) && this.foreignAt(0) === 0) || this.inForeign()) return;
    if (current !== undefined && TABLE_MODE_TAGS.has(current) && !NON_SPACE.test(data)) return;
    this.reconstruct();
  }

  /** The start tags of formatting elements and every other start tag a browser reads by the "in body" rules with a
   * reconstruction of the active formatting elements first. */
  private formattingStart(name: string): void {
    const self = this as unknown as Internals;
    if (name === 'a') {
      // An a in the list after the last marker ends at a new a: the adoption agency for it, then it leaves the list and
      // the stack.
      const entry = this.lastEntry('a');
      if (entry !== null) {
        this.adoption('a');
        this.removeEntry(entry);
        if (entry.open !== null) this.removeOpen(entry.open);
      }
    }
    if (name === 'button') {
      // A button start tag closes an open HTML button in scope with everything inside it.
      let at = -1;
      for (let i = 0; i < self.stack.length; i++) {
        if (this.foreignAt(i) === 0 && self.stack[i] === 'button') {
          at = i;
          break;
        }
      }
      if (at !== -1 && !boundedBefore(self.stack, at, (i) => this.foreignAt(i))) for (let i = 0; i <= at; i++) self.popElement(true);
    }
    if (NO_RECONSTRUCT_TAGS.has(name)) return;
    this.reconstruct();
    if (name === 'nobr') {
      let at = -1;
      for (let i = 0; i < self.stack.length; i++) {
        if (this.foreignAt(i) === 0 && self.stack[i] === 'nobr') {
          at = i;
          break;
        }
      }
      if (at !== -1 && !boundedBefore(self.stack, at, (i) => this.foreignAt(i))) {
        this.adoption('nobr');
        this.reconstruct();
      }
    }
  }

  /** Reconstructs the active formatting elements: opens a clone of every entry after the last marker and the last
   * open element, in order, each inside the one before. */
  private reconstruct(): void {
    const afe = this.afe;
    if (afe.length === 0) return;
    const last = afe[afe.length - 1]!;
    if (last === MARKER || last.open !== null) return;
    // With the budget spent no clone is opened, so the scan back to the first entry without an open element would only
    // cost time in proportion to the list for every start tag after it (0.2.55): 200 000 "<p><b i=1>t" at a limit of
    // 100 000 took 90 s. The cut is judged where the loop below would have judged it.
    if (this.clonesLeft <= 0) {
      if (this.opens.length > this.depthCap && this.cutStopDepth !== Number.POSITIVE_INFINITY) this.checkDepth(this.cutStopDepth);
      return;
    }
    let i = afe.length - 1;
    while (i > 0) {
      const prev = afe[i - 1]!;
      if (prev === MARKER || prev.open !== null) break;
      i--;
    }
    const self = this as unknown as Internals;
    for (; i < afe.length; i++) {
      if (this.opens.length > this.depthCap || this.clonesLeft <= 0) {
        // Cut by the cap (0.2.55): the tree holds elements deeper than the limit; stop where that cannot change.
        if (this.opens.length > this.depthCap && this.cutStopDepth !== Number.POSITIVE_INFINITY) this.checkDepth(this.cutStopDepth);
        return;
      }
      this.clonesLeft--;
      const entry = afe[i] as Entry;
      const attribs = { ...entry.attribs };
      self.cbs.onopentagname?.(entry.name);
      self.cbs.onopentag?.(entry.name, attribs, true);
      self.stack.unshift(entry.name);
      const open: Open = { name: entry.name, attribs: entry.attribs, node: this.tree !== null ? this.tree.opened() : null, foreign: false, entry, marker: false };
      this.opens.unshift(open);
      this.syncSummary(open, this.realBelow(1));
      entry.open = open;
    }
  }

  private lastEntry(name: string): Entry | null {
    for (let i = this.afe.length - 1; i >= 0; i--) {
      const item = this.afe[i]!;
      if (item === MARKER) return null;
      if (item.name === name) return item;
    }
    return null;
  }

  private removeEntry(entry: Entry): void {
    const at = this.afe.lastIndexOf(entry);
    if (at !== -1) {
      this.afe.splice(at, 1);
      this.uncount(entry);
    }
    if (entry.open !== null) entry.open.entry = null;
  }

  /** Takes an open element out of the stack without popping what is open inside it. */
  private removeOpen(open: Open): void {
    const at = this.opens.indexOf(open);
    if (at === -1) return;
    if (this.adoptable !== null && !this.adoptable(this.opens.length - 1 - at)) return;
    if (this.tree?.detached !== undefined) {
      const inner: unknown[] = [];
      for (let i = at - 1; i >= 0; i--) inner.push(this.opens[i]!.node);
      this.tree.detached(open.node, inner);
    }
    const self = this as unknown as Internals;
    this.dropContext(at);
    this.opens.splice(at, 1);
    self.stack.splice(at, 1);
    this.restack();
  }

  /** Whether htmlparser2 keeps an entry on its foreign context for the open element `o`: it pushes one for svg, math and
   * every integration point name, in either namespace, and the handler one for a glyph (Open.context). */
  private pushesContext(o: Open): boolean {
    return o !== PLACEHOLDER_OPEN && (o.name === 'svg' || o.name === 'math' || INTEGRATION_NAMES.has(o.name) || o.context === true);
  }

  /** Takes off htmlparser2's foreign context the entry of the open element at `at`, for an element taken off the stack
   * other than by popElement, which keeps the two in step itself: the entries of the elements inside it come first.
   * Without it an HTML element named mn or title that the adoption agency took out of an integration point left its entry
   * behind, so "<svg><title><div><b><mn><blockquote></b></div></title><b>" read the b as SVG (check round 10 of 0.2.55). */
  private dropContext(at: number): void {
    const o = this.opens[at];
    if (o === undefined || !this.pushesContext(o)) return;
    let k = 0;
    for (let i = 0; i < at; i++) if (this.pushesContext(this.opens[i]!)) k++;
    (this as unknown as Internals).foreignContext.splice(k, 1);
  }

  private restack(): void {
    this.resyncAll();
    if (this.tree === null) return;
    const nodes: unknown[] = [];
    for (let i = this.opens.length - 1; i >= 0; i--) nodes.push(this.opens[i]!.node);
    this.tree.restack(nodes);
  }

  /**
   * The adoption agency algorithm for the end tag of formatting element `subject` (or for an a or nobr start tag).
   * Returns false where the end tag is read as "any other end tag" because no entry of that name is in the list after
   * the last marker. Up to 0.2.53 htmlparser2 popped every element open inside the formatting element, so in
   * "<b>1<div>2</b>3" the 3 left the div, while a browser closes only the b, opens it again inside the div and keeps the
   * 3 in the div.
   */
  private adoption(subject: string): boolean {
    const self = this as unknown as Internals;
    const current = this.opens[0];
    if (current !== undefined && current.name === subject && !current.foreign && current.entry === null) {
      self.popElement(false);
      return true;
    }
    for (let outer = 0; outer < 8; outer++) {
      const fe = this.lastEntry(subject);
      if (fe === null) return outer > 0;
      if (fe.open === null) {
        this.removeEntry(fe);
        return true;
      }
      const f = this.opens.indexOf(fe.open);
      if (f === -1 || boundedBefore(self.stack, f, (i) => this.foreignAt(i))) return true;
      // The furthest block: the outermost special element open inside the formatting element.
      let fb = -1;
      for (let k = f - 1; k >= 0; k--) {
        if (isSpecial(this.opens[k]!)) {
          fb = k;
          break;
        }
      }
      const chainIndex = this.opens.length - 1 - f;
      const blocked = this.adoptable !== null && !this.adoptable(chainIndex);
      if (blocked) {
        return this.openContainerDepths !== null && this.tree !== null ? this.adoptWithContainers(subject, outer) : true;
      }
      const moves = fb !== -1 && this.tree !== null && this.opens.length <= this.depthCap && !this.opens.slice(0, f + 1).some((o) => o.foreign) && !blocked;
      if (fb === -1 || !moves) {
        for (let i = 0; i <= f; i++) self.popElement(i < f);
        this.removeEntry(fe);
        return true;
      }
      this.adopt(fe, f, fb);
    }
    return true;
  }

  /** Runs the remaining rounds (up to 8 total) of the WHATWG adoption agency on an interleaved chain of open HTML
   * wrappers and open Markdown containers (lists, list items, blockquotes), keeping container depths and open
   * wrappers in sync across special HTML wrappers and containers alike. */
  private adoptWithContainers(subject: string, startOuter: number): boolean {
    type ChainItem = { kind: 'open'; open: Open } | { kind: 'container'; cid: number };
    const self = this as unknown as Internals;
    const tree = this.tree!;
    const depths = this.openContainerDepths!();
    const chain: ChainItem[] = [];
    const opensOut = this.opens.slice().reverse();
    let ci = 0;
    for (let i = 0; i < opensOut.length; i++) {
      for (; ci < depths.length && depths[ci]! <= i; ci++) chain.push({ kind: 'container', cid: ci });
      chain.push({ kind: 'open', open: opensOut[i]! });
    }
    for (; ci < depths.length; ci++) chain.push({ kind: 'container', cid: ci });

    const inChainTable = (k: number): boolean => {
      for (let j = k - 1; j >= 0; j--) {
        const it = chain[j]!;
        if (it.kind !== 'open' || it.open.foreign) return false;
        if (it.open.name === 'table') return true;
        if (!TABLE_PATH_TAGS.has(it.open.name)) return false;
      }
      return false;
    };

    const boundedAbove = (feAt: number): boolean => {
      for (let k = chain.length - 1; k > feAt; k--) {
        const it = chain[k]!;
        if (it.kind !== 'open') continue;
        const o = it.open;
        const ns = this.bnsOf(o);
        if (ns !== 0) {
          if (foreignSpecial(o.name, ns)) return true;
          continue;
        }
        if (TABLE_ONLY_BOUNDARY_TAGS.has(o.name) && !inChainTable(k)) continue;
        if (SCOPE_BOUNDARY_TAGS.has(o.name)) return true;
      }
      return false;
    };

    const syncChain = (): void => {
      const kept = new Set<Open>();
      for (const it of chain) if (it.kind === 'open') kept.add(it.open);
      for (let i = this.opens.length - 1; i >= 0; i--) {
        if (!kept.has(this.opens[i]!)) this.dropContext(i);
      }
      this.opens.length = 0;
      self.stack.length = 0;
      for (let i = chain.length - 1; i >= 0; i--) {
        const it = chain[i]!;
        if (it.kind === 'open') {
          this.opens.push(it.open);
          self.stack.push(it.open.name);
        }
      }
      const newDepths: number[] = [];
      let openCount = 0;
      for (const it of chain) {
        if (it.kind === 'open') openCount++;
        else newDepths.push(openCount);
      }
      tree.setContainerDepths?.(newDepths);
      this.restack();
    };

    for (let round = startOuter; round < 8; round++) {
      const fe = this.lastEntry(subject);
      if (fe === null) {
        syncChain();
        return round > 0;
      }
      if (fe.open === null) {
        this.removeEntry(fe);
        syncChain();
        return true;
      }
      const feAt = chain.findIndex((it) => it.kind === 'open' && it.open === fe.open);
      if (feAt === -1 || boundedAbove(feAt)) {
        syncChain();
        return true;
      }
      let fbAt = -1;
      let hasForeign = false;
      for (let k = feAt + 1; k < chain.length; k++) {
        const it = chain[k]!;
        if (it.kind === 'open' && it.open.foreign) hasForeign = true;
        if (fbAt === -1 && (it.kind === 'container' || isSpecial(it.open))) fbAt = k;
      }
      let openLen = 0;
      for (const it of chain) if (it.kind === 'open') openLen++;
      if (fbAt === -1 || openLen > this.depthCap || hasForeign) {
        syncChain();
        const fNow = this.opens.indexOf(fe.open);
        if (fNow !== -1) for (let i = 0; i <= fNow; i++) self.popElement(i < fNow);
        this.removeEntry(fe);
        return true;
      }
      const fbItem = chain[fbAt]!;
      const common = chain[feAt - 1];
      let bookmark = this.afe.indexOf(fe);
      let lastItem: ChainItem = fbItem;
      let n = fbAt;
      for (let inner = 1; ; inner++) {
        n--;
        // Every item strictly between feAt and fbAt is kind === 'open' because fbAt is the first container or special.
        const item = chain[n] as { kind: 'open'; open: Open };
        const node = item.open;
        if (node === fe.open) break;
        if (inner > 3 && node.entry !== null) {
          const at = this.afe.indexOf(node.entry);
          if (at !== -1) {
            this.afe.splice(at, 1);
            this.uncount(node.entry);
            if (at < bookmark) bookmark--;
          }
          node.entry = null;
        }
        if (node.entry === null) {
          if (tree.liftedNode !== undefined) {
            const innerW: unknown[] = [];
            const innerC: number[] = [];
            for (let j = n + 1; j < chain.length; j++) {
              const post = chain[j]!;
              if (post.kind === 'open') innerW.push(post.open.node);
              else innerC.push(post.cid);
            }
            tree.liftedNode(node.node, innerW, innerC);
          }
          chain.splice(n, 1);
          continue;
        }
        const clone: Open = { name: node.name, attribs: node.attribs, node: tree.create(node.name, { ...node.attribs }), foreign: false, entry: node.entry, marker: false };
        node.entry.open = clone;
        node.entry = null;
        const cloneItem: ChainItem = { kind: 'open', open: clone };
        chain[n] = cloneItem;
        if (lastItem === fbItem) bookmark = this.afe.indexOf(clone.entry!) + 1;
        if (lastItem.kind === 'open') tree.append(lastItem.open.node, clone.node);
        lastItem = cloneItem;
      }
      const commonNode = common?.kind === 'open' ? common.open.node : undefined;
      if (lastItem.kind === 'open') tree.append(lastItem.open.node, commonNode);
      const adopted: Open = { name: fe.name, attribs: fe.attribs, node: tree.create(fe.name, { ...fe.attribs }), foreign: false, entry: null, marker: false };
      if (fbItem.kind === 'open') {
        tree.moveChildren(fbItem.open.node, adopted.node);
        tree.append(adopted.node, fbItem.open.node);
      }
      const entry: Entry = { name: fe.name, attribs: fe.attribs, key: fe.key, open: adopted, scope: fe.scope };
      adopted.entry = entry;
      const old = this.afe.indexOf(fe);
      if (old !== -1) {
        this.afe.splice(old, 1);
        if (old < bookmark) bookmark--;
      } else entry.scope.set(entry.key, (entry.scope.get(entry.key) ?? 0) + 1);
      this.afe.splice(Math.max(0, Math.min(bookmark, this.afe.length)), 0, entry);
      const feOpen = fe.open;
      feOpen.entry = null;
      const feCur = chain.findIndex((it) => it.kind === 'open' && it.open === feOpen);
      if (feCur !== -1) chain.splice(feCur, 1);
      fe.open = null;
      const fbCur = chain.indexOf(fbItem);
      chain.splice(fbCur + 1, 0, { kind: 'open', open: adopted });
    }
    syncChain();
    return true;
  }

  /** Steps of the adoption agency with a furthest block at `fb` inside the formatting element at `f` (indexes into the
   * open elements, the innermost first). */
  private adopt(fe: Entry, f: number, fb: number): void {
    const tree = this.tree!;
    // Outermost first, so that an index stays where it is when an element inside it is taken out.
    const chain = this.opens.slice().reverse();
    const feAt = chain.length - 1 - f;
    const block = chain[chain.length - 1 - fb]!;
    const common = chain[feAt - 1];
    let bookmark = this.afe.indexOf(fe);
    let lastNode = block;
    let n = chain.indexOf(block);
    for (let inner = 1; ; inner++) {
      n--;
      const node = chain[n]!;
      if (node === fe.open) break;
      if (inner > 3 && node.entry !== null) {
        const at = this.afe.indexOf(node.entry);
        if (at !== -1) {
          this.afe.splice(at, 1);
          this.uncount(node.entry);
          if (at < bookmark) bookmark--;
        }
        node.entry = null;
      }
      if (node.entry === null) {
        if (tree.liftedNode !== undefined) {
          tree.liftedNode(node.node, chain.slice(n + 1).map((o) => o.node), []);
        }
        chain.splice(n, 1);
        continue;
      }
      const clone: Open = { name: node.name, attribs: node.attribs, node: tree.create(node.name, { ...node.attribs }), foreign: false, entry: node.entry, marker: false };
      node.entry.open = clone;
      node.entry = null;
      chain[n] = clone;
      if (lastNode === block) bookmark = this.afe.indexOf(clone.entry!) + 1;
      tree.append(lastNode.node, clone.node);
      lastNode = clone;
    }
    const commonNode = common !== undefined ? common.node : tree.parentOf?.(fe.open!.node);
    if (commonNode != null) tree.append(lastNode.node, commonNode);
    const adopted: Open = { name: fe.name, attribs: fe.attribs, node: tree.create(fe.name, { ...fe.attribs }), foreign: false, entry: null, marker: false };
    tree.moveChildren(block.node, adopted.node);
    tree.append(adopted.node, block.node);
    // The new entry takes the place of fe on the list, so the count of its key stays as it is.
    const entry: Entry = { name: fe.name, attribs: fe.attribs, key: fe.key, open: adopted, scope: fe.scope };
    adopted.entry = entry;
    const old = this.afe.indexOf(fe);
    if (old !== -1) {
      this.afe.splice(old, 1);
      if (old < bookmark) bookmark--;
    } else entry.scope.set(entry.key, (entry.scope.get(entry.key) ?? 0) + 1);
    this.afe.splice(Math.max(0, Math.min(bookmark, this.afe.length)), 0, entry);
    const feOpen = fe.open!;
    feOpen.entry = null;
    chain.splice(chain.indexOf(feOpen), 1);
    fe.open = null;
    chain.splice(chain.indexOf(block) + 1, 0, adopted);
    const self = this as unknown as Internals;
    // The elements the steps took off the stack leave htmlparser2's foreign context too, innermost last so that the
    // indexes of the others stay where they are.
    const kept = new Set(chain);
    for (let i = this.opens.length - 1; i >= 0; i--) if (!kept.has(this.opens[i]!)) this.dropContext(i);
    this.opens.length = 0;
    self.stack.length = 0;
    for (let i = chain.length - 1; i >= 0; i--) {
      this.opens.push(chain[i]!);
      self.stack.push(chain[i]!.name);
    }
    this.restack();
  }

  /**
   * Whether svg and math are open inside each other with no integration point between them, from the current node out
   * (0.2.55). This parser reads such a math as MathML and such an svg as SVG, while a browser makes it an element of the
   * namespace around it, so in "<svg><math><desc>" the desc is an HTML integration point in a browser. The end tags
   * </p> and </br> and the start tags of a table and its parts are then read as before rather than taken out of an
   * element the parser may have in the wrong namespace. An HTML element this parser opened in such an integration
   * point, such as the tr in "<svg><math><mtext><tr>", is an element of the outer namespace in a browser too, so the
   * walk goes on through it; only a start tag that ends foreign content in a browser (BREAKOUT_TAGS) stops it (check
   * round 10 of 0.2.55). The walk also goes on past an integration point, because a pair further out puts every element
   * inside it in the wrong namespace: in "<svg><math><desc><mtext><math>" the desc is an SVG integration point in a
   * browser and the mtext an HTML element, where this parser has a MathML desc and a MathML mtext.
   */
  private mixedForeign(): boolean {
    if (this.mixedRoots === 0) return false;
    return this.realTop()?.sMixed === true;
  }

  /** Whether `name` is an mglyph or malignmark start tag whose parent, the current node of the handler (it has not
   * opened the tag yet), is a MathML text integration point (mi, mo, mn, ms, mtext): a browser inserts it as a MathML
   * element rather than reading it by the HTML rules (0.2.55). */
  private mathGlyph(name: string): boolean {
    if (name !== 'mglyph' && name !== 'malignmark') return false;
    // The placeholder of onopentagname stands on top while htmlparser2 reads the tag.
    const parent = this.realTop();
    return parent !== undefined && parent.foreign && parent.ns === 2 && MATH_TEXT_POINTS.has(parent.name) && (this as unknown as Internals).foreignContext[0] === 0;
  }

  /** How many of the innermost open elements a browser has in svg or math outside an integration point, by the namespaces
   * it gives them: an element inside an SVG element is SVG and one inside a MathML element is MathML whatever its name,
   * until an integration point (foreignObject, desc and title in SVG; mi, mo, mn, ms, mtext and an annotation-xml with
   * an HTML encoding in MathML), inside which svg and math open their own namespaces again. Used where this parser has
   * svg and math open inside each other (mixedForeign), so the walk is rare (check round 10 of 0.2.55). */
  private browserForeignTop(): number {
    let top = 0;
    while (top < this.opens.length && this.bnsOf(this.opens[top]!) !== 0 && !this.bpointOf(this.opens[top]!)) top++;
    return top;
  }

  /** A start tag that leaves foreign content: an HTML element name a browser does not insert in svg or math. */
  private breaksOut(name: string): boolean {
    return BREAKOUT_TAGS.has(name) && this.inForeign();
  }

  private breakOutForeign(): void {
    const self = this as unknown as Internals;
    if (this.mixedForeign()) {
      // With svg and math open inside each other, by the namespaces a browser gives them (check round 10 of 0.2.55).
      for (let n = this.browserForeignTop(); n > 0; n--) self.popElement(true);
    } else while (this.opens.length > 0 && this.isInForeignContext()) self.popElement(true);
  }

  private hasFontBreakoutAttr(attribs: Record<string, string> | null): boolean {
    return attribs !== null && (Object.hasOwn(attribs, 'color') || Object.hasOwn(attribs, 'face') || Object.hasOwn(attribs, 'size'));
  }

  private realTop(): Open | undefined {
    return this.opens[0] === PLACEHOLDER_OPEN ? this.opens[1] : this.opens[0];
  }

  private realBelow(start: number): Open | undefined {
    const o = this.opens[start];
    return o === PLACEHOLDER_OPEN ? this.opens[start + 1] : o;
  }

  /** Recomputes O(1) bottom-up stack summary fields for `o` resting directly on top of `below`. */
  private syncSummary(o: Open, below: Open | undefined): void {
    const depth = below === undefined ? 0 : below.sDepth! + 1;
    o.sDepth = depth;
    const ns = this.bnsOf(o);
    const point = this.bpointOf(o);
    const bn = ns === 0
      ? o.name
      : point
        ? (ns === 1 ? 'desc' : 'mtext')
        : (below === undefined || this.bnsOf(below) === 0 || this.bpointOf(below))
          ? (ns === 1 ? 'svg' : 'math')
          : FOREIGN_NAME;
    o.sBname = bn;
    o.sMixed = (!o.foreign && BREAKOUT_TAGS.has(o.name))
      ? false
      : (o.foreign && o.mixed === true)
        ? true
        : (below?.sMixed ?? false);
    o.sHtmlTemplate = (o.name === 'template' && ns === 0) || (below?.sHtmlTemplate === true);
    o.sFormTemplate = (o.name === 'template' && !o.foreign) || (below?.sFormTemplate === true);
    const bbn = below?.sBname;
    const inTbl = below !== undefined && (bbn === 'table' || (TABLE_PATH_TAGS.has(bbn!) && below.sInTable === true));
    o.sInTable = inTbl;
    o.sTableHeadOrFoot = inTbl && (bn === 'thead' || bn === 'tfoot' || (TABLE_PATH_TAGS.has(bn) && (below?.sTableHeadOrFoot ?? false)));
    o.sTableNoTpl = bn === 'table' ? true : bn === 'template' ? false : (below?.sTableNoTpl ?? false);
    const bInt = below?.sIntState ?? 0;
    o.sIntState = (bn === 'svg' || bn === 'math')
      ? (bInt === 0 ? 1 : 2)
      : FOREIGN_SPECIAL_TAGS.has(bn)
        ? (bInt === 2 ? 2 : 0)
        : bInt;
    if (bn === 'template') {
      o.sMode = null;
      o.sModeAt = depth;
    } else if (bn === 'select') {
      o.sMode = below?.sTableNoTpl === true ? 'select' : null;
      o.sModeAt = depth;
    } else if (bn === 'table') {
      o.sMode = 'table';
      o.sModeAt = depth;
    } else if (bn === 'html' || bn === 'body') {
      o.sMode = 'body';
      o.sModeAt = depth;
    } else if (inTbl && (bn === 'td' || bn === 'th')) {
      o.sMode = 'cell';
      o.sModeAt = depth;
    } else if (inTbl && bn === 'tr') {
      o.sMode = 'row';
      o.sModeAt = depth;
    } else if (inTbl && (bn === 'tbody' || bn === 'thead' || bn === 'tfoot')) {
      o.sMode = 'group';
      o.sModeAt = depth;
    } else if (inTbl && bn === 'caption') {
      o.sMode = 'caption';
      o.sModeAt = depth;
    } else if (inTbl && bn === 'colgroup') {
      o.sMode = 'colgroup';
      o.sModeAt = depth;
    } else if (below !== undefined) {
      o.sMode = below.sMode!;
      o.sModeAt = below.sModeAt!;
    } else {
      o.sMode = 'body';
      o.sModeAt = -1;
    }
    o.sStrayNull = bn === 'template' ? false : bn === 'select' ? true : (below?.sStrayNull ?? false);
    o.sForeignDepth = (bn === 'svg' || bn === 'math') ? depth : (below?.sForeignDepth ?? -1);
    o.sTableDepth = bn === 'table' ? depth : (below?.sTableDepth ?? -1);
    o.sTrBeforeTable = bn === 'tr' ? true : TABLE_SCOPE_BOUNDARY_TAGS.has(bn) ? false : (below?.sTrBeforeTable ?? false);
    o.sTbodyBeforeTable = bn === 'tbody' ? true : TABLE_SCOPE_BOUNDARY_TAGS.has(bn) ? false : (below?.sTbodyBeforeTable ?? false);
    if (bn === 'p') o.sPDepth = depth;
    else if (paragraphStop(bn) || bn === 'svg' || bn === 'math') o.sPDepth = -1;
    else if (TABLE_ONLY_BOUNDARY_TAGS.has(bn) && !inTbl) o.sPDepth = below?.sPDepth ?? -1;
    else if (bn === 'button' || SCOPE_BOUNDARY_TAGS.has(bn)) o.sPDepth = -1;
    else o.sPDepth = below?.sPDepth ?? -1;
  }

  /** Rebuilds bottom-up summaries across the whole stack after non-LIFO restacking (adoption, detached form, removeOpen). */
  private resyncAll(): void {
    let below: Open | undefined;
    for (let i = this.opens.length - 1; i >= 0; i--) {
      const o = this.opens[i]!;
      if (o === PLACEHOLDER_OPEN) continue;
      this.syncSummary(o, below);
      below = o;
    }
  }

  private paragraphPopsFast(from: number, quirks: boolean): number {
    if (quirks) return from;
    const fromOpen = this.opens[from];
    if (fromOpen === undefined) return from;
    const pd = fromOpen.sPDepth ?? -1;
    if (pd < 0) return from;
    return this.opens[0]!.sDepth! - pd + 1;
  }

  private tableStartPopsFast(name: string, quirks = false): number | null {
    const len = this.opens.length;
    const topDepth = len === 0 ? -1 : this.opens[0]!.sDepth!;
    let pops = 0;
    for (;;) {
      const fromOpen = pops < len ? this.opens[pops] : undefined;
      const mode = fromOpen === undefined ? 'body' : fromOpen.sMode!;
      if (mode === null) return pops > 0 ? pops : null;
      const mAtDepth = fromOpen === undefined ? -1 : fromOpen.sModeAt!;
      const mAt = mAtDepth < 0 ? len : topDepth - mAtDepth;
      const mBelow = mAt + 1 < len ? this.opens[mAt + 1] : undefined;
      if (mBelow !== undefined && (mBelow.sIntState ?? 0) !== 0) return pops > 0 ? pops : null;
      const foreign = fromOpen !== undefined && (fromOpen.sForeignDepth ?? -1) > mAtDepth;
      if (foreign) {
        const tableLevel = mode === 'table' || mode === 'group' || mode === 'row' || mode === 'colgroup';
        const cellLevel = (mode === 'cell' || mode === 'caption') && name !== 'table';
        if (!tableLevel && !cellLevel && mode !== 'body') return pops > 0 ? pops : null;
      }
      const before = pops;
      switch (mode) {
        case 'select': {
          if (name === 'table') {
            const below = mBelow === undefined ? 'body' : mBelow.sMode;
            if (below !== 'table' && below !== 'group' && below !== 'row') return this.paragraphPopsFast(pops, quirks);
          }
          pops = mAt + 1;
          break;
        }
        case 'body':
          if (name === 'table') return this.paragraphPopsFast(pops, quirks);
          return pops > 0 ? pops : null;
        case 'table':
          if (name !== 'table') return mAt;
          pops = mAt + 1;
          break;
        case 'group':
        case 'row': {
          const isInnerTarget = mode === 'group' ? (name === 'tr' || name === 'td' || name === 'th') : (name === 'td' || name === 'th');
          if (isInnerTarget) return mAt;
          if (name === 'table') {
            const mOpen = this.opens[mAt]!;
            const td = mOpen.sTableDepth ?? -1;
            pops = td < 0 ? 0 : (topDepth - td + 1);
          } else {
            pops = mAt + 1;
          }
          break;
        }
        case 'cell':
        case 'caption':
          if (name === 'table') return this.paragraphPopsFast(pops, quirks);
          pops = mAt + 1;
          break;
        case 'colgroup':
          if (name === 'col') return mAt;
          pops = mAt + 1;
          break;
      }
      if (pops <= before) return before > 0 ? before : null;
    }
  }

  /** Whether an open element named `name` stands in svg or math with no HTML element between it and the current node. */
  private foreignNamedOpen(name: string): boolean {
    if (this.foreignRoots === 0) return false;
    const self = this as unknown as Internals;
    for (let i = 0; i < this.opens.length && this.foreignAt(i) !== 0; i++) {
      if (self.stack[i] === name) return true;
    }
    return false;
  }

  private impliedEndPopsFast(name: string): number | null {
    if (name !== 'tr' && name !== 'tbody') return null;
    if (this.foreignRoots > 0) {
      const self = this as unknown as Internals;
      for (let i = 0; i < this.opens.length && this.foreignAt(i) !== 0; i++) {
        if (self.stack[i] === name) return null;
      }
    }
    const top = this.realTop();
    if (top === undefined || top.sMode === null || top.sMode === 'select') return null;
    if (top.sMode !== 'cell' && (top.sMode !== 'row' || name !== 'tbody')) return null;
    const len = this.opens.length;
    const topDepth = top.sDepth!;
    if (name === 'tr' ? top.sTrBeforeTable === true : top.sTbodyBeforeTable === true) return null;
    const mAt = topDepth - top.sModeAt!;
    const mOpen = this.opens[mAt]!;
    const td = mOpen.sTableDepth ?? -1;
    if (td < 0) return null;
    if (name === 'tr') return mAt + 1;
    const mBelow = mAt + 1 < len ? this.opens[mAt + 1] : undefined;
    if (mBelow !== undefined && mBelow.sTableHeadOrFoot === true) return null;
    return topDepth - td;
  }

  /** Whether a browser ignores the start tag `name` of a table part here, read in O(1) from stack summary fields. */
  private strayPart(name: string): boolean {
    if (name === 'table' || !TABLE_START_TAGS.has(name)) return false;
    const top = this.realTop();
    if (top === undefined) return true;
    const mode = top.sMode;
    if (mode !== null) return mode === 'body';
    return top.sStrayNull === true;
  }

  /** Whether the current node is in svg or math outside an integration point. While svg and math are open inside each
   * other (mixedForeign) it is read by the namespaces a browser gives them: in "<math><svg><desc><div>" the desc is a
   * MathML element in a browser, not an SVG integration point, so the div leaves foreign content (check round 10 of
   * 0.2.55). Otherwise it is htmlparser2's own reading. */
  private inForeign(): boolean {
    if (!this.mixedForeign()) return this.isInForeignContext();
    const top = this.realTop();
    return top !== undefined && this.bnsOf(top) !== 0 && !this.bpointOf(top);
  }
}

interface Internals {
  readTagName(start: number, endIndex: number): string;
  stack: string[];
  popElement(implied: boolean): void;
  emitOpenTag(name: string): void;
  endOpenTag(implied: boolean): void;
  closeCurrentTag(implied: boolean): void;
  getSlice(start: number, end: number): string;
  tagname: string;
  attribs: Record<string, string> | null;
  cbs: { onopentagname?(name: string): void; onopentag?(name: string, attribs: Record<string, string>, implied: boolean): void };
  foreignContext: number[];
}

// HTML void element names in htmlparser2 12.0.0; inside svg or math they are ordinary non-void foreign elements.
const HTML_VOID_TAGS = new Set([
  'area', 'base', 'basefont', 'br', 'col', 'command', 'embed', 'frame', 'hr',
  'img', 'input', 'isindex', 'keygen', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

// The names htmlparser2 pushes a foreign context for, with its case for foreignObject inside svg.
const INTEGRATION_NAMES = new Set(['mi', 'mo', 'mn', 'ms', 'mtext', 'annotation-xml', 'foreignObject', 'desc', 'title']);
// The SVG element names htmlparser2 12.0.0 writes in mixed case (svgTagNameAdjustments), in lower case.
const SVG_MIXED_CASE_NAMES = new Set([
  'altglyph', 'altglyphdef', 'altglyphitem', 'animatecolor', 'animatemotion', 'animatetransform', 'clippath', 'feblend',
  'fecolormatrix', 'fecomponenttransfer', 'fecomposite', 'feconvolvematrix', 'fediffuselighting', 'fedisplacementmap',
  'fedistantlight', 'fedropshadow', 'feflood', 'fefunca', 'fefuncb', 'fefuncg', 'fefuncr', 'fegaussianblur', 'feimage',
  'femerge', 'femergenode', 'femorphology', 'feoffset', 'fepointlight', 'fespecularlighting', 'fespotlight', 'fetile',
  'feturbulence', 'foreignobject', 'glyphref', 'lineargradient', 'radialgradient', 'textpath',
]);
// The HTML integration points of SVG and the MathML text integration points.
const SVG_POINTS = new Set(['foreignObject', 'foreignobject', 'desc', 'title']);
const MATH_TEXT_POINTS = new Set(['mi', 'mo', 'mn', 'ms', 'mtext']);
// An annotation-xml with one of these encodings is an HTML integration point.
const HTML_ENCODINGS = new Set(['text/html', 'application/xhtml+xml']);

/** domhandler's DomHandler with the moves of the adoption agency algorithm. */
export class TreeHandler extends DomHandler implements TreeOps {
  opened(): unknown {
    return this.tagStack[this.tagStack.length - 1];
  }

  create(name: string, attribs: Record<string, string>): unknown {
    return new Element(name, attribs);
  }

  append(node: unknown, parent: unknown): void {
    const child = node as ChildNode;
    const to = parent as ParentNode;
    detach(child);
    const prev = to.children[to.children.length - 1] ?? null;
    to.children.push(child);
    child.parent = to;
    child.prev = prev;
    child.next = null;
    if (prev !== null) prev.next = child;
    this.lastNode = null;
  }

  parentOf(node: unknown): unknown {
    return (node as ChildNode | null)?.parent ?? null;
  }

  moveChildren(from: unknown, to: unknown): void {
    const source = from as ParentNode;
    const target = to as ParentNode;
    const moved = source.children.splice(0);
    const prev = target.children[target.children.length - 1] ?? null;
    for (const c of moved) c.parent = target;
    if (moved.length > 0) {
      moved[0]!.prev = prev;
      if (prev !== null) prev.next = moved[0]!;
    }
    target.children.push(...moved);
    this.lastNode = null;
  }

  restack(nodes: unknown[]): void {
    this.tagStack = [this.tagStack[0]!, ...(nodes as ParentNode[])];
    this.lastNode = null;
  }
}

function detach(node: ChildNode): void {
  const parent = node.parent;
  if (parent !== null) {
    const at = parent.children.lastIndexOf(node);
    if (at !== -1) parent.children.splice(at, 1);
  }
  if (node.prev !== null) node.prev.next = node.next;
  if (node.next !== null) node.next.prev = node.prev;
  node.parent = null;
  node.prev = null;
  node.next = null;
}

// Separators no attribute name or value holds: a NUL is replaced in both by the tokenizer.
const KEY_SEP = String.fromCharCode(0);
const KEY_EQ = String.fromCharCode(1);

function entryKey(name: string, attribs: Record<string, string>): string {
  const names = Object.keys(attribs).sort();
  let key = name;
  for (const a of names) key += `${KEY_SEP}${a}${KEY_EQ}${attribs[a]}`;
  return key;
}

const EMPTY_ATTRIBS: Record<string, string> = {};

/** Creates an Open record with a fixed property layout so summary updates stay monomorphic. */
function makeOpen(
  name: string,
  foreign: boolean,
  ns: number,
  pending: boolean | undefined,
  context: boolean | undefined,
  mixed: boolean | undefined,
  bns: number,
  bpoint: boolean,
  fontForeign: boolean | undefined,
  foreignVoid: boolean | undefined,
  openStart: number | undefined,
): Open {
  return {
    name, attribs: EMPTY_ATTRIBS, node: null, foreign, ns, entry: null, marker: false,
    pending, context, mixed, bns, bpoint, fontForeign, foreignVoid, openStart,
    sDepth: 0, sBname: name, sMixed: false, sHtmlTemplate: false, sFormTemplate: false,
    sInTable: false, sTableHeadOrFoot: false, sTableNoTpl: false, sIntState: 0,
    sMode: 'body', sModeAt: -1, sStrayNull: false, sForeignDepth: -1, sTableDepth: -1,
    sTrBeforeTable: false, sTbodyBeforeTable: false, sPDepth: -1,
  };
}

const PLACEHOLDER_OPEN: Open = makeOpen(' table start', false, 0, undefined, undefined, undefined, 0, false, undefined, undefined, undefined);

// Mirrors htmlparser2 12.0.0 Parser.js openImpliesClose so onopentagname skips PLACEHOLDER unshift/splice when htmlparser2
// cannot implicitly pop self.stack[0]. Pinned to htmlparser2 12.0.0 alongside the other internal hooks.
const HP2_FORM_TAGS = new Set(['input', 'option', 'optgroup', 'select', 'button', 'datalist', 'textarea']);
const HP2_P_TAG = new Set(['p']);
const HP2_HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p']);
const HP2_TABLE_SECTION_TAGS = new Set(['thead', 'tbody']);
const HP2_DDT_TAGS = new Set(['dd', 'dt']);
const HP2_RTP_TAGS = new Set(['rt', 'rp']);
const HTMLPARSER2_OPEN_IMPLIES_CLOSE: ReadonlyMap<string, ReadonlySet<string>> = new Map<string, ReadonlySet<string>>([
  ['tr', new Set(['tr', 'th', 'td'])],
  ['th', new Set(['th'])],
  ['td', new Set(['thead', 'th', 'td'])],
  ['body', new Set(['head', 'link', 'script'])],
  ['a', new Set(['a'])],
  ['li', new Set(['li'])],
  ['p', HP2_P_TAG],
  ['h1', HP2_HEADING_TAGS],
  ['h2', HP2_HEADING_TAGS],
  ['h3', HP2_HEADING_TAGS],
  ['h4', HP2_HEADING_TAGS],
  ['h5', HP2_HEADING_TAGS],
  ['h6', HP2_HEADING_TAGS],
  ['select', HP2_FORM_TAGS],
  ['input', HP2_FORM_TAGS],
  ['output', HP2_FORM_TAGS],
  ['button', HP2_FORM_TAGS],
  ['datalist', HP2_FORM_TAGS],
  ['textarea', HP2_FORM_TAGS],
  ['option', new Set(['option'])],
  ['optgroup', new Set(['optgroup', 'option'])],
  ['dd', HP2_DDT_TAGS],
  ['dt', HP2_DDT_TAGS],
  ['address', HP2_P_TAG],
  ['article', HP2_P_TAG],
  ['aside', HP2_P_TAG],
  ['blockquote', HP2_P_TAG],
  ['details', HP2_P_TAG],
  ['div', HP2_P_TAG],
  ['dl', HP2_P_TAG],
  ['fieldset', HP2_P_TAG],
  ['figcaption', HP2_P_TAG],
  ['figure', HP2_P_TAG],
  ['footer', HP2_P_TAG],
  ['form', HP2_P_TAG],
  ['header', HP2_P_TAG],
  ['hr', HP2_P_TAG],
  ['main', HP2_P_TAG],
  ['nav', HP2_P_TAG],
  ['ol', HP2_P_TAG],
  ['pre', HP2_P_TAG],
  ['section', HP2_P_TAG],
  ['table', HP2_P_TAG],
  ['ul', HP2_P_TAG],
  ['rt', HP2_RTP_TAGS],
  ['rp', HP2_RTP_TAGS],
  ['tbody', HP2_TABLE_SECTION_TAGS],
  ['tfoot', HP2_TABLE_SECTION_TAGS],
]);

// The elements that bound the scope an end tag searches in HTML ("has an element in scope"). A browser ignores an end
// tag such as </div>, </section> or </span> when one of them is open inside the element of that name; htmlparser2 pops
// through it. The MathML and SVG ones are left out: the rule is not applied while svg or math is open.
// select bounds every scope in the select parser of current browsers (0.2.54): "<div><select></div>x" keeps x in the
// select, as "<p>a<select></p>b" keeps b.
/** The elements of a tree the parser opened in the SVG or MathML namespace: svg, math and what is opened inside them outside
 * an integration point (0.2.55). A tr, td or caption there is no part of a table, and the readers of the tree ask this,
 * because the tree itself carries no namespace. */
export const FOREIGN_NODES = new WeakSet<object>();
/** The foreign namespace (1 SVG, 2 MathML) of each node in FOREIGN_NODES. */
export const FOREIGN_NS = new WeakMap<object, number>();

const FOREIGN_NAME = '#foreign';

export const SCOPE_BOUNDARY_TAGS = new Set(['applet', 'caption', 'html', 'table', 'td', 'th', 'marquee', 'object', 'select', 'template']);

/** The index of a select in the default scope of `open` (innermost first), or null. With `foreignAt` (the namespace of
 * each open element) the integration points of svg and math bound the scope too, as in a browser: in
 * "<select><math><mtext><input>" the input opens in the mtext (check round 10 of 0.2.55). */
function selectInScope(open: readonly string[], foreignAt?: (i: number) => number): number | null {
  for (let i = 0; i < open.length; i++) {
    const n = open[i]!;
    if (n === 'select') return i;
    const ns = foreignAt === undefined ? 0 : foreignAt(i);
    if (ns !== 0 && foreignSpecial(n, ns)) return null;
    if (TABLE_ONLY_BOUNDARY_TAGS.has(n) && !inTable(open, i)) continue;
    if (SCOPE_BOUNDARY_TAGS.has(n)) return null;
  }
  return null;
}

// Start tags for which htmlparser2 first closes an open select, option, button and the like as the current node, which a
// browser does not do: a button opens inside a select, and a select or an input start tag ends only a select in scope
// (EndTagParser.onopentagname). Up to 0.2.53 "<select>a<button>b</select>c" ended the select at the button.
const FORM_CONTROL_TAGS = new Set(['select', 'input', 'output', 'button', 'datalist', 'textarea']);

// The end tags of a table's structure search table scope, which only html, table and template bound: </tr> inside a
// table nested in a cell of that row is ignored, and </tr> in the cell itself closes the cell and the row.
const TABLE_SCOPE_END_TAGS = new Set(['table', 'tbody', 'thead', 'tfoot', 'tr', 'td', 'th', 'caption']);
const TABLE_SCOPE_BOUNDARY_TAGS = new Set(['html', 'table', 'template']);

// End tags a browser reads by other rules, left to htmlparser2: </template> closes without a scope check, </br> is a
// line break, and </body>, </html> and </form> have rules of their own. </select> is read with the scope rule and
// </option> and </optgroup> as "any other end tag" (0.2.54): "<select>a<object></select>b" keeps b in the object, and
// "<option>a<div></option>b" keeps b in the div. Up to 0.2.53 htmlparser2 popped to the element of that name.
const OTHER_RULE_TAGS = new Set(['template', 'colgroup', 'col', 'br', 'body', 'html', 'head', 'frameset']);

// End tags with a rule of their own in the "in body" insertion mode; every other name is read as "any other end tag",
// which a browser ignores when a special element is open inside the element of that name (0.2.54): "<span>a<div>b
// </span>c" keeps c in the div.
const OWN_RULE_END_TAGS = new Set([
  'address', 'article', 'aside', 'blockquote', 'button', 'center', 'details', 'dialog', 'dir', 'div', 'dl', 'fieldset',
  'figcaption', 'figure', 'footer', 'header', 'hgroup', 'listing', 'main', 'menu', 'nav', 'ol', 'pre', 'search',
  'section', 'select', 'summary', 'ul', 'form', 'p', 'li', 'dd', 'dt', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'applet',
  'marquee', 'object', 'template', 'body', 'html', 'br', 'table', 'caption', 'colgroup', 'col', 'tbody', 'tfoot', 'thead',
  'tr', 'td', 'th', 'head', 'frameset',
]);

/** The element the Markdown extractor writes where a Markdown container (a list, a list item, a blockquote) stands
 * between the raw elements written in front of a raw block (0.2.54): special, as those elements are, and no scope
 * boundary, so a heading or p start tag after it does not close a heading or p opened before it. */
export const CONTAINER_PLACEHOLDER = 'mpc-markdown-container';

/** Whether a browser reads the end tag of `name` as "any other end tag", which a special element open inside the
 * element of that name makes it ignore. */
export function readsAsAnyOther(name: string): boolean {
  return !OWN_RULE_END_TAGS.has(name) && !OTHER_RULE_TAGS.has(name);
}

// The special category of HTML: an "any other end tag" stops at one, and the adoption agency's furthest block is one.
// search and dialog are not in it: in the browser "<span>a<search>b</span>c" ends the span (measured 2026-12-06), while
// "<span>a<noscript>b</span>c" keeps c in the noscript, so noscript is (0.2.55, measured 2026-12-07).
const SPECIAL_TAGS = new Set([
  CONTAINER_PLACEHOLDER,
  'address', 'applet', 'area', 'article', 'aside', 'base', 'basefont', 'bgsound', 'blockquote', 'body', 'br', 'button',
  'caption', 'center', 'col', 'colgroup', 'dd', 'details', 'dir', 'div', 'dl', 'dt', 'embed', 'fieldset', 'figcaption',
  'figure', 'footer', 'form', 'frame', 'frameset', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'header', 'hgroup', 'hr',
  'html', 'iframe', 'img', 'input', 'keygen', 'li', 'link', 'listing', 'main', 'marquee', 'menu', 'meta', 'nav',
  'noembed', 'noframes', 'noscript', 'object', 'ol', 'p', 'param', 'plaintext', 'pre', 'script', 'section', 'select',
  'source', 'style', 'summary', 'table', 'tbody', 'td', 'template', 'textarea', 'tfoot', 'th', 'thead', 'title', 'tr',
  'track', 'ul', 'wbr', 'xmp',
]);
const FOREIGN_SPECIAL_TAGS = new Set(['mi', 'mo', 'mn', 'ms', 'mtext', 'annotation-xml', 'foreignObject', 'foreignobject', 'desc', 'title']);

/** Whether the end tag of a formatting element in a Markdown list or blockquote takes an element named `name` off the stack
 * from around the container without closing it: one that is neither special nor a formatting element nor foreign
 * (0.2.55, the lift of EndTagParser.adoption). */
export function liftsAcross(name: string): boolean {
  return !SPECIAL_TAGS.has(name) && !FORMATTING_TAGS.has(name) && name !== 'svg' && name !== 'math';
}

/** Whether HTML element `name` belongs to the special category (used by adoption agency furthest block selection). */
export function isSpecialTag(name: string): boolean {
  return SPECIAL_TAGS.has(name);
}

function isSpecial(open: Open): boolean {
  return open.foreign ? foreignSpecial(open.name, open.ns ?? 0) : SPECIAL_TAGS.has(open.name);
}

/** Whether a foreign element of namespace `ns` (1 SVG, 2 MathML) is special and bounds the scope: SVG's foreignObject, desc
 * and title, MathML's mi, mo, mn, ms, mtext and annotation-xml. */
function foreignSpecial(name: string, ns: number): boolean {
  return ns === 1 ? SVG_POINTS.has(name) : ns === 2 ? MATH_TEXT_POINTS.has(name) || name === 'annotation-xml' : FOREIGN_SPECIAL_TAGS.has(name);
}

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

function hasForeign(open: readonly string[]): boolean {
  for (const n of open) if (n === 'svg' || n === 'math') return true;
  return false;
}

/** Whether an element that bounds the default scope is open inside the element at `at` of `open` (innermost first). */
function boundedBefore(open: readonly string[], at: number, foreignAt?: (i: number) => number): boolean {
  for (let i = 0; i < at; i++) {
    const n = open[i]!;
    // With namespaces known, an SVG or MathML element bounds the scope only as one of its integration points.
    const ns = foreignAt?.(i) ?? 0;
    if (ns !== 0) {
      if (foreignSpecial(n, ns)) return true;
      continue;
    }
    if (TABLE_ONLY_BOUNDARY_TAGS.has(n) && !inTable(open, i)) continue;
    if (SCOPE_BOUNDARY_TAGS.has(n)) return true;
  }
  return false;
}

const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

/** The index of the innermost heading of any level in scope in `open` (innermost first), or null. */
function headingInScope(open: readonly string[]): number | null {
  for (let i = 0; i < open.length; i++) {
    const n = open[i]!;
    if (HEADING_TAGS.has(n)) return i;
    if (TABLE_ONLY_BOUNDARY_TAGS.has(n) && !inTable(open, i)) continue;
    if (SCOPE_BOUNDARY_TAGS.has(n)) return null;
  }
  return null;
}

/**
 * Whether a browser ignores the end tag of `name` where htmlparser2 would pop open elements for it: an element that
 * bounds the scope (SCOPE_BOUNDARY_TAGS, ul or ol for </li>, and only TABLE_SCOPE_BOUNDARY_TAGS for the end tag of a
 * table part) is open inside the innermost open element of that name; or, for an end tag read as "any other end tag"
 * (such as </span>), a special element such as a div, a list or a paragraph is (0.2.54).
 * `open` is the stack of open element names, the innermost first. Up to 0.2.51 htmlparser2 popped through such an
 * element on both sides, so "<div><template></div>" ended the template and what followed it was compared although a
 * browser keeps it inside the template. A formatting element's end tag runs the adoption agency in EndTagParser.
 */
export function scopeIgnoresEndTag(open: readonly string[], name: string, foreignAt?: (i: number) => number, foreignOpen?: boolean): boolean {
  if (name === 'colgroup' || name === 'col') {
    // A browser walks from the current node through the elements of svg or math, and one of that name is popped to.
    // At the first HTML element the HTML "in column group" rules read it: </colgroup> closes only when the current
    // node is colgroup and </col> is ignored, never closing an element in svg or math (as in
    // "<math><colgroup><mo><div><colgroup></colgroup>", check round 10 of 0.2.55).
    let i = 0;
    if (foreignAt !== undefined && (foreignOpen ?? hasForeign(open))) {
      for (; i < open.length && foreignAt(i) !== 0; i++) if (open[i] === name) return false;
    }
    return !(name === 'colgroup' && i === 0 && open[0] === 'colgroup');
  }
  if (OTHER_RULE_TAGS.has(name)) return false;
  if (foreignOpen ?? hasForeign(open)) return foreignAt === undefined ? false : foreignIgnoresEndTag(open, name, foreignAt);
  const at = open.indexOf(name);
  if (at <= 0) return false;
  const listItem = name === 'li';
  const anyOther = !OWN_RULE_END_TAGS.has(name);
  const bounds = TABLE_SCOPE_END_TAGS.has(name) ? TABLE_SCOPE_BOUNDARY_TAGS : SCOPE_BOUNDARY_TAGS;
  for (let i = 0; i < at; i++) {
    const n = open[i]!;
    if (anyOther && SPECIAL_TAGS.has(n)) return true;
    if (TABLE_ONLY_BOUNDARY_TAGS.has(n) && !inTable(open, i)) continue;
    if (bounds.has(n) || (listItem && (n === 'ul' || n === 'ol'))) return true;
  }
  return false;
}

/**
 * scopeIgnoresEndTag with svg or math open, `foreignAt(i)` telling which open elements are in the SVG or MathML
 * namespace (0.2.54). A browser walks from the current node through the foreign elements: one of that name is popped to,
 * as htmlparser2 pops it. At the first HTML element the HTML rules read the tag over the whole stack, where an HTML
 * integration point such as desc, foreignObject or mtext bounds the scope and is special, so "<div><svg><desc></div>"
 * ignores the </div>. Up to 0.2.53 htmlparser2 popped to the element of that name whenever svg or math was open.
 */
function foreignIgnoresEndTag(open: readonly string[], name: string, foreignAt: (i: number) => number): boolean {
  let first = 0;
  for (; first < open.length && foreignAt(first); first++) if (open[first] === name) return false;
  let at = -1;
  for (let j = first; j < open.length; j++) {
    if (!foreignAt(j) && open[j] === name) {
      at = j;
      break;
    }
  }
  // No HTML element of that name: the walk of the HTML rules stops at the integration point every HTML element inside
  // svg or math stands in.
  if (at === -1) return true;
  const listItem = name === 'li';
  const anyOther = !OWN_RULE_END_TAGS.has(name);
  const tableScope = TABLE_SCOPE_END_TAGS.has(name);
  const bounds = tableScope ? TABLE_SCOPE_BOUNDARY_TAGS : SCOPE_BOUNDARY_TAGS;
  for (let i = 0; i < at; i++) {
    const n = open[i]!;
    if (foreignAt(i)) {
      if ((anyOther || !tableScope) && foreignSpecial(n, foreignAt(i))) return true;
      continue;
    }
    if (anyOther && SPECIAL_TAGS.has(n)) return true;
    if (TABLE_ONLY_BOUNDARY_TAGS.has(n) && !inTable(open, i)) continue;
    if (bounds.has(n) || (listItem && (n === 'ul' || n === 'ol'))) return true;
  }
  return false;
}

// The start tags a browser reads by the table insertion modes, and the name that stands on htmlparser2's stack while it
// reads one of them (EndTagParser.onopentagname). No element can have that name: it holds a space.
const TABLE_START_TAGS = new Set(['caption', 'colgroup', 'col', 'tbody', 'thead', 'tfoot', 'tr', 'td', 'th', 'table']);
const PLACEHOLDER = ' table start';
// The name an open form has on htmlparser2's stack while it reads a form start tag a browser does not drop.
const HIDDEN_FORM = ' form';
// The end tags a browser implies before a </form> (generate implied end tags).
const IMPLIED_END_TAGS = new Set(['dd', 'dt', 'li', 'optgroup', 'option', 'p', 'rb', 'rp', 'rt', 'rtc']);

// Start tags that close an open p in a browser when one is in button scope (the "in body" insertion mode of HTML).
// htmlparser2 closes a p for some of them, and only while the p is the innermost element. <form> closes it only while
// no form is open (0.2.54); EndTagParser leaves a second one to htmlparser2, which drops it as a browser does.
const P_CLOSING_TAGS = new Set([
  'address', 'article', 'aside', 'blockquote', 'center', 'details', 'dialog', 'dir', 'div', 'dl', 'fieldset',
  'figcaption', 'figure', 'footer', 'header', 'hgroup', 'main', 'menu', 'nav', 'ol', 'p', 'search', 'section',
  'summary', 'ul', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'listing', 'li', 'dd', 'dt', 'plaintext', 'table', 'hr',
  'xmp', 'form',
]);

// The formatting elements a browser keeps on its list of active formatting elements and opens again inside the next
// element after a block or a paragraph closed them (0.2.54). Up to 0.2.53 a paragraph with one of them open inside it
// stayed open, because closing it would have dropped the formatting element and its attributes from what follows.
export const FORMATTING_TAGS: ReadonlySet<string> = new Set(['a', 'b', 'big', 'code', 'em', 'font', 'i', 'nobr', 's', 'small', 'strike', 'strong', 'tt', 'u']);

// Elements that put a marker on the list of active formatting elements (cells and captions only inside a table).
const MARKER_TAGS = new Set(['applet', 'marquee', 'object', 'template']);

/** Whether the element at `i` of `open` (the open element names, the innermost first) put a marker on the list of
 * active formatting elements when it opened: applet, marquee, object, template, or a cell or caption in a table. */
export function putsMarker(open: readonly string[], i: number): boolean {
  const n = open[i]!;
  return MARKER_TAGS.has(n) || (TABLE_ONLY_BOUNDARY_TAGS.has(n) && inTable(open, i));
}

// Start tags a browser inserts without reconstructing the active formatting elements first: the block and paragraph
// closing tags (but xmp), the list items, the table and its parts, the head elements, and a few with rules of their own.
const NO_RECONSTRUCT_TAGS = new Set([
  ...[...P_CLOSING_TAGS].filter((n) => n !== 'xmp'), 'table', 'caption', 'col', 'colgroup', 'tbody', 'td', 'tfoot',
  'th', 'thead', 'tr', 'base', 'basefont', 'bgsound', 'link', 'meta', 'noframes', 'script', 'style', 'template', 'title',
  'html', 'body', 'head', 'frameset', 'frame', 'textarea', 'iframe', 'noembed', 'param', 'source', 'track', 'rb', 'rtc',
  'rp', 'rt',
]);

// Elements whose content is text a browser inserts as it stands, with no formatting element opened for it.
export const RAW_TEXT_TAGS: ReadonlySet<string> = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes']);

// A character that is not HTML white space.
const NON_SPACE = /[^\t\n\f\r ]/;

// The elements whose white space a browser inserts in the table itself (a table's structure as the current node).
const TABLE_MODE_TAGS = new Set(['table', 'tbody', 'thead', 'tfoot', 'tr']);

// HTML start tags that end foreign content (svg, math) in a browser; font only with a color, face or size, which the
// name alone cannot tell, so it is left out.
const BREAKOUT_TAGS = new Set([
  'b', 'big', 'blockquote', 'body', 'br', 'center', 'code', 'dd', 'div', 'dl', 'dt', 'em', 'embed', 'h1', 'h2', 'h3',
  'h4', 'h5', 'h6', 'head', 'hr', 'i', 'img', 'li', 'listing', 'menu', 'meta', 'nobr', 'ol', 'p', 'pre', 'ruby', 's',
  'small', 'span', 'strong', 'strike', 'sub', 'sup', 'table', 'tt', 'u', 'ul', 'var',
]);

/** How many elements a browser pops for the start tag `name` of an element that closes an open paragraph, other than
 * <table> (tableStartPops): the paragraph in button scope with every element open inside it, as in "<p>a<li>",
 * "<p>a<span><div>" or "<p>a<b><div>". null where the rule is not applied: another name, svg or math open, no paragraph
 * in button scope, or another element that closes a paragraph, a form, a select or a template open inside it
 * (paragraphStop). */
export function blockStartPops(open: readonly string[], name: string, foreignAt?: (i: number) => number): number | null {
  if (name === 'table' || !P_CLOSING_TAGS.has(name)) return null;
  if (name === 'form' && open.includes('form')) return null;
  if (foreignAt === undefined) for (const n of open) if (n === 'svg' || n === 'math') return null;
  for (let i = 0; i < open.length; i++) {
    const n = open[i]!;
    // With the namespaces known, an element in svg or MathML bounds the scope: the one between the current node and a
    // paragraph is the mi, mtext, foreignObject or other point that holds HTML, so a paragraph inside a mi still ends
    // ("<math><mi><p hidden>a<li>x" shows x, 0.2.54) and one outside the math does not.
    if (foreignAt !== undefined && foreignAt(i) !== 0) return null;
    if (n === 'p') return i + 1;
    if (paragraphStop(n)) return null;
    if (TABLE_ONLY_BOUNDARY_TAGS.has(n) && !inTable(open, i)) continue;
    if (n === 'button' || SCOPE_BOUNDARY_TAGS.has(n)) return null;
  }
  return null;
}


/** An element open inside a paragraph that keeps the paragraph rules away from it: another element that closes a
 * paragraph (a browser closed the paragraph when it started, so the stack holds a shape a browser never builds), a
 * form, a select, inside which a browser keeps the paragraph open ("<p hidden>a<select>b<div>c" hides c), or a
 * template, inside which other rules read the tag. Up to 0.2.53 a formatting element stopped the rule too. */
function paragraphStop(n: string): boolean {
  return P_CLOSING_TAGS.has(n) || n === 'select' || n === 'template';
}

// HTML tag names that affect stack summary fields beyond sDepth, sBname and sPDepth in plain body mode.
const SUMMARY_COMPLEX_HTML_TAGS = new Set(['template', 'select', 'table', 'html', 'body', 'svg', 'math', 'tr', 'tbody']);
// Non-p HTML tag names that reset sPDepth to -1 when opened outside a table.
const P_RESET_PLAIN_TAGS = new Set([
  ...P_CLOSING_TAGS,
  'button',
  ...[...SCOPE_BOUNDARY_TAGS].filter((t) => !TABLE_ONLY_BOUNDARY_TAGS.has(t)),
]);

/** How many elements a browser pops for a <li>, <dd> or <dt> start tag: an open list item of the same kind (li, or dd
 * and dt) with everything open inside it, found from the current node past elements that are not special, as in
 * "<li><b>x<li>". null where none is closed. htmlparser2 closes one only while it is the innermost element. */
export function itemStartPops(open: readonly string[], name: string, foreignAt?: (i: number) => number): number | null {
  if (name !== 'li' && name !== 'dd' && name !== 'dt') return null;
  if (foreignAt === undefined) for (const n of open) if (n === 'svg' || n === 'math') return null;
  for (let i = 0; i < open.length; i++) {
    const n = open[i]!;
    if (foreignAt !== undefined && foreignAt(i) !== 0) return null;
    if (name === 'li' ? n === 'li' : n === 'dd' || n === 'dt') return i + 1;
    if (SPECIAL_TAGS.has(n) && n !== 'address' && n !== 'div' && n !== 'p') return null;
  }
  return null;
}

type TableMode = 'body' | 'table' | 'group' | 'row' | 'cell' | 'caption' | 'colgroup';

/** The insertion mode a browser is in for the stack `open` (innermost first) with its first `from` elements popped,
 * and the index of the element that sets it, the way a browser resets the mode from its stack. A cell, row, row group,
 * caption or column group that htmlparser2 opened outside a table (inTable) is passed over, as a browser never opened
 * it. null where a template sets the mode, which this rule leaves to htmlparser2. A select inside a table is closed by
 * these tags (tableStartPops). */
function tableModeAt(open: readonly string[], from: number): { mode: TableMode | 'select'; at: number } | null {
  for (let i = from; i < open.length; i++) {
    const n = open[i]!;
    if (n === 'template') return null;
    if (n === 'select') return selectInTable(open, i) ? { mode: 'select', at: i } : null;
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

/** Whether the select at `i` stands in a table, with no template between: a browser reads it "in select in table". */
function selectInTable(open: readonly string[], i: number): boolean {
  for (let j = i + 1; j < open.length; j++) {
    const n = open[j]!;
    if (n === 'template') return false;
    if (n === 'table') return true;
  }
  return false;
}

/** How many elements a browser pops for a <table> start tag read in body: the paragraph it closes when one is open in
 * button scope, with every element open inside it, counted from the first `from` elements already popped. A page in
 * quirks mode keeps the paragraph open (0.2.54). With an element of paragraphStop open inside the paragraph none is
 * popped, as in "<p>a<li hidden><table>", where a browser closed the paragraph at the <li>. */
function paragraphPops(open: readonly string[], from: number, quirks: boolean): number {
  if (quirks) return from;
  for (let i = from; i < open.length; i++) {
    const n = open[i]!;
    if (n === 'p') return i + 1;
    if (paragraphStop(n)) break;
    // The integration point the tag stands in bounds the button scope, so a paragraph outside the svg or math stays open.
    if (n === 'svg' || n === 'math') break;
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
 * caption; a <table> start tag directly in a table part ends the open table; one in a select in a table closes the
 * select first (0.2.54); and a <table> start tag in body closes an open paragraph in button scope, with an inline or a
 * formatting element open in it, unless the page is read in quirks mode. htmlparser2 closes only the innermost element
 * and only some of these, so up to 0.2.52 "<table><div hidden><tr><td>x" kept x inside the hidden div.
 * A start tag of a table part outside any table, which a browser ignores, is left to htmlparser2, and so is a tag read
 * while an svg or math stands between it and the element that sets the insertion mode, with two exceptions (0.2.55).
 * The caller reads the tag as an HTML one, so it stands in an integration point of that svg or math, and a browser reads
 * it by the insertion mode that was current when the svg or math opened. An svg or math in a table, a row group, a row
 * or a column group, which a browser moved in front of the table while it stayed in the table's mode, as in
 * "<table><math><mtext><div><table>": a <table> start tag ends the open table with the svg or math in it, and a row or
 * cell start tag closes back to the table context. An svg or math in a cell or a caption: a table part's start tag closes
 * the cell or caption with the svg or math in it, while a <table> start tag opens a table inside the integration point
 * and is left to htmlparser2. A table that is itself open inside an integration point sets the mode as any table does;
 * one that stands in svg or math with no integration point between is foreign and leaves the tag to htmlparser2.
 * Up to 0.2.54 every one of these tags opened inside the element around it, such as a hidden div.
 */
export function tableStartPops(open: readonly string[], name: string, quirks = false): number | null {
  let pops = 0;
  for (;;) {
    const m = tableModeAt(open, pops);
    if (m === null) return pops > 0 ? pops : null;
    if (!integratedAbove(open, m.at)) return pops > 0 ? pops : null;
    let foreign = false;
    for (let i = pops; i < m.at && i < open.length; i++) if (open[i] === 'svg' || open[i] === 'math') foreign = true;
    if (foreign) {
      const tableLevel = m.mode === 'table' || m.mode === 'group' || m.mode === 'row' || m.mode === 'colgroup';
      const cellLevel = (m.mode === 'cell' || m.mode === 'caption') && name !== 'table';
      // In body the tag is read by the body rule in the integration point too, so a <table> start tag keeps an open
      // paragraph there in quirks mode, as it does outside svg and math (check round 10 of 0.2.55).
      if (!tableLevel && !cellLevel && m.mode !== 'body') return pops > 0 ? pops : null;
    }
    const before = pops;
    switch (m.mode) {
      case 'select': {
        // A table start tag closes a select foster-parented in table, row-group or row mode;
        // in a cell or caption it opens inside the select (Chrome 156, HTML customizable select).
        if (name === 'table') {
          const below = tableModeAt(open, m.at + 1)?.mode;
          if (below !== 'table' && below !== 'group' && below !== 'row') return paragraphPops(open, pops, quirks);
        }
        pops = m.at + 1;
        break;
      }
      case 'body':
        if (name === 'table') return paragraphPops(open, pops, quirks);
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
        if (name === 'table') return paragraphPops(open, pops, quirks);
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

/** Whether every svg or math above the element at `at` of `open` (innermost first) is entered through an integration
 * point between the two, as an HTML table inside an mtext or a foreignObject is. Without one, the element is foreign. */
function integratedAbove(open: readonly string[], at: number): boolean {
  let point = false;
  for (let i = at + 1; i < open.length; i++) {
    const n = open[i]!;
    if (n === 'svg' || n === 'math') {
      if (!point) return false;
      point = false;
    } else if (FOREIGN_SPECIAL_TAGS.has(n)) point = true;
  }
  return true;
}

/** Whether a browser ignores the start tag `name` of a table part (a row, cell, row group, caption, column or column
 * group) because no table is open to hold it (tableModeAt reads body). `open` is the stack of open element names, the
 * innermost first. htmlparser2 opens it, so up to 0.2.52 "<div><tr hidden>x" hid x, and the stray row could take a
 * closing tag such as </div> meant for an element around it. */
export function strayTablePart(open: readonly string[], name: string, inPoint = false): boolean {
  if (name === 'table' || !TABLE_START_TAGS.has(name)) return false;
  // `inPoint`: the caller read the tag in an integration point of svg or math, where a browser reads it by the body rule
  // when no table part is open, so "<svg><desc><caption>" drops the caption (check round 10 of 0.2.55). Without it an
  // open svg or math leaves the tag to htmlparser2, as up to 0.2.54.
  if (!inPoint) for (const n of open) if (n === 'svg' || n === 'math') return false;
  const m = tableModeAt(open, 0);
  if (m !== null) return m.mode === 'body';
  // A select outside a table ignores it too, as in "<select><td><input>x", where the input then ends the select and x
  // follows it (check round 10 of 0.2.55); in a template the tag is left to htmlparser2.
  for (const n of open) {
    if (n === 'template') return false;
    if (n === 'select') return true;
  }
  return false;
}

/**
 * How many open elements a browser pops for </tr> or </tbody> when no element of that name is open in table scope but
 * the browser opened one itself: it gives a cell written directly in a table or a row group a row, and a cell or row
 * written directly in a table a row group. </tr> then closes the cell with everything open in it, and </tbody> closes
 * the cell and the row as well. null where no such element is implied or the tag has one of its own, which htmlparser2
 * and the scope rule read. Up to 0.2.52 "<table hidden><td>x</tr>y" kept y in the hidden cell.
 * With `foreignAt` (which open elements are in svg or math) the foreign elements are read as a browser reads them (0.2.55):
 * an end tag of the name of an element in svg or math above the first HTML element is that element's own, and otherwise
 * the foreign elements are passed over, because the insertion mode did not change when they were opened and the end tag
 * is read by it with them on the stack: "<table><tr><td><svg></tbody>x" closes the cell, the row and the implied row
 * group, and x is outside the table. Up to 0.2.54 the end tag was ignored while svg or math was open.
 */
export function impliedEndPops(open: readonly string[], name: string, foreignAt?: (i: number) => number): number | null {
  if (name !== 'tr' && name !== 'tbody') return null;
  if (foreignAt === undefined) {
    for (const n of open) if (n === 'svg' || n === 'math') return null;
  } else {
    for (let i = 0; i < open.length && foreignAt(i) !== 0; i++) if (open[i] === name) return null;
    // Whatever the foreign elements are called, none of them is a table part: the names are replaced one for one, so the
    // counts below stay counts of the open elements.
    open = open.map((n, i) => (foreignAt(i) !== 0 ? FOREIGN_NAME : n));
  }
  const m = tableModeAt(open, 0);
  if (m === null || m.mode === 'select' || (m.mode !== 'cell' && (m.mode !== 'row' || name !== 'tbody'))) return null;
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

// Public identifiers a browser reads in quirks mode: a doctype whose public identifier starts with one of these
// (compared without case), is one of QUIRKS_PUBLIC_IDS, or, without a system identifier, starts with one of
// QUIRKS_PUBLIC_IF_NO_SYSTEM.
const QUIRKS_PUBLIC_PREFIXES = [
  '+//silmaril//dtd html pro v0r11 19970101//', '-//as//dtd html 3.0 aswedit + extensions//',
  '-//advasoft ltd//dtd html 3.0 aswedit + extensions//', '-//ietf//dtd html 2.0 level 1//',
  '-//ietf//dtd html 2.0 level 2//', '-//ietf//dtd html 2.0 strict level 1//', '-//ietf//dtd html 2.0 strict level 2//',
  '-//ietf//dtd html 2.0 strict//', '-//ietf//dtd html 2.0//', '-//ietf//dtd html 2.1e//', '-//ietf//dtd html 3.0//',
  '-//ietf//dtd html 3.2 final//', '-//ietf//dtd html 3.2//', '-//ietf//dtd html 3//', '-//ietf//dtd html level 0//',
  '-//ietf//dtd html level 1//', '-//ietf//dtd html level 2//', '-//ietf//dtd html level 3//',
  '-//ietf//dtd html strict level 0//', '-//ietf//dtd html strict level 1//', '-//ietf//dtd html strict level 2//',
  '-//ietf//dtd html strict level 3//', '-//ietf//dtd html strict//', '-//ietf//dtd html//',
  '-//metrius//dtd metrius presentational//', '-//microsoft//dtd internet explorer 2.0 html strict//',
  '-//microsoft//dtd internet explorer 2.0 html//', '-//microsoft//dtd internet explorer 2.0 tables//',
  '-//microsoft//dtd internet explorer 3.0 html strict//', '-//microsoft//dtd internet explorer 3.0 html//',
  '-//microsoft//dtd internet explorer 3.0 tables//', '-//netscape comm. corp.//dtd html//',
  '-//netscape comm. corp.//dtd strict html//', "-//o'reilly and associates//dtd html 2.0//",
  "-//o'reilly and associates//dtd html extended 1.0//", "-//o'reilly and associates//dtd html extended relaxed 1.0//",
  '-//sq//dtd html 2.0 hotmetal + extensions//',
  '-//softquad software//dtd hotmetal pro 6.0::19990601::extensions to html 4.0//',
  '-//softquad//dtd hotmetal pro 4.0::19971010::extensions to html 4.0//', '-//spyglass//dtd html 2.0 extended//',
  '-//sun microsystems corp.//dtd hotjava html//', '-//sun microsystems corp.//dtd hotjava strict html//',
  '-//w3c//dtd html 3 1995-03-24//', '-//w3c//dtd html 3.2 draft//', '-//w3c//dtd html 3.2 final//',
  '-//w3c//dtd html 3.2//', '-//w3c//dtd html 3.2s draft//', '-//w3c//dtd html 4.0 frameset//',
  '-//w3c//dtd html 4.0 transitional//', '-//w3c//dtd html experimental 19960712//',
  '-//w3c//dtd html experimental 970421//', '-//w3c//dtd w3 html//', '-//w3o//dtd w3 html 3.0//',
  '-//webtechs//dtd mozilla html 2.0//', '-//webtechs//dtd mozilla html//',
];
const QUIRKS_PUBLIC_IDS = new Set(['-//w3o//dtd w3 html strict 3.0//en//', '-/w3c/dtd html 4.0 transitional/en', 'html']);
const QUIRKS_PUBLIC_IF_NO_SYSTEM = ['-//w3c//dtd html 4.01 frameset//', '-//w3c//dtd html 4.01 transitional//'];
const QUIRKS_SYSTEM_ID = 'http://www.ibm.com/data/dtd/v11/ibmxhtml1-transitional.dtd';

/** Whether a browser reads a page with the doctype `value` (the declaration without "<" and ">", as htmlparser2
 * gives it: "!DOCTYPE html ...") in quirks mode. A doctype the tokenizer flags as broken counts as quirks. */
export function doctypeQuirks(value: string): boolean {
  const m = /^!?doctype/i.exec(value);
  if (m === null) return true;
  let s = value.slice(m[0].length);
  const ws = /^[\t\n\f\r ]*/;
  s = s.replace(ws, '');
  const nameMatch = /^[^\t\n\f\r ]+/.exec(s);
  if (nameMatch === null) return true;
  const name = nameMatch[0].toLowerCase();
  s = s.slice(nameMatch[0].length).replace(ws, '');
  let publicId: string | null = null;
  let systemId: string | null = null;
  const quoted = (rest: string): { id: string; rest: string } | null => {
    const q = rest[0];
    if (q !== '"' && q !== "'") return null;
    const end = rest.indexOf(q, 1);
    if (end === -1) return null;
    return { id: rest.slice(1, end), rest: rest.slice(end + 1) };
  };
  if (s !== '') {
    const kw = s.slice(0, 6).toLowerCase();
    if (kw === 'public') {
      let rest = s.slice(6);
      if (!/^[\t\n\f\r ]/.test(rest) && rest[0] !== '"' && rest[0] !== "'") return true;
      rest = rest.replace(ws, '');
      const p = quoted(rest);
      if (p === null) return true;
      publicId = p.id;
      rest = p.rest;
      const after = rest.replace(ws, '');
      if (after !== '') {
        const sy = quoted(after);
        if (sy === null) return true;
        // Text after the system identifier is a parse error that does not force quirks mode: the name and the
        // identifiers still decide, so PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN" "" "" is quirks (0.2.54).
        systemId = sy.id;
      }
    } else if (kw === 'system') {
      let rest = s.slice(6);
      if (!/^[\t\n\f\r ]/.test(rest) && rest[0] !== '"' && rest[0] !== "'") return true;
      rest = rest.replace(ws, '');
      const sy = quoted(rest);
      if (sy === null) return true;
      systemId = sy.id;
    } else {
      return true;
    }
  }
  if (name !== 'html') return true;
  if (publicId !== null) {
    const p = publicId.toLowerCase();
    if (QUIRKS_PUBLIC_IDS.has(p)) return true;
    if (QUIRKS_PUBLIC_PREFIXES.some((x) => p.startsWith(x))) return true;
    // The standard asks for a missing system identifier here; browsers also take an empty one, such as
    // PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN" "", for missing and read the page in quirks mode (0.2.54).
    if ((systemId === null || systemId === '') && QUIRKS_PUBLIC_IF_NO_SYSTEM.some((x) => p.startsWith(x))) return true;
  }
  if (systemId !== null && systemId.toLowerCase() === QUIRKS_SYSTEM_ID) return true;
  return false;
}

/** A parse stopped because the tree is deeper than the caller allows (EndTagParser.stopDepth): `depth` is how deep it
 * was where it stopped, a lower bound of the depth the whole document has. */
export class ParseDepthStop extends Error {
  constructor(readonly depth: number) {
    super(`The parse stopped at nesting depth ${depth}.`);
  }
}

/** htmlparser2's parseDocument, with end tags read by the scope rule (scopeIgnoresEndTag), table start tags by the
 * table rule (tableStartPops), formatting elements by the list of active formatting elements and the adoption agency;
 * with `page`, the doctype decides quirks mode, and with `strays` (by default `page`) a table part's start tag outside a
 * table is dropped (strayTablePart). `depthCap` is the caller's depth limit with a margin (EndTagParser.depthCap), and
 * with `stopDepth` the parse throws ParseDepthStop once the tree is deeper than that for good. */
export function parseHtmlDocument(data: string, options: ParserOptions & DomHandlerOptions = {}, page = false, depthCap = DEFAULT_DEPTH_CAP, strays = page, stopDepth = Number.POSITIVE_INFINITY, cutStopDepth = Number.POSITIVE_INFINITY): Document {
  const handler = new TreeHandler(undefined, options);
  const parser = new EndTagParser(handler, options, handler);
  parser.stopDepth = stopDepth;
  parser.cutStopDepth = cutStopDepth;
  parser.dropStrayParts = strays;
  parser.detectQuirks = page;
  parser.depthCap = depthCap;
  parser.endTag = (name) => scopeIgnoresEndTag(parser.openNames(), name, (i) => parser.foreignAt(i), parser.foreignRootOpen());
  parser.end(data);
  return handler.root;
}
