# markdown-parity-check changelog

Each section is the change list of one release. The release workflow uses the section of the released version as the GitHub release notes and stops the release when that section is missing.

## 0.2.52 (2026-12-06)

Fixes for three items that 0.2.51 left open, and for one code scanning alert in the tests. Each behavior change has regression tests that fail on 0.2.51, and the first two also change which inputs pass.

- Behavior change: content that a browser moves out of a table is also compared when the table, a row group, a row or a column group around it is hidden or aria-hidden. A browser shows that content in front of the table, outside the element that hides it. Up to 0.2.51 a hidden table hid it, in the HTML page and after a raw `<table hidden>` in the Markdown, where every later block was left out. The cells and the caption of a hidden table stay hidden. Content in a column group that is not a column now moves out as well. In the HTML page, so does what a hidden row or row group holds outside its cells, in a table inside an inline element such as `span`.
- Behavior change: a closing tag such as `</div>`, `</section>` or `</li>` is ignored while an element that bounds its scope is open inside the element of that name, as a browser ignores it. These elements are `template`, `object`, `marquee`, `applet`, a table, and a cell or a caption that stands in a table. For `</li>` a `ul` or an `ol` counts as well. The closing tag of a table part, such as `</tr>`, is ignored only across a nested table or a `template`. This holds in the HTML page and in a raw HTML block of the Markdown. Up to 0.2.51 the parser closed every element up to the matching one, so the content after `<div hidden><template></div>` was compared, while a browser keeps it inside the template. The hidden table change above depends on this one: without it, 3 inputs that a fuzz run found showed content that a browser hides.
- Some inputs that 0.2.51 read like a browser now read differently from a browser. In a fuzz run checked against a browser these were 68 of 16 000 inputs, while 7 414 inputs that 0.2.51 read differently from a browser now read like one. In 67 of the 68 a hidden table or table part had also hidden the content in question, and the other one is a `<table>` start tag directly in a table in a hidden `div`. The 68 are an element such as `template`, `object`, `marquee`, `applet` or a hidden `span` left open in a Markdown paragraph after a hidden table or table part, and a `<table>` start tag directly in a table, a row group or a row. A hidden `span` left open gets the warning `MARKDOWN_INLINE_HTML_UNSUPPORTED`. Outside the fuzz run, two more shapes that 0.2.51 read like a browser when a closing tag such as `</div>` or `</span>` follows them now read differently, also without a hidden table. One is an element that stands directly in a table, a row group, a row or a caption and is followed by a row or cell start tag, or by a table start tag outside a caption. The other is a `<table>` start tag in an open paragraph with an inline element such as `span` open in between.
- Behavior change in the report: an element path of more than 25 elements is shown as its first 8 elements, the number left out, as in `(18 more)`, and its last 16. Up to 0.2.51 every finding carried its whole path. A 244 kB page with 30 000 paragraphs under 800 nested elements gave a JSON report of 154 million characters, and 0.2.52 gives 14.5 million. The run time fell with it, from 4.3 to 0.45 seconds in one measurement.
- The HTML page is now read with the subclass of the `htmlparser2` parser that the Markdown reader already uses. The subclass reads the internal members `readTagName` and `popElement`, and now also `stack`. `htmlparser2` stays pinned to exactly 12.0.0.
- Tests: a check in `test/review-1206-display.test.ts` compares whole address tokens instead of a substring of a URL. That closes CodeQL alert 9, `js/incomplete-url-substring-sanitization`, which was raised against a test expectation.
- Tests: the new ones are in `test/review-1206-0252.test.ts`, with expectations read from a browser's own parser. Its 44 cases marked "(control)" pass on 0.2.51 as well, and the other 52 fail on it.
- The README lists the shapes the parser still reads differently from a browser, under Limits of the method.
- The README example and the verify command name 0.2.52.

## 0.2.51 (2026-12-06)

Fixes from the outside review of 2026-12-05, second part. Most of them close a way for a page to keep content or a changed link out of the comparison while a run with `--strict` still passed. One turns a warning into the error the README promises. Every fix has a regression test that fails on 0.2.50, and each changes which inputs pass, as labeled below.

- Behavior change: a self-closing `<math/>` or `<svg/>` in a Markdown paragraph is closed by itself, whatever attributes it has, as in HTML. Up to 0.2.50 only a left-out one was, so the text after `<math hidden/>` up to a later `</math>` was skipped, although a browser shows it.
- Behavior change: a hidden or left-out inline element whose closing tag sits inside emphasis or a link gives the warning `MARKDOWN_INLINE_HTML_UNSUPPORTED`, and its text is compared as visible. HTML ends the element at that closing tag, as in `<span hidden>*b </span>shown*</span>`, while the tool paired the opening tag with a later closing tag and skipped the text in between. A raw text element such as `script` whose closing tag sits in a code span gives the same warning.
- Behavior change: in a raw HTML block of the Markdown, a stray `</body>` is ignored, as a browser ignores it. Up to 0.2.50 the content after it was not compared. A `header` or `footer` at the top level of a raw HTML block is compared as content, because the block has no page around it.
- Behavior change: a raw HTML wrapper such as `<div hidden>` that is opened inside a blockquote or a list item ends with that blockquote or item, as `</blockquote>` and `</li>` end it in HTML. Up to 0.2.50 it stayed open and hid the later blocks of the document, up to a closing tag, without a finding. A browser ignores that end tag while an element such as a `template`, `object` or `marquee` opened inside is still open, and the wrapper then stays open. A closing tag inside the blockquote or item that also ends it, such as a raw `</ul>`, `</ol>`, `</li>` or `</blockquote>`, ends the blockquote or item there, as in HTML. The end tag the Markdown writes for the blockquote or item later is then read against the elements still open, as a browser reads it.
- Behavior change: since 0.2.45 the slashes of an unquoted attribute value are protected before the Markdown is parsed. This now happens only for a tag that holds no blank line and that the parser then reads as HTML. Up to 0.2.50 a `<a` in one paragraph and `ref=https://example.com/x>` in the next were read as one tag, and the link in the later paragraph was not compared.
- Behavior change: a relative link pair that differs under every base, such as `/a` against `/b` or `a` against `b`, is the error `LINK_TARGET_CHANGED` also when the HTML declares a `<base href>`. Up to 0.2.50 that base turned such a pair into the warning `LINK_UNVERIFIED`. Some pairs stay that warning under a declared `<base href>`, such as `./a` against `./b`, `../a` against `../b` or `//host/a` against `//host/b`, and a `--strict` run fails on them as well.
- Behavior change: in a table with a rowspan or colspan, whose cells are not compared, a changed link text whose letters and digits stay the same is `TEXT_CHANGED`, or `TEXT_MINOR_CHANGED` when only case, punctuation or typographic characters differ. A link whose letters or digits changed is reported as `LINK_MISSING` and `LINK_ADDED`, as before. A check mark swapped for a cross in such a link passed before.
- Behavior change: the `charset` parameter of a `Content-Type` header is read as a browser reads it. A quoted value of another parameter, as in `note="a; charset=iso-2022-jp"; charset=utf-8`, no longer chooses the encoding.
- Behavior change: a `<base>` inside `noscript` no longer sets the base for relative links, and neither does one inside `svg` or `math` unless an HTML integration point such as `foreignObject` sits between them. A browser that runs scripts ignores such an element. Up to 0.2.50 it moved the page's relative links to another address for the comparison only. A `<base>` inside `template`, `iframe` or a raw text element never did, and a test now pins that for `template`.
- Behavior change: content that a list holds outside its items, an item inside a wrapper element of a list, and content that a browser moves out of a table because it stands outside the caption, the rows and the cells are now compared. The list content stays in place and the item counts in the list's numbering. The moved table content comes before the table, where a browser shows it. Up to 0.2.50 all of it was dropped.
- Behavior change in the `starlight` profile: the + or - marker of an inserted or deleted code line goes to the first span the code text keeps, so a hidden span in front of it no longer removes the marker. An image with alt text between the tab controls and the panels stops the comparison, as text and an iframe there already did.
- Behavior change in URL mode: an HTML page served as Markdown is recognized behind more shapes at its start. A comment ends where it ends in HTML, so `<!-->`, `<!--->` and `--!>` close one. An end tag that a browser ignores before the document is skipped. A doctype counts with or without white space before `html`, and `<html/lang="en">` counts as an html tag.
- The dependency `htmlparser2` is pinned to exactly 12.0.0, because the Markdown reader now relies on two of its internal members, `readTagName` and `popElement`.
- Tests: the new ones are in `test/review-1206-k10a.test.ts`, `test/review-1206-k10b.test.ts`, `test/review-1206-k10c.test.ts` and `test/review-1206-k10d.test.ts`, and the cases marked "(control)" pin output that must not change. The cases in `test/review-1206-k10d.test.ts` come from an old-against-new fuzz of the first 0.2.51 candidate, and 15 of its 17 cases fail on that candidate. `test/review-sol-s4a.test.ts` now expects a `header` at the top level of a raw HTML block to be compared as content.
- The README example and the verify command name 0.2.51.

