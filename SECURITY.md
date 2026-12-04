# Security policy

## Supported versions

Security fixes target the latest published release. Update to that release when a fix is available.

## Reporting a vulnerability

Report suspected vulnerabilities privately to info@turva.dev. Include the affected version, reproduction steps and the expected impact. Remove credentials and private content from examples. Send encrypted reports to erik@turva.dev. The OpenPGP key is at https://turva.dev/pgp-key.asc.

Please do not open a public issue for security reports. You can expect an initial response within one business day. Confirmed issues will be prioritized and you will be kept informed of progress.

## Network and file access

URL mode requests HTML and Markdown over HTTP or HTTPS. Non-public network targets are blocked, including targets reached through DNS and redirects. Each fetch has a deadline and a limit on decoded response bytes. The defaults are 15 seconds and 5 MiB. In the command line the same deadline also covers parsing and comparison, which run in a worker thread that is stopped when the deadline passes, and the tool then exits with code 2. The library entry point has no such deadline, so a program that compares untrusted documents with it needs a time limit and a memory limit of its own, enforced outside the calling thread, for example in a worker thread, in a separate process or in an isolate with a CPU limit. `run` is synchronous, so a timer in the same thread cannot interrupt it. JavaScript from fetched pages is not executed.

The number of block pairs is bounded by the product of the two block counts, at most 4 000 000. The time spent on each pair is not: the similarity search walks the distinct words of the HTML block once per pair, so the work grows with block pairs times distinct words per HTML block. One case, 100 HTML blocks of 870 distinct words each against 40 000 Markdown blocks of one word each, which is 4 000 000 pairs, took tens of seconds with default limits on development machines, in hand timings that the test suite does not repeat. The command line stops such a run at its deadline. The number of similar block pairs kept for matching is bounded as well. Above either limit the tool stops with exit code 2 and an error message instead of reporting a pass for a comparison it did not complete. With the default limits the pairing of links inside one block has no budget of its own, and a block with thousands of links that cannot be resolved against a base URL can take time that grows with the square of the link count. The `maxSimilarityWork` limit is unbounded by default and covers both cases, so a library caller that compares untrusted documents should set it. In the case above, a limit of 2 000 000 made the pairing step stop, and the whole call, parsing included, took about a second. `run` throws a `RunError` there, with a message that names the limit, and the command line reports it with exit code 2. A link target longer than 8192 characters stops the run in the same way, because the time of the comparison grew with the length of a target times the number of links that handle it.

Offline mode reads the two files supplied by the caller. The output option writes a report to the selected path. Reports mask URL query values and fragments and remove the user name and password of an address with a scheme. The masking has limits: some shapes are shown on purpose because nothing tells them from ordinary text. The README section "Limits of the method" lists what is masked and what is not. Excerpts may contain private page content. Review reports before sharing them.

## Dependencies and releases

The tool uses runtime dependencies to parse and compare content. Dependency versions and integrity hashes are recorded in package-lock.json. GitHub Actions installs locked dependencies with install scripts disabled and runs type checks and tests on Windows and Ubuntu.

The package is published on npm as `markdown-parity-check`. Each version has a matching GitHub release. The attached tarball is the registry copy after its integrity hash and content were checked against the freshly packed file. The first npm release was published from a maintainer machine and has no provenance attestation. Its npm metadata names commit 7e8fad9 as its source, while the tag of that release points at 3f3a599, the release commit that follows it and adds the license, this policy, the release workflow and the package manifest without changing src/ or test/. The tag stays where it is. Every version from 0.1.2 on is published from GitHub Actions with npm trusted publishing and carries a provenance attestation. On 2026-12-04 the registry entry of every version from 0.1.2 to 0.2.47 held the attestation. `npm audit` reported no known vulnerability in the installed dependencies, development dependencies included, on the same day.

## Verify a release

To check a release, install it in an empty directory with `npm install markdown-parity-check@<version> --ignore-scripts` and run `npm audit signatures`. The provenance attestation must name the repository, the workflow file `.github/workflows/release.yml` and a commit that the release tag `v<version>` also points at. `gh api repos/turva-dev/markdown-parity-check/commits/v<version> --jq .sha` prints the tag's commit. The repository is `github.com/erekola/markdown-parity-check` for versions up to and including 0.2.43, which were built before the move to the turva-dev organization on 2026-11-25, and `github.com/turva-dev/markdown-parity-check` for every later release. The npm version page shows the attestation's commit under Provenance. Provenance names the repository, the workflow and the commit that produced a release. It does not prove that the code is safe.
