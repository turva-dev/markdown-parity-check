// The comparison core: aligns blocks and turns the alignment into findings. Pure and network-free.

import { align, resolveLimits, AlignmentLimitError, UNCERTAIN_THRESHOLD, type AlignmentLimits, type Pair } from './align.js';
import type { Block, Extraction, Finding, FindingSide, Link, ListInfo } from './model.js';
import { codeWhitespaceKey, excerpt, extractNumbers, hrefDifference, HrefForms, type HrefRelation, looseNormalize, maskBareTarget, maskBareUserinfo, maskHref, movedUserinfoMask, redactText, referenceApartFrom, referencesApart, relativeHrefExcludes, relativeHrefRelation, textKey, trimHref, visibleNumbers } from './normalize.js';

export interface Coverage {
  htmlBlocks: number;
  markdownBlocks: number;
  htmlMatched: number;
  markdownMatched: number;
  /** Matched share of HTML blocks, 0..1. */
  htmlRatio: number;
  markdownRatio: number;
}

export interface CompareResult {
  findings: Finding[];
  coverage: Coverage;
}

// The excerpt masks the whole block text before it cuts it, so it is computed once per block. Up to 0.2.11 every
// finding computed it again, and a block with thousands of link findings did that thousands of times (0.2.12).
const sides = new WeakMap<Block, FindingSide>();

/** The text of a block as a report shows it: the display text when the credential masking needed one, else the
 * comparison text. Nothing is compared through it. */
const shownText = (b: Block): string => b.shown ?? b.text;

function side(b: Block): FindingSide {
  let s = sides.get(b);
  if (!s) {
    s = { line: b.location.line, path: b.location.path, blockIndex: b.location.blockIndex, excerpt: excerpt(b.type === 'code' ? (b.code ?? b.text) : shownText(b)) };
    sides.set(b, s);
  }
  return { ...s };
}

function label(b: Block): string {
  switch (b.type) {
    case 'heading':
      return `heading (h${b.depth ?? '?'})`;
    case 'listItem':
      return 'list item';
    case 'code':
      return 'code block';
    default:
      return b.type;
  }
}

/** The values of a that b does not account for, one for one, in the order of a. */
function unmatched(a: string[], b: string[]): string[] {
  const left = new Map<string, number>();
  for (const v of b) left.set(v, (left.get(v) ?? 0) + 1);
  const out: string[] = [];
  for (const v of a) {
    const n = left.get(v) ?? 0;
    if (n > 0) left.set(v, n - 1);
    else out.push(v);
  }
  return out;
}

/**
 * The numbers each side has that the other lacks, or both lists when the multisets are equal and only the order
 * differs; null when the lists are equal. Counted with a map: up to 0.2.11 every value was looked up with indexOf
 * and removed with splice, so one block with 20 000 numbers took two seconds (found by an outside review
 * 2026-09-26). The result is the same.
 * @internal Exported for test/compare-links.test.ts.
 */
export function diffNumbers(a: string[], b: string[]): { before: string[]; after: string[] } | null {
  if (a.length === b.length && a.every((v, i) => v === b[i])) return null;
  const before = unmatched(a, b);
  const after = unmatched(b, a);
  if (before.length === 0 && after.length === 0) return { before: a, after: b }; // same multiset, different order
  return { before, after };
}

// What a finding shows of a link. A link GFM made out of a hidden part of a URL shows neither text nor target.
const linkText = (l: Link, other?: Link) => (l.masked || other?.masked ? '***' : redactText(l.shown ?? l.text));
// maskBareUserinfo runs before maskHref as well as after it: maskHref drops the fragment, and a target such as
// `user:secret@host.example#a=b` has no other delimiter, so after maskHref the shape would no longer be recognised.
// movedUserinfoMask reads the written target first: a target such as `https:/user:secret@host.example/x` resolves
// against a base of the same scheme into a path that holds the user information, and only the scheme is shown then.
// A link resolved against a base that hides user information is shown as written (baseMasked, markBaseMaskedLinks).
// maskBareTarget reads a target without its tabs, line feeds and carriage returns, as the URL parser does (0.2.59, n55).
// Such a link to the page itself, as #x, names no address as it is written, so where the finding shows resolved targets it
// is shown as the masked address of the page (0.2.75).
const linkHref = (l: Link, href: string): string => {
  if (l.masked) return '***';
  const shown = movedUserinfoMask(l.rawHref) ?? maskBareUserinfo(maskHref(maskBareTarget(l.baseMasked ? l.rawHref : href)));
  return shown === '' && l.baseMasked && href === l.resolved ? l.pageShown ?? shown : shown;
};

