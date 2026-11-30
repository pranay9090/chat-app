import multer from 'multer';

// allowed image, audio, and document mimetypes
export const ALLOWED_UPLOAD_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/mpeg',
  'audio/wav',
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

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    // ignore codec params such as ";codecs=opus"
    const baseType = (file.mimetype || '').split(';')[0];
    if (ALLOWED_UPLOAD_TYPES.includes(baseType)) {
      cb(null, true);
    } else {
      cb(new Error('File type not allowed'));
    }
  },
});

// parse single "file" field in memory and return clean 400 errors
export const handleUpload = (req, res, next) => {
  upload.single('file')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ message: 'File is too large (max 10 MB)' });
      }
      return res.status(400).json({ message: err.message || 'Upload failed' });
    }
    next();
  });
};
