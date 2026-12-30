# Test Suite

This directory has the tests for homebridge-myleviton. They all run in a **sandbox**:

- ✅ No test sends a request to the real Leviton cloud
- ✅ No test touches a real Homebridge
- ✅ Each test file runs in isolation. Jest runs one file at a time
- ✅ No test has side effects on another test

## Test Structure

```
tests/
├── setup.js              # Test environment setup and sandboxing
├── README.md             # This file
├── unit/                 # TypeScript unit tests
│   ├── cache.test.ts
│   ├── circuit-breaker.test.ts
│   ├── client.test.ts
│   ├── config-schema.test.ts
│   ├── diagnostics/
│   │   └── collector.test.ts
│   ├── errors.test.ts
│   ├── leviton-signals.test.ts
│   ├── logger.test.ts
│   ├── pagerduty-signals.test.ts
│   ├── platform.test.ts
│   ├── rate-limiter.test.ts
│   ├── request-queue.test.ts
│   ├── retry.test.ts
│   ├── sanitizers.test.ts
│   ├── state-freshness.test.ts
│   ├── validators.test.ts
│   └── websocket.test.ts
├── integration/          # TypeScript integration tests
│   ├── client-scenarios.test.ts
│   ├── platform-scenarios.test.ts
│   ├── probes.test.ts
│   ├── smoke.test.ts
│   └── websocket-scenarios.test.ts
└── support/              # The fake Leviton server and test helpers
    ├── fake-leviton.ts
    ├── homebridge-double.ts
    └── wait-for.ts
```

## Running Tests

### Run all tests with coverage
```bash
npm test
```

### Run unit tests only
```bash
npm run test:unit
```

### Run tests in watch mode
```bash
npm run test:watch
```

### Run specific test file
```bash
npx jest tests/integration/smoke.test.ts
npx jest tests/unit/validators.test.ts
```

### Run with verbose output
```bash
npx jest --verbose
```

## Test Categories

### Integration Tests (JavaScript)

The JavaScript tests that gave this section its name are gone. The integration tests are now the TypeScript files in `tests/integration/`. Most of them run the plugin's real network code against a fake Leviton server on your own machine:

- **client-scenarios.test.ts**: the API client against the fake server
- **websocket-scenarios.test.ts**: the WebSocket client against the fake server
- **platform-scenarios.test.ts**: the platform, the API client, and the WebSocket together against the fake server, with a stand-in for Homebridge
- **probes.test.ts**: runs each cloud probe in `probes/` for a short time against the fake server, and checks that the output has no private data in it
- **smoke.test.ts**: a quick check that the platform, the API client, and the list of device models load, with no server

### Unit Tests (TypeScript)

`tests/unit/*.test.ts` test the modules in `src/` one at a time. These are the main ones:

| Test File | Module | What It Tests |
|-----------|--------|---------------|
| `errors.test.ts` | `src/errors/` | Error classes, codes, retryable flags |
| `validators.test.ts` | `src/utils/validators.ts` | Input validation functions |
| `sanitizers.test.ts` | `src/utils/sanitizers.ts` | Security sanitization |
| `retry.test.ts` | `src/utils/retry.ts` | Retry with exponential backoff |
| `logger.test.ts` | `src/utils/logger.ts` | Structured logging |
| `rate-limiter.test.ts` | `src/api/rate-limiter.ts` | The limit on writes per minute |
| `circuit-breaker.test.ts` | `src/api/circuit-breaker.ts` | Circuit breaker pattern |
| `cache.test.ts` | `src/api/cache.ts` | Response caching with TTL/LRU |
| `request-queue.test.ts` | `src/api/request-queue.ts` | Sharing one request between callers |
| `client.test.ts` | `src/api/client.ts` | API client with all integrations |
| `websocket.test.ts` | `src/api/websocket.ts` | WebSocket connection management |

## Sandboxing

### Network Isolation
- The unit tests mock `fetch` and the WebSocket library (`ws`)
- The integration tests use a fake Leviton server that only listens on `127.0.0.1`
- No test sends a request to a server outside your machine

### Homebridge Isolation
- The tests use a mock or a stand-in for the Homebridge API
- No test starts a real Homebridge
- Registering the platform is mocked too

### Timer Isolation
- `tests/setup.js` keeps track of every `setInterval` that a test starts, and clears the ones that are left after the test
- That prevents open handles and flaky tests
- For tests that depend on time, use `jest.useFakeTimers()`

### Test Isolation
- Each test file runs in isolation
- Mocks are cleared between tests
- Tests don't share state

## Coverage

Jest fails when coverage drops below **80%**:

```javascript
// jest.config.js
coverageThreshold: {
  global: {
    branches: 80,
    functions: 80,
    lines: 80,
    statements: 80,
  },
}
```

To see the coverage report:
```bash
npm test
open coverage/lcov-report/index.html
```

## Writing New Tests

### JavaScript Integration Test Example
Jest only runs files that end in `.test.ts`, so write new tests in TypeScript. A test that uses a mock has these three parts:

```javascript
describe('Feature Name', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('should do something', async () => {
    // Arrange
    Leviton.someMethod.mockResolvedValueOnce({ data: 'value' })
    
    // Act
    const result = await platform.someMethod()
    
    // Assert
    expect(result).toBe(expected)
    expect(Leviton.someMethod).toHaveBeenCalledWith({ ... })
  })
})
```

### TypeScript Unit Test Example

```typescript
import { someFunction } from '../../src/utils/module'

describe('someFunction', () => {
  it('should return expected result', () => {
    const result = someFunction('input')
    expect(result).toBe('expected')
  })

  it('should throw on invalid input', () => {
    expect(() => someFunction('')).toThrow(ValidationError)
  })
})
```

### Mock Utilities

`setup.js` defines these global helpers. They have no TypeScript types, so a `.test.ts` file has to declare a helper before it can use it:
- `createMockDevice()` makes a mock device object
- `createMockAccessory()` makes a mock Homebridge accessory
- `createMockHomebridge()` makes a mock Homebridge instance
- `createMockApi()` makes a mock Homebridge API
- `createMockLogger()` makes a mock logger

## Best Practices

1. **Always mock what's outside the plugin.** Never call the real API
2. **Use beforeEach/afterEach** to clean up between tests
3. **Test edge cases**, such as invalid input, errors, and null values
4. **Keep each test focused.** One assertion per test, when possible
5. **Use descriptive names** that say what the test checks
6. **Clean up timers.** Call `ws.close()` or clear intervals after a test

## Troubleshooting

### Tests failing with network errors
- Make sure that every network call is mocked, or goes to the fake server
- Check that `jest.mock()` comes before the imports

### Tests affecting each other
- Make sure that `beforeEach` calls `jest.clearAllMocks()`
- Check that the tests don't share state that can change

### Open handle warnings
- Use `jest.useFakeTimers()` and `jest.clearAllTimers()`
- Call cleanup methods (such as `ws.close()`) in your tests
- Look at `tests/setup.js` to see how it handles intervals

### Coverage not meeting threshold
- Add tests for the branches that aren't covered
- Check that your tests reach every code path
- Look for gaps in the coverage report