/**
 * Pairs the HTML block's links with the Markdown block's, in three steps.
 *
 * 1. Links whose text occurs equally often on both sides pair in document order: the first "download" with the
 * first "download". Up to 0.2.12 every link took any unused link with the same text and target, so two links with
 * the same text and swapped targets passed with no finding (0.2.13, found by an outside review 2026-09-26).
 * 2. Links whose text occurs a different number of times pair in order of occurrence too (MP-14). When the targets of
 * the shorter side appear in the same order among the targets of the longer side, they pair with those, so a link
 * added or removed anywhere is one addition or one missing link and nothing else. Otherwise the first links of the
 * two sides pair by position and the surplus is missing or added, so a swap that comes with an added link is two
 * target changes and an addition. Up to 0.2.33 each HTML link took the first Markdown link with the same text and
 * target, which paired such a swap as no change and hid it. Every target comparison counts as work, so maxWork bounds
 * the total the way maxSimilarityWork bounds align's own similarity search (0.2.16).
 * 3. What is still unpaired pairs by loosely normalized text, the same way as step 1 and then in order, so a link
 * whose text differs only in case or punctuation is one changed text and not a missing and an added link (0.2.13).
 * When every link has found a pair and some pairs cross, the reader of the same words meets the links in another order
 * than the pairs say: "here" and "here," can change places while the text of the block stays the same. The links then
 * pair by position (0.3.1). That holds when the two texts are the same (sameText) or when the labels are the same in
 * order; in a text that says something else, a moved link is only a moved link. So is a label of punctuation alone, which
 * a loose reading does not see, unless the texts are the same to the character. The pairs by position are taken only when
 * they tell more changed targets than the pairs by label: a link "C" that leads to the place of the link "C#" is a
 * changed target too, although each place in the text still leads where it did.
 * @internal Exported for test/compare-links.test.ts.
 */