## 0.2.50 (2026-12-06)

Fixes from the outside review of 2026-12-05. Each fix comes with a regression test. Four changes move what a run reads, how it ends or what it writes, and they are labeled below.

- Masking: report text is masked before its white space is collapsed and before it is cut. A tab, a line break, U+2028 or U+2029 after the colon of `https://user:<tab>secret@host/p` became a plain space first, which the masking reads as ordinary text, so the password reached the excerpt of a front matter, of a raw HTML block, of a code block inside a link and of a Starlight iframe title. The indentation after a line break counts as part of the break, so a front matter value continued on an indented line is masked too.
- Masking: more shapes of user information are masked in report text. These are a quote or a parenthesis inside the password of a scheme-less `user:pass'word@host.example/p`, a `]` with no `[` in front of the host, a control character such as U+200E next to the colon or the port, a user name in parentheses followed by a password and a space, a second URL that opens right after a `(` in the same word, and a numeric password after U+2028 in `NUMBER_CHANGED`. A link target that starts with DEL or a C1 control character in front of `//user:secret@host` is masked like one that starts with a format character. Cutting an excerpt no longer splits a surrogate pair. After the addresses in report text are rewritten, the text is read once more for user information behind `//`. The exported `redactText` masks the shapes listed here too.
- Masking: the source addresses that a library caller passes in are read for a scheme-less user information first, so `user:secret@host.example#a=b` no longer shows the password. An argument error that repeats a value holding white space and an `@`, such as `--format "https://example.com/p user:secret@other.example/q"`, shows `***@` and the text after the last `@`. A selector is masked before it is cut to 120 characters. A `file:` base whose path holds an `@`, such as `file://host/a@b/dir/`, no longer shows its host name in a link finding.
- Library: the findings of the object `run` returns are masked, as the README says. Up to 0.2.49 a footnote identifier and a `Content-Type` value stood there as written, control characters included. The object holds the form that `renderJson` prints, such as `https://***/`. The exported `maskHref` is now another name for `maskUrl`, which masks `user:secret@host.example/p`, a shape that `maskHref` showed whole, and shows `https:/user:secret@host/x` as `https://***`.
- Behavior change: a document whose link targets and link texts add up to more than 64 Mi characters stops the run with exit code 2 and the message `Comparison limit exceeded`. The limit is the constant `MAX_LINK_TARGET_TOTAL`. In the outside review's measurement, a Markdown file of 152 563 bytes used one long reference target 2 000 times in each of 16 paragraphs, and the command line ran out of memory with exit code 134 and no report. A reference target is now resolved once and shared by every reference to it.
- Behavior change: `--html-file` and `--markdown-file` read only a regular file. A named pipe or a device blocked the run before the deadline of `--timeout-ms` had started. Such a path now exits with code 2 and `not a regular file`.
- Behavior change: `--output` gives the report file no wider permissions than the file it replaces. Up to 0.2.49 a target that only its owner could read got the default permissions.
- Behavior change: a closed standard error no longer changes the exit code. The write error was an unhandled event, so a run that found no difference exited 1.
- The release check follows no redirect and asks the registry for an uncompressed response. The release check is not part of the package.
- The lockfile takes @types/node 22.20.7, a development dependency, from Dependabot pull request 11.
- Tests: the new ones are in `test/review-1206.test.ts`, `test/review-1206-cli.test.ts` and `test/review-1206-display.test.ts`, and the cases marked "(control)" pin output that must not change. `test/review-1122.test.ts` now expects the masked form `https://***/` in the object `run` returns. `test/linear.test.ts` leaves out of its comparison with the old expression the texts in which a `(` is followed in the same word by a slash, a backslash, a `?`, a `#` or a dot before a letter, because a second URL can open there. Where the last masking pass changes the old result, the test expects the changed result.
- The README example and the verify command name 0.2.50.

## 0.2.49 (2026-12-04)

A fix found in a differential run against commonmark.js on 2026-12-04. It comes with tests that fail on 0.2.48, and it changes which inputs pass, as labeled below.

- Behavior change: a list right after an indented code block is now read as a list. The Markdown parser, micromark 4, treated such a list as if it interrupted a paragraph, so a numbered list that started with a number other than 1, or a list whose first item was empty, came out as paragraph text. A page whose Markdown had `    code` and then `2) item` failed with `NUMBER_CHANGED` and `STRUCTURE_CHANGED` against HTML that showed the same list, and two such items gave `BLOCK_MISSING` and `BLOCK_ADDED`. The package now gives micromark its own list construct. That construct clears the interrupt state after an indented code block and leaves everything else to micromark's list construct.
- Tests: the new ones are in `test/review-1204.test.ts`. All of them fail on 0.2.48, except the cases marked "(control)", which pin behavior that must not change.
- The README example and the verify command name 0.2.49.

## 0.2.48 (2026-12-04)

This release changes documentation only. No behavior changed.

- The README corrects six sentences that an outside review of 2026-12-04 found to say less or other than the code does. A relative link pair that differs under every base, such as `guide` and `other`, is the error `LINK_TARGET_CHANGED` also without `--base-url`, and the warning `LINK_UNVERIFIED` covers only a pair that some base could make equal. The masked form of `ftp://corp.example\erik:password@host.example/` in an error is `ftp://***/`. The nesting depth counts the `html` and `body` elements of a page. Raw elements left open between Markdown blocks stop the run at 2 097 152 characters of written prefix, which can come before the nesting limit. The findings of the object `run` returns are already masked, and only the `sources` fields the caller passed in are kept as given. An argument error reads `--url` and `--strict` only where they stand as options, not as the value of the option before them or after a bare `--`.
- `test/readme-promises.test.ts` holds the README number of the raw wrapper limit to `MAX_RAW_WRAPPER_WORK`.
- `SECURITY.md` says that the registry served the provenance attestation for every version from 0.1.2 to 0.2.47, read on 2026-12-04. It stopped at 0.2.44, read on 2026-12-01.
- The README example and the verify command name 0.2.48.

