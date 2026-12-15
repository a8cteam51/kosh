A check's output, or a step that fails or looks odd, starts an investigation; it isn't the finding. Read the markup behind it first and work out where the fix goes, since that decides who makes it.

When the page can't answer, query the site's own REST API from the page in `browser_evaluate`, as `() => fetch('/wp-json/…').then((r) => r.json())`: the browser is held to the site, unlike shell commands. Never run curl, wget or a web fetch against the site or any other host.

The site under test is the only source of truth: never judge it against another site, even a live production copy. What you can't settle goes in `openQuestions`, not `issues`.