export function pairLinks(hLinks: Link[], mLinks: Link[], maxWork = Number.POSITIVE_INFINITY, sameText: 'no' | 'loose' | 'strict' = 'no'): { pairs: Array<[number, number]>; missing: number[]; added: number[] } {
  const used = new Array<boolean>(mLinks.length).fill(false);
  const byText = (links: Link[]) => {
    const out = new Map<string, number[]>();
    links.forEach((l, i) => {
      const list = out.get(l.text);
      if (list) list.push(i);
      else out.set(l.text, [i]);
    });
    return out;
  };
  const hByText = byText(hLinks);
  const mByText = byText(mLinks);
  let work = 0;
  const forms = new HrefForms();
  const same = (hi: number, mi: number): boolean => {
    work++;
    if (work > maxWork) {
      throw new AlignmentLimitError(`Comparison limit exceeded: pairing links by shared text needs more than ${maxWork} comparisons among ${hLinks.length} HTML and ${mLinks.length} Markdown links. Narrow the HTML content with --selector or compare a smaller page.`);
    }
    return sameTarget(hLinks[hi]!, mLinks[mi]!, forms);
  };
  /** For each index of `small`, in order, the index in `big` of the first later link with the same target; null when one has none. */
  const inOrder = (small: number[], big: number[], match: (s: number, b: number) => boolean): number[] | null => {
    const out: number[] = [];
    let j = 0;
    for (const s of small) {
      while (j < big.length && !match(s, big[j]!)) j++;
      if (j === big.length) return null;
      out.push(big[j]!);
      j++;
    }
    return out;
  };
  const planned = new Array<number>(hLinks.length).fill(-1);
  for (const [text, hIdx] of hByText) {
    const mIdx = mByText.get(text);
    if (!mIdx) continue;
    if (hIdx.length === mIdx.length) {
      hIdx.forEach((hi, k) => {
        planned[hi] = mIdx[k]!;
      });
    } else if (hIdx.length < mIdx.length) {
      const hit = inOrder(hIdx, mIdx, same);
      hIdx.forEach((hi, k) => {
        planned[hi] = hit ? hit[k]! : mIdx[k]!;
      });
    } else {
      const hit = inOrder(mIdx, hIdx, (mi, hi) => same(hi, mi));
      mIdx.forEach((mi, k) => {
        planned[hit ? hit[k]! : hIdx[k]!] = mi;
      });
    }
  }
  const pairs: Array<[number, number]> = [];
  let missing: number[] = [];
  planned.forEach((mi, hi) => {
    if (mi < 0) {
      missing.push(hi);
      return;
    }
    used[mi] = true;
    pairs.push([hi, mi]);
  });
  // Step 3: the links still unpaired, by loosely normalized text.
  const looseLists = new Map<string, number[]>();
  // The unused Markdown links whose label is empty once loose normalization has removed the punctuation ("?", "!"):
  // they have no text key, so they pair by an unchanged target instead (0.2.22, found by an outside review 2026-10-02).
  const emptyUnused: number[] = [];
  used.forEach((u, i) => {
    if (u) return;
    const k = looseNormalize(mLinks[i]!.text);
    if (k === '') {
      emptyUnused.push(i);
      return;
    }
    const list = looseLists.get(k);
    if (list) list.push(i);
    else looseLists.set(k, [i]);
  });
  const looseHeads = new Map<string, number>();
  const stillMissing: number[] = [];
  for (const hi of missing) {
    const k = looseNormalize(hLinks[hi]!.text);
    if (k === '') {
      let found = -1;
      for (const i of emptyUnused) {
        work++;
        if (work > maxWork) {
          throw new AlignmentLimitError(`Comparison limit exceeded: pairing punctuation-only link labels by target needs more than ${maxWork} comparisons among ${hLinks.length} HTML and ${mLinks.length} Markdown links. Narrow the HTML content with --selector or compare a smaller page.`);
        }
        if (!used[i] && sameTarget(hLinks[hi]!, mLinks[i]!, forms)) {
          found = i;
          break;
        }
      }
      if (found < 0) {
        stillMissing.push(hi);
      } else {
        used[found] = true;
        pairs.push([hi, found]);
      }
      continue;
    }
    const list = looseLists.get(k);
    const n = looseHeads.get(k) ?? 0;
    if (!list || n >= list.length) {
      stillMissing.push(hi);
      continue;
    }
    // Equal counts pair in order and unequal counts take the next in order, so both are the next unused link.
    looseHeads.set(k, n + 1);
    used[list[n]!] = true;
    pairs.push([hi, list[n]!]);
  }
  missing = stillMissing;
  pairs.sort((x, y) => x[0] - y[0]);
  const added: number[] = [];
  used.forEach((u, i) => {
    if (!u) added.push(i);
  });
  const crossed = pairs.filter(([hi, mi]) => hi !== mi);
  if (missing.length === 0 && added.length === 0 && crossed.length > 0) {
    const sameOrder = (): boolean => crossed.every(([hi]) => looseNormalize(hLinks[hi]!.text) !== '')
      && (sameText === 'loose' || hLinks.every((l, k) => looseNormalize(l.text) === looseNormalize(mLinks[k]!.text)));
    if (sameText === 'strict' || sameOrder()) {
      // A certain change outweighs any number of uncertain ones.
      const told = (ps: Array<[number, number]>): number => ps.reduce((sum, [hi, mi]) => {
        const hl = hLinks[hi]!;
        const ml = mLinks[mi]!;
        return sum + (sameTarget(hl, ml, forms) ? 0 : certainlyApart(hl, ml, forms) ? pairs.length + 1 : 1);
      }, 0);
      const byPlace = hLinks.map((_, k): [number, number] => [k, k]);
      if (told(byPlace) > told(pairs)) return { pairs: byPlace, missing, added };
    }
  }
  return { pairs, missing, added };
}