## 0.2.47 (2026-12-02)

Fixes from the outside review of 2026-12-02. Each one has a test that failed on 0.2.46. Four changes move which inputs pass or stop and are labeled below.

- Behavior change: a doctype with any white space between `<!doctype` and `html` is HTML in the delivery check. Up to 0.2.46 only a gap of 19 characters or fewer was seen, so a response served as `text/markdown` with a longer gap passed `DELIVERY_MARKDOWN_IS_HTML`, and a `--strict` URL run of a page with that doctype exited 0 when the content was otherwise equal. It is now `DELIVERY_MARKDOWN_IS_HTML` and exit code 1.
- Behavior change: in local-file mode with no `--base-url`, a relative link that only the page's own `<base href>` resolves, written the same in the Markdown, is a `LINK_UNVERIFIED` warning. The Markdown has no base, so equal text did not show that both point to the same place, and 0.2.46 reported nothing. The warning fails a `--strict` run. Giving `--base-url` makes both sides resolve, as before.
- Behavior change: a document whose raw HTML blocks leave elements open over so many later blocks that the elements written in front of those blocks add up to more than the 2 MiB limit `MAX_RAW_WRAPPER_WORK` stops the run with exit code 2 and the message `Raw HTML wrapper limit exceeded`. Each raw block is read behind the open elements, so the work grew with stack depth times block count: 18 KiB of Markdown took 1.2 s on 0.2.46. A deep stack over a few hundred blocks and a shallow one over thousands still run.
- Behavior change: `--output` writes through a temporary file whose name is random, opened so that an existing file is never reused, and the error path removes that file only when this run created it. Up to 0.2.46 the name was made of the process id and the clock, and the error path deleted whatever file had that name.
- A format character such as U+2060, U+200C, U+200D, U+200E or U+00AD in front of `//user:secret@host` no longer shows the user information in a link finding. The leading-character rule covers every format character and default-ignorable code point now, not only a short list.
- A colon followed by a tab in front of `secret@host/path` is masked in a link finding, as the README says. The e-mail link that the Markdown parser reads out of such text was shown with its address.
- A source address that holds a space in its query or fragment is masked in the report when the library caller passes it unmasked. A selector that holds an `@` is read as an address before it is cut to 120 characters, so a cut inside a password no longer leaves part of it, and a selector written without a scheme is no longer shown whole in the extraction strategy.
- The release check `tools/release-check.ts`, which is not part of the package, refuses a `dist.tarball` that is not https or is on another host than the registry, gives each request a 60 s limit, and refuses a download that announces or turns out to be more than 16 MiB, or a version record over 4 MiB.
- README: the delivery check, the `<base href>` warning, the raw HTML limit, `--output`, the selector and the leading format characters are described.
- Tests: the new ones are in `test/review-1202.test.ts`. Two older tests changed with the behavior above: the registry fixture of `test/review-1023.test.ts` names a tarball on the registry host, and the deep wrapper stack of `test/review-0222.test.ts` may now stop on either limit.

## 0.2.46 (2026-12-01)

The trailing-dot strip in the address policy runs in linear time. It closes CodeQL code scanning alert 8 (js/polynomial-redos).

- `assertPublicHost` removed trailing dots from a host name with a regular expression that could take quadratic time on a name made of many dots. It now scans from the end of the name for the last character that is not a dot. The verdict is the same for every name: `localhost..` is still read as `localhost`, and a name that is only dots is still refused. A new test block, `assertPublicHost trailing dots (0.2.46)`, covers both and a long run of dots.

## 0.2.45 (2026-12-01)

Fixes from the 2026-12-01 repository review. Each fix to how the tool reads, compares or reports has a test that failed on 0.2.44. Two behavior changes move which inputs pass and are labeled below. The rest corrects an output or a wrong rejection.

- Behavior change: a plus, minus or Unicode minus sign directly in front of a currency symbol is part of the number. `-$50` against `$50`, `-€120` against `€120` and a Unicode minus sign then `$50` against `$50` are now a `NUMBER_CHANGED` error and exit code 1. Up to 0.2.44 the sign was dropped, so they were a `TEXT_MINOR_CHANGED` warning and exit code 0, although `-120 EUR` against `120 EUR` was already an error. A minus sign in front of a letter, as in `f(x) = -x` against `f(x) = x`, stays a warning.
- Behavior change: the address policy blocks every name whose last label is `localhost`, `localdomain`, `local`, `internal`, `home`, `lan`, `corp`, `test`, `invalid`, `arpa` or `onion`, which is the list of the validator package and of the hosted validator. It blocks `home.arpa` and every other `.arpa` name, `router.lan`, `a.corp`, `x.localdomain` and a host written with more than one trailing dot such as `localhost..`. Up to 0.2.44 only `localhost`, `.localhost`, `.local`, `.internal` and `.home.arpa` were blocked by name. Every DNS answer was and is checked as well, so a name that resolved to a private address was already refused. The change stops the lookup itself. The test suite names its fake hosts under `.example` now, because `.test` is blocked.
- A link that a base hiding user information resolves is shown as it was written, also when it is written as `https:subpage`. That form parses as an absolute address on its own and as a relative one against an `https` base, and 0.2.44 showed the resolved address, password included, in the `before` field of the JSON report. A target now counts as absolute only when every kind of base leaves it unchanged.
- An unquoted attribute value that holds slashes, as in `<svg data-url=https://example.com/>HIDDEN</svg>` or `<a href=/docs/page>`, is read as part of the tag. micromark ends such a value at the first slash, so the tag was plain text and its content was compared as visible. A trailing slash in an unquoted value is no longer read as a self-closing tag.
- A left-out `svg` written as `<svg/>` inside another `svg` no longer takes the closing tag of the outer one, so `<svg><svg/>hidden</svg>` hides its text as the HTML side does.
- A front matter fence that closes at once with a `...` line is stripped under `--front-matter strip`. Before, a document made of `---`, `...` and a body kept the `...` line as a paragraph and failed with `BLOCK_ADDED`. A pair of `---` lines with nothing between them is still no front matter.
- A meta charset that the runtime reads as UTF-16 on a page that reads as ASCII is read as UTF-8, as `utf-16` already was. This now holds for `ucs-2`, `unicode`, `csunicode` and `iso-10646-ucs-2` as well. A Content-Type parameter that only ends in `charset`, such as `x-charset=windows-1252`, is no longer read as the charset.
- `resolveLimits` takes the default for a member that is present and `undefined`. It threw a `TypeError` before.
- The command-line error report now tells which tokens are option values. `--format json --selector --format` gives a JSON error report, and `--selector --url --format json` reports the mode `offline` instead of `url`, because the `--url` is the value of `--selector`.
- Removed code that nothing used: the `similarity` function of `src/align.ts`, the `maskUrl` re-export of `src/run.ts` and an unused helper of `test/compare-links.test.ts`. The package entry point is unchanged.
- README: the address policy list, the first-answer rule for names with several addresses, the zlib reading of `deflate` and the sign rule are stated. SECURITY.md records the provenance check of every version from 0.1.2 on and the `npm audit` result of 2026-12-01.
- `docs/starlight.md`, which is not in the npm package, says that a code line marked as inserted or deleted gets no marker when it is empty or when its first span that is not an indent span does not start with text. The code already did so.
- Tests: `test/review-1201.test.ts` holds the red-then-green cases. `test/review-0237.test.ts` now asserts what an empty fence does instead of only comparing two line endings, and `test/oracle-1123.test.ts` writes links into its files and adds fixed bases for the link case, so a leak of a password from a base address, as in the third item above, is found.

