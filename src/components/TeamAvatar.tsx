import { useState } from 'react';

interface TeamAvatarProps {
  name: string;
  logo?: string | null;
  abbr?: string | null;
  size?: 'sm' | 'md';
}

function initialsOf(name: string, abbr?: string | null): string {
  if (abbr && abbr.trim().length <= 4) return abbr.trim().toUpperCase();
  const words = name
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return '?';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[words.length - 1][0]).toUpperCase();
}

export function TeamAvatar({ name, logo, abbr, size = 'sm' }: TeamAvatarProps) {
  const [failed, setFailed] = useState(false);
  const dim = size === 'md' ? 'w-9 h-9 text-xs' : 'w-5 h-5 text-[10px]';

  if (logo && !failed) {
    return (
      <img
        src={logo}
        alt={`${name} emblem`}
        referrerPolicy="no-referrer"
        loading="lazy"
        onError={() => setFailed(true)}
        className={`${dim} object-contain shrink-0`}
      />
    );
  }

  return (
    <span
      aria-hidden="true"
      className={`${dim} inline-flex items-center justify-center rounded-md bg-stone-200/80 dark:bg-[#0E131F] dark:border dark:border-white/[0.1] text-stone-700 dark:text-zinc-200 font-mono font-medium shrink-0 select-none`}
    >
      {initialsOf(name, abbr)}
    </span>
  );
}
