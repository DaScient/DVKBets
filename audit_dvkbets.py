#!/usr/bin/env python3
"""
DVKBets Repository Deep Auditor
Target: https://github.com/DaScient/DVKBets

Audits the 5 core pillars of DVKbets:
  1. Deciding Calculations (de-vigging, shrinkage, Kelly/sizing, arb/middles, SGP correlation, latency gates)
  2. Philosophy & Guardrails (system prompts, zero-fabrication rules, jurisdictional/state compliance, void logic)
  3. Configurations & Parameters (manifests, worker configs, env vars, model hyperparameters, thresholds)
  4. Components & Topology (Dual Agent, Gemini grounding, DeepSeek auditor, BetsWorker, 8-Domain handlers, feeds)
  5. Execution Protocols & Reliability (orchestration, concurrency, circuit breakers, timeouts, schema validation)
"""

from __future__ import annotations

import argparse
import ast
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.error
import urllib.request
from collections import Counter, defaultdict
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

# ---------------------------------------------------------------------------
# Audit Taxonomy & Pattern Definitions
# ---------------------------------------------------------------------------

IGNORED_DIRS = {
    ".git", "node_modules", ".next", "dist", "build", "out", ".wrangler",
    "__pycache__", ".venv", "venv", ".turbo", "coverage", ".vercel", ".idea",
}

IGNORED_EXTENSIONS = {
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".svg", ".woff", ".woff2",
    ".ttf", ".eot", ".mp4", ".mp3", ".pdf", ".zip", ".tar", ".gz", ".lock",
}

LOCKFILES = {"package-lock.json", "yarn.lock", "pnpm-lock.yaml", "poetry.lock", "uv.lock", "bun.lockb"}

CODE_EXTENSIONS = {".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py"}
CONFIG_EXTENSIONS = {".json", ".toml", ".yaml", ".yml", ".ini", ".cfg"}
DOC_EXTENSIONS = {".md", ".mdx", ".txt", ".rst"}