## 0.2.44 (2026-11-29)

The repository moved from the erekola account to the turva-dev organization on 2026-11-25, and this release carries the new address. The code is unchanged. The check results and exit codes stay as in 0.2.43. Only the `toolVersion` field of a report moves to 0.2.44.

- `package.json` names `github.com/turva-dev/markdown-parity-check` in `homepage`, `repository` and `bugs`. The README clone command and its links to `docs/starlight.md` and to turva-worker name the new addresses too.
- The release check in the README and in SECURITY.md says which repository a provenance attestation names: `github.com/erekola/markdown-parity-check` for versions up to and including 0.2.43, and `github.com/turva-dev/markdown-parity-check` for every later release.
- The README masking paragraph is corrected in two places to match what 0.2.43 already does. A scheme-less user name and password followed by a query that holds a value, such as `Name:pw@host.example?q=1`, is shown in lower case as `name:***@host.example?q=***`. A tab right after the colon is masked in a link target, a message and an option value, and in a scheme-less form only when a path, a query that holds a value or a fragment that holds an equals sign follows the host name. A label followed by a tab and an e-mail address with a path, such as `Email:` and a tab before `bob@example.com/x`, is masked too, and its e-mail link is shown as `Link "***" (***)` in a finding.

## 0.2.43 (2026-11-23)

Masking repairs after a second independent run against 0.2.42, and a role attribute that is read as a list. Only what a report shows changes, with two exceptions that the list names. What is compared and every finding stay the same for the masking. Each exception is labelled.

- Report text is read like a link target. A word of an excerpt, a message or a link text whose text before its last `@` holds a colon after the scheme word, a backslash, a question mark or a number sign is shown by the rule a link target gets. So `https://CORP\erik:password@host.example/x` is shown as `https://***/`, and `DOMAIN\erik:password@host.example/p` and `:password@host.example/x` are shown as `***`. In 0.2.42 these forms were masked in a link finding and shown in full in an excerpt, a message and a link text, and the report text block showed a backslash-written address whole. The reading goes by shape, so text that reads as user information is masked even when it is prose: `Meet 10:30@venue ok` is shown as `Meet *** ok`, and `std::vector@x` as `std:***`. The word in front of the colon keeps the case it was written in. No finding code and no exit code changes.
- A password of digits only in these forms, and in a scheme-less `user:password@host.example/path`, no longer reaches the values of a number finding. The finding keeps its code, and the values are left out as they already are for `https://user:password@host.example/`. The same holds for numbers in prose that the reading above masks, such as `Meet 10:30@venue ok` or `Ratio 3:1@home`: they are left out of the number finding too, under the same code.
- A password that holds white space is masked in running text after `://` or after a leading `//` with no backslash domain, as in `//user:pass word@host.example/p`, where 0.2.42 showed the text after the white space. A tab right after the colon of the user information, as in `//user:<tab>password@host.example/p`, is masked too, in a report text and in the text of a block. A tab right after the colon of a scheme-less `user:<tab>password@host.example/path` is masked in a link target, a message and an option value. In an excerpt it is shown, as a space is, because the text of a block has turned the tab into a space.
- A scheme-less `user:password@host.example/path` whose password holds a number sign, a question mark, a space or a backslash is masked as `user:***`. In 0.2.42 the text after that character was shown, in the link finding before and after and in the fetch error of the URL mode. A one-letter word before the colon is a drive letter. It is left alone.
- An option value that an error repeats is read as a link target first, so a special scheme with a backslash authority, as in `ftp://corp.example\erik:password@host.example/` given as `--base-url`, `--timeout-ms` or `--html-file`, is shown as `ftp://***`. In 0.2.42 the error showed it whole.
- A rejected `--selector` that holds an `@` is no longer quoted from the message of the selector parser, which quoted the text around the at sign in lower case, and the value that the error names is masked by the same reading. The message of every other selector error is unchanged.
- URL mode, behaviour change: a `Location` header is read as UTF-8, as a browser reads it. Node.js hands the header over as one code unit per byte, so the bytes of an ideographic space, a no-break space or U+FFFD in front of `/\erik:password@host.example/p` were not seen as leading characters in 0.2.42, and the password showed. A header that holds a code unit above U+00FF is used as it is. A redirect whose `Location` holds UTF-8 bytes now resolves to the Unicode text, so its target can differ from 0.2.42. A byte that is not valid UTF-8 becomes U+FFFD, so a path that holds the Latin-1 byte E9 for the letter é, as in `/caf` followed by that byte, is fetched as `/caf%EF%BF%BD`, where 0.2.42 fetched `/caf%C3%A9`.
- The `role` attribute is read as a list of tokens, as WAI-ARIA 1.2 reads it: the first token that names a known role decides, in lower case and after the white space around the tokens. Behaviour change: an element with `role="navigation foo"`, `role=" navigation "` or `role="foo navigation"` is left out of the comparison as a navigation element is, where 0.2.42 compared it as content. An unknown token alone, such as `role="foo"`, still leaves the element compared. A page whose whole content sits in such an element now ends with the error `HTML main content is empty` and exit code 2. A known role is a role of the WAI-ARIA 1.2 list, so `doc-toc navigation` reads as navigation, and `[role=main]` stays an exact match.
- The README masking paragraph lists what is masked and what is shown by design, and nine further README statements are corrected: the `--selector` outcomes, the error for a source with no `<body>` element, the Starlight aside whose title is compared although it is `aria-hidden`, the warnings and information findings, the integer reading of a table span, the start of an HTML page in the URL mode, the 8192 UTF-16 code unit limit, the `renderJson` return value, the nesting limit that throws a `TypeError` for an invalid value, the `bytes` of a local file and the moment at which the command builds the report for an argument error.
- New tests: `test/review-1123.test.ts` holds the red-then-green cases of this release, and `test/oracle-1123.test.ts` runs a seeded generator of user information forms across the report positions and asserts that a canary password never shows in the text or the JSON output, except for the forms that the README names as shown. It runs light by default. `ORACLE_CASES` and `ORACLE_SEED` widen and move it.

## 0.2.42 (2026-11-22)

Masking repairs after an independent rerun against 0.2.41. Only what a report shows changes. What is compared and every finding stay the same.

- A link target without a scheme word before its colon that holds a colon and no `/` before its last `@` is shown as `***`. In 0.2.41 a Windows domain user as in `CORP\erik:password@host.example/x`, an empty user name as in `:password@host.example/x` and an `@` in the user name as in `erik@:password@host.example/x` were shown in full in every link finding, because the URL parser resolves them as a path. A single leading backslash, as in `\user:password@host.example/x`, is masked the same way.
- A base address that hides user information, given as `--base-url` or written in a `<base href>`, as in `https://CORP\erik:password@host.example/dir/`, is shown as its scheme and `//***/` in the report header and in the JSON `sources`, and a relative link resolved against it is shown as written. In 0.2.41 the base and every resolved link showed the password in their path. A `meta.baseUrl` that a library caller passes is read the same way.
- In the URL mode, a followed redirect whose `Location` reads as user information, as in `user_name:password@host.example`, makes the final address show as its scheme and `//***/`, in the report and in a fetch error after that hop, and the links resolved against it are shown as written. So does a `--url` of these shapes, as in `http://host.example:8080\erik:password@other.example/p`, which the URL parser reads as a host, a port and a path. `fetchUrl` returns that form in the new field `shownFinalUrl`, set only in these cases. In 0.2.41 the final address and the resolved links showed the password in their path, and a `--url` of these shapes showed it in the error text as well.
- A refused `user:password@host.example/p`, as a `--url` or as a redirect `Location`, is shown as `user:***@host.example/p` in the fetch error, as the scheme-less form is in a report. In 0.2.41 the error showed it whole.
- New test file: test/rerun-1122.test.ts.

