# Security

This tool exists to keep personal data on the user's machine, so a privacy failure is a security failure. Please
report, in private:

- original text that can still be extracted from an exported PDF or DOCX after it was marked for replacement;
- any network request that carries document content, detected text or a key file;
- a weakness in the encrypted key file (`src/services/vault.ts`);
- data that survives an incognito session.

## How to report

Use **Security → Report a vulnerability** on this repository (GitHub's private reporting). Do not open a public
issue for a suspected leak.

Do not send real documents. A synthetic file that shows the problem is enough: `pnpm run corpus` generates them, and
the report can say which generated document and which mention is affected.

## Not a vulnerability

Missed detections are a quality problem, not a security bug: no detector finds everything, which is why the app has
a review step and the README tells users to review before sharing. Please report them as ordinary issues, again
with synthetic text.
