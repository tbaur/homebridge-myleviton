# Security Policy

## Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| 4.x.x   | ✅ Active support  |

## Reporting a Vulnerability

If you find a security problem, please report it responsibly:

1. **Don't open a public issue**
2. Email the maintainer directly, or use GitHub's private vulnerability reporting
3. Include:
   - What the problem is
   - How to reproduce it
   - What someone could do with it
   - Any fix you suggest

## Security Measures

This is what the plugin does to protect you:

- **HTTPS only:** the plugin always uses TLS when it talks to Leviton's API
- **No credential storage:** the plugin only uses your password to sign in, and uses a token after that. It reads `MYLEVITON_PASSWORD` from the environment into memory and doesn't copy it into the Homebridge config, so saving the settings can't write it into `config.json`
- **Token refresh:** the plugin signs in again for a new token shortly before the old one expires, and when Leviton refuses it
- **Minimal accessory cache:** the plugin only saves each device's id, name, serial number, model, manufacturer, and firmware version in the Homebridge accessory cache. Leviton's device record also has your home's location, network addresses, and Matter setup codes, and the plugin never saves those. If an older version saved any of them, the plugin removes them from the cache file at the next startup. Homebridge's backup copy (`accessories/.cachedAccessories.bak`) still has them until the startup after that, and any backup you made earlier keeps them
- **Clean logs:** the plugin removes passwords, tokens, and emails from its logs, leaves out the ids of your account and residences, and doesn't save the sign-in token to disk
- **Rate limiting:** the plugin limits how many changes it sends to the Leviton API
- **Input validation:** the plugin checks every setting
- **Dependency auditing:** CI runs `npm audit` on every push to the main branch and on every pull request. It fails on an advisory of moderate severity or higher in a runtime dependency, and on one of high severity or higher anywhere in the dependency tree. The build job of a release repeats the runtime audit. OSV-Scanner covers the full tree

## Best Practices for Users

1. Use a strong password for your My Leviton account that you don't use anywhere else
2. Keep Homebridge and this plugin up to date
3. Run Homebridge with as few system privileges as possible
4. For remote access, use the secure features that Homebridge has
5. Limit who has an account on your Homebridge machine, and encrypt its disk if you can
6. Before you share a log or a backup, take out passwords, tokens, and anything else that's private. In a backup, check both `config.json` and `~/.homebridge/accessories/cachedAccessories`

## Response Timeline

- **First reply**: Within 48 hours
- **Initial assessment**: Within 1 week
- **Fix timeline**: Depends on severity
  - Critical: 24-48 hours
  - High: 1 week
  - Medium: 2 weeks
  - Low: Next release

---

*Last updated: 2026-01-02*

