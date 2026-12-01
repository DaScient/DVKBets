# GEMINI.md — Gemini CLI Instructions for DVKbets™

@./AGENTS.md

## Gemini CLI Operating Rules
- **Directory Scope:** Always verify your working directory is the DVKBets repo root (`pwd`) before running shell commands or editing files; never modify sibling repositories under `~/Documents/GitHub/`.
- **Plan Before Multi-File Edits:** Output a concise file-change list before modifying routes, schemas, or UI components, and verify zero unintended diffs in Frozen Core modules via `git diff --stat`.
- **Secret Protection:** Never run `cat .env` or print raw API keys (`SUPABASE_SECRET_KEY`, `STRIPE_SECRET_KEY`, `GEMINI_API_KEY`) into chat output; inspect `.env.example` when checking variable names.
- **Stripe Provisioning:** Use `npm run stripe:provision` (`scripts/provisionStripeCatalog.ts`) for catalog updates rather than hardcoding Stripe Price IDs in source files.
