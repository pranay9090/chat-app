import { useState, useEffect } from 'react';
import { Image as ImageIcon, FileText, Download } from 'lucide-react';
import api from '../api/api';
import ImageLightbox from './ImageLightbox';
import { formatFileSize, getFileLabel } from '../utils/fileHelpers';
import { formatSearchTime } from '../utils/chatHelpers';
import './SharedMediaSection.css';

// Shared Photos and Files browser for GroupInfoModal and UserProfileModal
function SharedMediaSection({
  conversationId,
  currentUserId,
  onNotify,
  onLightboxChange,
}) {
  const [activeTab, setActiveTab] = useState('image');
  const [tabData, setTabData] = useState({
    image: { items: [], loaded: false, hasMore: false, loadingMore: false },
    file: { items: [], loaded: false, hasMore: false, loadingMore: false },
  });
  const [lightboxIdx, setLightboxIdx] = useState(null);

  // Sync lightbox open state with parent modal Escape handling
  const openLightbox = (idx) => {
    setLightboxIdx(idx);
    onLightboxChange?.(true);
  };

  const closeLightbox = () => {
    setLightboxIdx(null);
    onLightboxChange?.(false);
  };

  // Fetch initial page for a tab the first time it is opened
  useEffect(() => {
    if (!conversationId) return;
    if (tabData[activeTab].loaded) return;

    let active = true;
    const fetchInitial = async () => {
      try {
        const res = await api.get(
          `/messages/${conversationId}/media?kind=${activeTab}`
        );
        if (!active) return;
        const list = Array.isArray(res.data) ? res.data : [];
        setTabData((prev) => ({
          ...prev,
          [activeTab]: {
            items: list,
            loaded: true,
            hasMore: list.length === 30,
            loadingMore: false,
          },
        }));
      } catch (error) {
        if (!active) return;
        onNotify?.(error.response?.data?.message || 'Failed to load shared media');
        setTabData((prev) => ({
          ...prev,
          [activeTab]: {
            ...prev[activeTab],
            loaded: true,
            hasMore: false,
            loadingMore: false,
          },
        }));
      }
    };

    fetchInitial();
    return () => {
      active = false;
    };
  }, [conversationId, activeTab, tabData, onNotify]);

  if (!conversationId) return null;

  const current = tabData[activeTab];

  // Load next page of 30 items using last item's createdAt cursor
  const handleLoadMore = async () => {
    if (!current.hasMore || current.loadingMore || current.items.length === 0) return;
    const before = current.items[current.items.length - 1].createdAt;

    setTabData((prev) => ({
      ...prev,
      [activeTab]: { ...prev[activeTab], loadingMore: true },
    }));

    try {
      const res = await api.get(
        `/messages/${conversationId}/media?kind=${activeTab}&before=${encodeURIComponent(before)}`
      );
      const older = Array.isArray(res.data) ? res.data : [];
      setTabData((prev) => {
        const existingIds = new Set(prev[activeTab].items.map((m) => m._id?.toString()));
        const fresh = older.filter((m) => !existingIds.has(m._id?.toString()));
        return {
          ...prev,
          [activeTab]: {
            items: [...prev[activeTab].items, ...fresh],
            loaded: true,
            hasMore: older.length === 30,
            loadingMore: false,
          },
        };
      });
    } catch (error) {
      onNotify?.(error.response?.data?.message || 'Failed to load more');
      setTabData((prev) => ({
        ...prev,
        [activeTab]: { ...prev[activeTab], loadingMore: false },
      }));
    }
  };

  return (
    <section className="shared-media-section">
      <div className="shared-media-header">
        <span className="shared-media-title">Media &amp; files</span>
        <div className="shared-media-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'image'}
            className={`shared-media-tab ${activeTab === 'image' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('image')}
          >
            <ImageIcon size={13} strokeWidth={1.75} />
            <span>Photos</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'file'}
            className={`shared-media-tab ${activeTab === 'file' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('file')}
          >
            <FileText size={13} strokeWidth={1.75} />
            <span>Files</span>
          </button>
        </div>
      </div>

      {!current.loaded ? (
        activeTab === 'image' ? (
          <div className="shared-photos-grid" aria-label="Loading photos">
            {[0, 1, 2].map((idx) => (
              <span key={idx} className="shared-photo-skeleton skeleton-shimmer" />
            ))}
          </div>
        ) : (
          <div className="shared-files-list" aria-label="Loading files">
            {[0, 1].map((idx) => (
              <span key={idx} className="shared-file-skeleton skeleton-shimmer" />
            ))}
          </div>
        )
      ) : current.items.length === 0 ? (
        <p className="shared-media-empty">
          {activeTab === 'image' ? 'No photos yet' : 'No files yet'}
        </p>
      ) : activeTab === 'image' ? (
        <div className="shared-photos-grid">
          {current.items.map((item, idx) => (
            <button
              key={item._id}
              type="button"
              className="shared-photo-tile"
              onClick={() => openLightbox(idx)}
              aria-label={item.attachment?.name || 'View photo'}
            >
              <img
                src={item.attachment?.url}
                alt={item.attachment?.name || 'Shared photo'}
                loading="lazy"
                className="shared-photo-img"
              />
            </button>
          ))}
        </div>
      ) : (
        <div className="shared-files-list">
          {current.items.map((item) => {
            const att = item.attachment || {};
            const { label, color } = getFileLabel(att.name);
            const senderId = (item.sender?._id || item.sender)?.toString();
            const isMine = Boolean(
              currentUserId && senderId === currentUserId.toString()
            );
            const senderName = isMine ? 'You' : item.sender?.name || 'Member';

            return (
              <a
                key={item._id}
                href={att.url}
                target="_blank"
                rel="noopener noreferrer"
                download={att.name || true}
                className="shared-file-row"
              >
                <span
                  className="shared-file-badge"
                  style={{ backgroundColor: color }}
                >
                  {label}
                </span>
                <div className="shared-file-info">
                  <span className="shared-file-name">{att.name || 'File'}</span>
                  <span className="shared-file-meta">
                    {formatFileSize(att.size)} · {senderName} ·{' '}
                    {formatSearchTime(item.createdAt)}
                  </span>
                </div>
                <Download
                  size={15}
                  strokeWidth={1.75}
                  className="shared-file-download"
                />
              </a>
            );
          })}
        </div>
      )}

      {current.loaded && current.hasMore && (
        <button
          type="button"
          className="shared-media-load-more"
          onClick={handleLoadMore}
          disabled={current.loadingMore}
        >
          {current.loadingMore ? 'Loading...' : 'Load more'}
        </button>
      )}

      {lightboxIdx !== null && (
        <ImageLightbox
          images={tabData.image.items}
          initialIndex={lightboxIdx}
          currentUserId={currentUserId}
          onClose={closeLightbox}
        />
      )}
    </section>
  );
}

export default SharedMediaSection;