PILLAR_PATTERNS: Dict[str, Dict[str, re.Pattern]] = {
    "1_calculations": {
        "devig_implied_prob": re.compile(
            r"\b(devig|de_vig|noVig|no_vig|impliedProb|implied_prob|americanToProb|decimalToProb|shin|overround|vig|juice|hold)\b",
            re.I,
        ),
        "consensus_shrinkage": re.compile(
            r"\b(shrinkage|consensus|bayesian|prior|posterior|weightedAvg|weighted_avg|blend|calibrate|brier|logLoss)\b",
            re.I,
        ),
        "ev_kelly_sizing": re.compile(
            r"\b(kelly|expectedValue|expected_value|calcEv|edge|unitSize|unit_size|bankroll|fractionalKelly|stake)\b",
            re.I,
        ),
        "arb_middles_palp": re.compile(
            r"\b(arbitrage|arb\b|middle|palp|palpable|steam|crossBook|cross_book|hedge|dutching)\b",
            re.I,
        ),
        "sgp_correlation": re.compile(
            r"\b(sgp|sameGameParlay|correlation|copula|parlay|covariance|jointProb|tax|multiplier)\b",
            re.I,
        ),
        "prediction_markets": re.compile(
            r"\b(polymarket|kalshi|orderbook|liquidity|spread|binaryContract|eventContract|divergence)\b",
            re.I,
        ),
        "latency_freshness": re.compile(
            r"\b(oddsLatencyMs|latency|stale|freshness|timestampDelta|playByPlay|clockDrift|ttl)\b",
            re.I,
        ),
    },
    "2_philosophy": {
        "system_prompts_guardrails": re.compile(
            r"\b(systemInstruction|system_instruction|systemPrompt|system_prompt|ZERO_FABRICATION|fabricat|hallucinat|near[-_ ]?miss|disclaimer)\b",
            re.I,
        ),
        "jurisdiction_compliance": re.compile(
            r"\b(jurisdiction|stateCode|compliance|illegal|restricted|collegeProp|california|\bCA\b|geofenc|regulated|legalStates)\b",
            re.I,
        ),
        "void_injury_protection": re.compile(
            r"\b(injury|void|dnp|push|reboot|starter|lineupConfirmed|questionable|out)\b",
            re.I,
        ),
    },
    "3_configurations": {
        "env_and_secrets": re.compile(
            r"\b(process\.env\.[A-Z0-9_]+|import\.meta\.env\.[A-Z0-9_]+|os\.environ(?:\.get)?\(['\"][A-Z0-9_]+['\"]\)|env\.[A-Z0-9_]+)\b"
        ),
        "model_hyperparams": re.compile(
            r"\b(gemini-[a-z0-9.-]+|deepseek-[a-z0-9.-]+|temperature|topP|top_p|topK|maxOutputTokens|max_tokens|thinkingConfig|googleSearch|grounding)\b",
            re.I,
        ),
        "thresholds_constants": re.compile(
            r"\b(MIN_EDGE|MAX_LATENCY|PALP_THRESHOLD|KELLY_FRACTION|SHRINKAGE_[A-Z_]+|TIMEOUT_MS|MAX_RETRIES|CACHE_TTL)\b"
        ),
    },
    "4_components": {
        "agents_and_engines": re.compile(
            r"\b(dualAgent|dual_agent|gemini|deepseek|betsWorker|workerDesk|worker_desk|edgeAudit|auditor)\b",
            re.I,
        ),
        "eight_domains": re.compile(
            r"\b(domain[1-8]|domains|bento|tradingDesk|promptTrigger|marketDomain)\b",
            re.I,
        ),
        "upstream_feeds": re.compile(
            r"\b(espn|the-odds-api|oddsApi|opticOdds|sportsdata|polymarket|kalshi|clob|gamma-api)\b",
            re.I,
        ),
        "telemetry_status": re.compile(
            r"\b(telemetry|circuit|nominal|degraded|upstreamStatus|healthCheck|heartbeat)\b",
            re.I,
        ),
    },
    "5_execution_protocols": {
        "concurrency_orchestration": re.compile(
            r"\b(Promise\.allSettled|Promise\.all|Promise\.race|asyncio\.gather|asyncio\.wait_for|AbortController|AbortSignal\.timeout)\b"
        ),
        "resilience_fallbacks": re.compile(
            r"\b(circuitBreaker|retry|backoff|fallback|rateLimit|429|catch\s*\(|except\s+)\b"
        ),
        "validation_serialization": re.compile(
            r"\b(z\.object|zod|safeParse|JSON\.parse|responseSchema|responseMimeType|pydantic|BaseModel)\b"
        ),
    },
}


# ---------------------------------------------------------------------------
# Data Structures
# ---------------------------------------------------------------------------

@dataclass
class CodeMatch:
    pillar: str
    category: str
    file: str
    line: int
    match_text: str
    snippet: str


@dataclass
class SymbolUnit:
    name: str
    kind: str  # function, async_function, class, const_block
    file: str
    start_line: int
    end_line: int
    signature: str
    pillars_touched: List[str]
    body_preview: str


@dataclass
class DiagnosticFinding:
    severity: str  # HIGH, MEDIUM, LOW
    category: str
    file: str
    line: int
    title: str
    detail: str
    recommendation: str


@dataclass
class PromptArtifact:
    file: str
    line: int
    identifier: str
    preview: str
    length_chars: int


@dataclass
class AuditReportData:
    repo_url: str
    audited_at_utc: str
    commit_sha: Optional[str]
    file_count: int
    total_loc: int
    language_breakdown: Dict[str, int]
    directory_tree: List[str]
    config_summary: Dict[str, Any]
    env_variables: List[str]
    symbols: List[SymbolUnit] = field(default_factory=list)
    prompts: List[PromptArtifact] = field(default_factory=list)
    pillar_matches: Dict[str, List[CodeMatch]] = field(default_factory=dict)
    diagnostics: List[DiagnosticFinding] = field(default_factory=list)


# ---------------------------------------------------------------------------
# Repository Acquisition (Git Clone -> GitHub Tarball Fallback -> Local Path)
# ---------------------------------------------------------------------------

def parse_github_owner_repo(repo_url: str) -> Tuple[str, str]:
    cleaned = repo_url.rstrip("/").removesuffix(".git")
    m = re.search(r"github\.com[:/]([^/]+)/([^/]+)$", cleaned)
    if not m:
        raise ValueError(f"Could not parse GitHub owner/repo from URL: {repo_url}")
    return m.group(1), m.group(2)


