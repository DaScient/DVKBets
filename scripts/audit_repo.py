#!/usr/bin/env python3
"""
DVKbets™ / Repository Architecture, Configuration & Protocol Auditor
Zero-dependency static analysis and system readiness verifier.

Usage:
    python3 audit_repo.py
    python3 audit_repo.py --root /path/to/repo --json audit_report.json --strict
"""

from __future__ import annotations

import argparse
import ast
import datetime as dt
import json
import os
import re
import subprocess
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

try:
    import tomllib  # Python 3.11+
except ImportError:
    tomllib = None

# ---------------------------------------------------------------------------
# Constants & Architectural Signatures
# ---------------------------------------------------------------------------

IGNORED_DIRS = {
    ".git",
    "node_modules",
    ".next",
    "dist",
    "build",
    "out",
    "__pycache__",
    ".venv",
    "venv",
    "env",
    ".wrangler",
    ".vercel",
    ".turbo",
    "coverage",
    ".pytest_cache",
    ".mypy_cache",
    ".agents",
    ".data",
}

TEXT_EXTENSIONS = {
    ".py", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
    ".json", ".jsonc", ".toml", ".yaml", ".yml",
    ".css", ".scss", ".html", ".md", ".mdx", ".sql", ".sh",
}

MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024  # 5 MB threshold