## 0.2.41 (2026-11-22)

This release changes what a report shows for some link targets. It moves no set of passing pairs: the masked value appears only in the text of a link finding and in its `before` and `after` values, so a finding code, a severity, a direction and an exit code are the same as in 0.2.40.

- Credential masking, P3-1: a link target written with `http:`, `https:` or another special scheme and fewer than two slashes or backslashes after the colon, as in `https:/user:secret@host.example/x`, reached a report in 0.2.40. Against a base of the same scheme the URL parser reads such a target as a relative path, so the resolved target was `https://example.com/user:secret@host.example/x`, and the user information sat in its path, where the masking found none. A target of this form that holds an `@` anywhere is now shown as `https://***/`, with no host, in every link finding of the text and JSON reports. A harmless target of this form with an `@` in its query, such as `https:/docs/x?mail=a@b.com`, is shown the same way, because its written form cannot be told from user information that holds a `?`. Found by an outside fuzz run of 0.2.40 on 2026-11-22.
- Credential masking, authority: a target with two or more slashes or backslashes where a backslash, a `?` or a `#` comes before its last `@` and before any `/` is shown as its scheme and `//***`. In 0.2.40 `https://CORP\erik:secret@host.example/x` was read as the host `corp` and shown as `https://corp/erik:secret@host.example/x`, and `https://user:x?secret@host.example/x` showed the secret as a query name. `https://example.com?e=a@b.com` is shown as `https://***/` as well. So is an authority that the URL parser refuses, as with the port in `https://user:pa/ss?secret@host.example/x`.
- Credential masking, other shapes: a `file:` URL with an `@`, a scheme that the parser refuses, as in `user_name:secret@host.example`, a non-special scheme whose text before the `@` holds a colon, as in `gopher:user:secret@host.example`, and any of these after a leading Unicode space or a NUL character are masked too. The README names the two shapes that are still shown: a password that starts with `/`, and a relative path such as `/user:secret@host.example`.
- Documentation: the README gives measured times for the table rule of the Markdown parser. A two-column table of 64 KiB took about 3 s.
- Tests: test/review-1122.test.ts is new. It covers 36 written forms on the Markdown side, the HTML side or both, an http base, the command line on local files, and targets that must be shown as before.

## 0.2.40 (2026-11-15)

This release changes what a report shows for one shape of text. It moves no set of passing pairs. A finding code, a severity, a direction and an exit code are the same as in 0.2.39 for every input.

- Credential masking: a user name and a secret before an at sign with no scheme separator, as in `user:secret@host.example/path`, reached a report in 0.2.39 and earlier. The URL parser reads `user:` as a scheme and the rest as an opaque path, so it finds no user information, and the Markdown parser reads `secret@host.example` as an e-mail address. The secret then showed in the excerpt, in the text of the link finding and in the target of the link. The shape is now shown as `user:***@host.example/path`, and the link read out of it is shown as `***`. The shape counts when a host name follows the at sign and then a slash, a backslash, a query that holds a value or a fragment that holds an equals sign. It is shown as before when nothing of that kind follows, as in `user:secret@host.example` and `Contact:jane@example.com`, and after `mailto:`, `xmpp:`, `sip:`, `sips:`, `acct:` and `im:`, because text alone cannot tell such a text from a label and an address. The README section "Limits of the method" lists both sides.
- Comparison: the masking changes what a report shows and never what is compared. The message for an invalid selector does not quote a selector that holds this shape, as it did not quote one that holds a query value.
- Tests: test/review-1115.test.ts is new. It covers the shape in the excerpt, in the link text and in the link target at seven places of a page, a link target where only a fragment that holds an equals sign follows the host name, ordinary addresses that must stay as they are, and the running time of the scan. Each test that names a secret fails on 0.2.39.

## 0.2.39 (2026-11-15)

This release changes the outcome for three kinds of input. A link target longer than 8192 characters is a run error with exit code 2. An IPv6 address outside 2000::/3 is refused by the address policy, and the forms that carry an IPv4 address are decided by that IPv4 address as before, so `::ffff:8.8.8.8` and `64:ff9b::8.8.8.8` stay public. The command started without its `.js` extension, as in `node dist/src/cli`, now runs, where it ran no code and exited 0 without a word.

- Link targets: a target longer than 8192 characters, as the page or the Markdown wrote it, stops the comparison with a `RunError`. The message names the limit and the length and does not repeat the target. The limit holds for an HTML link, a Markdown link, a reference definition that a link uses, the href of a raw anchor left open across Markdown blocks and a `<base href>`. Up to 0.2.38 the time of a comparison grew with the length of a target times the number of links that handled it, so 8 000 links to one target of 50 000 characters took seconds. That run now ends with the error in a fraction of a second.
- Command line entry point: the check that decides whether the file is the program being run compares the typed path as it is and with `.js` added, and follows each through `realpath`.
- Address policy: only 2000::/3, the global unicast space the IANA has allocated, can be public. Forms such as `0:1::1` and `8000::1`, which the deny list let through, are refused. The README lists the IPv4-embedding forms and says that `assertPublicHost` takes `url.hostname` of a parsed `URL`.
- Text report: a line feed or a carriage return in a link target started a line that looked like a finding. Every string that came from a page or an argument is now shown on one line, with the break written as `\n` or `\r`, and so is every line that stderr carries. Both report formats remove U+200E, U+200F, U+061C, U+2028, U+2029 and the tag characters from report text.
- Credential masking: the user information of a URL is masked in more shapes, among them a user name that starts with a quote, a URL that follows `=`, `,` or `:`, a host name without a scheme followed by a path or by a query or fragment that holds an equals sign, and white space inside the user information. The README section "Limits of the method" is the one place that lists what is masked and what is shown on purpose. The masking changes what a report shows and never what is compared, so it cannot make a pair pass or fail differently. A number difference inside a masked part still gives the number finding, with the values left out.
- Running time: three cases whose time grew faster than their input are repaired: the trailing newlines of a code block, a long class attribute under the Starlight profile and the cell loop of a table. Timed on the functions themselves, each took seconds to tens of seconds on the inputs that triggered it and now takes milliseconds.
- Selector echo: the strategy of the extraction, the message for a selector that the parser refuses and the message of an empty root repeat at most 120 characters of the selector. A selector that holds a URL with user information, a query value or a fragment is not quoted in that message.
- Documents: the README and SECURITY.md state the link target limit, that `aria-hidden="true"` and a `template` element count as hidden, that CSS is not evaluated, that a library caller needs a time limit and a memory limit of its own outside the calling thread, and the parser costs of `micromark-extension-gfm` and `mdast-util-find-and-replace`.
- Tests: new tests cover every change above, and each one that pins a change fails on 0.2.38. One pins the comparison keys to a copy of the 0.2.38 function, and one measures the masking through `run`, both renderers and the command line. `tools/release-check.ts` unpacks at most 64 MiB of a tarball.