def fetch_repository(repo_url: str, token: Optional[str], workdir: Path) -> Tuple[Path, Optional[str]]:
    target = workdir / "repo"
    owner, repo = parse_github_owner_repo(repo_url)

    # Attempt 1: shallow git clone
    if shutil.which("git"):
        clone_url = (
            f"https://x-access-token:{token}@github.com/{owner}/{repo}.git"
            if token
            else f"https://github.com/{owner}/{repo}.git"
        )
        proc = subprocess.run(
            ["git", "clone", "--depth", "1", clone_url, str(target)],
            capture_output=True,
            text=True,
        )
        if proc.returncode == 0 and target.exists():
            sha_proc = subprocess.run(
                ["git", "-C", str(target), "rev-parse", "HEAD"],
                capture_output=True,
                text=True,
            )
            sha = sha_proc.stdout.strip() if sha_proc.returncode == 0 else None
            return target, sha

    # Attempt 2: GitHub API Tarball download (pure stdlib)
    api_url = f"https://api.github.com/repos/{owner}/{repo}/tarball"
    req = urllib.request.Request(api_url)
    req.add_header("Accept", "application/vnd.github+json")
    req.add_header("User-Agent", "DVKBets-Auditor/1.0")
    if token:
        req.add_header("Authorization", f"Bearer {token}")

    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            raw_bytes = resp.read()
    except urllib.error.HTTPError as e:
        hint = (
            "If DaScient/DVKBets is private, export GITHUB_TOKEN=<your_pat> or pass --local-path."
            if e.code in (401, 403, 404)
            else f"HTTP {e.code}: {e.reason}"
        )
        raise RuntimeError(f"Failed to fetch {repo_url} ({e.code}). {hint}") from e

    extract_root = workdir / "extracted"
    extract_root.mkdir(parents=True, exist_ok=True)
    with tarfile.open(fileobj=io.BytesIO(raw_bytes), mode="r:gz") as tf:
        # Safe member extraction
        for member in tf.getmembers():
            member_path = (extract_root / member.name).resolve()
            if not str(member_path).startswith(str(extract_root.resolve())):
                continue
            tf.extract(member, extract_root)

    subdirs = [d for d in extract_root.iterdir() if d.is_dir()]
    if not subdirs:
        raise RuntimeError("Downloaded archive was empty.")
    sha_match = re.search(r"-([0-9a-f]{7,40})$", subdirs[0].name)
    return subdirs[0], (sha_match.group(1) if sha_match else None)


# ---------------------------------------------------------------------------
# Code & Symbol Extraction (Python AST + TS/JS Brace-Balanced Parser)
# ---------------------------------------------------------------------------

def iter_repo_files(root: Path) -> List[Path]:
    files: List[Path] = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in IGNORED_DIRS)
        for fname in sorted(filenames):
            if fname in LOCKFILES:
                continue
            fpath = Path(dirpath) / fname
            if fpath.suffix.lower() in IGNORED_EXTENSIONS:
                continue
            files.append(fpath)
    return files


def classify_pillars_in_text(text: str) -> List[str]:
    touched = []
    for pillar, cat_map in PILLAR_PATTERNS.items():
        if any(rx.search(text) for rx in cat_map.values()):
            touched.append(pillar)
    return touched


def extract_python_symbols(rel_path: str, content: str) -> List[SymbolUnit]:
    units: List[SymbolUnit] = []
    try:
        tree = ast.parse(content)
    except SyntaxError:
        return units

    lines = content.splitlines()
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            start = node.lineno
            end = getattr(node, "end_lineno", start) or start
            block = "\n".join(lines[start - 1 : min(end, start + 60)])
            pillars = classify_pillars_in_text(block)
            if not pillars and (end - start) < 8:
                continue
            kind = (
                "async_function"
                if isinstance(node, ast.AsyncFunctionDef)
                else ("class" if isinstance(node, ast.ClassDef) else "function")
            )
            sig = lines[start - 1].strip()
            units.append(
                SymbolUnit(
                    name=node.name,
                    kind=kind,
                    file=rel_path,
                    start_line=start,
                    end_line=end,
                    signature=sig[:160],
                    pillars_touched=pillars,
                    body_preview="\n".join(lines[start - 1 : min(end, start + 35)]),
                )
            )
    return units


