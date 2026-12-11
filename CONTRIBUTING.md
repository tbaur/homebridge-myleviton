# Contributing to homebridge-myleviton

Thank you for your interest in contributing! This guide will help you get started.

## Getting Started

1. Fork the repository
2. Clone your fork:
   ```bash
   git clone https://github.com/YOUR_USERNAME/homebridge-myleviton.git
   cd homebridge-myleviton
   ```
3. Install dependencies:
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
- Use async/await over raw Promises
- Add JSDoc comments for public functions
- Follow existing code patterns

### Making Changes

1. Create a feature branch:
   ```bash
   git checkout -b feature/your-feature-name
   ```
2. Make your changes
3. Add/update tests
4. Ensure all tests pass: `npm test`
5. Ensure linting and type checks pass: `npm run lint` and `npm run typecheck`
6. If anything under `src/` changed, run `npm run build` and commit the rebuilt `dist/`. The plugin runs from `dist/`, and CI fails when `dist/` does not match `src/`.
7. Commit with a descriptive message

### Commit Messages

Follow conventional commits:
- `feat:` - New feature
- `fix:` - Bug fix
- `docs:` - Documentation only
- `test:` - Test changes
- `refactor:` - Code refactoring

Example: `feat: add support for new dimmer model XYZ`

## Pull Request Process

1. Update documentation if needed
2. Leave CHANGELOG.md alone: release-please writes it from the PR title (see RELEASING.md)
3. Ensure CI passes (tests, linting, type checks)
4. Request review from maintainers

### PR Checklist

- [ ] Tests added/updated
- [ ] Linting passes
- [ ] Documentation updated
- [ ] `dist/` rebuilt and committed (if `src/` changed)
- [ ] Descriptive PR title

## Adding Device Support

See [DEVELOPMENT.md](DEVELOPMENT.md#adding-new-device-support) for details on adding support for new My Leviton devices.

## Reporting Bugs

Use the GitHub issue template. Include:
- Homebridge version
- Plugin version
- Node.js version
- Steps to reproduce
- Expected vs actual behavior
- Relevant logs (with sensitive data redacted)

## Feature Requests

Open an issue with:
- Clear description of the feature
- Use case / why it's needed
- Any implementation ideas

## Questions?

Open a discussion on GitHub or check existing issues.

---

Thank you for contributing! 🎉

