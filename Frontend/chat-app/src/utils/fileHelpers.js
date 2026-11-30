// Allowed image and document mimetypes (matching backend uploadMiddleware)
export const ALLOWED_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/plain',
  'text/csv',
  'application/zip',
  'application/x-zip-compressed',
];

export const MAX_SIZE = 10 * 1024 * 1024;

// Validate selected file type and 10 MB size limit
export const validateFile = (file) => {
  if (!file) return 'No file selected';
  if (!ALLOWED_TYPES.includes(file.type)) {
    return 'File type not supported';
  }
  if (file.size > MAX_SIZE) {
    return 'File is too large (max 10 MB)';
  }
  return '';
};

// Format byte size into readable KB or MB string
export const formatFileSize = (bytes = 0) => {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

// Map file extension to uppercase label (max 4 chars) and muted flat color
export const getFileLabel = (name = '') => {
  const parts = name.split('.');
  const rawExt = parts.length > 1 ? parts.pop().toUpperCase() : 'FILE';
  const label = rawExt.slice(0, 4) || 'FILE';

  let color = '#7F8AAB';
  if (rawExt === 'PDF') color = '#A8605F';
  else if (rawExt === 'DOC' || rawExt === 'DOCX') color = '#5F78A8';
  else if (rawExt === 'XLS' || rawExt === 'XLSX' || rawExt === 'CSV') color = '#5F9A78';
  else if (rawExt === 'PPT' || rawExt === 'PPTX') color = '#A8785F';
  else if (rawExt === 'ZIP') color = '#8A7BA8';

  return { label, color };
};

// Build sidebar/reply/notification preview text for messages with attachments
export const getAttachmentPreview = (message) => {
  if (!message) return '';
  if (!message.attachment) return message.text || '';

  if (message.attachment.kind === 'image') {
    const caption = message.text?.trim();
    return caption ? `📷 ${caption}` : '📷 Photo';
  }
  return `📄 ${message.attachment.name || 'File'}`;
};

// Upload a file to POST /api/upload with 0-100 progress callback
export const uploadAttachment = async (file, onProgress) => {
  const { default: api } = await import('../api/api');
  const formData = new FormData();
  formData.append('file', file);

  const response = await api.post('/upload', formData, {
    onUploadProgress: (event) => {
      if (event.total && typeof onProgress === 'function') {
        const percent = Math.min(100, Math.round((event.loaded * 100) / event.total));
        onProgress(percent);
      }
    },
  });

  return response.data;
};
