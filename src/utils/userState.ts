export const DEFAULT_USER_STATE = 'AZ';

/**
 * Storage key for explicit user-selected jurisdiction overrides.
 * Bumped to v2 so legacy v1 auto-persisted timezone/fallback values never
 * override the explicit AZ startup default unless the user changes it.
 */
export const STORAGE_KEY_USER_STATE = 'dvk.userState.v2';

export interface UsStateOption {
  code: string;
  label: string;
}

export const US_STATE_OPTIONS: readonly UsStateOption[] = [
  { code: 'AZ', label: 'AZ — Arizona' },
  { code: 'CA', label: 'CA — California' },
  { code: 'NY', label: 'NY — New York' },
  { code: 'NJ', label: 'NJ — New Jersey' },
  { code: 'PA', label: 'PA — Pennsylvania' },
  { code: 'OH', label: 'OH — Ohio' },
  { code: 'MA', label: 'MA — Massachusetts' },
  { code: 'IL', label: 'IL — Illinois' },
  { code: 'VA', label: 'VA — Virginia' },
  { code: 'CO', label: 'CO — Colorado' },
  { code: 'MI', label: 'MI — Michigan' },
  { code: 'FL', label: 'FL — Florida' },
  { code: 'NV', label: 'NV — Nevada' },
  { code: 'MD', label: 'MD — Maryland' },
  { code: 'LA', label: 'LA — Louisiana' },
  { code: 'NC', label: 'NC — North Carolina' },
  { code: 'IN', label: 'IN — Indiana' },
  { code: 'TN', label: 'TN — Tennessee' },
  { code: 'TX', label: 'TX — Texas' },
];

const VALID_USER_STATE_CODES = new Set(US_STATE_OPTIONS.map((opt) => opt.code));

export function normalizeUserState(value?: string | null): string | null {
  if (typeof value !== 'string') return null;
  const upper = value.trim().toUpperCase();
  return VALID_USER_STATE_CODES.has(upper) ? upper : null;
}

function getDefaultStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadInitialUserState(
  storage: Pick<Storage, 'getItem'> | null = getDefaultStorage()
): string {
  try {
    const raw = storage?.getItem(STORAGE_KEY_USER_STATE);
    const normalized = normalizeUserState(raw);
    if (normalized) return normalized;
  } catch {
    // Fallback cleanly to AZ default
  }
  return DEFAULT_USER_STATE;
}

export function persistUserState(
  stateCode: string,
  storage: Pick<Storage, 'setItem'> | null = getDefaultStorage()
): string {
  const normalized = normalizeUserState(stateCode) ?? DEFAULT_USER_STATE;
  try {
    storage?.setItem(STORAGE_KEY_USER_STATE, normalized);
  } catch {
    // Ignore storage errors
  }
  return normalized;
}

export const STORAGE_KEY_SPLASH_VIEW = 'dvk.activeSurface.v1';

export function loadInitialSurfaceView(
  storage: Pick<Storage, 'getItem'> | null = getDefaultStorage()
): 'splash' | 'desk' {
  try {
    const raw = storage?.getItem(STORAGE_KEY_SPLASH_VIEW);
    if (raw === 'desk') return 'desk';
  } catch {
    // Default to Obsidian Splash landing page
  }
  return 'splash';
}

export function persistSurfaceView(
  view: 'splash' | 'desk',
  storage: Pick<Storage, 'setItem'> | null = getDefaultStorage()
): void {
  try {
    storage?.setItem(STORAGE_KEY_SPLASH_VIEW, view);
  } catch {
    // Ignore storage errors
  }
}
