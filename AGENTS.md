<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

## Commit messages

Follow [Conventional Commits](https://www.conventionalcommits.org/) for every commit:

- Use `<type>(<optional scope>): <short imperative summary>`, for example `fix(auth): reset only invalid form fields`.
- Use a standard type: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, or `revert`.
- Keep the summary concise (72 characters or fewer), imperative, and without a trailing period.
- Add a body when the reason or impact needs more explanation, and use a `BREAKING CHANGE:` footer for breaking changes.
- Keep each commit focused on one logical change.

## Branch names

Create a new branch from the intended base before starting each new change. Keep follow-up fixes for the same pull request on its branch. Do not make changes or commit directly on `main`.

Use conventional branch names that reflect the branch's primary purpose:

- Use `<type>/<short-kebab-case-description>`, for example `fix/login-register-error-messages` or `feat/supplier-onboarding`.
- Use the same standard types as commit messages: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, or `revert`.
- Use lowercase letters, numbers, and hyphens; do not use spaces or underscores.
- Keep the description concise and choose the type that best matches the branch's main change.

## Pull request review requirements

- Use `.github/pull_request_template.md`. Describe what changed, what reviewers should expect to see, and which screens or workflows are affected.
- Attach screenshots to the PR description for every user-visible change. Show the affected states, including before and after when that helps illustrate the change. For a PR without a visual change, state why screenshots do not apply and include relevant verification evidence.
- Provide step-by-step manual test instructions with the starting page, required role, setup or test data, and expected results. For changes without a UI, provide the commands or checks reviewers can run and their expected results.
- Report the checks you ran and their results. Identify any checks you could not run. Call out any migration, environment variable, or deployment step reviewers need to know about.
