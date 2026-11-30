import { getCloudinary } from '../config/cloudinary.js';

// upload image or file buffer directly to Cloudinary
export const uploadFile = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: 'No file received' });
    }

    const baseType = (req.file.mimetype || '').split(';')[0];
    const isImage = baseType.startsWith('image/');
    const isAudio = baseType.startsWith('audio/');
    const kind = isImage ? 'image' : isAudio ? 'audio' : 'file';
    const options = {
      folder: 'chat-app',
      resource_type: isImage ? 'image' : isAudio ? 'video' : 'raw',
    };

    // keep original filename for raw document downloads
    if (!isImage && !isAudio) {
      const safeName = req.file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
      options.public_id = `${Date.now()}-${safeName}`;
    }

    const result = await new Promise((resolve, reject) => {
      const stream = getCloudinary().uploader.upload_stream(options, (err, uploaded) => {
        if (err) reject(err);
        else resolve(uploaded);
      });
      stream.end(req.file.buffer);
    });

    return res.status(200).json({
      url: result.secure_url,
      publicId: result.public_id,
      resourceType: result.resource_type,
      kind,
      name: req.file.originalname,
      size: req.file.size,
      mimeType: baseType,
      width: result.width || 0,
      height: result.height || 0,
    });
  } catch (error) {
    console.error('Upload error:', error.message);
    return res.status(500).json({ message: 'Failed to upload file' });
  }
};
