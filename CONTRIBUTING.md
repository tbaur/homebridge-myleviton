# Contributing to homebridge-myleviton

Thanks for helping out. This guide shows you how to get started.

## Getting Started

1. Fork the repository
2. Clone your fork:
   ```bash
   git clone https://github.com/YOUR_USERNAME/homebridge-myleviton.git
   cd homebridge-myleviton
   ```
3. Install the dependencies:
   ```bash
   npm install
   ```

## Development Workflow

### Running Tests

```bash
npm test              # Run all tests with coverage
npm run lint          # Check code style
npm run lint:fix      # Auto-fix style issues
npm run typecheck     # Strict type check of src and tests
```

### Code Style

- Use `const`/`let`, never `var`
- Use async/await instead of raw Promises
- Add JSDoc comments for public functions
- Follow the style of the code around your change

### Making Changes

1. Create a branch for your change:
   ```bash
   git checkout -b feature/your-feature-name
   ```
2. Make your changes
3. Add or update tests
4. Make sure all tests pass: `npm test`
5. Make sure the lint and type checks pass: `npm run lint` and `npm run typecheck`
6. If you changed anything under `src/`, run `npm run build` and commit the rebuilt `dist/`. The plugin runs from `dist/`, and CI fails when `dist/` doesn't match `src/`.
7. Commit with a message that says what you changed

### Commit Messages

Use conventional commits:
- `feat:` - New feature
- `fix:` - Bug fix
- `docs:` - Documentation only
- `test:` - Test changes
- `refactor:` - Code refactoring

Example: `feat: add support for new dimmer model XYZ`

## Pull Request Process

1. Update the docs if your change needs it
2. Leave CHANGELOG.md alone, because release-please writes it from the PR title (see RELEASING.md)
3. Make sure CI passes (tests, lint, type checks)
4. Ask the maintainers for a review

### PR Checklist

- [ ] I added or updated tests
- [ ] Linting passes
- [ ] I updated the docs
- [ ] I rebuilt and committed `dist/` (if `src/` changed)
- [ ] The PR title says what changed

## Adding Device Support

[DEVELOPMENT.md](DEVELOPMENT.md#adding-new-device-support) explains how to add support for a new My Leviton device.

## Reporting Bugs

Please use the GitHub issue template, and include:
- Homebridge version
- Plugin version
- Node.js version
- Steps to reproduce
- What you expected, and what happened instead
- The log lines around the problem, with passwords, tokens, and anything else that's private taken out

## Feature Requests

Open an issue with:
- A clear description of the feature
- What you'd use it for, and why you need it
- Any ideas you have for how to build it

## Questions?

Start a discussion on GitHub, or look through the existing issues.

---

Thanks for contributing.

