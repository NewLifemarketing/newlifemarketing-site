# There is no build step, on purpose

Until 2026-12-22 these pages loaded minified copies — `portal.min.js` and the
rest — and the readable files sat beside them. Nothing in this repository
produced the minified copies. They were written once, by hand, in the site
audit of 2026-11-17, and never regenerated.

That is a trap rather than an optimisation. Editing `portal.js` changed
nothing a visitor could see, because the page was loading `portal.min.js`, and
the only sign was that the fix "did not work".

So the minified copies are gone and the pages load the real files. The portal
is behind a login, it has single-figure users, and the files gzip to a few tens
of kilobytes. Whatever that costs is smaller than one afternoon spent on a fix
that was never being served.

Cache-busting still works the same way: every `<script>` and `<link>` carries
`?v=<stamp>`. **Bump the stamp in all four pages whenever you change a file
here**, or browsers will keep the copy they already have.

    portal/index.html
    portal/dashboard/index.html
    portal/admin/index.html
    portal/reset/index.html

If minifying ever matters, add a script that generates the minified files from
the real ones and commit it with them. Do not hand-minify again.
