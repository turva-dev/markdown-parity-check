# Comparing Starlight content

The Starlight profile compares the content of every associated tab panel, including panels hidden on initial page load. It also preserves Expressive Code line boundaries and reads Starlight aside titles. Generic HTML extraction remains the default.

Choose `--html-profile starlight` in the CLI or pass `htmlProfile: 'starlight'` to the library. The HTML extraction strategy and notes record the selected profile in the report.

Use the article body as the HTML content region. A complete document export can include page descriptions that appear only in HTML metadata, so check that metadata separately before comparing article bodies. A shortened Markdown export is a different input and may intentionally omit notes or expandable sections.

Inactive panel content is included only when the tab and panel identifiers form a complete, unambiguous association. Hidden descendants remain hidden. Missing associations stop the comparison with an input error. So does visible content between the tab controls and the panels, such as text, an iframe kept as a link or an image with alt text. Terminal frame labels are omitted, while code filenames remain part of the comparison.

The profile reads two structures the way starlight-llms-txt exports them. An iframe with both a source and a title becomes a link whose text is the title, and any other iframe is left out. On a code block with a non-empty `data-language` attribute other than `diff`, lines marked as inserted or deleted get a leading + or -, which the page itself shows only through styling, unless the line is empty or its first span that is not an indent span does not start with text. Such a line gets no marker. A hidden span, or one inside an element the code text leaves out, does not count as that first span. A line-number gutter is left out of the code text. The profile does not model an export that keeps gutter numbers.

This profile does not execute JavaScript or test browser interactions. It supports the component structures covered by the tests. A passing result means the extracted blocks contain no rejecting differences.
