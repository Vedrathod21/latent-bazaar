# 🔗 Contributing Guidelines

Thank you for your interest in contributing to **The Latent Bazaar**!

---

## How to Contribute

1. Fork the repository.
2. Clone your fork (`git clone https://github.com/<your-username>/The-Latent-Bazaar.git`).
3. Create a new branch (`git checkout -b feat/your-feature-name`).
4. Make your changes across `src/`, `public/`, `android-worker/`, or `docs/`.
5. Test your changes locally (`npm run lint && npm run build && npm test`).
6. Commit your changes with clear, descriptive commit messages.
7. Open a Pull Request explaining what changed and why.

---

## Code Guidelines

- Write clean and readable code in TypeScript (`src/`), Vanilla JS (`public/`), or Kotlin (`android-worker/`).
- Follow existing coding conventions and modular layer boundaries (`Input`, `Processing`, `Logic`, `Output`).
- Add concise comments where cryptographic invariants, PoC validation, or lease-recovery logic require explanation.
- Update documentation (`README.md`, `FAQ.md`, `docs/API.md`, `docs/PROTOCOL.md`) when adding endpoints or changing behavior.
- Test before submitting changes — verify that `npm run lint`, `npm run build`, and all 15 checks in `npm test` pass cleanly.

---

## Reporting Issues

Use GitHub Issues and the [`.github/ISSUE_TEMPLATE/bug_report.md`](.github/ISSUE_TEMPLATE/bug_report.md) template to report bugs, PoC/quorum mismatches, Android pairing issues, or suggest new features.

Thank you for helping improve this project!
