import type { RlPolicySignalSummary } from '../lib/rl/types';
import type { DvkChatMessage, DvkParlaySummary, DvkPickCard } from '../types/dvk';

export interface ParsedDvkModelOutput {
  reply: string;
  picks: unknown[];
  parlay: unknown;
  warnings: string[];
  parsedStructured: boolean;
}

const MAX_SINGLE_UNITS = 3;
const MAX_PARLAY_UNITS = 2;

function clampStr(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

/**
 * Unescapes standard JSON string escape sequences (\n, \r, \t, \", \\, \/, \uXXXX)
 * while tolerating raw unescaped double quotes or stray backslashes produced by LLMs.
 */
export function unescapeLooseJsonString(raw: string): string {
  let out = '';
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1];
      switch (next) {
        case 'n':
          out += '\n';
          i += 2;
          continue;
        case 'r':
          out += '\r';
          i += 2;
          continue;
        case 't':
          out += '\t';
          i += 2;
          continue;
        case '"':
          out += '"';
          i += 2;
          continue;
        case '\\':
          out += '\\';
          i += 2;
          continue;
        case '/':
          out += '/';
          i += 2;
          continue;
        case 'b':
          out += '\b';
          i += 2;
          continue;
        case 'f':
          out += '\f';
          i += 2;
          continue;
        case 'u': {
          const hex = raw.slice(i + 2, i + 6);
          if (/^[0-9a-fA-F]{4}$/.test(hex)) {
            out += String.fromCharCode(parseInt(hex, 16));
            i += 6;
            continue;
          }
          break;
        }
        default:
          break;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

function tryParseJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const attempts: string[] = [
    trimmed,
    // Strip trailing commas before } or ]
    trimmed.replace(/,\s*([}\]])/g, '$1'),
  ];

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const sliced = trimmed.slice(firstBrace, lastBrace + 1);
    attempts.push(sliced);
    attempts.push(sliced.replace(/,\s*([}\]])/g, '$1'));
  }

  for (const candidate of attempts) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

function tryParseJsonValue(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  for (const candidate of [trimmed, trimmed.replace(/,\s*([}\]])/g, '$1')]) {
    try {
      return JSON.parse(candidate);
    } catch {
      // try next
    }
  }
  return null;
}

/**
 * Extracts a balanced JSON bracket/brace expression starting at `startIdx`
 * where `text[startIdx]` is `[` or `{`.
 */
function extractBalancedBlock(text: string, startIdx: number): string | null {
  const openChar = text[startIdx];
  const closeChar = openChar === '[' ? ']' : openChar === '{' ? '}' : '';
  if (!closeChar) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startIdx; i < text.length; i++) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inString) {
      if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === openChar) {
      depth++;
    } else if (ch === closeChar) {
      depth--;
      if (depth === 0) {
        return text.slice(startIdx, i + 1);
      }
    }
  }
  return null;
}

/**
 * Recovers `{ "reply": "...", "picks": [...], "parlay": ..., "warnings": [...] }`
 * even when `"reply"` contains unescaped double quotes or literal newlines that break JSON.parse.
 */