function compareLinks(out: Finding[], h: Block, m: Block, bothBases: boolean, maxSimilarityWork: number): void {
  // Link targets are compared unmasked; every value that reaches a finding goes through maskHref.
  const { pairs, missing, added } = pairLinks(h.links, m.links, maxSimilarityWork, h.text === m.text ? 'strict' : h.loose === m.loose ? 'loose' : 'no');
  const events: Array<{ hi: number; mi: number }> = [...pairs.map(([hi, mi]) => ({ hi, mi })), ...missing.map((hi) => ({ hi, mi: -1 }))].sort((x, y) => x.hi - y.hi);
  // The text of a spanned table is not compared at all, so a changed link label is seen only here (0.2.51, F20 of the
  // outside review of 2026-12-05). A table that only one side reads as a table gets its text compared as prose.
  const labelsUncompared = h.type === 'table' && m.type === 'table' && (h.spanned === true || m.spanned === true);
  for (const { hi, mi } of events) {
    const hl = h.links[hi]!;
    if (mi < 0) {
      out.push({ code: 'LINK_MISSING', severity: 'error', direction: 'html_only', message: `Link "${linkText(hl)}" (${linkHref(hl, hl.rawHref)}) is in the HTML block but not in the Markdown block.`, html: side(h), markdown: side(m), before: linkHref(hl, hl.rawHref) });
      continue;
    }
    const ml = m.links[mi]!;
    if (labelsUncompared && hl.text !== ml.text) {
      const before = excerpt(linkText(hl, ml));
      const after = excerpt(linkText(ml, hl));
      // A changed sign or decimal mark is a changed number, as in the text of any other block (0.3.1).
      if (textKey(hl.text) === textKey(ml.text) && diffNumbers(extractNumbers(hl.text), extractNumbers(ml.text)) === null) {
        out.push({ code: 'TEXT_MINOR_CHANGED', severity: 'warning', direction: 'both', message: `The link label differs only in case, punctuation or typographic characters, inside a table with merged cells whose cell text was not compared.`, html: side(h), markdown: side(m), before, after });
      } else {
        out.push({ code: 'TEXT_CHANGED', severity: 'error', direction: 'both', message: `The link label differs, inside a table with merged cells whose cell text was not compared.`, html: side(h), markdown: side(m), before, after });
      }
    }
    if (sameTarget(hl, ml)) continue;
    const text = linkText(hl, ml);
    if (hl.resolved !== null && ml.resolved !== null) {
      const diff = hrefDifference(hl.resolved, ml.resolved);
      out.push({ code: 'LINK_TARGET_CHANGED', severity: 'error', direction: 'both', message: `Link "${text}" points to a different target (${diff} differs).`, html: side(h), markdown: side(m), before: linkHref(hl, hl.resolved), after: linkHref(ml, ml.resolved) });
    } else if (hl.resolved === null && ml.resolved === null && relationOf(hl, ml) === 'uncertain') {
      // Neither side resolved and no base could be ruled out as making them meet. A textual difference
      // alone does not establish different destinations, so this is a warning and not an error.
      if (hl.baseRef !== undefined && trimHref(hl.rawHref) === trimHref(ml.rawHref)) {
        out.push({ code: 'LINK_UNVERIFIED', severity: 'warning', direction: 'both', message: `Link "${text}" is written the same on both sides, but the HTML declares a <base href> that changes where it leads, and no base URL is known, so the two targets cannot be confirmed to point to the same place. Give --base-url to compare them.`, html: side(h), markdown: side(m), before: linkHref(hl, hl.rawHref), after: linkHref(ml, ml.rawHref) });
        continue;
      }
      out.push({ code: 'LINK_UNVERIFIED', severity: 'warning', direction: 'both', message: `Link "${text}" differs textually and no base URL is known, so the two relative forms cannot be confirmed equal or different.`, html: side(h), markdown: side(m), before: linkHref(hl, hl.rawHref), after: linkHref(ml, ml.rawHref) });
    } else if (hl.resolved === null && ml.resolved === null) {
      // Neither side resolved, and relativeHrefRelation found a difference no base can remove.
      const diff = hrefDifference(hl.baseRef ?? hl.rawHref, ml.baseRef ?? ml.rawHref);
      const through = hl.baseRef !== undefined ? ' The HTML target is read through the <base href> the page declares.' : '';
      out.push({ code: 'LINK_TARGET_CHANGED', severity: 'error', direction: 'both', message: `Link "${text}" points to a different relative target (${diff} differs).${through}`, html: side(h), markdown: side(m), before: linkHref(hl, hl.rawHref), after: linkHref(ml, ml.rawHref) });
    } else if (bothBases) {
      // Both bases are known, so a target without an address is one that the URL parser refuses, such as a port above 65535.
      // A browser follows the other one only (0.3.1; up to 0.3.0 this was a warning).
      out.push({ code: 'LINK_TARGET_CHANGED', severity: 'error', direction: 'both', message: `Link "${text}" points to a different target: the address in the ${hl.resolved === null ? 'HTML' : 'Markdown'} is not a valid URL.`, html: side(h), markdown: side(m), before: linkHref(hl, hl.resolved ?? hl.rawHref), after: linkHref(ml, ml.resolved ?? ml.rawHref) });
    } else if (declaredBaseExcludes(hl, ml) || declaredBaseExcludes(ml, hl)) {
      // One side was resolved without a base the other has: through the page's own <base href>, or because it is an
      // absolute address, a mailto: or a tel: target. No base at all can make the other's relative form equal to it, so
      // the difference is certain and neither a declared base nor an absolute form may soften it (0.2.51, F16 of the
      // outside review of 2026-12-05; 0.2.62, F-48e0b4b475 and X-09cebc5bd0 of the review of 2026-12-10; docs/reference.md, "A pair
      // that differs under every base").
      const through = hl.viaDeclaredBase === true || ml.viaDeclaredBase === true ? 'one side is resolved through the <base href> the page declares' : 'one side is an absolute address';
      out.push({ code: 'LINK_TARGET_CHANGED', severity: 'error', direction: 'both', message: `Link "${text}" points to a different target: ${through}, and no base URL can make the other relative form equal to it.`, html: side(h), markdown: side(m), before: linkHref(hl, hl.resolved ?? hl.rawHref), after: linkHref(ml, ml.resolved ?? ml.rawHref) });
    } else if (hl.viaDeclaredBase === true && trimHref(hl.rawHref) === trimHref(ml.rawHref)) {
      out.push({ code: 'LINK_UNVERIFIED', severity: 'warning', direction: 'both', message: `Link "${text}" is written the same on both sides, but the HTML declares a <base href> and no base URL is known for the Markdown, so the two relative targets cannot be confirmed to point to the same place. Give --base-url to compare them.`, html: side(h), markdown: side(m), before: linkHref(hl, hl.rawHref), after: linkHref(ml, ml.rawHref) });
    } else {
      out.push({ code: 'LINK_UNVERIFIED', severity: 'warning', direction: 'both', message: `Link "${text}" differs textually and no base URL is known, so relative and absolute forms cannot be confirmed equal.`, html: side(h), markdown: side(m), before: linkHref(hl, hl.rawHref), after: linkHref(ml, ml.rawHref) });
    }
  }
  for (const mi of added) {
    const ml = m.links[mi]!;
    out.push({ code: 'LINK_ADDED', severity: 'error', direction: 'markdown_only', message: `Link "${linkText(ml)}" (${linkHref(ml, ml.rawHref)}) is in the Markdown block but not in the HTML block.`, html: side(h), markdown: side(m), after: linkHref(ml, ml.rawHref) });
  }
}