SECRET_PATTERNS = [
    ("Google / Gemini API Key (AIza)", re.compile(r"\bAIzaSy[0-9A-Za-z_-]{33}\b")),
    ("Google AI Studio Auth Key (AQ.)", re.compile(r"\bAQ\.Ab8[0-9A-Za-z_-]{30,}\b")),
    ("OpenAI / DeepSeek Style Key", re.compile(r"\bsk-[A-Za-z0-9]{24,}\b")),
    ("Private Cryptographic Key", re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----")),
    ("AWS Access Key ID", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("Hardcoded Bearer Token", re.compile(r"""["']Bearer\s+[A-Za-z0-9\-._~+/]{30,}=*["']""")),
]

# Architectural pillars & protocol signatures expected across the codebase
PROTOCOL_SIGNATURES: dict[str, dict[str, list[re.Pattern[str]]]] = {
    "Multi-Agent Engines": {
        "Gemini Integration": [re.compile(r"\bgemini\b|@google/genai|generativelanguage", re.I)],
        "DeepSeek Auditor": [re.compile(r"\bdeepseek\b", re.I)],
        "Worker Desk / BetsWorker": [re.compile(r"\bbetsworker\b|\bworker\s*desk\b|cloudflare|wrangler", re.I)],
        "Multi-Engine Orchestration": [re.compile(r"dual[\s_-]*agent|multi[\s_-]*agent|engine[\s_-]*select", re.I)],
    },
    "Upstream Feeds & Telemetry": {
        "Polymarket Feed": [re.compile(r"\bpolymarket\b|clob\.polymarket|gamma-api", re.I)],
        "Kalshi Exchange Feed": [re.compile(r"\bkalshi\b|trading-api\.kalshi", re.I)],
        "ESPN Live / Play-by-Play": [re.compile(r"\bespn\b|site\.api\.espn", re.I)],
        "Latency & Circuit Health": [re.compile(r"oddsLatencyMs|latency|circuit|upstream|nominal|stale", re.I)],
    },
    "Quantitative & Risk Mechanisms": {
        "De-Vig & Consensus Math": [re.compile(r"de[\s_-]*vig|consensus|implied[\s_-]*prob|overround", re.I)],
        "Arbitrage & Palp-Risk": [re.compile(r"\barb(?:itrage)?\b|palp[\s_-]*risk|middle", re.I)],
        "SGP & Correlation Tax": [re.compile(r"\bsgp\b|same[\s_-]*game[\s_-]*parlay|correlation", re.I)],
        "Bankroll & Unit Sizing": [re.compile(r"\bkelly\b|bankroll|unit[\s_-]*siz", re.I)],
    },
    "Compliance & Guardrails": {
        "Jurisdiction / State Filtering": [re.compile(r"jurisdiction|compliance|state[\s_-]*code|college[\s_-]*prop", re.I)],
        "Regulatory Disclaimer": [re.compile(r"informational\s+analytics|not\s+a\s+sportsbook|financial\s+advice", re.I)],
        "Zero-Fabrication Guardrail": [re.compile(r"zero[\s_-]*fabrication|grounding|hallucinat|calibrated", re.I)],
    },
    "Terminal Design System": {
        "Typography (Bricolage / DM Sans / IBM Plex Mono)": [
            re.compile(r"Bricolage\s*Grotesque|DM\s*Sans|IBM\s*Plex\s*Mono", re.I)
        ],
        "Tabular Numerals": [re.compile(r"tabular-nums|font-variant-numeric", re.I)],
        "Stone & Emerald Palette": [re.compile(r"#FAFAF9|#0C0A09|#047857|#059669|emerald-(?:600|700)|stone-(?:50|950)", re.I)],
    },
}

DEBT_PATTERN = re.compile(r"\b(TODO|FIXME|HACK|XXX)\b[:\s]*(.*)")


# ---------------------------------------------------------------------------
# Terminal Formatting Utilities
# ---------------------------------------------------------------------------

class Style:
    def __init__(self, enabled: bool = True) -> None:
        self.enabled = enabled

    def _wrap(self, code: str, text: str) -> str:
        return f"\033[{code}m{text}\033[0m" if self.enabled else text

    def bold(self, t: str) -> str: return self._wrap("1", t)
    def dim(self, t: str) -> str: return self._wrap("2", t)
    def ok(self, t: str) -> str: return self._wrap("32", t)
    def warn(self, t: str) -> str: return self._wrap("33", t)
    def fail(self, t: str) -> str: return self._wrap("31", t)
    def info(self, t: str) -> str: return self._wrap("36", t)


# ---------------------------------------------------------------------------
# Audit Engine
# ---------------------------------------------------------------------------

class RepoAuditor:
    def __init__(self, root: Path, style: Style) -> None:
        self.root = root.resolve()
        self.style = style
        self.findings: list[dict[str, str]] = []  # level: PASS | WARN | FAIL
        self.ext_counts: Counter[str] = Counter()
        self.loc_counts: Counter[str] = Counter()
        self.large_files: list[tuple[str, float]] = []
        self.syntax_errors: list[str] = []
        self.secret_hits: list[str] = []
        self.debt_markers: list[str] = []
        self.protocol_hits: dict[str, dict[str, set[str]]] = {
            cat: {check: set() for check in checks}
            for cat, checks in PROTOCOL_SIGNATURES.items()
        }
        self.test_files: list[str] = []

    def record(self, level: str, section: str, message: str, detail: str = "") -> None:
        self.findings.append({
            "level": level,
            "section": section,
            "message": message,
            "detail": detail,
        })

    def _run_git(self, args: list[str]) -> tuple[int, str]:
        try:
            proc = subprocess.run(
                ["git", *args],
                cwd=self.root,
                capture_output=True,
                text=True,
                timeout=10,
            )
            return proc.returncode, proc.stdout.strip()
        except (FileNotFoundError, subprocess.TimeoutExpired):
            return 1, ""

    def audit_git_hygiene(self) -> None:
        section = "Git & Workspace Hygiene"
        code, inside = self._run_git(["rev-parse", "--is-inside-work-tree"])
        if code != 0 or inside != "true":
            self.record("WARN", section, "Not an active Git worktree (or git unavailable)")
            return

        _, branch = self._run_git(["branch", "--show-current"])
        _, status_out = self._run_git(["status", "--porcelain"])
        dirty_lines = [ln for ln in status_out.splitlines() if ln.strip()]

        self.record(
            "PASS" if not dirty_lines else "WARN",
            section,
            f"Git branch '{branch or 'DETACHED'}' — {len(dirty_lines)} uncommitted path(s)",
        )

        # Ensure sensitive local env files are never git-tracked
        _, tracked_out = self._run_git(["ls-files"])
        tracked_files = set(tracked_out.splitlines())
        exposed_envs = [
            f for f in tracked_files
            if (Path(f).name.startswith(".env") or Path(f).name == ".dev.vars")
            and not any(s in Path(f).name for s in ("example", "sample", "template"))
        ]
        if exposed_envs:
            self.record(
                "FAIL",
                section,
                "Sensitive environment file(s) tracked in Git!",
                ", ".join(exposed_envs),
            )
        else:
            self.record("PASS", section, "No sensitive .env or .dev.vars files tracked in Git")

        gitignore = self.root / ".gitignore"
        if not gitignore.exists():
            self.record("FAIL", section, "Missing .gitignore in repository root")
        else:
            gi_text = gitignore.read_text(errors="ignore")
            missing_ignores = [
                pat for pat in (".env", "node_modules", "__pycache__", ".wrangler", "dist")
                if pat not in gi_text
            ]
            if missing_ignores:
                self.record(
                    "WARN",
                    section,
                    ".gitignore may be missing standard ignore entries",
                    f"Consider adding: {', '.join(missing_ignores)}",
                )
            else:
                self.record("PASS", section, ".gitignore covers core build, runtime, and secret paths")

    @staticmethod
    def _parse_env_keys(path: Path) -> set[str]:
        keys: set[str] = set()
        for raw in path.read_text(errors="ignore").splitlines():
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            line = re.sub(r"^export\s+", "", line)
            if "=" in line:
                key = line.split("=", 1)[0].strip()
                if key:
                    keys.add(key)
        return keys

    def audit_configs_and_envs(self) -> None:
        section = "Configurations & Manifests"

        # Check environment templates vs active local configs
        templates = [
            p for p in (self.root / ".env.example", self.root / ".env.sample", self.root / ".env.template")
            if p.exists()
        ]
        locals_env = [
            p for p in (self.root / ".env", self.root / ".env.local", self.root / ".dev.vars")
            if p.exists()
        ]

        if not templates:
            self.record("WARN", section, "No .env.example / .env.template found to document required variables")
        else:
            tmpl_keys = set().union(*(self._parse_env_keys(t) for t in templates))
            self.record("PASS", section, f"Environment template defines {len(tmpl_keys)} variable key(s)")
            if locals_env:
                local_keys = set().union(*(self._parse_env_keys(l) for l in locals_env))
                missing = sorted(tmpl_keys - local_keys)
                if missing:
                    self.record(
                        "WARN",
                        section,
                        f"Local env/dev.vars missing {len(missing)} key(s) from template",
                        ", ".join(missing),
                    )
                else:
                    self.record("PASS", section, "Local env/dev.vars satisfies all template keys")
            else:
                self.record("WARN", section, "No local .env or .dev.vars present in root")

        # Check key project manifests
        bw, sw = self.root / "bets_worker.js", self.root / "sports_worker.js"
        if bw.exists() and sw.exists():
            bw_bytes, sw_bytes = bw.read_bytes(), sw.read_bytes()
            if bw_bytes == sw_bytes:
                self.record("PASS", section, "Worker mirror parity verified (bets_worker.js === sports_worker.js)")
            else:
                bw_lines = bw_bytes.count(b"\n")
                sw_lines = sw_bytes.count(b"\n")
                self.record(
                    "WARN",
                    section,
                    f"Worker mirror drift: bets_worker.js ({bw_lines} lines) != sports_worker.js ({sw_lines} lines)",
                    "Header invariant requires byte-identical mirror (verify diff before running: cp bets_worker.js sports_worker.js)",
                )

        manifests = [
            "package.json",
            "tsconfig.json",
            "wrangler.toml",
            "wrangler.json",
            "wrangler.jsonc",
            "pyproject.toml",
            "requirements.txt",
            "Dockerfile",
        ]
        found_manifests = [m for m in manifests if (self.root / m).exists()]
        if found_manifests:
            self.record("PASS", section, f"Detected manifests: {', '.join(found_manifests)}")
        else:
            self.record("WARN", section, "No standard project manifests (package.json, pyproject.toml, wrangler.*) in root")

        # Inspect package.json scripts if present
        pkg_path = self.root / "package.json"
        if pkg_path.exists():
            try:
                pkg = json.loads(pkg_path.read_text(encoding="utf-8"))
                scripts = pkg.get("scripts", {})
                expected_scripts = [s for s in ("build", "test", "lint", "typecheck", "dev") if s in scripts]
                self.record(
                    "PASS" if expected_scripts else "WARN",
                    section,
                    f"package.json defines {len(scripts)} script(s) (core: {', '.join(expected_scripts) or 'none'})",
                )
            except Exception as exc:
                self.record("FAIL", section, f"Invalid package.json: {exc}")

    @staticmethod
    def _strip_jsonc_comments(raw: str) -> str:
        # Remove // line comments and /* block comments */ outside of strings
        pattern = re.compile(r'("(?:\\.|[^"\\])*")|//[^\r\n]*|/\*[\s\S]*?\*/')
        cleaned = pattern.sub(lambda m: m.group(1) if m.group(1) else "", raw)
        # Remove trailing commas before } or ]
        return re.sub(r",\s*([}\]])", r"\1", cleaned)

    def scan_files(self) -> None:
        for dirpath, dirnames, filenames in os.walk(self.root):
            dirnames[:] = [d for d in dirnames if d not in IGNORED_DIRS]
            rel_dir = Path(dirpath).relative_to(self.root)

            for fname in filenames:
                fpath = Path(dirpath) / fname
                rel_path = str(rel_dir / fname) if str(rel_dir) != "." else fname
                ext = fpath.suffix.lower()

                # Skip scanning this audit script itself to avoid signature self-matches
                if fpath.resolve() == Path(__file__).resolve():
                    continue

                try:
                    size = fpath.stat().st_size
                except OSError:
                    continue

                if size > MAX_FILE_SIZE_BYTES:
                    self.large_files.append((rel_path, size / (1024 * 1024)))

                self.ext_counts[ext or "<no_ext>"] += 1

                # Detect test suites
                lower_rel = rel_path.lower()
                if (
                    "__tests__" in lower_rel
                    or "/tests/" in f"/{lower_rel}"
                    or re.search(r"(\.test\.|\.spec\.|^test_|_test\.py$)", fname.lower())
                ):
                    self.test_files.append(rel_path)

                is_env_file = fname.startswith(".env") or fname == ".dev.vars"
                if ext not in TEXT_EXTENSIONS and not is_env_file:
                    continue

                try:
                    content = fpath.read_text(encoding="utf-8", errors="strict")
                except UnicodeDecodeError:
                    continue
                except OSError:
                    continue

                lines = content.splitlines()
                self.loc_counts[ext or "<config>"] += len(lines)

                # 1. Syntax validation
                if ext == ".py":
                    try:
                        ast.parse(content, filename=rel_path)
                    except SyntaxError as exc:
                        self.syntax_errors.append(f"{rel_path}:{exc.lineno} — {exc.msg}")
                elif ext in (".json", ".jsonc"):
                    try:
                        parsed_text = (
                            self._strip_jsonc_comments(content)
                            if ext == ".jsonc" or fname.startswith("tsconfig") or fname.startswith("wrangler")
                            else content
                        )
                        json.loads(parsed_text)
                    except Exception as exc:
                        self.syntax_errors.append(f"{rel_path} — JSON parse error: {exc}")
                elif ext == ".toml" and tomllib is not None:
                    try:
                        tomllib.loads(content)
                    except Exception as exc:
                        self.syntax_errors.append(f"{rel_path} — TOML parse error: {exc}")

                # 2. Hardcoded Secret Scanning (skip local .env/.dev.vars & lockfiles)
                if not is_env_file and not fname.endswith(("-lock.json", ".lock")):
                    for label, regex in SECRET_PATTERNS:
                        for idx, line in enumerate(lines, start=1):
                            if regex.search(line):
                                self.secret_hits.append(f"{rel_path}:{idx} [{label}]")

                # 3. Protocol & Architectural Mapping
                if not is_env_file and ext not in (".lock",):
                    for cat, checks in PROTOCOL_SIGNATURES.items():
                        for check_name, patterns in checks.items():
                            if any(p.search(content) for p in patterns):
                                self.protocol_hits[cat][check_name].add(rel_path)

                # 4. Technical Debt Markers
                if ext in (".py", ".ts", ".tsx", ".js", ".jsx"):
                    for idx, line in enumerate(lines, start=1):
                        m = DEBT_PATTERN.search(line)
                        if m:
                            snippet = m.group(2).strip()[:60]
                            self.debt_markers.append(f"{rel_path}:{idx} [{m.group(1)}] {snippet}")

    def evaluate_scan_results(self) -> None:
        # Syntax & Structural Health
        sec_code = "Code Integrity & Security"
        if self.syntax_errors:
            self.record(
                "FAIL",
                sec_code,
                f"Detected {len(self.syntax_errors)} syntax/parse error(s)",
                "; ".join(self.syntax_errors[:5]),
            )
        else:
            self.record("PASS", sec_code, "All scanned Python, JSON/JSONC, and TOML files parsed cleanly")

        if self.secret_hits:
            self.record(
                "FAIL",
                sec_code,
                f"Potential hardcoded credential(s) detected ({len(self.secret_hits)})",
                "; ".join(self.secret_hits[:5]),
            )
        else:
            self.record("PASS", sec_code, "Zero hardcoded API keys or private keys detected in source files")

        if self.large_files:
            formatted = ", ".join(f"{p} ({mb:.1f} MB)" for p, mb in self.large_files[:5])
            self.record("WARN", sec_code, f"Found {len(self.large_files)} file(s) > 5 MB", formatted)
        else:
            self.record("PASS", sec_code, "No oversized binary/data artifacts (> 5 MB) in workspace")

        if self.test_files:
            self.record("PASS", sec_code, f"Test coverage scaffolding present ({len(self.test_files)} test file(s))")
        else:
            self.record("WARN", sec_code, "No automated test files (*.test.*, *.spec.*, test_*.py) detected")

        if self.debt_markers:
            self.record(
                "WARN",
                sec_code,
                f"Found {len(self.debt_markers)} TODO/FIXME/HACK marker(s)",
                "; ".join(self.debt_markers[:4]),
            )

        # Architectural Protocol Verification
        for cat, checks in self.protocol_hits.items():
            for check_name, files in checks.items():
                if files:
                    sample = ", ".join(sorted(files)[:3])
                    extra = f" (+{len(files) - 3} more)" if len(files) > 3 else ""
                    self.record("PASS", f"Protocol · {cat}", f"{check_name} verified", f"{sample}{extra}")
                else:
                    self.record("WARN", f"Protocol · {cat}", f"{check_name} not detected in codebase")

    def build_report_dict(self) -> dict[str, Any]:
        counts = Counter(f["level"] for f in self.findings)
        return {
            "timestamp_utc": dt.datetime.now(dt.timezone.utc).isoformat(),
            "repository_root": str(self.root),
            "summary": {
                "pass": counts["PASS"],
                "warn": counts["WARN"],
                "fail": counts["FAIL"],
                "total_lines_of_code": sum(self.loc_counts.values()),
                "test_files_count": len(self.test_files),
                "debt_markers_count": len(self.debt_markers),
            },
            "loc_by_extension": dict(self.loc_counts.most_common()),
            "findings": self.findings,
            "syntax_errors": self.syntax_errors,
            "secret_hits": self.secret_hits,
            "debt_markers": self.debt_markers[:50],
        }

    def print_report(self) -> None:
        s = self.style
        print(s.bold("\n======================================================================"))
        print(s.bold("  SYSTEM ARCHITECTURE, CONFIGURATION & PROTOCOL AUDIT"))
        print(s.dim(f"  Target: {self.root}"))
        print(s.dim(f"  Timestamp: {dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%d %H:%M:%S UTC')}"))
        print(s.bold("======================================================================\n"))

        # Codebase Footprint
        total_loc = sum(self.loc_counts.values())
        total_files = sum(self.ext_counts.values())
        print(s.bold(f"Codebase Telemetry ({total_files} files | {total_loc:,} text lines)"))
        for ext, loc in self.loc_counts.most_common(8):
            fcount = self.ext_counts[ext]
            print(f"  {ext:<10} {fcount:>5} files   {loc:>8,} lines")
        print()

        # Grouped Findings
        grouped: dict[str, list[dict[str, str]]] = defaultdict(list)
        for item in self.findings:
            grouped[item["section"]].append(item)

        badge_map = {
            "PASS": s.ok("[NOMINAL]"),
            "WARN": s.warn("[WARNING]"),
            "FAIL": s.fail("[FAILURE]"),
        }

        for section, items in grouped.items():
            print(s.bold(f"── {section} " + "─" * max(1, 66 - len(section))))
            for it in items:
                badge = badge_map.get(it["level"], f"[{it['level']}]")
                print(f"  {badge} {it['message']}")
                if it["detail"]:
                    print(f"            {s.dim('↳ ' + it['detail'])}")
            print()

        counts = Counter(f["level"] for f in self.findings)
        status_banner = (
            s.fail("CRITICAL ISSUES DETECTED")
            if counts["FAIL"] > 0
            else (s.warn("OPERATIONAL WITH WARNINGS") if counts["WARN"] > 0 else s.ok("ALL SYSTEMS KOSHER"))
        )
        print(s.bold("======================================================================"))
        print(
            f"  VERDICT: {status_banner}  |  "
            f"Nominal: {counts['PASS']}  Warnings: {counts['WARN']}  Failures: {counts['FAIL']}"
        )
        print(s.bold("======================================================================\n"))


def main() -> int:
    parser = argparse.ArgumentParser(description="Audit repository architecture, configs, and protocols.")
    parser.add_argument("--root", type=Path, default=Path("."), help="Repository root directory (default: .)")
    parser.add_argument("--json", type=Path, default=None, help="Export full structured report to a JSON file")
    parser.add_argument("--strict", action="store_true", help="Exit with non-zero code on warnings as well as failures")
    parser.add_argument("--no-color", action="store_true", help="Disable ANSI colors in terminal output")
    args = parser.parse_args()

    if not args.root.exists() or not args.root.is_dir():
        print(f"Error: target directory '{args.root}' does not exist.", file=sys.stderr)
        return 2

    use_color = (not args.no_color) and sys.stdout.isatty()
    auditor = RepoAuditor(root=args.root, style=Style(enabled=use_color))

    auditor.audit_git_hygiene()
    auditor.audit_configs_and_envs()
    auditor.scan_files()
    auditor.evaluate_scan_results()
    auditor.print_report()

    if args.json:
        report_data = auditor.build_report_dict()
        args.json.write_text(json.dumps(report_data, indent=2), encoding="utf-8")
        print(f"Saved JSON audit report to: {args.json.resolve()}")

    counts = Counter(f["level"] for f in auditor.findings)
    if counts["FAIL"] > 0:
        return 1
    if args.strict and counts["WARN"] > 0:
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
