# Repository Guidelines

## Project Structure & Module Organization

This repository is currently a blank starting point: it contains Git metadata but no source code, tests, assets, package manifest, or build configuration. As the project grows, keep the layout predictable:

- `src/` - application and reusable modules.
- `tests/` - automated tests mirroring the `src/` structure.
- `public/` or `assets/` - images, fonts, and other static page resources.
- `docs/` - requirements, design notes, and implementation decisions.
- `README.md` - setup, usage, and project status.

Keep feature-specific code together, and avoid placing generated files or secrets in the repository.

## Build, Test, and Development Commands

No project commands are available yet because no tooling has been selected. Once an implementation is added, document the canonical commands in `README.md` and keep them runnable from the repository root. Typical examples are:

```text
npm install       # install dependencies
npm run dev       # start the local development server
npm test          # run automated tests
npm run build     # create a production build
```

Use the project's actual package manager and scripts rather than adding duplicate shell instructions.

## Coding Style & Naming Conventions

Use two spaces for JSON, YAML, and JavaScript/TypeScript unless the selected framework's formatter requires otherwise. Prefer the formatter and linter chosen by the project; commit their configuration so all contributors receive the same results. Use `PascalCase` for UI components and classes, `camelCase` for functions and variables, and lowercase kebab-case for feature directories and asset filenames (for example, `product-detail/hero-image.webp`).

## Testing Guidelines

Add tests under `tests/` or beside modules using the convention established by the selected framework. Name tests after observable behavior, such as `renders-product-summary`. Add coverage expectations only after a test framework and baseline are configured.

## Commit & Pull Request Guidelines

There is no existing commit history yet. Use short, imperative commit subjects, such as `Add product detail hero section`. Keep commits focused. Pull requests should explain the user-visible change, list important files or design decisions, include screenshots for visual changes, and provide the commands used to verify the work. Link a related issue when one exists.

## Security & Configuration

Never commit API keys, passwords, or private customer data. Store local values in an untracked `.env` file and provide safe placeholders in `.env.example` when configuration is introduced.