TS_FUNC_START_RE = re.compile(
    r"^\s*(?:export\s+)?(?:default\s+)?(?:(async)\s+)?function\s+([A-Za-z0-9_$]+)\s*\("
    r"|^\s*(?:export\s+)?const\s+([A-Za-z0-9_$]+)\s*(?::[^=]+)?=\s*(?:(async)\s*)?(?:\([^)]*\)|[A-Za-z0-9_$]+)\s*=>"
    r"|^\s*(?:export\s+)?class\s+([A-Za-z0-9_$]+)"
)


def extract_ts_js_symbols(rel_path: str, content: str) -> List[SymbolUnit]:
    units: List[SymbolUnit] = []
    lines = content.splitlines()
    n = len(lines)
    i = 0
    while i < n:
        line = lines[i]
        m = TS_FUNC_START_RE.search(line)
        if not m:
            i += 1
            continue

        is_async = bool(m.group(1) or m.group(4))
        name = m.group(2) or m.group(3) or m.group(5) or "anonymous"
        kind = "class" if m.group(5) else ("async_function" if is_async else "function")

        # Find brace-balanced end line (up to 250 lines lookahead)
        brace_depth = 0
        seen_open = False
        end_idx = i
        for j in range(i, min(n, i + 250)):
            # Strip simple string literals to reduce false brace counts
            scrubbed = re.sub(r"(['\"`])(?:\\.|(?!\1).)*\1", '""', lines[j])
            scrubbed = re.sub(r"//.*$", "", scrubbed)
            opens = scrubbed.count("{")
            closes = scrubbed.count("}")
            if opens > 0:
                seen_open = True
            brace_depth += opens - closes
            end_idx = j
            if seen_open and brace_depth <= 0:
                break

        block = "\n".join(lines[i : end_idx + 1])
        pillars = classify_pillars_in_text(block)
        if pillars or (end_idx - i) >= 12:
            units.append(
                SymbolUnit(
                    name=name,
                    kind=kind,
                    file=rel_path,
                    start_line=i + 1,
                    end_line=end_idx + 1,
                    signature=line.strip()[:160],
                    pillars_touched=pillars,
                    body_preview="\n".join(lines[i : min(end_idx + 1, i + 35)]),
                )
            )
        i = max(i + 1, end_idx)
    return units


# ---------------------------------------------------------------------------
# Prompt & Guardrail Block Extractor
# ---------------------------------------------------------------------------

PROMPT_BLOCK_RE = re.compile(
    r"(?:const|let|var|export\s+const)?\s*([A-Za-z0-9_]*(?:PROMPT|INSTRUCTION|SYSTEM|PERSONA|GUARDRAIL|DISCLAIMER|RULES)[A-Za-z0-9_]*)\s*(?::[^=]+)?=\s*(`[\s\S]{120,}?`|\"\"\"[\s\S]{120,}?\"\"\"|'''[\s\S]{120,}?''')",
    re.I,
)


def extract_prompts(rel_path: str, content: str) -> List[PromptArtifact]:
    artifacts: List[PromptArtifact] = []
    for m in PROMPT_BLOCK_RE.finditer(content):
        ident = m.group(1) or "unnamed_prompt"
        raw_body = m.group(2).strip("`\"'")
        line_no = content.count("\n", 0, m.start()) + 1
        artifacts.append(
            PromptArtifact(
                file=rel_path,
                line=line_no,
                identifier=ident,
                preview=raw_body[:1200] + ("...\n[TRUNCATED]" if len(raw_body) > 1200 else ""),
                length_chars=len(raw_body),
            )
        )
    return artifacts


# ---------------------------------------------------------------------------
# Configuration & Manifest Inspector
# ---------------------------------------------------------------------------

