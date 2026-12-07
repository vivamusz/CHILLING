# CHILLING development rules

- Keep this repository limited to independently written PWA code, synthetic fixtures, and tests. Do not add original installers, extracted assemblies, decompiled material, private logs, photos, device identifiers, access codes, or customer data.
- The application is experimental. Never describe simulator output as a physical measurement or use it to make operational decisions.
- Preserve the existing Web Serial connection and the explicit start/stop exchange controls. Add unverified device commands only after documenting their source, expected reply, failure behavior, and bench validation.
- Keep project input and TX/RX logs local to the browser. Export only after a user action. Do not add automatic upload or analytics.
- Run `node --test test/*.test.mjs` and `node --check app.js` after changes. Check `git diff --check` and review staged files before a commit.
- Update the service worker cache name and shell list whenever cached files change.
- Do not create a README or add third-party branding to the public application.
