## What changed

<!-- One or two sentences. If this changes behaviour, say what a user will notice. -->

## Related issue

Closes #

## How it was verified

<!-- Ran `npm run verify`? Reproduced the old bug and confirmed it is gone?
     UI changes: paste a screenshot or describe the click path you walked. -->

## Checklist

- [ ] `npm run verify` passes (typecheck + tests + build)
- [ ] New strings added to **both** locales in `src/lib/i18n.ts`
- [ ] No new runtime dependency (or it was agreed in an issue)
- [ ] No new network access, no telemetry, no host permission added
- [ ] Data-layer changes go through `src/background.ts`, not direct IndexedDB calls from a content script
- [ ] `CHANGELOG.md` touched only if this is a release commit
