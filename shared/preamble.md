Parse this invocation's arguments (or the user's latest message) into a URL and an optional environment type before doing anything else:

1. Extract the URL from this invocation's arguments or the user's latest message (the token that starts with `http://` or `https://`). If no URL is present there, ask the user to provide one before proceeding rather than reusing a URL from earlier in the conversation. Do not begin testing without a valid URL.
2. Extract the environment type if present — one of `local`, `development`, `staging`, or `production`. If not provided, infer it from the URL when possible (e.g., `.test`/`.local` domains and `localhost` suggest local; `staging.*` subdomains suggest staging, and so does a host's temporary address, like Pressable's `*.mystagingwebsite.com` or WordPress.com's `*.wpcomstaging.com`, since a site there usually hasn't launched yet). Default to `production` if unclear.

kosh's own files are in the folder two levels above this skill's folder: the one that holds `skills/`. Below, `<kosh>` stands for that folder's absolute path. Run every command from the folder you started in, since that's where `kosh-reports/` goes.
