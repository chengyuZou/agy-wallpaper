// Header carrying the URI-encoded filename for raw binary wallpaper uploads (shared by server and UI).
export const UPLOAD_FILENAME_HEADER = 'X-Filename';

// Response headers carrying decoded .tex texture metadata for the WebGL2 scene renderer.
export const TEX_KIND_HEADER = 'X-Tex-Kind';
export const TEX_FORMAT_HEADER = 'X-Tex-Format';
export const TEX_WIDTH_HEADER = 'X-Tex-Width';
export const TEX_HEIGHT_HEADER = 'X-Tex-Height';
export const TEX_IMAGE_WIDTH_HEADER = 'X-Tex-Image-Width';
export const TEX_IMAGE_HEIGHT_HEADER = 'X-Tex-Image-Height';
export const TEX_FLAGS_HEADER = 'X-Tex-Flags';

export const TEX_EXPOSED_HEADERS: readonly string[] = [
  TEX_KIND_HEADER,
  TEX_FORMAT_HEADER,
  TEX_WIDTH_HEADER,
  TEX_HEIGHT_HEADER,
  TEX_IMAGE_WIDTH_HEADER,
  TEX_IMAGE_HEIGHT_HEADER,
  TEX_FLAGS_HEADER,
];