## 0.2.38 (2026-11-13)

This release changes the README only. Long sentences and paragraphs in it are split so that each rule reads on its own, and no rule, limit or default is changed. The example report in the README is run again with this version. The comparison, the command line and the library are the same as in 0.2.37.

## 0.2.37 (2026-11-12)

This release changes which page pairs pass in one narrow case, the Markdown front matter of a document with CR-only line breaks under `--front-matter strip`, and a report names version 0.2.37. The other changes are in redaction, charset detection, the address policy and the command line.

- Redaction: a parenthesized user name longer than 4096 characters, as in `https://(<5000 characters>):SECRET@host`, left the secret unmasked, because the closing parenthesis was outside the scan window and the shape was skipped. When the window ends without a closing parenthesis and without a stopping character, the text from the opening parenthesis through the next `@` (or the end of the token) is now masked. A name of exactly 4095 characters, whose closing parenthesis was the last character of the window, also left the secret unmasked, because the colon after it was outside the window. Names of normal length are masked as before.
- Charset detection: the meta declaration of an HTML page is read the way the HTML standard's prescan reads it. A tag ends at a `>` outside quotes, so a `>` inside an attribute value no longer cuts the tag short. A `charset` attribute counts only under that exact name, so `data-charset` is ignored. A `charset=` inside a `content` attribute counts only when the tag has an `http-equiv` attribute equal to `content-type`.
- Address policy: an IPv6 address with eight groups next to `::` (for example `1:2:3:4:5:6:7:8::`) and an address with a group that is not one to four hexadecimal digits (for example `2001:4860::1g`) are no longer parsed as addresses, and the policy refuses them. A group is matched in full, not by its numeric prefix.
- Front matter: with `--front-matter strip`, a document whose lines end in a lone CR kept its front matter, because only LF and CRLF ended the fence lines. A lone CR (one not followed by LF) now ends a fence line as well, a CRLF pair stays one line break, and the stripped line count follows.
- Command line: reading `--format json` from the raw arguments, used for an argument error, now stops at a bare `--`, as the reading of `--url` and `--strict` already does.
- Internal: an unused map in the link comparison was removed. It was filled and never read.

## 0.2.36 (2026-11-10)

This release does not change which page pairs pass, and a report now names version 0.2.36. It changes the error report that the command prints for an argument error under `--format json`, and corrects one README sentence and one test comment.

- Argument errors under `--format json`: the error report always recorded `mode` as `offline`, `summary.strict` as `false` and both source kinds as `file`, also when the command line gave `--url` or `--strict`. The report now takes `mode` from the presence of `--url` and `summary.strict` from the presence of `--strict`, with the source kinds following the mode. A command line that gives neither, or only `--markdown-url`, is still recorded as `offline` and not strict. The shape of the report is unchanged. The README says how the two fields are read.
- README: the sentence on decoding says that the decoder follows the Content-Type of the response. The byte order mark and the meta declaration are read only for a response typed `text/html` or `application/xhtml+xml`, and any other response is decoded by the charset of its header or as UTF-8. The code is unchanged.
- Tests: the plain-loop reference of the link pairing test strips the same characters as the code does (U+0000 to U+0020) instead of everything `String.prototype.trim` strips, and its link shapes now include a no-break space. Three new cases cover an argument error with `--url`, with `--strict` and with neither. Comments and test names no longer cite decision numbers that only the maintainer can see.

## 0.2.35 (2026-11-07)

This release does not change which page pairs pass, and a report now names version 0.2.35. It corrects documentation that promised more than the library exports, adds tests that read the README, removes a dependency entry that nothing imports and moves the npm publishing permission of the release workflow into a job of its own.

- README and SECURITY: the library paragraph and the limits paragraph no longer say that `align` and `compare` throw `AlignmentLimitError`, because the package entry exports neither function. They say what `run` does: it throws a `RunError` whose message names the limit, and the command line exits with code 2. The 26 to 30 second worst case is now described as hand timings, and the text gives the input that produced it (100 HTML blocks of 870 distinct words against 40 000 one-word Markdown blocks). SECURITY.md gives 2026-11-07 as the date the registry attestations were last checked.
- README: the report table lists `generatedAt`, the one top-level field it left out, and the example output was run again with this version.
- Tests: `test/readme-promises.test.ts` compares README.md and SECURITY.md with the code, so a document that drifts from the behaviour fails a test: the example output, the defaults and largest values of `--timeout-ms` and `--max-bytes`, the limits, the Accept-Encoding header, the identity encoding, `x-gzip` and the refused `zstd`, the proxy variables that are not used, the five redirects, the table span rules, the symbol rules, the report fields, the CI matrix named in three places and the library claims. `test/readme-version.test.ts` also checks the version in the example output.
- Tests, names and comments that said more than the assertions check: the front matter test now has the negative control that its comment promised, the invalid selector test checks the capped value and that the text report shows it once, the Starlight test for a panel identifier that no tab points to is its own case, the privacy tests no longer pass on an empty finding list, the planted-import tests build their own copy and run alone, and the whitespace, timing and decoder test names state what they check.
- Dependencies: `domutils` is no longer a direct dependency, because no file of the package imports it. It is installed as before through `css-select` and `htmlparser2`.
- Release workflow: `id-token: write`, the permission that npm trusted publishing uses, now belongs to a separate publish job that has no checkout, no install and no tests. The only code of this repository it runs is `release-check.js`, compiled in the build job and handed over in the artifact. The build job packs the tarball and passes both files on with their SHA-256 hashes, the publish job checks both hashes before it publishes, and a third job creates the GitHub release with the registry copy. The release still waits for the CI matrix.
- Comments and code messages: the comments on the size of the longest common subsequence (LCS) table, on the direction of two references in `src/html.ts`, on `math` among the self-closing foreign elements and on the removal of control characters now say what the code does. Comments and tests no longer refer to files or roles that only the maintainer can see. The message for a verified tarball always says byte-identical, because the other wording could not be reached.

## 0.2.34 (2026-11-05)

This release changes which page pairs pass, in both directions. Raw HTML in Markdown is read closer to the way the HTML side is read, and a changed symbol or combining mark is no longer treated as punctuation. The changes come from an outside read of this repository, repeated against the current code before each fix.

Raw HTML in Markdown:

- Open raw elements stay on one full stack. A `nav`, `form`, `role=navigation`, hidden or `aria-hidden` wrapper hides the Markdown blocks inside it, and the end tag of an ancestor closes a hidden descendant left open. A left-out wrapper that is never closed hides every block after it, the way it does in HTML, and a document left with no content ends with exit code 2.
- A visible `<a href>` around Markdown blocks gives them its link, the way a block anchor reads on the HTML side. Over an HTML paragraph that has no link, such a raw anchor reports `LINK_ADDED`.
- An excluded raw block such as `<nav>Copy</nav>` no longer raises `MARKDOWN_RAW_HTML_SKIPPED`. The warning stays for text that really goes unread.
- A quoted `>` in an inline tag attribute no longer breaks the tag, so a link keeps its target and a hidden span stays hidden.
- Raw HTML in a list item keeps the item's number and nesting level when it is what the HTML side reads as the item: inline content, a paragraph with text, a heading, a code block or a table without a caption. A raw `div`, `blockquote`, `section` or `details` as the whole item stays a plain block, as on the HTML side. A raw paragraph with no text or a raw table with a caption can still report `STRUCTURE_CHANGED`, which is a warning.
- A Markdown document with more than 1,024 raw elements open at once now stops with exit code 2, the limit that the HTML side already had. Void elements such as `<br>` and elements that close implicitly such as `<p>` and `<li>` do not fill it.

