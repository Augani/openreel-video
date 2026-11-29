const mediaFormats: Record<string, string> = {
  'video/webm': 'webm', 'video/mp4': 'mp4', 'video/quicktime': 'mov',
  'audio/webm': 'webm', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a',
  'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/ogg': 'ogg',
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
};

/** Use one name for storage, metadata and the attachment served to the browser. */
export function sharedFile(filename = '', mime = '') {
  const type = mime.split(';')[0].trim().toLowerCase();
  const extension = Object.hasOwn(mediaFormats, type) ? mediaFormats[type] : 'bin';
  const leaf = filename.split(/[\\/]/).pop() ?? '';
  const stem = leaf.replace(/\.[^.]*$/, '').normalize('NFKD')
    .replace(/[^A-Za-z0-9 _-]/g, '').trim().slice(0, 90).trim();
  const safeStem = /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(stem) ? 'share-' + stem : stem;
  return { name: (safeStem || 'share') + '.' + extension, type: extension === 'bin' ? 'application/octet-stream' : type };
}
