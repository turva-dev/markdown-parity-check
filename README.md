# markdown-parity-check

Compares the main content of a page's HTML and Markdown versions. The report lists text, numbers, links and blocks that differ, each with its source location.

## Check your own site

You need Node.js 22 or newer. The tool requests the page twice, once as HTML and once as Markdown:

```sh
npx --yes markdown-parity-check --url https://example.com/page
```

If the Markdown has its own address, add `--markdown-url`:

```sh
npx --yes markdown-parity-check --url https://example.com/page --markdown-url https://example.com/page.md
```

To compare two local files:

```sh
npx --yes markdown-parity-check --html-file page.html --markdown-file page.md --base-url https://example.com/page
```

To fail a CI step on warnings too, and to keep the report:

```sh
npx --yes markdown-parity-check --url https://example.com/page --format json --output report.json --strict
```

| Exit code | Meaning |
| --- | --- |
| `0` | Nothing was rejected. |
| `1` | The two versions or their delivery differ. |
| `2` | The comparison could not be completed. |

`--help` lists every option. If the tool picks the wrong part of the page, choose it with `--selector`. If the Markdown starts with front matter, remove it with `--front-matter strip`.

## Limits

- JavaScript is not executed, and CSS is not read.
- Navigation, forms, scripts and hidden elements are left out.
- Images are compared by their alt text.
- A pass means that the checks found nothing to reject. It does not prove that the two versions mean the same thing.
- A report can contain page content, so read it before you share it.

## Use from Node

```sh
npm install markdown-parity-check
```

```ts
import { run, renderJson } from 'markdown-parity-check';
```

`run` compares two documents that you have already fetched. The [reference](https://github.com/turva-dev/markdown-parity-check/blob/main/docs/reference.md#use-from-node-and-typescript) has a full example. Set your own time and memory limits before you compare documents from people you do not trust.

## Command line and hosted page

The [hosted check](https://turva.dev/markdown-parity-check) runs the same comparison on turva.dev's own pages only, with lower limits.

## More

- [Reference](https://github.com/turva-dev/markdown-parity-check/blob/main/docs/reference.md): every option, rule and limit, the report format and how to verify a release.
- [Masking](https://github.com/turva-dev/markdown-parity-check/blob/main/docs/masking.md) and the [Starlight profile](https://github.com/turva-dev/markdown-parity-check/blob/main/docs/starlight.md).
- [Security policy](https://github.com/turva-dev/markdown-parity-check/blob/main/SECURITY.md).

[MIT](LICENSE). Built by [Erik Rekola](https://github.com/erekola) at [turva.dev](https://turva.dev).
