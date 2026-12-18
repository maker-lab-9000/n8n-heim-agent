# Security

## Reporting a vulnerability

Please report security problems privately through GitHub: **Security → Report a vulnerability** on this repository. Do not open a public issue.

Include what is affected, how to reproduce it and the impact you expect. You should get an answer within a week.

## Supported versions

Only the latest release on `main` receives fixes.

## Scope

HLA reads monitoring data and runs read-only tools; it never changes infrastructure. Reports about the following are especially welcome:

- a way to make a tool call write, run commands or reach hosts outside the inventory (see `lib/guards.js`);
- secrets or personal data reaching a model prompt, a log, Telegram or a report page despite redaction (`lib/redact.js`);
- report page links that can be guessed or reused;
- SQL injection through alert labels or Telegram commands.

## What CI checks

Every pull request runs gitleaks over the full history, checks that commits use GitHub noreply addresses, runs `npm audit` on runtime dependencies and CodeQL with the security-extended queries. Dependabot opens weekly update pull requests for npm packages and GitHub Actions.
