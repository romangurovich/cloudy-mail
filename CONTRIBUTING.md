# Contributing

Bug reports, fixes, documentation and ideas are all welcome. By taking part you agree to the
[code of conduct](CODE_OF_CONDUCT.md).

**Found a security problem?** [Report it privately](SECURITY.md), not in an issue or pull request.

## Report a bug or suggest a feature

[Open an issue](https://github.com/romangurovich/cloudy-mail/issues/new/choose). Issues are public, so leave
out your own address, hostname, Cloudflare IDs and mail. If a particular message causes the bug, make a
small one that does the same with `example.com` addresses.

For anything bigger than a small fix, open an issue before you write the code, so we can agree on the
approach first.

## Run it locally

You need Node.js 26 (the current LTS) or newer. You don't need a Cloudflare account, and nothing you send is delivered.

```bash
git clone https://github.com/<you>/cloudy-mail   # your fork
cd cloudy-mail
npm install
npm run db:migrate:local
npm run dev
```

Then open `http://localhost:8787`. [Local development](https://cloudy-mail.dev/docs/development/) shows how to
receive a test message, and the [README](README.md#how-it-works) says what each file does.

## Make a change

- The client in `public/` is plain JavaScript with no build step.
- Treat everything in an incoming message as hostile: its HTML, headers, addresses and file names.
- To change the database, add a new numbered file in `migrations/`. Don't edit an existing one, because
  installs have already applied it. Migrations run before the new code is deployed, so the old code has
  to keep working with them.
- If you change how something works, update the README and the matching page in `site/docs/`.

## Open a pull request

The tests only cover the MCP server and the Access check, so try your change in the running app and say what
you tested. Then run the same checks as the pull request:

```bash
npm run check
npm test
npm run wrangler -- deploy --dry-run   # bundles the Worker, uploads nothing
npm run site:build                     # if you changed site/ or src/markdown.js
```

Keep each pull request to one change, and add a screenshot if it changes how something looks.

Contributions are released under the [MIT license](LICENSE).
