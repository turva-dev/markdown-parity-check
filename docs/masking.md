# Masking in reports

A report quotes text and addresses from the pages it compares. Masking hides the parts of an address that most often hold a secret, so that a report in a build log does not repeat them. It is a display safeguard for the ordinary ways to write an address. It is not a filter for untrusted pages: an address that somebody builds on purpose to get past it can be shown.

Masking changes what a report shows and never what is compared. When a number differs inside a masked part, the report still has the finding for the number and leaves the values out. A report can also quote private text that is not in an address, so read it before you share it.

## What is masked

| Written on the page | Shown in the report |
| - | - |
| `https://user:password@host.example/path` | `https://host.example/path` |
| `postgres://user:password@db.example/x` | `postgres://db.example/x` |
| `//user:password@host.example/x` | `//host.example/x` |
| `https://host.example/cb?code=SECRET&state=x#token` | `https://host.example/cb?code=***&state=***` |
| `/cb?code=SECRET#top` | `/cb?code=***` |
| `page.html?code=SECRET` | `page.html?code=***` |
| `www.host.example/cb?code=SECRET#top` | `www.host.example/cb?code=***` |
| `example.com/cb?code=SECRET` | `example.com/cb?code=***` |
| `example.com/cb#access_token=SECRET` | `example.com/cb` |
| `user:password@host.example/path` | `user:***@host.example/path` |

When a URL parser and a person could read the user information of an address at different places, more of it is hidden:

| Written on the page | Shown in the report |
| - | - |
| `https://CORP\erik:password@host.example/x` | `https://***/` |
| `https:user:password@host.example/x` | `https://***/` |

The target of a link is always shown without its fragment. The same rules hold for an address that a redirect leads to. For an address typed on the command line they are stricter when it has no `//`: everything before an `@` is masked, and a fragment is left out.

## What is shown

| Written on the page | Why it is shown |
| - | - |
| `https://host.example/reset/SECRET` | The path of an address is never masked. |
| `https://host.example/a/user:password@other.example` | It is a part of the path. |
| `example.com/docs/guide#step-3` | On a host name without a scheme, a fragment is masked only when it holds an equals sign. |
| `example.com/cb?flag` | On a host name without a scheme, a query is masked in text only when it holds a value. |
| `user:password@host.example` | Without a scheme or a path it cannot be told from a label and an e-mail address. |
| `mailto:jane@example.com` | An e-mail address is content. |
| `token=SECRET` | It is not an address. |

Masking reads the shape of a text and not its meaning. Prose that looks like user information is masked too, so `Meet 10:30@venue ok` is shown as `Meet *** ok`.

The library entry exports the function for text as `redactText` and the one for a single address as `maskUrl`.