/** a was resolved without a base (through the page's own <base href>, or because it is absolute), b was not resolved, and
 * no base can make b equal a. Up to 0.2.61 only a resolved through a declared base counted, so /download against an
 * absolute address or a mailto: stayed a warning. */
function declaredBaseExcludes(a: Link, b: Link): boolean {
  if (a.resolved === null || b.resolved !== null || b.baseRef === null) return false;
  return relativeHrefExcludes(b.baseRef ?? b.rawHref, a.resolved, a.viaDeclaredBase === true) || (b.baseRef !== undefined && referenceApartFrom(b.baseRef, a.resolved));
}

/** How two targets relate when neither was resolved, each read from the address of its page: through the page's own
 * relative <base href> when it has one (Link.baseRef). */
function relationOf(a: Link, b: Link, forms?: HrefForms): HrefRelation {
  if (a.baseRef === null || b.baseRef === null) return 'uncertain';
  const x = a.baseRef ?? a.rawHref;
  const y = b.baseRef ?? b.rawHref;
  const relation = relativeHrefRelation(x, y, forms);
  if (relation === 'uncertain' && (a.baseRef !== undefined || b.baseRef !== undefined) && referencesApart(x, y)) return 'different';
  return relation;
}

/** Whether two targets that are not the same are certain to differ, so that the finding is an error and not a warning. */
function certainlyApart(a: Link, b: Link, forms?: HrefForms): boolean {
  if (a.resolved !== null && b.resolved !== null) return true;
  if (a.resolved === null && b.resolved === null) return relationOf(a, b, forms) !== 'uncertain';
  return declaredBaseExcludes(a, b) || declaredBaseExcludes(b, a);
}

function sameTarget(a: Link, b: Link, forms?: HrefForms): boolean {
  if (a.resolved !== null && b.resolved !== null) return a.resolved === b.resolved;
  if (a.resolved === null && b.resolved === null) return relationOf(a, b, forms) === 'same';
  // The HTML resolved a relative target against its own <base href> and the other side has no base: the same written
  // target does not show that the two point to the same place (0.2.47).
  if (a.viaDeclaredBase === true || b.viaDeclaredBase === true || a.baseRef !== undefined || b.baseRef !== undefined) return false;
  return trimHref(a.rawHref) === trimHref(b.rawHref);
}

/**
 * Where a list item sits in its list (0.2.13): the list kind and the nesting level are warnings, a changed item
 * number and a changed task state are errors, because the reader sees a different number or a different state.
 */
