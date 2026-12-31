# Preferences

Communication and documentation style.

## Communication

- Be brief and clear. Lead with the answer.
- Use small Mermaid diagrams when they clarify a flow.
- Break complex constructs into named pieces before explaining them.

## Documentation

- Use lists and fenced code blocks. Do not use markdown or ASCII tables.
- Keep prose short; lead with the command, signature, or example.
- `AGENTS.md` stays a short entry point. Details live in rules, skills, and
  package/example READMEs.
- Public-level docs must include the unofficial-client disclaimer where
  WhatsApp or Telegram user accounts are involved.

## Git

- Conventional commit prefixes: `feat:`, `fix:`, `chore:`, `test:`, `ci:`,
  `refactor:`, `docs:`.
- Do not commit, push, tag, or create branches unless explicitly asked.
- Do not poll or wait for CI. Run `bun run check` locally.

## Code

- Prefer surgical, root-cause changes over broad rewrites.
- Do not silence diagnostics with disable comments, `any`, or `@ts-ignore`.
  Fix the code, or explain why the escape hatch is required.
- Follow the naming rules in `typescript.md`.
