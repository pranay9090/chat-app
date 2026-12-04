import { useState, useEffect, useRef } from 'react';
import {
  X,
  Camera,
  Image as ImageIcon,
  Trash2,
  Pencil,
  Phone,
  Mail,
  Copy,
  Check,
  Moon,
  Sun,
  Monitor,
  ChevronDown,
  Lock,
  Bell,
} from 'lucide-react';
import api from '../api/api';
import { useCopyFeedback } from '../hooks/useCopyFeedback';
import Avatar from './Avatar';
import ConfirmModal from './ConfirmModal';
import ChangePasswordModal from './ChangePasswordModal';
import { resizeImage } from '../utils/imageHelpers';
import {
  getPushStatus,
  registerPushSubscription,
  unsubscribePush,
  setPushPreference,
} from '../utils/pushNotifications';
import './MyProfileModal.css';

const DEFAULT_ABOUT = 'Hey there! I am using Chat App';

// Modal for viewing and editing current user's profile
function MyProfileModal({
  user,
  theme = 'dark',
  onChangeTheme,
  blockedIds = [],
  onUnblock,
  onClose,
  onUserChange,
  onNotify,
}) {
  const [editingName, setEditingName] = useState(false);
  const [nameInput, setNameInput] = useState(user?.name || '');
  const [editingAbout, setEditingAbout] = useState(false);
  const [aboutInput, setAboutInput] = useState(user?.about || DEFAULT_ABOUT);
  const [saving, setSaving] = useState(false);
  const [photoMenuOpen, setPhotoMenuOpen] = useState(false);
  const [showRemoveConfirm, setShowRemoveConfirm] = useState(false);
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);
  const [blockedOpen, setBlockedOpen] = useState(false);
  const [blockedList, setBlockedList] = useState([]);
  const [loadingBlocked, setLoadingBlocked] = useState(false);
  const [warningMessage, setWarningMessage] = useState('');
  const [pushStatus, setPushStatus] = useState('off');
  const [pushBusy, setPushBusy] = useState(false);
  const { copiedField, handleCopy } = useCopyFeedback();
  const fileInputRef = useRef(null);

  // Close photo menu, warning, or modal on Escape
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (changePasswordOpen) return;
        if (warningMessage) {
          setWarningMessage('');
        } else if (photoMenuOpen) {
          setPhotoMenuOpen(false);
        } else if (!showRemoveConfirm) {
          onClose?.();
        }
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose, photoMenuOpen, showRemoveConfirm, warningMessage, changePasswordOpen]);

  // Close photo dropdown on outside click
  useEffect(() => {
    if (!photoMenuOpen) return;
    const handleDocClick = () => setPhotoMenuOpen(false);
    document.addEventListener('click', handleDocClick, { once: true });
    return () => document.removeEventListener('click', handleDocClick);
  }, [photoMenuOpen]);

  // Load current push notification status
  useEffect(() => {
    let active = true;
    getPushStatus(user?._id).then((status) => {
      if (active) setPushStatus(status);
    });
    return () => {
      active = false;
    };
  }, [user?._id]);

  if (!user) return null;

  // Handle photo file selection, size check, resize, and upload
  const handleFileChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 5 * 1024 * 1024) {
      setWarningMessage('Image must be 5MB or smaller');
      e.target.value = '';
      return;
    }

    try {
      setSaving(true);
      const avatar = await resizeImage(file);
      const res = await api.put('/users/me/avatar', { avatar });
      onUserChange?.(res.data);
    } catch (error) {
      setWarningMessage(error.response?.data?.message || 'Something went wrong');
    } finally {
      setSaving(false);
      e.target.value = '';
    }
  };

  // Remove profile photo after modal confirmation
  const confirmRemovePhoto = async () => {
    setShowRemoveConfirm(false);
    try {
      setSaving(true);
      const res = await api.put('/users/me/avatar', { avatar: '' });
      onUserChange?.(res.data);
    } catch (error) {
      setWarningMessage(error.response?.data?.message || 'Something went wrong');
    } finally {
      setSaving(false);
    }
  };

  // Save updated user name
  const handleSaveName = async (e) => {
    e.preventDefault();
    if (!nameInput.trim() || saving) return;

    try {
      setSaving(true);
      const res = await api.put('/users/me', { name: nameInput.trim() });
      onUserChange?.(res.data);
      setEditingName(false);
    } catch (error) {
      setWarningMessage(error.response?.data?.message || 'Something went wrong');
    } finally {
      setSaving(false);
    }
  };

  // Save updated about bio
  const handleSaveAbout = async (e) => {
    e.preventDefault();
    if (saving) return;

    try {
      setSaving(true);
      const res = await api.put('/users/me/about', { about: aboutInput });
      onUserChange?.(res.data);
      setEditingAbout(false);
    } catch (error) {
      setWarningMessage(error.response?.data?.message || 'Something went wrong');
    } finally {
      setSaving(false);
    }
  };

  // Toggle and load blocked users list when expanded
  const handleToggleBlocked = async () => {
    const nextOpen = !blockedOpen;
    setBlockedOpen(nextOpen);
    if (!nextOpen) return;

    try {
      setLoadingBlocked(true);
      const res = await api.get('/users/blocked');
      setBlockedList(Array.isArray(res.data) ? res.data : []);
    } catch (error) {
      setWarningMessage(error.response?.data?.message || 'Something went wrong');
    } finally {
      setLoadingBlocked(false);
    }
  };

  // Toggle background push notifications for this browser/device
  const handleTogglePush = async () => {
    if (pushBusy || pushStatus === 'unsupported' || pushStatus === 'blocked') return;

    const userId = user?._id;
    const turningOn = pushStatus !== 'on';
    setPushBusy(true);
    try {
      if (turningOn) {
        const result = await registerPushSubscription();
        if (result.status === 'denied') {
          setPushPreference(userId, false);
          setPushStatus(await getPushStatus(userId));
          const msg = 'Notification permission denied. Enable notifications in browser settings.';
          if (onNotify) {
            onNotify(msg, 'error');
          } else {
            setWarningMessage(msg);
          }
          return;
        }
        if (result.status === 'subscribed') {
          setPushPreference(userId, true);
          setPushStatus('on');
        }
      } else {
        await unsubscribePush();
        setPushPreference(userId, false);
        setPushStatus('off');
      }
    } catch (error) {
      if (turningOn) {
        setPushPreference(userId, false);
      }
      setPushStatus(await getPushStatus(userId));
      const msg = error.response?.data?.message || 'Failed to update notification settings';
      if (onNotify) {
        onNotify(msg, 'error');
      } else {
        setWarningMessage(msg);
      }
    } finally {
      setPushBusy(false);
    }
  };

  const pushStatusLabel =
    pushStatus === 'on'
      ? 'On'
      : pushStatus === 'blocked'
        ? 'Blocked in browser'
        : pushStatus === 'unsupported'
          ? 'Unsupported'
          : 'Off';

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card modal-card-profile"
        role="dialog"
        aria-modal="true"
        aria-label="My Profile"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h3 className="modal-title">My Profile</h3>
          <button
            type="button"
            className="modal-close-btn"
            onClick={onClose}
            aria-label="Close dialog"
          >
            <X size={18} strokeWidth={1.75} />
          </button>
        </div>

        <div className="my-profile-body">
          {/* Big avatar with camera menu button */}
          <div className="my-profile-avatar-wrap">
            <Avatar
              name={user.name}
              src={user.avatar}
              seed={user._id || user.name}
              size={120}
            />
            <button
              type="button"
              className="avatar-camera-btn"
              onClick={(e) => {
                e.stopPropagation();
                setPhotoMenuOpen((prev) => !prev);
              }}
              disabled={saving}
              title="Photo options"
              aria-label="Photo options"
            >
              <Camera size={16} strokeWidth={1.75} />
            </button>

            {photoMenuOpen && (
              <div
                className="photo-menu-dropdown"
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  className="photo-menu-item"
                  onClick={() => {
                    setPhotoMenuOpen(false);
                    fileInputRef.current?.click();
                  }}
                >
                  <ImageIcon size={15} strokeWidth={1.75} />
                  <span>{user.avatar ? 'Change profile photo' : 'Add profile photo'}</span>
                </button>

                {user.avatar && (
                  <button
                    type="button"
                    className="photo-menu-item photo-menu-danger"
                    onClick={() => {
                      setPhotoMenuOpen(false);
                      setShowRemoveConfirm(true);
                    }}
                  >
                    <Trash2 size={15} strokeWidth={1.75} />
                    <span>Remove profile photo</span>
                  </button>
                )}
              </div>
            )}

            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={handleFileChange}
              hidden
            />
          </div>

          {saving && <span className="my-profile-saving">Saving...</span>}

          {editingName ? (
            <form className="my-profile-name-form" onSubmit={handleSaveName}>
              <input
                type="text"
                className="modal-input my-profile-name-input"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                maxLength={40}
                autoFocus
              />
              <button
                type="submit"
                className="modal-btn-primary"
                disabled={!nameInput.trim() || saving}
              >
                Save
              </button>
              <button
                type="button"
                className="modal-btn-secondary"
                onClick={() => setEditingName(false)}
                disabled={saving}
              >
                Cancel
              </button>
            </form>
          ) : (
            <div className="my-profile-name-row">
              <span className="my-profile-name">{user.name}</span>
              <button
                type="button"
                className="my-profile-edit-btn"
                onClick={() => {
                  setNameInput(user.name || '');
                  setEditingName(true);
                }}
                disabled={saving}
                title="Edit name"
                aria-label="Edit name"
              >
                <Pencil size={14} strokeWidth={1.75} />
              </button>
            </div>
          )}

          {/* About bio row */}
          <div className="my-profile-about-section">
            {editingAbout ? (
              <form className="my-profile-about-form" onSubmit={handleSaveAbout}>
                <textarea
                  rows={2}
                  maxLength={140}
                  className="modal-input my-profile-about-textarea"
                  value={aboutInput}
                  onChange={(e) => setAboutInput(e.target.value)}
                  autoFocus
                />
                <div className="my-profile-about-actions">
                  <span className="my-profile-char-count">{aboutInput.length}/140</span>
                  <div className="my-profile-about-btns">
                    <button
                      type="button"
                      className="modal-btn-secondary"
                      onClick={() => setEditingAbout(false)}
                      disabled={saving}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="modal-btn-primary"
                      disabled={saving}
                    >
                      Save
                    </button>
                  </div>
                </div>
              </form>
            ) : (
              <div className="my-profile-about-row">
                <div className="my-profile-about-copy">
                  <span className="my-profile-about-label">About</span>
                  <span className="my-profile-about-text">{user.about || DEFAULT_ABOUT}</span>
                </div>
                <button
                  type="button"
                  className="my-profile-edit-btn"
                  onClick={() => {
                    setAboutInput(user.about || DEFAULT_ABOUT);
                    setEditingAbout(true);
                  }}
                  disabled={saving}
                  title="Edit about"
                  aria-label="Edit about"
                >
                  <Pencil size={14} strokeWidth={1.75} />
                </button>
              </div>
            )}
          </div>

          <div className="my-profile-info-list">
            <div className="my-profile-info-row">
              <span className="my-info-icon" aria-hidden="true">
                <Phone size={15} strokeWidth={1.75} />
              </span>
              <span className="my-info-value">{user.phone || '—'}</span>
              <button
                type="button"
                className="my-copy-btn"
                onClick={() => handleCopy('phone', user.phone)}
                title="Copy phone"
                aria-label="Copy phone"
              >
                {copiedField === 'phone' ? (
                  <Check size={15} strokeWidth={2} />
                ) : (
                  <Copy size={15} strokeWidth={1.75} />
                )}
              </button>
            </div>

            <div className="my-profile-info-row">
              <span className="my-info-icon" aria-hidden="true">
                <Mail size={15} strokeWidth={1.75} />
              </span>
              <span className="my-info-value">{user.email || '—'}</span>
              <button
                type="button"
                className="my-copy-btn"
                onClick={() => handleCopy('email', user.email)}
                title="Copy email"
                aria-label="Copy email"
              >
                {copiedField === 'email' ? (
                  <Check size={15} strokeWidth={2} />
                ) : (
                  <Copy size={15} strokeWidth={1.75} />
                )}
              </button>
            </div>
          </div>

          {onChangeTheme && (
            <div className="my-profile-theme-box">
              <span className="my-profile-theme-label">Appearance</span>
              <div className="my-profile-theme-group" role="group" aria-label="Appearance theme">
                {[
                  { id: 'dark', label: 'Dark', Icon: Moon },
                  { id: 'light', label: 'Light', Icon: Sun },
                  { id: 'system', label: 'System', Icon: Monitor },
                ].map(({ id, label, Icon }) => (
                  <button
                    key={id}
                    type="button"
                    className={`my-theme-pill ${theme === id ? 'is-active' : ''}`}
                    onClick={() => onChangeTheme(id)}
                  >
                    <Icon size={13} strokeWidth={1.75} />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="my-profile-push-box">
            <div className="my-profile-push-copy">
              <span className="my-profile-push-title">
                <Bell size={14} strokeWidth={1.75} aria-hidden="true" />
                <span>Notifications</span>
              </span>
              <span className="my-profile-push-status">{pushStatusLabel}</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={pushStatus === 'on'}
              aria-label="Push notifications"
              className={`my-push-switch ${pushStatus === 'on' ? 'is-on' : ''}`}
              onClick={handleTogglePush}
              disabled={pushBusy || pushStatus === 'unsupported' || pushStatus === 'blocked'}
            >
              <span className="my-push-switch-thumb" />
            </button>
          </div>

          <button
            type="button"
            className="my-profile-password-btn"
            onClick={() => setChangePasswordOpen(true)}
          >
            <Lock size={14} strokeWidth={1.75} />
            <span>Change password</span>
          </button>

          {/* Collapsible blocked users section */}
          <div className="my-profile-blocked-section">
            <button
              type="button"
              className="my-profile-blocked-toggle"
              onClick={handleToggleBlocked}
              aria-expanded={blockedOpen}
            >
              <span>Blocked users ({blockedIds.length})</span>
              <ChevronDown
                size={15}
                strokeWidth={1.75}
                className={`my-profile-blocked-chevron ${blockedOpen ? 'is-open' : ''}`}
              />
            </button>

            {blockedOpen && (
              <div className="my-profile-blocked-list">
                {loadingBlocked ? (
                  <p className="my-profile-blocked-empty">Loading...</p>
                ) : blockedList.filter((u) => blockedIds.includes((u._id || u)?.toString())).length === 0 ? (
                  <p className="my-profile-blocked-empty">No blocked users</p>
                ) : (
                  blockedList
                    .filter((u) => blockedIds.includes((u._id || u)?.toString()))
                    .map((u) => (
                      <div key={u._id} className="my-profile-blocked-row">
                        <div className="my-profile-blocked-user">
                          <Avatar name={u.name} src={u.avatar} seed={u._id || u.name} size={30} />
                          <span className="my-profile-blocked-name">{u.name}</span>
                        </div>
                        <button
                          type="button"
                          className="my-profile-unblock-btn"
                          onClick={() => onUnblock?.(u._id)}
                        >
                          Unblock
                        </button>
                      </div>
                    ))
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Change Password Modal */}
      {changePasswordOpen && (
        <ChangePasswordModal
          isOpen={changePasswordOpen}
          userEmail={user.email}
          onClose={() => setChangePasswordOpen(false)}
        />
      )}

      {/* Remove Photo Confirmation Modal */}
      <ConfirmModal
        isOpen={showRemoveConfirm}
        title="Remove photo"
        message="Remove your profile photo?"
        confirmText="Remove"
        onCancel={() => setShowRemoveConfirm(false)}
        onConfirm={confirmRemovePhoto}
      />

      {/* Warning Popup Modal */}
      <ConfirmModal
        isOpen={Boolean(warningMessage)}
        title="Warning"
        message={warningMessage}
        confirmText="OK"
        hideCancel={true}
        variant="primary"
        onCancel={() => setWarningMessage('')}
        onConfirm={() => setWarningMessage('')}
      />
    </div>
  );
}

export default MyProfileModal;
