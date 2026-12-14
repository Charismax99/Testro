# Contributing

Small, focused pull requests are welcome.

Before opening one:

1. Run `npm test`.
2. Run `npm run check:example`.
3. Add a test for any new check, with a page that should fail and, where it
   makes sense, a page that should pass.

Please keep the tool dependency-free. It reads a folder of built files and
reports problems; it does not fetch live websites.