Lists, selectors and locations:

- A list item that starts with a heading, code or a table now compares its number, kind and nesting.
- `--html-profile starlight --selector starlight-tabs` reads the tabs the same way as the page walk.
- A task checkbox with an excluded role of its own is ignored.
- A line that ends in a lone CR counts as one line in reported locations.

Comparison:

- A changed combining mark or symbol is `TEXT_CHANGED`, such as `✅` against `❌` or `≤` against `≥`, also when a reader sees the same meaning, such as a dropped trademark sign. A difference of punctuation or case stays `TEXT_MINOR_CHANGED`, and so does a variation selector.
- Number tokens read every decimal digit in Unicode, so a reversed sign on Arabic-Indic or full-width digits is `NUMBER_CHANGED`.
- Repeated text blocks use the link target to break a tie in pairing, so a removed block is reported as removed. Pairing by text alone stays when the targets do not differ.
- Links with the same name pair in order when one occurrence gains or loses its link. Two swapped targets and an added link report as two target changes and one addition.
- Only U+0000 to U+0020 are trimmed from a link target. A no-break or ideographic space in a target is a difference.

Fetching and the command line:

- The HTML decoder follows the order of the HTML standard: byte order mark, Content-Type header, meta declaration in the first 1,024 bytes, then UTF-8. Markdown decoding is unchanged.
- The check for HTML served as Markdown skips leading comments, processing instructions and declarations. Real Markdown that starts with a comment is unaffected.
- A bracketed IPv6 literal goes to no DNS lookup, and the address policy runs on it before the connection.
- A closed stdout pipe ends with exit code 2 instead of an uncaught exception.

Tests and documentation:

- The test for the import graph now follows runtime dependencies and has a negative control with a planted `node:fs` import.
- New tests cover image parity for inline and reference images. Mutating the image reading now fails them.
- The README says that a moved block with changed words or numbers receives no order finding, because the two blocks cannot be matched as the same block.

## 0.2.33 (2026-11-05)

This release does not change which page pairs pass. It fixes a timeout that left a socket open after a redirect, builds the User-Agent from the tool version, makes the release check refuse a package that holds a sync conflict copy, and corrects what the documentation says about the time a comparison can take.

- Timeout after a redirect: the close event of one redirect hop no longer clears the deadline's active request when the next hop is already running. Before, a server that redirected and then stalled made the fetch fail with a timeout after the deadline but left the second request and its socket open. The regression test in `test/fetch.test.ts` fails on 0.2.32.
- User-Agent: the request header reads `markdown-parity-check/<version> (+local content comparison)` with the running version. It was a fixed `0.1`.
- Release check: `tools/release-check.ts` fails, before any registry request, when the packed tarball holds a file whose name has the form of a sync conflict copy, such as `cli (# Edit conflict ... #).js`.
- SECURITY.md and README: the time of the block pairing grows with the distinct words of each HTML block as well as with the number of block pairs, and `maxSimilarityWork` is unbounded by default. Both documents give one measured case and say that a library caller that compares untrusted documents should set the limit.

## 0.2.32 (2026-11-04)

The tool compares exactly as it did before, and a report now names version 0.2.32. This release adds Node.js 26 to the CI matrix.

- CI: `.github/workflows/ci.yml` runs Node.js 22, 24 and 26 on Windows and Ubuntu.
- Release notes: the provenance sentence that `.github/workflows/release.yml` writes names the same three versions.
- README: the line about the test matrix names Node.js 26.

## 0.2.31 (2026-11-04)

This release does not change which page pairs pass. It makes the check for a parenthesized user-information shape take near linear time on a Markdown file with many bare autolinks, and it corrects the wording of one warning, one note and one source comment.

- Fixed, time: `insideParenUserinfo` ran its regular expression on the whole text, and a search that finds nothing goes on to the end of the text, so every bare autolink of a Markdown file rescanned the rest of the file and the time grew with the square of the size. It now searches a prefix of the text that ends a fixed span after the 4 096-character window, with the same indices, so the answers are the same. Measured on a file of bare autolinks with one `insideHiddenUrlPart` call per link, which calls `insideParenUserinfo` each time, medians of three runs for 8, 16, 32, 64, 128 and 256 KB: 11, 34, 113, 400, 1 509 and 5 910 ms in 0.2.30, and 11, 33, 79, 169, 356 and 744 ms now. The growth per doubling of the size was 3.1 to 3.9 and is now 2.1 from 64 KB on.
- Changed, report text only: the warning `EXTRACTION_LOW_CONFIDENCE` said that the body was used "because no <main>, <article> or [role=main] element exists", and the extraction note said the same, also when such an element exists but is hidden or sits in left-out content. Both now say that no eligible visible main-content element was found. The code, the severity and the fallback to `<body>` are unchanged. A program that compares the old message text must be updated.
- Comment: the comment in `src/normalize.ts` said that `JSON.stringify` escapes every control character. It escapes only the C0 controls and lone surrogates, and leaves U+007F, the C1 controls and the bidi controls literal. The comment now says so and names `redactText`, which strips those characters from every string before the JSON is written. No code changed.
- Measured on the 86 pages of turva.dev's sitemap as stored HTML and Markdown pairs, on the 9 fixture pairs and on 167 synthetic Markdown files with many bare autolinks and `scheme://(name):secret@host` shapes: 0.2.30 and 0.2.31 gave the same exit code and the same findings, in both the JSON and the text report, on every pair, apart from the tool version, the timestamp and the two sentences above.
- Tests: `test/linear.test.ts` gains five cases. One compares the cost of a call on a 64 KB and a 4 MB text, one times a file of 16 000 bare autolinks, and three compare `insideParenUserinfo` with a copy of the 0.2.30 function on hand-picked edges at the window cuts and on 1 500 generated texts. The two timing cases fail on 0.2.30. `test/compare.test.ts` gains one case for the new wording of the warning and the note.

## 0.2.30 (2026-11-02)

This release changes which page pairs pass, in both directions. A link whose children hold a block element, such as a linked card (`<a href="..."><h2>Title</h2><p>Body</p></a>`), was read as one run of inline text, so the card's heading stopped being a heading. It is now read as the blocks it contains, and each block carries the link with that block's own text as the link text.

- Fixed, a pair that failed now passes: a card whose HTML heading and paragraph sit inside a link, against Markdown that writes `## [Title](url)` and `[Body](url)`. Same content, same heading level and same target, yet the run ended with four errors. Found on real sites in 60 reviewed reports over 7 pages.
- Fixed, a pair that passed now fails: a card whose HTML heading sits inside a link, against Markdown that writes the title as a plain linked paragraph. The HTML heading was lost, and the run ended with exit code 0 and no findings, also under `--strict`. It now reports the missing heading and the added paragraph.
- A change inside a card is reported as that change: a changed body text, a changed link target and a changed heading level each give their own finding, where the 0.2.29 report for any card was four errors whatever had changed.
- Unchanged: a link with inline content only, a link without `href`, and a link whose block children are all hidden are read as before. A table cell still reads a card link as the cell's text. A list item whose link holds one plain paragraph stays a list item. Any other block link inside a list item is a block child of the item, like a `div` there: its heading and paragraphs are separate blocks, and the item itself is not a list item block.
- Measured on the 86 pages of turva.dev's sitemap, each fetched in URL mode as HTML and as its Markdown twin: 0.2.29 and 0.2.30 gave the same exit code and the same findings on every page. In both versions 84 pages pass, one fails and one could not be fetched.
- Docs: the README says that the command-line tool connects directly to the validated address and does not use `HTTP_PROXY` or `HTTPS_PROXY`, so behind a mandatory proxy the file mode is the way. That is by design: the address is pinned after validation. The README also describes how a linked card is compared.
- Tests: `test/review-0230.test.ts` has 17 cases, 10 of which fail on 0.2.29.

