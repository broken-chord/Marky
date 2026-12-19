// Single source of truth for Marky desktop identity & supported file types.

const APP_NAME = 'Marky';
const PACKAGE_NAME = 'marky';
const APP_USER_MODEL_ID = 'Marky.Editor';
const LEGACY_APP_NAME = 'Markora';
const PROTOCOL_SCHEME = 'marky-local';
const LEGACY_PROTOCOL_SCHEME = 'markora-local';

const MARKDOWN_EXTENSIONS = ['md', 'markdown', 'mdown', 'mkd', 'mkdn'];
const DOCUMENT_EXTENSIONS = [...MARKDOWN_EXTENSIONS, 'txt'];
const MARKDOWN_EXT_RE = /\.(md|markdown|mdown|mkd|mkdn)$/i;
const DOCUMENT_EXT_RE = /\.(md|markdown|mdown|mkd|mkdn|txt)$/i;

const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif', 'jfif', 'apng'];
const IMAGE_TYPES = new Map(Object.entries({
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif',
  jfif: 'image/jpeg',
  apng: 'image/apng'
}));

const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_EXPORT_IMAGE_BYTES = 15 * 1024 * 1024;

module.exports = {
  APP_NAME,
  PACKAGE_NAME,
  APP_USER_MODEL_ID,
  LEGACY_APP_NAME,
  PROTOCOL_SCHEME,
  LEGACY_PROTOCOL_SCHEME,
  MARKDOWN_EXTENSIONS,
  DOCUMENT_EXTENSIONS,
  MARKDOWN_EXT_RE,
  DOCUMENT_EXT_RE,
  IMAGE_EXTENSIONS,
  IMAGE_TYPES,
  MAX_DOCUMENT_BYTES,
  MAX_IMAGE_BYTES,
  MAX_EXPORT_IMAGE_BYTES
};