def parse_configs(root: Path, files: List[Path]) -> Dict[str, Any]:
    summary: Dict[str, Any] = {}
    for fpath in files:
        rel = str(fpath.relative_to(root))
        fname = fpath.name
        try:
            text = fpath.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue

        if fname == "package.json":
            try:
                pkg = json.loads(text)
                summary[rel] = {
                    "name": pkg.get("name"),
                    "version": pkg.get("version"),
                    "scripts": pkg.get("scripts", {}),
                    "dependencies": pkg.get("dependencies", {}),
                    "devDependencies": pkg.get("devDependencies", {}),
                }
            except json.JSONDecodeError:
                summary[rel] = {"error": "Invalid JSON"}

        elif fname in ("wrangler.toml", "pyproject.toml", "vercel.json", "tsconfig.json"):
            summary[rel] = {"raw_preview": "\n".join(text.splitlines()[:80])}

        elif fname.startswith(".env"):
            # Extract variable keys ONLY (never leak secret values)
            keys = []
            for line in text.splitlines():
                stripped = line.strip()
                if stripped and not stripped.startswith("#") and "=" in stripped:
                    keys.append(stripped.split("=", 1)[0].strip())
            summary[rel] = {"defined_keys_redacted": keys}

    return summary


# ---------------------------------------------------------------------------
# Automated Reliability & Quantitative Risk Diagnostics
# ---------------------------------------------------------------------------

def run_diagnostics(rel_path: str, content: str) -> List[DiagnosticFinding]:
    findings: List[DiagnosticFinding] = []
    lines = content.splitlines()
    is_calc_file = bool(
        re.search(r"(calc|math|odds|kelly|arb|devig|edge|quant|worker|audit)", rel_path, re.I)
    )

    for idx, line in enumerate(lines, start=1):
        # 1. Promise.all without allSettled in multi-agent / upstream orchestration
        if "Promise.all(" in line and "allSettled" not in line:
            findings.append(
                DiagnosticFinding(
                    severity="MEDIUM",
                    category="Execution Resilience",
                    file=rel_path,
                    line=idx,
                    title="Fail-fast `Promise.all` in concurrent call",
                    detail=f"`{line.strip()[:120]}` rejects all parallel tasks if one upstream feed or LLM agent fails.",
                    recommendation="Evaluate `Promise.allSettled()` with per-source circuit state fallback so Dual Agent / Upstream feeds degrade gracefully.",
                )
            )

        # 2. Fetch call without timeout / AbortSignal
        if re.search(r"\bfetch\s*\(", line):
            window = "\n".join(lines[max(0, idx - 3) : min(len(lines), idx + 12)])
            if not re.search(r"(signal|AbortController|AbortSignal|timeout)", window, re.I):
                findings.append(
                    DiagnosticFinding(
                        severity="HIGH",
                        category="Latency & Availability",
                        file=rel_path,
                        line=idx,
                        title="Unbounded `fetch()` without AbortSignal/timeout",
                        detail=f"Network call at `{rel_path}:{idx}` has no visible abort signal or timeout budget.",
                        recommendation="Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs.",
                    )
                )

        # 3. Raw JSON.parse without nearby schema validation or try/catch
        if "JSON.parse(" in line:
            window = "\n".join(lines[max(0, idx - 6) : min(len(lines), idx + 8)])
            if "try" not in window and "safeParse" not in window:
                findings.append(
                    DiagnosticFinding(
                        severity="MEDIUM",
                        category="LLM Output Integrity",
                        file=rel_path,
                        line=idx,
                        title="Unguarded `JSON.parse()`",
                        detail=f"`{line.strip()[:120]}` parses JSON without adjacent `try/catch` or Zod `.safeParse()`.",
                        recommendation="Wrap LLM/API payloads in deterministic schema validation (e.g., Zod `safeParse` or structured `responseSchema`) to prevent runtime crashes.",
                    )
                )

        # 4. Silent catch blocks swallowing errors
        if re.search(r"catch\s*(?:\([^)]*\))?\s*\{\s*\}", line):
            findings.append(
                DiagnosticFinding(
                    severity="MEDIUM",
                    category="Observability",
                    file=rel_path,
                    line=idx,
                    title="Silent empty `catch {}` block",
                    detail="Exception is swallowed without updating telemetry status or structured error logging.",
                    recommendation="Propagate degraded state to the Upstream & Agents telemetry rail or log structured diagnostic metadata.",
                )
            )

        # 5. Potential unguarded division or hardcoded magic calibration weights in quant modules
        if is_calc_file:
            magic_floats = re.findall(r"(?<![A-Za-z0-9_.])(0\.\d{2,}|[1-9]\.\d{2,})(?![A-Za-z0-9_.])", line)
            if magic_floats and not re.search(r"^\s*(const|let|export|[A-Z0-9_]+\s*[:=])", line):
                findings.append(
                    DiagnosticFinding(
                        severity="LOW",
                        category="Quantitative Calibration",
                        file=rel_path,
                        line=idx,
                        title=f"Inline magic numeric literal(s) ({', '.join(magic_floats[:3])}) in calculation logic",
                        detail=f"`{line.strip()[:120]}` embeds raw numeric constants directly inside an expression.",
                        recommendation="Extract shrinkage weights, palp thresholds, correlation taxes, and Kelly fractions into named, backtest-tunable config parameters.",
                    )
                )

    return findings