function compareListItems(out: Finding[], h: Block, m: Block): void {
  const a = h.list;
  const b = m.list;
  const kind = (o: boolean) => (o ? 'numbered' : 'bulleted');
  if (!a || !b) {
    // An item that starts with a heading, code or a table is that block with the place in the list on it. When only one
    // side has the block in a list, the reader of the other side misses its number or its checkbox (0.3.0; up to 0.2.77 it
    // passed). A bullet alone carries nothing the reader misses. A pair of two types is STRUCTURE_CHANGED already.
    const one = a ?? b;
    if (!one || h.type !== m.type) return;
    const where = (own: ListInfo | undefined) => (own ? 'in a numbered list' : 'in no list');
    if (one.ordered) {
      out.push({ code: 'LIST_KIND_CHANGED', severity: 'warning', direction: 'both', message: `The ${label(h)} is ${where(a)} in the HTML and ${where(b)} in the Markdown.`, html: side(h), markdown: side(m), before: a ? kind(true) : 'no list', after: b ? kind(true) : 'no list' });
    }
    if (one.checked !== null) {
      const state = (own: ListInfo | undefined) => (own ? (own.checked ? 'checked' : 'unchecked') : 'no checkbox');
      out.push({ code: 'LIST_TASK_CHANGED', severity: 'warning', direction: 'both', message: `Task state differs: ${state(a)} in the HTML, ${state(b)} in the Markdown.`, html: side(h), markdown: side(m), before: state(a), after: state(b) });
    }
    return;
  }
  if (a.ordered !== b.ordered) {
    out.push({ code: 'LIST_KIND_CHANGED', severity: 'warning', direction: 'both', message: `The list item is in a ${kind(a.ordered)} list in the HTML and a ${kind(b.ordered)} list in the Markdown.`, html: side(h), markdown: side(m), before: kind(a.ordered), after: kind(b.ordered) });
  } else if (a.ordinal !== undefined && b.ordinal !== undefined && a.ordinal !== b.ordinal) {
    out.push({ code: 'LIST_NUMBER_CHANGED', severity: 'error', direction: 'both', message: `List item number differs: ${a.ordinal} in the HTML, ${b.ordinal} in the Markdown.`, html: side(h), markdown: side(m), before: String(a.ordinal), after: String(b.ordinal) });
  }
  if (a.depth !== b.depth) {
    out.push({ code: 'LIST_NESTING_CHANGED', severity: 'warning', direction: 'both', message: `List nesting level differs: level ${a.depth + 1} in the HTML, level ${b.depth + 1} in the Markdown.`, html: side(h), markdown: side(m), before: String(a.depth + 1), after: String(b.depth + 1) });
  }
  if (a.checked !== b.checked) {
    const state = (c: boolean | null) => (c === null ? 'no checkbox' : c ? 'checked' : 'unchecked');
    const one = a.checked === null || b.checked === null;
    out.push({ code: 'LIST_TASK_CHANGED', severity: one ? 'warning' : 'error', direction: 'both', message: `Task state differs: ${state(a.checked)} in the HTML, ${state(b.checked)} in the Markdown.`, html: side(h), markdown: side(m), before: state(a.checked), after: state(b.checked) });
  }
}

function compareTables(out: Finding[], h: Block, m: Block): void {
  // A spanned table already carries its one EXTRACTION_TABLE_SPAN_NOT_COMPARED issue from extraction; the cell
  // positions html.ts still filled in are not reliable, so no cell-by-cell finding is added here (0.2.16).
  // m.spanned matters just as much: a table that is spanned only inside a raw HTML block on the Markdown
  // side (N-P-raw-html, found by an outside review 2026-09-28) carried unreliable cell positions there, and
  // checking h.spanned alone still ran the cell-by-cell comparison below against them.
  if (h.spanned || m.spanned) return;
  const hc = h.cells ?? [];
  const mc = m.cells ?? [];
  // A loop, not Math.max(...rows): a spread passes one argument per row and a table of about 130 000 rows overran the
  // call stack with an unwrapped RangeError (0.2.22, found by an outside review 2026-10-02).
  const widest = (rows: string[][]): number => rows.reduce((n, r) => (r.length > n ? r.length : n), 0);
  const hCols = widest(hc);
  const mCols = widest(mc);
  if (hc.length !== mc.length || hCols !== mCols) {
    out.push({ code: 'TABLE_SHAPE_CHANGED', severity: 'error', direction: 'both', message: `Table shape differs: HTML ${hc.length}x${hCols}, Markdown ${mc.length}x${mCols} (rows x columns).`, html: side(h), markdown: side(m), before: `${hc.length}x${hCols}`, after: `${mc.length}x${mCols}` });
    return;
  }
  for (let r = 0; r < hc.length; r++) {
    // Only the cells a row has: a cell past the end of both rows is empty on both sides and cannot differ. Up to 0.2.38
    // every row was walked to the width of the widest one, so one wide row among many narrow ones cost rows times width.
    const width = Math.max(hc[r]?.length ?? 0, mc[r]?.length ?? 0);
    for (let c = 0; c < width; c++) {
      const hv = hc[r]?.[c] ?? '';
      const mv = mc[r]?.[c] ?? '';
      if (hv !== mv) {
        // The values are shown as excerpts, like every other text of a finding: a cell of a megabyte is not copied whole.
        const hShown = h.cellsShown?.[r]?.[c] ?? hv;
        const mShown = m.cellsShown?.[r]?.[c] ?? mv;
        out.push({ code: 'TABLE_CELL_CHANGED', severity: 'error', direction: 'both', message: `Table cell (row ${r + 1}, column ${c + 1}) differs.`, html: side(h), markdown: side(m), before: excerpt(hShown), after: excerpt(mShown) });
      }
    }
  }
}

