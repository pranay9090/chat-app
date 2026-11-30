import { useState, useEffect } from 'react';
import { X, Download, ChevronLeft, ChevronRight } from 'lucide-react';
import { formatSearchTime } from '../utils/chatHelpers';
import './ImageLightbox.css';

// Fullscreen viewer for chat photos with download and Left/Right navigation
function ImageLightbox({ images = [], initialIndex = 0, currentUserId, onClose }) {
  const [index, setIndex] = useState(() =>
    Math.min(Math.max(initialIndex, 0), Math.max(images.length - 1, 0))
  );

  // Keyboard navigation: Escape closes, Left/Right arrows move between photos
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        onClose?.();
      } else if (e.key === 'ArrowLeft' && images.length > 1) {
        setIndex((prev) => (prev - 1 + images.length) % images.length);
      } else if (e.key === 'ArrowRight' && images.length > 1) {
        setIndex((prev) => (prev + 1) % images.length);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [images.length, onClose]);

  if (!images.length) return null;

  const safeIndex = Math.min(Math.max(index, 0), images.length - 1);
  const current = images[safeIndex];
  const attachment = current?.attachment;
  if (!attachment?.url) return null;

  const senderId = (current.sender?._id || current.sender)?.toString();
  const isMine = Boolean(currentUserId && senderId === currentUserId.toString());
  const senderLabel = isMine ? 'You' : current.sender?.name || 'Member';
  const downloadUrl = attachment.url.replace('/upload/', '/upload/fl_attachment/');

  return (
    <div
      className="image-lightbox-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Image viewer"
      onClick={onClose}
    >
      {/* Top Bar */}
      <div className="image-lightbox-topbar" onClick={(e) => e.stopPropagation()}>
        <div className="lightbox-meta">
          <span className="lightbox-sender">{senderLabel}</span>
          <span className="lightbox-date">{formatSearchTime(current.createdAt)}</span>
        </div>

        <div className="lightbox-actions">
          <a
            href={downloadUrl}
            download={attachment.name || 'photo'}
            target="_blank"
            rel="noopener noreferrer"
            className="lightbox-icon-btn"
            title="Download photo"
            aria-label="Download photo"
          >
            <Download size={18} strokeWidth={1.75} />
          </a>
          <button
            type="button"
            className="lightbox-icon-btn"
            onClick={onClose}
            aria-label="Close image viewer"
          >
            <X size={20} strokeWidth={1.75} />
          </button>
        </div>
      </div>

      {/* Previous Button */}
      {images.length > 1 && (
        <button
          type="button"
          className="lightbox-nav-btn lightbox-prev-btn"
          onClick={(e) => {
            e.stopPropagation();
            setIndex((prev) => (prev - 1 + images.length) % images.length);
          }}
          aria-label="Previous photo"
        >
          <ChevronLeft size={22} strokeWidth={1.75} />
        </button>
      )}

      {/* Centered Image */}
      <img
        src={attachment.url}
        alt={attachment.name || 'Chat photo'}
        className="image-lightbox-img"
        onClick={(e) => e.stopPropagation()}
      />

      {/* Next Button */}
      {images.length > 1 && (
        <button
          type="button"
          className="lightbox-nav-btn lightbox-next-btn"
          onClick={(e) => {
            e.stopPropagation();
            setIndex((prev) => (prev + 1) % images.length);
          }}
          aria-label="Next photo"
        >
          <ChevronRight size={22} strokeWidth={1.75} />
        </button>
      )}

      {/* Counter */}
      {images.length > 1 && (
        <div className="lightbox-counter" onClick={(e) => e.stopPropagation()}>
          {safeIndex + 1} / {images.length}
        </div>
      )}
    </div>
  );
}

export default ImageLightbox;
