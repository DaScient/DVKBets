import React from 'react';

function sanitizeLinkHref(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Renders inline markdown (**bold**, *italic*, ~~strike~~, `code`, [text](https://...))
 * using pure React elements (zero dangerouslySetInnerHTML).
 */
function renderInline(text: string, keyPrefix: string, depth = 0): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRegex =
    /(\*\*[^*]+(?:\*(?!\*)[^*]*)*\*\*|~~[^~]+~~|`[^`]+`|\[[^\]]+\]\([^)]+\)|\*[^*\s][^*]*\*)/g;

  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let partIdx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIdx) {
      nodes.push(text.slice(lastIdx, match.index));
    }

    const token = match[0];
    const key = `${keyPrefix}-${partIdx++}`;

    if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
      const inner = token.slice(2, -2);
      nodes.push(
        <strong key={key} className="font-semibold text-stone-950 dark:text-zinc-50">
          {depth < 2 ? renderInline(inner, `${key}-b`, depth + 1) : inner}
        </strong>
      );
    } else if (token.startsWith('~~') && token.endsWith('~~') && token.length > 4) {
      const inner = token.slice(2, -2);
      nodes.push(
        <del key={key} className="line-through text-stone-500 dark:text-zinc-400">
          {depth < 2 ? renderInline(inner, `${key}-s`, depth + 1) : inner}
        </del>
      );
    } else if (token.startsWith('`') && token.endsWith('`') && token.length > 2) {
      nodes.push(
        <code
          key={key}
          className="font-mono text-[13px] px-1.5 py-0.5 rounded bg-stone-100 dark:bg-[#06080D] border border-stone-200/60 dark:border-white/[0.1] text-stone-900 dark:text-zinc-100 tabular-nums"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('[')) {
      const linkMatch = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (linkMatch) {
        const href = sanitizeLinkHref(linkMatch[2]);
        if (href) {
          nodes.push(
            <a
              key={key}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-emerald-700 dark:text-[#B8FF01] underline underline-offset-2 hover:text-emerald-800 dark:hover:text-[#C8FF33]"
            >
              {linkMatch[1]}
            </a>
          );
        } else {
          nodes.push(linkMatch[1]);
        }
      } else {
        nodes.push(token);
      }
    } else if (token.startsWith('*') && token.endsWith('*') && token.length > 2) {
      const inner = token.slice(1, -1);
      nodes.push(
        <em key={key} className="italic">
          {depth < 2 ? renderInline(inner, `${key}-i`, depth + 1) : inner}
        </em>
      );
    } else {
      nodes.push(token);
    }

    lastIdx = match.index + token.length;
  }

  if (lastIdx < text.length) {
    nodes.push(text.slice(lastIdx));
  }

  return nodes;
}

function isTableSeparator(line: string): boolean {
  const stripped = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  if (!stripped.includes('-')) return false;
  return stripped
    .split('|')
    .every((cell) => /^\s*:?-{1,}:?\s*$/.test(cell));
}

function parseTableAlignments(line: string): Array<'left' | 'center' | 'right'> {
  const stripped = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return stripped.split('|').map((cell) => {
    const c = cell.trim();
    const starts = c.startsWith(':');
    const ends = c.endsWith(':');
    if (starts && ends) return 'center';
    if (ends) return 'right';
    return 'left';
  });
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

export function MarkdownProse({ content }: { content: string }) {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block (```lang ... ```)
    const fenceMatch = trimmed.match(/^```([a-zA-Z0-9_-]*)\s*$/);
    if (fenceMatch) {
      const lang = (fenceMatch[1] || '').toLowerCase();
      const startIdx = i;
      i++;
      const codeLines: string[] = [];
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // consume closing ```

      // Never render leaked structured metadata blocks in prose
      if (lang === 'dvk-meta' || lang === 'dvk_meta') {
        continue;
      }

      blocks.push(
        <pre
          key={`code-${startIdx}`}
          className="my-3 p-3.5 rounded-xl bg-stone-100 dark:bg-[#06080D] border border-stone-200 dark:border-white/[0.08] text-xs font-mono leading-relaxed text-stone-800 dark:text-zinc-200 overflow-x-auto"
        >
          <code>{codeLines.join('\n')}</code>
        </pre>
      );
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push(
        <hr key={`hr-${i}`} className="my-4 border-stone-200 dark:border-white/[0.08]" />
      );
      i++;
      continue;
    }

    // Headings (# to ####)
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2];
      if (level <= 2) {
        blocks.push(
          <h3
            key={`h-${i}`}
            className="font-display text-base sm:text-lg font-bold text-stone-950 dark:text-zinc-50 mt-5 mb-2 first:mt-0"
          >
            {renderInline(text, `h-${i}`)}
          </h3>
        );
      } else {
        blocks.push(
          <h4
            key={`h-${i}`}
            className="font-display text-sm sm:text-[15px] font-semibold text-stone-900 dark:text-zinc-100 mt-4 mb-1.5 first:mt-0"
          >
            {renderInline(text, `h-${i}`)}
          </h4>
        );
      }
      i++;
      continue;
    }

    // Blockquote (> ...)
    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      const startIdx = i;
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push(
        <blockquote
          key={`bq-${startIdx}`}
          className="my-3 pl-3.5 border-l-2 border-stone-300 dark:border-zinc-700 text-sm text-stone-600 dark:text-zinc-400 leading-relaxed space-y-1"
        >
          {quoteLines
            .filter((l) => l.length > 0)
            .map((line, idx) => (
              <p key={idx}>{renderInline(line, `bq-${startIdx}-${idx}`)}</p>
            ))}
        </blockquote>
      );
      continue;
    }

    // Markdown table
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const tableStart = i;
      const headers = splitTableRow(trimmed);
      const alignments = parseTableAlignments(lines[i + 1]);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim() !== '') {
        rows.push(splitTableRow(lines[i]));
        i++;
      }

      const alignClass = (idx: number) => {
        const a = alignments[idx];
        if (a === 'right') return 'text-right';
        if (a === 'center') return 'text-center';
        return 'text-left';
      };

      blocks.push(
        <div
          key={`tbl-${tableStart}`}
          className="my-3.5 overflow-x-auto rounded-xl border border-stone-200 dark:border-white/[0.08]"
        >
          <table className="w-full text-left border-collapse text-xs sm:text-[13px]">
            <thead>
              <tr className="border-b border-stone-200 dark:border-white/[0.08] bg-stone-50 dark:bg-[#06080D]/80">
                {headers.map((h, hIdx) => (
                  <th
                    key={hIdx}
                    className={`py-2 px-3 font-semibold text-stone-700 dark:text-zinc-300 whitespace-nowrap ${alignClass(
                      hIdx
                    )}`}
                  >
                    {renderInline(h, `th-${tableStart}-${hIdx}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-200/80 dark:divide-white/[0.08]">
              {rows.map((r, rIdx) => (
                <tr key={rIdx} className="hover:bg-stone-50/70 dark:hover:bg-white/[0.02]">
                  {headers.map((_, cIdx) => (
                    <td
                      key={cIdx}
                      className={`py-2 px-3 text-stone-800 dark:text-zinc-200 tabular-nums align-top ${alignClass(
                        cIdx
                      )}`}
                    >
                      {renderInline(r[cIdx] ?? '', `td-${tableStart}-${rIdx}-${cIdx}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // Unordered list (tolerates single blank line between items)
    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      const startIdx = i;
      while (i < lines.length) {
        const curTrim = lines[i].trim();
        if (/^[-*•]\s+/.test(curTrim)) {
          items.push(curTrim.replace(/^[-*•]\s+/, ''));
          i++;
        } else if (
          curTrim === '' &&
          i + 1 < lines.length &&
          /^[-*•]\s+/.test(lines[i + 1].trim())
        ) {
          i++;
        } else {
          break;
        }
      }
      blocks.push(
        <ul
          key={`ul-${startIdx}`}
          className="my-2.5 space-y-1.5 pl-4 list-disc marker:text-stone-400 dark:marker:text-zinc-500 text-sm sm:text-[15px] leading-relaxed text-stone-800 dark:text-zinc-200"
        >
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, `ul-${startIdx}-${idx}`)}</li>
          ))}
        </ul>
      );
      continue;
    }

    // Ordered list (preserves start number and tolerates single blank line between items)
    const orderedStartMatch = trimmed.match(/^(\d+)[.)]\s+/);
    if (orderedStartMatch) {
      const startNum = Number(orderedStartMatch[1]) || 1;
      const items: string[] = [];
      const startIdx = i;
      while (i < lines.length) {
        const curTrim = lines[i].trim();
        if (/^\d+[.)]\s+/.test(curTrim)) {
          items.push(curTrim.replace(/^\d+[.)]\s+/, ''));
          i++;
        } else if (
          curTrim === '' &&
          i + 1 < lines.length &&
          /^\d+[.)]\s+/.test(lines[i + 1].trim())
        ) {
          i++;
        } else {
          break;
        }
      }
      blocks.push(
        <ol
          key={`ol-${startIdx}`}
          start={startNum}
          className="my-2.5 space-y-1.5 pl-5 list-decimal marker:font-mono marker:text-stone-500 dark:marker:text-zinc-400 text-sm sm:text-[15px] leading-relaxed text-stone-800 dark:text-zinc-200"
        >
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, `ol-${startIdx}-${idx}`)}</li>
          ))}
        </ol>
      );
      continue;
    }

    // Paragraph (join contiguous plain lines)
    const paraLines: string[] = [trimmed];
    const startIdx = i;
    i++;
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^(#{1,4}\s+|[-*•]\s+|\d+[.)]\s+|-{3,}|\*{3,}|_{3,}|>\s?|```)/.test(lines[i].trim()) &&
      !(lines[i].trim().includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }

    blocks.push(
      <p
        key={`p-${startIdx}`}
        className="my-2.5 first:mt-0 last:mb-0 text-sm sm:text-[15px] leading-[1.65] text-stone-800 dark:text-zinc-200"
      >
        {renderInline(paraLines.join(' '), `p-${startIdx}`)}
      </p>
    );
  }

  return <div className="min-w-0 break-words">{blocks}</div>;
}
