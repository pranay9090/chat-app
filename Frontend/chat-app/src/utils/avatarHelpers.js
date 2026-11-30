const AVATAR_TONES = ['indigo', 'emerald', 'amber', 'rose', 'violet'];

// Deterministic hash mapping user id or name to one of the 5 avatar token pairs
export const getAvatarTone = (seed) => {
  const str = (seed || '?').toString().trim();
  let hash = 0;
  for (let i = 0; i < str.length; i += 1) {
    hash = (hash * 31 + str.charCodeAt(i)) | 0;
  }
  const tone = AVATAR_TONES[Math.abs(hash) % AVATAR_TONES.length];
  return {
    bg: `var(--avatar-${tone}-bg)`,
    fg: `var(--avatar-${tone}-fg)`,
  };
};
