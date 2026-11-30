// Validate avatar raster base64 data URL (JPEG/PNG/WebP) or empty string
export const isValidAvatar = (avatar) => {
  if (avatar === '') return true;
  if (typeof avatar !== 'string' || avatar.length >= 100000) return false;
  return (
    avatar.startsWith('data:image/jpeg;base64,') ||
    avatar.startsWith('data:image/png;base64,') ||
    avatar.startsWith('data:image/webp;base64,')
  );
};
