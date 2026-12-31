# Contributing to Remote AI

Start with the [development guide](docs/development.md) and the instructions in the repository you are changing.
For a large feature or architectural change, discuss the scope and security impact in an issue first.

## Making changes

- Keep changes focused. Use Conventional Commits, for example `docs: clarify Linux setup`.
- Keep presentation in components, business state in hooks and desktop IPC in the API layer.
  Rust commands validate input and delegate storage, network and process work to services.
- Put shared client behavior in `shared` and translated text in `packages/i18n`.
  Verify and push each submodule change before updating its parent reference.
- Update the relevant guide when setup, data handling or a public interface changes.
  Keep test reports, screenshots for review and one-off plans out of the published guides.

## Verification

Run `npm run check:quick` before committing and `npm run check` before opening a pull request.
Run the affected submodule's own checks separately. For UI changes, check each affected client and
include redacted screenshots in the review. Follow the [browser test setup](docs/browser-tests.md).

Test login, account switching and proxy changes with disposable data and a temporary `CODEX_HOME`.
Keep credentials, authentication files, private logs and personal information out of commits and issue reports.
Contact the maintainers privately about security vulnerabilities.

In the pull request, explain the change, what you tested and any impact on permissions, stored data or compatibility.