function comparePair(out: Finding[], p: Pair, h: Block, m: Block, bothBases: boolean, maxSimilarityWork: number): void {
  if (p.kind === 'moved' || p.reordered) {
    out.push({ code: 'ORDER_CHANGED', severity: 'warning', direction: 'both', message: `The ${label(h)} appears in a different position in the Markdown.`, html: side(h), markdown: side(m) });
  }
  if (h.type !== m.type) {
    out.push({ code: 'STRUCTURE_CHANGED', severity: 'warning', direction: 'both', message: `Same text, different structure: ${label(h)} in HTML, ${label(m)} in Markdown.`, html: side(h), markdown: side(m), before: h.type, after: m.type });
  }
  if (h.type === 'heading' && m.type === 'heading' && h.depth !== m.depth) {
    out.push({ code: 'HEADING_LEVEL_CHANGED', severity: 'warning', direction: 'both', message: `Heading level differs: h${h.depth} in HTML, h${m.depth} in Markdown.`, html: side(h), markdown: side(m), before: `h${h.depth}`, after: `h${m.depth}` });
  }
  const sameShapeTable = h.type === 'table' && m.type === 'table' && (h.cells ?? []).length === (m.cells ?? []).length;
  if (p.kind === 'similar' && p.similarity < UNCERTAIN_THRESHOLD && !sameShapeTable) {
    out.push({ code: 'ALIGNMENT_UNCERTAIN', severity: 'warning', direction: 'both', message: `These blocks were aligned with ${(p.similarity * 100).toFixed(0)} % token similarity. The differences reported for this pair may be a rewrite rather than an edit.`, html: side(h), markdown: side(m) });
  }
  if (h.type === 'table' && m.type === 'table') {
    compareTables(out, h, m);
  } else if (h.type === 'code' && m.type === 'code') {
    const hc = h.code ?? '';
    const mc = m.code ?? '';
    if (hc !== mc) {
      // Only whitespace may differ: the prose text normalizer also applies NFC and drops zero width characters,
      // which would call a changed soft hyphen a whitespace edit (0.2.22, found by an outside review 2026-10-02).
      if (codeWhitespaceKey(hc) === codeWhitespaceKey(mc)) out.push({ code: 'CODE_WHITESPACE_CHANGED', severity: 'warning', direction: 'both', message: 'Code block differs only in whitespace or indentation.', html: side(h), markdown: side(m) });
      else out.push({ code: 'TEXT_CHANGED', severity: 'error', direction: 'both', message: 'Code block content differs.', html: side(h), markdown: side(m), before: excerpt(hc), after: excerpt(mc) });
    }
  } else if (h.text !== m.text) {
    const nd = diffNumbers(h.numbers, m.numbers);
    if (nd) {
      // Block.numbers holds every numeric token, also one inside a URL's query value, fragment or user
      // information, so a change there is still a number change and the classification does not move. What the
      // finding shows is read again from the text with those parts taken out, because the report masks them and
      // a bare number is not recognisable as part of a URL at the reporting boundary (0.2.10).
      const shown = diffNumbers(visibleNumbers(shownText(h)), visibleNumbers(shownText(m)));
      if (shown) {
        out.push({ code: 'NUMBER_CHANGED', severity: 'error', direction: 'both', message: `Numeric value differs in the ${label(h)}: ${shown.before.join(', ') || '(none)'} in HTML, ${shown.after.join(', ') || '(none)'} in Markdown.`, html: side(h), markdown: side(m), before: shown.before.join(', '), after: shown.after.join(', ') });
      } else {
        out.push({ code: 'NUMBER_CHANGED', severity: 'error', direction: 'both', message: `Numeric value differs in the ${label(h)} inside a masked part of a URL (a query value, the fragment or user information), so the values are not shown.`, html: side(h), markdown: side(m) });
      }
    } else if (textKey(h.text) === textKey(m.text)) {
      // The text key keeps the marks and symbols the alignment key drops (MP-11).
      out.push({ code: 'TEXT_MINOR_CHANGED', severity: 'warning', direction: 'both', message: `The ${label(h)} differs only in case, punctuation or typographic characters.`, html: side(h), markdown: side(m), before: excerpt(shownText(h)), after: excerpt(shownText(m)) });
    } else {
      out.push({ code: 'TEXT_CHANGED', severity: 'error', direction: 'both', message: `The ${label(h)} text differs.`, html: side(h), markdown: side(m), before: excerpt(shownText(h)), after: excerpt(shownText(m)) });
    }
  }
  // Any block can carry the list context of its item (a heading, code or a table that leads it, MP-06); the function
  // returns at once for a block without one.
  compareListItems(out, h, m);
  compareLinks(out, h, m, bothBases, maxSimilarityWork);
}

