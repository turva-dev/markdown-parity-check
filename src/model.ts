// Shared block model used by both the HTML and Markdown extractors and by the comparison core.

export type BlockType = 'heading' | 'paragraph' | 'listItem' | 'table' | 'code';

export interface Link {
  /** Visible anchor text, strictly normalized. */
  text: string;
  /** The anchor text as a report shows it, set only when the credential masking needs the white space the comparison
   * text has lost. Never compared. */
  shown?: string;
  /** Href as the parser returned it, with character references decoded, before resolution against a base URL. */
  rawHref: string;
  /** Href resolved against the document base, or null when it could not be resolved. */
  resolved: string | null;
  /** The base the target was resolved against hides user information, so a report shows rawHref in place of
   * resolved (markBaseMaskedLinks). Never compared. */
  baseMasked?: boolean;
  /** What a report shows for a link such as #x that leads to the page itself, set with baseMasked: the masked address of
   * the page (markBaseMaskedLinks). Never compared. */
  pageShown?: string;
  /** A target that the page's own <base href> resolved to another address than the base URL of the caller gives, or that
   * the caller gave no base URL for. A side without a base cannot be confirmed to point to the same place with the same
   * written target (compare.ts). Never shown. */
  viaDeclaredBase?: boolean;
  /** Set on an unresolved target when the page's own <base href> is relative and the caller gave no base URL: the target
   * as a reference from the address of the page, or null when that cannot be told. Never shown. */
  baseRef?: string | null;
  /** The link was made by GFM out of a hidden part of a URL (a query value, the fragment or user information), so
   * a report shows neither its text nor its target. See insideHiddenUrlPart in normalize.ts. */
  masked?: boolean;
}

export interface Location {
  /** 1-based line in the source text when the parser supplied a position. */
  line?: number;
  /** For HTML: a tag path such as main > p:nth-of-type(3). */
  path?: string;
  /** 0-based index of the block within the extracted block list. */
  blockIndex: number;
}

export interface Block {
  type: BlockType;
  /** Comparison text after strictNormalize: case kept, NFC applied, ZERO_WIDTH characters removed, whitespace collapsed. */
  text: string;
  /** The text as a report shows it, set only when the credential masking needs the white space the comparison text
   * has lost (a credential with a tab or a line break inside it). Never compared, never aligned. */
  shown?: string;
  /** Loosely normalized text, used for alignment and to classify minor text differences. */
  loose: string;
  /** Heading depth 1..6 for headings. */
  depth?: number;
  /** Table cells row by row, strictly normalized. Only for type 'table'. */
  cells?: string[][];
  /** The cells as a report shows them, set together with shown. Never compared. */
  cellsShown?: string[][];
  /** Only for type 'table', HTML side: a cell carries a rowspan or colspan, so a plain row/column reading cannot
   * place its value reliably. compare.ts skips the cell-by-cell check for this block and relies on the
   * EXTRACTION_TABLE_SPAN_NOT_COMPARED issue extraction already raised (0.2.16). */
  spanned?: boolean;
  /** Code content after normalizeCode: line endings normalized to LF and trailing newlines removed. Only for type 'code'. */
  code?: string;
  /** Where a list item sits in its list. Only for type 'listItem' (0.2.13). */
  list?: ListInfo;
  links: Link[];
  numbers: string[];
  location: Location;
}

export interface ListInfo {
  /** A numbered list (ol, or a Markdown list with numbers). */
  ordered: boolean;
  /** Nesting level, 0 for a top-level list. */
  depth: number;
  /** The number the item shows, only in a numbered list: the list start or the item value, counted on. */
  ordinal?: number;
  /** Task item state: true checked, false unchecked, null when the item has no checkbox. */
  checked: boolean | null;
}

export interface Extraction {
  blocks: Block[];
  /** How the main content was selected. */
  strategy: string;
  /** high: user selector / main / article. low: body fallback. */
  confidence: 'high' | 'low';
  /** Non-fatal notes from the extractor. */
  notes: string[];
  /** Coverage issues that must be visible in the report: content the extractor parsed unusually or skipped. */
  issues: ExtractionIssue[];
}

export interface ExtractionIssue {
  code: string;
  severity: 'warning' | 'info';
  message: string;
  line?: number;
  excerpt?: string;
}

export type Severity = 'error' | 'warning' | 'info';
export type Direction = 'html_only' | 'markdown_only' | 'both';

export interface FindingSide {
  line?: number;
  path?: string;
  blockIndex?: number;
  excerpt?: string;
}

export interface Finding {
  code: string;
  severity: Severity;
  direction: Direction;
  message: string;
  html?: FindingSide;
  markdown?: FindingSide;
  before?: string;
  after?: string;
}