# ---------------------------------------------------------------------------
# Full Audit Orchestrator
# ---------------------------------------------------------------------------

def perform_audit(repo_root: Path, repo_url: str, commit_sha: Optional[str]) -> AuditReportData:
    files = iter_repo_files(repo_root)
    lang_counter: Counter = Counter()
    total_loc = 0
    tree_entries: List[str] = []
    env_vars: set[str] = set()

    pillar_matches: Dict[str, List[CodeMatch]] = defaultdict(list)
    all_symbols: List[SymbolUnit] = []
    all_prompts: List[PromptArtifact] = []
    all_diagnostics: List[DiagnosticFinding] = []

    for fpath in files:
        rel = str(fpath.relative_to(repo_root))
        tree_entries.append(rel)
        ext = fpath.suffix.lower() or fpath.name

        try:
            content = fpath.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue

        lines = content.splitlines()
        loc = len(lines)
        total_loc += loc
        lang_counter[ext] += loc

        # Extract env var references across code & configs
        for env_m in PILLAR_PATTERNS["3_configurations"]["env_and_secrets"].finditer(content):
            env_vars.add(env_m.group(0))

        # Extract prompts from code & docs
        if ext in CODE_EXTENSIONS or ext in DOC_EXTENSIONS:
            all_prompts.extend(extract_prompts(rel, content))

        if ext not in CODE_EXTENSIONS:
            continue

        # Symbol extraction
        if ext == ".py":
            all_symbols.extend(extract_python_symbols(rel, content))
        else:
            all_symbols.extend(extract_ts_js_symbols(rel, content))

        # Diagnostics
        all_diagnostics.extend(run_diagnostics(rel, content))

        # Line-level 5-pillar pattern scan with context snippets
        for pillar, categories in PILLAR_PATTERNS.items():
            for category, rx in categories.items():
                if category == "env_and_secrets":
                    continue  # Summarized cleanly in config section
                seen_lines: set[int] = set()
                for m in rx.finditer(content):
                    line_no = content.count("\n", 0, m.start()) + 1
                    # Deduplicate nearby hits in same file/category within 4 lines
                    if any(abs(line_no - prev) <= 4 for prev in seen_lines):
                        continue
                    seen_lines.add(line_no)
                    start_ctx = max(0, line_no - 3)
                    end_ctx = min(len(lines), line_no + 4)
                    snippet = "\n".join(
                        f"{ln:4d} | {lines[ln - 1]}"
                        for ln in range(start_ctx + 1, end_ctx + 1)
                    )
                    pillar_matches[pillar].append(
                        CodeMatch(
                            pillar=pillar,
                            category=category,
                            file=rel,
                            line=line_no,
                            match_text=m.group(0),
                            snippet=snippet,
                        )
                    )

    config_summary = parse_configs(repo_root, files)

    # Sort diagnostics by severity
    sev_rank = {"HIGH": 0, "MEDIUM": 1, "LOW": 2}
    all_diagnostics.sort(key=lambda d: (sev_rank.get(d.severity, 9), d.file, d.line))

    return AuditReportData(
        repo_url=repo_url,
        audited_at_utc=datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC"),
        commit_sha=commit_sha,
        file_count=len(files),
        total_loc=total_loc,
        language_breakdown=dict(lang_counter.most_common()),
        directory_tree=tree_entries,
        config_summary=config_summary,
        env_variables=sorted(env_vars),
        symbols=all_symbols,
        prompts=all_prompts,
        pillar_matches=dict(pillar_matches),
        diagnostics=all_diagnostics,
    )


