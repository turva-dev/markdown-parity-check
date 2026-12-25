# markdown-parity-check

A command-line tool and TypeScript library that compares the main content of a page's HTML and Markdown versions. The report lists blocks that are missing, added or changed, and numbers and links that differ, each with its source location. It can request both versions of one URL or read two local files.

## Install

The package needs **Node.js 22 or newer**. It is MIT licensed. GitHub Actions tests Node.js 22, 24 and 26 on Windows and Ubuntu.

Run it without installing anything:

```sh
npx --yes markdown-parity-check --url https://example.com/page
```

Install the CLI globally, or add it to a project as a library:

```sh
npm install -g markdown-parity-check
npm install markdown-parity-check
```

## Try it in the browser

The [hosted Markdown parity check](https://turva.dev/markdown-parity-check) runs this comparison on turva.dev. It checks published turva.dev pages only, except the two tool pages, and refuses an address on any other site with a message that points to the command-line tool.

## Check your own site

Replace the address with your page. The tool requests it twice, with `Accept: text/html` and with `Accept: text/markdown`. If the Markdown has its own address, add `--markdown-url`:

```sh
npx --yes markdown-parity-check --url https://example.com/page --markdown-url https://example.com/page.md
```

In CI, write the JSON report to a file and let warnings fail the step as well:

```sh
npx --yes markdown-parity-check --url https://example.com/page --format json --output report.json --strict
```

To compare two local files, pass both and a base URL for their relative links:

```sh
npx --yes markdown-parity-check --html-file page.html --markdown-file page.md --base-url https://example.com/page
```

### Exit codes

| Code | Meaning |
| --- | --- |
| `0` | The comparison completed without a rejecting finding. |
| `1` | The comparison completed and found rejecting content or delivery differences. |
| `2` | An input, fetch, parse or report error prevented a reliable comparison, or standard output was closed before the report was written. |

Exit code 0 means the implemented checks found nothing to reject. It does not prove that the two versions mean the same thing.

### Options

| Option | Purpose |
| --- | --- |
| `--url URL` | Request both versions from one URL. |
| `--markdown-url URL` | Request the Markdown from a separate address. Needs `--url`. |
| `--html-file PATH --markdown-file PATH` | Compare two local files instead. Each path must name a regular file. |
| `--base-url URL` | Resolve relative links in local files. Local-file mode only. |
| `--selector CSS` | Choose the HTML content container. Several matches give a note and the first in document order is used. No match ends the run with exit code 2. |
| `--html-profile generic` or `--html-profile starlight` | Use the generic HTML rules, the default, or the Starlight rules, which also compare inactive tab panels and keep Expressive Code line breaks. |
| `--front-matter keep` or `--front-matter strip` | Keep Markdown front matter, the default, or remove it before the comparison. |
| `--format text` or `--format json` | Print a readable report, the default, or a structured one. |
| `--output PATH` | Write the report to a file, never over an input file. The report goes to a new file with a random name next to the target, which then replaces the target with no wider permissions than it had. A file that was already there under another name is never deleted. |
| `--strict` | Treat warnings as rejecting findings. |
| `--timeout-ms MS` | Deadline for each request and for the parsing and comparison step. The default is 15 000 ms, and a run that passes it stops with exit code 2. The value must be a positive decimal integer no greater than 2147483647. |
| `--max-bytes N` | Limit on decoded bytes per response in URL mode. A local file is not limited by it. The default is 5 MiB. The value must be a positive decimal integer no greater than 9007199254740991. |
| `--help`, `-h` | Print the help. |
| `--version`, `-V` | Print the version. |

A value outside these ranges, or one that is not a plain run of digits, stops the run with exit code 2 and an error message.

### Example output

This is the text report for the matching fixture pair in this repository, run with version 0.2.75 on 2026-12-25 with the command in the Development section. The list of limitations at the end of the text report is omitted:

```text
markdown-parity-check 0.2.75 (offline mode)
Result: PASS (0 error(s), 0 warning(s), 1 info)

HTML:     test/fixtures/same/page.html (file, 1,017 bytes, base https://example.com/page)
Markdown: test/fixtures/same/page.md (file, 514 bytes, base https://example.com/page)
Extraction: HTML via main (high confidence), 9 block(s). Markdown 9 block(s).
  note: Front matter (3 lines) was stripped as requested (--front-matter strip).
Coverage: 9/9 HTML block(s) aligned (100 %), 9/9 Markdown block(s) aligned (100 %).

Findings (1):
  1. [info] MARKDOWN_FRONT_MATTER_STRIPPED: Lines 1-3 were stripped as front matter (--front-matter strip) and not compared.
       Markdown  line 1  "title: Agent readiness audit"
```

## What is compared

### The HTML container

Without `--selector`, the tool uses the first visible `main`, or if there is none the first visible `article`, or else the first visible `[role=main]`. The `--selector` value and the `selector` option are trusted input that css-select runs as written. A long chain of descendant combinators over a deep document can take seconds. The command line stops the run at the `--timeout-ms` deadline, 15 seconds by default, and exits with code 2. The library has no deadline.

- A candidate is visible when neither it nor an ancestor is hidden, in a template or inside one of the left-out subtrees listed below, so an `article` inside a `nav` is not used.
- A `form` is the one exception: a `main`, `article` or `[role=main]` inside a `form` that has no left-out role is still used, however far up the form sits.
- If none of them exists, the page body is used and the report warns that page chrome may leak in. A source with no `<body>` element written in it and none of these candidates ends with the error `Document has no <body> element.` and exit code 2.
- Two visible elements of the same kind that do not contain one another give a warning, because only the first is compared.

Front matter is kept by default and compared as content, so a page whose HTML does not carry the same text fails. The tool warns when the Markdown starts with a block that looks like YAML front matter, and `--front-matter strip` removes it.

### Blocks and severities

Headings, paragraphs, list items, tables, code blocks and links are compared block by block. A link that wraps block elements, such as a linked card with a heading and a paragraph, is compared as those blocks, each with its own type and heading level and carrying the link. The Markdown side is read the same way, so `## [Title](url)` is a heading with a link. In a table cell the link is read as part of the cell text, and its target is still compared.

Content that is hidden or sits inside a left-out element is left out on both sides, also when the raw HTML wrapper, such as `<div hidden>` or `<nav>`, is opened in one Markdown block and closed in a later one. An explicit selector is the exception: the element that `--selector` or the `selector` option picks is compared in full, also when it sits inside a left-out or hidden element such as `nav`. A left-out or hidden element inside the chosen element is still left out. The `href` of the chosen element itself is not compared: with `--selector a` only the content of the anchor is read, so the link that the Markdown writes for that anchor is reported as added.

A table caption counts as a paragraph before the table. Text or elements that a list holds outside its items are compared in place, and an item inside a wrapper element counts in its list. Content that a browser moves out of a table, because it stands outside the caption, the rows and the cells, is compared as blocks before the table. It is compared even when the table, a row group, a row or a column group around it is hidden, because a browser shows it in front of the table, while the cells and the caption of a hidden table stay hidden. A `<base>` inside `template`, `noscript`, `iframe` or a raw text element is ignored, and so is one inside `svg` or `math` unless an HTML integration point such as `foreignObject` sits between them, as in a browser. For `noscript` that holds in a browser that runs scripts.

Hidden means the `hidden` attribute, `aria-hidden="true"` and a `template` element. An element with `aria-hidden="true"` counts as hidden although a sighted reader still sees it, so text that only the HTML carries inside it is not reported as missing from the Markdown. The `starlight` profile compares the title of a Starlight aside although it carries `aria-hidden="true"`, as [docs/starlight.md](https://github.com/turva-dev/markdown-parity-check/blob/main/docs/starlight.md) describes. A style that hides an element, such as `display: none`, is not evaluated, because CSS is not read. In the Markdown, an HTML comment and an unused link reference definition, which is one that no link uses, are not content and give no finding, not even with `--strict`. A definition that a link uses is compared through that link.

- Errors: missing and added blocks, including a missing or extra copy of a repeated block, a change in text or numbers, a changed table or link, and a list item that shows another number or a different checked or unchecked state. A plus or minus sign in front of a euro, dollar or pound sign is part of the number, so `-$50` against `$50` is a changed number. In front of any other currency symbol or code, such as a yen sign or `CHF`, the sign is compared as text: an added or dropped minus sign gives a warning, and an added or dropped plus sign is an error. A changed accent mark, vowel sign, symbol or emoji is a change in text and not in punctuation. A swapped symbol is an error also when a reader sees the same meaning. Examples are an ASCII arrow made of a hyphen and a greater-than sign against an arrow character, or a dropped trademark sign. An invisible variation selector or a zero width joiner alone is not an error. It gives a warning.
- Warnings, each of which also fails a `--strict` run:
  - `LINK_UNVERIFIED` for a relative link target that differs in text while no `--base-url` is known, when some base could make the two point to the same place, such as `../guide` and `guide`. A pair that differs under every base, such as `guide` and `other` or `/x` and `/y`, is the error `LINK_TARGET_CHANGED` also without `--base-url`, also when the HTML declares a `<base href>`. Some pairs stay `LINK_UNVERIFIED`, such as `../a` and `../b`, and when the HTML declares a `<base href>` also `./a` and `./b` or `//host/a` and `//host/b`. Without a declared `<base href>`, a network-path reference such as `//evil.example/x` names its host, so against an absolute address of another host or port, or of the same host with another path, query or fragment, it is the error `LINK_TARGET_CHANGED` too. Before 0.2.65 it was a warning. An empty reference or a network-path reference against a link with any scheme other than http or https, such as `javascript:`, `mailto:` or `data:`, is the same error, because the base of a page is an http or https address. The same host, port, path, query and fragment in both forms stays `LINK_UNVERIFIED`.
  - `LINK_UNVERIFIED` for the same relative target written on both sides when the HTML declares a `<base href>` and no `--base-url` is given, because the Markdown has no base.
  - A raw HTML block in the Markdown whose text could not be parsed into blocks and so was not compared.
  - A checkbox that is present on one side only.
  - A difference in order, heading level, case, punctuation, list kind or nesting level. A difference in order is also reported for a block that moved and kept its letters and digits, whatever else changed in it, such as case, punctuation, a symbol or the sign of a number. A block that moved and also changed in its words or numbers gets the finding for that change and no order finding. A change in numbers here means a change in the digits: a block that moved and changed only in the sign of a number gets both findings.
  - Each footnote in the Markdown, because footnotes are not compared.
- Information: a skipped comparison of a reversed list or of a table with spans, a raw HTML block that was parsed, and front matter that was stripped. None of them fails a check, not even with `--strict`.

These are the main cases, and the `code` of each finding names the exact rule.

The cell-by-cell comparison of a table is skipped when one of its cells has a rowspan or colspan above 1, a rowspan of 0, or a value that is empty or does not begin with a number. The number is read with `parseInt`, so leading white space, a no-break space included, and a plus or minus sign are accepted, `2abc` counts as 2, and a negative value is not above 1. A colspan of 0 and a rowspan or colspan of 1 do not trigger it. The links and the caption of such a table are still compared. A changed link text whose letters and digits stay the same is `TEXT_CHANGED`, or `TEXT_MINOR_CHANGED` when only case, punctuation or typographic characters differ, and a link whose letters or digits changed is reported as `LINK_MISSING` and `LINK_ADDED`. The numbering of a reversed list is not compared either.

### Content that is left out

Some content is left out even when it sits inside the main content, in code blocks too. These are the subtrees of:

- `form`, `button`, `input`, `select`, `textarea`, `dialog`, `iframe`, `svg`, `canvas`, `object`, `embed` and `map`.
- `nav`, `script`, `style`, `noscript` and `template`.
- Any element with the role `navigation`, `banner`, `contentinfo`, `complementary`, `search`, `menu`, `menubar` or `dialog`. The `role` attribute is read as a list of tokens, and the first token that names a role of WAI-ARIA 1.2 decides, so `role="navigation foo"` and `role="foo navigation"` count, and so does `role="doc-toc navigation"`, because `doc-toc` is not in that list. A page whose whole content sits in such an element ends with the error `HTML main content is empty` and exit code 2. The `[role=main]` candidate for the content container stays an exact match.
- A `header` or `footer` that sits directly under `body` or `html`, unless it is the content container itself. A raw HTML block of the Markdown has no page around it, so a `header` or `footer` at its top level is compared.

The `starlight` profile keeps an iframe that has a source and a title, as a link. The same list applies to inline raw HTML in the Markdown and to the checkbox of a task list item, which must belong to the item itself.

A left-out tag in a Markdown paragraph, such as a `<button>` or a `<script>`, is skipped through its matching closing tag in the same paragraph. A left-out or hidden tag that the paragraph leaves open is read as a browser reads it: a hidden `span` leaves out the rest of the paragraph, and a hidden `b` or `div`, a `button` or a `script` leaves out the later blocks as well. Inside emphasis or a link, a closing tag ends the element, as in HTML. In a code span or in escaped text, a closing `</script>` does not end it, because HTML reads it as text, so the text after it stays left out until a closing tag that HTML reads, and the report gives a warning. In the cell of a GFM table that text stays visible, with a warning.

A left-out wrapper such as `<nav>` or `<form>` that is opened in its own Markdown block and never closed hides every block after it, as an unclosed element does in HTML. Inside a blockquote or a list item, a wrapper ends with that blockquote or item, as `</blockquote>` and `</li>` end it in HTML, unless an element such as a `template`, `object` or `marquee` opened inside is still open, because a browser then ignores that end tag. Most other closing tags are read the same way, in the HTML page and in a raw HTML block:

- `</div>` is ignored while an element such as a `template`, `object`, `marquee`, `applet`, a table, or a cell or caption of a table opened inside the `div` is still open.
- The closing tag of a table row, row group, cell or caption, such as `</tr>`, is ignored only across a nested table or a `template`.

A closing tag inside the blockquote or item that also ends it, such as a raw `</ul>`, `</ol>`, `</li>` or `</blockquote>`, ends the blockquote or item there. The end tag the Markdown writes for the blockquote or item later is then read against the elements still open. The tool ignores a stray `</body>` or `</html>` in a raw HTML block, as a browser does. A Markdown document left with no content ends with exit code 2. The void tags `input` and `embed` need no closing tag and are skipped on their own. A self-closing `<svg/>` or `<math/>` counts as closed by itself, as in HTML, whatever its attributes, and `<button/>` does not.

In a code block, `<br>` is a line break. A code block whose two sides become equal when each run of whitespace is collapsed to one space is a warning, where whitespace means the ASCII whitespace characters and the Unicode space separators such as the no-break space. Indentation and a tab in place of a space are such a difference. A space added or removed inside a word, such as `a b` against `ab`, is not: it is an error, reported as a missing block and an added block. In a longer code block that still pairs with its counterpart by similarity, the same difference is reported as `TEXT_CHANGED` instead. Any other difference in code, an invisible character such as a soft hyphen included, is an error. An image is compared by its alt text only, not by its address, so two different images with the same alt text compare equal.

### Delivery in URL mode

In URL mode the delivery of the Markdown is checked before anything is compared. An HTTP error or an HTML page in place of Markdown fails the check, and nothing is compared. A Markdown response labelled `text/plain` is a warning, and any content type except `text/markdown`, `text/x-markdown` and `text/plain`, a missing one included, is an error. A comment, an XML declaration, another declaration or an end tag that a browser ignores before the doctype does not hide an HTML page from this check. Comments end where HTML ends them, so `<!-->`, `<!--->` and `--!>` close one. A response counts as an HTML page here when its Content-Type is `text/html` or `application/xhtml+xml`, or when it starts with `<!doctype html` or `<html`. The white space between `<!doctype` and `html` may be any or none, and `<html/lang="en">` counts as an html tag. A fragment that starts with `<body>` or another tag is compared as Markdown, and its raw HTML gives an information finding. If the HTML request itself returns an HTTP error, the run ends with exit code 2.

A response whose Content-Type header names `text/html` or `application/xhtml+xml` is decoded by its byte order mark first, then by the charset of that header, then by a meta charset declaration in its first 1024 bytes, and as UTF-8 when none of them names a known encoding. The parameters of that header are split as a browser splits them, so text inside the quoted value of another parameter is not a parameter. The first `charset` parameter that holds a value counts, and an empty one is passed over. The choice follows the type of the response, not the request. Any other response, a Markdown response or an HTML page sent with another type or with no Content-Type header included, is decoded by the charset of its header or as UTF-8, and its byte order mark and meta declaration do not choose the encoding.

### Limits of the method

JavaScript is not executed, so content that a page builds in the browser is compared as the server sent it. Block matching is heuristic, so some layouts need an explicit selector.

The HTML parser does not build every tree the way a browser does. The tool follows the browser's rules for content that a table moves out and for closing tags that an element such as `template` keeps open. It also follows the same rules for the start tags of a table, of its parts and of the elements that end an open paragraph, and for the `</tr>` and `</tbody>` end tags after a cell or a row written directly in a table. The same goes for the browser's list of open formatting elements such as `b`, which a browser opens again after a block ends them, for a closing tag that crosses another element, for `form`, `select`, `svg` and `math`, and for quirks mode, which the doctype decides. Two cases in foreign content are covered as well: a `font` start tag with a `color`, `face` or `size` attribute in `svg` or `math`, which ends the `svg` or `math`, and an element in `math` with the name of an HTML element that the tool leaves out, such as `button`, which is a MathML element and shows its text.

Inline HTML in a Markdown paragraph or heading shares the stack of open elements with the raw HTML blocks. An element such as `b` or `div` that a paragraph leaves open stays open over the later blocks, a `span` stays open to the end of the paragraph, and a closing tag in a paragraph ends an element that an earlier raw block opened.

The tool still reads some shapes differently:

- In `<svg><math><foreignObject><math></foreignObject><p>x` Chrome keeps the `p` inside the `foreignObject` and does not show x, while the tool shows it.
- In `<table><colgroup><select>a<table>b` Chrome shows b, while the tool keeps the `select` open and shows nothing.
- Inline HTML in the cell of a Markdown table is read cell by cell, without the stack that the rest of the document shares. An element left open in a cell, such as the `<span hidden>` in `| a <span hidden>b |`, does not hide the text after it and the report gives a warning, while a browser hides that text.
- A paragraph that leaves open at least as many closable inline elements as the nesting depth limit plus 16, such as 1040 `<span hidden>` with the default limit or 528 with the limit of 512 that the hosted page uses, is read without that stack. The text of the hidden or left-out ones among them is then read as visible and each of those gets a warning. When the read finds nothing of that kind, for example with plain `<span>` elements followed by an open `<div>`, the paragraph gets one warning of its own, `MARKDOWN_INLINE_HTML_UNSUPPORTED`, that says it was read without its inline tags. Before 0.2.65 such a paragraph passed without any finding. A `--strict` run rejects every one of these warnings. A paragraph in a tight list has no such fallback and stops at the depth limit, as the nesting depth item below describes. A paragraph that follows a hidden element left open, such as `<div hidden>`, has no such fallback either, as the same item describes.
- For an input that opens a `select`, or that opens `svg` and `math` inside each other with no integration point between them, the HTML parsing algorithm and Chrome give different trees for some inputs, so a fuzz run against the algorithm cannot show whether the tool reads such an input like Chrome.

The masking is a display safeguard. Reports mask URL query values and fragments and remove the user name and password of an address with a scheme, such as `https://user:password@host/`. Excerpts may still contain private page content, so review a report before you share it. The masking reads text by its shape and not by its meaning, so prose that reads as user information is masked too, and some shapes that text alone cannot tell from ordinary text are shown on purpose, such as a password that starts with `/` or a space right after the colon of the user information. It changes what a report shows and never what is compared, and a number difference inside a masked part still gives the number finding, with the values left out. [docs/masking.md](https://github.com/turva-dev/markdown-parity-check/blob/main/docs/masking.md) lists what is masked and what is shown, shape by shape.

In both formats the control characters other than tab, line feed and carriage return, the Unicode bidirectional controls, U+200E, U+200F, U+061C, U+2028, U+2029 and the tag characters are removed from report text. The text report shows a line feed or a carriage return inside a string from a page or an argument as `\n` or `\r`. In the JSON `summary.error`, a file name with a question mark, such as `miss?tok.html`, is shown in its masked query form, `miss?tok.html=***`, while stderr shows the name as written.

A link target longer than 8192 UTF-16 code units stops the run with exit code 2 and an error that names the limit and does not repeat the target, because the comparison handles a target once for every link, block or reference that touches it, so the time grew with the length of the target times that count. The limit applies to the target as the page or the Markdown wrote it, before any resolution. The link targets and link texts of one document, every link counted, stop the run in the same way when together they pass 64 Mi characters, the constant `MAX_LINK_TARGET_TOTAL` in the source, because the comparison keeps the targets of each block together and a short Markdown can reference one long target thousands of times.

## Command line and hosted page

Both use the comparison core of this package. They differ in which pages they reach and in their limits:

| Topic | Command-line tool | Hosted page |
| --- | --- | --- |
| Pages | Any public HTTP or HTTPS address, or two local files. | Published turva.dev pages only, except the two tool pages, this one and the llms.txt validator. |
| Fetching | Network requests from your machine. Non-public addresses are refused, also behind DNS and redirects. The tool connects directly to the validated address and does not use `HTTP_PROXY` or `HTTPS_PROXY`, so behind a mandatory proxy use the file mode. | The turva.dev Worker renders both versions itself, so a check sends no request over the network. |
| Response size | 5 MiB per response by default, adjustable with `--max-bytes`. | HTML up to 512 KiB. Markdown up to 128 KiB. |
| Comparison size | Up to 4 000 000 block pairs. | Up to 250 000 block pairs. |
| Rate | Not limited by the tool. | About 10 checks per minute from one IP address at each Cloudflare location. |

The hosted page also answers a JSON POST, described on the page. It runs the release of this package pinned in [turva-worker](https://github.com/turva-dev/turva-worker), which can be older than the latest npm release, and the report's `toolVersion` field shows which release produced it.

A hosted check can fail on turva.dev's own pages as well. On 2026-09-11 the check of https://turva.dev/tools returned `fail` with five errors. That page's Markdown carries a Related heading and four links that the HTML page leaves out, and the report listed each of them. The same four targets are links inside that page's tool cards, so the report found a missing structure and not missing content. The page passed again on 2026-10-02. The blog post [HTML and Markdown can disagree](https://turva.dev/blog/html-and-markdown-can-disagree) describes the failed check of 2026-09-11 in full.

Some limits are not in the table:

- A URL that contains a user name or password is refused even when its host is public, and so is such a redirect target.
- A host written as an IPv6 literal in brackets is checked against the same address policy as a resolved address and is not looked up in DNS.
- Of the IPv6 addresses, only the block 2000::/3, which is the global unicast space the IANA has allocated, can be public, and inside it the blocks that the IANA special-purpose registry does not mark as globally reachable are refused too. An address anywhere else, such as `8000::1` or `0:1::1`, is refused, except the forms that carry an IPv4 address, which are decided by that IPv4 address: the IPv4-mapped form `::ffff:a.b.c.d`, the IPv4-translated form `::ffff:0:a.b.c.d`, the deprecated IPv4-compatible form `::a.b.c.d` and NAT64 `64:ff9b::a.b.c.d`, which all lie outside 2000::/3, and 6to4 and Teredo, which lie inside it. So `::ffff:8.8.8.8` and `64:ff9b::8.8.8.8` are public and `::ffff:127.0.0.1` is not.
- A host name whose last label is `localhost`, `localdomain`, `local`, `internal`, `home`, `lan`, `corp`, `test`, `invalid`, `arpa` or `onion` is refused by its name, whatever it would resolve to. That includes `home.arpa` and every other name under `.arpa`, and trailing dots do not change it, so `localhost..` is refused like `localhost`. The validator package and the hosted validator use the same list.
- When a name resolves to several addresses, every answer is checked and the tool connects to the first one.
- The tool sends `Accept-Encoding: gzip, deflate, br` and decodes responses with no Content-Encoding, `identity`, `gzip`, `x-gzip`, `deflate` or `br`. `deflate` is read as the zlib format that HTTP specifies, so a server that sends a raw deflate stream under that name, which some servers do, gives a decoding error. A response with any other Content-Encoding, `zstd` for example, is rejected, and the run ends with exit code 2.
- The command-line tool follows at most 5 redirects.
- When elements are nested more than 1024 levels deep, the extraction stops with exit code 2. This holds in the HTML page, in a raw HTML block written inside the Markdown, across raw elements left open between Markdown blocks, in the Markdown's own structure and for elements such as `div` that a Markdown paragraph opens and cannot close. Elements that a paragraph can close, such as `span`, do not stop it. With the default limit, a paragraph that leaves up to 1039 of them open is read as in a browser, and from 1040 on the text of the hidden or left-out ones is compared as visible, with a warning for each. A paragraph in a tight list, one with no blank line between its items or between the blocks of any item, is an exception: there 1024 such elements are read and 1025 stop the extraction. A paragraph that follows a hidden element left open, such as `<div hidden>`, is another: after one open `<div hidden>`, 1039 open `<span>` elements stop the extraction. The depth is counted from the document root, so in an HTML page the `html` and `body` elements are two of the 1024 levels.
- Raw elements left open between Markdown blocks are written in front of every later raw HTML block and every later paragraph or heading that holds inline HTML. When that adds up to more than 2 097 152 characters in one document, the extraction stops with exit code 2, also when the nesting is below 1024 levels, and the error names this limit.
- The matching stops the same way when more than 1 000 000 similar block pairs would have to be considered. The library `limits` default to the same two values for block pairs and similar block pairs. `maxSimilarityWork` has no default bound.
- The hosted page uses lower nesting and matching limits: 512 levels, 50 000 similar block pairs and 2 000 000 token comparisons in the similarity search.

## Use from Node and TypeScript

The package is an ES module written in TypeScript and ships its type declarations. The library entry exports the comparison without the command-line interface, the file reader or the network code. It imports no Node.js built-in modules, which is how the hosted page bundles it into a Cloudflare Worker.

```ts
import { run, renderJson } from 'markdown-parity-check';
import type { Report, SourceInput } from 'markdown-parity-check';

// htmlText and markdownText are the two documents you already fetched or read.
declare const htmlText: string;
declare const markdownText: string;

const base = 'https://example.com/page';
const source = (file: string, body: string): SourceInput => ({
  meta: { kind: 'file', file, bytes: new TextEncoder().encode(body).length, baseUrl: base },
  body,
  base,
});

const report: Report = run(source('page.html', htmlText), source('page.md', markdownText), {
  strict: false,
  mode: 'offline',
});
console.log(report.summary.result, report.summary.exitCode);
console.log(renderJson(report));
```

`run(html, markdown, options)` returns the `Report` object. `renderJson(report)` returns the string that `--format json` prints, with URL query values and fragments masked and credentials removed. In the object `run` returns, the findings are already masked, and the `sources` fields that the caller passed in are kept as given, so log the report through `renderJson`. Render the report object that `run` returned. The masking is tracked on the findings of that object, so a copy made with `structuredClone` or `postMessage` before it is rendered can be masked a second time, which in rare address shapes changes the displayed text. The result, the exit code and the finding codes stay the same, and nothing is unmasked. A completed run has the result `pass` with exit code 0 or `fail` with exit code 1. When the comparison cannot finish, for example because the content is empty or a limit is exceeded, `run` throws a `RunError`, and `errorReport` builds the error report the command prints in that case.

The options type is `RunOptions`. It takes `selector`, `frontMatter`, `strict`, `mode` and `htmlProfile`, which is `generic` or `starlight`, as [docs/starlight.md](https://github.com/turva-dev/markdown-parity-check/blob/main/docs/starlight.md) describes. The report records `mode` as `url` or `offline`, and it does not switch any check on or off. When the Markdown source has `kind: 'url'` in its `meta`, the delivery check runs first and reads the HTTP `status` and `contentType` from that `meta`. `run` does not read the HTTP status of the HTML source. The command checks the HTML request itself and ends with exit code 2 on an HTTP error.

A host with a smaller CPU or memory budget can pass lower `limits`, typed as `Partial<RunLimits>`, so any one of the four keys is enough: `maxAlignmentPairs`, `maxSimilarityCandidates`, `maxSimilarityWork` and `maxNestingDepth`. The nesting limit also applies to raw HTML blocks inside the Markdown. A key that is none of these four throws a `TypeError` that names it when the block comparison starts, so a misspelled `maxSimilarityWork` cannot leave the search unbounded. A limit that is zero, negative or NaN throws a `TypeError` when the step that uses it starts, which is before the extraction for `maxNestingDepth` and the block comparison for the other three, and a valid limit that is exceeded is a `RunError` whose message names the limit. The command line reports it with exit code 2.

Set `maxSimilarityWork` when the library compares untrusted documents. The limit is counted separately for the block pairing and for the links of each matched block pair, so it is not one total for the whole run. With the default limits one worst case at the full 4 000 000 block pairs, 100 HTML blocks of 870 distinct words against 40 000 Markdown blocks of one word each, took tens of seconds in hand timings on development machines. In the same case, a value of 2 000 000 made the pairing step stop, and the whole call, parsing included, took about a second.

The library has no time limit and no memory limit of its own. A program that compares untrusted documents needs a time limit and a memory limit of its own, enforced outside the calling thread, for example in a worker thread, in a separate process or in an isolate with a CPU limit. `run` is synchronous, so a timer in the same thread cannot interrupt it, and the command line uses a worker thread for that reason. The link target limits under the limits of the method and the raw wrapper limit of 2 097 152 characters, `MAX_RAW_WRAPPER_WORK` in the source, are a `RunError` as well.

Some costs come from the parsers and are not bounded by this package. The costs of nested lists, nested links and elements left open are described in [SECURITY.md](https://github.com/turva-dev/markdown-parity-check/blob/main/SECURITY.md#network-and-file-access). The table rule of `micromark-extension-gfm` and the bare link rule of `mdast-util-find-and-replace` take more than linear time, and for a table the cost shows at ordinary sizes. In hand timings of `run` with Node.js 26 on one development machine on 2026-11-22, a two-column table of 8 KiB took about 40 ms, 16 KiB about 110 ms, 32 KiB about 600 ms and 64 KiB, 6 552 rows, about 3 s. In earlier hand timings a table of 10 000 one-cell rows and one row of 30 000 cells, under 250 kB, took tens of seconds to parse, and so did 100 000 bare links in one paragraph, 2.8 MB. A document with very many blocks needs a lot of memory. A document of 650 000 paragraphs inside 1 000 nested elements, 5 MiB, ran out of memory at about 4 GB, which ends a library process, while the command line stops the same run with exit code 2.

The caller fetches the pages and decides which addresses are allowed. The address policy that the command applies is exported as `assertPublicHost` and `isPublicAddress`. `assertPublicHost` takes `url.hostname` of a parsed `URL`, because the URL parser has already written a literal such as `2130706433` or `0x7f.0.0.1` as dotted decimal by then. A caller that checks the host and the resolved addresses and then lets `fetch()` resolve the name again can be sent to another address by a DNS answer that changes in between. The package exports no helper that pins the checked address, while the command connects to the address it checked.

### Report format

The JSON report is the `Report` type. Its top-level fields are:

| Field | Content |
| --- | --- |
| `schemaVersion` | The number `1`. |
| `toolVersion` | The release that produced the report. |
| `generatedAt` | The time the report was made, as an ISO 8601 timestamp in UTC. |
| `mode` | `url` or `offline`. |
| `sources` | The metadata of the HTML and the Markdown input. For a local file, `bytes` is the size of its text without a byte order mark, counted as UTF-8, and not the size of the file on disk. |
| `extraction` | How each side was extracted. It is `null` in an error report and in a result that failed at the delivery check, because no extraction result is reported then. |
| `summary` | `result`, which is `pass`, `fail` or `error`, then `strict`, the counts `errors`, `warnings` and `infos`, `coverage`, which is `null` when nothing was compared, `exitCode` and, when `result` is `error`, `error` and sometimes `errorValue`. |
| `findings` | A list of `Finding` objects, each with `code`, `severity`, `direction` and `message`, and where they apply the `html` and `markdown` locations and the `before` and `after` text. `before` is the value on the HTML side and `after` the value on the Markdown side. The `html` location carries the `path` of the block's element from the content container, such as `main > section > p`. A path of more than 25 elements shows its first 8 elements, the count of the elements left out in the form `(18 more)`, and its last 16. |
| `limitations` | The fixed list of what the check does not cover. |

When the arguments fail validation, the command builds the error report from the raw arguments. It records `mode` as `url` when `--url` is present and `summary.strict` as true when `--strict` is, counting each only where it is an option: not as the value of the option before it, as in `--selector --strict`, and not after a bare `--`. It prints the JSON to standard output only when the raw arguments ask for JSON. A command line with neither option is recorded as `offline` and not strict. One that gives `--markdown-url` without `--url` is recorded as `offline` too, and its `strict` still follows `--strict`.

## Development

The sources are TypeScript under `src/`, compiled with `tsc` to `dist/`. Clone the repository, build it and run the bundled example:

```sh
git clone https://github.com/turva-dev/markdown-parity-check.git
cd markdown-parity-check
npm ci --ignore-scripts
npm run build
node dist/src/cli.js --html-file test/fixtures/same/page.html --markdown-file test/fixtures/same/page.md --base-url https://example.com/page --front-matter strip
```

The example compares matching content and exits with code 0. Without `--front-matter strip` the same pair fails, because the front matter is compared as content.

`npm run typecheck` runs `tsc --noEmit`. `npm test` builds first and then runs the tests against `dist/`.

## Release process

After CI passes on the main branch, `.github/workflows/release.yml` packs the tarball once and, when the version is not on npm yet, publishes it with trusted publishing over OIDC and no stored npm token. It checks the registry copy against the packed file before it creates the GitHub release with that tarball and the version's CHANGELOG.md section as notes. A version without that section, or one that is already on npm with different content, stops the release.

## Verify a release

GitHub Actions publishes every version from 0.1.2 on with npm trusted publishing, and each one carries a provenance attestation. To check one, install it in an empty directory and ask npm to verify the signatures, with the version you want to check:

```sh
mkdir verify-mpc && cd verify-mpc && npm init -y && npm install markdown-parity-check@0.2.75 --ignore-scripts && npm audit signatures
```

`npm audit signatures` checks the registry signature and the provenance attestation of each installed package that has one. The attestation of this package names three things to compare with what you expect: the repository, the workflow file `.github/workflows/release.yml` and the commit that produced the tarball. The npm version page shows them under Provenance. GitHub Actions built versions up to and including 0.2.43 in `github.com/erekola/markdown-parity-check`, before the repository moved to the turva-dev organization on 2026-11-25, and every later release in `github.com/turva-dev/markdown-parity-check`.

Tag `v0.2.75` must point at that same commit, and `gh api repos/turva-dev/markdown-parity-check/commits/v0.2.75 --jq .sha` prints it. A mismatch is a reason not to use that version. Provenance proves which workflow built a release and from which commit. It does not prove that the code is safe, so reading the source and the dependencies stays your job.

## Security

Report vulnerabilities privately to info@turva.dev. See [SECURITY.md](SECURITY.md) for the reporting instructions and the operating limits.

## License

MIT. See [LICENSE](LICENSE).