## 0.2.29 (2026-10-23)

A run that finishes within its deadline compares as before, and its report differs only in the redacted text noted below. This release bounds the time of parsing and comparison in the command line and closes several smaller gaps found in an outside review.

- Fixed: `maskHref` no longer takes quadratic time on a URL with many query keys. 20,000 keys now mask in under 50 ms where they took more than 25 seconds. The output is byte-identical.
- Fixed: when a fetch is refused for exceeding `--max-bytes`, or reaches the whole-fetch deadline, the decompression stream and the response are now destroyed with the request, so a gzip, deflate or brotli bomb is no longer decoded to its full size in the background. Before the fix a 64 MiB gzip or deflate bomb and a 256 MiB brotli bomb each decoded in full. After it decoding stops when the fetch is refused, near the `--max-bytes` cap or at the deadline.
- Changed: `--timeout-ms` now also bounds parsing and comparison, in URL mode and in file mode. The step runs in a worker thread that is stopped at the deadline, and the run ends with exit code 2 and an error message. The deadline starts once the worker has loaded, so its start-up does not count. A 64 KiB Markdown file of unmatched emphasis delimiters took more than 10 seconds to parse and now stops at the deadline. The worker adds about 0.2 seconds to a run. The library entry point is unchanged and has no deadline.
- Changed: `redactText`, which the library entry point also exports, now also removes the C1 control characters U+0080 to U+009F and the Unicode bidi controls U+202A to U+202E and U+2066 to U+2069 from report text, as the hosted validator already did. Library users see changed text in reports. The comparison itself is unchanged.
- Fixed: the address policy now checks the IPv4 address inside the IPv4-translated range `::ffff:0:a.b.c.d`, for example `::ffff:0:7f00:1` and `::ffff:0:a00:1`, as it does for the mapped form `::ffff:a.b.c.d`. These were treated as public before.
- Fixed: the release check in `tools/release-check.ts` reports a malformed registry reply, such as a null body or a field of the wrong type, as a clear error instead of a TypeError.
- Fixed: the release workflow now stops before publishing when the default branch has moved past the tested commit, so the provenance attestation names the commit the workflow built, and two release runs no longer overlap. A workflow_run always runs the default branch's copy of the workflow, so this protects the push after the one that carries it.
- Docs: source comments name `src/worker.ts` in turva-worker instead of the retired `worker.js`. README, SECURITY.md and the `--help` text describe the wider deadline.
- Tests: a new test checks every version the README names in its release check and its install line against `package.json`.

## 0.2.28 (2026-10-21)

The tool compares and reports exactly what it did before. This release rewrites the README.

- The library section has a TypeScript example and a table of the JSON report fields.
- New sections cover the release process and local development, and the sample output comes from this release.
- The Starlight profile link points to docs/starlight.md on GitHub, because docs/ is not in the npm package.

## 0.2.27 (2026-10-17)

The tool compares and reports exactly what it did before. This release updates one pinned workflow action.

- actions/setup-node 7.0.0 to 7.1.0 in the CI and release workflows, pinned by commit SHA.

## 0.2.26 (2026-10-09)

The tool compares and reports exactly what it did before. This release updates two locked dependencies.

- mdast-util-from-markdown 2.0.3 to 2.1.0, a runtime dependency, lockfile only.
- @types/node 22.20.4 to 22.20.5, a development dependency, lockfile only.

## 0.2.25 (2026-10-03)

The tool compares and reports exactly what it did before. This release changes one test only.

- A test of left-out subtrees built its HTML with a string replace that CodeQL reported as incomplete escaping. It now joins the opening and closing tags directly and covers the same four wrappers.

## 0.2.24 (2026-10-03)

The tool compares and reports exactly what it did before. This release changes documentation only.

- SECURITY.md names an encrypted route for reports: erik@turva.dev with the OpenPGP key at https://turva.dev/pgp-key.asc.

## 0.2.23 (2026-10-02)

No change to what the tool compares or reports. Documentation and release notes only.

- The README and SECURITY.md have a new section, Verify a release. It shows how to install a version in an empty directory, run `npm audit signatures`, compare the repository, the workflow and the commit in the provenance attestation with the release tag, and it says that provenance records where a release was built and does not show that the code is safe.
- SECURITY.md now states that every version from 0.1.2 on is published from GitHub Actions with npm trusted publishing and carries a provenance attestation. It said before that later versions might be.
- This changelog is new. The GitHub release notes of each version are now its section here, followed by the build and provenance text. Before, every release carried the same fixed text.

## 0.2.22 (2026-10-02)

Changes from an outside review of this package on 2026-10-02. Several of them change which pages pass or stop, so a page that passed on 0.2.21 can now report a difference, and the other way round.

- A rejected `--format` or `--front-matter` value is shown with its credentials masked. A URL with a user name or password passed there was echoed in full before.
- An automatic content root, which is `main`, `article` or an element with `role="main"`, is no longer chosen when it is a left-out part of the page or sits inside one, such as `nav`, a dialog, a banner or a navigation role. The body is used instead and the usual low-confidence warning follows. A `main` inside an ordinary full-page `form` is still kept, because ASP.NET WebForms pages wrap the whole page in one.
- A task checkbox counts as part of a list item only when no left-out part of the page lies between the checkbox and the item.
- A visible `br` inside a code block counts as a line break, in the generic reader and in the Starlight reader.
- A code block is reported as changed in whitespace only when collapsing whitespace makes both sides equal. Whitespace here means ASCII whitespace and the Unicode space separators, so a no-break space against a plain space is a whitespace change. A changed soft hyphen, zero width space or composed letter against its decomposed form is `TEXT_CHANGED`, an error, and is no longer reported as `CODE_WHITESPACE_CHANGED`.
- Inline raw HTML tags that the HTML side leaves out, such as `button`, `script`, `nav`, `form`, `svg`, `template` and a left-out role, are skipped through their closing tag in Markdown. An unclosed one is reported as `MARKDOWN_INLINE_HTML_UNSUPPORTED` and compared as visible. A self-closing `svg` or `math` counts as a closed empty element and is skipped with no warning. Any other left-out tag written as self-closing is not closed in HTML, so it takes the normal path and warns when no closing tag follows.
- A hidden or `aria-hidden` raw HTML wrapper that is opened in one Markdown block now hides the blocks after it until it is closed. The raw HTML fallback warning ignores hidden text.
- Links whose label is only punctuation are now paired by their unchanged target.
- A table of about 130 000 rows no longer ends in an unwrapped `RangeError`.
- A block that moved and was also edited is reported as `ORDER_CHANGED`. The flag goes to the edited block and never to a block that matches exactly.
- A rejected option value that holds an at sign and parses with no host is shown with everything before its last at sign replaced by three asterisks. Values that parse with a host keep the masked URL form.
- SECURITY.md now says that the bounded work is block pairs, that the pairing of links inside one block has no separate limit by default, and that an initial response comes within one business day. The code's limits did not change.