# ---------------------------------------------------------------------------
# Markdown Dossier Renderer
# ---------------------------------------------------------------------------

PILLAR_TITLES = {
    "1_calculations": "1. Deciding Calculations & Quantitative Formulas",
    "2_philosophy": "2. Philosophy, Guardrails & Jurisdictional Compliance",
    "3_configurations": "3. Configurations, Models & Calibration Constants",
    "4_components": "4. System Components, Multi-Agent Topology & Upstream Feeds",
    "5_execution_protocols": "5. Execution Protocols, Concurrency & Fault Tolerance",
}


def render_markdown_report(data: AuditReportData, max_matches_per_cat: int = 12) -> str:
    md: List[str] = []
    md.append("# DVKBets Deep Technical & Quantitative Audit Dossier")
    md.append(f"- **Repository:** `{data.repo_url}`")
    md.append(f"- **Commit SHA:** `{data.commit_sha or 'N/A'}`")
    md.append(f"- **Audited At:** `{data.audited_at_utc}`")
    md.append(f"- **Files Scanned:** `{data.file_count}` (`{data.total_loc:,}` total lines)")
    md.append("")

    # Repository Topology
    md.append("## 0. Repository Topology & Stack Breakdown")
    md.append("| Extension / Type | Lines of Code |")
    md.append("| :--- | ---: |")
    for ext, loc in list(data.language_breakdown.items())[:15]:
        md.append(f"| `{ext}` | {loc:,} |")
    md.append("")
    md.append("<details><summary>Full Repository File Tree</summary>\n\n```text")
    md.extend(data.directory_tree[:250])
    if len(data.directory_tree) > 250:
        md.append(f"... ({len(data.directory_tree) - 250} additional files)")
    md.append("```\n</details>\n")

    # Configs & Environment Surface
    md.append("## Environment & Manifest Inventory")
    if data.env_variables:
        md.append("**Referenced Runtime Environment Keys:**")
        md.append("```text")
        md.extend(data.env_variables)
        md.append("```")
    for cfg_file, cfg_val in data.config_summary.items():
        md.append(f"### `{cfg_file}`")
        md.append("```json")
        md.append(json.dumps(cfg_val, indent=2)[:2500])
        md.append("```")

    # Extracted System Prompts & Guardrail Blocks
    md.append("## Extracted System Prompts & Persona Guardrails")
    if not data.prompts:
        md.append("_No standalone multi-line prompt constants matched heuristic; inspect Pillar 2 matches below._\n")
    else:
        for p in data.prompts:
            md.append(f"### `{p.identifier}` (`{p.file}:{p.line}` — {p.length_chars:,} chars)")
            md.append("```text")
            md.append(p.preview)
            md.append("```")

    # Core Symbols Map (Quantitative & Orchestration Functions)
    md.append("## Key Quantitative & Orchestration Symbols")
    md.append("| Symbol | Kind | Location | Pillars Touched |")
    md.append("| :--- | :--- | :--- | :--- |")
    prioritized_symbols = sorted(
        data.symbols,
        key=lambda s: (-len(s.pillars_touched), s.file, s.start_line),
    )
    for sym in prioritized_symbols[:60]:
        pillars_str = ", ".join(sym.pillars_touched) if sym.pillars_touched else "core"
        md.append(
            f"| `{sym.name}` | `{sym.kind}` | `{sym.file}:{sym.start_line}-{sym.end_line}` | `{pillars_str}` |"
        )
    md.append("")

    # 5 Pillars Detailed Evidence
    for pillar_key, pillar_title in PILLAR_TITLES.items():
        md.append(f"## {pillar_title}")
        matches = data.pillar_matches.get(pillar_key, [])
        if not matches:
            md.append("_No direct regex hits recorded in this pillar._\n")
            continue

        by_cat: Dict[str, List[CodeMatch]] = defaultdict(list)
        for m in matches:
            by_cat[m.category].append(m)

        for cat, cat_matches in by_cat.items():
            md.append(f"### `{cat}` ({len(cat_matches)} hits)")
            for hit in cat_matches[:max_matches_per_cat]:
                md.append(f"**`{hit.file}:{hit.line}`** (matched `{hit.match_text}`)")
                md.append("```")
                md.append(hit.snippet)
                md.append("```")
            if len(cat_matches) > max_matches_per_cat:
                md.append(
                    f"_... {len(cat_matches) - max_matches_per_cat} additional hits included in `dvkbets_audit_payload.json`._\n"
                )

    # Automated Diagnostics & Enhancement Opportunities
    md.append("## Automated Reliability & Intelligence Risk Register")
    if not data.diagnostics:
        md.append("No static reliability warnings triggered.")
    else:
        sev_counts = Counter(d.severity for d in data.diagnostics)
        md.append(
            f"**Summary:** `{sev_counts.get('HIGH', 0)}` HIGH · `{sev_counts.get('MEDIUM', 0)}` MEDIUM · `{sev_counts.get('LOW', 0)}` LOW\n"
        )
        md.append("| Severity | Category | Location | Finding | Recommended Enhancement |")
        md.append("| :--- | :--- | :--- | :--- | :--- |")
        for d in data.diagnostics[:80]:
            md.append(
                f"| **{d.severity}** | {d.category} | `{d.file}:{d.line}` | {d.title} | {d.recommendation} |"
            )

    return "\n".join(md)