function recoverMalformedReplyEnvelope(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const replyStartMatch = trimmed.match(/\{\s*"reply"\s*:\s*"/);
  if (!replyStartMatch || replyStartMatch.index == null) return null;

  const contentStart = replyStartMatch.index + replyStartMatch[0].length;
  const afterReplyStart = trimmed.slice(contentStart);

  // Locate the structural transition from the "reply" string value to the next top-level key
  const nextKeyRegex = /"\s*,\s*"(picks|parlay|warnings)"\s*:\s*(\[|\{|null\b)/g;
  let boundaryMatch: RegExpExecArray | null = null;
  let m: RegExpExecArray | null;
  while ((m = nextKeyRegex.exec(afterReplyStart)) !== null) {
    // Prefer the last valid top-level key boundary if there were any false matches in prose
    boundaryMatch = m;
    // Actually if the match is specifically `"picks": [` or `"parlay":` or `"warnings": [`,
    // pick the first one that precedes the trailing metadata section
    break;
  }

  let rawReplyBody = '';
  let tailJson = '';

  if (boundaryMatch && boundaryMatch.index != null) {
    rawReplyBody = afterReplyStart.slice(0, boundaryMatch.index);
    const keyNameStart = afterReplyStart.indexOf(`"${boundaryMatch[1]}"`, boundaryMatch.index);
    tailJson = `{ ${afterReplyStart.slice(keyNameStart)}`;
  } else {
    // Only a "reply" field exists, or response was truncated before closing fields
    const closingMatch = afterReplyStart.match(/"\s*\}\s*(?:```)?\s*$/);
    if (closingMatch && closingMatch.index != null) {
      rawReplyBody = afterReplyStart.slice(0, closingMatch.index);
    } else {
      rawReplyBody = afterReplyStart.replace(/(?:"\s*\}?\s*(?:```)?\s*)$/, '');
    }
  }

  const reply = unescapeLooseJsonString(rawReplyBody).trim();
  if (!reply) return null;

  const recovered: Record<string, unknown> = { reply };

  if (tailJson) {
    const parsedTail = tryParseJsonObject(tailJson);
    if (parsedTail) {
      if (Array.isArray(parsedTail.picks)) recovered.picks = parsedTail.picks;
      if ('parlay' in parsedTail) recovered.parlay = parsedTail.parlay;
      if (Array.isArray(parsedTail.warnings)) recovered.warnings = parsedTail.warnings;
    } else {
      // Fallback: extract each trailing metadata key individually
      for (const key of ['picks', 'parlay', 'warnings'] as const) {
        const keyRe = new RegExp(`"${key}"\\s*:\\s*`);
        const km = keyRe.exec(tailJson);
        if (!km) continue;
        const valStart = km.index + km[0].length;
        const firstCh = tailJson[valStart];
        if (firstCh === '[' || firstCh === '{') {
          const block = extractBalancedBlock(tailJson, valStart);
          if (block) {
            const parsedVal = tryParseJsonValue(block);
            if (parsedVal != null) recovered[key] = parsedVal;
          }
        } else if (tailJson.slice(valStart, valStart + 4) === 'null') {
          recovered[key] = null;
        }
      }
    }
  }

  return recovered;
}

function normalizeMarkdownText(raw: string): string {
  let text = raw.replace(/\r\n/g, '\n').trim();

  // If the entire text is one line containing literal \n escapes, unescape them
  if (!text.includes('\n') && /\\n/.test(text)) {
    text = unescapeLooseJsonString(text).trim();
  }

  // Collapse 4+ consecutive blank lines
  text = text.replace(/\n{4,}/g, '\n\n\n');

  return text;
}

function looksLikeStructuredMeta(obj: Record<string, unknown>): boolean {
  return (
    Array.isArray(obj.picks) ||
    Array.isArray(obj.warnings) ||
    'parlay' in obj
  );
}

/**
 * Parses model output supporting BOTH:
 *  1) Native Markdown prose + trailing fenced ```dvk-meta { ... } ``` (or <dvk-meta> / trailing ```json) block
 *  2) Legacy or accidental JSON envelope `{ "reply": "...", "picks": [...], "parlay": ..., "warnings": [...] }`
 *     including malformed JSON envelopes with unescaped quotes inside `"reply"`.
 */
export function parseDvkModelOutput(raw: string, depth = 0): ParsedDvkModelOutput {
  const empty: ParsedDvkModelOutput = {
    reply: '',
    picks: [],
    parlay: null,
    warnings: [],
    parsedStructured: false,
  };

  if (typeof raw !== 'string') return empty;
  const trimmed = raw.trim();
  if (!trimmed) return empty;

  // 1. Check for native Markdown + delimited ```dvk-meta ... ``` or <dvk-meta>...</dvk-meta> block
  const dvkMetaFence = /```(?:dvk-meta|dvk_meta)\s*([\s\S]*?)(?:```|$)/i;
  const dvkMetaXml = /<dvk[-_]meta>\s*([\s\S]*?)(?:<\/dvk[-_]meta>|$)/i;

  const metaMatch = trimmed.match(dvkMetaFence) || trimmed.match(dvkMetaXml);
  if (metaMatch) {
    const metaObj = tryParseJsonObject(metaMatch[1] || '');
    const strippedProse = trimmed.replace(metaMatch[0], '').trim();

    if (metaObj && typeof metaObj.reply === 'string' && !strippedProse) {
      return parseDvkModelOutput(metaMatch[1] || '', depth + 1);
    }

    return {
      reply: normalizeMarkdownText(strippedProse),
      picks: Array.isArray(metaObj?.picks) ? metaObj.picks : [],
      parlay: metaObj && 'parlay' in metaObj ? metaObj.parlay : null,
      warnings: Array.isArray(metaObj?.warnings)
        ? metaObj.warnings.map((w) => clampStr(w, 260)).filter(Boolean)
        : [],
      parsedStructured: Boolean(metaObj),
    };
  }

  // 2. Check if the whole payload (or a fenced json block covering the payload) is a JSON envelope
  const unwrappedFenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)```\s*$/i);
  const candidateForEnvelope = unwrappedFenceMatch ? unwrappedFenceMatch[1].trim() : trimmed;

  if (/^\{\s*"reply"\s*:/i.test(candidateForEnvelope) || /^\{\s*"(picks|parlay|warnings)"\s*:/i.test(candidateForEnvelope)) {
    const strictObj = tryParseJsonObject(candidateForEnvelope);
    const envelopeObj = strictObj || recoverMalformedReplyEnvelope(candidateForEnvelope);

    if (envelopeObj) {
      let replyText = typeof envelopeObj.reply === 'string' ? envelopeObj.reply : '';
      let picks = Array.isArray(envelopeObj.picks) ? envelopeObj.picks : [];
      let parlay: unknown = 'parlay' in envelopeObj ? envelopeObj.parlay : null;
      let warnings = Array.isArray(envelopeObj.warnings)
        ? envelopeObj.warnings.map((w) => clampStr(w, 260)).filter(Boolean)
        : [];

      // Recursively unwrap if the model double-wrapped JSON or placed a dvk-meta block inside reply
      if (depth < 2 && replyText.trim()) {
        const innerTrim = replyText.trim();
        if (
          /^(?:```(?:json)?\s*)?\{\s*"reply"\s*:/i.test(innerTrim) ||
          /```(?:dvk-meta|dvk_meta)/i.test(innerTrim) ||
          /<dvk[-_]meta>/i.test(innerTrim)
        ) {
          const inner = parseDvkModelOutput(innerTrim, depth + 1);
          if (inner.reply) replyText = inner.reply;
          if (picks.length === 0 && inner.picks.length > 0) picks = inner.picks;
          if (parlay == null && inner.parlay != null) parlay = inner.parlay;
          if (inner.warnings.length > 0) {
            warnings = Array.from(new Set([...warnings, ...inner.warnings]));
          }
        }
      }

      return {
        reply: normalizeMarkdownText(replyText),
        picks,
        parlay,
        warnings,
        parsedStructured: true,
      };
    }
  }

  // 3. Check for prose followed by a trailing fenced ```json { "picks": ... } ``` block
  const trailingJsonFence = /```json\s*(\{[\s\S]*?\})\s*```\s*$/i;
  const trailingMatch = trimmed.match(trailingJsonFence);
  if (trailingMatch) {
    const trailingObj = tryParseJsonObject(trailingMatch[1]);
    if (trailingObj && looksLikeStructuredMeta(trailingObj)) {
      const proseBefore = trimmed.slice(0, trailingMatch.index).trim();
      if (proseBefore.length > 0) {
        return {
          reply: normalizeMarkdownText(proseBefore),
          picks: Array.isArray(trailingObj.picks) ? trailingObj.picks : [],
          parlay: 'parlay' in trailingObj ? trailingObj.parlay : null,
          warnings: Array.isArray(trailingObj.warnings)
            ? trailingObj.warnings.map((w) => clampStr(w, 260)).filter(Boolean)
            : [],
          parsedStructured: true,
        };
      }
      if (typeof trailingObj.reply === 'string') {
        return {
          reply: normalizeMarkdownText(trailingObj.reply),
          picks: Array.isArray(trailingObj.picks) ? trailingObj.picks : [],
          parlay: 'parlay' in trailingObj ? trailingObj.parlay : null,
          warnings: Array.isArray(trailingObj.warnings)
            ? trailingObj.warnings.map((w) => clampStr(w, 260)).filter(Boolean)
            : [],
          parsedStructured: true,
        };
      }
    }
  }

  // 4. Check if a broken `{ "reply": ... }` envelope appears anywhere with leading text
  if (/\{\s*"reply"\s*:\s*"/.test(trimmed)) {
    const recovered = recoverMalformedReplyEnvelope(trimmed);
    if (recovered && typeof recovered.reply === 'string') {
      return {
        reply: normalizeMarkdownText(recovered.reply),
        picks: Array.isArray(recovered.picks) ? recovered.picks : [],
        parlay: 'parlay' in recovered ? recovered.parlay : null,
        warnings: Array.isArray(recovered.warnings)
          ? recovered.warnings.map((w) => clampStr(w, 260)).filter(Boolean)
          : [],
        parsedStructured: true,
      };
    }
  }

  // 5. Plain Markdown response (no structured block)
  return {
    reply: normalizeMarkdownText(trimmed),
    picks: [],
    parlay: null,
    warnings: [],
    parsedStructured: false,
  };
}

function toNumOrNull(v: unknown, digits = 1): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? Number(n.toFixed(digits)) : null;
}

function coerceClientPickCards(raw: unknown[]): DvkPickCard[] {
  const cards: DvkPickCard[] = [];
  for (const entry of raw.slice(0, 6)) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const origin: DvkPickCard['origin'] =
      obj.origin === 'agent_side_prop' ? 'agent_side_prop' : 'worker';
    const statusStr = String(obj.status || '').toLowerCase();
    const status: DvkPickCard['status'] =
      origin === 'agent_side_prop'
        ? 'agent_estimate'
        : statusStr.includes('action') || statusStr.includes('qualif')
          ? 'actionable'
          : statusStr.includes('lean')
            ? 'lean'
            : statusStr.includes('model')
              ? 'model_only'
              : 'pass';

    const stakeRaw = Number(obj.stakeUnits ?? 0);
    cards.push({
      eventId: clampStr(obj.eventId, 96) || undefined,
      eventName: clampStr(obj.eventName, 140) || 'Event',
      league: clampStr(obj.league, 50) || 'Sports',
      pick: clampStr(obj.pick, 100) || 'Pick',
      market: clampStr(obj.market, 30) || (origin === 'agent_side_prop' ? 'player_prop' : 'market'),
      price: clampStr(obj.price, 30) || 'Verify live book',
      marketSource:
        origin === 'agent_side_prop'
          ? 'Agent-side prop estimate'
          : clampStr(obj.marketSource, 40) || 'Sportsbook',
      origin,
      status,
      rawProbPct: toNumOrNull(obj.rawProbPct),
      calibratedProbPct: toNumOrNull(obj.calibratedProbPct),
      impliedProbPct: toNumOrNull(obj.impliedProbPct),
      breakEvenProbPct: toNumOrNull(obj.breakEvenProbPct),
      pushProbPct: toNumOrNull(obj.pushProbPct),
      calibratedEdgePts: toNumOrNull(obj.calibratedEdgePts),
      calibratedEvPct: toNumOrNull(obj.calibratedEvPct),
      confidenceScore: toNumOrNull(obj.confidenceScore),
      confidenceBand: clampStr(obj.confidenceBand, 24) || null,
      stakeUnits: Number.isFinite(stakeRaw)
        ? Number(Math.min(MAX_SINGLE_UNITS, Math.max(0, stakeRaw)).toFixed(2))
        : 0,
      stakeDollars: toNumOrNull(obj.stakeDollars, 2),
      agreementSummary: clampStr(obj.agreementSummary, 90) || undefined,
      evidenceDrivers: Array.isArray(obj.evidenceDrivers)
        ? obj.evidenceDrivers.slice(0, 3).map((d) => clampStr(d, 180)).filter(Boolean)
        : undefined,
      risks: Array.isArray(obj.risks)
        ? obj.risks.slice(0, 3).map((r) => clampStr(r, 180)).filter(Boolean)
        : [],
      ...(obj.rlPolicySignal && typeof obj.rlPolicySignal === 'object'
        ? { rlPolicySignal: obj.rlPolicySignal as RlPolicySignalSummary }
        : {}),
    });
  }
  return cards;
}

function coerceClientParlay(raw: unknown): DvkParlaySummary | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const legCount = Number(obj.legCount ?? 0);
  if (!Number.isFinite(legCount) || legCount < 2) return null;
  const units = Number(obj.recommendedUnits ?? 0);
  return {
    qualified: Boolean(obj.qualified),
    legCount: Math.round(legCount),
    correlationTreatment: clampStr(obj.correlationTreatment, 200) || 'Cross-game 3.5% haircut',
    jointProbPct: toNumOrNull(obj.jointProbPct, 1),
    jointProbNote: clampStr(obj.jointProbNote, 240) || '',
    parlayDecimalOdds: toNumOrNull(obj.parlayDecimalOdds, 2),
    parlayAmericanOdds: clampStr(obj.parlayAmericanOdds, 24) || null,
    parlayEvPct: toNumOrNull(obj.parlayEvPct, 1),
    recommendedUnits: Number.isFinite(units)
      ? Number(Math.min(MAX_PARLAY_UNITS, Math.max(0, units)).toFixed(2))
      : 0,
    recommendedDollars: toNumOrNull(obj.recommendedDollars, 2),
    includesAgentSideProp: Boolean(obj.includesAgentSideProp),
    disclosure: clampStr(obj.disclosure, 320) || '',
  };
}

/**
 * Self-heals any assistant message whose `content` accidentally contains a raw JSON
 * envelope (`{ "reply": ... }`) or leaked `dvk-meta` block (including messages persisted
 * in localStorage before the parser fix).
 */
export function normalizeAssistantMessage(msg: DvkChatMessage): DvkChatMessage {
  if (msg.role !== 'assistant' || !msg.content) return msg;

  const trimmed = msg.content.trim();
  const needsRecovery =
    /^(?:```(?:json)?\s*)?\{\s*"reply"\s*:/i.test(trimmed) ||
    /```(?:dvk-meta|dvk_meta)/i.test(trimmed) ||
    /<dvk[-_]meta>/i.test(trimmed) ||
    (!trimmed.includes('\n') && /\\n\\n/.test(trimmed));

  if (!needsRecovery) return msg;

  const parsed = parseDvkModelOutput(msg.content);
  if (!parsed.reply) return msg;

  const recoveredPicks =
    msg.picks && msg.picks.length > 0 ? msg.picks : coerceClientPickCards(parsed.picks);
  const recoveredParlay = msg.parlay ?? coerceClientParlay(parsed.parlay);
  const existingWarnings = msg.warnings || [];
  const mergedWarnings =
    parsed.warnings.length > 0
      ? Array.from(new Set([...existingWarnings, ...parsed.warnings]))
      : existingWarnings;

  return {
    ...msg,
    content: parsed.reply,
    picks: recoveredPicks,
    parlay: recoveredParlay,
    warnings: mergedWarnings,
  };
}
