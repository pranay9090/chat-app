import { getAvatarTone } from '../utils/avatarHelpers';
import './Avatar.css';

// Avatar component with deterministic colors, optional photo src, and online dot
function Avatar({ name, src, seed, size = 40, isOnline = false, isGroup = false }) {
  const initial = name && name.trim().length > 0 ? name.trim().charAt(0).toUpperCase() : '?';
  const label = name || (isGroup ? 'Group' : 'User');
  const tone = getAvatarTone(seed || name);

  return (
    <div
      className="custom-avatar-wrapper"
      style={{
        width: `${size}px`,
        height: `${size}px`,
      }}
    >
      {src ? (
        <img
          src={src}
          alt={label}
          title={label}
          className="custom-avatar-img"
          style={{
            width: `${size}px`,
            height: `${size}px`,
          }}
        />
      ) : (
        <div
          className={`custom-avatar ${isGroup ? 'group-avatar' : ''}`}
          style={{
            width: `${size}px`,
            height: `${size}px`,
            fontSize: `${Math.round(size * 0.42)}px`,
            backgroundColor: tone.bg,
            color: tone.fg,
          }}
          title={label}
        >
          {initial}
        </div>
      )}

      {!isGroup && isOnline && <span className="avatar-online-badge" />}
    </div>
  );
}

export default Avatar;