# ---------------------------------------------------------------------------
# CLI Entrypoint
# ---------------------------------------------------------------------------

def main() -> int:
    parser = argparse.ArgumentParser(description="Audit the DaScient/DVKBets repository.")
    parser.add_argument(
        "--repo",
        default="https://github.com/DaScient/DVKBets",
        help="GitHub repository URL (default: https://github.com/DaScient/DVKBets)",
    )
    parser.add_argument(
        "--local-path",
        default=None,
        help="Optional path to an already-cloned local checkout of DVKBets",
    )
    parser.add_argument(
        "--token",
        default=os.environ.get("GITHUB_TOKEN"),
        help="GitHub Personal Access Token (defaults to GITHUB_TOKEN env var for private repos)",
    )
    parser.add_argument(
        "--out-dir",
        default="./dvkbets_audit_out",
        help="Directory to write Markdown and JSON audit artifacts",
    )
    args = parser.parse_args()

    out_dir = Path(args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="dvkbets_audit_") as tmp:
        if args.local_path:
            repo_root = Path(args.local_path).resolve()
            if not repo_root.exists():
                print(f"[ERROR] Local path does not exist: {repo_root}", file=sys.stderr)
                return 1
            sha_proc = (
                subprocess.run(
                    ["git", "-C", str(repo_root), "rev-parse", "HEAD"],
                    capture_output=True,
                    text=True,
                )
                if shutil.which("git")
                else None
            )
            commit_sha = sha_proc.stdout.strip() if (sha_proc and sha_proc.returncode == 0) else None
        else:
            print(f"[*] Fetching repository: {args.repo} ...")
            repo_root, commit_sha = fetch_repository(args.repo, args.token, Path(tmp))

        print(f"[*] Auditing {repo_root} (commit: {commit_sha or 'unknown'}) ...")
        audit_data = perform_audit(repo_root, args.repo, commit_sha)

        md_path = out_dir / "dvkbets_audit_report.md"
        json_path = out_dir / "dvkbets_audit_payload.json"

        md_path.write_text(render_markdown_report(audit_data), encoding="utf-8")
        json_path.write_text(json.dumps(asdict(audit_data), indent=2), encoding="utf-8")

        print(f"[+] Audit complete!")
        print(f"    - Files scanned : {audit_data.file_count} ({audit_data.total_loc:,} LOC)")
        print(f"    - Symbols mapped: {len(audit_data.symbols)}")
        print(f"    - Prompts found : {len(audit_data.prompts)}")
        print(f"    - Diagnostics   : {len(audit_data.diagnostics)}")
        print(f"    - Markdown Report: {md_path}")
        print(f"    - JSON Payload   : {json_path}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