const SEVERITY_ORDER = { error: 0, warning: 1, info: 2 };

export function compare(html: Extraction, markdown: Extraction, options: { bothBases?: boolean; limits?: Partial<AlignmentLimits> } = {}): CompareResult {
  const a = html.blocks;
  const b = markdown.blocks;
  const lim = resolveLimits(options.limits);
  const al = align(a, b, options.limits);
  const findings: Finding[] = [];
  const bothBases = options.bothBases ?? false;

  if (html.confidence === 'low') {
    findings.push({ code: 'EXTRACTION_LOW_CONFIDENCE', severity: 'warning', direction: 'html_only', message: 'HTML main content was taken from <body> because no eligible visible main-content element was found. Page chrome may leak into the comparison. Use --selector to narrow it.' });
  }
  for (const i of html.issues) findings.push({ code: i.code, severity: i.severity, direction: 'html_only', message: i.message, html: { line: i.line, excerpt: i.excerpt } });
  for (const i of markdown.issues) findings.push({ code: i.code, severity: i.severity, direction: 'markdown_only', message: i.message, markdown: { line: i.line, excerpt: i.excerpt } });
  for (const p of al.pairs) comparePair(findings, p, a[p.a]!, b[p.b]!, bothBases, lim.maxSimilarityWork);
  for (const i of al.unmatchedA) {
    const h = a[i]!;
    findings.push({ code: 'BLOCK_MISSING', severity: 'error', direction: 'html_only', message: `The ${label(h)} is in the HTML but not in the Markdown.`, html: side(h), before: excerpt(h.type === 'code' ? (h.code ?? h.text) : shownText(h)) });
  }
  for (const j of al.unmatchedB) {
    const m = b[j]!;
    findings.push({ code: 'BLOCK_ADDED', severity: 'error', direction: 'markdown_only', message: `The ${label(m)} is in the Markdown but not in the HTML.`, markdown: side(m), after: excerpt(m.type === 'code' ? (m.code ?? m.text) : shownText(m)) });
  }

  // Deterministic order: by HTML position, then Markdown position, then severity, then code.
  findings.sort((x, y) => {
    const xa = x.html?.blockIndex ?? Number.MAX_SAFE_INTEGER;
    const ya = y.html?.blockIndex ?? Number.MAX_SAFE_INTEGER;
    if (xa !== ya) return xa - ya;
    const xb = x.markdown?.blockIndex ?? Number.MAX_SAFE_INTEGER;
    const yb = y.markdown?.blockIndex ?? Number.MAX_SAFE_INTEGER;
    if (xb !== yb) return xb - yb;
    const s = SEVERITY_ORDER[x.severity] - SEVERITY_ORDER[y.severity];
    if (s !== 0) return s;
    return x.code < y.code ? -1 : x.code > y.code ? 1 : 0;
  });

  const coverage: Coverage = {
    htmlBlocks: a.length,
    markdownBlocks: b.length,
    htmlMatched: a.length - al.unmatchedA.length,
    markdownMatched: b.length - al.unmatchedB.length,
    htmlRatio: a.length === 0 ? 0 : (a.length - al.unmatchedA.length) / a.length,
    markdownRatio: b.length === 0 ? 0 : (b.length - al.unmatchedB.length) / b.length,
  };
  return { findings, coverage };
}
